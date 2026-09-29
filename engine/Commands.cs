// The four engine commands: drives, lookup, rip, repair.

using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Net;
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
        private static ICDRipper _activeRipper;

        /// <summary>Called from the stdin watcher thread.</summary>
        public static void Control(string command)
        {
            var sheet = _active;
            if (sheet == null) return;
            switch (command)
            {
                case "stop": sheet.Stop(); break;
                case "pause": sheet.Pause(); break;
            }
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
                _activeRipper = ripper;

                var toc = ripper.TOC;
                sheet = new CUESheet(config);
                sheet.OpenCD(ripper);
                sheet.Action = CUEAction.Encode;
                _active = sheet;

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
                    ? "%artist%\\[%year% - ]%album%[ '('disc %discnumberandname%')']\\%artist% - %album%"
                    : req.folderTemplate.Trim().TrimEnd('\\', '/');
                string template = EscapeTemplate(req.outDir) + "\\" + folderTemplate + ".cue";
                string pathOut = sheet.GenerateUniqueOutputPath(template, image ? ".flac" : ".cue", CUEAction.Encode, null);
                if (string.IsNullOrEmpty(pathOut))
                    throw new Exception("No se pudo generar la ruta de salida.");
                sheet.GenerateFilenames(AudioEncoderType.Lossless, "flac", pathOut);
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
                string status = sheet.Go();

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
                done.canRepair = ctdbOk && failed > 0 && sheet.CTDB.Entries.Any(en => en.hasErrors && en.canRecover);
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
                        ctdbConfidence = ctdbOk && sheet.CTDB.DBStatus == null ? sheet.CTDB.GetConfidence(i) : 0,
                        ctdbTotal = ctdbOk && sheet.CTDB.DBStatus == null ? sheet.CTDB.Total : 0,
                        failedSectors = ripper.FailedSectors.PopulationCount((int)t.Start, (int)t.Length),
                    };
                    done.tracks.Add(tr);
                }
                var logPath = Path.ChangeExtension(sheet.OutputPath, ".log");
                done.logPath = File.Exists(logPath) ? logPath : null;
                done.logText = Session.ReadTextSafe(logPath) ?? sheet.AccurateRipLog;

                // Release the drive before any repair pass reads the files back.
                _active = null;
                sheet.Close(); sheet = null; ripper = null;

                // 8. Repair from CTDB parity when the disc had unreadable sectors.
                if (done.canRepair && req.autoRepair)
                {
                    Out.Emit(new RepairStartEvent { cuePath = done.cuePath });
                    try
                    {
                        var rep = Repair(done.cuePath, null, emitDone: false);
                        done.repaired = rep.repaired;
                        done.repairStatus = rep.status;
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
                _activeRipper = null;
                try { sheet?.Close(); } catch { }
                try { ripper?.Close(); } catch { }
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
            public string cuePath;
            public string logText;
            public List<TrackResultDto> tracks = new List<TrackResultDto>();
        }

        /// <summary>
        /// Verifies a ripped cue sheet against CTDB and, if an entry with parity data
        /// matches closely enough, rewrites the audio with the errors corrected. The
        /// repaired files replace the originals, which are kept in a subfolder.
        /// </summary>
        public static RepairOutcome Repair(string cuePath, string outDir, bool emitDone)
        {
            if (!File.Exists(cuePath)) throw new Exception("No existe el cue: " + cuePath);
            var config = Session.NewConfig();
            config.createEACLOG = false; // don't pretend the repaired copy is a fresh rip log
            var outcome = new RepairOutcome { cuePath = cuePath };
            string srcDir = Path.GetDirectoryName(cuePath);
            string repairDir = outDir ?? Path.Combine(srcDir, "_rayao_reparando");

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
                sheet.Action = CUEAction.Verify;
                bool image = sheet.OutputStyle == CUEStyle.SingleFileWithCUE || sheet.OutputStyle == CUEStyle.SingleFile;
                sheet.OutputStyle = image ? CUEStyle.SingleFileWithCUE : CUEStyle.GapsAppended;
                Directory.CreateDirectory(repairDir);
                string pathOut = Path.Combine(repairDir, Path.GetFileNameWithoutExtension(cuePath) + (image ? ".flac" : ".cue"));
                sheet.GenerateFilenames(AudioEncoderType.Lossless, "flac", pathOut);

                Out.Status("Verificando contra CUETools DB y reparando...");
                string status = sheet.ExecuteScript(config.scripts["repair"]);
                outcome.status = status;

                bool wrote = Directory.Exists(repairDir) && Directory.GetFiles(repairDir, "*.flac").Length > 0;
                if (!wrote)
                {
                    outcome.repaired = false;
                    try { Directory.Delete(repairDir, true); } catch { }
                    if (emitDone) Out.Emit(new RepairDone { repaired = false, status = status, cuePath = cuePath, tracks = new List<TrackResultDto>() });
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
                sheet.Close();

                // Swap: originals -> "original (con errores)", repaired -> in place.
                string keep = Path.Combine(srcDir, "original (con errores)");
                Directory.CreateDirectory(keep);
                foreach (var f in Directory.GetFiles(srcDir))
                {
                    string ext = Path.GetExtension(f).ToLowerInvariant();
                    if (ext == ".flac" || ext == ".cue" || ext == ".accurip" || ext == ".m3u")
                        File.Move(f, Path.Combine(keep, Path.GetFileName(f)));
                }
                foreach (var f in Directory.GetFiles(repairDir))
                    File.Move(f, Path.Combine(srcDir, Path.GetFileName(f)));
                try { Directory.Delete(repairDir, true); } catch { }

                outcome.repaired = true;
                outcome.cuePath = Path.Combine(srcDir, Path.GetFileName(image ? Path.ChangeExtension(cuePath, ".cue") : cuePath));
                var accurip = Directory.GetFiles(srcDir, "*.accurip").FirstOrDefault();
                outcome.logText = accurip != null ? Session.ReadTextSafe(accurip) : null;
                if (emitDone) Out.Emit(new RepairDone { repaired = true, status = status, cuePath = outcome.cuePath, tracks = outcome.tracks });
                return outcome;
            }
            finally
            {
                try { sheet.Close(); } catch { }
            }
        }
    }
}
