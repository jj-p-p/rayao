// The engine commands: drives, lookup, rip, verify, repair, split.

using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Net;
using System.Security.Cryptography;
using System.Text.RegularExpressions;
using System.Threading;
using CUETools.AccurateRip;
using CUETools.CDImage;
using CUETools.CTDB;
using CUETools.Codecs;
using CUETools.Processor;
using CUETools.Ripper;

namespace Rayao.Engine
{
    public static class Commands
    {
        // ------------------------------------------------------------ drives

        public static void Drives()
        {
            var list = new List<DriveDto>();
            foreach (char letter in CDDrivesList.DrivesAvailable())
                list.Add(Session.DescribeDrive(letter));
            Out.Emit(new { ev = "result", drives = list });
        }

        // ------------------------------------------------------------ lookup

        public static void Lookup(string drive)
        {
            char letter = Session.ParseDrive(drive);
            var config = Session.NewConfig();
            ICDRipper ripper = null;
            CUESheet sheet = null;
            try
            {
                Out.Status("Leyendo tabla de contenidos...");
                bool known;
                ripper = Session.OpenDrive(letter, out known);
                if (ripper.TOC == null || ripper.TOC.AudioTracks < 1)
                    throw new Exception("El disco no tiene pistas de audio.");

                var result = new LookupResult();
                result.drive = new DriveDto
                {
                    letter = letter.ToString(),
                    arName = ripper.ARName,
                    eacName = ripper.EACName,
                    offset = ripper.DriveOffset,
                    offsetKnown = known,
                    hasDisc = true,
                    hasAudio = true,
                    toc = Session.ToDto(ripper.TOC),
                };

                sheet = new CUESheet(config);
                sheet.OpenCD(ripper);
                sheet.Action = CUEAction.Encode;

                Out.Status("Consultando CUETools DB...");
                sheet.UseCUEToolsDB(Session.UserAgent, ripper.ARName, false, CTDBMetadataSearch.Extensive);
                Out.Status("Consultando AccurateRip...");
                sheet.UseAccurateRip();

                result.accurateRip = Session.DescribeAr(sheet.ArVerify);
                result.ctdb = Session.DescribeCtdb(sheet.CTDB);

                Out.Status("Buscando metadatos y carátula...");
                foreach (var meta in sheet.CTDB.Metadata)
                    result.releases.Add(Session.ToDto(meta, ripper.TOC, sheet.CTDB, fetchThumb: true));
                if (result.releases.Count == 0)
                    result.releases.Add(Session.BlankRelease(ripper.TOC));

                Out.Emit(result);
            }
            finally
            {
                try { sheet?.Close(); } catch { }
                // sheet.Close() closes the ripper too; a second Close is harmless.
                try { ripper?.Close(); } catch { }
            }
        }

        // --------------------------------------------------------------- rip

        private static volatile CUESheet _active;
        /// <summary>
        /// A stop asked before there is a sheet to stop (drive opening, database
        /// lookups, between the rip and the repair) is remembered and honored at
        /// the next phase boundary, so "Detener" never gets silently dropped.
        /// </summary>
        private static volatile bool _stopRequested;

        /// <summary>Called from the stdin watcher thread.</summary>
        public static void Control(string command)
        {
            var sheet = _active;
            switch (command)
            {
                case "stop":
                    _stopRequested = true;
                    sheet?.Stop();
                    break;
                case "pause":
                    // Nothing to pause before the sheet exists; the phases before it take seconds.
                    sheet?.Pause();
                    break;
            }
        }

        /// <summary>Makes a sheet controllable and applies a stop that arrived earlier.</summary>
        private static void Activate(CUESheet sheet)
        {
            _active = sheet;
            if (_stopRequested) throw new StopException();
        }

        /// <summary>The self-test asks for stops in-process, then has to go on running.</summary>
        internal static void ClearStopRequest()
        {
            _stopRequested = false;
        }

        private static void CheckStopRequested()
        {
            if (_stopRequested) throw new StopException();
        }

