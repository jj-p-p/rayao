//! The music library: which folders to scan, the index of albums and tracks
//! built from the FLAC metadata, and where covers get cached.
//!
//! Everything here is plain sync Rust; lib.rs wraps it in Tauri commands and
//! runs the scan on a blocking task. The index is rebuilt from scratch on each
//! scan (a few hundred albums parse in seconds since only metadata is read).

use crate::flac::{self, FlacMeta};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

/// Folders Rayao itself creates that must never be indexed as albums.
const IGNORED_DIRS: [&str; 4] = [
    ASIDE_DIR,
    "_rayao_reparando",
    "original (imagen completa)",
    "_rayao_separando",
];

/// Where a broken FLAC goes when the user sets it aside. The library ignores it.
pub const ASIDE_DIR: &str = "original (con errores)";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Track {
    pub path: String,
    pub title: String,
    pub artist: String,
    pub album: String,
    pub album_artist: Option<String>,
    pub year: Option<String>,
    pub track_number: Option<u32>,
    pub disc_number: Option<u32>,
    pub duration_seconds: f64,
    pub sample_rate: u32,
    pub bits_per_sample: u8,
    pub channels: u8,
    pub has_lyrics: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Album {
    pub id: String,
    pub artist: String,
    pub title: String,
    pub year: String,
    pub folder: String,
    pub cover_path: Option<String>,
    /// Changes when the image does: the cached file keeps its name, so the UI needs
    /// this to tell the webview that it holds a different picture.
    #[serde(default)]
    pub cover_version: Option<String>,
    pub tracks: Vec<Track>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LibraryIndex {
    pub scanned_at: String,
    pub roots: Vec<String>,
    pub albums: Vec<Album>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScanProgress {
    pub scanned: usize,
    pub total: usize,
    pub current: String,
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct RootsFile {
    roots: Vec<String>,
    /// True once the user has chosen roots (even none). Files written before
    /// this flag existed lack it, and an empty list there still means defaults.
    #[serde(default)]
    explicit: bool,
}

// ------------------------------------------------------------ roots

/// Roots to scan. The backend is the single owner: what the user saved wins,
/// including an explicitly empty list; the defaults apply only on first run
/// (no file yet) or for a legacy file without the `explicit` flag.
pub fn load_roots(path: &Path, defaults: Vec<String>) -> Vec<String> {
    let saved: Option<RootsFile> = std::fs::read_to_string(path)
        .ok()
        .and_then(|t| serde_json::from_str(&t).ok());
    resolve_roots(saved, defaults)
}

/// Pure part of `load_roots`.
fn resolve_roots(saved: Option<RootsFile>, defaults: Vec<String>) -> Vec<String> {
    match saved {
        Some(f) if f.explicit || !f.roots.is_empty() => f.roots,
        _ => defaults,
    }
}

pub fn save_roots(path: &Path, roots: &[String]) -> std::io::Result<()> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let file = RootsFile {
        roots: roots.to_vec(),
        explicit: true,
    };
    std::fs::write(
        path,
        serde_json::to_string_pretty(&file).map_err(std::io::Error::other)?,
    )
}

/// The index of a library with no roots: nothing scanned, nothing listed.
pub fn empty_index() -> LibraryIndex {
    LibraryIndex {
        scanned_at: iso_timestamp_now(),
        roots: Vec::new(),
        albums: Vec::new(),
    }
}

/// The user's Music folder plus the rip output folder from settings, deduplicated,
/// keeping only folders that exist.
pub fn default_roots(audio_dir: Option<PathBuf>, settings_out_dir: Option<String>) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let mut push = |p: PathBuf| {
        if p.is_dir() {
            let s = p
                .to_string_lossy()
                .trim_end_matches(['\\', '/'])
                .to_string();
            if !out.iter().any(|x| x.eq_ignore_ascii_case(&s)) {
                out.push(s);
            }
        }
    };
    if let Some(a) = audio_dir {
        push(a);
    }
    if let Some(o) = settings_out_dir {
        if !o.trim().is_empty() {
            push(PathBuf::from(o));
        }
    }
    out
}

/// Reads `outDir` from the rip settings file, if present.
pub fn settings_out_dir(settings_path: &Path) -> Option<String> {
    let text = std::fs::read_to_string(settings_path).ok()?;
    let v: serde_json::Value = serde_json::from_str(&text).ok()?;
    v.get("outDir")?.as_str().map(|s| s.to_string())
}

// ------------------------------------------------------------ scanning

pub fn is_ignored_dir(name: &str) -> bool {
    let n = name.trim().to_lowercase();
    IGNORED_DIRS.iter().any(|d| *d == n)
}

/// All `.flac` files under the roots, depth first, sorted by path. Rayao's own
/// keep and staging folders are skipped; unreadable folders are ignored.
pub fn collect_flac_files(roots: &[String]) -> Vec<PathBuf> {
    let mut out = Vec::new();
    for root in roots {
        walk(Path::new(root), &mut out, 0);
    }
    out.sort();
    out.dedup();
    out
}

fn walk(dir: &Path, out: &mut Vec<PathBuf>, depth: usize) {
    if depth > 32 {
        return;
    }
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(kind) = entry.file_type() else {
            continue;
        };
        if kind.is_dir() {
            let name = entry.file_name().to_string_lossy().to_string();
            if !is_ignored_dir(&name) {
                walk(&path, out, depth + 1);
            }
        } else if kind.is_file()
            && path
                .extension()
                .is_some_and(|e| e.eq_ignore_ascii_case("flac"))
        {
            out.push(path);
        }
    }
}

/// FNV-1a 64-bit, hex encoded: a stable id for a folder path across scans.
pub fn stable_id(text: &str) -> String {
    fnv1a(text.to_lowercase().as_bytes())
}

/// Identifies the bytes of a cover.
fn content_version(data: &[u8]) -> String {
    fnv1a(data)
}

fn fnv1a(bytes: &[u8]) -> String {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for b in bytes {
        hash ^= u64::from(*b);
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    format!("{hash:016x}")
}

/// "5", "05" and "5/13" all give 5; anything else gives None.
pub fn parse_number(text: Option<&str>) -> Option<u32> {
    let t = text?.trim();
    let head = t.split('/').next()?.trim();
    head.parse::<u32>().ok()
}

pub fn track_from_meta(path: &Path, meta: &FlacMeta) -> Track {
    let si = meta.stream_info.clone().unwrap_or(flac::StreamInfo {
        sample_rate: 0,
        channels: 0,
        bits_per_sample: 0,
        total_samples: 0,
    });
    let file_stem = path
        .file_stem()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_default();
    let album_artist = meta
        .tag("ALBUMARTIST")
        .or_else(|| meta.tag("ALBUM ARTIST"))
        .map(|s| s.to_string());
    let artist = meta
        .tag("ARTIST")
        .map(|s| s.to_string())
        .or_else(|| album_artist.clone())
        .unwrap_or_else(|| "Artista desconocido".to_string());
    let has_lyrics = ["LYRICS", "UNSYNCEDLYRICS", "SYNCEDLYRICS"]
        .iter()
        .any(|k| meta.tag(k).is_some());
    Track {
        path: path.to_string_lossy().to_string(),
        title: meta
            .tag("TITLE")
            .map(|s| s.to_string())
            .unwrap_or(file_stem),
        artist,
        album: meta
            .tag("ALBUM")
            .map(|s| s.to_string())
            .unwrap_or_else(|| folder_name(path)),
        album_artist,
        year: meta
            .tag("DATE")
            .or_else(|| meta.tag("YEAR"))
            .map(|s| s.chars().take(4).collect()),
        track_number: parse_number(meta.tag("TRACKNUMBER")),
        disc_number: parse_number(meta.tag("DISCNUMBER")),
        duration_seconds: si.duration_seconds(),
        sample_rate: si.sample_rate,
        bits_per_sample: si.bits_per_sample,
        channels: si.channels,
        has_lyrics,
    }
}

fn folder_name(path: &Path) -> String {
    path.parent()
        .and_then(|p| p.file_name())
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_default()
}

/// Extension for a cached cover from its MIME type; None for unsupported types.
pub fn cover_extension(mime: &str) -> Option<&'static str> {
    match mime.trim().to_ascii_lowercase().as_str() {
        "image/jpeg" | "image/jpg" => Some("jpg"),
        "image/png" => Some("png"),
        _ => None,
    }
}

/// Tracks of one folder plus the cover already written for it, so no image
/// bytes are ever retained across files.
#[derive(Debug, Default)]
struct FolderEntry {
    tracks: Vec<Track>,
    cover_path: Option<String>,
    cover_version: Option<String>,
}

/// Builds the index from the files, grouping tracks by folder into albums.
///
/// `read_meta` returns the parsed metadata for a file (None = skip it), so tests
/// can feed synthetic metadata; `progress` is called every 20 files and at the
/// end. Covers are written to `covers_dir/<album id>.<ext>` the moment the
/// first track of a folder that carries one is met; later covers in the same
/// folder are ignored and their bytes dropped with the metadata.
pub fn build_index<F, P>(
    roots: &[String],
    files: &[PathBuf],
    covers_dir: &Path,
    mut read_meta: F,
    mut progress: P,
) -> LibraryIndex
where
    F: FnMut(&Path) -> Option<FlacMeta>,
    P: FnMut(ScanProgress),
{
    let mut by_folder: BTreeMap<String, FolderEntry> = BTreeMap::new();
    for (i, file) in files.iter().enumerate() {
        if i % 20 == 0 {
            progress(ScanProgress {
                scanned: i,
                total: files.len(),
                current: file.to_string_lossy().to_string(),
            });
        }
        let Some(meta) = read_meta(file) else {
            continue;
        };
        let track = track_from_meta(file, &meta);
        let folder = file
            .parent()
            .map(|p| p.to_string_lossy().to_string())
            .unwrap_or_default();
        let entry = by_folder.entry(folder.clone()).or_default();
        if entry.cover_path.is_none() {
            if let Some(p) = meta.cover() {
                if let Some(ext) = cover_extension(&p.mime) {
                    entry.cover_path = write_cover(covers_dir, &stable_id(&folder), ext, &p.data);
                    entry.cover_version =
                        entry.cover_path.as_ref().map(|_| content_version(&p.data));
                }
            }
        }
        entry.tracks.push(track);
        // `meta` (and any cover bytes in it) is dropped here, before the next file.
    }
    progress(ScanProgress {
        scanned: files.len(),
        total: files.len(),
        current: String::new(),
    });

    let mut albums = Vec::new();
    for (folder, entry) in by_folder {
        let FolderEntry {
            mut tracks,
            cover_path,
            cover_version,
        } = entry;
        tracks.sort_by(|a, b| {
            (
                a.disc_number.unwrap_or(1),
                a.track_number.unwrap_or(u32::MAX),
                &a.path,
            )
                .cmp(&(
                    b.disc_number.unwrap_or(1),
                    b.track_number.unwrap_or(u32::MAX),
                    &b.path,
                ))
        });
        let id = stable_id(&folder);
        let first = &tracks[0];
        let artist = first
            .album_artist
            .clone()
            .unwrap_or_else(|| first.artist.clone());
        let title = first.album.clone();
        let year = first.year.clone().unwrap_or_default();
        albums.push(Album {
            id,
            artist,
            title,
            year,
            folder,
            cover_path,
            cover_version,
            tracks,
        });
    }
    albums.sort_by(album_order);
    LibraryIndex {
        scanned_at: iso_timestamp_now(),
        roots: roots.to_vec(),
        albums,
    }
}

/// The order of the albums in an index.
fn album_order(a: &Album, b: &Album) -> std::cmp::Ordering {
    (a.artist.to_lowercase(), &a.year, a.title.to_lowercase()).cmp(&(
        b.artist.to_lowercase(),
        &b.year,
        b.title.to_lowercase(),
    ))
}

/// Puts an album in its place, keeping the index in the order a full scan gives.
pub fn insert_album_sorted(albums: &mut Vec<Album>, album: Album) {
    let at = albums.partition_point(|a| album_order(a, &album) != std::cmp::Ordering::Greater);
    albums.insert(at, album);
}

/// Extensions a cached cover can have (`cover_extension` gives one of these).
const COVER_EXTENSIONS: [&str; 2] = ["jpg", "png"];

/// Removes the cached covers of an album other than `keep`: a cover that changed
/// from JPEG to PNG must not leave the old file behind, and an album without a
/// cover must not keep showing one.
pub fn purge_stale_covers(covers_dir: &Path, id: &str, keep: Option<&str>) {
    for ext in COVER_EXTENSIONS {
        let path = covers_dir.join(format!("{id}.{ext}"));
        if keep != Some(path.to_string_lossy().as_ref()) {
            let _ = std::fs::remove_file(&path);
        }
    }
}

fn write_cover(covers_dir: &Path, id: &str, ext: &str, data: &[u8]) -> Option<String> {
    std::fs::create_dir_all(covers_dir).ok()?;
    let path = covers_dir.join(format!("{id}.{ext}"));
    // Skip the write when the cached file already holds the same bytes.
    let same = std::fs::metadata(&path)
        .map(|m| m.len() == data.len() as u64)
        .unwrap_or(false)
        && std::fs::read(&path).map(|d| d == data).unwrap_or(false);
    if !same {
        std::fs::write(&path, data).ok()?;
    }
    Some(path.to_string_lossy().to_string())
}

pub fn load_index(path: &Path) -> Option<LibraryIndex> {
    let text = std::fs::read_to_string(path).ok()?;
    serde_json::from_str(&text).ok()
}

pub fn save_index(path: &Path, index: &LibraryIndex) -> std::io::Result<()> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    std::fs::write(
        path,
        serde_json::to_string(index).map_err(std::io::Error::other)?,
    )
}

