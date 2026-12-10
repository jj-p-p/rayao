// Shared plumbing for the engine commands: config, drive access, TOC and
// metadata conversion between CUETools objects and the protocol DTOs.

using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Net;
using CUETools.AccurateRip;
using CUETools.CDImage;
using CUETools.CTDB;
using CUETools.Processor;
using CUETools.Ripper;

namespace Rayao.Engine
{
    public static class Session
    {
        public const string UserAgent = "Rayao 1.0.0";

        public static CUEConfig NewConfig()
        {
            var config = new CUEConfig();
            // Behave like a fresh CUERipper install, with the choices Rayao makes for the user.
            config.createEACLOG = true;      // write the rip log next to the files
            config.embedLog = true;          // and embed it in the FLAC tags
            config.extractLog = true;
            config.createCUEFileInTracksMode = true;
            config.createCUEFileWhenEmbedded = true;
            config.embedAlbumArt = true;
            config.extractAlbumArt = true;
            config.CopyAlbumArt = false;
            config.detectGaps = true;
            config.preserveHTOA = true;
            config.detectHDCD = false;       // keep it simple: plain 16-bit output
            config.decodeHDCD = false;
            config.ejectAfterRip = false;
            config.oneInstance = false;
            config.checkForUpdates = false;
            config.writeArTagsOnEncode = true;
            config.advanced.WriteCTDBTagsOnEncode = true;
            config.advanced.DetailedCTDBLog = true;
            config.advanced.metadataSearch = CTDBMetadataSearch.Extensive;
            config.trackFilenameFormat = "%tracknumber%. %title%";
            config.ArLogFilenameFormat = "%filename%.accurip";
            // Cue sheets in UTF-8 with BOM: CUETools' default writes ANSI (cp1252) when it
            // can, which mangles titles with typographic quotes for any UTF-8 reader.
            config.alwaysWriteUTF8CUEFile = true;
            config.writeUTF8BOM = true;
            config.AlArtFilenameFormat = "folder.jpg";
            return config;
        }

        public static ICDRipper NewRipper()
        {
            if (CUEProcessorPlugins.ripper == null)
                throw new Exception("No se pudo cargar el módulo de lectura de CD (CUETools.Ripper.SCSI).");
            return Activator.CreateInstance(CUEProcessorPlugins.ripper) as ICDRipper;
        }

        public static char ParseDrive(string drive)
        {
            if (string.IsNullOrWhiteSpace(drive))
                throw new Exception("Falta la letra de la unidad.");
            return char.ToUpperInvariant(drive.Trim()[0]);
        }

        /// <summary>Opens the drive, sets the AccurateRip read offset, returns the ripper.</summary>
        public static ICDRipper OpenDrive(char letter, out bool offsetKnown)
        {
            var ripper = NewRipper();
            try
            {
                ripper.Open(letter);
            }
            catch
            {
                // Open() failing (no disc, drive busy) must not leak the SCSI handle.
                try { ripper.Close(); } catch { }
                throw;
            }
            int offset;
            offsetKnown = AccurateRipVerify.FindDriveReadOffset(ripper.ARName, out offset);
            ripper.DriveOffset = offsetKnown ? offset : 0;
            return ripper;
        }

        public static TocDto ToDto(CDImageLayout toc)
        {
            var dto = new TocDto
            {
                tocId = toc.TOCID,
                musicBrainzId = toc.MusicBrainzId,
                arId = AccurateRipVerify.CalculateAccurateRipId(toc),
                cddbId = AccurateRipVerify.CalculateCDDBId(toc),
                trackCount = toc.TrackCount,
                audioTracks = (int)toc.AudioTracks,
                firstAudio = toc.FirstAudio,
                totalSeconds = toc.AudioLength / 75.0,
                barcode = toc.Barcode,
            };
            for (int i = 1; i <= toc.TrackCount; i++)
            {
                var t = toc[i];
                dto.tracks.Add(new TrackDto
                {
                    number = (int)t.Number,
                    startMsf = t.StartMSF,
                    lengthMsf = t.LengthMSF,
                    seconds = t.Length / 75.0,
                    isAudio = t.IsAudio,
                    preEmphasis = t.PreEmphasis,
                    isrc = t.ISRC,
                });
            }
            return dto;
        }

        public static DriveDto DescribeDrive(char letter)
        {
            var dto = new DriveDto { letter = letter.ToString() };
            ICDRipper ripper = null;
            try
            {
                bool known;
                ripper = OpenDrive(letter, out known);
                dto.arName = ripper.ARName;
                dto.eacName = ripper.EACName;
                dto.offset = ripper.DriveOffset;
                dto.offsetKnown = known;
                dto.hasDisc = ripper.TOC != null && ripper.TOC.TrackCount > 0;
                dto.hasAudio = dto.hasDisc && ripper.TOC.AudioTracks > 0;
                if (dto.hasDisc) dto.toc = ToDto(ripper.TOC);
            }
            catch (Exception ex)
            {
                // Typical: "no disc", "drive not ready". Report it as a drive without disc.
                dto.error = ex.Message;
                dto.hasDisc = false;
                dto.hasAudio = false;
            }
            finally
            {
                try { ripper?.Close(); } catch { }
            }
            return dto;
        }