        public static void Rip(RipRequest req)
        {
            if (req.meta == null) throw new Exception("Faltan los metadatos del disco.");
            if (string.IsNullOrWhiteSpace(req.outDir)) throw new Exception("Falta la carpeta de destino.");
            char letter = Session.ParseDrive(req.drive);
            Directory.CreateDirectory(req.outDir);

            var config = Session.NewConfig();
            config.trackFilenameFormat = string.IsNullOrWhiteSpace(req.trackTemplate) ? "%tracknumber%. %title%" : req.trackTemplate;
            config.embedAlbumArt = req.embedCover;
            config.extractAlbumArt = req.saveCoverFile;
            config.embedLog = req.embedLog;
            config.createEACLOG = req.writeLog;
            SetFlacLevel(config, req.flacLevel);
            var started = DateTime.Now;

            // 1. Speed first, before the ripper opens the device.
            string speedProblem = DriveSpeed.Apply(letter, req.speed);
            Out.Emit(new SpeedEvent { requested = req.speed, ok = speedProblem == null, problem = speedProblem });

            ICDRipper ripper = null;
            CUESheet sheet = null;
            try
            {
                Out.Status("Abriendo unidad...");
                bool offsetKnown;
                ripper = Session.OpenDrive(letter, out offsetKnown);
                if (ripper.TOC == null || ripper.TOC.AudioTracks < 1)
                    throw new Exception("El disco no tiene pistas de audio.");
                ripper.CorrectionQuality = Math.Max(0, Math.Min(2, req.mode));

                var toc = ripper.TOC;
                sheet = new CUESheet(config);
                sheet.OpenCD(ripper);
                sheet.Action = CUEAction.Encode;
                Activate(sheet);

                Out.Status("Consultando CUETools DB...");
                sheet.UseCUEToolsDB(Session.UserAgent, ripper.ARName, false, CTDBMetadataSearch.None);
                Out.Status("Consultando AccurateRip...");
                sheet.UseAccurateRip();
                General.SetCUELine(sheet.Attributes, "REM", "DISCID", AccurateRipVerify.CalculateCDDBId(toc), false);

                Out.Emit(new DatabasesEvent
                {
                    accurateRip = Session.DescribeAr(sheet.ArVerify),
                    ctdb = Session.DescribeCtdb(sheet.CTDB),
                    offset = ripper.DriveOffset,
                    offsetKnown = offsetKnown,
                });

                // 2. Metadata and cover.
                Session.ApplyMetadata(sheet, req.meta);
                if (string.IsNullOrEmpty(sheet.Metadata.Comment))
                    sheet.Metadata.Comment = ripper.RipperVersion;
                if (!string.IsNullOrEmpty(req.meta.coverUrl) && (req.embedCover || req.saveCoverFile))
                {
                    Out.Status("Descargando carátula...");
                    try
                    {
                        var blob = new TagLib.ByteVector(CoverFetch.Fetch(req.meta.coverUrl));
                        sheet.AlbumArt.Add(new TagLib.Picture(blob) { Type = TagLib.PictureType.FrontCover });
                    }
                    catch (Exception ex) { Out.Status("Sin carátula: " + ex.Message); }
                }

                // 3. Output layout.
                bool image = string.Equals(req.style, "image", StringComparison.OrdinalIgnoreCase);
                sheet.OutputStyle = image ? CUEStyle.SingleFileWithCUE : CUEStyle.GapsAppended;
                string folderTemplate = string.IsNullOrWhiteSpace(req.folderTemplate)
                    ? RipRequest.DefaultFolderTemplate
                    : req.folderTemplate.Trim().TrimEnd('\\', '/');
                string template = EscapeTemplate(req.outDir) + "\\" + folderTemplate + ".cue";
                string pathOut = sheet.GenerateUniqueOutputPath(template, image ? ".flac" : ".cue", CUEAction.Encode, null);
                if (string.IsNullOrEmpty(pathOut))
                    throw new Exception("No se pudo generar la ruta de salida.");
                sheet.GenerateFilenames(AudioEncoderType.Lossless, "flac", pathOut);
                // Never overwrite a previous rip: %unique% in the default template avoids
                // this, but a custom template without it must fail loudly instead.
                var existing = sheet.OutputExists();
                if (existing != null && existing.Count > 0)
                    throw new Exception("Ya existe un rip en la carpeta de destino (" + existing[0] +
                        "). Rayao no sobrescribe archivos; cambia la plantilla de carpeta o agrega %unique%.");
                Out.Emit(new OutputEvent { cuePath = pathOut, outDir = sheet.OutputDir });

                // 4. Progress plumbing.
                var throttle = Stopwatch.StartNew();
                long lastEmit = -1000;
                ripper.ReadProgress += (s, e) =>
                {
                    long now = throttle.ElapsedMilliseconds;
                    bool boundary = e.Position == e.PassStart || e.Position >= e.PassEnd - 1;
                    if (!boundary && now - lastEmit < 120) return;
                    lastEmit = now;
                    int processed = e.Position - e.PassStart;
                    double elapsed = (DateTime.Now - e.PassTime).TotalSeconds;
                    double speed = elapsed > 0 ? processed / elapsed / 75.0 : 0;
                    Out.Emit(new ReadEvent
                    {
                        action = e.Action,
                        position = e.Position,
                        passStart = e.PassStart,
                        passEnd = e.PassEnd,
                        pass = e.Pass,
                        errors = e.ErrorsCount,
                        speed = Math.Round(speed, 2),
                        total = (int)toc.AudioLength,
                        quality = ripper.CorrectionQuality,
                        track = TrackAt(toc, e.Position),
                    });
                };
                sheet.CUEToolsProgress += (s, e) =>
                {
                    Out.Emit(new ProgressEvent { text = e.status, percent = Math.Round(e.percent * 100, 1), input = e.input, output = e.output });
                };

                // 5. Rip.
                if (req.testAndCopy)
                {
                    Out.Status("Pasada de prueba (Test & Copy)...");
                    sheet.TestBeforeCopy();
                }
                else
                    sheet.ArTestVerify = null;

                Out.Status("Ripeando...");
                string status;
                try
                {
                    status = sheet.Go();
                }
                catch (IOException ex) when (Tagger.IsSharingViolation(ex))
                {
                    // Go() only reopens the files for tags after the audio was written and
                    // verified, so a lock at this point loses nothing: Rayao tags them itself.
                    Out.Status("Otro programa tenía abierto un archivo recién escrito (" + Path.GetFileName(ExtractPath(ex.Message)) +
                        "). El audio ya está verificado; las etiquetas se escriben con reintentos.");
                    status = sheet.GenerateVerifyStatus();
                }

                // 6. Share our checksums with CTDB so the next person with this disc has a reference.
                int failed = ripper.FailedSectors.PopulationCount();
                if (req.submitToCtdb)
                {
                    try
                    {
                        Out.Status("Enviando resultado a CUETools DB...");
                        int quality = ripper.CorrectionQuality == 0 ? 0 :
                            (int)(100 * (1.0 - Math.Log(failed + 1) / Math.Log(toc.AudioLength + 1)));
                        sheet.CTDB.Submit((int)sheet.ArVerify.WorstConfidence() + 1, quality,
                            sheet.Metadata.Artist, sheet.Metadata.Title, toc.Barcode);
                    }
                    catch (Exception ex) { Out.Status("No se pudo enviar a CTDB: " + ex.Message); }
                }

                // 7. Results.
                var done = new RipDone
                {
                    status = status,
                    cuePath = sheet.OutputPath,
                    outDir = sheet.OutputDir,
                    failedSectors = failed,
                    elapsedSeconds = (DateTime.Now - started).TotalSeconds,
                };
                bool ctdbOk = sheet.CTDB.QueryExceptionStatus == WebExceptionStatus.Success;
                bool ctdbFound = ctdbOk && sheet.CTDB.DBStatus == null;
                done.canRepair = ctdbOk && failed > 0 && sheet.CTDB.Entries.Any(en => en.hasErrors && en.canRecover);
                done.ctdbAccurate = ctdbFound && failed == 0;
                for (int i = 0; i < toc.AudioTracks; i++)
                {
                    var t = toc[toc.FirstAudio + i];
                    var tr = new TrackResultDto
                    {
                        number = i + 1,
                        title = sheet.Metadata.Tracks[i].Title,
                        arConfidence = sheet.ArVerify.ARStatus == null ? sheet.ArVerify.Confidence(i) : 0,
                        arTotal = sheet.ArVerify.ARStatus == null ? sheet.ArVerify.Total(i) : 0,
                        arCrc = sheet.ArVerify.CRC(i).ToString("X8"),
                        ctdbConfidence = ctdbFound ? sheet.CTDB.GetConfidence(i) : 0,
                        ctdbTotal = ctdbFound ? sheet.CTDB.Total : 0,
                        failedSectors = ripper.FailedSectors.PopulationCount((int)t.Start, (int)t.Length),
                    };
                    if (tr.ctdbConfidence <= 0) done.ctdbAccurate = false;
                    done.tracks.Add(tr);
                }
                // The verdict never rests on CTDB alone and never ignores unread sectors (Verdict.cs).
                Verdict.ApplyRip(done, ArStateOf(sheet.ArVerify), done.ctdbAccurate);
                var logPath = Path.ChangeExtension(sheet.OutputPath, ".log");
                done.logPath = File.Exists(logPath) ? logPath : null;
                done.logText = Session.ReadTextSafe(logPath) ?? sheet.AccurateRipLog;
                done.logText = AppendLogNote(done.logPath, done.logText,
                    Verdict.LogNote(done.verification, failed, done.tracks.Where(t => t.failedSectors > 0).Select(t => t.number).ToList()));

                // Final tags, written by Rayao with retries (see Tagger.cs).
                Out.Status("Escribiendo etiquetas...");
                var plan = Tagger.PlanFor(sheet, config, image, req.embedCover, req.embedLog, done.logText);
                done.untaggedFiles = Tagger.WriteAll(plan);

                // Release the drive before any repair pass reads the files back.
                _active = null;
                sheet.Close(); sheet = null; ripper = null;

                // 8. Repair from CTDB parity when the disc had unreadable sectors.
                if (done.canRepair && req.autoRepair)
                {
                    CheckStopRequested();
                    Out.Emit(new RepairStartEvent { cuePath = done.cuePath });
                    try
                    {
                        var rep = Repair(done.cuePath, null, emitDone: false);
                        done.repaired = rep.repaired;
                        done.repairStatus = rep.repairStatus ?? rep.status;
                        if (rep.repaired)
                        {
                            done.cuePath = rep.cuePath;
                            done.status = rep.status;
                            done.tracks = rep.tracks;
                            done.logText = rep.logText ?? done.logText;
                            // `accurate` after a repair is AccurateRip's re-check of the repaired files, never CTDB's word.
                            Verdict.ApplyRepair(done, rep.verification);
                            done.logText = AppendLogNote(done.logPath, done.logText, Verdict.LogNote(rep.verification, 0, null));
                        }
                    }
                    catch (Exception ex)
                    {
                        done.repaired = false;
                        done.repairStatus = "La reparación falló: " + ex.Message;
                    }
                }

                if (req.eject)
                {
                    try { using (var r2 = Session.NewRipper()) { r2.Open(letter); r2.EjectDisk(); } } catch { }
                }

                Out.Emit(done);
            }
            catch (StopException)
            {
                Out.Emit(new StoppedEvent());
            }
            finally
            {
                _active = null;
                try { sheet?.Close(); } catch { }
                try { ripper?.Close(); } catch { }
            }
        }

