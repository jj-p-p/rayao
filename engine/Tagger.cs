// Final tagging of the ripped files, done by Rayao instead of CUESheet.Go().
//
// CUETools reopens every output file at the end of Go() to write tags. On
// Windows a freshly written file is routinely held for a moment by another
// process (Defender, the search indexer, a media player scanning the music
// folder), and CUETools has no retry: the exception aborts Go() after the
// audio was already ripped and verified. Rayao writes the same tag set itself,
// retrying on sharing violations, and never lets a tagging problem discard a
// verified rip.

using System;
using System.Collections.Generic;
using System.Collections.Specialized;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Threading;
using CUETools.Processor;

namespace Rayao.Engine
{
    internal static class Tagger
    {
        private const int ErrorSharingViolation = 32;
        private const int ErrorLockViolation = 33;

        /// <summary>True when the exception (or an inner one) is "file in use by another process".</summary>
        public static bool IsSharingViolation(Exception ex)
        {
            for (var e = ex; e != null; e = e.InnerException)
            {
                if (!(e is IOException)) continue;
                int code = e.HResult & 0xFFFF;
                if (code == ErrorSharingViolation || code == ErrorLockViolation) return true;
            }
            return false;
        }

        /// <summary>
        /// Runs <paramref name="action"/>, retrying with backoff while it fails with a
        /// sharing violation, up to <paramref name="timeoutMs"/>. Other exceptions and
        /// the final timeout propagate. Returns the number of retries that were needed.
        /// </summary>
        public static int RetryWhileLocked(Action action, int timeoutMs = 30000, Action<int> onRetry = null)
        {
            var clock = Stopwatch.StartNew();
            int delay = 250, retries = 0;
            while (true)
            {
                try
                {
                    action();
                    return retries;
                }
                catch (Exception ex) when (IsSharingViolation(ex) && clock.ElapsedMilliseconds + delay <= timeoutMs)
                {
                    retries++;
                    onRetry?.Invoke(retries);
                    Thread.Sleep(delay);
                    delay = Math.Min(3000, delay * 2);
                }
            }
        }

        public class Plan
        {
            public CUESheet sheet;
            public CUEConfig config;
            public bool image;
            public bool embedCover;
            public bool embedLog;
            public string logText;
            public int bestOffset;
            public bool arFound;
            public bool ctdbFound;
            /// <summary>Audio files to tag, in track order.</summary>
            public List<string> files;
        }

        /// <summary>Output audio files in track order, as CUESheet named them.</summary>
        public static List<string> OutputFiles(CUESheet sheet, bool image)
        {
            var files = new List<string>();
            if (image)
            {
                files.Add(Path.Combine(sheet.OutputDir, sheet.SingleFilename));
                return files;
            }
            for (int i = 0; i < sheet.TrackCount; i++)
                files.Add(Path.Combine(sheet.OutputDir, sheet.TrackFilenames[i]));
            return files;
        }

        /// <summary>
        /// Writes the complete tag set to every output file. Files that stay locked
        /// past the timeout are reported, not fatal: the audio is already safe.
        /// </summary>
        /// <returns>Paths that could not be tagged (empty on full success).</returns>
        public static List<string> WriteAll(Plan p)
        {
            var failed = new List<string>();
            var files = p.files ?? OutputFiles(p.sheet, p.image);
            for (int i = 0; i < files.Count; i++)
            {
                string path = files[i];
                if (!File.Exists(path)) { failed.Add(path); continue; }
                int track = p.image ? -1 : i;
                try
                {
                    int retries = RetryWhileLocked(() => WriteOne(p, path, track),
                        onRetry: n => { if (n == 1) Out.Status("Archivo en uso por otro programa, reintentando etiquetas: " + Path.GetFileName(path)); });
                    if (retries > 0) Out.Status("Etiquetas escritas tras " + retries + " reintento(s): " + Path.GetFileName(path));
                }
                catch (Exception ex)
                {
                    Out.Status("No se pudieron escribir las etiquetas de " + Path.GetFileName(path) + ": " + ex.Message);
                    failed.Add(path);
                }
            }
            return failed;
        }

