// Rayao engine <-> shell protocol.
//
// Every message the engine prints on stdout is one JSON object per line
// with an "ev" discriminator. Commands that return a single result print
// exactly one line ({"ev":"result", ...}); long-running commands stream
// progress lines and finish with {"ev":"done"} or {"ev":"error"}.
//
// The Rust side (src-tauri) forwards each line to the UI untouched, so the
// TypeScript types in src/engine.ts mirror the classes below.

using System;
using System.Collections.Generic;
using System.IO;
using System.Text;
using Newtonsoft.Json;

namespace Rayao.Engine
{
    public static class Out
    {
        private static readonly object Gate = new object();
        private static readonly TextWriter Writer;

        static Out()
        {
            // UTF-8 without BOM, one flush per line: the shell reads line by line.
            var stdout = Console.OpenStandardOutput();
            Writer = new StreamWriter(stdout, new UTF8Encoding(false)) { AutoFlush = true };
        }

        public static void Emit(object message)
        {
            string line = JsonConvert.SerializeObject(message, Formatting.None,
                new JsonSerializerSettings { NullValueHandling = NullValueHandling.Ignore });
            lock (Gate)
            {
                Writer.WriteLine(line);
            }
        }

        public static void Status(string text)
        {
            Emit(new { ev = "status", text });
        }

        public static void Error(string text, string detail = null)
        {
            Emit(new { ev = "error", text, detail });
        }
    }

    public class TrackDto
    {
        public int number;
        public string startMsf;
        public string lengthMsf;
        public double seconds;
        public bool isAudio;
        public bool preEmphasis;
        public string isrc;
    }

    public class TocDto
    {
        public string tocId;
        public string musicBrainzId;
        public string arId;
        public string cddbId;
        public int trackCount;
        public int audioTracks;
        public int firstAudio;
        public double totalSeconds;
        public string barcode;
        public List<TrackDto> tracks = new List<TrackDto>();
    }

    public class DriveDto
    {
        public string letter;
        public string arName;
        public string eacName;
        public int offset;
        public bool offsetKnown;
        public bool hasDisc;
        public bool hasAudio;
        public string error;
        public TocDto toc;
    }

    public class MetaTrackDto
    {
        public string title;
        public string artist;
    }

    public class ReleaseDto
    {
        public string source;
        public string id;
        public string artist;
        public string album;
        public string year;
        public string genre;
        public string barcode;
        public string discNumber;
        public string totalDiscs;
        public string label;
        public string country;
        public string releaseDate;
        public string coverUrl;
        public string coverThumbUrl;
        /// <summary>data: URL of a small thumbnail, fetched by the engine so the UI needs no network access.</summary>
        public string coverThumb;
        public List<MetaTrackDto> tracks = new List<MetaTrackDto>();
    }

    public class DbEntryDto
    {
        public int confidence;
        public bool hasParity;
        public string crc;
        public bool hasErrors;
        public bool canRecover;
        public string status;
    }

    public class DbStatusDto
    {
        public bool found;
        public int total;
        public string status;
        public List<DbEntryDto> entries;
    }

    public class LookupResult
    {
        public string ev = "result";
        public DriveDto drive;
        public DbStatusDto accurateRip;
        public DbStatusDto ctdb;
        public List<ReleaseDto> releases = new List<ReleaseDto>();
    }

    /// <summary>What the UI sends back for a rip: the (possibly edited) metadata plus options.</summary>
    public class RipRequest
    {
        public string drive;
        public string outDir;
        /// <summary>0 burst, 1 secure, 2 paranoid (CUETools CorrectionQuality).</summary>
        public int mode = 1;
        /// <summary>Requested read speed multiplier; 0 = drive maximum.</summary>
        public int speed = 0;
        public bool testAndCopy = false;
        /// <summary>"tracks" (one FLAC per track + cue) or "image" (single FLAC with embedded cue).</summary>
        public string style = "tracks";
        public bool autoRepair = true;
        public bool submitToCtdb = true;
        public bool eject = false;
        /// <summary>CUETools path template for the album folder + cue name, relative to outDir.</summary>
        public string folderTemplate = DefaultFolderTemplate;

