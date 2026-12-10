// `RayaoEngine selftest`: checks that need no drive and no network, so the
// build pipeline can run them on any machine. They cover the pieces of the
// engine that are pure logic: template escaping, protocol serialization and
// request parsing. Everything else is exercised by docs/03-verificacion-manual.md
// against real hardware.
//
// No test framework on purpose: adding xunit would be a new dependency to vet,
// and these checks are small enough for a hand-rolled runner.

using System;
using System.IO;
using System.Linq;
using System.Threading;
using System.Collections.Generic;
using CUETools.Codecs;
using CUETools.Processor;
using Newtonsoft.Json;

namespace Rayao.Engine
{
    internal static class SelfTest
    {
        private static int _failed;
        private static int _passed;
        /// <summary>Why the check in progress failed, when it has more to say than false.</summary>
        private static string _lastFailure;

        public static int Run()
        {
            Check("El plugin del ripper que carga el motor es la build parcheada de Rayao (ADR-0007)",
                () =>
                {
                    var type = CUETools.Processor.CUEProcessorPlugins.ripper;
                    if (type == null) return false;
                    var info = System.Diagnostics.FileVersionInfo.GetVersionInfo(type.Assembly.Location);
                    return type.FullName == "CUETools.Ripper.SCSI.CDDriveReader"
                        && info.ProductVersion != null && info.ProductVersion.StartsWith("2.2.6-rayao");
                });

            Check("EscapeTemplate deja rutas simples intactas",
                () => Commands.EscapeTemplate(@"C:\Users\usuario\Music\") == @"C:\Users\usuario\Music");

            Check("EscapeTemplate entrecomilla rutas con corchetes",
                () => Commands.EscapeTemplate(@"D:\Musica [FLAC]") == @"'D:\Musica [FLAC]'");

            Check("EscapeTemplate duplica comillas simples",
                () => Commands.EscapeTemplate(@"D:\Juan's Music") == @"'D:\Juan''s Music'");

            Check("EscapeTemplate entrecomilla rutas con porcentaje",
                () => Commands.EscapeTemplate(@"D:\100%") == @"'D:\100%'");

            Check("RipRequest se deserializa con valores por defecto",
                () =>
                {
                    var req = JsonConvert.DeserializeObject<RipRequest>("{\"drive\":\"I\",\"outDir\":\"D:\\\\x\",\"meta\":{\"artist\":\"A\",\"album\":\"B\",\"tracks\":[]}}");
                    return req.drive == "I" && req.mode == 1 && req.speed == 0 && req.autoRepair && req.submitToCtdb
                        && req.flacLevel == 5 && req.style == "tracks" && req.meta.artist == "A" && req.meta.tracks.Count == 0;
                });

            Check("RipRequest respeta valores explícitos",
                () =>
                {
                    var req = JsonConvert.DeserializeObject<RipRequest>("{\"drive\":\"I\",\"outDir\":\"D:\\\\x\",\"mode\":2,\"speed\":4,\"flacLevel\":8,\"style\":\"image\",\"autoRepair\":false,\"meta\":{\"tracks\":[{\"title\":\"t\",\"artist\":\"a\"}]}}");
                    return req.mode == 2 && req.speed == 4 && req.flacLevel == 8 && req.style == "image" && !req.autoRepair
                        && req.meta.tracks[0].title == "t";
                });

            Check("La solicitud de rip ignora '$type': el JSON no elige que tipo se instancia",
                () =>
                {
                    var req = Program.ParseRipRequest("{\"$type\":\"System.Diagnostics.ProcessStartInfo, System\",\"drive\":\"I\",\"meta\":{\"$type\":\"System.IO.FileInfo, mscorlib\",\"artist\":\"A\",\"tracks\":[]}}");
                    return req.GetType() == typeof(RipRequest) && req.drive == "I" && req.meta.GetType() == typeof(ReleaseDto) && req.meta.artist == "A"
                        && JsonConvert.DefaultSettings == null;
                });

            Check("Los DTO se serializan con el discriminador ev",
                () =>
                {
                    var done = new RipDone { status = "ok", failedSectors = 0, accurate = true };
                    string json = JsonConvert.SerializeObject(done);
                    var back = JsonConvert.DeserializeObject<Dictionary<string, object>>(json);
                    return (string)back["ev"] == "done" && (bool)back["accurate"] && back.ContainsKey("tracks");
                });

            Check("ParseDrive normaliza la letra",
                () => Session.ParseDrive(" i: ") == 'I' && Session.ParseDrive("E") == 'E');

            Check("ParseDrive rechaza vacío con el mensaje esperado",
                () =>
                {
                    foreach (var bad in new[] { "", "   ", null })
                    {
                        try { Session.ParseDrive(bad); return false; }
                        catch (Exception ex)
                        {
                            // Any other exception (index out of range, null reference) means
                            // the input validation is gone, not that it works.
                            if (ex.Message != "Falta la letra de la unidad.") return false;
                        }
                    }
                    return true;
                });

            Check("AlbumFiles solo lista el cue, sus audios y sus hermanos",
                () => WithTempDir(dir =>
                {
                    string cue = Path.Combine(dir, "Album.cue");
                    File.WriteAllText(cue, "PERFORMER \"A\"\nFILE \"01. Uno.flac\" WAVE\n  TRACK 01 AUDIO\nFILE \"02. Dos.flac\" WAVE\n  TRACK 02 AUDIO\n");
                    foreach (var f in new[] { "01. Uno.flac", "02. Dos.flac", "Album.accurip", "Album.log", "folder.jpg", "Otro album.flac", "Otro.cue" })
                        File.WriteAllText(Path.Combine(dir, f), "x");
                    var files = Commands.AlbumFiles(cue).Select(Path.GetFileName).OrderBy(x => x).ToList();
                    return string.Join("|", files) == "01. Uno.flac|02. Dos.flac|Album.accurip|Album.cue";
                }));

            Check("CueAudioFiles lee cues ANSI (cp1252) y resuelve nombres con comillas tipográficas",
                () => WithTempDir(dir =>
                {
                    string title = "03. I Know It’s Over.flac";
                    File.WriteAllText(Path.Combine(dir, title), "x");
                    var ansi = System.Text.Encoding.GetEncoding(1252);
                    File.WriteAllBytes(Path.Combine(dir, "a.cue"), ansi.GetBytes("FILE \"" + title + "\" WAVE\r\n  TRACK 01 AUDIO\r\n"));
                    File.WriteAllText(Path.Combine(dir, "b.cue"), "FILE \"" + title + "\" WAVE\r\n", new System.Text.UTF8Encoding(true));
                    var a = Commands.CueAudioFiles(Path.Combine(dir, "a.cue"));
                    var b = Commands.CueAudioFiles(Path.Combine(dir, "b.cue"));
                    return a.Count == 1 && b.Count == 1 && Path.GetFileName(a[0]) == title && Path.GetFileName(b[0]) == title;
                }));

            Check("CueAudioFiles falla si el cue nombra un archivo inexistente",
                () => WithTempDir(dir =>
                {
                    File.WriteAllText(Path.Combine(dir, "a.cue"), "FILE \"no-existe.flac\" WAVE\r\n");
                    try { Commands.CueAudioFiles(Path.Combine(dir, "a.cue")); return false; }
                    catch (FileNotFoundException ex) { return ex.Message.Contains("no-existe.flac"); }
                }));

            Check("SwapInPlace deja los originales en la carpeta de resguardo y no toca a terceros",
                () => WithTempDir(dir =>
                {
                    string cue = Path.Combine(dir, "Album.cue");
                    File.WriteAllText(cue, "FILE \"01. Uno.flac\" WAVE\n");
                    File.WriteAllText(Path.Combine(dir, "01. Uno.flac"), "malo");
                    File.WriteAllText(Path.Combine(dir, "Otro album.flac"), "ajeno");
                    string staging = Path.Combine(dir, "_rayao_reparando");
                    Directory.CreateDirectory(staging);
                    File.WriteAllText(Path.Combine(staging, "01. Uno.flac"), "bueno");
                    File.WriteAllText(Path.Combine(staging, "Album.cue"), "FILE \"01. Uno.flac\" WAVE\n");
                    Commands.SwapInPlace(dir, staging, Commands.AlbumFiles(cue));
                    string keep = Path.Combine(dir, "original (con errores)");
                    return File.ReadAllText(Path.Combine(dir, "01. Uno.flac")) == "bueno"
                        && File.ReadAllText(Path.Combine(keep, "01. Uno.flac")) == "malo"
                        && File.Exists(Path.Combine(keep, "Album.cue"))
                        && File.ReadAllText(Path.Combine(dir, "Otro album.flac")) == "ajeno"
                        && !Directory.Exists(staging);
                }));

            Check("SwapInPlace revierte todo si un archivo reparado colisiona",
                () => WithTempDir(dir =>
                {
                    string cue = Path.Combine(dir, "Album.cue");
                    File.WriteAllText(cue, "FILE \"01. Uno.flac\" WAVE\n");
                    File.WriteAllText(Path.Combine(dir, "01. Uno.flac"), "malo");
                    File.WriteAllText(Path.Combine(dir, "extra.flac"), "presente"); // not in the cue, stays put
                    string staging = Path.Combine(dir, "_rayao_reparando");
                    Directory.CreateDirectory(staging);
                    File.WriteAllText(Path.Combine(staging, "01. Uno.flac"), "bueno");
                    File.WriteAllText(Path.Combine(staging, "extra.flac"), "choca"); // collides with the untouched file
                    bool threw = false;
                    try { Commands.SwapInPlace(dir, staging, Commands.AlbumFiles(cue)); }
                    catch (IOException) { threw = true; }
                    return threw
                        && File.ReadAllText(Path.Combine(dir, "01. Uno.flac")) == "malo"
                        && File.ReadAllText(Path.Combine(dir, "extra.flac")) == "presente"
                        && File.Exists(Path.Combine(staging, "01. Uno.flac"))
                        && !Directory.Exists(Path.Combine(dir, "original (con errores)"));
                }));

            Check("UniqueDir no reutiliza una carpeta de resguardo existente",
                () => WithTempDir(dir =>
                {
                    string keep = Path.Combine(dir, "original (con errores)");
                    Directory.CreateDirectory(keep);
                    Directory.CreateDirectory(keep + " (2)");
                    return Commands.UniqueDir(keep) == keep + " (3)"
                        && Commands.UniqueDir(Path.Combine(dir, "libre")) == Path.Combine(dir, "libre");
                }));

            Check("La plantilla por defecto evita sobrescribir con %unique%",
                () => RipRequest.DefaultFolderTemplate.Contains("%unique%") && new RipRequest().folderTemplate == RipRequest.DefaultFolderTemplate);

            Check("IsSharingViolation reconoce ERROR_SHARING_VIOLATION y LOCK_VIOLATION, incluso anidados",
                () =>
                {
                    var sharing = new IOException("en uso", unchecked((int)0x80070020));
                    var locking = new IOException("bloqueado", unchecked((int)0x80070021));
                    var other = new IOException("disco lleno", unchecked((int)0x80070070));
                    var nested = new Exception("envoltorio", sharing);
                    return Tagger.IsSharingViolation(sharing) && Tagger.IsSharingViolation(locking)
                        && Tagger.IsSharingViolation(nested) && !Tagger.IsSharingViolation(other)
                        && !Tagger.IsSharingViolation(new InvalidOperationException("x"));
                });

            Check("RetryWhileLocked reintenta solo ante bloqueos y respeta el tiempo límite",
                () =>
                {
                    int calls = 0;
                    int retries = Tagger.RetryWhileLocked(() =>
                    {
                        if (++calls < 3) throw new IOException("en uso", unchecked((int)0x80070020));
                    }, timeoutMs: 10000);
                    if (calls != 3 || retries != 2) return false;

                    // A non-sharing error must propagate at once: one call, no sleeping.
                    int otherCalls = 0;
                    bool otherPropagated = false;
                    var quick = System.Diagnostics.Stopwatch.StartNew();
                    try { Tagger.RetryWhileLocked(() => { otherCalls++; throw new IOException("disco lleno", unchecked((int)0x80070070)); }, 10000); }
                    catch (IOException) { otherPropagated = true; }
                    if (!otherPropagated || otherCalls != 1 || quick.ElapsedMilliseconds > 1000) return false;

                    // The timeout must be honored; run it on a thread so a retry loop that never
                    // gives up is reported as a failure instead of hanging the self-test.
                    bool timedOut = false;
                    var worker = new Thread(() =>
                    {
                        try { Tagger.RetryWhileLocked(() => { throw new IOException("en uso", unchecked((int)0x80070020)); }, timeoutMs: 600); }
                        catch (IOException) { timedOut = true; }
                    }) { IsBackground = true };
                    worker.Start();
                    return worker.Join(5000) && timedOut;
                });

            Check("ExtractPath saca la ruta entre comillas del mensaje de Windows",
                () => Commands.ExtractPath("El proceso no puede obtener acceso al archivo 'C:\\x\\09. Pista.flac' porque está en uso.") == "C:\\x\\09. Pista.flac"
                    && Commands.ExtractPath("sin comillas") == "sin comillas");

            RunCueFileChecks();
            RunCoverFetchChecks();
            RunNetworkChecks();
            RunOutputChecks();
            RunVerdictChecks();
            RunSplitChecks();
            RunFinalChecks();

            Console.Error.WriteLine("selftest: {0} ok, {1} fallidas", _passed, _failed);
            Out.Emit(new { ev = "result", passed = _passed, failed = _failed });
            return _failed == 0 ? 0 : 1;
        }

        // ------------------------------------------------- cue FILE confinement (F-05)

        private static string CueWith(string dir, string cueName, params string[] fileNames)
        {
            string cue = Path.Combine(dir, cueName);
            string text = "";
            for (int i = 0; i < fileNames.Length; i++)
                text += "FILE \"" + fileNames[i] + "\" WAVE\r\n  TRACK 0" + (i + 1) + " AUDIO\r\n    INDEX 01 00:00:00\r\n";
            File.WriteAllText(cue, text);
            return cue;
        }

        /// <summary>root\album (the cue's folder, with a.flac) and root\outside, plus root\x.flac above the album.</summary>
        private static bool WithHostileLayout(Func<string, string, string, bool> body)
        {
            return WithTempDir(root =>
            {
                string album = Path.Combine(root, "album"), outside = Path.Combine(root, "outside");
                Directory.CreateDirectory(album);
                Directory.CreateDirectory(outside);
                File.WriteAllText(Path.Combine(root, "x.flac"), "ajeno");
                File.WriteAllText(Path.Combine(outside, "win.ini"), "ajeno");
                File.WriteAllText(Path.Combine(outside, "y.flac"), "ajeno");
                File.WriteAllText(Path.Combine(album, "a.flac"), "propio");
                return body(root, album, outside);
            });
        }

        private static string[] HostileCueNames(string outside)
        {
            return new[]
            {
                Path.Combine(outside, "win.ini"),   // absolute
                @"..\x.flac", "../x.flac",          // up and out
                "a.flac:ads", "a.flac::$DATA",      // alternate data stream
                @"\\127.0.0.1\c$\x.flac",           // UNC
                @"\x.flac", "C:x.flac",             // rooted without a drive, drive-relative
                @"sub\..\..\x.flac",                // out through a subfolder
            };
        }

        private static void RunCueFileChecks()
        {
            Check("F-05: CueAudioFiles rechaza FILE absolutos, con '..', flujos ':' y UNC (el archivo ajeno existe)",
                () => WithHostileLayout((root, album, outside) =>
                {
                    foreach (var name in HostileCueNames(outside))
                    {
                        string cue = CueWith(album, "Album.cue", name);
                        try { Commands.CueAudioFiles(cue); return Fail("aceptó " + name); }
                        catch (UnsafeCueFileException) { }
                    }
                    return true;
                }));

            Check("F-05: AlbumFiles con un FILE hostil se niega y no mueve ni crea nada",
                () => WithHostileLayout((root, album, outside) =>
                {
                    string cue = CueWith(album, "Album.cue", "a.flac", Path.Combine(outside, "y.flac"));
                    var before = Snapshot(root);
                    try { Commands.AlbumFiles(cue); return Fail("no se negó"); }
                    catch (UnsafeCueFileException) { }
                    return Snapshot(root).SequenceEqual(before);
                }));

            Check("F-05: un FILE normal, en subcarpeta o con el WAV ya convertido a FLAC, resuelve dentro de la carpeta",
                () => WithHostileLayout((root, album, outside) =>
                {
                    Directory.CreateDirectory(Path.Combine(album, "CD2"));
                    File.WriteAllText(Path.Combine(album, "CD2", "b.flac"), "x");
                    File.WriteAllText(Path.Combine(album, "c.flac"), "x");
                    string cue = CueWith(album, "Album.cue", "a.flac", @"CD2\b.flac", "c.wav");
                    var files = Commands.CueAudioFiles(cue);
                    return files.Count == 3
                        && files[0] == Path.Combine(album, "a.flac")
                        && files[1] == Path.Combine(album, "CD2", "b.flac")
                        && files[2] == Path.Combine(album, "c.flac");
                }));

            Check("F-05: una junction dentro de la carpeta que apunta afuera no se sigue",
                () => WithHostileLayout((root, album, outside) =>
                {
                    string link = Path.Combine(album, "link");
                    if (!MakeJunction(link, outside)) return Fail("no se pudo crear la junction");
                    string cue = CueWith(album, "Album.cue", @"link\y.flac");
                    try { Commands.CueAudioFiles(cue); return Fail("siguió la junction"); }
                    catch (UnsafeCueFileException) { }
                    // The link itself is not the problem: where it leads is.
                    return File.ReadAllText(Path.Combine(outside, "y.flac")) == "ajeno";
                }));

            Check("F-05: SwapInPlace no mueve un archivo de fuera de la carpeta aunque la lista lo incluya",
                () => WithHostileLayout((root, album, outside) =>
                {
                    string staging = Path.Combine(album, "_rayao_reparando");
                    Directory.CreateDirectory(staging);
                    File.WriteAllText(Path.Combine(staging, "a.flac"), "nuevo");
                    var before = Snapshot(root);
                    var list = new List<string> { Path.Combine(album, "a.flac"), Path.Combine(outside, "y.flac") };
                    try { Commands.SwapInPlace(album, staging, list); return Fail("movió"); }
                    catch (UnsafeCueFileException) { }
                    return Snapshot(root).SequenceEqual(before);
                }));

            Check("F-05: una línea FILE que el motor no sabe leer se rechaza en vez de ignorarse",
                () => WithHostileLayout((root, album, outside) =>
                {
                    string cue = Path.Combine(album, "Album.cue");
                    File.WriteAllText(cue, "FILE \"a.flac\"\r\n  TRACK 01 AUDIO\r\n");
                    try { Commands.CueAudioFiles(cue); return Fail("CueAudioFiles aceptó la línea"); }
                    catch (UnsafeCueFileException) { }
                    try { Commands.ReadCueLayout(cue); return Fail("ReadCueLayout aceptó la línea"); }
                    catch (UnsafeCueFileException) { }
                    return true;
                }));

            Check("F-05: repair con un cue hostil se niega antes de abrir nada y deja las dos carpetas intactas",
                () => WithHostileLayout((root, album, outside) =>
                {
                    string cue = CueWith(album, "Album.cue", "a.flac", Path.Combine(outside, "y.flac"));
                    var before = Snapshot(root);
                    try { Commands.Repair(cue, null, emitDone: false); return Fail("repair no se negó"); }
                    catch (UnsafeCueFileException) { }
                    return Snapshot(root).SequenceEqual(before);
                }));

            Check("F-05: verify --retag con un cue hostil se niega y no escribe etiquetas en el archivo ajeno",
                () => WithHostileLayout((root, album, outside) =>
                {
                    string cue = CueWith(album, "Album.cue", Path.Combine(outside, "y.flac"));
                    var before = Snapshot(root);
                    try { Commands.Verify(cue, retag: true); return Fail("verify no se negó"); }
                    catch (UnsafeCueFileException) { }
                    return Snapshot(root).SequenceEqual(before);
                }));

            Check("F-05: split con un cue que nombra una imagen absoluta se niega sin tocar nada",
                () => WithHostileLayout((root, album, outside) =>
                {
                    string cue = Path.Combine(album, "Album.cue");
                    File.WriteAllText(cue, "FILE \"" + Path.Combine(outside, "y.flac") + "\" WAVE\r\n  TRACK 01 AUDIO\r\n    INDEX 01 00:00:00\r\n  TRACK 02 AUDIO\r\n    INDEX 01 00:02:00\r\n");
                    var before = Snapshot(root);
                    try { Commands.Split(cue, null, true, null); return Fail("split no se negó"); }
                    catch (UnsafeCueFileException) { }
                    return Snapshot(root).SequenceEqual(before);
                }));
        }

        // --------------------------------------- verdict: sources and failed sectors (F-01b, F-18)

        private static void RunVerdictChecks()
        {
            Check("F-18/F-01: Verdict.Compute cubre la tabla completa de fuentes, sectores fallidos y reparacion",
                () =>
                {
                    var rows = new object[][]
                    {
                        // failed, ar, ctdbMatch, repaired, expected
                        new object[] { 3, ArState.Match, false, false, "failed-sectors" },
                        new object[] { 3, ArState.Match, true, false, "failed-sectors" },
                        new object[] { 1, ArState.NoEntry, true, false, "failed-sectors" },
                        new object[] { 0, ArState.Match, false, false, "accuraterip" },
                        new object[] { 0, ArState.Match, true, false, "accuraterip" },
                        new object[] { 0, ArState.NoEntry, true, false, "ctdb-only" },
                        new object[] { 0, ArState.Mismatch, true, false, "ctdb-only" },
                        new object[] { 0, ArState.Unreachable, true, false, "ctdb-only" },
                        new object[] { 0, ArState.NoEntry, false, false, "unverified" },
                        new object[] { 0, ArState.Mismatch, false, false, "unverified" },
                        new object[] { 5, ArState.Match, true, true, "repaired-accuraterip" },
                        new object[] { 5, ArState.NoEntry, true, true, "repaired-ctdb-only" },
                        new object[] { 5, ArState.Mismatch, true, true, "repaired-unconfirmed" },
                        new object[] { 5, ArState.Unreachable, true, true, "repaired-unconfirmed" },
                    };
                    foreach (var r in rows)
                    {
                        string got = Verdict.Compute((int)r[0], (ArState)r[1], (bool)r[2], (bool)r[3]);
                        if (got != (string)r[4]) return Fail(string.Join(",", r) + " -> " + got);
                    }
                    return true;
                });

            Check("F-18/F-01: solo AccurateRip hace 'accurate'; CTDB solo, sectores fallidos y no verificado nunca",
                () => Verdict.IsAccurate("accuraterip") && Verdict.IsAccurate("repaired-accuraterip")
                    && !Verdict.IsAccurate("ctdb-only") && !Verdict.IsAccurate("repaired-ctdb-only")
                    && !Verdict.IsAccurate("repaired-unconfirmed") && !Verdict.IsAccurate("failed-sectors")
                    && !Verdict.IsAccurate("unverified") && !Verdict.IsAccurate("not-repaired") && !Verdict.IsAccurate(null));

            Check("F-01: ArStateFrom distingue coincidencia, discrepancia, sin entrada y base inalcanzable",
                () => Verdict.ArStateFrom(null, true) == ArState.Match
                    && Verdict.ArStateFrom(null, false) == ArState.Mismatch
                    && Verdict.ArStateFrom("disk not present in database", false) == ArState.NoEntry
                    && Verdict.ArStateFrom("database access error: The remote name could not be resolved", false) == ArState.Unreachable);

            Check("F-18: un rip con sectores fallidos nunca sale accurate aunque AccurateRip diga que coincide",
                () =>
                {
                    var done = new RipDone { failedSectors = 3 };
                    Verdict.ApplyRip(done, ArState.Match, ctdbMatch: true);
                    return !done.accurate && done.verification == "failed-sectors";
                });

            Check("F-01: ApplyRip marca 'accurate' solo con AccurateRip y deja ctdb-only distinguible",
                () =>
                {
                    var ar = new RipDone(); Verdict.ApplyRip(ar, ArState.Match, false);
                    var ctdb = new RipDone(); Verdict.ApplyRip(ctdb, ArState.NoEntry, true);
                    var none = new RipDone(); Verdict.ApplyRip(none, ArState.NoEntry, false);
                    return ar.accurate && ar.verification == "accuraterip"
                        && !ctdb.accurate && ctdb.verification == "ctdb-only"
                        && !none.accurate && none.verification == "unverified";
                });

            Check("F-18/F-01: tras reparar, accurate depende de la re-verificacion con AccurateRip, no de CTDB",
                () =>
                {
                    var confirmed = new RipDone { failedSectors = 4 }; Verdict.ApplyRip(confirmed, ArState.NoEntry, false);
                    Verdict.ApplyRepair(confirmed, "repaired-accuraterip");
                    var ctdbOnly = new RipDone { failedSectors = 4 }; Verdict.ApplyRip(ctdbOnly, ArState.NoEntry, false);
                    Verdict.ApplyRepair(ctdbOnly, "repaired-ctdb-only");
                    var failedRepair = new RipDone { failedSectors = 4 }; Verdict.ApplyRip(failedRepair, ArState.NoEntry, false);
                    Verdict.ApplyRepair(failedRepair, null);
                    return confirmed.accurate && confirmed.verification == "repaired-accuraterip" && confirmed.failedSectors == 4
                        && !ctdbOnly.accurate && ctdbOnly.verification == "repaired-ctdb-only"
                        && !failedRepair.accurate && failedRepair.verification == "failed-sectors";
                });

            Check("F-01/F-18: el protocolo lleva 'verification' en done y en repair-done",
                () =>
                {
                    var done = JsonConvert.DeserializeObject<Dictionary<string, object>>(JsonConvert.SerializeObject(new RipDone { verification = "ctdb-only" }));
                    var rep = JsonConvert.DeserializeObject<Dictionary<string, object>>(JsonConvert.SerializeObject(new RepairDone { verification = "repaired-ctdb-only" }));
                    return (string)done["verification"] == "ctdb-only" && (string)rep["verification"] == "repaired-ctdb-only"
                        && (string)done["ev"] == "done" && (string)rep["ev"] == "repair-done";
                });

            Check("F-18: AppendLogNote deja el log original y agrega la nota en UTF-8 con BOM",
                () => WithTempDir(dir =>
                {
                    string log = Path.Combine(dir, "Album.log");
                    File.WriteAllText(log, "Registro original con ñ y acentos: lectura\r\n", new System.Text.UTF8Encoding(true));
                    string original = Session.ReadTextSafe(log);
                    string note = Verdict.LogNote("failed-sectors", 7, new[] { 2 });
                    string returned = Commands.AppendLogNote(log, original, note);
                    byte[] raw = File.ReadAllBytes(log);
                    string onDisk = Session.ReadTextSafe(log);
                    return raw[0] == 0xEF && raw[1] == 0xBB && raw[2] == 0xBF
                        && onDisk == returned && onDisk.StartsWith("Registro original con ñ y acentos") && onDisk.Contains("NO está completa");
                }));

            if (Environment.GetEnvironmentVariable("RAYAO_SELFTEST_NET") == "1")
                Check("F-01 (red): CheckAccurateRip lee los archivos del disco y consulta AccurateRip por https",
                    () => WithAlbum((cue, dir, pcm) =>
                    {
                        var check = Commands.CheckAccurateRip(cue);
                        return check.tracks.Count == 3 && (check.state == ArState.NoEntry || check.state == ArState.Mismatch)
                            ? true : Fail("estado " + check.state + ", pistas " + check.tracks.Count);
                    }));

            Check("F-18: la nota del log nombra los sectores y las pistas, y distingue CTDB solo de AccurateRip",
                () =>
                {
                    string failed = Verdict.LogNote("failed-sectors", 7, new[] { 2, 5 });
                    string ctdb = Verdict.LogNote("ctdb-only", 0, new int[0]);
                    string ar = Verdict.LogNote("accuraterip", 0, new int[0]);
                    return failed.Contains("7") && failed.Contains("2, 5") && failed.Contains("NO está completa")
                        && ctdb.Contains("sin autenticar") && !ctdb.Contains("NO está completa")
                        && ar.Contains("AccurateRip") && !ar.Contains("sin autenticar");
                });
        }

        // ---------------------------------------------- transport security (F-01a)

        /// <summary>Runs after every other check, so "was it ever loaded" covers all of them.</summary>
        private static void RunFinalChecks()
        {
            Check("F-16: Freedb.dll (gnudb por http) no se distribuye y ningun camino del motor lo carga",
                () =>
                {
                    string dir = AppDomain.CurrentDomain.BaseDirectory;
                    if (Directory.GetFiles(dir, "Freedb*.dll", SearchOption.AllDirectories).Length > 0) return Fail("Freedb.dll sigue en " + dir);
                    // Open, encode, split, the AccurateRip pass and the rest ran without it.
                    return !AppDomain.CurrentDomain.GetAssemblies().Any(a => a.GetName().Name == "Freedb");
                });
        }

        private static void RunNetworkChecks()
        {

            NetSecurity.Initialize();

            Check("F-01: las URL de AccurateRip que usa el DLL salen por https (WebRequest.Create)",
                () =>
                {
                    var map = new Dictionary<string, string>
                    {
                        { "http://www.accuraterip.com/accuraterip/DriveOffsets.bin", "https://www.accuraterip.com/accuraterip/DriveOffsets.bin" },
                        { "http://www.accuraterip.com/accuraterip/a/f/9/dBAR-013-0001afb7-000bd8ba-0e0ba601.bin", "https://www.accuraterip.com/accuraterip/a/f/9/dBAR-013-0001afb7-000bd8ba-0e0ba601.bin" },
                    };
                    foreach (var kv in map)
                    {
                        var req = System.Net.WebRequest.Create(kv.Key);
                        if (!(req is System.Net.HttpWebRequest) || req.RequestUri.AbsoluteUri != kv.Value) return Fail(kv.Key + " -> " + req.RequestUri);
                    }
                    return true;
                });

            Check("F-01: la reescritura no toca otros hosts, ni hosts que solo empiezan igual",
                () =>
                {
                    foreach (var url in new[] { "http://db.cuetools.net/lookup2.php?version=3&ctdb=1", "http://www.accuraterip.com.evil.example/accuraterip/DriveOffsets.bin",
                                                "http://evil.example/www.accuraterip.com/", "http://coverartarchive.org/x" })
                    {
                        var req = System.Net.WebRequest.Create(url);
                        if (req.RequestUri.AbsoluteUri != new Uri(url).AbsoluteUri) return Fail(url + " -> " + req.RequestUri);
                    }
                    return NetSecurity.UpgradeAccurateRip(new Uri("http://www.accuraterip.com:8080/x")).Scheme == "http";
                });

            Check("F-01: TLS 1.2 o mas, sin protocolos viejos, y ningun callback de validacion de certificados",
                () =>
                {
                    var p = System.Net.ServicePointManager.SecurityProtocol;
                    if ((p & System.Net.SecurityProtocolType.Tls12) == 0) return Fail("sin TLS 1.2: " + p);
                    if ((p & (System.Net.SecurityProtocolType.Ssl3 | System.Net.SecurityProtocolType.Tls | System.Net.SecurityProtocolType.Tls11)) != 0) return Fail("protocolos viejos: " + p);
                    return System.Net.ServicePointManager.ServerCertificateValidationCallback == null;
                });

            Check("N-03: las consultas reales de CUETools.AccurateRip.dll pasan por el creador https (sin internet)",
                () => WithAlbum((cue, dir, pcm) =>
                {
                    // The DLL keeps DriveOffsets.bin in %APPDATA%\CUE Tools\AccurateRipCache and skips the request
                    // while it is fresh. The user's cache is set aside for the test (so the offsets request is
                    // always made and observed) and put back afterwards, untouched.
                    string cache = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "CUE Tools", "AccurateRipCache", "DriveOffsets.bin");
                    string parked = cache + ".rayao-selftest";
                    bool hadCache = File.Exists(cache);
                    if (hadCache)
                    {
                        if (File.Exists(parked)) File.Delete(parked);
                        File.Move(cache, parked);
                    }
                    using (var srv = new FakeServer((ctx, s) => { ctx.Response.StatusCode = 404; }))
                    {
                        lock (NetSecurity.Upgraded) NetSecurity.Upgraded.Clear();
                        NetSecurity.TestRequestFactory = up => System.Net.WebRequest.Create(srv.Root + up.AbsolutePath.TrimStart('/'));
                        try
                        {
                            // The two code paths the engine uses: the drive offset table and the disc lookup.
                            int offset;
                            CUETools.AccurateRip.AccurateRipVerify.FindDriveReadOffset("ASUS - DRW-24D5MT", out offset);
                            int afterOffsets;
                            lock (NetSecurity.Upgraded) afterOffsets = NetSecurity.Upgraded.Count;
                            if (afterOffsets < 1) return Fail("FindDriveReadOffset no pasó por el creador");

                            var check = Commands.CheckAccurateRip(cue);
                            Uri[] seen;
                            lock (NetSecurity.Upgraded) seen = NetSecurity.Upgraded.ToArray();
                            if (seen.Length <= afterOffsets) return Fail("la consulta del disco no pasó por el creador");
                            if (srv.Requests < seen.Length) return Fail("la respuesta no vino del servidor local");
                            foreach (var u in seen)
                                if (u.Scheme != "https" || u.Host != "www.accuraterip.com" || u.Port != 443) return Fail("no se mejoró a https: " + u);
                            return seen.Any(u => u.AbsolutePath.EndsWith("DriveOffsets.bin")) && seen.Any(u => u.AbsolutePath.Contains("dBAR-"))
                                && check.state == ArState.NoEntry ? true : Fail("estado " + check.state + ": " + string.Join(" ", seen.Select(u => u.AbsolutePath)));
                        }
                        finally
                        {
                            NetSecurity.TestRequestFactory = null;
                            // Whatever the test left there (the stub answers 404, so normally nothing) is not real
                            // data: it goes, and the user's own cache comes back.
                            if (File.Exists(cache)) File.Delete(cache);
                            if (hadCache) File.Move(parked, cache);
                        }
                    }
                }));

            Check("F-01: ningun DLL de CUETools distribuido ni el motor tocan la validacion de certificados",
                () =>
                {
                    string dir = AppDomain.CurrentDomain.BaseDirectory;
                    var needle = System.Text.Encoding.ASCII.GetBytes("ServerCertificateValidationCallback");
                    foreach (var file in Directory.GetFiles(dir, "*.dll", SearchOption.AllDirectories))
                        if (IndexOf(File.ReadAllBytes(file), needle) >= 0) return Fail("lo menciona " + file);
                    // The engine's own assembly must not assign it either (this check lives in the same assembly,
                    // so the name is built at run time to avoid matching itself).
                    string exe = System.Reflection.Assembly.GetEntryAssembly().Location;
                    string name = "ServerCertificate" + "ValidationCallback";
                    var bytes = File.ReadAllBytes(exe);
                    int first = IndexOf(bytes, System.Text.Encoding.ASCII.GetBytes(name));
                    // A reference to the property appears once in the metadata when the code reads it
                    // (the check above); setting it would add a second reference in the IL.
                    return first < 0 || IndexOf(bytes, System.Text.Encoding.ASCII.GetBytes("set_" + name)) < 0;
                });
        }

        private static int IndexOf(byte[] haystack, byte[] needle)
        {
            for (int i = 0; i + needle.Length <= haystack.Length; i++)
            {
                int j = 0;
                while (j < needle.Length && haystack[i + j] == needle[j]) j++;
                if (j == needle.Length) return i;
            }
            return -1;
        }

        // ------------------------------------------------------ cover fetch (F-04)

        private sealed class FakeServer : IDisposable
        {
            private readonly System.Net.HttpListener _listener = new System.Net.HttpListener();
            private readonly Thread _thread;
            public readonly string Root;
            public long BytesSent;
            public int Requests;

            public FakeServer(Action<System.Net.HttpListenerContext, FakeServer> handler)
            {
                var probe = new System.Net.Sockets.TcpListener(System.Net.IPAddress.Loopback, 0);
                probe.Start();
                int port = ((System.Net.IPEndPoint)probe.LocalEndpoint).Port;
                probe.Stop();
                Root = "http://127.0.0.1:" + port + "/";
                _listener.Prefixes.Add(Root);
                _listener.Start();
                _thread = new Thread(() =>
                {
                    while (_listener.IsListening)
                    {
                        System.Net.HttpListenerContext ctx;
                        try { ctx = _listener.GetContext(); } catch { return; }
                        Interlocked.Increment(ref Requests);
                        // One thread per request: a handler that never answers must not block the next.
                        var worker = new Thread(() =>
                        {
                            try { handler(ctx, this); } catch { }
                            try { ctx.Response.Close(); } catch { }
                        }) { IsBackground = true };
                        worker.Start();
                    }
                }) { IsBackground = true };
                _thread.Start();
            }

            public void Dispose() { try { _listener.Close(); } catch { } }
        }

        /// <summary>Accepts only the fake server's loopback host: stands in for the allowlist.</summary>
        private static Uri LoopbackOnly(string url)
        {
            var u = new Uri(url);
            if (u.Host != "127.0.0.1") throw new FetchRefusedException("host fuera de la lista: " + u.Host);
            return u;
        }

        private static readonly byte[] JpegBytes = { 0xFF, 0xD8, 0xFF, 0xE0, 0, 0x10, (byte)'J', (byte)'F', (byte)'I', (byte)'F', 0, 1, 2, 3 };
        private static readonly byte[] WebpBytes = { (byte)'R', (byte)'I', (byte)'F', (byte)'F', 8, 0, 0, 0, (byte)'W', (byte)'E', (byte)'B', (byte)'P', (byte)'V', (byte)'P', (byte)'8', (byte)' ' };

        private static bool Refused(Action action, out string message)
        {
            message = null;
            try { action(); return false; }
            catch (FetchRefusedException ex) { message = ex.Message; return true; }
        }

        private static void RunCoverFetchChecks()
        {
            Check("F-04: ValidateCoverUrl rechaza file:, link-local, IP literales, localhost, hosts ajenos y trucos de sufijo",
                () =>
                {
                    var bad = new[]
                    {
                        @"file:///C:/Windows/win.ini", "file://server/share/x.jpg", "http://169.254.169.254/latest/meta-data/",
                        "https://169.254.169.254/", "https://evil.example/x.jpg", "https://archive.org.evil.example/x.jpg",
                        "https://evilarchive.org/x.jpg", "https://coverartarchive.org@evil.example/x.jpg", "https://evil.example/@archive.org",
                        "https://127.0.0.1/x.jpg", "https://localhost/x.jpg", "https://[::1]/x.jpg", "https://10.0.0.5/x.jpg",
                        "https://coverartarchive.org:8443/x.jpg", "https://user:pw@archive.org/x.jpg", "ftp://archive.org/x.jpg",
                        "https://notarchive.org/x.jpg", "https://archive.org./x.jpg", "javascript:alert(1)", "//archive.org/x.jpg",
                        "", "   ", "no es una url", "/relativa/x.jpg", "https://xn--archive.org.evil.example/",
                    };
                    foreach (var url in bad)
                    {
                        string why;
                        if (!Refused(() => CoverFetch.ValidateCoverUrl(url), out why)) return Fail("aceptó " + url);
                    }
                    string none;
                    return Refused(() => CoverFetch.ValidateCoverUrl(null), out none);
                });

            Check("F-04: ValidateCoverUrl acepta Cover Art Archive y archive.org y siempre devuelve https",
                () =>
                {
                    var good = new Dictionary<string, string>
                    {
                        { "https://coverartarchive.org/release/8f4991ca-76e7-480e-ae01-13fc13974b40/front-1200", "https://coverartarchive.org/release/8f4991ca-76e7-480e-ae01-13fc13974b40/front-1200" },
                        { "http://coverartarchive.org/release/x/front-500", "https://coverartarchive.org/release/x/front-500" },
                        { "https://archive.org/download/mbid-x/mbid-x-1.jpg", "https://archive.org/download/mbid-x/mbid-x-1.jpg" },
                        { "https://ia800000.us.archive.org/1/items/mbid-x/mbid-x-1_thumb250.jpg?cnt=0", "https://ia800000.us.archive.org/1/items/mbid-x/mbid-x-1_thumb250.jpg?cnt=0" },
                        { "HTTPS://CoverArtArchive.org/a", "https://coverartarchive.org/a" },
                    };
                    foreach (var kv in good)
                    {
                        var u = CoverFetch.ValidateCoverUrl(kv.Key);
                        if (u.AbsoluteUri != kv.Value) return Fail(kv.Key + " -> " + u.AbsoluteUri);
                    }
                    return true;
                });

            Check("F-04: LooksLikeImage solo admite JPEG, PNG y WebP por sus primeros bytes",
                () => CoverFetch.LooksLikeImage(JpegBytes) && CoverFetch.LooksLikeImage(CoverBytes) && CoverFetch.LooksLikeImage(WebpBytes)
                    && !CoverFetch.LooksLikeImage(System.Text.Encoding.ASCII.GetBytes("<html><body>hola</body></html>"))
                    && !CoverFetch.LooksLikeImage(new byte[0]) && !CoverFetch.LooksLikeImage(null)
                    && !CoverFetch.LooksLikeImage(new byte[] { (byte)'R', (byte)'I', (byte)'F', (byte)'F', 8, 0, 0, 0, (byte)'W', (byte)'A', (byte)'V', (byte)'E' })
                    && !CoverFetch.LooksLikeImage(new byte[] { (byte)'G', (byte)'I', (byte)'F', (byte)'8', (byte)'9', (byte)'a' }));

            Check("F-04: Fetch descarga una imagen valida y sigue una redireccion permitida",
                () =>
                {
                    using (var srv = new FakeServer((ctx, s) =>
                    {
                        if (ctx.Request.Url.AbsolutePath == "/start") { ctx.Response.StatusCode = 302; ctx.Response.RedirectLocation = "/final.png"; return; }
                        ctx.Response.ContentType = "image/png";
                        ctx.Response.OutputStream.Write(CoverBytes, 0, CoverBytes.Length);
                    }))
                    {
                        var got = CoverFetch.Fetch(srv.Root + "start", LoopbackOnly);
                        return got.SequenceEqual(CoverBytes);
                    }
                });

            Check("F-04: Fetch corta una respuesta de mas de 12 MiB sin Content-Length y no la entrega",
                () =>
                {
                    using (var srv = new FakeServer((ctx, s) =>
                    {
                        ctx.Response.SendChunked = true;
                        ctx.Response.ContentType = "image/png";
                        var block = new byte[1024 * 1024];
                        Array.Copy(CoverBytes, block, CoverBytes.Length);
                        for (int i = 0; i < 40; i++)
                        {
                            ctx.Response.OutputStream.Write(block, 0, block.Length);
                            Interlocked.Add(ref s.BytesSent, block.Length);
                        }
                    }))
                    {
                        string why;
                        if (!Refused(() => CoverFetch.Fetch(srv.Root + "big.png", LoopbackOnly), out why)) return Fail("entregó la respuesta");
                        return why.Contains("12");
                    }
                });

            Check("F-04: Fetch rechaza antes de leer cuando Content-Length ya supera el limite",
                () =>
                {
                    using (var srv = new FakeServer((ctx, s) =>
                    {
                        ctx.Response.ContentType = "image/png";
                        ctx.Response.ContentLength64 = 64L * 1024 * 1024;
                        ctx.Response.OutputStream.Write(CoverBytes, 0, CoverBytes.Length);
                    }))
                    {
                        string why;
                        return Refused(() => CoverFetch.Fetch(srv.Root + "big.png", LoopbackOnly), out why);
                    }
                });

            Check("F-04: Fetch rechaza una redireccion a un host fuera de la lista sin pedirlo",
                () =>
                {
                    using (var srv = new FakeServer((ctx, s) =>
                    {
                        ctx.Response.StatusCode = 302;
                        ctx.Response.RedirectLocation = "http://169.254.169.254/latest/meta-data/";
                    }))
                    {
                        string why;
                        return Refused(() => CoverFetch.Fetch(srv.Root + "r", LoopbackOnly), out why) && why.Contains("169.254.169.254");
                    }
                });

            Check("F-04: Fetch corta un bucle de redirecciones",
                () =>
                {
                    using (var srv = new FakeServer((ctx, s) =>
                    {
                        ctx.Response.StatusCode = 302;
                        ctx.Response.RedirectLocation = "/again" + s.Requests;
                    }))
                    {
                        string why;
                        return Refused(() => CoverFetch.Fetch(srv.Root + "loop", LoopbackOnly), out why) && srv.Requests <= 8;
                    }
                });

            Check("F-04: Fetch rechaza un cuerpo que no es imagen aunque diga image/jpeg",
                () =>
                {
                    using (var srv = new FakeServer((ctx, s) =>
                    {
                        ctx.Response.ContentType = "image/jpeg";
                        var body = System.Text.Encoding.ASCII.GetBytes("<html>no soy una imagen</html>");
                        ctx.Response.OutputStream.Write(body, 0, body.Length);
                    }))
                    {
                        string why;
                        return Refused(() => CoverFetch.Fetch(srv.Root + "x.jpg", LoopbackOnly), out why);
                    }
                });

            Check("F-04: Fetch tiene plazo total: un servidor que gotea bytes no lo retiene",
                () =>
                {
                    using (var srv = new FakeServer((ctx, s) =>
                    {
                        ctx.Response.SendChunked = true;
                        ctx.Response.ContentType = "image/png";
                        ctx.Response.OutputStream.Write(CoverBytes, 0, CoverBytes.Length);
                        ctx.Response.OutputStream.Flush();
                        for (int i = 0; i < 100; i++) { Thread.Sleep(100); ctx.Response.OutputStream.WriteByte(1); ctx.Response.OutputStream.Flush(); }
                    }))
                    {
                        var clock = System.Diagnostics.Stopwatch.StartNew();
                        string why;
                        bool refused = Refused(() => CoverFetch.Fetch(srv.Root + "slow.png", LoopbackOnly, deadlineMs: 800), out why);
                        return refused && clock.ElapsedMilliseconds < 5000;
                    }
                });
        }

        // ------------------------------------------- rip output confinement (N-01)

        private static bool Unsafe(Action action)
        {
            try { action(); return false; }
            catch (UnsafeOutputException) { return true; }
        }

        /// <summary>A sheet like the one Rip builds, with the metadata the UI would send.</summary>
        private static CUESheet NewRipSheet(string cue, string trackTemplate, ReleaseDto meta)
        {
            var config = Session.NewConfig();
            config.trackFilenameFormat = trackTemplate;
            var sheet = new CUESheet(config);
            sheet.Open(cue);
            sheet.Action = CUEAction.Encode;
            sheet.OutputStyle = CUEStyle.GapsAppended;
            Session.ApplyMetadata(sheet, meta);
            return sheet;
        }

        private static ReleaseDto Meta(string artist, string album, string title)
        {
            var m = new ReleaseDto { artist = artist, album = album, year = "1999", genre = "g" };
            for (int i = 0; i < 3; i++) m.tracks.Add(new MetaTrackDto { title = title ?? ("Pista " + (i + 1)), artist = artist });
            return m;
        }

        private static void RunOutputChecks()
        {
            Check("N-01: una plantilla de carpeta que sale de outDir (.., absoluta, unidad, UNC, ':') se rechaza",
                () =>
                {
                    var bad = new[]
                    {
                        @"..\escape", @"..\..\Users\x\Desktop\y", "../escape", @"%artist%\..\..\x", @"C:\Users\x\Desktop\y", @"C:y",
                        @"\Users\x", "/x", @"\\server\share\x", @"%artist%:ads", @"%artist%\%album%:$DATA", @"a\\b",
                    };
                    foreach (var t in bad)
                        if (!Unsafe(() => OutputPaths.SafeFolderTemplate(t))) return Fail("aceptó " + t);
                    return true;
                });

            Check("N-01: las plantillas normales de carpeta siguen siendo validas",
                () =>
                {
                    foreach (var t in new[] { RipRequest.DefaultFolderTemplate, @"%artist%\%album%\%artist% - %album%", @"Musica\%artist%\[%year% - ]%album%", "%artist% - %album%" })
                        if (OutputPaths.SafeFolderTemplate(t) != t.Trim().TrimEnd('\\', '/')) return Fail("cambió " + t);
                    return OutputPaths.SafeFolderTemplate(null) == RipRequest.DefaultFolderTemplate && OutputPaths.SafeFolderTemplate("  ") == RipRequest.DefaultFolderTemplate;
                });

            Check("N-01: la plantilla de pistas tambien se normaliza en rip (sin carpetas, '..' ni ':')",
                () =>
                {
                    foreach (var t in new[] { @"..\%title%", @"sub\%title%", "a/%title%", @"C:%title%", "%title%:ads", "%tracknumber%..%title%" })
                        if (!Unsafe(() => OutputPaths.SafeTrackTemplate(t))) return Fail("aceptó " + t);
                    return OutputPaths.SafeTrackTemplate(null) == "%tracknumber%. %title%"
                        && OutputPaths.SafeTrackTemplate("%tracknumber% - %title%") == "%tracknumber% - %title%";
                });

            Check("N-01: rip con una plantilla hostil se niega antes de crear nada, ni siquiera outDir",
                () => WithTempDir(root =>
                {
                    string outDir = Path.Combine(root, "salida");
                    foreach (var req in new[]
                    {
                        new RipRequest { drive = "I", outDir = outDir, folderTemplate = @"..\escape", meta = Meta("A", "B", null) },
                        new RipRequest { drive = "I", outDir = outDir, folderTemplate = @"C:\Users\x\y", meta = Meta("A", "B", null) },
                        new RipRequest { drive = "I", outDir = outDir, trackTemplate = @"..\%title%", meta = Meta("A", "B", null) },
                    })
                    {
                        if (!Unsafe(() => Commands.Rip(req))) return Fail("rip no se negó: " + req.folderTemplate + " / " + req.trackTemplate);
                    }
                    return !Directory.Exists(outDir) && !Directory.Exists(Path.Combine(root, "escape")) && Directory.GetFileSystemEntries(root).Length == 0;
                }));

            Check("N-01: los metadatos no pueden sacar la ruta expandida de outDir (artista '..', con '\\', con unidad)",
                () => WithAlbum((cue, dir, pcm) =>
                {
                    string outDir = Path.Combine(dir, "salida");
                    var metas = new[]
                    {
                        Meta("..", "..", null), Meta(@"..\..\evil", "x", null), Meta(@"C:\evil", "x", null), Meta("x", @"..\..\evil", null),
                        Meta("a", "b", @"..\..\pista"), Meta("a", "b", @"C:\pista"), Meta("a", "b", @"\\srv\share\p"), Meta("a", "b", "p:ads"),
                    };
                    foreach (var meta in metas)
                    {
                        var sheet = NewRipSheet(cue, "%tracknumber%. %title%", meta);
                        try
                        {
                            string path;
                            try { path = OutputPaths.Plan(sheet, outDir, @"%artist%\%album%\%artist% - %album%", false); }
                            catch (UnsafeOutputException) { continue; }
                            var all = new List<string> { path, sheet.OutputDir };
                            all.AddRange(sheet.TrackFilenames.Select(n => Path.Combine(sheet.OutputDir, n)));
                            foreach (var p in all)
                                if (!CueFiles.IsInside(Path.GetFullPath(outDir), Path.GetFullPath(p)))
                                    return Fail("salió de outDir: " + p + " con " + meta.artist + " / " + meta.album + " / " + meta.tracks[0].title);
                        }
                        finally { try { sheet.Close(); } catch { } }
                    }
                    return !Directory.Exists(outDir);
                }));

            Check("N-01: titulos reales con '/', ':' o '?' se limpian y no se rechazan",
                () => WithAlbum((cue, dir, pcm) =>
                {
                    string outDir = Path.Combine(dir, "salida");
                    var sheet = NewRipSheet(cue, "%tracknumber%. %title%", Meta("AC/DC", "Back In Black: Live?", "Who Made Who?"));
                    try
                    {
                        string path = OutputPaths.Plan(sheet, outDir, @"%artist%\%album%\%artist% - %album%", false);
                        return CueFiles.IsInside(Path.GetFullPath(outDir), Path.GetFullPath(path)) ? true : Fail(path);
                    }
                    finally { try { sheet.Close(); } catch { } }
                }));

            Check("N-01: una plantilla normal produce las rutas esperadas dentro de outDir",
                () => WithAlbum((cue, dir, pcm) =>
                {
                    string outDir = Path.Combine(dir, "salida");
                    var sheet = NewRipSheet(cue, "%tracknumber%. %title%", Meta("Artista", "Disco", "Canción"));
                    try
                    {
                        string path = OutputPaths.Plan(sheet, outDir, @"%artist%\%album%\%artist% - %album%", false);
                        string expected = Path.Combine(outDir, "Artista", "Disco", "Artista - Disco.cue");
                        return string.Equals(path, expected, StringComparison.OrdinalIgnoreCase)
                            && sheet.TrackFilenames.Count == 3 && sheet.TrackFilenames[0] == "01. Canción.flac"
                            ? true : Fail(path + " | " + string.Join(",", sheet.TrackFilenames));
                    }
                    finally { try { sheet.Close(); } catch { } }
                }));
        }

        private static bool MakeJunction(string link, string target)
        {
            var info = new System.Diagnostics.ProcessStartInfo("cmd.exe", "/c mklink /J \"" + link + "\" \"" + target + "\"")
            {
                UseShellExecute = false,
                CreateNoWindow = true,
                RedirectStandardOutput = true,
                RedirectStandardError = true,
            };
            using (var p = System.Diagnostics.Process.Start(info))
            {
                p.StandardOutput.ReadToEnd();
                p.StandardError.ReadToEnd();
                p.WaitForExit();
                return p.ExitCode == 0 && Directory.Exists(link);
            }
        }

        // ---------------------------------------------------------------- split

        private static void RunSplitChecks()
        {
            Check("ReadCueLayout cuenta archivos, pistas y el último índice, incluso sin comillas",
                () => WithTempDir(dir =>
                {
                    string cue = Path.Combine(dir, "a.cue");
                    File.WriteAllText(cue, "REM FILE \"falso.flac\" WAVE\r\nFILE \"Uno.flac\" WAVE\r\n  TRACK 01 AUDIO\r\n    INDEX 01 00:00:00\r\n" +
                        "  TRACK 02 AUDIO\r\n    INDEX 00 02:00:00\r\n    INDEX 01 02:00:50\r\nFILE Dos.flac WAVE\r\n  TRACK 03 AUDIO\r\n    INDEX 01 01:00:10\r\n");
                    var layout = Commands.ReadCueLayout(cue);
                    return layout.Files.SequenceEqual(new[] { "Uno.flac", "Dos.flac" }) && layout.Tracks == 3
                        && layout.LastIndexSectors == 2 * 60 * 75 + 50;
                }));

            Check("RequireImageCue acepta una imagen y rechaza lo que ya está por pistas",
                () =>
                {
                    Func<Commands.CueLayout, string> refusal = layout =>
                    {
                        try { Commands.RequireImageCue(layout); return null; }
                        catch (Exception ex) { return ex.Message; }
                    };
                    var image = new Commands.CueLayout { Tracks = 2 };
                    image.Files.Add("a.flac");
                    var perTrack = new Commands.CueLayout { Tracks = 2 };
                    perTrack.Files.AddRange(new[] { "a.flac", "b.flac" });
                    var single = new Commands.CueLayout { Tracks = 1 };
                    single.Files.Add("a.flac");
                    return refusal(image) == null
                        && refusal(perTrack).Contains("ya está separado")
                        && refusal(single).Contains("una sola pista")
                        && refusal(new Commands.CueLayout { Tracks = 2 }).Contains("ningún archivo");
                });

            Check("ReadFlacStreamInfo lee muestras de 36 bits y MD5, salta ID3 y rechaza lo demás",
                () => WithTempDir(dir =>
                {
                    long total = (1L << 33) + 5;
                    var flac = new byte[42];
                    System.Text.Encoding.ASCII.GetBytes("fLaC").CopyTo(flac, 0);
                    flac[7] = 34;
                    flac[20] = 0x42; // rate/channels bits must not leak into the sample count
                    flac[21] = (byte)(0xF0 | total >> 32);
                    flac[22] = (byte)(total >> 24); flac[23] = (byte)(total >> 16); flac[24] = (byte)(total >> 8); flac[25] = (byte)total;
                    for (int i = 0; i < 16; i++) flac[26 + i] = (byte)(i + 1);
                    string plain = Path.Combine(dir, "plain.flac");
                    File.WriteAllBytes(plain, flac);
                    var info = Commands.ReadFlacStreamInfo(plain);
                    if (info == null || info.TotalSamples != total || !info.Md5IsSet || info.Md5[0] != 1 || info.Md5[15] != 16) return false;

                    // A 200-byte ID3v2 tag: its size is syncsafe, so 0x01 0x48 means 1 * 128 + 72.
                    var id3 = new byte[210 + flac.Length];
                    System.Text.Encoding.ASCII.GetBytes("ID3").CopyTo(id3, 0);
                    id3[8] = 1; id3[9] = 72;
                    flac.CopyTo(id3, 210);
                    string tagged = Path.Combine(dir, "tagged.flac");
                    File.WriteAllBytes(tagged, id3);
                    var withId3 = Commands.ReadFlacStreamInfo(tagged);
                    if (withId3 == null || withId3.TotalSamples != total) return false;

                    // The footer flag adds ten more bytes after the tag.
                    var footer = new byte[220 + flac.Length];
                    System.Text.Encoding.ASCII.GetBytes("ID3").CopyTo(footer, 0);
                    footer[5] = 0x10; footer[8] = 1; footer[9] = 72;
                    flac.CopyTo(footer, 220);
                    File.WriteAllBytes(tagged, footer);
                    var withFooter = Commands.ReadFlacStreamInfo(tagged);
                    if (withFooter == null || withFooter.TotalSamples != total) return false;

                    for (int i = 26; i < 42; i++) flac[i] = 0;
                    File.WriteAllBytes(plain, flac);
                    if (Commands.ReadFlacStreamInfo(plain).Md5IsSet) return false;

                    string wav = Path.Combine(dir, "a.wav");
                    File.WriteAllBytes(wav, new byte[100]);
                    string shortFile = Path.Combine(dir, "corto.flac");
                    File.WriteAllBytes(shortFile, System.Text.Encoding.ASCII.GetBytes("fLaC"));
                    return Commands.ReadFlacStreamInfo(wav) == null && Commands.ReadFlacStreamInfo(shortFile) == null;
                }));

            Check("ImageProblem niega el caso real truncado (declara 52:20, termina en 43:12) y sus límites exactos",
                () =>
                {
                    long declared = (52 * 60 + 20) * 44100L, ended = (43 * 60 + 12) * 44100L, lastIndex = (49 * 60 + 8) * 44100L;
                    string real = Commands.ImageProblem(ended, declared, lastIndex);
                    if (real == null || !real.Contains("truncada") || !real.Contains("52:20") || !real.Contains("43:12")) return false;
                    string cue = Commands.ImageProblem(ended, ended, lastIndex);
                    if (cue == null || !cue.Contains("49:08") || !cue.Contains("43:12")) return false;
                    return Commands.ImageProblem(declared - 1, declared, 0) != null        // one sample short
                        && Commands.ImageProblem(1000, 1000, 1000) != null                 // the last track would be empty
                        && Commands.ImageProblem(1001, 1000, 1000) == null
                        && Commands.ImageProblem(declared, declared, lastIndex) == null;
                });

            Check("IdentityProblem exige mismo MD5 y mismas muestras; StreamInfoProblem ignora el MD5 en ceros",
                () =>
                {
                    byte[] a = Enumerable.Repeat((byte)0xAA, 16).ToArray(), b = Enumerable.Repeat((byte)0xBB, 16).ToArray();
                    var image = new Commands.PcmDigest { Md5 = a, Samples = 10 };
                    string differs = Commands.IdentityProblem(image, new Commands.PcmDigest { Md5 = b, Samples = 10 });
                    if (differs == null || !differs.Contains(Commands.ToHex(a)) || !differs.Contains(Commands.ToHex(b))) return false;
                    if (Commands.IdentityProblem(image, new Commands.PcmDigest { Md5 = a, Samples = 11 }) == null) return false;
                    if (Commands.IdentityProblem(image, new Commands.PcmDigest { Md5 = a, Samples = 10 }) != null) return false;

                    var zeros = new Commands.FlacStreamInfo { Md5 = new byte[16], TotalSamples = 10 };
                    string unfinished = Commands.StreamInfoProblem(image, new Commands.FlacStreamInfo { Md5 = new byte[16] });
                    if (unfinished == null || !unfinished.Contains("no declara")) return false;
                    var same = new Commands.FlacStreamInfo { Md5 = a };
                    var other = new Commands.FlacStreamInfo { Md5 = b };
                    string bad = Commands.StreamInfoProblem(image, other);
                    return Commands.StreamInfoProblem(image, null) == null && Commands.StreamInfoProblem(image, zeros) == null
                        && Commands.StreamInfoProblem(image, same) == null && bad != null && bad.Contains("STREAMINFO");
                });

            Check("Los nombres de pista deben ser archivos simples y distintos; la plantilla no admite carpetas",
                () =>
                {
                    bool templateRefused = true;
                    foreach (var bad in new[] { "sub\\%title%", "sub/%title%", "..%title%" })
                    {
                        try { Commands.NormalizeTrackTemplate(bad); templateRefused = false; }
                        catch (Exception ex) { templateRefused &= ex.Message.Contains("plantilla"); }
                    }
                    return templateRefused
                        && Commands.NormalizeTrackTemplate(null) == "%tracknumber%. %title%"
                        && Commands.NormalizeTrackTemplate("  ") == "%tracknumber%. %title%"
                        && Commands.NormalizeTrackTemplate("%title%") == "%title%"
                        && Commands.TrackNamesProblem(new List<string> { "a.cue", "1.flac", "2.flac" }) == null
                        && Commands.TrackNamesProblem(new List<string> { "1.flac", "1.FLAC" }).Contains("repite")
                        && Commands.TrackNamesProblem(new List<string> { "x\\1.flac" }).Contains("inválido")
                        && Commands.TrackNamesProblem(new List<string> { "" }).Contains("inválido");
                });

            Check("RequireNoCollision nombra el archivo ajeno y deja pasar los que se mueven, sin distinguir mayúsculas",
                () => WithTempDir(dir =>
                {
                    File.WriteAllText(Path.Combine(dir, "Album.cue"), "x");
                    File.WriteAllText(Path.Combine(dir, "01. Ajena.flac"), "x");
                    Directory.CreateDirectory(Path.Combine(dir, "02. Carpeta.flac"));
                    var album = new List<string> { Path.Combine(dir, "Album.cue") };
                    Commands.RequireNoCollision(dir, new[] { "ALBUM.CUE", "03. Libre.flac" }, album);
                    Func<string, bool> refused = name =>
                    {
                        try { Commands.RequireNoCollision(dir, new[] { "03. Libre.flac", name }, album); return false; }
                        catch (IOException ex) { return ex.Message.Contains(name); }
                    };
                    return refused("01. Ajena.flac") && refused("02. Carpeta.flac");
                }));

            Check("La carpeta temporal ocupada se rechaza intacta; la limpieza respeta la carpeta que ya existía",
                () => WithTempDir(dir =>
                {
                    string staging = Path.Combine(dir, "_rayao_separando");
                    if (!Commands.RequireFreeStaging(staging)) return false;
                    Directory.CreateDirectory(staging);
                    if (Commands.RequireFreeStaging(staging)) return false;
                    string occupant = Path.Combine(staging, "ajeno.txt");
                    File.WriteAllText(occupant, "ajeno");
                    try { Commands.RequireFreeStaging(staging); return false; }
                    catch (Exception ex) { if (!ex.Message.Contains(staging)) return false; }
                    if (File.ReadAllText(occupant) != "ajeno") return false;

                    Commands.CleanStaging(staging, createdByThisRun: false);
                    if (File.Exists(occupant) || !Directory.Exists(staging)) return false;
                    File.WriteAllText(occupant, "x");
                    Commands.CleanStaging(staging, createdByThisRun: true);
                    return !Directory.Exists(staging);
                }));

            Check("SwapInPlace con otro nombre de resguardo mueve imagen, cue, accurip y m3u; log y folder.jpg se quedan",
                () => WithTempDir(dir =>
                {
                    string cue = Path.Combine(dir, "Album.cue");
                    File.WriteAllText(cue, "FILE \"Album.flac\" WAVE\n");
                    foreach (var f in new[] { "Album.flac", "Album.accurip", "Album.m3u", "Album.log", "folder.jpg" })
                        File.WriteAllText(Path.Combine(dir, f), "viejo");
                    string staging = Path.Combine(dir, "_rayao_separando");
                    Directory.CreateDirectory(staging);
                    File.WriteAllText(Path.Combine(staging, "01. Uno.flac"), "nuevo");
                    File.WriteAllText(Path.Combine(staging, "Album.cue"), "nuevo");
                    string keep = Commands.SwapInPlace(dir, staging, Commands.AlbumFiles(cue), "original (imagen completa)");
                    return keep == Path.Combine(dir, "original (imagen completa)")
                        && new[] { "Album.flac", "Album.cue", "Album.accurip", "Album.m3u" }.All(f => File.Exists(Path.Combine(keep, f)))
                        && File.ReadAllText(Path.Combine(dir, "Album.cue")) == "nuevo"
                        && File.ReadAllText(Path.Combine(dir, "01. Uno.flac")) == "nuevo"
                        && File.ReadAllText(Path.Combine(dir, "Album.log")) == "viejo" && File.ReadAllText(Path.Combine(dir, "folder.jpg")) == "viejo"
                        && !File.Exists(Path.Combine(dir, "Album.flac")) && !File.Exists(Path.Combine(dir, "Album.accurip")) && !File.Exists(Path.Combine(dir, "Album.m3u"))
                        && !Directory.Exists(staging) && !Directory.Exists(Path.Combine(dir, "original (con errores)"));
                }));

            Check("SwapInPlace avisa qué archivos quedaron fuera de lugar si la reversión también falla",
                () => WithTempDir(dir =>
                {
                    string cue = Path.Combine(dir, "Album.cue");
                    File.WriteAllText(cue, "FILE \"Album.flac\" WAVE\n");
                    File.WriteAllText(Path.Combine(dir, "Album.flac"), "viejo");
                    string staging = Path.Combine(dir, "_rayao_separando");
                    Directory.CreateDirectory(staging);
                    File.WriteAllText(Path.Combine(staging, "01. Uno.flac"), "nuevo");
                    int calls = 0;
                    Action<string, string> move = (from, to) =>
                    {
                        calls++;
                        if (calls >= 3) throw new IOException("fallo inyectado");
                        File.Move(from, to);
                    };
                    try { Commands.SwapInPlace(dir, staging, Commands.AlbumFiles(cue), "resguardo", move); return false; }
                    catch (IOException ex) { return ex.Message.Contains("revertir") && ex.Message.Contains("Album.flac"); }
                }));

            Check("La configuración de split no genera un log de ripeo falso",
                () =>
                {
                    // Today CUETools only honors this for a CD source, so no end-to-end check can
                    // tell. The contract asks for the option anyway, so it is pinned here.
                    var config = Commands.NewSplitConfig("%title%");
                    return !config.createEACLOG && config.trackFilenameFormat == "%title%";
                });

            Check("HashPcm atiende stop entre búferes, sin decodificar lo que falta",
                () => WithAlbum((cue, dir, pcm) =>
                {
                    int reads = 0;
                    try
                    {
                        Commands.HashPcm(new[] { Path.Combine(dir, "Album.flac") }, Session.NewConfig(), n =>
                        {
                            reads++;
                            Commands.Control("stop");
                        });
                        return Fail("ignoró stop");
                    }
                    catch (StopException) { return reads == 1 ? true : Fail("siguió leyendo: " + reads); }
                    finally { Commands.ClearStopRequest(); }
                }));

            Check("El progreso de split nunca retrocede ni pasa de 100",
                () =>
                {
                    var seen = new List<double>();
                    var reporter = new Commands.SplitProgressReporter(e => seen.Add(e.percent));
                    reporter.Report(50, "a", force: true);
                    reporter.Report(40, "b", force: true);
                    reporter.Report(150, "c", force: true);
                    return seen.SequenceEqual(new double[] { 50, 50, 100 });
                });

            // ---- end to end, on a synthetic image encoded with the rip's own codec

            Check("split separa, verifica, etiqueta y deja los originales a salvo",
                () => WithAlbum((cue, dir, pcm) =>
                {
                    var events = new List<SplitProgressEvent>();
                    string originalImage = FileMd5(Path.Combine(dir, "Album.flac")), originalCue = FileMd5(cue);
                    var outcome = Commands.Split(cue, null, true, events.Add);
                    string keep = Path.Combine(dir, "original (imagen completa)");

                    // The hash is compared with the generator's own bytes, not with the engine's reader.
                    string expected = Commands.ToHex(System.Security.Cryptography.MD5.Create().ComputeHash(pcm));
                    if (outcome.tracks != 3 || outcome.keepDir != keep || outcome.cuePath != cue) return Fail("resultado");
                    if (outcome.pcmMd5 != expected || outcome.streamInfoMd5 != expected) return Fail("md5");

                    string[] tracks = { "01. Uno.flac", "02. Dos.flac", "03. Tres.flac" };
                    var audio = Commands.CueAudioFiles(cue).Select(Path.GetFileName).ToList();
                    if (!audio.SequenceEqual(tracks)) return Fail("cue: " + string.Join("|", audio));
                    string newCue = File.ReadAllText(cue);
                    if (!newCue.Contains("REM ACCURATERIPID 000a1b2c-003d4e5f-12345678") || !newCue.Contains("REM DATE 1999") || !newCue.Contains("ISRC USAAA0000002"))
                        return Fail("el cue nuevo perdió datos del original");
                    if (!tracks.All(t => File.Exists(Path.Combine(dir, t)))) return Fail("pistas");
                    if (Directory.Exists(Path.Combine(dir, "_rayao_separando"))) return Fail("temporal");
                    if (File.Exists(Path.Combine(dir, "Album.flac")) || File.Exists(Path.Combine(dir, "Album.accurip")) || File.Exists(Path.Combine(dir, "Album.m3u")))
                        return Fail("originales fuera de resguardo");
                    if (FileMd5(Path.Combine(keep, "Album.flac")) != originalImage || FileMd5(Path.Combine(keep, "Album.cue")) != originalCue)
                        return Fail("originales alterados");
                    if (!File.Exists(Path.Combine(keep, "Album.accurip")) || !File.Exists(Path.Combine(keep, "Album.m3u"))) return Fail("hermanos");
                    if (File.ReadAllText(Path.Combine(dir, "Album.log")) != "log" || File.ReadAllText(Path.Combine(dir, "folder.jpg")) != "portada")
                        return Fail("log o folder.jpg");

                    // Nothing else may appear next to the tracks: no fake log, no extracted art, no accurip.
                    var present = Directory.GetFiles(dir).Select(Path.GetFileName).OrderBy(x => x, StringComparer.Ordinal).ToList();
                    if (!present.SequenceEqual(new[] { "01. Uno.flac", "02. Dos.flac", "03. Tres.flac", "Album.cue", "Album.log", "folder.jpg" }))
                        return Fail("archivos: " + string.Join("|", present));

                    // Gaps appended: track 1 holds its own audio plus the gap before track 2.
                    var config = Session.NewConfig();
                    long[] lengths = tracks.Select(t => Commands.HashPcm(new[] { Path.Combine(dir, t) }, config).Samples).ToArray();
                    if (!lengths.All(n => n == TrackSectors * 588)) return Fail("largos: " + string.Join(",", lengths));

                    using (var f = TagLib.File.Create(new TagLib.File.LocalFileAbstraction(Path.Combine(dir, "02. Dos.flac"))))
                    {
                        var xiph = (TagLib.Ogg.XiphComment)f.GetTag(TagLib.TagTypes.Xiph);
                        if (f.Tag.Title != "Dos" || f.Tag.Performers.FirstOrDefault() != "Artista" || f.Tag.Album != "Álbum sintético" || f.Tag.Year != 1999)
                            return Fail("etiquetas: " + f.Tag.Title + "/" + f.Tag.Album + "/" + f.Tag.Year);
                        if (xiph.GetFirstField("TRACKNUMBER") != "02" || xiph.GetFirstField("DISCNUMBER") != "2" || xiph.GetFirstField("ISRC") != "USAAA0000002")
                            return Fail("etiquetas de disco");
                        if (xiph.GetField("CUESHEET").Length != 0) return Fail("cuesheet de imagen en una pista");
                        if (f.Tag.Pictures.Length != 1 || !f.Tag.Pictures[0].Data.Data.SequenceEqual(CoverBytes)) return Fail("portada");
                    }

                    // The new cue must open the way verify and repair open it, with the same disc TOC.
                    string tocAfter, tocBefore;
                    int trackCount;
                    var after = new CUESheet(Session.NewConfig());
                    try { after.Open(cue); tocAfter = after.TOC.TOCID; trackCount = after.TrackCount; } finally { after.Close(); }
                    var before = new CUESheet(Session.NewConfig());
                    try { before.Open(Path.Combine(keep, "Album.cue")); tocBefore = before.TOC.TOCID; } finally { before.Close(); }
                    if (trackCount != 3 || tocAfter != tocBefore) return Fail("toc " + tocAfter + " contra " + tocBefore);

                    bool ordered = events.Zip(events.Skip(1), (x, y) => x.percent <= y.percent).All(ok => ok);
                    if (!ordered || events.First().percent != 0 || events.Last().percent != 100) return Fail("progreso");
                    return true;
                }));

            Check("split --no-cover no incrusta portada y respeta la plantilla",
                () => WithAlbum((cue, dir, pcm) =>
                {
                    Commands.Split(cue, "%title%", false, null);
                    string track = Path.Combine(dir, "Dos.flac");
                    if (!File.Exists(track)) return Fail("plantilla");
                    using (var f = TagLib.File.Create(new TagLib.File.LocalFileAbstraction(track)))
                        return f.Tag.Pictures.Length == 0;
                }));

            Check("split conserva el audio previo a la pista 1 (HTOA corto) y lo deja primero en el cue",
                () => WithAlbum((cue, dir, pcm) =>
                {
                    var outcome = Commands.Split(cue, null, true, null);
                    var audio = Commands.CueAudioFiles(cue);
                    var config = Session.NewConfig();
                    return outcome.tracks == 3 && audio.Count == 4
                        && Commands.HashPcm(new[] { audio[0] }, config).Samples == 150 * 588;
                }, pregapSectors: 150));

            Check("split separa un cue ANSI, aunque CUETools deje abierto un lector sobre él",
                () => WithAlbum((cue, dir, pcm) =>
                {
                    var ansi = System.Text.Encoding.Default;
                    File.WriteAllBytes(cue, ansi.GetBytes(File.ReadAllText(cue)));
                    var hooks = new Commands.SplitHooks
                    {
                        // The same abandoned reader, late enough that no collection during the
                        // encode can have finalized it by chance.
                        afterTracksWritten = staging => CUESheet.StreamReader_UTF_ANSI(cue).Dispose(),
                    };
                    var outcome = Commands.Split(cue, null, true, null, hooks);
                    if (!File.Exists(Path.Combine(outcome.keepDir, "Album.cue"))) return Fail("cue sin mover");
                    using (var f = TagLib.File.Create(new TagLib.File.LocalFileAbstraction(Path.Combine(dir, "01. Uno.flac"))))
                        return f.Tag.Album == "Álbum sintético" ? true : Fail("álbum: " + f.Tag.Album);
                }));

            Check("split no reutiliza una carpeta de resguardo que ya existe",
                () => WithAlbum((cue, dir, pcm) =>
                {
                    string previous = Path.Combine(dir, "original (imagen completa)");
                    Directory.CreateDirectory(previous);
                    File.WriteAllText(Path.Combine(previous, "ajeno.txt"), "ajeno");
                    var outcome = Commands.Split(cue, null, true, null);
                    return outcome.keepDir == previous + " (2)" && File.Exists(Path.Combine(outcome.keepDir, "Album.flac"))
                        && Directory.GetFiles(previous).Length == 1;
                }));

            Check("split niega una imagen cuyos frames terminan antes de lo declarado, sin relleno ni pistas (caso The Strokes)",
                () => WithAlbum((cue, dir, pcm) =>
                {
                    // Frames valid up to a frame boundary inside the last track, so the cue alone
                    // cannot tell; MD5 in zeros; STREAMINFO still declaring the whole disc.
                    string image = Path.Combine(dir, "Album.flac");
                    File.Delete(image);
                    int sectors = TrackSectors * 3;
                    WriteFlac(image, pcm.Take(sectors * 5 / 6 * 588 * 4).ToArray());
                    PatchStreamInfo(image, sectors * 588L, new byte[16]);
                    string message = RefusalLeavesAlbumIntact(cue, dir);
                    return message != null && message.Contains("truncada") ? true : Fail(message);
                }));

            Check("split niega una imagen cortada a mitad de un frame",
                () => WithAlbum((cue, dir, pcm) =>
                {
                    string image = Path.Combine(dir, "Album.flac");
                    var bytes = File.ReadAllBytes(image);
                    File.WriteAllBytes(image, bytes.Take(bytes.Length * 2 / 3).ToArray());
                    PatchStreamInfo(image, TrackSectors * 3 * 588L, new byte[16]);
                    string message = RefusalLeavesAlbumIntact(cue, dir);
                    return message != null && message.Contains("de 0:06") ? true : Fail(message);
                }));

            Check("split niega una imagen con un frame dañado aunque su MD5 esté en ceros",
                () => WithAlbum((cue, dir, pcm) =>
                {
                    string image = Path.Combine(dir, "Album.flac");
                    var bytes = File.ReadAllBytes(image);
                    for (int i = 0; i < 16; i++) bytes[bytes.Length / 2 + i] ^= 0x5A;
                    File.WriteAllBytes(image, bytes);
                    PatchStreamInfo(image, TrackSectors * 3 * 588L, new byte[16]);
                    string message = RefusalLeavesAlbumIntact(cue, dir);
                    return message != null && message.Contains("decodificar") ? true : Fail(message);
                }));

            Check("split niega una imagen cuyo audio no coincide con el MD5 de STREAMINFO",
                () => WithAlbum((cue, dir, pcm) =>
                {
                    PatchStreamInfo(Path.Combine(dir, "Album.flac"), TrackSectors * 3 * 588L, Enumerable.Repeat((byte)0x77, 16).ToArray());
                    string message = RefusalLeavesAlbumIntact(cue, dir);
                    return message != null && message.Contains("STREAMINFO") ? true : Fail(message);
                }));

            Check("split niega una imagen consistente que no llega a la última pista del cue",
                () => WithAlbum((cue, dir, pcm) =>
                {
                    File.WriteAllText(cue, File.ReadAllText(cue) + "  TRACK 04 AUDIO\r\n    INDEX 01 59:00:00\r\n", new System.Text.UTF8Encoding(true));
                    string message = RefusalLeavesAlbumIntact(cue, dir);
                    return message != null && message.Contains("no llega") && message.Contains("59:00") ? true : Fail(message);
                }));

            Check("split niega un cue por pistas y una imagen que no existe",
                () => WithAlbum((cue, dir, pcm) =>
                {
                    File.WriteAllText(Path.Combine(dir, "Otra.flac"), "x");
                    string album = File.ReadAllText(cue);
                    File.WriteAllText(cue, album.Replace("  TRACK 02 AUDIO", "FILE \"Otra.flac\" WAVE\r\n  TRACK 02 AUDIO"), new System.Text.UTF8Encoding(true));
                    string message = RefusalLeavesAlbumIntact(cue, dir);
                    if (message == null || !message.Contains("ya está separado")) return Fail(message);
                    File.WriteAllText(cue, album.Replace("Album.flac", "NoExiste.flac"), new System.Text.UTF8Encoding(true));
                    message = RefusalLeavesAlbumIntact(cue, dir);
                    return message != null && message.Contains("NoExiste.flac") ? true : Fail(message);
                }));

            Check("split acepta un cue que nombra el .wav original de la imagen",
                () => WithAlbum((cue, dir, pcm) =>
                {
                    File.WriteAllText(cue, File.ReadAllText(cue).Replace("\"Album.flac\"", "\"Album.wav\""), new System.Text.UTF8Encoding(true));
                    var outcome = Commands.Split(cue, null, true, null);
                    return outcome.tracks == 3 && File.Exists(Path.Combine(outcome.keepDir, "Album.flac")) ? true : Fail("tracks " + outcome.tracks);
                }));

            Check("split acepta un cue con el nombre de la imagen sin comillas",
                () => WithAlbum((cue, dir, pcm) =>
                {
                    File.WriteAllText(cue, File.ReadAllText(cue).Replace("\"Album.flac\"", "Album.flac"), new System.Text.UTF8Encoding(true));
                    var outcome = Commands.Split(cue, null, true, null);
                    return outcome.tracks == 3 && File.Exists(Path.Combine(outcome.keepDir, "Album.flac")) ? true : Fail("tracks " + outcome.tracks);
                }));

            Check("CueAudioFiles prefiere el nombre exacto antes que el FLAC del mismo nombre",
                () => WithTempDir(dir =>
                {
                    string cue = Path.Combine(dir, "a.cue");
                    File.WriteAllText(Path.Combine(dir, "x.wav"), "w");
                    File.WriteAllText(Path.Combine(dir, "x.flac"), "f");
                    File.WriteAllText(cue, "FILE \"x.wav\" WAVE\r\n");
                    return Path.GetFileName(Commands.CueAudioFiles(cue).Single()) == "x.wav";
                }));

            Check("split falla antes de mover nada si una pista nueva chocaría, nombrando el archivo",
                () => WithAlbum((cue, dir, pcm) =>
                {
                    File.WriteAllText(Path.Combine(dir, "02. Dos.flac"), "ajeno");
                    bool encoded = false;
                    var hooks = new Commands.SplitHooks { beforeTagging = staging => encoded = true };
                    string message = RefusalLeavesAlbumIntact(cue, dir, hooks);
                    if (message == null || !message.Contains("02. Dos.flac")) return Fail(message);
                    return encoded ? Fail("codificó antes de ver el choque") : true;
                }));

            Check("split vuelve a comprobar choques tras codificar, antes del primer movimiento",
                () => WithAlbum((cue, dir, pcm) =>
                {
                    int moves = 0;
                    string late = Path.Combine(dir, "02. Dos.flac");
                    var hooks = new Commands.SplitHooks
                    {
                        afterTracksWritten = staging => File.WriteAllText(late, "ajeno"),
                        move = (from, to) => { moves++; File.Move(from, to); },
                    };
                    string message = null;
                    try { Commands.Split(cue, null, true, null, hooks); }
                    catch (IOException ex) { message = ex.Message; }
                    if (message == null || !message.Contains("Rayao no sobrescribe")) return Fail(message);
                    return moves == 0 && File.ReadAllText(late) == "ajeno" && File.Exists(Path.Combine(dir, "Album.flac"))
                        && !Directory.Exists(Path.Combine(dir, "_rayao_separando")) ? true : Fail("movió " + moves);
                }));

            Check("split niega un cue que nombra una imagen fuera de su carpeta",
                () => WithAlbum((cue, dir, pcm) =>
                {
                    string sub = Path.Combine(dir, "sub");
                    Directory.CreateDirectory(sub);
                    string inner = Path.Combine(sub, "Album.cue");
                    File.WriteAllText(inner, File.ReadAllText(cue).Replace("\"Album.flac\"", "\"..\\Album.flac\""), new System.Text.UTF8Encoding(true));
                    string message = RefusalLeavesAlbumIntact(inner, dir);
                    return message != null && message.Contains("sale de la carpeta del cue") ? true : Fail(message);
                }));

            Check("split niega una plantilla que daría el mismo nombre a dos pistas",
                () => WithAlbum((cue, dir, pcm) =>
                {
                    File.WriteAllText(cue, File.ReadAllText(cue).Replace("TITLE \"Tres\"", "TITLE \"Dos\""), new System.Text.UTF8Encoding(true));
                    var before = Snapshot(dir);
                    try { Commands.Split(cue, "%title%", true, null); return Fail("no se negó"); }
                    catch (Exception ex)
                    {
                        if (!ex.Message.Contains("repite")) return Fail(ex.Message);
                    }
                    return Snapshot(dir).SequenceEqual(before) ? true : Fail("tocó algo");
                }));

            Check("split no reemplaza nada si una pista no se pudo etiquetar",
                () => WithAlbum((cue, dir, pcm) =>
                {
                    var hooks = new Commands.SplitHooks { beforeTagging = staging => File.Delete(Path.Combine(staging, "02. Dos.flac")) };
                    string message = RefusalLeavesAlbumIntact(cue, dir, hooks);
                    return message != null && message.Contains("etiquetar") && message.Contains("02. Dos.flac") ? true : Fail(message);
                }));

            Check("split falla con la carpeta temporal ocupada sin borrar lo ajeno",
                () => WithAlbum((cue, dir, pcm) =>
                {
                    string staging = Path.Combine(dir, "_rayao_separando");
                    Directory.CreateDirectory(staging);
                    File.WriteAllText(Path.Combine(staging, "ajeno.txt"), "ajeno");
                    string message = RefusalLeavesAlbumIntact(cue, dir);
                    return message != null && message.Contains("_rayao_separando") ? true : Fail(message);
                }));

            Check("split no toca nada si las pistas nuevas no dan el mismo MD5",
                () => WithAlbum((cue, dir, pcm) =>
                {
                    var hooks = new Commands.SplitHooks
                    {
                        afterTracksWritten = staging =>
                        {
                            // Same length and valid FLAC, one sample off: only the hash can tell.
                            var tampered = pcm.Skip(TrackSectors * 588 * 4).Take(TrackSectors * 588 * 4).ToArray();
                            tampered[1000] ^= 1;
                            string track = Path.Combine(staging, "02. Dos.flac");
                            File.Delete(track);
                            WriteFlac(track, tampered);
                        },
                    };
                    string message = RefusalLeavesAlbumIntact(cue, dir, hooks);
                    return message != null && message.Contains("idénticas") ? true : Fail(message);
                }));

            Check("split revierte todo si falla un movimiento a mitad del reemplazo",
                () => WithAlbum((cue, dir, pcm) =>
                {
                    var hooks = new Commands.SplitHooks
                    {
                        move = (from, to) =>
                        {
                            if (Path.GetFileName(to) == "03. Tres.flac" && Path.GetDirectoryName(to) == dir)
                                throw new IOException("fallo inyectado");
                            File.Move(from, to);
                        },
                    };
                    string message = RefusalLeavesAlbumIntact(cue, dir, hooks);
                    return message != null && message.Contains("fallo inyectado") ? true : Fail(message);
                }));

            Check("split espera a un archivo bloqueado por otro programa en vez de abortar el reemplazo",
                () => WithAlbum((cue, dir, pcm) =>
                {
                    string image = Path.Combine(dir, "Album.flac");
                    FileStream held = null;
                    var hooks = new Commands.SplitHooks
                    {
                        afterTracksWritten = staging =>
                        {
                            held = new FileStream(image, FileMode.Open, FileAccess.Read, FileShare.None);
                            var lockHolder = held;
                            new Thread(() => { Thread.Sleep(1500); lockHolder.Dispose(); }) { IsBackground = true }.Start();
                        },
                    };
                    var outcome = Commands.Split(cue, null, true, null, hooks);
                    return File.Exists(Path.Combine(outcome.keepDir, "Album.flac"));
                }));

            Check("split atiende stop: limpia lo escrito y no toca los originales",
                () => WithAlbum((cue, dir, pcm) =>
                {
                    // Twice: during the image check, and with tracks already in the staging folder.
                    var before = Snapshot(dir);
                    Commands.Control("stop");
                    try { Commands.Split(cue, null, true, null); return Fail("ignoró stop antes de empezar"); }
                    catch (StopException) { }
                    finally { Commands.ClearStopRequest(); }
                    if (!Snapshot(dir).SequenceEqual(before)) return Fail("tocó algo");

                    var hooks = new Commands.SplitHooks { afterTracksWritten = staging => Commands.Control("stop") };
                    try { Commands.Split(cue, null, true, null, hooks); return Fail("ignoró stop"); }
                    catch (StopException) { }
                    finally { Commands.ClearStopRequest(); }
                    if (!Snapshot(dir).SequenceEqual(before)) return Fail("no limpió");

                    // At the two later boundaries: before encoding starts, and just before the swap.
                    bool encoded = false;
                    var noEncode = new Commands.SplitHooks { beforeTagging = staging => encoded = true };
                    Action<SplitProgressEvent> stopAtOpen = e => { if (e.text.StartsWith("Abriendo")) Commands.Control("stop"); };
                    try { Commands.Split(cue, null, true, stopAtOpen, noEncode); return Fail("ignoró stop al abrir"); }
                    catch (StopException) { }
                    finally { Commands.ClearStopRequest(); }
                    if (encoded || !Snapshot(dir).SequenceEqual(before)) return Fail("siguió tras stop al abrir");

                    Action<SplitProgressEvent> stopAtSwap = e => { if (e.text.StartsWith("Reemplazando")) Commands.Control("stop"); };
                    try { Commands.Split(cue, null, true, stopAtSwap); return Fail("ignoró stop antes del reemplazo"); }
                    catch (StopException) { }
                    finally { Commands.ClearStopRequest(); }
                    return Snapshot(dir).SequenceEqual(before) ? true : Fail("reemplazó tras stop");
                }));

            Check("El comando split de la línea de órdenes emite split-done, y al negarse da error con salida distinta de cero",
                () => WithAlbum((cue, dir, pcm) =>
                {
                    string image = Path.Combine(dir, "Album.flac");
                    var original = File.ReadAllBytes(image);
                    File.WriteAllBytes(image, original.Take(original.Length / 2).ToArray());
                    int code;
                    var lines = RunEngine("split --cue \"" + cue + "\"", null, out code);
                    if (code == 0 || (string)lines.Last()["ev"] != "error" || !File.Exists(image)) return Fail("negativa: " + code);

                    File.WriteAllBytes(image, original);
                    lines = RunEngine("split --cue \"" + cue + "\" --track-template \"%tracknumber% %title%\" --no-cover", null, out code);
                    var done = lines.Last();
                    if (code != 0 || (string)done["ev"] != "split-done") return Fail("salida " + code + ": " + (string)done["ev"]);
                    if (Convert.ToInt32(done["tracks"]) != 3 || !(bool)done["pcmVerified"] || (string)done["cuePath"] != cue
                        || (string)done["keepDir"] != Path.Combine(dir, "original (imagen completa)"))
                        return Fail("campos de split-done");
                    if (lines.Count < 3 || (string)lines[0]["ev"] != "split-progress") return Fail("progreso");
                    if (!File.Exists(Path.Combine(dir, "02 Dos.flac"))) return Fail("plantilla por CLI");
                    using (var f = TagLib.File.Create(new TagLib.File.LocalFileAbstraction(Path.Combine(dir, "02 Dos.flac"))))
                        return f.Tag.Pictures.Length == 0 ? true : Fail("--no-cover por CLI");
                }));

            Check("El comando split lee stop por stdin, informa stopped y sale limpio",
                () => WithAlbum((cue, dir, pcm) =>
                {
                    var before = Snapshot(dir);
                    int code;
                    var lines = RunEngine("split --cue \"" + cue + "\"", "stop", out code);
                    return code == 0 && (string)lines.Last()["ev"] == "stopped" && Snapshot(dir).SequenceEqual(before);
                }));
        }

        private const int TrackSectors = 150;
        private static readonly byte[] CoverBytes = { 0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 1, 2, 3, 4, 5, 6, 7, 8 };

        private static bool Fail(string why)
        {
            _lastFailure = why;
            return false;
        }

        /// <summary>
        /// A folder with a 3-track image (2 seconds each), its cue and the files around it,
        /// as a real rip leaves them. Passes the PCM bytes the image was encoded from.
        /// </summary>
        private static bool WithAlbum(Func<string, string, byte[], bool> body, int pregapSectors = 0)
        {
            return WithTempDir(dir =>
            {
                byte[] pcm = SyntheticPcm((TrackSectors * 3 + pregapSectors) * 588);
                string image = Path.Combine(dir, "Album.flac");
                WriteFlac(image, pcm);
                using (var f = TagLib.File.Create(new TagLib.File.LocalFileAbstraction(image)))
                {
                    f.Tag.Pictures = new TagLib.IPicture[] { new TagLib.Picture { Data = new TagLib.ByteVector(CoverBytes), MimeType = "image/png", Type = TagLib.PictureType.FrontCover } };
                    f.Save();
                }
                string cue = Path.Combine(dir, "Album.cue");
                Func<int, string> msf = sectors => string.Format("{0:00}:{1:00}:{2:00}", sectors / 4500, sectors / 75 % 60, sectors % 75);
                string text = "REM ACCURATERIPID 000a1b2c-003d4e5f-12345678\r\nREM DATE 1999\r\nREM DISCNUMBER 2\r\nREM TOTALDISCS 3\r\nPERFORMER \"Artista\"\r\nTITLE \"Álbum sintético\"\r\nFILE \"Album.flac\" WAVE\r\n";
                string[] titles = { "Uno", "Dos", "Tres" };
                for (int i = 0; i < 3; i++)
                {
                    int start = pregapSectors + i * TrackSectors;
                    text += "  TRACK 0" + (i + 1) + " AUDIO\r\n    PERFORMER \"Artista\"\r\n    TITLE \"" + titles[i] + "\"\r\n    ISRC USAAA000000" + (i + 1) + "\r\n";
                    if (i == 0 && pregapSectors > 0) text += "    INDEX 00 00:00:00\r\n";
                    if (i > 0) text += "    INDEX 00 " + msf(start - 30) + "\r\n";
                    text += "    INDEX 01 " + msf(start) + "\r\n";
                }
                File.WriteAllText(cue, text, new System.Text.UTF8Encoding(true));
                File.WriteAllText(Path.Combine(dir, "Album.accurip"), "accurip");
                File.WriteAllText(Path.Combine(dir, "Album.m3u"), "m3u");
                File.WriteAllText(Path.Combine(dir, "Album.log"), "log");
                File.WriteAllText(Path.Combine(dir, "folder.jpg"), "portada");
                return body(cue, dir, pcm);
            });
        }

        /// <summary>Stereo 16-bit, a tone plus noise from a fixed generator: reproducible and not trivially compressible.</summary>
        private static byte[] SyntheticPcm(int samples)
        {
            var bytes = new byte[samples * 4];
            uint noise = 12345;
            for (int i = 0; i < samples; i++)
            {
                noise = noise * 1664525 + 1013904223;
                short left = (short)(8000 * Math.Sin(i * 0.031) + (noise >> 24));
                short right = (short)(5000 * Math.Sin(i * 0.017) - (noise >> 26));
                bytes[i * 4] = (byte)left; bytes[i * 4 + 1] = (byte)(left >> 8);
                bytes[i * 4 + 2] = (byte)right; bytes[i * 4 + 3] = (byte)(right >> 8);
            }
            return bytes;
        }

        private static void WriteFlac(string path, byte[] pcm)
        {
            int samples = pcm.Length / 4;
            var dest = AudioReadWrite.GetAudioDest(AudioEncoderType.Lossless, path, AudioPCMConfig.RedBook, samples, 0, ".flac", Session.NewConfig());
            var buffer = new AudioBuffer(AudioPCMConfig.RedBook, samples);
            buffer.Prepare(pcm, samples);
            dest.Write(buffer);
            dest.Close();
        }

        /// <summary>Rewrites what STREAMINFO declares: the total sample count and the MD5.</summary>
        private static void PatchStreamInfo(string path, long totalSamples, byte[] md5)
        {
            using (var fs = new FileStream(path, FileMode.Open, FileAccess.ReadWrite))
            {
                var head = new byte[42];
                fs.Read(head, 0, head.Length);
                head[21] = (byte)(head[21] & 0xF0 | (int)(totalSamples >> 32));
                head[22] = (byte)(totalSamples >> 24); head[23] = (byte)(totalSamples >> 16);
                head[24] = (byte)(totalSamples >> 8); head[25] = (byte)totalSamples;
                md5.CopyTo(head, 26);
                fs.Position = 0;
                fs.Write(head, 0, head.Length);
            }
        }

        /// <summary>The refusal's message; null when Split did not refuse or the folder changed in any way.</summary>
        private static string RefusalLeavesAlbumIntact(string cue, string dir, Commands.SplitHooks hooks = null)
        {
            var before = Snapshot(dir);
            string message = null;
            try { Commands.Split(cue, null, true, null, hooks); }
            catch (StopException) { throw; }
            catch (Exception ex) { message = ex.Message; }
            if (message == null) { _lastFailure = "no se negó"; return null; }
            if (!Snapshot(dir).SequenceEqual(before)) { _lastFailure = "la carpeta cambió tras: " + message; return null; }
            return message;
        }

        /// <summary>Every file and folder under dir, each file with the hash of its contents.</summary>
        private static List<string> Snapshot(string dir)
        {
            var entries = new List<string>();
            foreach (var d in Directory.GetDirectories(dir, "*", SearchOption.AllDirectories)) entries.Add(d);
            foreach (var f in Directory.GetFiles(dir, "*", SearchOption.AllDirectories)) entries.Add(f + " " + FileMd5(f));
            entries.Sort(StringComparer.Ordinal);
            return entries;
        }

        private static string FileMd5(string path)
        {
            using (var md5 = System.Security.Cryptography.MD5.Create())
            using (var fs = File.OpenRead(path))
                return Commands.ToHex(md5.ComputeHash(fs));
        }

        /// <summary>Runs this same executable as the shell would; returns its JSON lines.</summary>
        private static List<Dictionary<string, object>> RunEngine(string arguments, string stdin, out int exitCode)
        {
            var info = new System.Diagnostics.ProcessStartInfo(System.Reflection.Assembly.GetEntryAssembly().Location, arguments)
            {
                UseShellExecute = false,
                RedirectStandardInput = true,
                RedirectStandardOutput = true,
                RedirectStandardError = true,
                StandardOutputEncoding = new System.Text.UTF8Encoding(false),
            };
            using (var process = System.Diagnostics.Process.Start(info))
            {
                process.ErrorDataReceived += (s, e) => { };
                process.BeginErrorReadLine();
                if (stdin != null) process.StandardInput.WriteLine(stdin);
                process.StandardInput.Close();
                var lines = new List<Dictionary<string, object>>();
                string line;
                while ((line = process.StandardOutput.ReadLine()) != null)
                    lines.Add(JsonConvert.DeserializeObject<Dictionary<string, object>>(line));
                process.WaitForExit();
                exitCode = process.ExitCode;
                return lines;
            }
        }

        private static bool WithTempDir(Func<string, bool> body)
        {
            string dir = Path.Combine(Path.GetTempPath(), "rayao-selftest-" + Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(dir);
            try { return body(dir); }
            finally
            {
                // CUETools abandons an open reader on any cue that is not valid UTF-8.
                GC.Collect();
                GC.WaitForPendingFinalizers();
                try { Directory.Delete(dir, true); } catch { }
            }
        }

        private static void Check(string name, Func<bool> test)
        {
            bool ok;
            string detail = null;
            _lastFailure = null;
            try { ok = test(); }
            catch (Exception ex) { ok = false; detail = ex.Message; }
            if (!ok && detail == null) detail = _lastFailure;
            Commands.ClearStopRequest();
            if (ok) _passed++; else _failed++;
            Console.Error.WriteLine("  [{0}] {1}{2}", ok ? "ok" : "FALLA", name, detail == null ? "" : " -> " + detail);
        }
    }
}