// ------------------------------------------------------------ time

/// UTC timestamp like `2026-09-29T03:15:07Z`, without pulling in a date crate.
pub fn iso_timestamp_now() -> String {
    let secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    iso_timestamp(secs)
}

pub fn iso_timestamp(unix_secs: u64) -> String {
    let days = unix_secs / 86_400;
    let rem = unix_secs % 86_400;
    let (y, m, d) = civil_from_days(days as i64);
    format!(
        "{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}Z",
        rem / 3600,
        (rem % 3600) / 60,
        rem % 60
    )
}

/// Howard Hinnant's algorithm: days since 1970-01-01 to a proleptic Gregorian date.
fn civil_from_days(z: i64) -> (i64, u32, u32) {
    let z = z + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    (if m <= 2 { y + 1 } else { y }, m, d)
}

// ------------------------------------------------------------ lyrics

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct EmbeddedLyrics {
    pub plain: Option<String>,
    pub synced: Option<String>,
}

/// Lyrics carried by the file's own tags. `SYNCEDLYRICS` is LRC by convention;
/// `LYRICS` counts as synced when it contains LRC timestamps.
pub fn embedded_lyrics(meta: &FlacMeta) -> Option<EmbeddedLyrics> {
    let mut plain: Option<String> = None;
    let mut synced: Option<String> = meta.tag("SYNCEDLYRICS").map(|s| s.to_string());
    for key in ["LYRICS", "UNSYNCEDLYRICS"] {
        if let Some(text) = meta.tag(key) {
            if flac::looks_synced(text) {
                if synced.is_none() {
                    synced = Some(text.to_string());
                }
            } else if plain.is_none() {
                plain = Some(text.to_string());
            }
        }
    }
    if plain.is_none() && synced.is_none() {
        None
    } else {
        Some(EmbeddedLyrics { plain, synced })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::flac::test_support as fb;
    use std::io::Cursor;

    fn meta(pairs: &[(&str, &str)], cover: Option<(&str, &[u8])>) -> FlacMeta {
        let pairs: Vec<(&str, &str)> = pairs.to_vec();
        let mut blocks = vec![
            (0u8, fb::streaminfo(44100, 2, 16, 44100 * 200)),
            (4u8, fb::vorbis_comment(&pairs)),
        ];
        if let Some((mime, data)) = cover {
            blocks.push((6u8, fb::picture(3, mime, data)));
        }
        flac::read(&mut Cursor::new(fb::file(&blocks))).unwrap()
    }

    #[test]
    fn ignored_dirs_match_rayao_folders_case_insensitively() {
        assert!(is_ignored_dir("original (con errores)"));
        assert!(is_ignored_dir("Original (Con Errores)"));
        assert!(is_ignored_dir("_rayao_reparando"));
        assert!(is_ignored_dir("original (imagen completa)"));
        assert!(is_ignored_dir("Original (Imagen Completa)"));
        assert!(is_ignored_dir("_rayao_separando"));
        assert!(!is_ignored_dir("original"));
        assert!(!is_ignored_dir("The Smiths"));
    }

    #[test]
    fn stable_id_is_deterministic_and_case_insensitive() {
        assert_eq!(stable_id(r"C:\Music\A"), stable_id(r"c:\music\a"));
        assert_ne!(stable_id(r"C:\Music\A"), stable_id(r"C:\Music\B"));
        assert_eq!(stable_id("").len(), 16);
    }

    #[test]
    fn parse_number_accepts_plain_padded_and_slashed_forms() {
        assert_eq!(parse_number(Some("5")), Some(5));
        assert_eq!(parse_number(Some("05")), Some(5));
        assert_eq!(parse_number(Some("5/13")), Some(5));
        assert_eq!(parse_number(Some(" 7 ")), Some(7));
        assert_eq!(parse_number(Some("A")), None);
        assert_eq!(parse_number(None), None);
    }

    #[test]
    fn track_from_meta_maps_tags_and_falls_back_to_file_and_folder_names() {
        let m = meta(
            &[
                ("TITLE", "Asleep"),
                ("ARTIST", "The Smiths"),
                ("ALBUM", "The Queen Is Dead"),
                ("DATE", "1986-06-16"),
                ("TRACKNUMBER", "11/13"),
                ("DISCNUMBER", "2"),
                ("LYRICS", "Sing me to sleep"),
            ],
            None,
        );
        let t = track_from_meta(
            Path::new(r"C:\M\The Smiths\1986 - TQID\11. Asleep.flac"),
            &m,
        );
        assert_eq!(t.title, "Asleep");
        assert_eq!(t.year.as_deref(), Some("1986"));
        assert_eq!((t.track_number, t.disc_number), (Some(11), Some(2)));
        assert!((t.duration_seconds - 200.0).abs() < 1e-9);
        assert_eq!(
            (t.sample_rate, t.bits_per_sample, t.channels),
            (44100, 16, 2)
        );
        assert!(t.has_lyrics);

        let bare = meta(&[], None);
        let t2 = track_from_meta(Path::new(r"C:\M\Some Folder\03. Song.flac"), &bare);
        assert_eq!(t2.title, "03. Song");
        assert_eq!(t2.album, "Some Folder");
        assert_eq!(t2.artist, "Artista desconocido");
        assert!(!t2.has_lyrics);
    }

    #[test]
    fn build_index_groups_by_folder_sorts_and_writes_one_cover_per_album() {
        let dir = std::env::temp_dir().join(format!("rayao-lib-{}", std::process::id()));
        let covers = dir.join("covers");
        let a1 = PathBuf::from(r"C:\M\Zed\2001 - Z\02. b.flac");
        let a2 = PathBuf::from(r"C:\M\Zed\2001 - Z\01. a.flac");
        let b1 = PathBuf::from(r"C:\M\Abba\1979 - V\01. x.flac");
        let files = vec![a1.clone(), a2.clone(), b1.clone()];
        let mut progress_calls = 0;
        let index = build_index(
            &["C:\\M".to_string()],
            &files,
            &covers,
            |p| {
                let name = p.file_name().unwrap().to_string_lossy().to_string();
                if name.starts_with("02") {
                    Some(meta(
                        &[
                            ("TITLE", "b"),
                            ("ARTIST", "Zed"),
                            ("ALBUM", "Z"),
                            ("TRACKNUMBER", "2"),
                            ("DATE", "2001"),
                        ],
                        None,
                    ))
                } else if name.starts_with("01. a") {
                    Some(meta(
                        &[
                            ("TITLE", "a"),
                            ("ARTIST", "Zed"),
                            ("ALBUMARTIST", "Zed Band"),
                            ("ALBUM", "Z"),
                            ("TRACKNUMBER", "1"),
                            ("DATE", "2001"),
                        ],
                        Some(("image/jpeg", b"JPG")),
                    ))
                } else {
                    Some(meta(
                        &[
                            ("TITLE", "x"),
                            ("ARTIST", "Abba"),
                            ("ALBUM", "V"),
                            ("TRACKNUMBER", "1"),
                            ("DATE", "1979"),
                        ],
                        Some(("image/gif", b"GIF")),
                    ))
                }
            },
            |_| progress_calls += 1,
        );
        assert!(progress_calls >= 2);
        assert_eq!(index.albums.len(), 2);
        assert_eq!(index.albums[0].artist, "Abba", "albums sorted by artist");
        assert_eq!(
            index.albums[0].cover_path, None,
            "gif covers are not cached"
        );
        let z = &index.albums[1];
        assert_eq!(z.artist, "Zed Band", "album artist wins over track artist");
        assert_eq!(z.year, "2001");
        assert_eq!(
            z.tracks
                .iter()
                .map(|t| t.title.as_str())
                .collect::<Vec<_>>(),
            vec!["a", "b"],
            "tracks sorted by number"
        );
        let cover = z.cover_path.clone().expect("jpeg cover cached");
        assert!(cover.ends_with(&format!("{}.jpg", z.id)));
        assert_eq!(std::fs::read(&cover).unwrap(), b"JPG");
        assert!(index.scanned_at.ends_with('Z'));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn one_cover_file_per_folder_and_the_first_wins() {
        let dir = std::env::temp_dir().join(format!("rayao-cov-{}", std::process::id()));
        let covers = dir.join("covers");
        let files: Vec<PathBuf> = (1..=4)
            .map(|i| PathBuf::from(format!(r"C:\M\Band\Album\{i:02}. t.flac")))
            .collect();
        let index = build_index(
            &["C:\\M".to_string()],
            &files,
            &covers,
            |p| {
                let n = p.file_name().unwrap().to_string_lossy().to_string();
                let data: &[u8] = if n.starts_with("01") {
                    b"NONE"
                } else if n.starts_with("02") {
                    b"SECOND"
                } else {
                    b"LATER"
                };
                // Track 1 has no usable cover (gif); tracks 2..4 carry jpeg covers.
                let cover = if n.starts_with("01") {
                    Some(("image/gif", data))
                } else {
                    Some(("image/jpeg", data))
                };
                Some(meta(
                    &[
                        ("TITLE", &n),
                        ("ARTIST", "Band"),
                        ("ALBUM", "Album"),
                        ("TRACKNUMBER", &n[..2]),
                    ],
                    cover,
                ))
            },
            |_| {},
        );
        assert_eq!(index.albums.len(), 1);
        let written: Vec<_> = std::fs::read_dir(&covers).unwrap().flatten().collect();
        assert_eq!(written.len(), 1, "exactly one cover file per folder");
        let cover = index.albums[0].cover_path.clone().expect("cover cached");
        assert_eq!(
            std::fs::read(&cover).unwrap(),
            b"SECOND",
            "the first usable cover wins"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn index_round_trips_through_json_in_camel_case() {
        let index = LibraryIndex {
            scanned_at: "2026-09-29T00:00:00Z".into(),
            roots: vec![],
            albums: vec![],
        };
        let text = serde_json::to_string(&index).unwrap();
        assert!(text.contains("\"scannedAt\""));
        let dir = std::env::temp_dir().join(format!("rayao-idx-{}", std::process::id()));
        let path = dir.join("i.json");
        save_index(&path, &index).unwrap();
        assert_eq!(load_index(&path), Some(index));
        assert_eq!(load_index(&dir.join("missing.json")), None);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn roots_default_and_persist() {
        let dir = std::env::temp_dir().join(format!("rayao-roots-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("library.json");
        let defaults = vec![dir.to_string_lossy().to_string()];
        assert_eq!(
            load_roots(&path, defaults.clone()),
            defaults,
            "no file yet: defaults"
        );
        save_roots(&path, &["D:\\x".to_string()]).unwrap();
        assert_eq!(
            load_roots(&path, defaults.clone()),
            vec!["D:\\x".to_string()]
        );
        save_roots(&path, &[]).unwrap();
        assert_eq!(
            load_roots(&path, defaults.clone()),
            Vec::<String>::new(),
            "an explicitly empty list is respected"
        );
        // A legacy file without the flag and an empty list still means defaults.
        std::fs::write(&path, r#"{"roots":[]}"#).unwrap();
        assert_eq!(load_roots(&path, defaults.clone()), defaults);
        std::fs::write(&path, r#"{"roots":["E:\\y"]}"#).unwrap();
        assert_eq!(
            load_roots(&path, defaults.clone()),
            vec!["E:\\y".to_string()]
        );
        // Garbage falls back to defaults.
        std::fs::write(&path, "{nope").unwrap();
        assert_eq!(load_roots(&path, defaults.clone()), defaults);
        assert!(empty_index().albums.is_empty() && empty_index().roots.is_empty());
        // default_roots keeps only existing folders and deduplicates ignoring case.
        let d = default_roots(
            Some(dir.clone()),
            Some(dir.to_string_lossy().to_uppercase()),
        );
        assert_eq!(d.len(), 1);
        assert!(default_roots(Some(dir.join("nope")), None).is_empty());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn collect_flac_files_skips_rayao_folders_and_non_flac() {
        let dir = std::env::temp_dir().join(format!("rayao-walk-{}", std::process::id()));
        let album = dir.join("Artist").join("Album");
        let keep = album.join("original (con errores)");
        std::fs::create_dir_all(&keep).unwrap();
        std::fs::write(album.join("01. a.FLAC"), "x").unwrap();
        std::fs::write(album.join("folder.jpg"), "x").unwrap();
        std::fs::write(keep.join("01. a.flac"), "x").unwrap();
        let files = collect_flac_files(&[dir.to_string_lossy().to_string()]);
        assert_eq!(files.len(), 1);
        assert!(files[0].ends_with("01. a.FLAC"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn collect_flac_files_skips_the_folders_of_a_split() {
        let dir = std::env::temp_dir().join(format!("rayao-walk2-{}", std::process::id()));
        let album = dir.join("R.E.M").join("Album");
        for keep in ["original (imagen completa)", "_rayao_separando"] {
            std::fs::create_dir_all(album.join(keep)).unwrap();
            std::fs::write(album.join(keep).join("imagen.flac"), "x").unwrap();
        }
        std::fs::write(album.join("01. a.flac"), "x").unwrap();
        let files = collect_flac_files(&[dir.to_string_lossy().to_string()]);
        assert_eq!(files, vec![album.join("01. a.flac")]);
        let _ = std::fs::remove_dir_all(&dir);
    }

    fn album_named(artist: &str, year: &str, title: &str) -> Album {
        Album {
            id: stable_id(title),
            artist: artist.into(),
            title: title.into(),
            year: year.into(),
            folder: format!(r"C:\M\{title}"),
            cover_path: None,
            cover_version: None,
            tracks: Vec::new(),
        }
    }

    #[test]
    fn insert_album_sorted_finds_the_place_a_full_scan_would_give() {
        let mut albums = vec![
            album_named("abba", "1979", "Voulez-Vous"),
            album_named("Pixies", "1988", "Surfer Rosa"),
            album_named("Pixies", "1989", "Doolittle"),
            album_named("The Smiths", "1986", "Queen"),
        ];
        insert_album_sorted(
            &mut albums,
            album_named("PIXIES", "1988", "Come On Pilgrim"),
        );
        insert_album_sorted(&mut albums, album_named("Aaa", "2000", "First"));
        insert_album_sorted(&mut albums, album_named("Zed", "2000", "Last"));
        let titles: Vec<&str> = albums.iter().map(|a| a.title.as_str()).collect();
        assert_eq!(
            titles,
            vec![
                "First",
                "Voulez-Vous",
                "Come On Pilgrim",
                "Surfer Rosa",
                "Doolittle",
                "Queen",
                "Last"
            ]
        );
    }

    #[test]
    fn purge_stale_covers_keeps_only_the_named_file_of_that_album() {
        let dir = std::env::temp_dir().join(format!("rayao-purge-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        for name in ["aa.jpg", "aa.png", "bb.jpg"] {
            std::fs::write(dir.join(name), "x").unwrap();
        }
        let keep = dir.join("aa.png").to_string_lossy().to_string();
        purge_stale_covers(&dir, "aa", Some(&keep));
        assert!(!dir.join("aa.jpg").exists(), "the old extension goes away");
        assert!(dir.join("aa.png").exists());
        assert!(dir.join("bb.jpg").exists(), "another album is not touched");
        purge_stale_covers(&dir, "aa", None);
        assert!(!dir.join("aa.png").exists(), "no cover left for this album");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn iso_timestamp_formats_known_instants() {
        assert_eq!(iso_timestamp(0), "1970-01-01T00:00:00Z");
        assert_eq!(iso_timestamp(951_782_400), "2000-02-29T00:00:00Z");
        assert_eq!(iso_timestamp(1_790_643_307), "2026-09-29T00:55:07Z");
        // Leap-year boundary: the day after 2000-02-29.
        assert_eq!(iso_timestamp(951_868_800), "2000-03-01T00:00:00Z");
    }

    #[test]
    fn embedded_lyrics_split_plain_and_synced() {
        let m = meta(&[("LYRICS", "[00:10.00]Hola\n[00:12.00]Mundo")], None);
        assert_eq!(
            embedded_lyrics(&m),
            Some(EmbeddedLyrics {
                plain: None,
                synced: Some("[00:10.00]Hola\n[00:12.00]Mundo".into())
            })
        );
        let m = meta(
            &[
                ("UNSYNCEDLYRICS", "Hola mundo"),
                ("SYNCEDLYRICS", "[00:01.00]Hola"),
            ],
            None,
        );
        let e = embedded_lyrics(&m).unwrap();
        assert_eq!(e.plain.as_deref(), Some("Hola mundo"));
        assert_eq!(e.synced.as_deref(), Some("[00:01.00]Hola"));
        assert_eq!(embedded_lyrics(&meta(&[("TITLE", "x")], None)), None);
    }
}