        private static void SetFlacLevel(CUEConfig config, int level)
        {
            try
            {
                CUEToolsFormat flac;
                if (config.formats.TryGetValue("flac", out flac) && flac.encoderLossless != null)
                    flac.encoderLossless.Settings.EncoderMode = Math.Max(0, Math.Min(8, level)).ToString();
            }
            catch (Exception ex) { Out.Status("Nivel FLAC no aplicado: " + ex.Message); }
        }

        /// <summary>Pulls the quoted path out of a Windows "cannot access the file 'X'" message.</summary>
        internal static string ExtractPath(string message)
        {
            if (message == null) return "";
            int a = message.IndexOf('\''), b = message.LastIndexOf('\'');
            return a >= 0 && b > a ? message.Substring(a + 1, b - a - 1) : message;
        }

        // ------------------------------------------------------------ verify

        /// <summary>
        /// Verifies an already ripped cue sheet against AccurateRip and CTDB and, with
        /// <paramref name="retag"/>, rewrites the tags (used to finish a rip whose tagging
        /// step was interrupted, and to re-check old rips).
        /// </summary>
        public static void Verify(string cuePath, bool retag)
        {
            if (!File.Exists(cuePath)) throw new Exception("No existe el cue: " + cuePath);
            // Before CUETools opens anything: every FILE line must stay inside the cue's folder,
            // because --retag writes tags into the files the cue names.
            var audio = CueAudioFiles(cuePath);
            var config = Session.NewConfig();
            config.createEACLOG = false;
            var sheet = new CUESheet(config);
            var started = DateTime.Now;
            try
            {
                sheet.CUEToolsProgress += (s, e) =>
                    Out.Emit(new ProgressEvent { text = e.status, percent = Math.Round(e.percent * 100, 1), phase = "verify" });
                Out.Status("Abriendo archivos...");
                sheet.Open(cuePath);
                Activate(sheet);
                sheet.Action = CUEAction.Verify;
                Out.Status("Consultando CUETools DB...");
                sheet.UseCUEToolsDB(Session.UserAgent, null, false, CTDBMetadataSearch.None);
                Out.Status("Consultando AccurateRip...");
                sheet.UseAccurateRip();
                Out.Status("Verificando audio...");
                string status = sheet.Go();
                _active = null;

                // The sheet's OutputStyle is meaningless when verifying: derive the layout from the cue.
                bool image = audio.Count == 1 && sheet.TrackCount > 1;
                bool ctdbFound = sheet.CTDB.QueryExceptionStatus == WebExceptionStatus.Success && sheet.CTDB.DBStatus == null;
                var done = new RipDone
                {
                    status = status,
                    cuePath = cuePath,
                    outDir = Path.GetDirectoryName(cuePath),
                    failedSectors = 0,
                    ctdbAccurate = ctdbFound,
                    elapsedSeconds = (DateTime.Now - started).TotalSeconds,
                };
                for (int i = 0; i < sheet.TrackCount; i++)
                {
                    var tr = new TrackResultDto
                    {
                        number = i + 1,
                        title = sheet.Metadata.Tracks[i].Title,
                        arConfidence = sheet.ArVerify.ARStatus == null ? sheet.ArVerify.Confidence(i) : 0,
                        arTotal = sheet.ArVerify.ARStatus == null ? sheet.ArVerify.Total(i) : 0,
                        arCrc = sheet.ArVerify.CRC(i).ToString("X8"),
                        ctdbConfidence = ctdbFound ? sheet.CTDB.GetConfidence(i) : 0,
                        ctdbTotal = ctdbFound ? sheet.CTDB.Total : 0,
                    };
                    if (tr.ctdbConfidence <= 0) done.ctdbAccurate = false;
                    done.tracks.Add(tr);
                }
                Verdict.ApplyRip(done, ArStateOf(sheet.ArVerify), done.ctdbAccurate);
                var logPath = Path.ChangeExtension(cuePath, ".log");
                done.logPath = File.Exists(logPath) ? logPath : null;
                done.logText = Session.ReadTextSafe(logPath) ?? sheet.AccurateRipLog;

                if (retag)
                {
                    Out.Status("Escribiendo etiquetas...");
                    try { sheet.LoadAndResizeAlbumArt(); } catch (Exception ex) { Out.Status("Sin carátula: " + ex.Message); }
                    // In verify mode the sheet has no output folder: the audio files are the ones the cue names.
                    var plan = Tagger.PlanFor(sheet, config, image, embedCover: true, embedLog: true, logText: done.logText, files: audio);
                    done.untaggedFiles = Tagger.WriteAll(plan);
                }
                Out.Emit(done);
            }
            catch (StopException)
            {
                Out.Emit(new StoppedEvent());
            }
            finally
            {
                _active = null;
                try { sheet.Close(); } catch { }
            }
        }

        /// <summary>What AccurateRip said, folded into one state (every track must match for Match).</summary>
        internal static ArState ArStateOf(AccurateRipVerify ar)
        {
            return Verdict.ArStateFrom(ar.ARStatus, ar.ARStatus == null && ar.WorstConfidence() > 0);
        }

        /// <summary>
        /// Appends the verdict to the rip's own .log so that the file says the same as the
        /// protocol, and returns the text to embed. The log is rewritten as UTF-8 with BOM:
        /// appending raw bytes to a log CUETools wrote in another encoding would garble it.
        /// </summary>
        internal static string AppendLogNote(string logPath, string logText, string note)
        {
            string text = (logText ?? "").TrimEnd() + Environment.NewLine + Environment.NewLine + note + Environment.NewLine;
            if (logPath != null)
            {
                try { File.WriteAllText(logPath, text, new System.Text.UTF8Encoding(true)); }
                catch (Exception ex) { Out.Status("No se pudo anotar el resultado en el log: " + ex.Message); }
            }
            return text;
        }

        public class ArCheck
        {
            public ArState state;
            public List<TrackResultDto> tracks = new List<TrackResultDto>();
        }

        /// <summary>
        /// Independent AccurateRip pass over the files a cue names: decodes them and compares.
        /// It does not trust the sheet that wrote them (nor CTDB), so what it reports is what
        /// is really on disk.
        /// </summary>
        internal static ArCheck CheckAccurateRip(string cuePath)
        {
            var config = Session.NewConfig();
            config.createEACLOG = false;
            var sheet = new CUESheet(config);
            try
            {
                sheet.Open(cuePath);
                Activate(sheet);
                sheet.Action = CUEAction.Verify;
                sheet.UseAccurateRip();
                sheet.Go();
                _active = null;
                var check = new ArCheck { state = ArStateOf(sheet.ArVerify) };
                for (int i = 0; i < sheet.TrackCount; i++)
                    check.tracks.Add(new TrackResultDto
                    {
                        number = i + 1,
                        title = sheet.Metadata.Tracks[i].Title,
                        arConfidence = sheet.ArVerify.ARStatus == null ? sheet.ArVerify.Confidence(i) : 0,
                        arTotal = sheet.ArVerify.ARStatus == null ? sheet.ArVerify.Total(i) : 0,
                        arCrc = sheet.ArVerify.CRC(i).ToString("X8"),
                    });
                return check;
            }
            finally
            {
                _active = null;
                try { sheet.Close(); } catch { }
            }
        }