        public static ReleaseDto ToDto(CTDBResponseMeta m, CDImageLayout toc, CUEToolsDB ctdb, bool fetchThumb)
        {
            var r = new ReleaseDto
            {
                source = m.source,
                id = m.id,
                artist = m.artist ?? "",
                album = m.album ?? "",
                year = m.year ?? "",
                genre = m.genre ?? "",
                barcode = m.barcode ?? "",
                discNumber = m.discnumber ?? "",
                totalDiscs = m.disccount ?? "",
            };
            if (m.release != null && m.release.Length > 0)
            {
                r.country = m.release[0].country;
                r.releaseDate = m.release[0].date;
            }
            if (m.label != null && m.label.Length > 0)
                r.label = m.label[0].name;
            if (m.coverart != null && m.coverart.Length > 0)
            {
                var primary = m.coverart.FirstOrDefault(c => c.primary) ?? m.coverart[0];
                r.coverUrl = primary.uri;
                r.coverThumbUrl = primary.uri150 ?? primary.uri;
                if (fetchThumb && ctdb != null && !string.IsNullOrEmpty(r.coverThumbUrl))
                {
                    try
                    {
                        // The URL comes from the (unauthenticated) CTDB answer: CoverFetch allowlists,
                        // caps and sniffs it; a refusal just leaves the release without a thumbnail.
                        var bytes = CoverFetch.Fetch(r.coverThumbUrl);
                        r.coverThumb = "data:" + CoverFetch.MimeOf(bytes) + ";base64," + Convert.ToBase64String(bytes);
                    }
                    catch { }
                }
            }
            int audio = (int)toc.AudioTracks;
            for (int i = 0; i < audio; i++)
            {
                var t = new MetaTrackDto { title = "", artist = "" };
                if (m.track != null && i < m.track.Length)
                {
                    t.title = m.track[i].name ?? "";
                    t.artist = m.track[i].artist ?? "";
                }
                if (t.title == "") t.title = string.Format("Track {0:00}", i + 1);
                if (t.artist == "") t.artist = r.artist;
                r.tracks.Add(t);
            }
            return r;
        }

        public static ReleaseDto BlankRelease(CDImageLayout toc)
        {
            var r = new ReleaseDto { source = "blank", artist = "Artista desconocido", album = "Álbum desconocido", year = "", genre = "" };
            for (int i = 0; i < toc.AudioTracks; i++)
                r.tracks.Add(new MetaTrackDto { title = string.Format("Track {0:00}", i + 1), artist = r.artist });
            return r;
        }

        /// <summary>Copies the UI-provided metadata into the sheet.</summary>
        public static void ApplyMetadata(CUESheet sheet, ReleaseDto meta)
        {
            var m = new CUEMetadata(sheet.TOC.TOCID, (int)sheet.TOC.AudioTracks);
            m.Artist = meta.artist ?? "";
            m.Title = meta.album ?? "";
            m.Year = meta.year ?? "";
            m.Genre = meta.genre ?? "";
            m.Barcode = meta.barcode ?? "";
            m.DiscNumber = meta.discNumber ?? "";
            m.TotalDiscs = meta.totalDiscs ?? "";
            m.Label = meta.label ?? "";
            m.Country = meta.country ?? "";
            m.ReleaseDate = meta.releaseDate ?? "";
            for (int i = 0; i < m.Tracks.Count; i++)
            {
                var t = meta.tracks != null && i < meta.tracks.Count ? meta.tracks[i] : null;
                m.Tracks[i].Title = t != null && !string.IsNullOrEmpty(t.title) ? t.title : string.Format("Track {0:00}", i + 1);
                m.Tracks[i].Artist = t != null && !string.IsNullOrEmpty(t.artist) ? t.artist : m.Artist;
            }
            sheet.CopyMetadata(m);
        }

        public static DbStatusDto DescribeAr(AccurateRipVerify ar)
        {
            var d = new DbStatusDto();
            d.found = ar.ARStatus == null;
            d.status = ar.ARStatus ?? "encontrado";
            d.total = d.found ? (int)ar.WorstTotal() : 0;
            return d;
        }

        public static DbStatusDto DescribeCtdb(CUEToolsDB ctdb)
        {
            var d = new DbStatusDto();
            d.found = ctdb.DBStatus == null;
            d.status = ctdb.DBStatus ?? "encontrado";
            d.total = d.found ? ctdb.Total : 0;
            d.entries = new List<DbEntryDto>();
            if (d.found)
                foreach (var e in ctdb.Entries)
                    d.entries.Add(new DbEntryDto
                    {
                        confidence = e.conf,
                        hasParity = !string.IsNullOrEmpty(e.hasParity),
                        crc = e.crc.ToString("X8"),
                        hasErrors = e.hasErrors,
                        canRecover = e.canRecover,
                        status = e.Status,
                    });
            return d;
        }

        /// <summary>Reads a file as text tolerating the UTF-8/ANSI mix CUETools writes.</summary>
        public static string ReadTextSafe(string path)
        {
            try { return File.Exists(path) ? File.ReadAllText(path) : null; }
            catch { return null; }
        }
    }
}