        /// <summary>Same tag set CUETools' GenerateTrackTags/GenerateAlbumTags produce.</summary>
        public static NameValueCollection BuildTags(Plan p, int track)
        {
            var sheet = p.sheet;
            var meta = sheet.Metadata;
            var tags = new NameValueCollection();
            bool various = false;
            for (int t = 1; t < sheet.TrackCount; t++)
                if (meta.Tracks[t].Artist != meta.Tracks[0].Artist) various = true;

            if (track >= 0)
            {
                var tm = meta.Tracks[track];
                Add(tags, "TITLE", tm.Title);
                Add(tags, "ARTIST", string.IsNullOrEmpty(tm.Artist) ? meta.Artist : tm.Artist);
                Add(tags, "TRACKNUMBER", (track + 1).ToString("00"));
                Add(tags, "TRACKTOTAL", sheet.TrackCount.ToString());
                Add(tags, "ISRC", tm.ISRC);
            }
            else
            {
                Add(tags, "ARTIST", meta.Artist);
                Add(tags, "TITLE", meta.Title);
                Add(tags, "CUESHEET", sheet.GetCUESheetContents(sheet.OutputStyle));
            }
            Add(tags, "ALBUM", meta.Title);
            if (various || track < 0) Add(tags, "ALBUMARTIST", meta.Artist);
            Add(tags, "DATE", meta.Year);
            Add(tags, "GENRE", meta.Genre);
            Add(tags, "COMMENT", meta.Comment);
            Add(tags, "DISCNUMBER", meta.DiscNumber);
            Add(tags, "DISCTOTAL", meta.TotalDiscs);
            Add(tags, "RELEASEDATE", meta.ReleaseDate);
            Add(tags, "LABEL", meta.Label);
            Add(tags, "CATALOGNUMBER", meta.LabelNo);
            Add(tags, "RELEASECOUNTRY", meta.Country);
            Add(tags, "DISCSUBTITLE", meta.DiscName);
            if (!string.IsNullOrEmpty(meta.Barcode)) Add(tags, "BARCODE", meta.Barcode);
            if (p.embedLog && !string.IsNullOrEmpty(p.logText)) Add(tags, "LOG", p.logText);
            if (p.arFound) sheet.GenerateAccurateRipTags(tags, p.bestOffset, track);
            if (p.ctdbFound) sheet.GenerateCTDBTags(tags, track);
            return tags;
        }

        private static void Add(NameValueCollection tags, string key, string value)
        {
            if (!string.IsNullOrEmpty(value)) tags.Add(key, value);
        }

        private static void WriteOne(Plan p, string path, int track)
        {
            var tags = BuildTags(p, track);
            TagLib.UserDefined.AdditionalFileTypes.Config = p.config.advanced;
            var file = TagLib.File.Create(new TagLib.File.LocalFileAbstraction(path));
            try
            {
                RemoveStaleFields(file, track);
                Tagging.UpdateTags(file, tags, p.config.advanced, p.config.advanced.UseId3v24);
                if (p.embedCover && p.sheet.AlbumArt != null && p.sheet.AlbumArt.Count > 0)
                    file.Tag.Pictures = p.sheet.AlbumArt.ToArray();
                file.Save();
            }
            finally
            {
                file.Dispose();
            }
        }

        /// <summary>
        /// A per-track file must not carry album-image fields (CUESHEET, cue_trackNN_*),
        /// and vice versa; drop whatever a previous tagging pass of the other kind left.
        /// </summary>
        internal static void RemoveStaleFields(TagLib.File file, int track)
        {
            var xiph = file.GetTag(TagLib.TagTypes.Xiph) as TagLib.Ogg.XiphComment;
            if (xiph == null) return;
            var stale = new List<string>();
            foreach (string key in xiph)
            {
                string k = key.ToUpperInvariant();
                if (track >= 0 && (k == "CUESHEET" || k.StartsWith("CUE_TRACK"))) stale.Add(key);
                if (track < 0 && (k == "TRACKNUMBER" || k == "TRACKTOTAL" || k == "ISRC")) stale.Add(key);
            }
            foreach (var key in stale) xiph.RemoveField(key);
        }

        /// <summary>Builds the plan from a sheet that already ran (or attempted) Go().</summary>
        /// <param name="files">Explicit audio files (verify mode, where the sheet has no output dir); null = the sheet's output files.</param>
        public static Plan PlanFor(CUESheet sheet, CUEConfig config, bool image, bool embedCover, bool embedLog, string logText, List<string> files = null)
        {
            var plan = new Plan
            {
                sheet = sheet, config = config, image = image, embedCover = embedCover, embedLog = embedLog, logText = logText, files = files,
                arFound = sheet.ArVerify != null && sheet.ArVerify.ExceptionStatus == WebExceptionStatus.Success && sheet.ArVerify.ARStatus == null,
                ctdbFound = sheet.CTDB != null && sheet.CTDB.QueryExceptionStatus == WebExceptionStatus.Success && sheet.CTDB.DBStatus == null,
            };
            if (plan.arFound)
            {
                uint tracksMatch; int bestOffset;
                sheet.FindBestOffset(1, true, out tracksMatch, out bestOffset);
                plan.bestOffset = bestOffset;
            }
            return plan;
        }
    }
}