        private static int TrackAt(CDImageLayout toc, int sector)
        {
            for (int i = 1; i <= toc.TrackCount; i++)
                if (sector >= toc[i].Start && sector <= toc[i].End)
                    return (int)toc[i].Number;
            return 0;
        }

        /// <summary>
        /// CUETools templates treat [] as optional groups and '' as quotes, so a
        /// literal folder must not contain them unquoted.
        /// </summary>
        internal static string EscapeTemplate(string dir)
        {
            dir = dir.TrimEnd('\\', '/');
            if (dir.IndexOfAny(new[] { '[', ']', '%', '\'' }) >= 0)
                return "'" + dir.Replace("'", "''") + "'";
            return dir;
        }

        // ------------------------------------------------------------ repair

        public class RepairOutcome
        {
            public bool repaired;
            public string status;
            /// <summary>Why nothing was repaired (null when repaired).</summary>
            public string repairStatus;
            /// <summary>Verdict.cs value; "not-repaired" when nothing was written.</summary>
            public string verification = Verdict.NotRepaired;
            public string cuePath;
            public string logText;
            public List<TrackResultDto> tracks = new List<TrackResultDto>();
        }

        private const string StagingDirName = "_rayao_reparando";
        private const string KeepDirName = "original (con errores)";

        /// <summary>
        /// Verifies a ripped cue sheet against CTDB and, if an entry with parity data
        /// matches closely enough, rewrites the audio with the errors corrected.
        ///
        /// Non-destructive by design: only the files the cue sheet references (plus its
        /// own .cue/.accurip/.m3u) are touched; the originals are moved to a fresh
        /// "original (con errores)" folder and every move is rolled back if a later one
        /// fails. With <paramref name="outDir"/> the repaired files are written there and
        /// the originals are left untouched; the directory must be new or empty.
        /// </summary>
        public static RepairOutcome Repair(string cuePath, string outDir, bool emitDone)
        {
            if (!File.Exists(cuePath)) throw new Exception("No existe el cue: " + cuePath);
            // Before CUETools opens anything and before any folder is created: repair moves
            // the files the cue names, so every FILE line must stay inside the cue's folder.
            var albumFiles = AlbumFiles(cuePath);
            var config = Session.NewConfig();
            config.createEACLOG = false; // don't pretend the repaired copy is a fresh rip log
            var outcome = new RepairOutcome { cuePath = cuePath };
            string srcDir = Path.GetDirectoryName(cuePath);
            bool inPlace = string.IsNullOrWhiteSpace(outDir);
            string repairDir = inPlace ? Path.Combine(srcDir, StagingDirName) : Path.GetFullPath(outDir);

            // The engine only ever empties or deletes a directory it created itself in this run.
            if (Directory.Exists(repairDir) && Directory.EnumerateFileSystemEntries(repairDir).Any())
                throw new Exception("La carpeta de reparación ya existe y no está vacía: " + repairDir +
                    ". Revísala y elimínala a mano antes de reintentar.");
            bool createdRepairDir = !Directory.Exists(repairDir);

            var sheet = new CUESheet(config);
            try
            {
                sheet.CUEToolsProgress += (s, e) =>
                    Out.Emit(new ProgressEvent { text = e.status, percent = Math.Round(e.percent * 100, 1), phase = "repair" });

                // Pick the CTDB entry to repair against: the most trusted one that can fix us.
                sheet.CUEToolsSelection += (s, e) =>
                {
                    int best = -1, bestConf = -1;
                    for (int i = 0; i < e.choices.Length; i++)
                    {
                        var choice = e.choices[i] as CUEToolsSourceFile;
                        var entry = choice?.data as DBEntry;
                        if (entry == null || !entry.hasErrors || !entry.canRecover) continue;
                        if (entry.conf > bestConf) { bestConf = entry.conf; best = i; }
                    }
                    e.selection = best;
                    if (best >= 0)
                        Out.Emit(new RepairEntryEvent { confidence = bestConf, choices = e.choices.Length });
                };

                Out.Status("Abriendo archivos ripeados...");
                sheet.Open(cuePath);
                Activate(sheet);
                sheet.Action = CUEAction.Verify;
                bool image = sheet.OutputStyle == CUEStyle.SingleFileWithCUE || sheet.OutputStyle == CUEStyle.SingleFile;
                sheet.OutputStyle = image ? CUEStyle.SingleFileWithCUE : CUEStyle.GapsAppended;
                Directory.CreateDirectory(repairDir);
                string pathOut = Path.Combine(repairDir, Path.GetFileNameWithoutExtension(cuePath) + (image ? ".flac" : ".cue"));
                sheet.GenerateFilenames(AudioEncoderType.Lossless, "flac", pathOut);

                Out.Status("Verificando contra CUETools DB y reparando...");
                string status = sheet.ExecuteScript(config.scripts["repair"]);
                outcome.status = status;
                _active = null;

                bool wrote = Directory.Exists(repairDir) && Directory.GetFiles(repairDir, "*.flac").Length > 0;
                if (!wrote)
                {
                    outcome.repaired = false;
                    outcome.verification = Verdict.NotRepaired;
                    outcome.repairStatus = sheet.CTDB.DBStatus != null
                        ? "CUETools DB no tiene esta edición: " + sheet.CTDB.DBStatus
                        : "Ninguna entrada de CUETools DB con paridad coincide lo suficiente para reconstruir esta copia (" + status + ").";
                    if (createdRepairDir) TryDeleteEmptyDir(repairDir);
                    if (emitDone)
                        Out.Emit(new RepairDone { repaired = false, status = status, repairStatus = outcome.repairStatus, verification = outcome.verification, cuePath = cuePath, tracks = new List<TrackResultDto>() });
                    return outcome;
                }

                // Per-track confidences after the fix (ArVerify was re-run on the fixed data).
                var toc = sheet.TOC;
                for (int i = 0; i < toc.AudioTracks; i++)
                {
                    outcome.tracks.Add(new TrackResultDto
                    {
                        number = i + 1,
                        title = sheet.Metadata.Tracks[i].Title,
                        arConfidence = sheet.ArVerify.ARStatus == null ? sheet.ArVerify.Confidence(i) : 0,
                        arTotal = sheet.ArVerify.ARStatus == null ? sheet.ArVerify.Total(i) : 0,
                        arCrc = sheet.ArVerify.CRC(i).ToString("X8"),
                        failedSectors = 0,
                    });
                }
                string stagedCue = Path.Combine(repairDir, Path.GetFileNameWithoutExtension(cuePath) + ".cue");
                sheet.Close();

                // CTDB is reachable only over http, so its parity is not proof of anything. Read the
                // repaired files back and ask AccurateRip (https) before saying they are good.
                Out.Status("Comprobando el resultado con AccurateRip...");
                ArCheck check;
                try { check = CheckAccurateRip(stagedCue); }
                catch (StopException) { throw; }
                catch (Exception ex)
                {
                    Out.Status("No se pudo comprobar con AccurateRip: " + ex.Message);
                    check = new ArCheck { state = ArState.Unreachable };
                }
                if (check.tracks.Count > 0) outcome.tracks = check.tracks;
                outcome.verification = Verdict.Compute(0, check.state, true, true);

                outcome.repaired = true;
                if (!inPlace)
                {
                    // Repaired copy delivered to the requested folder; originals untouched.
                    outcome.cuePath = Path.Combine(repairDir, Path.GetFileName(Path.ChangeExtension(cuePath, ".cue")));
                    var acc = Directory.GetFiles(repairDir, "*.accurip").FirstOrDefault();
                    outcome.logText = acc != null ? Session.ReadTextSafe(acc) : null;
                    if (emitDone)
                        Out.Emit(new RepairDone { repaired = true, status = status, verification = outcome.verification, cuePath = outcome.cuePath, tracks = outcome.tracks });
                    return outcome;
                }

                SwapInPlace(srcDir, repairDir, albumFiles);
                outcome.cuePath = Path.Combine(srcDir, Path.GetFileName(Path.ChangeExtension(cuePath, ".cue")));
                var accurip = Directory.GetFiles(srcDir, "*.accurip").FirstOrDefault();
                outcome.logText = accurip != null ? Session.ReadTextSafe(accurip) : null;
                if (emitDone)
                    Out.Emit(new RepairDone { repaired = true, status = status, verification = outcome.verification, cuePath = outcome.cuePath, tracks = outcome.tracks });
                return outcome;
            }
            finally
            {
                _active = null;
                try { sheet.Close(); } catch { }
            }
        }

