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
using Newtonsoft.Json;

namespace Rayao.Engine
{
    internal static class SelfTest
    {
        private static int _failed;
        private static int _passed;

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
                () => Commands.EscapeTemplate(@"C:\Users\kakas\Music\") == @"C:\Users\kakas\Music");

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

            Console.Error.WriteLine("selftest: {0} ok, {1} fallidas", _passed, _failed);
            Out.Emit(new { ev = "result", passed = _passed, failed = _failed });
            return _failed == 0 ? 0 : 1;
        }

        private static bool WithTempDir(Func<string, bool> body)
        {
            string dir = Path.Combine(Path.GetTempPath(), "rayao-selftest-" + Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(dir);
            try { return body(dir); }
            finally { try { Directory.Delete(dir, true); } catch { } }
        }

        private static void Check(string name, Func<bool> test)
        {
            bool ok;
            string detail = null;
            try { ok = test(); }
            catch (Exception ex) { ok = false; detail = ex.Message; }
            if (ok) _passed++; else _failed++;
            Console.Error.WriteLine("  [{0}] {1}{2}", ok ? "ok" : "FALLA", name, detail == null ? "" : " -> " + detail);
        }
    }
}
