// The four engine commands: drives, lookup, rip, repair.

using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Net;
using System.Text.RegularExpressions;
using System.Threading;
using CUETools.AccurateRip;
using CUETools.CDImage;
using CUETools.CTDB;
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
            try
            {
                CUETools.Codecs.CUEToolsFormat flac;
                if (config.formats.TryGetValue("flac", out flac) && flac.encoderLossless != null)
                    flac.encoderLossless.Settings.EncoderMode = Math.Max(0, Math.Min(8, req.flacLevel)).ToString();
            }
            catch (Exception ex) { Out.Status("Nivel FLAC no aplicado: " + ex.Message); }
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
                        using (var ms = new MemoryStream())
                        {
                            if (sheet.CTDB.FetchFile(req.meta.coverUrl, ms) && ms.Length > 0)
                            {
                                var blob = new TagLib.ByteVector(ms.ToArray());
                                sheet.AlbumArt.Add(new TagLib.Picture(blob) { Type = TagLib.PictureType.FrontCover });
                            }
                        }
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
                    accurate = sheet.ArVerify.ARStatus == null && sheet.ArVerify.WorstConfidence() > 0,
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
                var logPath = Path.ChangeExtension(sheet.OutputPath, ".log");
                done.logPath = File.Exists(logPath) ? logPath : null;
                done.logText = Session.ReadTextSafe(logPath) ?? sheet.AccurateRipLog;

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
                var audio = CueAudioFiles(cuePath);
                bool image = audio.Count == 1 && sheet.TrackCount > 1;
                bool ctdbFound = sheet.CTDB.QueryExceptionStatus == WebExceptionStatus.Success && sheet.CTDB.DBStatus == null;
                var done = new RipDone
                {
                    status = status,
                    cuePath = cuePath,
                    outDir = Path.GetDirectoryName(cuePath),
                    failedSectors = 0,
                    accurate = sheet.ArVerify.ARStatus == null && sheet.ArVerify.WorstConfidence() > 0,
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
                    outcome.repairStatus = sheet.CTDB.DBStatus != null
                        ? "CUETools DB no tiene esta edición: " + sheet.CTDB.DBStatus
                        : "Ninguna entrada de CUETools DB con paridad coincide lo suficiente para reconstruir esta copia (" + status + ").";
                    if (createdRepairDir) TryDeleteEmptyDir(repairDir);
                    if (emitDone)
                        Out.Emit(new RepairDone { repaired = false, status = status, repairStatus = outcome.repairStatus, cuePath = cuePath, tracks = new List<TrackResultDto>() });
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
                var albumFiles = AlbumFiles(cuePath);
                sheet.Close();

                outcome.repaired = true;
                if (!inPlace)
                {
                    // Repaired copy delivered to the requested folder; originals untouched.
                    outcome.cuePath = Path.Combine(repairDir, Path.GetFileName(Path.ChangeExtension(cuePath, ".cue")));
                    var acc = Directory.GetFiles(repairDir, "*.accurip").FirstOrDefault();
                    outcome.logText = acc != null ? Session.ReadTextSafe(acc) : null;
                    if (emitDone)
                        Out.Emit(new RepairDone { repaired = true, status = status, cuePath = outcome.cuePath, tracks = outcome.tracks });
                    return outcome;
                }

                SwapInPlace(srcDir, repairDir, albumFiles);
                outcome.cuePath = Path.Combine(srcDir, Path.GetFileName(Path.ChangeExtension(cuePath, ".cue")));
                var accurip = Directory.GetFiles(srcDir, "*.accurip").FirstOrDefault();
                outcome.logText = accurip != null ? Session.ReadTextSafe(accurip) : null;
                if (emitDone)
                    Out.Emit(new RepairDone { repaired = true, status = status, cuePath = outcome.cuePath, tracks = outcome.tracks });
                return outcome;
            }
            finally
            {
                _active = null;
                try { sheet.Close(); } catch { }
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
        /// because silently skipping one would leave it untagged or unrepaired.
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
                    var m = Regex.Match(line.Trim(), "^FILE\\s+\"(.+?)\"\\s+\\w+$", RegexOptions.IgnoreCase);
                    if (!m.Success) continue;
                    string path = Path.Combine(dir, m.Groups[1].Value);
                    if (!File.Exists(path))
                        throw new FileNotFoundException("El cue nombra un archivo que no existe: " + m.Groups[1].Value, path);
                    if (!audio.Contains(path)) audio.Add(path);
                }
            }
            return audio;
        }

        /// <summary>
        /// Moves the original album files into a fresh keep folder and the repaired
        /// files into their place. Any failure rolls every move back, so the folder is
        /// never left half-swapped.
        /// </summary>
        internal static void SwapInPlace(string srcDir, string repairDir, List<string> albumFiles)
        {
            string keep = UniqueDir(Path.Combine(srcDir, KeepDirName));
            Directory.CreateDirectory(keep);
            var moved = new List<KeyValuePair<string, string>>(); // from -> to
            try
            {
                foreach (var f in albumFiles)
                {
                    string to = Path.Combine(keep, Path.GetFileName(f));
                    File.Move(f, to);
                    moved.Add(new KeyValuePair<string, string>(f, to));
                }
                foreach (var f in Directory.GetFiles(repairDir))
                {
                    string to = Path.Combine(srcDir, Path.GetFileName(f));
                    if (File.Exists(to))
                        throw new IOException("Ya existe " + to + " y no se sobrescribe.");
                    File.Move(f, to);
                    moved.Add(new KeyValuePair<string, string>(f, to));
                }
            }
            catch
            {
                for (int i = moved.Count - 1; i >= 0; i--)
                {
                    try { File.Move(moved[i].Value, moved[i].Key); } catch { }
                }
                TryDeleteEmptyDir(keep);
                throw;
            }
            TryDeleteEmptyDir(repairDir);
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