        // ------------------------------------------------------------- split

        // The same names as IGNORED_DIRS on the Rust side (docs/05-edicion-y-ventanas.md).
        private const string SplitStagingDirName = "_rayao_separando";
        private const string SplitKeepDirName = "original (imagen completa)";
        private const string DefaultTrackTemplate = "%tracknumber%. %title%";

        public class SplitOutcome
        {
            public int tracks;
            public string keepDir;
            public string cuePath;
            /// <summary>MD5 of the decoded PCM, identical for the image and the new tracks.</summary>
            public string pcmMd5;
            /// <summary>MD5 declared by the image's STREAMINFO; null when it is unset or not FLAC.</summary>
            public string streamInfoMd5;
        }

        /// <summary>Test seams: production leaves them null.</summary>
        internal class SplitHooks
        {
            /// <summary>Runs after CUETools wrote the tracks, before Rayao tags them.</summary>
            public Action<string> beforeTagging;
            /// <summary>Runs after the tracks are written and tagged, before the identity check.</summary>
            public Action<string> afterTracksWritten;
            public Action<string, string> move;
        }

        /// <summary>
        /// CLI entry point of Split: streams its events and turns a stop into "stopped".
        /// Refusals and failures propagate, so Program reports them with a non-zero exit.
        /// </summary>
        public static void SplitCommand(string cuePath, string trackTemplate, bool embedCover)
        {
            try
            {
                var outcome = Split(cuePath, trackTemplate, embedCover, e => Out.Emit(e));
                Out.Emit(new SplitDone
                {
                    tracks = outcome.tracks,
                    keepDir = outcome.keepDir,
                    cuePath = outcome.cuePath,
                    pcmVerified = true,
                    pcmMd5 = outcome.pcmMd5,
                    streamInfoMd5 = outcome.streamInfoMd5,
                });
            }
            catch (StopException)
            {
                Out.Emit(new StoppedEvent());
            }
        }

        /// <summary>
        /// Splits a single-file image into one FLAC per track with appended gaps, offline.
        ///
        /// Non-destructive by design: the image is decoded in full before anything is
        /// written, and a truncated or damaged one is refused. The tracks go to a staging
        /// folder, and only when their concatenated PCM matches the image's bit for bit are
        /// the originals moved to a keep folder and the tracks moved into their place. The
        /// rip's .log and every other file in the folder stay where they are.
        /// </summary>
        internal static SplitOutcome Split(string cuePath, string trackTemplate, bool embedCover,
            Action<SplitProgressEvent> onProgress, SplitHooks hooks = null)
        {
            if (!File.Exists(cuePath)) throw new Exception("No existe el cue: " + cuePath);
            cuePath = Path.GetFullPath(cuePath);
            string srcDir = Path.GetDirectoryName(cuePath);
            var progress = new SplitProgressReporter(onProgress);
            var move = hooks?.move ?? ((from, to) => Tagger.RetryWhileLocked(() => File.Move(from, to), 10000));

            string template = NormalizeTrackTemplate(trackTemplate);
            var layout = ReadCueLayout(cuePath);
            RequireImageCue(layout);
            string image = CueAudioFiles(cuePath).Single();
            if (!string.Equals(Path.GetDirectoryName(Path.GetFullPath(image)), srcDir, StringComparison.OrdinalIgnoreCase))
                throw new Exception("El cue nombra una imagen fuera de su carpeta: " + image);

            string staging = Path.Combine(srcDir, SplitStagingDirName);
            bool createStaging = RequireFreeStaging(staging);

            var config = NewSplitConfig(template);

            // 1. Decode the whole image before writing anything. Readers end short without
            //    complaint when the frames run out, so the sample count is what proves it.
            progress.Report(0, "Comprobando la imagen...", force: true);
            var info = ReadFlacStreamInfo(image);
            var imagePcm = HashImage(image, config, info, layout, progress);
            string streamInfoMd5 = info != null && info.Md5IsSet ? ToHex(info.Md5) : null;

            var sheet = new CUESheet(config);
            bool stagingTouched = false;
            try
            {
                progress.Report(30, "Abriendo el cue...", force: true);
                sheet.Open(cuePath);
                Activate(sheet);
                sheet.Action = CUEAction.Encode;
                sheet.OutputStyle = CUEStyle.GapsAppended;
                string newCueName = Path.GetFileName(cuePath);
                string stagedCue = Path.Combine(staging, newCueName);
                sheet.GenerateFilenames(AudioEncoderType.Lossless, "flac", stagedCue);

                // Fail before minutes of encoding, when the names alone already rule it out.
                var names = new List<string> { newCueName };
                if (sheet.TOC.Pregap > 0) names.Add(sheet.HTOAFilename);
                for (int i = 0; i < sheet.TrackCount; i++) names.Add(sheet.TrackFilenames[i]);
                var albumFiles = AlbumFiles(cuePath);
                string namesProblem = TrackNamesProblem(names);
                if (namesProblem != null) throw new Exception(namesProblem);
                RequireNoCollision(srcDir, names, albumFiles);

                // With embedAlbumArt off, Open() loaded no art: this list decides what gets embedded.
                if (embedCover) sheet.AlbumArt.AddRange(EmbeddedPictures(image, config));

                // 2. Encode into the staging folder.
                stagingTouched = true;
                Directory.CreateDirectory(staging);
                sheet.CUEToolsProgress += (s, e) => progress.Report(30 + 45 * e.percent, "Escribiendo pistas...");
                try
                {
                    sheet.Go();
                }
                catch (IOException ex) when (Tagger.IsSharingViolation(ex))
                {
                    // Go() reopens the files for tags at the very end; Tagger below retries.
                    // Should it come from anywhere earlier, the identity check catches it.
                    Out.Status("Otro programa tenía abierto un archivo recién escrito: " + ex.Message);
                }

                // 3. Tags before the identity check, so the check covers the final files.
                progress.Report(75, "Escribiendo etiquetas...", force: true);
                hooks?.beforeTagging?.Invoke(staging);
                var plan = Tagger.PlanFor(sheet, config, image: false, embedCover: true, embedLog: false, logText: null);
                var untagged = Tagger.WriteAll(plan);
                if (untagged.Count > 0)
                    throw new IOException("No se pudieron etiquetar las pistas nuevas: " +
                        string.Join(", ", untagged.Select(Path.GetFileName)) + ". No se reemplazó nada.");
                int trackCount = sheet.TrackCount;

                _active = null;
                sheet.Close(); // releases the image, which is about to move
                hooks?.afterTracksWritten?.Invoke(staging);

                // 4. Identity: the new tracks, in cue order, must decode to the image's PCM.
                progress.Report(78, "Comprobando que el audio sea idéntico...", force: true);
                var tracksPcm = HashPcm(CueAudioFiles(stagedCue), config, n =>
                    progress.Report(78 + 20.0 * n / Math.Max(1, imagePcm.Samples), "Comprobando que el audio sea idéntico..."));
                string identityProblem = IdentityProblem(imagePcm, tracksPcm);
                if (identityProblem != null) throw new Exception(identityProblem);

                // 5. Swap. Nothing above this line touched the album's files.
                progress.Report(98, "Reemplazando la imagen por las pistas...", force: true);
                CheckStopRequested();
                RequireNoCollision(srcDir, Directory.GetFiles(staging).Select(Path.GetFileName), albumFiles);
                ReleaseLeakedCueReaders();
                string keep = SwapInPlace(srcDir, staging, albumFiles, SplitKeepDirName, move);
                progress.Report(100, "Listo.", force: true);
                return new SplitOutcome
                {
                    tracks = trackCount,
                    keepDir = keep,
                    cuePath = Path.Combine(srcDir, newCueName),
                    pcmMd5 = ToHex(imagePcm.Md5),
                    streamInfoMd5 = streamInfoMd5,
                };
            }
            catch
            {
                _active = null;
                try { sheet.Close(); } catch { }
                if (stagingTouched) CleanStaging(staging, createStaging);
                throw;
            }
            finally
            {
                _active = null;
                try { sheet.Close(); } catch { }
            }
        }