        /// <summary>
        /// %unique% appends " (1)", " (2)"... when the folder already holds a rip, so a
        /// second rip of the same disc never overwrites the first (non-destructive default).
        /// </summary>
        public const string DefaultFolderTemplate =
            "%artist%\\[%year% - ]%album%[ '('disc %discnumberandname%')'][ '('%unique%')']\\%artist% - %album%";
        /// <summary>CUETools template for each track file name.</summary>
        public string trackTemplate = "%tracknumber%. %title%";
        /// <summary>FLAC compression level 0..8 (libFLAC), default 5.</summary>
        public int flacLevel = 5;
        public bool embedCover = true;
        public bool saveCoverFile = true;
        public bool embedLog = true;
        public bool writeLog = true;
        public ReleaseDto meta;
    }

    // ---- streamed events (rip / repair) ------------------------------------

    public class SpeedEvent
    {
        public string ev = "speed";
        public int requested;
        public bool ok;
        public string problem;
    }

    public class DatabasesEvent
    {
        public string ev = "databases";
        public DbStatusDto accurateRip;
        public DbStatusDto ctdb;
        public int offset;
        public bool offsetKnown;
    }

    public class OutputEvent
    {
        public string ev = "output";
        public string cuePath;
        public string outDir;
    }

    /// <summary>Progress of the drive reader (sectors). Only during the rip phase.</summary>
    public class ReadEvent
    {
        public string ev = "read";
        public string action;
        public int position;
        public int passStart;
        public int passEnd;
        public int pass;
        public int errors;
        public double speed;
        public int total;
        public int quality;
        public int track;
    }

    /// <summary>Progress of CUESheet (percent). Encoding, verification and repair.</summary>
    public class ProgressEvent
    {
        public string ev = "progress";
        public string text;
        public double percent;
        public string input;
        public string output;
        /// <summary>"repair" while repairing, null otherwise.</summary>
        public string phase;
    }

    public class RepairStartEvent
    {
        public string ev = "repair-start";
        public string cuePath;
    }

    public class RepairEntryEvent
    {
        public string ev = "repair-entry";
        public int confidence;
        public int choices;
    }

    public class StoppedEvent
    {
        public string ev = "stopped";
    }

    /// <summary>
    /// Final event of the standalone `repair` command. Distinct from RipDone on
    /// purpose: the UI must never have to guess which one it received.
    /// </summary>
    public class RepairDone
    {
        public string ev = "repair-done";
        public bool repaired;
        /// <summary>CUETools verification status after the attempt (AR/CTDB summary).</summary>
        public string status;
        /// <summary>Human-readable reason when nothing was repaired.</summary>
        public string repairStatus;
        /// <summary>See Verdict.cs: "repaired-accuraterip", "repaired-ctdb-only", "repaired-unconfirmed" or "not-repaired".</summary>
        public string verification;
        public string cuePath;
        /// <summary>Always false after an attempt: the parity either fixed it or it cannot.</summary>
        public bool canRepair = false;
        public List<TrackResultDto> tracks;
    }

    /// <summary>Progress of the standalone `split` command, 0..100 and never backwards.</summary>
    public class SplitProgressEvent
    {
        public string ev = "split-progress";
        public double percent;
        public string text;
    }

    /// <summary>Final event of `split`: the originals are in keepDir and the tracks in place.</summary>
    public class SplitDone
    {
        public string ev = "split-done";
        public int tracks;
        public string keepDir;
        public string cuePath;
        /// <summary>Always true: an identity mismatch ends in "error" and no swap.</summary>
        public bool pcmVerified;
        public string pcmMd5;
        /// <summary>The image's own MD5; absent when its STREAMINFO left it in zeros.</summary>
        public string streamInfoMd5;
    }

    public class TrackResultDto
    {
        public int number;
        public string title;
        public string file;
        public uint arConfidence;
        public uint arTotal;
        public string arCrc;
        public int ctdbConfidence;
        public int ctdbTotal;
        public int failedSectors;
    }

    public class RipDone
    {
        public string ev = "done";
        public string status;
        public string cuePath;
        public string outDir;
        public string logPath;
        public string logText;
        public int failedSectors;
        /// <summary>AccurateRip found the disc and every track matched.</summary>
        public bool accurate;
        /// <summary>CUETools DB found the disc and every track matched (independent of AccurateRip).</summary>
        public bool ctdbAccurate;
        public bool canRepair;
        public bool repaired;
        public string repairStatus;
        /// <summary>See Verdict.cs: which source, if any, confirms this copy.</summary>
        public string verification;
        public double elapsedSeconds;
        /// <summary>Files whose tags could not be written (still locked after the retries). Audio is intact.</summary>
        public List<string> untaggedFiles = new List<string>();
        public List<TrackResultDto> tracks = new List<TrackResultDto>();
    }
}