        /// <summary>
        /// CUESheet.StreamReader_UTF_ANSI abandons its first reader, still open, when a cue
        /// is not valid UTF-8, as the ANSI cues of older CUETools versions are. That handle
        /// blocks moving the cue until the reader is finalized, and sheet.Open() goes through
        /// the same code, so no reading of ours could avoid it.
        /// </summary>
        private static void ReleaseLeakedCueReaders()
        {
            GC.Collect();
            GC.WaitForPendingFinalizers();
        }

        internal static CUEConfig NewSplitConfig(string template)
        {
            var config = Session.NewConfig();
            config.trackFilenameFormat = template;
            config.createEACLOG = false;    // don't pretend the split copy is a fresh rip log
            config.extractLog = false;      // the rip's .log stays where it is
            config.embedLog = false;
            config.useHTOALengthThreshold = false; // a short pregap is audio too: keep it, in its own file
            config.extractAlbumArt = false; // folder.jpg stays where it is
            config.embedAlbumArt = false;   // or Open() would load folder.jpg as the cover to embed
            SetFlacLevel(config, new RipRequest().flacLevel);
            return config;
        }

        /// <summary>Decodes the image and refuses it when incomplete or damaged.</summary>
        private static PcmDigest HashImage(string image, CUEConfig config, FlacStreamInfo info, CueLayout layout, SplitProgressReporter progress)
        {
            long reached = 0;
            long total = Math.Max(1, info?.TotalSamples ?? 0);
            PcmDigest pcm;
            try
            {
                pcm = HashPcm(new List<string> { image }, config, n =>
                {
                    reached = n;
                    progress.Report(30.0 * n / total, "Comprobando la imagen...");
                });
            }
            catch (StopException) { throw; }
            catch (Exception ex)
            {
                string of = info != null && info.TotalSamples > 0 ? " de " + FormatSamples(info.TotalSamples) : "";
                throw new Exception("No se pudo decodificar la imagen completa: el decodificador falló en " +
                    FormatSamples(reached) + of + " (" + ex.Message + "). Puede estar truncada o dañada; no se tocó nada.");
            }
            string problem = ImageProblem(pcm.Samples, Math.Max(pcm.Declared, info?.TotalSamples ?? 0), layout.LastIndexSectors * SamplesPerSector)
                ?? StreamInfoProblem(pcm, info);
            if (problem != null) throw new Exception(problem);
            return pcm;
        }

        /// <summary>The pictures embedded in the file, byte for byte (no resizing, no folder.jpg).</summary>
        private static TagLib.IPicture[] EmbeddedPictures(string path, CUEConfig config)
        {
            TagLib.UserDefined.AdditionalFileTypes.Config = config.advanced;
            using (var file = TagLib.File.Create(new TagLib.File.LocalFileAbstraction(path)))
                return file.Tag.Pictures ?? new TagLib.IPicture[0];
        }

        /// <summary>The default when none was given; a template must name a file, not a path.</summary>
        internal static string NormalizeTrackTemplate(string template)
        {
            if (string.IsNullOrWhiteSpace(template)) return DefaultTrackTemplate;
            if (template.IndexOfAny(new[] { '\\', '/' }) >= 0 || template.Contains(".."))
                throw new Exception("La plantilla de pistas solo puede nombrar archivos, no carpetas: " + template);
            return template;
        }

        // ---- cue layout

        private const int SamplesPerSector = 588;

        internal class CueLayout
        {
            /// <summary>Every FILE line's name, once each, including unquoted ones.</summary>
            public List<string> Files = new List<string>();
            public int Tracks;
            /// <summary>Where the last INDEX starts, in sectors; -1 without any.</summary>
            public long LastIndexSectors = -1;
        }

        internal static CueLayout ReadCueLayout(string cuePath)
        {
            var layout = new CueLayout();
            using (var reader = CUESheet.StreamReader_UTF_ANSI(cuePath))
            {
                string line;
                while ((line = reader.ReadLine()) != null)
                {
                    line = line.Trim();
                    string name = CueFiles.ParseFileLine(line);
                    if (name != null)
                    {
                        if (!layout.Files.Contains(name, StringComparer.OrdinalIgnoreCase)) layout.Files.Add(name);
                        continue;
                    }
                    if (Regex.IsMatch(line, "^TRACK\\s+\\d+\\s+\\S+", RegexOptions.IgnoreCase))
                    {
                        layout.Tracks++;
                        continue;
                    }
                    var index = Regex.Match(line, "^INDEX\\s+\\d+\\s+(\\d+):(\\d+):(\\d+)$", RegexOptions.IgnoreCase);
                    if (index.Success)
                    {
                        long sectors = (long.Parse(index.Groups[1].Value) * 60 + long.Parse(index.Groups[2].Value)) * 75 + long.Parse(index.Groups[3].Value);
                        layout.LastIndexSectors = Math.Max(layout.LastIndexSectors, sectors);
                    }
                }
            }
            return layout;
        }

        /// <summary>Only one FILE holding several tracks is an image; refuses anything else.</summary>
        internal static void RequireImageCue(CueLayout layout)
        {
            if (layout.Files.Count == 0)
                throw new Exception("El cue no nombra ningún archivo de audio.");
            if (layout.Files.Count > 1)
                throw new Exception("Este disco ya está separado: el cue nombra " + layout.Files.Count + " archivos de audio. No hay nada que separar.");
            if (layout.Tracks < 2)
                throw new Exception("El cue tiene " + (layout.Tracks == 1 ? "una sola pista" : "un archivo sin pistas") + ". No hay nada que separar.");
        }

        // ---- PCM identity

        internal class PcmDigest
        {
            public byte[] Md5;
            public long Samples;
            /// <summary>What the readers announced before decoding; can exceed Samples.</summary>
            public long Declared;
        }

        /// <summary>
        /// MD5 of the concatenated decoded PCM, in the form FLAC defines it: little-endian
        /// interleaved samples. Honors a stop between buffers.
        /// </summary>
        internal static PcmDigest HashPcm(IEnumerable<string> files, CUEConfig config, Action<long> onSamples = null)
        {
            var digest = new PcmDigest();
            using (var md5 = MD5.Create())
            {
                foreach (var path in files)
                {
                    var source = AudioReadWrite.GetAudioSource(path, null, config);
                    try
                    {
                        digest.Declared += source.Length;
                        var buffer = new AudioBuffer(source.PCM, 0x10000);
                        while (true)
                        {
                            CheckStopRequested();
                            int read = source.Read(buffer, -1);
                            if (read <= 0) break;
                            md5.TransformBlock(buffer.Bytes, 0, buffer.ByteLength, null, 0);
                            digest.Samples += read;
                            onSamples?.Invoke(digest.Samples);
                        }
                    }
                    finally { source.Close(); }
                }
                md5.TransformFinalBlock(new byte[0], 0, 0);
                digest.Md5 = md5.Hash;
            }
            return digest;
        }

        /// <summary>
        /// Why this much decoded audio cannot be split, or null when it can. The audio must
        /// reach what the file declares, and go past the start of the cue's last index.
        /// </summary>
        internal static string ImageProblem(long decodedSamples, long declaredSamples, long lastIndexSample)
        {
            if (decodedSamples < declaredSamples)
                return "La imagen está truncada: declara " + FormatSamples(declaredSamples) + ", pero su audio termina en " +
                    FormatSamples(decodedSamples) + ". Separarla produciría pistas falsas o cortadas; no se tocó nada.";
            if (decodedSamples <= lastIndexSample)
                return "La imagen no llega hasta donde indica el cue: la última pista empieza en " + FormatSamples(lastIndexSample) +
                    ", pero el audio termina en " + FormatSamples(decodedSamples) + ". Separarla produciría pistas falsas o cortadas; no se tocó nada.";
            return null;
        }

        /// <summary>
        /// Why STREAMINFO rules the image out, or null. An encoder that never finished leaves
        /// no length and no MD5, and then nothing says whether the last track is whole.
        /// </summary>
        internal static string StreamInfoProblem(PcmDigest image, FlacStreamInfo info)
        {
            if (info == null) return null;
            if (info.TotalSamples == 0 && !info.Md5IsSet)
                return "La imagen no declara su largo ni tiene suma MD5, así que no se puede comprobar que esté completa. No se tocó nada.";
            if (!info.Md5IsSet || info.Md5.SequenceEqual(image.Md5)) return null;
            return "La imagen está dañada: su audio decodificado tiene MD5 " + ToHex(image.Md5) +
                ", pero STREAMINFO declara " + ToHex(info.Md5) + ". No se tocó nada.";
        }

        /// <summary>Why the new tracks are not the image, or null when they are.</summary>
        internal static string IdentityProblem(PcmDigest image, PcmDigest tracks)
        {
            if (image.Samples == tracks.Samples && image.Md5.SequenceEqual(tracks.Md5)) return null;
            return "Las pistas nuevas no son idénticas a la imagen (MD5 " + ToHex(image.Md5) + " con " + image.Samples + " muestras, contra " +
                ToHex(tracks.Md5) + " con " + tracks.Samples + "). No se reemplazó nada.";
        }

        internal static string ToHex(byte[] bytes)
        {
            return BitConverter.ToString(bytes).Replace("-", "").ToLowerInvariant();
        }

        /// <summary>Samples at CD rate as m:ss, the form the player shows durations in.</summary>
        internal static string FormatSamples(long samples)
        {
            long seconds = samples / 44100;
            return (seconds / 60) + ":" + (seconds % 60).ToString("00");
        }

        // ---- STREAMINFO

        internal class FlacStreamInfo
        {
            public long TotalSamples;
            public byte[] Md5;
            /// <summary>Encoders may leave the MD5 in zeros, which means "unknown".</summary>
            public bool Md5IsSet { get { return Md5.Any(b => b != 0); } }
        }

        /// <summary>
        /// STREAMINFO read straight from the file, independent of any decoder. Null when
        /// this is not a FLAC stream (a .wav image, say). Tolerates a leading ID3v2 tag.
        /// </summary>
        internal static FlacStreamInfo ReadFlacStreamInfo(string path)
        {
            using (var fs = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read))
            {
                var id3 = new byte[10];
                if (fs.Read(id3, 0, 10) != 10) return null;
                long start = 0;
                if (id3[0] == 'I' && id3[1] == 'D' && id3[2] == '3')
                {
                    start = 10 + ((id3[6] & 0x7F) << 21 | (id3[7] & 0x7F) << 14 | (id3[8] & 0x7F) << 7 | (id3[9] & 0x7F));
                    if ((id3[5] & 0x10) != 0) start += 10; // footer
                }
                fs.Position = start;
                var b = new byte[42]; // "fLaC", the block header and the 34 bytes of STREAMINFO
                int got = 0, n;
                while (got < b.Length && (n = fs.Read(b, got, b.Length - got)) > 0) got += n;
                if (got < b.Length || b[0] != 'f' || b[1] != 'L' || b[2] != 'a' || b[3] != 'C' || (b[4] & 0x7F) != 0)
                    return null;
                var info = new FlacStreamInfo { Md5 = new byte[16] };
                info.TotalSamples = (long)(b[21] & 0x0F) << 32 | (long)b[22] << 24 | (long)b[23] << 16 | (long)b[24] << 8 | b[25];
                Array.Copy(b, 26, info.Md5, 0, 16);
                return info;
            }
        }

        // ---- staging and collisions

        /// <summary>Fails when the staging folder holds anything; true when this run must create it.</summary>
        internal static bool RequireFreeStaging(string staging)
        {
            if (!Directory.Exists(staging)) return true;
            if (Directory.EnumerateFileSystemEntries(staging).Any())
                throw new Exception("La carpeta temporal ya existe y no está vacía: " + staging +
                    ". Revísala y elimínala a mano antes de reintentar.");
            return false;
        }

        /// <summary>
        /// Empties the staging folder, which this run found empty or absent, so everything in
        /// it is this run's. Removes the folder only if this run created it.
        /// </summary>
        internal static void CleanStaging(string staging, bool createdByThisRun)
        {
            if (!Directory.Exists(staging)) return;
            foreach (var file in Directory.GetFiles(staging))
            {
                try { Tagger.RetryWhileLocked(() => File.Delete(file), 10000); }
                catch (Exception ex) { Out.Status("No se pudo borrar " + file + ": " + ex.Message); }
            }
            if (createdByThisRun) TryDeleteEmptyDir(staging);
        }

        /// <summary>
        /// Refuses when a new file would land on something that is not moving out of the way.
        /// Runs before any move: the rollback would restore the folder, but there is no need.
        /// </summary>
        internal static void RequireNoCollision(string srcDir, IEnumerable<string> newNames, List<string> albumFiles)
        {
            foreach (var name in newNames)
            {
                string target = Path.Combine(srcDir, name);
                if (albumFiles.Contains(target, StringComparer.OrdinalIgnoreCase)) continue;
                if (File.Exists(target) || Directory.Exists(target))
                    throw new IOException("Ya existe \"" + name + "\" en la carpeta del disco y Rayao no sobrescribe archivos. " +
                        "Muévelo o elimínalo antes de separar. No se tocó nada.");
            }
        }

        /// <summary>The names must be plain, distinct files, or tracks would overwrite each other.</summary>
        internal static string TrackNamesProblem(List<string> names)
        {
            var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            foreach (var name in names)
            {
                if (string.IsNullOrWhiteSpace(name) || Path.GetFileName(name) != name)
                    return "La plantilla de pistas produce un nombre de archivo inválido: \"" + name + "\".";
                if (!seen.Add(name))
                    return "La plantilla de pistas repite el nombre \"" + name + "\"; incluye %tracknumber% para distinguirlas.";
            }
            return null;
        }

        /// <summary>Rate-limited progress that never moves backwards.</summary>
        internal sealed class SplitProgressReporter
        {
            private readonly Action<SplitProgressEvent> _sink;
            private readonly Stopwatch _clock = Stopwatch.StartNew();
            private long _last = -1000;
            private double _max;

            public SplitProgressReporter(Action<SplitProgressEvent> sink) { _sink = sink; }

            public void Report(double percent, string text, bool force = false)
            {
                if (_sink == null) return;
                long now = _clock.ElapsedMilliseconds;
                if (!force && now - _last < 200) return;
                _last = now;
                _max = Math.Max(_max, Math.Min(100, percent));
                _sink(new SplitProgressEvent { percent = Math.Round(_max, 1), text = text });
            }
        }

        /// <summary>
        /// The files that belong to this album: the audio files the cue sheet names,
        /// the cue itself and its .accurip/.m3u siblings. Nothing else in the folder
        /// is ever moved, so a flat folder template cannot drag other albums along.
        /// </summary>
        internal static List<string> AlbumFiles(string cuePath)
        {
            string dir = Path.GetDirectoryName(cuePath);
            var files = new List<string> { cuePath };
            foreach (var audio in CueAudioFiles(cuePath))
                if (!files.Contains(audio)) files.Add(audio);
            string stem = Path.Combine(dir, Path.GetFileNameWithoutExtension(cuePath));
            foreach (var ext in new[] { ".accurip", ".m3u" })
                if (File.Exists(stem + ext)) files.Add(stem + ext);
            return files;
        }

        /// <summary>
        /// The audio files a cue sheet names, in order. Reads the cue with CUETools'
        /// encoding detection (UTF-8 with or without BOM, or ANSI, which is what older
        /// CUETools versions wrote) and fails loudly when a named file is missing,
        /// because silently skipping one would leave it untagged or unrepaired. Accepts
        /// unquoted names, and a name whose file is now the FLAC of the same name.
        /// </summary>
        internal static List<string> CueAudioFiles(string cuePath)
        {
            string dir = Path.GetDirectoryName(cuePath);
            var audio = new List<string>();
            using (var reader = CUESheet.StreamReader_UTF_ANSI(cuePath))
            {
                string line;
                while ((line = reader.ReadLine()) != null)
                {
                    string name = CueFiles.ParseFileLine(line);
                    if (name == null) continue;
                    string path = ResolveCueFile(dir, name);
                    if (!audio.Contains(path)) audio.Add(path);
                }
            }
            return audio;
        }

        /// <summary>
        /// A rip often keeps in its cue the name of the WAV it read, next to the FLAC that
        /// WAV became. The exact name always wins. Only files inside the cue's folder are
        /// ever returned (see CueFiles): absolute names, "..", streams and links that
        /// lead out are refused with an UnsafeCueFileException.
        /// </summary>
        private static string ResolveCueFile(string dir, string name)
        {
            string path = CueFiles.ResolveInside(dir, name);
            if (File.Exists(path)) return path;
            string flac = CueFiles.ResolveInside(dir, Path.ChangeExtension(name, ".flac"));
            if (File.Exists(flac)) return flac;
            throw new FileNotFoundException("El cue nombra un archivo que no existe: " + name, path);
        }

        /// <summary>
        /// Moves the original album files into a fresh keep folder and the new files
        /// into their place. Any failure rolls every move back, so the folder is never
        /// left half-swapped; if a rollback move itself fails, the exception names what
        /// stayed where instead of pretending the folder was restored.
        /// </summary>
        /// <param name="keepDirName">Name of the keep folder; repair's by default.</param>
        /// <param name="move">File mover, for retries and fault injection; File.Move by default.</param>
        /// <returns>The keep folder that was created.</returns>
        internal static string SwapInPlace(string srcDir, string stagingDir, List<string> albumFiles,
            string keepDirName = KeepDirName, Action<string, string> move = null)
        {
            move = move ?? File.Move;
            // Defense in depth: AlbumFiles already refuses names that leave the folder, but a
            // list built any other way must not be able to move a file from somewhere else.
            string fullSrc = Path.GetFullPath(srcDir);
            foreach (var f in albumFiles)
                if (!CueFiles.IsInside(fullSrc, Path.GetFullPath(f)))
                    throw new UnsafeCueFileException("Rayao no mueve archivos de fuera de la carpeta del disco: " + f + ". No se tocó nada.");
            string keep = UniqueDir(Path.Combine(srcDir, keepDirName));
            Directory.CreateDirectory(keep);
            var moved = new List<KeyValuePair<string, string>>(); // from -> to
            try
            {
                foreach (var f in albumFiles)
                {
                    string to = Path.Combine(keep, Path.GetFileName(f));
                    move(f, to);
                    moved.Add(new KeyValuePair<string, string>(f, to));
                }
                foreach (var f in Directory.GetFiles(stagingDir))
                {
                    string to = Path.Combine(srcDir, Path.GetFileName(f));
                    if (File.Exists(to))
                        throw new IOException("Ya existe " + to + " y no se sobrescribe.");
                    move(f, to);
                    moved.Add(new KeyValuePair<string, string>(f, to));
                }
            }
            catch (Exception failure)
            {
                var stranded = new List<string>();
                for (int i = moved.Count - 1; i >= 0; i--)
                {
                    try { move(moved[i].Value, moved[i].Key); }
                    catch { stranded.Add(moved[i].Value + " (debía volver a " + moved[i].Key + ")"); }
                }
                TryDeleteEmptyDir(keep);
                if (stranded.Count > 0)
                    throw new IOException("No se pudo revertir el cambio tras un error (" + failure.Message +
                        "). Revisa estos archivos: " + string.Join("; ", stranded), failure);
                throw;
            }
            TryDeleteEmptyDir(stagingDir);
            return keep;
        }

        internal static string UniqueDir(string path)
        {
            if (!Directory.Exists(path)) return path;
            for (int i = 2; i < 1000; i++)
            {
                string candidate = path + " (" + i + ")";
                if (!Directory.Exists(candidate)) return candidate;
            }
            throw new IOException("No se encontró un nombre libre para " + path);
        }

        private static void TryDeleteEmptyDir(string dir)
        {
            try
            {
                if (Directory.Exists(dir) && !Directory.EnumerateFileSystemEntries(dir).Any())
                    Directory.Delete(dir);
            }
            catch { }
        }
    }
}
