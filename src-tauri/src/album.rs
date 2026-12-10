//! Editing a ripped album (docs/05-edicion-y-ventanas.md): tags and cover through
//! the FLAC writer, setting a broken file aside, adding a missing track, splitting
//! an image with the engine, and refreshing one folder of the library index.
//!
//! Plain sync Rust that takes its paths explicitly, so all of it can be tested
//! on temporary folders; lib.rs wraps it in Tauri commands on blocking threads.
//! Errors are user-facing text in Spanish. Every path that comes from the UI is
//! checked against the library roots before anything touches the disk.

use crate::flac::{self, CoverImage, EditOutcome, FlacEdit, TempFile};
use crate::library::{self, LibraryIndex};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fs::{File, OpenOptions};
use std::io::{self, BufRead, BufReader, Read, Write};
use std::path::{Component, Path, PathBuf, Prefix};
use std::process::{ChildStdin, Command, Stdio};
use std::sync::{Arc, Mutex};

/// Largest window layout accepted from the UI.
pub const MAX_LAYOUT_BYTES: usize = 64 * 1024;
/// Largest saved session: tens of thousands of paths.
pub const MAX_SESSION_BYTES: usize = 4 * 1024 * 1024;
/// A cue sheet is a few kilobytes; anything past this is not one.
const MAX_CUE_BYTES: u64 = 1024 * 1024;
/// The latest image received from the UI, waiting for `album_apply_edit`.
const STAGED_FILE: &str = "staged.img";
/// A title longer than this could push the whole path past what programs accept.
const MAX_TITLE_CHARS: usize = 180;
/// The stderr of the engine kept for an error message.
const MAX_STDERR_BYTES: u64 = 64 * 1024;

/// What the album operations need from the app, spelled out so tests can use
/// temporary folders.
#[derive(Debug, Clone)]
pub struct AlbumCtx {
    pub roots: Vec<String>,
    pub index_file: PathBuf,
    pub covers_dir: PathBuf,
    pub staged_dir: PathBuf,
    /// Serializes the read-modify-write of the saved index.
    pub index_lock: Arc<Mutex<()>>,
}

// ------------------------------------------------------------ path validation

/// A path as comparable components: absolute, with `.` and `..` resolved and, on
/// Windows, case-folded and with `\\?\C:\` and `C:\` as the same thing. None when
/// the path is relative.
///
/// `std::path::absolute` comes first because on Windows it is the very conversion
/// the OS applies when opening a path, including what a textual comparison would
/// miss: `/` as a separator and the trailing dots and spaces of the last segment.
pub(crate) fn comparable(path: &Path) -> Option<Vec<String>> {
    if !path.is_absolute() {
        return None;
    }
    let full = std::path::absolute(path).ok()?;
    let fold = |s: String| if cfg!(windows) { s.to_lowercase() } else { s };
    let mut out = Vec::new();
    let mut floor = 0;
    for component in full.components() {
        match component {
            Component::Prefix(p) => {
                out.push(fold(prefix_text(
                    p.kind(),
                    p.as_os_str().to_string_lossy().as_ref(),
                )));
                floor = 1;
            }
            Component::RootDir | Component::CurDir => {}
            Component::ParentDir => {
                if out.len() > floor {
                    out.pop();
                }
            }
            Component::Normal(s) => out.push(fold(s.to_string_lossy().to_string())),
        }
    }
    Some(out)
}

fn prefix_text(kind: Prefix<'_>, raw: &str) -> String {
    match kind {
        Prefix::Disk(letter) | Prefix::VerbatimDisk(letter) => format!("{}:", letter as char),
        Prefix::UNC(server, share) | Prefix::VerbatimUNC(server, share) => {
            format!(
                r"\\{}\{}",
                server.to_string_lossy(),
                share.to_string_lossy()
            )
        }
        _ => raw.to_string(),
    }
}

/// True when `path` is `root` or lies below it, comparing whole components: a
/// `C:\Music2` is not inside `C:\Music`.
pub fn is_within(path: &Path, root: &Path) -> bool {
    match (comparable(path), comparable(root)) {
        (Some(p), Some(r)) => !r.is_empty() && p.starts_with(&r),
        _ => false,
    }
}

/// The absolute form of a path the UI sent, if it lies inside a library root.
/// For what exists on disk the real location must qualify too, so a junction
/// inside a root cannot lead out of it.
pub fn ensure_within_roots(path: &str, roots: &[String]) -> Result<PathBuf, String> {
    let outside = || format!("La ruta está fuera de la biblioteca: {path}");
    let given = Path::new(path);
    if !roots.iter().any(|r| is_within(given, Path::new(r))) {
        return Err(outside());
    }
    // Rebuilt from its components so no trailing separator survives: the album id
    // is a hash of this text and must match what a scan computes for the folder.
    let full: PathBuf = std::path::absolute(given)
        .map_err(|_| outside())?
        .components()
        .collect();
    if let Ok(real) = full.canonicalize() {
        let inside = roots
            .iter()
            .filter_map(|r| Path::new(r).canonicalize().ok())
            .any(|r| is_within(&real, &r));
        if !inside {
            return Err(outside());
        }
    }
    Ok(full)
}

fn has_extension(path: &Path, ext: &str) -> bool {
    path.extension()
        .is_some_and(|e| e.eq_ignore_ascii_case(ext))
}

/// A FLAC directly inside `folder` (never in a subfolder, never another type).
fn ensure_flac_in_folder(folder: &Path, path: &str, roots: &[String]) -> Result<PathBuf, String> {
    let file = ensure_within_roots(path, roots)?;
    let parent_matches = file.parent().and_then(comparable) == comparable(folder);
    if !parent_matches || !has_extension(&file, "flac") {
        return Err(format!("El archivo no es un FLAC de esta carpeta: {path}"));
    }
    Ok(file)
}

/// The FLAC files directly in a folder, sorted. A missing folder has none.
fn flac_files_in(folder: &Path) -> Result<Vec<PathBuf>, String> {
    let entries = match std::fs::read_dir(folder) {
        Ok(entries) => entries,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(e) => {
            return Err(format!(
                "No se pudo leer la carpeta {}: {e}",
                folder.display()
            ))
        }
    };
    let mut out: Vec<PathBuf> = entries
        .flatten()
        .filter(|e| e.file_type().is_ok_and(|t| t.is_file()))
        .map(|e| e.path())
        .filter(|p| has_extension(p, "flac"))
        .collect();
    out.sort();
    Ok(out)
}

// ------------------------------------------------------------ one folder of the index

/// Rebuilds one album from its files and saves it in the index, in the place a
/// full scan would give it. A folder without readable FLAC leaves the index, and
/// the cover cache follows: a cover that changed extension or went away leaves
/// no stale file behind.
pub fn refresh_folder(ctx: &AlbumCtx, folder: &Path) -> Result<LibraryIndex, String> {
    let _guard = ctx.index_lock.lock().unwrap_or_else(|e| e.into_inner());
    let mut index = library::load_index(&ctx.index_file).unwrap_or_else(|| LibraryIndex {
        scanned_at: library::iso_timestamp_now(),
        roots: ctx.roots.clone(),
        albums: Vec::new(),
    });
    let wanted = comparable(folder);
    let saved = index
        .albums
        .iter()
        .position(|a| comparable(Path::new(&a.folder)) == wanted);
    // The saved spelling wins: the album id, and with it the EQ profile, depend on it.
    let folder: PathBuf = match saved {
        Some(i) => PathBuf::from(&index.albums[i].folder),
        None => folder.to_path_buf(),
    };
    let files = flac_files_in(&folder)?;
    let rebuilt = library::build_index(
        &index.roots,
        &files,
        &ctx.covers_dir,
        |p| flac::read_file(p).ok(),
        |_| {},
    );
    let album = rebuilt.albums.into_iter().next();
    let id = library::stable_id(&folder.to_string_lossy());
    library::purge_stale_covers(
        &ctx.covers_dir,
        &id,
        album.as_ref().and_then(|a| a.cover_path.as_deref()),
    );
    if let Some(i) = saved {
        index.albums.remove(i);
    }
    if let Some(album) = album {
        library::insert_album_sorted(&mut index.albums, album);
    }
    library::save_index(&ctx.index_file, &index)
        .map_err(|e| format!("No se pudo guardar el índice: {e}"))?;
    Ok(index)
}

/// A scan of the whole library. It holds the index from the first read to the save:
/// otherwise an edit saved meanwhile would be overwritten by what the scan had read
/// before it. An edit that arrives during the scan waits and then rereads its folder.
pub fn scan_all(
    ctx: &AlbumCtx,
    on_progress: impl FnMut(library::ScanProgress),
) -> Result<LibraryIndex, String> {
    let _guard = ctx.index_lock.lock().unwrap_or_else(|e| e.into_inner());
    let files = library::collect_flac_files(&ctx.roots);
    let index = library::build_index(
        &ctx.roots,
        &files,
        &ctx.covers_dir,
        |p| flac::read_file(p).ok(),
        on_progress,
    );
    library::save_index(&ctx.index_file, &index)
        .map_err(|e| format!("No se pudo guardar el índice: {e}"))?;
    Ok(index)
}

/// `album_rescan`.
pub fn rescan(ctx: &AlbumCtx, folder: &str) -> Result<LibraryIndex, String> {
    let folder = ensure_within_roots(folder, &ctx.roots)?;
    refresh_folder(ctx, &folder)
}

// ------------------------------------------------------------ inspection

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CueInfo {
    pub file_name: String,
    pub text: String,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FlacInspection {
    pub path: String,
    pub size_bytes: u64,
    pub declared_seconds: f64,
    pub audio_end_seconds: Option<f64>,
    pub md5_unset: bool,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AlbumInspection {
    pub folder: String,
    pub cue: Option<CueInfo>,
    pub flacs: Vec<FlacInspection>,
}

/// Windows-1252 for the range where it differs from Latin-1.
const CP1252_80_9F: [char; 32] = [
    '\u{20ac}', '\u{81}', '\u{201a}', '\u{192}', '\u{201e}', '\u{2026}', '\u{2020}', '\u{2021}',
    '\u{2c6}', '\u{2030}', '\u{160}', '\u{2039}', '\u{152}', '\u{8d}', '\u{17d}', '\u{8f}',
    '\u{90}', '\u{2018}', '\u{2019}', '\u{201c}', '\u{201d}', '\u{2022}', '\u{2013}', '\u{2014}',
    '\u{2dc}', '\u{2122}', '\u{161}', '\u{203a}', '\u{153}', '\u{9d}', '\u{17e}', '\u{178}',
];

/// Cue sheets come in whatever encoding the ripper of the day used: UTF-8 (with or
/// without BOM), UTF-16 with BOM, or the ANSI code page of a Western Windows.
fn decode_cue(bytes: &[u8]) -> String {
    if let Some(rest) = bytes.strip_prefix(&[0xef, 0xbb, 0xbf]) {
        return String::from_utf8_lossy(rest).into_owned();
    }
    let utf16 = |to_u16: fn([u8; 2]) -> u16, rest: &[u8]| {
        let units: Vec<u16> = rest.chunks_exact(2).map(|c| to_u16([c[0], c[1]])).collect();
        String::from_utf16_lossy(&units)
    };
    if let Some(rest) = bytes.strip_prefix(&[0xff, 0xfe]) {
        return utf16(u16::from_le_bytes, rest);
    }
    if let Some(rest) = bytes.strip_prefix(&[0xfe, 0xff]) {
        return utf16(u16::from_be_bytes, rest);
    }
    match std::str::from_utf8(bytes) {
        Ok(text) => text.to_string(),
        Err(_) => bytes
            .iter()
            .map(|&b| match b {
                0x80..=0x9f => CP1252_80_9F[usize::from(b - 0x80)],
                _ => b as char,
            })
            .collect(),
    }
}

/// The first `.cue` of the folder by name. One past the size limit counts as absent.
fn first_cue(folder: &Path) -> Result<Option<CueInfo>, String> {
    let entries = std::fs::read_dir(folder)
        .map_err(|e| format!("No se pudo leer la carpeta {}: {e}", folder.display()))?;
    let mut cues: Vec<PathBuf> = entries
        .flatten()
        .filter(|e| e.file_type().is_ok_and(|t| t.is_file()))
        .map(|e| e.path())
        .filter(|p| has_extension(p, "cue"))
        .collect();
    cues.sort();
    let Some(cue) = cues.into_iter().next() else {
        return Ok(None);
    };
    let too_big = std::fs::metadata(&cue)
        .map(|m| m.len() > MAX_CUE_BYTES)
        .unwrap_or(true);
    if too_big {
        return Ok(None);
    }
    let bytes =
        std::fs::read(&cue).map_err(|e| format!("No se pudo leer {}: {e}", cue.display()))?;
    Ok(Some(CueInfo {
        file_name: cue
            .file_name()
            .map(|s| s.to_string_lossy().to_string())
            .unwrap_or_default(),
        text: decode_cue(&bytes),
    }))
}

/// `album_inspect`. A file that is not a readable FLAC is left out of the list.
pub fn inspect(ctx: &AlbumCtx, folder: &str) -> Result<AlbumInspection, String> {
    let folder = ensure_within_roots(folder, &ctx.roots)?;
    let cue = first_cue(&folder)?;
    let mut flacs = Vec::new();
    for path in flac_files_in(&folder)? {
        let Ok(probe) = flac::probe_audio(&path) else {
            continue;
        };
        flacs.push(FlacInspection {
            path: path.to_string_lossy().to_string(),
            size_bytes: std::fs::metadata(&path).map(|m| m.len()).unwrap_or(0),
            declared_seconds: probe.declared_seconds,
            audio_end_seconds: probe.audio_end_seconds,
            md5_unset: probe.md5_unset,
        });
    }
    Ok(AlbumInspection {
        folder: folder.to_string_lossy().to_string(),
        cue,
        flacs,
    })
}

// ------------------------------------------------------------ cover images

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct StagedCover {
    pub mime: String,
    pub bytes: u64,
}

fn cover_from_bytes(bytes: Vec<u8>) -> Result<CoverImage, String> {
    CoverImage::from_bytes(bytes).map_err(|e| e.to_string())
}

/// `album_cover_stage`: keeps the image the UI downloaded until the edit is applied.
pub fn stage_cover(staged_dir: &Path, bytes: &[u8]) -> Result<StagedCover, String> {
    let cover = cover_from_bytes(bytes.to_vec())?;
    atomic_write(&staged_dir.join(STAGED_FILE), bytes)
        .map_err(|e| format!("No se pudo guardar la imagen: {e}"))?;
    Ok(StagedCover {
        mime: cover.mime().to_string(),
        bytes: bytes.len() as u64,
    })
}

fn load_staged_cover(staged_dir: &Path) -> Result<CoverImage, String> {
    let path = staged_dir.join(STAGED_FILE);
    let bytes =
        read_image_file(&path).map_err(|_| "No hay ninguna imagen preparada.".to_string())?;
    cover_from_bytes(bytes)
}

/// Reads at most one byte past the limit, so a huge file is refused without
/// loading it and the validation that follows sees that it is too large.
fn read_image_file(path: &Path) -> io::Result<Vec<u8>> {
    let mut bytes = Vec::new();
    File::open(path)?
        .take(u64::from(flac::MAX_PICTURE_BYTES) + 1)
        .read_to_end(&mut bytes)?;
    Ok(bytes)
}

/// `album_cover_pick`: validates an image the user picked in a native dialog (it may
/// live outside the library) and stages it like a downloaded one.
pub fn stage_cover_file(staged_dir: &Path, path: &Path) -> Result<StagedCover, String> {
    let bytes = read_image_file(path).map_err(|e| format!("No se pudo leer la imagen: {e}"))?;
    stage_cover(staged_dir, &bytes)
}

/// The staged image as the UI previews it.
pub fn staged_cover_bytes(staged_dir: &Path) -> Result<Vec<u8>, String> {
    read_image_file(&staged_dir.join(STAGED_FILE))
        .map_err(|_| "No hay ninguna imagen preparada.".to_string())
}

/// A folder inside the library that may be handed to the shell to open: it must exist
/// and be a directory, so a path to an executable or shortcut can never be launched.
pub fn ensure_openable_folder(path: &str, roots: &[String]) -> Result<PathBuf, String> {
    let folder = ensure_within_roots(path, roots)?;
    if !folder.is_dir() {
        return Err(format!("No es una carpeta: {path}"));
    }
    Ok(folder)
}

/// A FLAC file of the library (inside a root, with the `.flac` extension, existing).
pub fn ensure_library_flac(path: &str, roots: &[String]) -> Result<PathBuf, String> {
    let file = ensure_within_roots(path, roots)?;
    if !has_extension(&file, "flac") || !file.is_file() {
        return Err(format!("No es un archivo FLAC de la biblioteca: {path}"));
    }
    Ok(file)
}

/// Creates `folder.jpg` or `folder.png` unless the folder already has an image
/// named `folder.*` or `cover.*`. Returns what it created.
fn write_folder_image(folder: &Path, cover: &CoverImage) -> io::Result<Option<PathBuf>> {
    for entry in std::fs::read_dir(folder)?.flatten() {
        let path = entry.path();
        let stem = path
            .file_stem()
            .map(|s| s.to_string_lossy().to_lowercase())
            .unwrap_or_default();
        if path.extension().is_some() && (stem == "folder" || stem == "cover") {
            return Ok(None);
        }
    }
    let target = folder.join(format!("folder.{}", cover.extension()));
    let mut file = match OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&target)
    {
        Ok(file) => file,
        Err(e) if e.kind() == io::ErrorKind::AlreadyExists => return Ok(None),
        Err(e) => return Err(e),
    };
    let written = file.write_all(cover.data()).and_then(|_| file.sync_all());
    if let Err(e) = written {
        drop(file);
        let _ = std::fs::remove_file(&target);
        return Err(e);
    }
    Ok(Some(target))
}

// ------------------------------------------------------------ applying an edit

#[derive(Debug, Clone, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TrackEdit {
    pub path: String,
    pub set: BTreeMap<String, String>,
    pub remove: Vec<String>,
}

#[derive(Debug, Clone, Deserialize, PartialEq)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum CoverSource {
    Staged,
}

#[derive(Debug, Clone, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AlbumEdit {
    pub folder: String,
    pub tracks: Vec<TrackEdit>,
    pub cover: Option<CoverSource>,
    /// Files the editor shows as not modifiable: not even the cover reaches them.
    #[serde(default)]
    pub locked: Vec<String>,
    pub write_folder_image: bool,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FailedFile {
    pub path: String,
    pub error: String,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AlbumApplyResult {
    pub index: LibraryIndex,
    pub written: usize,
    pub failed: Vec<FailedFile>,
}

/// `album_apply_edit`. A bad folder or a bad image stops everything before the
/// first write. After that, a file that fails goes to `failed` and the rest of
/// the album carries on.
///
/// The cover belongs to the album, so it goes to every FLAC of the folder, listed
/// in `tracks` or not, except those in `locked`. Files that end up with nothing to
/// change are not rewritten.
pub fn apply_edit(ctx: &AlbumCtx, edit: &AlbumEdit) -> Result<AlbumApplyResult, String> {
    let folder = ensure_within_roots(&edit.folder, &ctx.roots)?;
    if !folder.is_dir() {
        return Err(format!("La carpeta no existe: {}", edit.folder));
    }
    let cover = match &edit.cover {
        None => None,
        Some(CoverSource::Staged) => Some(load_staged_cover(&ctx.staged_dir)?),
    };

    let mut written = 0;
    let mut failed = Vec::new();
    let empty_set = BTreeMap::new();
    let mut touched: Vec<Option<Vec<String>>> = edit
        .locked
        .iter()
        .map(|p| comparable(Path::new(p)))
        .collect();
    for track in &edit.tracks {
        match ensure_flac_in_folder(&folder, &track.path, &ctx.roots) {
            Ok(path) => {
                touched.push(comparable(&path));
                let edit = FlacEdit {
                    set: &track.set,
                    remove: &track.remove,
                    cover: cover.as_ref(),
                };
                record(
                    &path,
                    flac::apply_edit(&path, &edit),
                    &mut written,
                    &mut failed,
                );
            }
            Err(error) => failed.push(FailedFile {
                path: track.path.clone(),
                error,
            }),
        }
    }
    if let Some(cover) = &cover {
        for path in flac_files_in(&folder)? {
            if !touched.contains(&comparable(&path)) {
                let edit = FlacEdit {
                    set: &empty_set,
                    remove: &[],
                    cover: Some(cover),
                };
                record(
                    &path,
                    flac::apply_edit(&path, &edit),
                    &mut written,
                    &mut failed,
                );
            }
        }
        if edit.write_folder_image {
            if let Err(e) = write_folder_image(&folder, cover) {
                failed.push(FailedFile {
                    path: folder
                        .join(format!("folder.{}", cover.extension()))
                        .to_string_lossy()
                        .to_string(),
                    error: format!("No se pudo crear la imagen de la carpeta: {e}"),
                });
            }
        }
    }
    // A staged image that reached every file has done its job. After a failure it
    // stays, so a retry does not have to download it again.
    if failed.is_empty() && matches!(edit.cover, Some(CoverSource::Staged)) {
        let _ = std::fs::remove_file(ctx.staged_dir.join(STAGED_FILE));
    }
    let index = refresh_folder(ctx, &folder)?;
    Ok(AlbumApplyResult {
        index,
        written,
        failed,
    })
}

fn record(
    path: &Path,
    outcome: Result<EditOutcome, flac::FlacError>,
    written: &mut usize,
    failed: &mut Vec<FailedFile>,
) {
    match outcome {
        Ok(EditOutcome::Written) => *written += 1,
        Ok(EditOutcome::Unchanged) => {}
        Err(e) => failed.push(FailedFile {
            path: path.to_string_lossy().to_string(),
            error: e.to_string(),
        }),
    }
}

// ------------------------------------------------------------ moving files without overwriting

/// `name.ext`, `name (2).ext`, `name (3).ext`... The first free name is reserved by
/// creating it, so nothing that appears at the same moment can be overwritten.
fn reserve_free_name(dir: &Path, file_name: &str) -> io::Result<PathBuf> {
    let source = Path::new(file_name);
    let stem = source
        .file_stem()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_default();
    let ext = source.extension().map(|s| s.to_string_lossy().to_string());
    for n in 1..10_000 {
        let name = match (n, &ext) {
            (1, _) => file_name.to_string(),
            (_, Some(ext)) => format!("{stem} ({n}).{ext}"),
            (_, None) => format!("{stem} ({n})"),
        };
        let candidate = dir.join(name);
        match OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&candidate)
        {
            Ok(_) => return Ok(candidate),
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(e),
        }
    }
    Err(io::Error::new(
        io::ErrorKind::AlreadyExists,
        "no hay nombres libres",
    ))
}

/// Replaces our own empty reservation with `from`. On failure the reservation goes.
fn move_onto_reservation(from: &Path, reserved: &Path) -> io::Result<()> {
    flac::rename_retrying(from, reserved).inspect_err(|_| {
        let _ = std::fs::remove_file(reserved);
    })
}

/// `album_set_aside`: moves a FLAC to `original (con errores)` inside its folder.
pub fn set_aside(ctx: &AlbumCtx, folder: &str, path: &str) -> Result<LibraryIndex, String> {
    let folder = ensure_within_roots(folder, &ctx.roots)?;
    let file = ensure_flac_in_folder(&folder, path, &ctx.roots)?;
    if !file.is_file() {
        return Err(format!("El archivo no existe: {path}"));
    }
    let aside = folder.join(library::ASIDE_DIR);
    let moved = std::fs::create_dir_all(&aside).and_then(|_| {
        let name = file
            .file_name()
            .map(|s| s.to_string_lossy().to_string())
            .unwrap_or_default();
        let target = reserve_free_name(&aside, &name)?;
        move_onto_reservation(&file, &target)
    });
    moved.map_err(|e| format!("No se pudo apartar el archivo: {e}"))?;
    refresh_folder(ctx, &folder)
}

// ------------------------------------------------------------ adding a track

fn tag_value<'a>(set: &'a BTreeMap<String, String>, key: &str) -> Option<&'a str> {
    set.iter()
        .find(|(k, _)| k.trim().eq_ignore_ascii_case(key))
        .map(|(_, v)| v.as_str())
        .filter(|v| !v.trim().is_empty())
}

/// A title as part of a Windows file name: reserved characters become `_`, and
/// the trailing dots and spaces Windows would silently drop go away.
fn sanitize_title(title: &str) -> String {
    let clean: String = title
        .trim()
        .chars()
        .map(|c| match c {
            '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*' => '_',
            c if c.is_control() => '_',
            c => c,
        })
        .take(MAX_TITLE_CHARS)
        .collect();
    clean.trim_end_matches(['.', ' ']).to_string()
}

/// `NN. Title.flac`, from the TRACKNUMBER and TITLE of the tags to write.
fn track_file_name(set: &BTreeMap<String, String>) -> Result<String, String> {
    let number = library::parse_number(tag_value(set, "TRACKNUMBER"))
        .ok_or_else(|| "Falta el número de pista (TRACKNUMBER).".to_string())?;
    let title = tag_value(set, "TITLE").ok_or_else(|| "Falta el título (TITLE).".to_string())?;
    let title = sanitize_title(title);
    if title.is_empty() {
        return Err("El título no sirve como nombre de archivo.".to_string());
    }
    Ok(format!("{number:02}. {title}.flac"))
}

/// `album_add_track`: copies a FLAC the user chose into the album with the given
/// tags. The source stays intact and an existing file is never overwritten.
pub fn add_track(
    ctx: &AlbumCtx,
    folder: &str,
    source: &str,
    set: &BTreeMap<String, String>,
) -> Result<LibraryIndex, String> {
    let folder = ensure_within_roots(folder, &ctx.roots)?;
    if !folder.is_dir() {
        return Err(format!("La carpeta no existe: {}", folder.display()));
    }
    let source = Path::new(source);
    flac::read_file(source).map_err(|e| format!("El archivo elegido no sirve: {e}"))?;
    let name = track_file_name(set)?;
    let target = folder.join(&name);
    let exists = || format!("Ya existe {name} y no se sobrescribe.");
    if target.exists() {
        return Err(exists());
    }

    let copy_failed = |e: io::Error| format!("No se pudo copiar el archivo: {e}");
    let (temp, mut temp_file) = TempFile::create_in(&folder).map_err(copy_failed)?;
    let mut from = File::open(source).map_err(copy_failed)?;
    io::copy(&mut from, &mut temp_file).map_err(copy_failed)?;
    temp_file.sync_all().map_err(copy_failed)?;
    drop(temp_file);
    drop(from);

    let edit = FlacEdit {
        set,
        remove: &[],
        cover: None,
    };
    flac::apply_edit(temp.path(), &edit)
        .map_err(|e| format!("No se pudieron escribir las etiquetas: {e}"))?;
    let same = flac::same_audio(source, temp.path()).map_err(|e| e.to_string())?;
    if !same {
        return Err("La copia no coincide con el archivo original.".to_string());
    }

    match OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&target)
    {
        Ok(_) => {}
        Err(e) if e.kind() == io::ErrorKind::AlreadyExists => return Err(exists()),
        Err(e) => return Err(copy_failed(e)),
    }
    move_onto_reservation(temp.path(), &target).map_err(copy_failed)?;
    temp.keep();
    refresh_folder(ctx, &folder)
}

// ------------------------------------------------------------ splitting an image

/// The event payload of `rayao://split`.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SplitProgress {
    pub percent: f64,
    pub text: String,
}

/// What one line of the engine means to a split.
#[derive(Debug, Clone, PartialEq)]
pub enum SplitLine {
    Progress(SplitProgress),
    Done,
    Error(String),
    Stopped,
    /// Anything else the engine prints; the protocol allows new events.
    Other,
}

pub fn interpret_split_line(line: &str) -> SplitLine {
    let Some(event) = crate::parse_event_line(line) else {
        return SplitLine::Other;
    };
    match event.get("ev").and_then(|e| e.as_str()) {
        Some("split-progress") => match event.get("percent").and_then(|p| p.as_f64()) {
            Some(percent) => SplitLine::Progress(SplitProgress {
                percent: percent.clamp(0.0, 100.0),
                text: event
                    .get("text")
                    .and_then(|t| t.as_str())
                    .unwrap_or_default()
                    .to_string(),
            }),
            None => SplitLine::Other,
        },
        Some("split-done") => SplitLine::Done,
        Some("stopped") => SplitLine::Stopped,
        Some("error") => SplitLine::Error(
            event
                .get("text")
                .and_then(|t| t.as_str())
                .unwrap_or_default()
                .to_string(),
        ),
        _ => SplitLine::Other,
    }
}

/// The command line of `RayaoEngine split`.
pub fn split_args(cue: &Path, track_template: Option<&str>, embed_cover: bool) -> Vec<String> {
    let mut args = vec![
        "split".to_string(),
        "--cue".to_string(),
        cue.to_string_lossy().to_string(),
    ];
    if let Some(template) = track_template.filter(|t| !t.trim().is_empty()) {
        args.push("--track-template".to_string());
        args.push(template.to_string());
    }
    if !embed_cover {
        args.push("--no-cover".to_string());
    }
    args
}

/// What a finished engine process amounts to. Only a clean exit that announced
/// `split-done` counts as success: the swap of the files happens right before it.
pub fn split_outcome(
    done: bool,
    stopped: bool,
    error: Option<String>,
    stderr: &str,
    code: Option<i32>,
) -> Result<(), String> {
    if done && code == Some(0) {
        return Ok(());
    }
    if let Some(text) = error.filter(|t| !t.trim().is_empty()) {
        return Err(text);
    }
    if stopped {
        return Err("La separación se canceló.".to_string());
    }
    if !stderr.trim().is_empty() {
        return Err(stderr.trim().to_string());
    }
    Err(format!(
        "El motor terminó sin completar la separación (código {code:?})."
    ))
}

/// Runs one split at a time. It is independent of the rip's job slot: a split
/// never touches the drive and may run while a rip is going on.
#[derive(Debug, Default)]
pub struct SplitRunner {
    /// Some while a split is running; also how `cancel` reaches the engine.
    stdin: Mutex<Option<ChildStdin>>,
}

impl SplitRunner {
    fn slot(&self) -> std::sync::MutexGuard<'_, Option<ChildStdin>> {
        self.stdin.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Runs the engine to the end, reporting progress. Blocking.
    pub fn run(
        &self,
        mut command: Command,
        mut on_progress: impl FnMut(SplitProgress),
    ) -> Result<(), String> {
        let mut child = {
            let mut slot = self.slot();
            if slot.is_some() {
                return Err("Ya hay una separación en curso.".to_string());
            }
            let mut child = command
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .stderr(Stdio::piped())
                .spawn()
                .map_err(|e| format!("No se pudo lanzar el motor: {e}"))?;
            *slot = child.stdin.take();
            child
        };
        let stdout = child.stdout.take();
        let stderr = child.stderr.take();
        // Draining stderr apart keeps the engine from blocking on a full pipe.
        let stderr_reader = std::thread::spawn(move || {
            let mut text = Vec::new();
            if let Some(stderr) = stderr {
                let mut stderr = stderr;
                let _ = (&mut stderr).take(MAX_STDERR_BYTES).read_to_end(&mut text);
                let _ = io::copy(&mut stderr, &mut io::sink());
            }
            String::from_utf8_lossy(&text).to_string()
        });

        let (mut done, mut stopped, mut error) = (false, false, None);
        if let Some(stdout) = stdout {
            // Raw lines: a stray invalid byte must not stop the reading of the pipe.
            for line in BufReader::new(stdout).split(b'\n') {
                let Ok(line) = line else { break };
                match interpret_split_line(&String::from_utf8_lossy(&line)) {
                    SplitLine::Progress(progress) => on_progress(progress),
                    SplitLine::Done => done = true,
                    SplitLine::Stopped => stopped = true,
                    SplitLine::Error(text) => error = Some(text),
                    SplitLine::Other => {}
                }
            }
        }
        let code = child.wait().ok().and_then(|s| s.code());
        *self.slot() = None;
        let stderr = stderr_reader.join().unwrap_or_default();
        split_outcome(done, stopped, error, &stderr, code)
    }

    /// Asks a running split to stop. With nothing running, or with an engine that
    /// is just finishing, there is nothing to do and that is not an error.
    pub fn cancel(&self) {
        if let Some(stdin) = self.slot().as_mut() {
            let _ = send_stop(stdin);
        }
    }
}

fn send_stop<W: Write>(engine: &mut W) -> io::Result<()> {
    writeln!(engine, "stop")?;
    engine.flush()
}

/// Validates the cue of a split and returns it with its folder.
pub fn split_paths(ctx: &AlbumCtx, cue_path: &str) -> Result<(PathBuf, PathBuf), String> {
    let cue = ensure_within_roots(cue_path, &ctx.roots)?;
    if !has_extension(&cue, "cue") || !cue.is_file() {
        return Err(format!("No encuentro el archivo .cue: {cue_path}"));
    }
    let folder = cue
        .parent()
        .map(Path::to_path_buf)
        .ok_or_else(|| format!("Ruta no válida: {cue_path}"))?;
    Ok((cue, folder))
}

// ------------------------------------------------------------ window layout

/// Temporary file plus rename: a crash leaves the old file or the new one.
pub(crate) fn atomic_write(path: &Path, bytes: &[u8]) -> io::Result<()> {
    let dir = path.parent().unwrap_or(Path::new("."));
    std::fs::create_dir_all(dir)?;
    let (temp, mut file) = TempFile::create_in(dir)?;
    file.write_all(bytes)?;
    file.sync_all()?;
    drop(file);
    flac::rename_retrying(temp.path(), path)?;
    temp.keep();
    Ok(())
}

/// `player_layout_get`: null when the file is missing or is not valid JSON.
pub fn layout_load(path: &Path) -> Option<serde_json::Value> {
    let text = std::fs::read_to_string(path).ok()?;
    serde_json::from_str(&text).ok()
}

/// `player_session_set`: the same safety as the layout, with room for a long queue.
pub fn session_save(path: &Path, session: &serde_json::Value) -> Result<(), String> {
    let text = serde_json::to_vec(session).map_err(|e| e.to_string())?;
    if text.len() > MAX_SESSION_BYTES {
        return Err("La sesión del reproductor supera el máximo de 4 MiB.".to_string());
    }
    atomic_write(path, &text).map_err(|e| format!("No se pudo guardar la sesión: {e}"))
}

/// `player_layout_set`.
pub fn layout_save(path: &Path, layout: &serde_json::Value) -> Result<(), String> {
    let text = serde_json::to_vec(layout).map_err(|e| e.to_string())?;
    if text.len() > MAX_LAYOUT_BYTES {
        return Err("La disposición de ventanas supera el máximo de 64 KiB.".to_string());
    }
    atomic_write(path, &text).map_err(|e| format!("No se pudo guardar la disposición: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::flac::test_support as fb;
    use std::sync::atomic::{AtomicUsize, Ordering};

    static NEXT: AtomicUsize = AtomicUsize::new(0);

    const JPEG: &[u8] = &[0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4];
    const PNG: &[u8] = &[0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a, 9, 9];
    const AUDIO: &[u8] = &[0xff, 0xf8, 0xc9, 0x18, 0x00, 0x12, 0x34, 0x56];

    /// A library in a temporary folder: tests run in parallel.
    struct Lib {
        base: PathBuf,
        root: PathBuf,
        ctx: AlbumCtx,
    }

    impl Lib {
        fn new() -> Self {
            let n = NEXT.fetch_add(1, Ordering::SeqCst);
            let base = std::env::temp_dir().join(format!("rayao-album-{}-{n}", std::process::id()));
            let _ = std::fs::remove_dir_all(&base);
            let root = base.join("Music");
            std::fs::create_dir_all(&root).unwrap();
            let ctx = AlbumCtx {
                roots: vec![root.to_string_lossy().to_string()],
                index_file: base.join("data").join("library-index.json"),
                covers_dir: base.join("data").join("covers"),
                staged_dir: base.join("data").join("covers-staged"),
                index_lock: Arc::new(Mutex::new(())),
            };
            Lib { base, root, ctx }
        }

        fn folder(&self, name: &str) -> PathBuf {
            let dir = self.root.join(name);
            std::fs::create_dir_all(&dir).unwrap();
            dir
        }

        fn index(&self) -> LibraryIndex {
            library::load_index(&self.ctx.index_file).expect("saved index")
        }

        fn scan(&self) {
            let files = library::collect_flac_files(&self.ctx.roots);
            let index = library::build_index(
                &self.ctx.roots,
                &files,
                &self.ctx.covers_dir,
                |p| flac::read_file(p).ok(),
                |_| {},
            );
            library::save_index(&self.ctx.index_file, &index).unwrap();
        }

        fn covers(&self) -> Vec<String> {
            let mut out: Vec<String> = std::fs::read_dir(&self.ctx.covers_dir)
                .map(|d| {
                    d.flatten()
                        .map(|e| e.file_name().to_string_lossy().to_string())
                        .collect()
                })
                .unwrap_or_default();
            out.sort();
            out
        }
    }

    impl Drop for Lib {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.base);
        }
    }

    fn flac_with(tags: &[(&str, &str)], cover: Option<(u32, &str, &[u8])>) -> Vec<u8> {
        let mut blocks = vec![
            (0u8, fb::streaminfo(44100, 2, 16, 44100 * 60)),
            (4u8, fb::vorbis_comment(tags)),
        ];
        if let Some((kind, mime, data)) = cover {
            blocks.push((6u8, fb::picture(kind, mime, data)));
        }
        fb::file_with_audio(&blocks, AUDIO)
    }

    fn track(folder: &Path, name: &str, artist: &str, album: &str, n: &str) -> PathBuf {
        let path = folder.join(name);
        std::fs::write(
            &path,
            flac_with(
                &[
                    ("TITLE", name),
                    ("ARTIST", artist),
                    ("ALBUM", album),
                    ("TRACKNUMBER", n),
                ],
                None,
            ),
        )
        .unwrap();
        path
    }

    fn set_of(pairs: &[(&str, &str)]) -> BTreeMap<String, String> {
        pairs
            .iter()
            .map(|(k, v)| (k.to_string(), v.to_string()))
            .collect()
    }

    fn text(p: &Path) -> String {
        p.to_string_lossy().to_string()
    }

    fn names_in(dir: &Path) -> Vec<String> {
        let mut out: Vec<String> = std::fs::read_dir(dir)
            .unwrap()
            .flatten()
            .map(|e| e.file_name().to_string_lossy().to_string())
            .collect();
        out.sort();
        out
    }

    fn edit_of(
        folder: &Path,
        tracks: Vec<TrackEdit>,
        cover: Option<CoverSource>,
        write_folder_image: bool,
    ) -> AlbumEdit {
        AlbumEdit {
            folder: text(folder),
            tracks,
            cover,
            locked: Vec::new(),
            write_folder_image,
        }
    }

    fn set_track(path: &Path, pairs: &[(&str, &str)]) -> TrackEdit {
        TrackEdit {
            path: text(path),
            set: set_of(pairs),
            remove: Vec::new(),
        }
    }

    // ------------------------------------------------------------ roots

    #[cfg(windows)]
    #[test]
    fn roots_compare_whole_components_ignoring_case() {
        let inside = |p: &str| is_within(Path::new(p), Path::new(r"C:\Music"));
        assert!(inside(r"C:\Music"));
        assert!(inside(r"C:\Music\"));
        assert!(inside(r"c:\MUSIC\Artist\Album"));
        assert!(inside(r"C:/Music/Artist"));
        assert!(
            inside(r"\\?\C:\Music\Artist"),
            "a verbatim path is the same place"
        );
        assert!(inside(r"C:\Music\a\..\b"));
        assert!(!inside(r"C:\Music2"), "a shared prefix is not containment");
        assert!(!inside(r"C:\Music2\x"));
        assert!(!inside(r"C:\Music\..\Music2"));
        assert!(!inside(r"C:\Music\..\..\Windows"));
        assert!(!inside(r"C:\Music\a\..\..\x"));
        // The OS trims the last segment only, so these resolve as written here.
        assert!(!inside(r"C:\Music2. "));
        assert!(inside(r"C:\Music. "));
        assert!(
            inside(r"C:\Music\.. \x"),
            "a middle segment is a literal name, it does not climb"
        );
        assert!(!inside(r"C:\Music\..\x"));
        assert!(!inside(r"D:\Music"));
        assert!(!inside(r"Music\x"), "relative paths are never inside");
        assert!(!inside(r"C:Music\x"), "neither are drive-relative ones");
        assert!(!inside(""));
        assert!(
            !is_within(Path::new(r"C:\Music"), Path::new("")),
            "an empty root contains nothing"
        );
        assert!(
            is_within(Path::new(r"C:\x\y"), Path::new(r"C:\")),
            "a drive may be a root"
        );
        assert!(is_within(
            Path::new(r"\\NAS\Share\Music\a"),
            Path::new(r"\\nas\share\music")
        ));
        assert!(!is_within(
            Path::new(r"\\nas\other\music"),
            Path::new(r"\\nas\share\music")
        ));
    }

    #[test]
    fn a_relative_path_is_not_inside_even_the_current_folder() {
        let here = std::env::current_dir().unwrap();
        assert!(is_within(&here.join("src"), &here));
        assert!(!is_within(Path::new("src"), &here));
    }

    #[test]
    fn every_operation_refuses_paths_outside_the_roots() {
        let lib = Lib::new();
        let outside = lib.base.join("Music2");
        std::fs::create_dir_all(&outside).unwrap();
        let file = track(&outside, "01. a.flac", "A", "B", "1");
        let before = std::fs::read(&file).unwrap();
        let sneaky = text(&lib.root.join("..").join("Music2"));
        for folder in [text(&outside), sneaky] {
            for err in [
                inspect(&lib.ctx, &folder).unwrap_err(),
                rescan(&lib.ctx, &folder).unwrap_err(),
                set_aside(&lib.ctx, &folder, &text(&file)).unwrap_err(),
                add_track(
                    &lib.ctx,
                    &folder,
                    &text(&file),
                    &set_of(&[("TITLE", "x"), ("TRACKNUMBER", "1")]),
                )
                .unwrap_err(),
                apply_edit(
                    &lib.ctx,
                    &AlbumEdit {
                        folder: folder.clone(),
                        tracks: vec![],
                        cover: None,
                        locked: vec![],
                        write_folder_image: false,
                    },
                )
                .unwrap_err(),
            ] {
                assert!(err.contains("fuera de la biblioteca"), "{err}");
            }
        }
        assert!(split_paths(&lib.ctx, &text(&outside.join("a.cue")))
            .unwrap_err()
            .contains("fuera de la biblioteca"));
        assert_eq!(std::fs::read(&file).unwrap(), before);
        assert!(!lib.ctx.index_file.exists(), "nothing was refreshed");
    }

    #[test]
    fn a_track_of_another_folder_goes_to_failed_and_is_not_written() {
        let lib = Lib::new();
        let a = lib.folder("A");
        let b = lib.folder("B");
        let mine = track(&a, "01. a.flac", "A", "A", "1");
        let other = track(&b, "01. b.flac", "B", "B", "1");
        let outside = lib.base.join("o.flac");
        std::fs::write(&outside, flac_with(&[("TITLE", "o")], None)).unwrap();
        let not_flac = a.join("notes.txt");
        std::fs::write(&not_flac, "x").unwrap();
        let other_before = std::fs::read(&other).unwrap();
        let outside_before = std::fs::read(&outside).unwrap();
        let result = apply_edit(
            &lib.ctx,
            &edit_of(
                &a,
                vec![
                    set_track(&other, &[("TITLE", "hacked")]),
                    set_track(&outside, &[("TITLE", "hacked")]),
                    set_track(&not_flac, &[("TITLE", "hacked")]),
                    set_track(&mine, &[("TITLE", "ok")]),
                ],
                None,
                false,
            ),
        )
        .unwrap();
        assert_eq!(result.written, 1);
        assert_eq!(result.failed.len(), 3);
        assert_eq!(std::fs::read(&other).unwrap(), other_before);
        assert_eq!(std::fs::read(&outside).unwrap(), outside_before);
        assert_eq!(flac::read_file(&mine).unwrap().tag("TITLE"), Some("ok"));
    }

    #[cfg(windows)]
    #[test]
    fn a_junction_inside_a_root_does_not_lead_out_of_it() {
        let lib = Lib::new();
        let outside = lib.base.join("Secret");
        std::fs::create_dir_all(&outside).unwrap();
        let link = lib.root.join("link");
        let status = Command::new("cmd")
            .args(["/C", "mklink", "/J", &text(&link), &text(&outside)])
            .stdout(Stdio::null())
            .status()
            .unwrap();
        assert!(status.success());
        let err = ensure_within_roots(&text(&link), &lib.ctx.roots).unwrap_err();
        assert!(err.contains("fuera de la biblioteca"), "{err}");
        // Removing the junction leaves its target alone.
        std::fs::remove_dir(&link).unwrap();
    }

    #[test]
    fn a_folder_that_does_not_exist_yet_still_validates_by_its_path() {
        let lib = Lib::new();
        let missing = lib.root.join("nope");
        assert_eq!(
            ensure_within_roots(&text(&missing), &lib.ctx.roots).unwrap(),
            missing
        );
    }

    #[test]
    fn a_trailing_separator_does_not_change_the_album_or_its_cover() {
        let lib = Lib::new();
        let a = lib.folder("A");
        let tags = [("TITLE", "t"), ("ARTIST", "Aaa"), ("ALBUM", "A")];
        std::fs::write(
            a.join("01.flac"),
            flac_with(&tags, Some((3, "image/jpeg", JPEG))),
        )
        .unwrap();
        // Not in any saved index yet, so this text is all there is to go by.
        let spelled = format!("{}{}", text(&a), std::path::MAIN_SEPARATOR);
        // As text: PathBuf equality would ignore the separator, and the id hashes the text.
        assert_eq!(
            text(&ensure_within_roots(&spelled, &lib.ctx.roots).unwrap()),
            text(&a)
        );
        assert_eq!(inspect(&lib.ctx, &spelled).unwrap().folder, text(&a));
        let index = rescan(&lib.ctx, &spelled).unwrap();
        assert_eq!(index.albums[0].folder, text(&a));
        assert_eq!(index.albums[0].id, library::stable_id(&text(&a)));
        // The cached cover is found again and goes away when the album has none.
        std::fs::write(a.join("01.flac"), flac_with(&tags, None)).unwrap();
        rescan(&lib.ctx, &spelled).unwrap();
        assert!(lib.covers().is_empty());
    }

    // ------------------------------------------------------------ refresh

    #[test]
    fn a_new_cover_changes_the_version_of_that_album_only() {
        let lib = Lib::new();
        let tags = [("TITLE", "x"), ("ALBUM", "V"), ("TRACKNUMBER", "1")];
        let (a, b) = (lib.folder("A"), lib.folder("B"));
        let file = a.join("01. x.flac");
        std::fs::write(&file, flac_with(&tags, Some((3, "image/jpeg", JPEG)))).unwrap();
        std::fs::write(
            b.join("01. y.flac"),
            flac_with(&tags, Some((3, "image/png", PNG))),
        )
        .unwrap();
        lib.scan();
        let version = |i: &LibraryIndex, folder: &Path| {
            i.albums
                .iter()
                .find(|x| Path::new(&x.folder) == folder)
                .unwrap()
                .cover_version
                .clone()
        };
        let index = lib.index();
        let (a0, b0) = (version(&index, &a), version(&index, &b));
        assert!(a0.is_some());

        // Same format and same cached file name, so only the version can tell them apart.
        std::fs::write(
            &file,
            flac_with(&tags, Some((3, "image/jpeg", &[0xff, 0xd8, 0xff, 0xe0, 9]))),
        )
        .unwrap();
        let index = rescan(&lib.ctx, &text(&a)).unwrap();
        let a1 = version(&index, &a);
        assert!(a1.is_some());
        assert_ne!(a1, a0, "the webview would keep showing the old image");
        assert_eq!(
            version(&index, &b),
            b0,
            "other albums keep their cached thumbnail"
        );

        let again = rescan(&lib.ctx, &text(&a)).unwrap();
        assert_eq!(version(&again, &a), a1, "the same image needs no reload");

        std::fs::write(&file, flac_with(&tags, None)).unwrap();
        let index = rescan(&lib.ctx, &text(&a)).unwrap();
        assert_eq!(version(&index, &a), None);
    }

    #[test]
    fn an_edit_saved_during_a_full_scan_is_not_lost() {
        let lib = Lib::new();
        let folder = lib.folder("Album");
        let file = track(&folder, "01. x.flac", "Viejo", "V", "1");
        lib.scan();
        let mut refresher = None;
        scan_all(&lib.ctx, |p| {
            // The last report: the scan has read everything and has yet to save it.
            if p.scanned == p.total && refresher.is_none() {
                let tags = [
                    ("TITLE", "x"),
                    ("ARTIST", "Nuevo"),
                    ("ALBUM", "V"),
                    ("TRACKNUMBER", "1"),
                ];
                std::fs::write(&file, flac_with(&tags, None)).unwrap();
                let (ctx, folder) = (lib.ctx.clone(), text(&folder));
                refresher = Some(std::thread::spawn(move || rescan(&ctx, &folder)));
                // Without the lock, this is plenty for the refresh to end before the scan saves.
                std::thread::sleep(std::time::Duration::from_millis(300));
            }
        })
        .unwrap();
        refresher.unwrap().join().unwrap().unwrap();
        assert_eq!(lib.index().albums[0].artist, "Nuevo");
    }

    #[test]
    fn a_cover_does_not_reach_a_file_the_editor_locked() {
        let lib = Lib::new();
        let folder = lib.folder("Album");
        let loose = track(&folder, "01. x.flac", "A", "V", "1");
        let image = track(&folder, "imagen.flac", "A", "V", "2");
        lib.scan();
        let before = std::fs::read(&image).unwrap();
        std::fs::create_dir_all(&lib.ctx.staged_dir).unwrap();
        std::fs::write(lib.ctx.staged_dir.join(STAGED_FILE), JPEG).unwrap();
        let edit = AlbumEdit {
            folder: text(&folder),
            tracks: Vec::new(),
            cover: Some(CoverSource::Staged),
            locked: vec![text(&image)],
            write_folder_image: false,
        };
        let result = apply_edit(&lib.ctx, &edit).unwrap();
        assert_eq!(result.written, 1, "only the file that is not locked");
        assert!(result.failed.is_empty());
        assert_eq!(std::fs::read(&image).unwrap(), before, "byte for byte");
        assert_eq!(flac::read_file(&loose).unwrap().pictures.len(), 1);
    }

    #[test]
    fn refreshing_one_folder_keeps_the_rest_and_the_order() {
        let lib = Lib::new();
        let abba = lib.folder("Abba");
        let pixies = lib.folder("Pixies");
        let zed = lib.folder("Zed");
        track(&abba, "01. x.flac", "Abba", "V", "1");
        let p1 = track(&pixies, "01. y.flac", "Pixies", "D", "1");
        track(&zed, "01. z.flac", "Zed", "Z", "1");
        lib.scan();
        let scanned_at = lib.index().scanned_at;
        let artists = |i: &LibraryIndex| {
            i.albums
                .iter()
                .map(|a| a.artist.clone())
                .collect::<Vec<_>>()
        };
        assert_eq!(artists(&lib.index()), vec!["Abba", "Pixies", "Zed"]);

        // A change of artist moves the album to where a scan would put it.
        std::fs::write(
            &p1,
            flac_with(
                &[
                    ("TITLE", "y"),
                    ("ARTIST", "Zzz"),
                    ("ALBUM", "D"),
                    ("TRACKNUMBER", "1"),
                ],
                None,
            ),
        )
        .unwrap();
        // A file the scan would see but this refresh must not, in another folder.
        track(&abba, "02. new.flac", "Abba", "V", "2");
        let index = rescan(&lib.ctx, &text(&pixies)).unwrap();
        assert_eq!(artists(&index), vec!["Abba", "Zed", "Zzz"]);
        assert_eq!(
            index.albums[0].tracks.len(),
            1,
            "other folders are not reread"
        );
        assert_eq!(index, lib.index(), "the result is what got saved");
        assert_eq!(
            index.scanned_at, scanned_at,
            "the library was not scanned as a whole"
        );

        // A track added to the folder shows up, sorted by its number.
        track(&pixies, "00. first.flac", "Zzz", "D", "0");
        let index = rescan(&lib.ctx, &text(&pixies)).unwrap();
        let album = index.albums.iter().find(|a| a.artist == "Zzz").unwrap();
        assert_eq!(album.tracks.len(), 2);
        assert_eq!(album.tracks[0].track_number, Some(0));
    }

    #[test]
    fn a_new_folder_is_inserted_in_order_and_an_emptied_one_leaves() {
        let lib = Lib::new();
        let a = lib.folder("A");
        let c = lib.folder("C");
        track(&a, "01.flac", "Aaa", "A", "1");
        track(&c, "01.flac", "Ccc", "C", "1");
        lib.scan();
        let b = lib.folder("B");
        let t = track(&b, "01.flac", "Bbb", "B", "1");
        let index = rescan(&lib.ctx, &text(&b)).unwrap();
        assert_eq!(
            index
                .albums
                .iter()
                .map(|x| x.artist.as_str())
                .collect::<Vec<_>>(),
            vec!["Aaa", "Bbb", "Ccc"]
        );

        std::fs::remove_file(&t).unwrap();
        let index = rescan(&lib.ctx, &text(&b)).unwrap();
        assert_eq!(
            index
                .albums
                .iter()
                .map(|x| x.artist.as_str())
                .collect::<Vec<_>>(),
            vec!["Aaa", "Ccc"]
        );

        // The same when the folder itself is gone.
        std::fs::remove_dir_all(&a).unwrap();
        let index = rescan(&lib.ctx, &text(&a)).unwrap();
        assert_eq!(
            index
                .albums
                .iter()
                .map(|x| x.artist.as_str())
                .collect::<Vec<_>>(),
            vec!["Ccc"]
        );
    }

    #[test]
    fn a_differently_spelled_folder_refreshes_the_same_album() {
        let lib = Lib::new();
        let a = lib.folder("Album");
        track(&a, "01.flac", "Aaa", "A", "1");
        lib.scan();
        let before = lib.index().albums[0].clone();
        let spelled = format!(
            "{}{}",
            text(&lib.root.join("album")),
            std::path::MAIN_SEPARATOR
        );
        if cfg!(windows) {
            let index = rescan(&lib.ctx, &spelled).unwrap();
            assert_eq!(index.albums.len(), 1, "no duplicate album");
            assert_eq!(
                index.albums[0].folder, before.folder,
                "the saved spelling stays"
            );
            assert_eq!(index.albums[0].id, before.id);
        }
    }

    #[test]
    fn refresh_works_without_a_saved_index() {
        let lib = Lib::new();
        let a = lib.folder("A");
        track(&a, "01.flac", "Aaa", "A", "1");
        let index = rescan(&lib.ctx, &text(&a)).unwrap();
        assert_eq!(index.albums.len(), 1);
        assert_eq!(index.roots, lib.ctx.roots);
    }

    #[test]
    fn the_cover_cache_follows_the_files() {
        let lib = Lib::new();
        let a = lib.folder("A");
        let t = a.join("01.flac");
        let tags = [
            ("TITLE", "t"),
            ("ARTIST", "Aaa"),
            ("ALBUM", "A"),
            ("TRACKNUMBER", "1"),
        ];
        std::fs::write(&t, flac_with(&tags, Some((3, "image/jpeg", JPEG)))).unwrap();
        lib.scan();
        let id = lib.index().albums[0].id.clone();
        assert_eq!(lib.covers(), vec![format!("{id}.jpg")]);

        // JPEG to PNG: the cached .jpg must not stay behind.
        std::fs::write(&t, flac_with(&tags, Some((3, "image/png", PNG)))).unwrap();
        let index = rescan(&lib.ctx, &text(&a)).unwrap();
        assert_eq!(lib.covers(), vec![format!("{id}.png")]);
        let cached = index.albums[0].cover_path.clone().unwrap();
        assert!(cached.ends_with(&format!("{id}.png")));
        assert_eq!(std::fs::read(&cached).unwrap(), PNG);

        // Same extension, new bytes.
        std::fs::write(
            &t,
            flac_with(
                &tags,
                Some((
                    3,
                    "image/png",
                    &[0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a, 7],
                )),
            ),
        )
        .unwrap();
        rescan(&lib.ctx, &text(&a)).unwrap();
        assert_eq!(std::fs::read(&cached).unwrap().last(), Some(&7));

        // No picture any more: the cache empties and the album says so.
        std::fs::write(&t, flac_with(&tags, None)).unwrap();
        let index = rescan(&lib.ctx, &text(&a)).unwrap();
        assert_eq!(index.albums[0].cover_path, None);
        assert!(lib.covers().is_empty());

        // An album that leaves the index takes its cover along.
        std::fs::write(&t, flac_with(&tags, Some((3, "image/jpeg", JPEG)))).unwrap();
        rescan(&lib.ctx, &text(&a)).unwrap();
        assert_eq!(lib.covers().len(), 1);
        std::fs::remove_file(&t).unwrap();
        rescan(&lib.ctx, &text(&a)).unwrap();
        assert!(lib.covers().is_empty());
    }

    #[test]
    fn the_cover_of_another_album_is_left_alone() {
        let lib = Lib::new();
        let a = lib.folder("A");
        let b = lib.folder("B");
        let tags = [("TITLE", "t"), ("ARTIST", "Aaa"), ("ALBUM", "A")];
        std::fs::write(
            a.join("01.flac"),
            flac_with(&tags, Some((3, "image/jpeg", JPEG))),
        )
        .unwrap();
        std::fs::write(
            b.join("01.flac"),
            flac_with(&tags, Some((3, "image/jpeg", JPEG))),
        )
        .unwrap();
        lib.scan();
        assert_eq!(lib.covers().len(), 2);
        std::fs::remove_file(a.join("01.flac")).unwrap();
        rescan(&lib.ctx, &text(&a)).unwrap();
        assert_eq!(lib.covers().len(), 1);
    }

    // ------------------------------------------------------------ inspection

    #[test]
    fn inspection_reports_each_flac_and_the_first_cue() {
        let lib = Lib::new();
        let a = lib.folder("A");
        std::fs::write(a.join("b.cue"), "SECOND").unwrap();
        std::fs::write(a.join("a.CUE"), "FILE \"x.flac\" WAVE").unwrap();
        // A truncated image: declares 1000 frames, holds 3, MD5 in zeros.
        let si = fb::streaminfo_blocks(44100, 2, 16, 4096 * 1000, 4096);
        let mut audio = Vec::new();
        for n in 0..3 {
            audio.extend(fb::fixed_frame(n, 4096, 100));
        }
        let image = fb::file_with_audio(&[(0, si)], &audio);
        std::fs::write(a.join("image.flac"), &image).unwrap();
        std::fs::write(a.join("broken.flac"), b"not a flac").unwrap();
        std::fs::write(a.join("notes.txt"), b"x").unwrap();
        let sub = a.join("original (con errores)");
        std::fs::create_dir_all(&sub).unwrap();
        std::fs::write(sub.join("old.flac"), &image).unwrap();

        let got = inspect(&lib.ctx, &text(&a)).unwrap();
        assert_eq!(got.folder, text(&a));
        assert_eq!(
            got.cue,
            Some(CueInfo {
                file_name: "a.CUE".into(),
                text: "FILE \"x.flac\" WAVE".into()
            })
        );
        assert_eq!(
            got.flacs.len(),
            1,
            "only readable FLAC directly in the folder"
        );
        let f = &got.flacs[0];
        assert_eq!(f.path, text(&a.join("image.flac")));
        assert_eq!(f.size_bytes, image.len() as u64);
        assert!((f.declared_seconds - 4096.0 * 1000.0 / 44100.0).abs() < 1e-9);
        assert!((f.audio_end_seconds.unwrap() - 4096.0 * 3.0 / 44100.0).abs() < 1e-9);
        assert!(f.md5_unset);
    }

    #[test]
    fn a_cue_past_the_limit_counts_as_absent_and_one_at_it_is_read() {
        let lib = Lib::new();
        let a = lib.folder("A");
        assert_eq!(inspect(&lib.ctx, &text(&a)).unwrap().cue, None);
        std::fs::write(a.join("a.cue"), vec![b'x'; MAX_CUE_BYTES as usize]).unwrap();
        assert!(inspect(&lib.ctx, &text(&a)).unwrap().cue.is_some());
        std::fs::write(a.join("a.cue"), vec![b'x'; MAX_CUE_BYTES as usize + 1]).unwrap();
        assert_eq!(inspect(&lib.ctx, &text(&a)).unwrap().cue, None);
    }

    #[test]
    fn inspecting_a_missing_folder_is_an_error() {
        let lib = Lib::new();
        assert!(inspect(&lib.ctx, &text(&lib.root.join("nope"))).is_err());
    }

    #[test]
    fn cue_text_is_decoded_from_the_usual_encodings() {
        assert_eq!(decode_cue("TITLE \"Café\"".as_bytes()), "TITLE \"Café\"");
        assert_eq!(decode_cue(b"\xef\xbb\xbfTITLE"), "TITLE");
        assert_eq!(
            decode_cue(b"Caf\xe9 \x93x\x94"),
            "Café \u{201c}x\u{201d}",
            "Windows-1252"
        );
        assert_eq!(decode_cue(b"\xff\xfeA\x00\xe9\x00"), "Aé");
        assert_eq!(decode_cue(b"\xfe\xff\x00A\x00\xe9"), "Aé");
    }

    // ------------------------------------------------------------ covers

    #[test]
    fn staging_validates_the_signature_and_the_size() {
        let lib = Lib::new();
        let dir = &lib.ctx.staged_dir;
        assert_eq!(
            stage_cover(dir, JPEG).unwrap(),
            StagedCover {
                mime: "image/jpeg".into(),
                bytes: JPEG.len() as u64
            }
        );
        assert_eq!(stage_cover(dir, PNG).unwrap().mime, "image/png");
        assert_eq!(
            std::fs::read(dir.join(STAGED_FILE)).unwrap(),
            PNG,
            "the latest wins"
        );

        assert!(stage_cover(dir, b"GIF89a").is_err());
        assert!(stage_cover(dir, b"").is_err());
        let mut big = vec![0u8; flac::MAX_PICTURE_BYTES as usize + 1];
        big[..3].copy_from_slice(&[0xff, 0xd8, 0xff]);
        assert!(stage_cover(dir, &big).is_err());
        assert_eq!(
            std::fs::read(dir.join(STAGED_FILE)).unwrap(),
            PNG,
            "a refused image changes nothing"
        );
        assert_eq!(
            names_in(dir),
            vec![STAGED_FILE],
            "no temporary file remains"
        );
    }

    #[test]
    fn a_staged_cover_reaches_every_flac_of_the_folder_and_is_then_cleared() {
        let lib = Lib::new();
        let a = lib.folder("A");
        let t1 = track(&a, "01. a.flac", "Aaa", "A", "1");
        let t2 = track(&a, "02. b.flac", "Aaa", "A", "2");
        lib.scan();
        stage_cover(&lib.ctx.staged_dir, JPEG).unwrap();
        // Only one track carries tag changes; the other is listed by nobody.
        let result = apply_edit(
            &lib.ctx,
            &edit_of(
                &a,
                vec![set_track(&t1, &[("TITLE", "Nuevo")])],
                Some(CoverSource::Staged),
                false,
            ),
        )
        .unwrap();
        assert_eq!((result.written, result.failed.len()), (2, 0));
        for t in [&t1, &t2] {
            let meta = flac::read_file(t).unwrap();
            assert_eq!(meta.cover().unwrap().data, JPEG);
            assert_eq!(meta.pictures.len(), 1);
        }
        assert_eq!(flac::read_file(&t1).unwrap().tag("TITLE"), Some("Nuevo"));
        assert_eq!(
            flac::read_file(&t2).unwrap().tag("TITLE"),
            Some("02. b.flac")
        );
        assert!(!lib.ctx.staged_dir.join(STAGED_FILE).exists());
        // The index shows the new title and the new cover.
        let album = &result.index.albums[0];
        assert_eq!(album.tracks[0].title, "Nuevo");
        assert_eq!(
            std::fs::read(album.cover_path.as_ref().unwrap()).unwrap(),
            JPEG
        );
        // There is nothing staged any more.
        let err = apply_edit(
            &lib.ctx,
            &edit_of(&a, vec![], Some(CoverSource::Staged), false),
        )
        .unwrap_err();
        assert!(err.contains("imagen preparada"), "{err}");
    }

    fn staged(lib: &Lib, image: &Path) -> Option<CoverSource> {
        stage_cover_file(&lib.ctx.staged_dir, image).unwrap();
        Some(CoverSource::Staged)
    }

    #[test]
    fn a_picked_cover_file_is_validated_like_a_downloaded_one() {
        let lib = Lib::new();
        let a = lib.folder("A");
        let t = track(&a, "01. a.flac", "Aaa", "A", "1");
        let before = std::fs::read(&t).unwrap();
        let dir = &lib.ctx.staged_dir;

        // The signature decides, not the extension.
        let fake = lib.base.join("fake.jpg");
        std::fs::write(&fake, b"GIF89a....").unwrap();
        assert!(stage_cover_file(dir, &fake).is_err());
        let mut big = vec![0u8; flac::MAX_PICTURE_BYTES as usize + 1];
        big[..3].copy_from_slice(&[0xff, 0xd8, 0xff]);
        let huge = lib.base.join("huge.jpg");
        std::fs::write(&huge, &big).unwrap();
        assert!(stage_cover_file(dir, &huge).is_err());
        assert!(stage_cover_file(dir, &lib.base.join("nope.jpg")).is_err());
        assert!(
            !dir.join(STAGED_FILE).exists(),
            "a bad image is never staged"
        );
        assert_eq!(std::fs::read(&t).unwrap(), before);

        let good = lib.base.join("good.png");
        std::fs::write(&good, PNG).unwrap();
        let staged = stage_cover_file(dir, &good).unwrap();
        assert_eq!(staged.mime, "image/png");
        assert_eq!(staged_cover_bytes(dir).unwrap(), PNG);
        let result = apply_edit(
            &lib.ctx,
            &edit_of(&a, vec![], Some(CoverSource::Staged), false),
        )
        .unwrap();
        assert_eq!(result.written, 1);
        assert_eq!(
            flac::read_file(&t).unwrap().cover().unwrap().mime,
            "image/png"
        );
        assert!(good.exists(), "the file the user chose stays");
    }

    #[test]
    fn the_webview_cannot_name_a_cover_file_in_an_edit() {
        let parsed = serde_json::from_str::<AlbumEdit>(
            r#"{"folder":"f","tracks":[],"cover":{"kind":"file","path":"C:\x.jpg"},"writeFolderImage":false}"#,
        );
        assert!(parsed.is_err());
    }

    #[test]
    fn only_a_real_folder_inside_the_roots_may_be_opened() {
        let lib = Lib::new();
        let a = lib.folder("A");
        let exe = a.join("run.exe");
        std::fs::write(&exe, b"MZ").unwrap();
        let ok = ensure_openable_folder(&text(&a), &lib.ctx.roots).unwrap();
        assert!(ok.is_dir());
        assert!(ensure_openable_folder(&text(&exe), &lib.ctx.roots).is_err());
        assert!(ensure_openable_folder(&text(&a.join("missing")), &lib.ctx.roots).is_err());
        let outside = std::env::temp_dir();
        assert!(ensure_openable_folder(&text(&outside), &lib.ctx.roots).is_err());
        assert!(ensure_openable_folder(r"C:\Windows\System32\calc.exe", &lib.ctx.roots).is_err());
        assert!(ensure_openable_folder(&text(&a.join("..\\..")), &lib.ctx.roots).is_err());
    }

    #[test]
    fn only_flac_files_inside_the_roots_are_library_files() {
        let lib = Lib::new();
        let a = lib.folder("A");
        let t = track(&a, "01. a.flac", "Aaa", "A", "1");
        let txt = a.join("notes.txt");
        std::fs::write(&txt, b"x").unwrap();
        assert!(ensure_library_flac(&text(&t), &lib.ctx.roots).is_ok());
        assert!(ensure_library_flac(&text(&txt), &lib.ctx.roots).is_err());
        assert!(ensure_library_flac(&text(&a), &lib.ctx.roots).is_err());
        assert!(ensure_library_flac(&text(&a.join("gone.flac")), &lib.ctx.roots).is_err());
        let outside = lib.base.parent().unwrap().join("outside.flac");
        assert!(ensure_library_flac(&text(&outside), &lib.ctx.roots).is_err());
    }

    #[test]
    fn folder_image_is_created_only_when_none_exists() {
        let lib = Lib::new();
        let a = lib.folder("A");
        track(&a, "01. a.flac", "Aaa", "A", "1");
        let png = lib.base.join("p.png");
        std::fs::write(&png, PNG).unwrap();
        let edit = edit_of(&a, vec![], staged(&lib, &png), true);
        apply_edit(&lib.ctx, &edit).unwrap();
        assert_eq!(std::fs::read(a.join("folder.png")).unwrap(), PNG);

        // A second time with another image: the existing one stays.
        let jpg = lib.base.join("j.jpg");
        std::fs::write(&jpg, JPEG).unwrap();
        apply_edit(&lib.ctx, &edit_of(&a, vec![], staged(&lib, &jpg), true)).unwrap();
        assert_eq!(std::fs::read(a.join("folder.png")).unwrap(), PNG);
        assert!(!a.join("folder.jpg").exists());

        // Without the flag nothing is created.
        let b = lib.folder("B");
        track(&b, "01. a.flac", "Bbb", "B", "1");
        apply_edit(&lib.ctx, &edit_of(&b, vec![], staged(&lib, &jpg), false)).unwrap();
        assert!(!b.join("folder.jpg").exists());
        // With the flag but no image there is nothing to write.
        apply_edit(&lib.ctx, &edit_of(&b, vec![], None, true)).unwrap();
        assert!(!b.join("folder.jpg").exists());
    }

    #[test]
    fn any_folder_or_cover_file_blocks_the_folder_image() {
        let lib = Lib::new();
        let cover = CoverImage::from_bytes(JPEG.to_vec()).unwrap();
        for existing in [
            "folder.jpg",
            "FOLDER.PNG",
            "cover.jpg",
            "Cover.webp",
            "folder.gif",
        ] {
            let dir = lib.folder(existing);
            std::fs::write(dir.join(existing), b"mine").unwrap();
            assert_eq!(
                write_folder_image(&dir, &cover).unwrap(),
                None,
                "{existing}"
            );
            assert_eq!(std::fs::read(dir.join(existing)).unwrap(), b"mine");
            assert_eq!(names_in(&dir), vec![existing.to_string()]);
        }
        // A name that only resembles one does not count.
        let dir = lib.folder("other");
        std::fs::write(dir.join("folder art.jpg"), b"x").unwrap();
        assert_eq!(
            write_folder_image(&dir, &cover).unwrap(),
            Some(dir.join("folder.jpg"))
        );
        assert_eq!(std::fs::read(dir.join("folder.jpg")).unwrap(), JPEG);
    }

    // ------------------------------------------------------------ applying

    #[test]
    fn a_track_that_fails_does_not_stop_the_others() {
        let lib = Lib::new();
        let a = lib.folder("A");
        let t1 = track(&a, "01. a.flac", "Aaa", "A", "1");
        let broken = a.join("02. b.flac");
        std::fs::write(&broken, b"not a flac").unwrap();
        let missing = a.join("03. gone.flac");
        let bad_key = track(&a, "04. d.flac", "Aaa", "A", "4");
        let t5 = track(&a, "05. e.flac", "Aaa", "A", "5");
        let result = apply_edit(
            &lib.ctx,
            &edit_of(
                &a,
                vec![
                    set_track(&t1, &[("ALBUM", "Nuevo")]),
                    set_track(&broken, &[("ALBUM", "Nuevo")]),
                    set_track(&missing, &[("ALBUM", "Nuevo")]),
                    set_track(&bad_key, &[("BAD=KEY", "x")]),
                    set_track(&t5, &[("ALBUM", "Nuevo")]),
                ],
                None,
                false,
            ),
        )
        .unwrap();
        assert_eq!(result.written, 2);
        let failed: Vec<&str> = result.failed.iter().map(|f| f.path.as_str()).collect();
        assert_eq!(failed, vec![text(&broken), text(&missing), text(&bad_key)]);
        assert!(result.failed.iter().all(|f| !f.error.is_empty()));
        assert_eq!(flac::read_file(&t5).unwrap().tag("ALBUM"), Some("Nuevo"));
        assert_eq!(std::fs::read(&broken).unwrap(), b"not a flac");
        // The index reflects what did get written.
        let album = &result.index.albums[0];
        assert_eq!(
            album.tracks.iter().filter(|t| t.album == "Nuevo").count(),
            2
        );
    }

    #[test]
    fn a_listed_track_that_fails_is_reported_once_when_a_cover_goes_too() {
        let lib = Lib::new();
        let a = lib.folder("A");
        let broken = a.join("01. a.flac");
        std::fs::write(&broken, b"not a flac").unwrap();
        stage_cover(&lib.ctx.staged_dir, JPEG).unwrap();
        let edit = edit_of(
            &a,
            vec![set_track(&broken, &[("TITLE", "x")])],
            Some(CoverSource::Staged),
            false,
        );
        let result = apply_edit(&lib.ctx, &edit).unwrap();
        assert_eq!(result.failed.len(), 1, "{:?}", result.failed);
    }

    #[test]
    fn a_staged_cover_stays_for_a_retry_when_a_file_failed() {
        let lib = Lib::new();
        let a = lib.folder("A");
        track(&a, "01. a.flac", "Aaa", "A", "1");
        std::fs::write(a.join("02. b.flac"), b"not a flac").unwrap();
        stage_cover(&lib.ctx.staged_dir, JPEG).unwrap();
        let result = apply_edit(
            &lib.ctx,
            &edit_of(&a, vec![], Some(CoverSource::Staged), false),
        )
        .unwrap();
        assert_eq!((result.written, result.failed.len()), (1, 1));
        assert!(lib.ctx.staged_dir.join(STAGED_FILE).exists());
    }

    #[test]
    fn unchanged_tracks_are_not_counted_or_rewritten() {
        let lib = Lib::new();
        let a = lib.folder("A");
        let t = track(&a, "01. a.flac", "Aaa", "A", "1");
        let result = apply_edit(
            &lib.ctx,
            &edit_of(
                &a,
                vec![
                    TrackEdit {
                        path: text(&t),
                        set: BTreeMap::new(),
                        remove: Vec::new(),
                    },
                    set_track(&t, &[("TITLE", "01. a.flac")]),
                ],
                None,
                false,
            ),
        )
        .unwrap();
        assert_eq!((result.written, result.failed.len()), (0, 0));
    }

    #[test]
    fn removing_a_tag_from_an_album_track_works_through_the_edit() {
        let lib = Lib::new();
        let a = lib.folder("A");
        let t = track(&a, "01. a.flac", "Aaa", "A", "1");
        let edit = edit_of(
            &a,
            vec![TrackEdit {
                path: text(&t),
                set: BTreeMap::new(),
                remove: vec!["artist".into()],
            }],
            None,
            false,
        );
        assert_eq!(apply_edit(&lib.ctx, &edit).unwrap().written, 1);
        assert_eq!(flac::read_file(&t).unwrap().tag("ARTIST"), None);
    }

    #[test]
    fn an_edit_of_a_missing_folder_is_an_error() {
        let lib = Lib::new();
        let err = apply_edit(
            &lib.ctx,
            &edit_of(&lib.root.join("nope"), vec![], None, false),
        )
        .unwrap_err();
        assert!(err.contains("no existe"), "{err}");
    }

    // ------------------------------------------------------------ set aside

    #[test]
    fn set_aside_moves_the_file_and_never_overwrites() {
        let lib = Lib::new();
        let a = lib.folder("A");
        let image = track(&a, "image.flac", "Aaa", "A", "");
        let keep = track(&a, "01. a.flac", "Aaa", "A", "1");
        let aside = a.join(library::ASIDE_DIR);
        std::fs::create_dir_all(&aside).unwrap();
        std::fs::write(aside.join("image.flac"), b"older").unwrap();
        std::fs::write(aside.join("image (2).flac"), b"older too").unwrap();
        let moved = std::fs::read(&image).unwrap();
        lib.scan();
        assert_eq!(lib.index().albums[0].tracks.len(), 2);

        let index = set_aside(&lib.ctx, &text(&a), &text(&image)).unwrap();
        assert!(!image.exists());
        assert_eq!(std::fs::read(aside.join("image.flac")).unwrap(), b"older");
        assert_eq!(
            std::fs::read(aside.join("image (2).flac")).unwrap(),
            b"older too"
        );
        assert_eq!(std::fs::read(aside.join("image (3).flac")).unwrap(), moved);
        assert!(keep.exists());
        assert_eq!(
            index.albums[0].tracks.len(),
            1,
            "the set-aside file leaves the album"
        );
    }

    #[test]
    fn set_aside_only_takes_flac_files_of_that_folder() {
        let lib = Lib::new();
        let a = lib.folder("A");
        let b = lib.folder("B");
        let other = track(&b, "x.flac", "B", "B", "1");
        let note = a.join("n.txt");
        std::fs::write(&note, "x").unwrap();
        assert!(set_aside(&lib.ctx, &text(&a), &text(&other)).is_err());
        assert!(other.exists());
        assert!(set_aside(&lib.ctx, &text(&a), &text(&note)).is_err());
        assert!(note.exists());
        let err = set_aside(&lib.ctx, &text(&a), &text(&a.join("gone.flac"))).unwrap_err();
        assert!(err.contains("no existe"), "{err}");
        assert!(
            !a.join(library::ASIDE_DIR).exists(),
            "no folder is created for nothing"
        );
    }

    #[test]
    fn free_names_handle_files_without_extension() {
        let lib = Lib::new();
        let dir = lib.folder("names");
        assert_eq!(reserve_free_name(&dir, "x").unwrap(), dir.join("x"));
        assert_eq!(reserve_free_name(&dir, "x").unwrap(), dir.join("x (2)"));
        assert_eq!(
            reserve_free_name(&dir, "a.b.flac").unwrap(),
            dir.join("a.b.flac")
        );
        assert_eq!(
            reserve_free_name(&dir, "a.b.flac").unwrap(),
            dir.join("a.b (2).flac")
        );
    }

    // ------------------------------------------------------------ add track

    #[test]
    fn add_track_copies_tags_and_names_the_file() {
        let lib = Lib::new();
        let a = lib.folder("A");
        track(&a, "01. a.flac", "Aaa", "A", "1");
        let source = lib.base.join("download.flac");
        let source_bytes = flac_with(&[("TITLE", "wrong"), ("ENCODER", "x")], None);
        std::fs::write(&source, &source_bytes).unwrap();
        let set = set_of(&[
            ("title", "Last Nite: Live?"),
            ("TRACKNUMBER", "13/14"),
            ("ARTIST", "Aaa"),
            ("ALBUM", "A"),
        ]);
        let index = add_track(&lib.ctx, &text(&a), &text(&source), &set).unwrap();
        let target = a.join("13. Last Nite_ Live_.flac");
        let meta = flac::read_file(&target).unwrap();
        assert_eq!(meta.tag("TITLE"), Some("Last Nite: Live?"));
        assert_eq!(meta.tag("TRACKNUMBER"), Some("13/14"));
        assert_eq!(meta.tag("ENCODER"), Some("x"), "tags not mentioned stay");
        assert!(
            flac::same_audio(&source, &target).unwrap(),
            "the audio is the same"
        );
        assert_eq!(
            std::fs::read(&source).unwrap(),
            source_bytes,
            "the source stays intact"
        );
        assert_eq!(index.albums[0].tracks.len(), 2);
        assert_eq!(index.albums[0].tracks[1].track_number, Some(13));
        assert_eq!(names_in(&a).len(), 2, "no temporary file remains");
    }

    #[test]
    fn add_track_never_overwrites() {
        let lib = Lib::new();
        let a = lib.folder("A");
        let existing = a.join("07. Song.flac");
        std::fs::write(&existing, b"mine").unwrap();
        let source = lib.base.join("s.flac");
        std::fs::write(&source, flac_with(&[], None)).unwrap();
        let err = add_track(
            &lib.ctx,
            &text(&a),
            &text(&source),
            &set_of(&[("TITLE", "Song"), ("TRACKNUMBER", "7")]),
        )
        .unwrap_err();
        assert!(err.contains("no se sobrescribe"), "{err}");
        assert_eq!(std::fs::read(&existing).unwrap(), b"mine");
        assert_eq!(names_in(&a), vec!["07. Song.flac"]);
    }

    #[test]
    fn add_track_rejects_what_is_not_a_flac_and_incomplete_tags() {
        let lib = Lib::new();
        let a = lib.folder("A");
        let bad = lib.base.join("fake.flac");
        std::fs::write(&bad, b"RIFF....").unwrap();
        let set = set_of(&[("TITLE", "Song"), ("TRACKNUMBER", "1")]);
        assert!(add_track(&lib.ctx, &text(&a), &text(&bad), &set)
            .unwrap_err()
            .contains("no sirve"));
        assert!(add_track(
            &lib.ctx,
            &text(&a),
            &text(&lib.base.join("gone.flac")),
            &set
        )
        .is_err());
        let good = lib.base.join("good.flac");
        std::fs::write(&good, flac_with(&[], None)).unwrap();
        assert!(add_track(
            &lib.ctx,
            &text(&a),
            &text(&good),
            &set_of(&[("TITLE", "x")])
        )
        .unwrap_err()
        .contains("TRACKNUMBER"));
        assert!(add_track(
            &lib.ctx,
            &text(&a),
            &text(&good),
            &set_of(&[("TRACKNUMBER", "1")])
        )
        .unwrap_err()
        .contains("TITLE"));
        assert!(add_track(
            &lib.ctx,
            &text(&a),
            &text(&good),
            &set_of(&[("TITLE", "   "), ("TRACKNUMBER", "1")])
        )
        .is_err());
        assert!(add_track(
            &lib.ctx,
            &text(&a),
            &text(&good),
            &set_of(&[("TITLE", "..."), ("TRACKNUMBER", "1")])
        )
        .is_err());
        // A bad tag name fails while writing, and the temporary file goes away.
        assert!(add_track(
            &lib.ctx,
            &text(&a),
            &text(&good),
            &set_of(&[("TITLE", "x"), ("TRACKNUMBER", "1"), ("A=B", "y")])
        )
        .is_err());
        assert!(
            add_track(&lib.ctx, &text(&lib.root.join("nope")), &text(&good), &set)
                .unwrap_err()
                .contains("no existe")
        );
        assert!(names_in(&a).is_empty(), "{:?}", names_in(&a));
    }

    #[test]
    fn add_track_from_a_read_only_source_still_works() {
        let lib = Lib::new();
        let a = lib.folder("A");
        let source = lib.base.join("ro.flac");
        std::fs::write(&source, flac_with(&[], None)).unwrap();
        let mut perms = std::fs::metadata(&source).unwrap().permissions();
        perms.set_readonly(true);
        std::fs::set_permissions(&source, perms.clone()).unwrap();
        add_track(
            &lib.ctx,
            &text(&a),
            &text(&source),
            &set_of(&[("TITLE", "Song"), ("TRACKNUMBER", "2")]),
        )
        .unwrap();
        let target = a.join("02. Song.flac");
        assert!(!std::fs::metadata(&target).unwrap().permissions().readonly());
        #[allow(clippy::permissions_set_readonly_false)]
        perms.set_readonly(false);
        std::fs::set_permissions(&source, perms).unwrap();
    }

    #[test]
    fn titles_become_valid_windows_file_names() {
        assert_eq!(sanitize_title("Plain Song"), "Plain Song");
        assert_eq!(
            sanitize_title(r#"a<b>c:d"e/f\g|h?i*j"#),
            "a_b_c_d_e_f_g_h_i_j"
        );
        assert_eq!(sanitize_title("tab\there"), "tab_here");
        assert_eq!(sanitize_title("  Trailing dots...  "), "Trailing dots");
        assert_eq!(sanitize_title("Ñandú, señor"), "Ñandú, señor");
        assert_eq!(sanitize_title("..."), "");
        assert_eq!(
            sanitize_title(&"x".repeat(500)).chars().count(),
            MAX_TITLE_CHARS
        );
        assert_eq!(
            track_file_name(&set_of(&[("TITLE", "S"), ("TRACKNUMBER", "3")])).unwrap(),
            "03. S.flac"
        );
        assert_eq!(
            track_file_name(&set_of(&[("Title", "S"), ("tracknumber", "103")])).unwrap(),
            "103. S.flac"
        );
    }

    // ------------------------------------------------------------ split

    #[test]
    fn engine_lines_are_interpreted() {
        assert_eq!(
            interpret_split_line(r#"{"ev":"split-progress","percent":42.5,"text":"Pista 3"}"#),
            SplitLine::Progress(SplitProgress {
                percent: 42.5,
                text: "Pista 3".into()
            })
        );
        assert_eq!(
            interpret_split_line(r#"{"ev":"split-progress","percent":140}"#),
            SplitLine::Progress(SplitProgress {
                percent: 100.0,
                text: String::new()
            })
        );
        assert_eq!(
            interpret_split_line(r#"{"ev":"split-progress","percent":-3,"text":"x"}"#),
            SplitLine::Progress(SplitProgress {
                percent: 0.0,
                text: "x".into()
            })
        );
        assert_eq!(
            interpret_split_line(r#"{"ev":"split-progress","text":"x"}"#),
            SplitLine::Other
        );
        assert_eq!(
            interpret_split_line(
                r#"{"ev":"split-done","tracks":12,"keepDir":"k","cuePath":"c","pcmVerified":true}"#
            ),
            SplitLine::Done
        );
        assert_eq!(
            interpret_split_line(r#"{"ev":"error","text":"Imagen truncada"}"#),
            SplitLine::Error("Imagen truncada".into())
        );
        assert_eq!(
            interpret_split_line(r#"{"ev":"stopped"}"#),
            SplitLine::Stopped
        );
        assert_eq!(interpret_split_line("CUETools 2.2.6"), SplitLine::Other);
        assert_eq!(interpret_split_line("   "), SplitLine::Other);
        assert_eq!(
            interpret_split_line(r#"{"ev":"read","position":1}"#),
            SplitLine::Other
        );
    }

    #[test]
    fn split_command_line_follows_the_contract() {
        let cue = Path::new(r"C:\M\a b.cue");
        let base = vec![
            "split".to_string(),
            "--cue".to_string(),
            r"C:\M\a b.cue".to_string(),
        ];
        assert_eq!(split_args(cue, None, true), base);
        assert_eq!(
            split_args(cue, Some("  "), true),
            base,
            "a blank template is no template"
        );
        let mut with_cover_off = base.clone();
        with_cover_off.push("--no-cover".to_string());
        assert_eq!(split_args(cue, None, false), with_cover_off);
        let mut full = base.clone();
        full.extend([
            "--track-template".to_string(),
            "%tracknumber%. %title%".to_string(),
            "--no-cover".to_string(),
        ]);
        assert_eq!(split_args(cue, Some("%tracknumber%. %title%"), false), full);
    }

    #[test]
    fn split_outcome_requires_a_clean_announced_finish() {
        assert_eq!(split_outcome(true, false, None, "", Some(0)), Ok(()));
        // A recovered error followed by a clean finish is a success.
        assert_eq!(
            split_outcome(true, false, Some("transitorio".into()), "", Some(0)),
            Ok(())
        );
        // The engine's text wins over anything else.
        assert_eq!(
            split_outcome(
                false,
                false,
                Some("Imagen truncada".into()),
                "ruido",
                Some(1)
            ),
            Err("Imagen truncada".into())
        );
        assert_eq!(
            split_outcome(false, true, None, "", Some(0)).unwrap_err(),
            "La separación se canceló."
        );
        assert_eq!(
            split_outcome(false, false, None, "  falla nativa  ", Some(3)).unwrap_err(),
            "falla nativa"
        );
        // Exit 0 without split-done is not a success: nothing says the swap happened.
        assert!(split_outcome(false, false, None, "", Some(0))
            .unwrap_err()
            .contains("Some(0)"));
        // Neither is split-done with a failing exit code.
        assert!(split_outcome(true, false, None, "", Some(2)).is_err());
        // A blank error text falls through to the next source.
        assert_eq!(
            split_outcome(false, false, Some("  ".into()), "stderr", Some(1)).unwrap_err(),
            "stderr"
        );
    }

    #[test]
    fn stop_is_a_full_line() {
        let mut out = Vec::new();
        send_stop(&mut out).unwrap();
        assert_eq!(out, b"stop\n");
    }

    #[test]
    fn split_paths_validate_the_cue() {
        let lib = Lib::new();
        let a = lib.folder("A");
        let cue = a.join("x.cue");
        std::fs::write(&cue, "x").unwrap();
        assert_eq!(
            split_paths(&lib.ctx, &text(&cue)).unwrap(),
            (cue.clone(), a.clone())
        );
        assert!(split_paths(&lib.ctx, &text(&a.join("gone.cue"))).is_err());
        let not_cue = a.join("x.txt");
        std::fs::write(&not_cue, "x").unwrap();
        assert!(split_paths(&lib.ctx, &text(&not_cue)).is_err());
    }

    /// The real process plumbing, with a batch file in the place of the engine.
    #[cfg(windows)]
    mod fake_engine {
        use super::*;
        use std::sync::mpsc;
        use std::time::Duration;

        /// Far longer than any of these scripts needs. A hang must fail the test,
        /// not freeze the suite.
        const WATCHDOG: Duration = Duration::from_secs(60);

        fn script(lib: &Lib, name: &str, lines: &[&str]) -> Command {
            let path = lib.base.join(name);
            std::fs::create_dir_all(&lib.base).unwrap();
            std::fs::write(&path, format!("@echo off\r\n{}\r\n", lines.join("\r\n"))).unwrap();
            let mut cmd = Command::new("cmd");
            cmd.args(["/C", &text(&path)]);
            cmd
        }

        #[test]
        fn a_successful_run_reports_progress_and_frees_the_slot() {
            let lib = Lib::new();
            let runner = SplitRunner::default();
            let cmd = script(
                &lib,
                "ok.cmd",
                &[
                    r#"echo {"ev":"split-progress","percent":10,"text":"a"}"#,
                    "echo ruido sin formato",
                    r#"echo {"ev":"split-progress","percent":90,"text":"b"}"#,
                    r#"echo {"ev":"split-done","tracks":2,"keepDir":"k","cuePath":"c","pcmVerified":true}"#,
                    "exit /b 0",
                ],
            );
            let mut seen = Vec::new();
            runner.run(cmd, |p| seen.push(p)).unwrap();
            assert_eq!(
                seen,
                vec![
                    SplitProgress {
                        percent: 10.0,
                        text: "a".into()
                    },
                    SplitProgress {
                        percent: 90.0,
                        text: "b".into()
                    }
                ]
            );
            // The slot is free again: another run starts.
            let again = script(
                &lib,
                "ok2.cmd",
                &[r#"echo {"ev":"split-done"}"#, "exit /b 0"],
            );
            runner.run(again, |_| {}).unwrap();
        }

        #[test]
        fn a_failing_engine_returns_its_text_and_frees_the_slot() {
            let lib = Lib::new();
            let runner = SplitRunner::default();
            let cmd = script(
                &lib,
                "bad.cmd",
                &[
                    r#"echo {"ev":"error","text":"Imagen truncada"}"#,
                    "exit /b 1",
                ],
            );
            assert_eq!(runner.run(cmd, |_| {}), Err("Imagen truncada".to_string()));
            let cmd = script(&lib, "stderr.cmd", &["echo falla nativa 1>&2", "exit /b 3"]);
            assert_eq!(runner.run(cmd, |_| {}), Err("falla nativa".to_string()));
            let cmd = script(
                &lib,
                "ok.cmd",
                &[r#"echo {"ev":"split-done"}"#, "exit /b 0"],
            );
            runner.run(cmd, |_| {}).unwrap();
        }

        #[test]
        fn an_engine_that_cannot_start_is_an_error_and_keeps_the_slot_free() {
            let lib = Lib::new();
            let runner = SplitRunner::default();
            let err = runner
                .run(Command::new(lib.base.join("no-existe.exe")), |_| {})
                .unwrap_err();
            assert!(err.contains("No se pudo lanzar"), "{err}");
            let cmd = script(
                &lib,
                "ok.cmd",
                &[r#"echo {"ev":"split-done"}"#, "exit /b 0"],
            );
            runner.run(cmd, |_| {}).unwrap();
        }

        #[test]
        fn only_one_split_at_a_time_and_cancel_reaches_the_engine() {
            let lib = Lib::new();
            let runner = Arc::new(SplitRunner::default());
            // Waits for a line on stdin and says what it read.
            let cmd = script(
                &lib,
                "wait.cmd",
                &[
                    r#"echo {"ev":"split-progress","percent":1,"text":"esperando"}"#,
                    "set /p LINE=",
                    r#"if "%LINE%"=="stop" (echo {"ev":"stopped"}) else (echo {"ev":"error","text":"linea inesperada"})"#,
                    "exit /b 1",
                ],
            );
            let (started_tx, started_rx) = mpsc::channel();
            let (result_tx, result_rx) = mpsc::channel();
            {
                let runner = runner.clone();
                std::thread::spawn(move || {
                    let result = runner.run(cmd, |_| {
                        let _ = started_tx.send(());
                    });
                    let _ = result_tx.send(result);
                });
            }
            started_rx
                .recv_timeout(WATCHDOG)
                .expect("the fake engine started");

            let second = script(
                &lib,
                "second.cmd",
                &[r#"echo {"ev":"split-done"}"#, "exit /b 0"],
            );
            assert_eq!(
                runner.run(second, |_| {}),
                Err("Ya hay una separación en curso.".to_string())
            );

            runner.cancel();
            let result = result_rx
                .recv_timeout(WATCHDOG)
                .expect("the engine received the stop");
            assert_eq!(result, Err("La separación se canceló.".to_string()));

            // With nothing running, cancel does nothing and does not complain.
            runner.cancel();
        }

        #[test]
        fn noisy_stderr_does_not_block_the_engine() {
            let lib = Lib::new();
            let runner = SplitRunner::default();
            // Far more than any pipe buffer, on stderr, before the final event.
            let cmd = script(&lib, "noisy.cmd", &[
                "for /L %%i in (1,1,4000) do echo ruido ruido ruido ruido ruido ruido ruido ruido ruido ruido ruido ruido ruido 1>&2",
                r#"echo {"ev":"split-done"}"#,
                "exit /b 0",
            ]);
            let (tx, rx) = mpsc::channel();
            std::thread::spawn(move || {
                let _ = tx.send(runner.run(cmd, |_| {}));
            });
            rx.recv_timeout(WATCHDOG)
                .expect("the engine must not block on stderr")
                .unwrap();
        }
    }

    // ------------------------------------------------------------ layout

    #[test]
    fn layout_round_trips_and_a_bad_file_reads_as_null() {
        let lib = Lib::new();
        let path = lib.base.join("config").join("player-layout.json");
        assert_eq!(layout_load(&path), None, "missing");
        let value = serde_json::json!({ "main": { "x": 1, "y": 2 } });
        layout_save(&path, &value).unwrap();
        assert_eq!(layout_load(&path), Some(value));
        assert_eq!(
            names_in(path.parent().unwrap()),
            vec!["player-layout.json"],
            "no temporary file remains"
        );
        std::fs::write(&path, "{not json").unwrap();
        assert_eq!(layout_load(&path), None, "invalid JSON");
    }

    #[test]
    fn a_session_round_trips_and_one_over_the_limit_leaves_the_old_one() {
        let lib = Lib::new();
        let path = lib.base.join("config").join("player-session.json");
        let old = serde_json::json!({ "version": 1, "paths": ["C:\\a.flac"] });
        session_save(&path, &old).unwrap();
        assert_eq!(layout_load(&path), Some(old.clone()));
        let huge = serde_json::Value::String("x".repeat(MAX_SESSION_BYTES));
        assert!(session_save(&path, &huge).is_err());
        assert_eq!(layout_load(&path), Some(old));
    }

    #[test]
    fn layout_over_the_limit_is_rejected_and_the_old_one_stays() {
        let lib = Lib::new();
        let path = lib.base.join("player-layout.json");
        let old = serde_json::json!({ "old": true });
        layout_save(&path, &old).unwrap();
        // A JSON string adds its two quotes.
        let at_limit = serde_json::Value::String("x".repeat(MAX_LAYOUT_BYTES - 2));
        layout_save(&path, &at_limit).unwrap();
        assert_eq!(layout_load(&path), Some(at_limit));
        let over = serde_json::Value::String("x".repeat(MAX_LAYOUT_BYTES - 1));
        let err = layout_save(&path, &over).unwrap_err();
        assert!(err.contains("64 KiB"), "{err}");
        assert!(
            matches!(layout_load(&path), Some(serde_json::Value::String(s)) if s.len() == MAX_LAYOUT_BYTES - 2)
        );
    }

    // ------------------------------------------------------------ JSON contract

    #[test]
    fn the_edit_deserializes_from_the_contract_shape() {
        let edit: AlbumEdit = serde_json::from_str(
            r#"{"folder":"C:\\M\\A",
                "tracks":[{"path":"C:\\M\\A\\1.flac","set":{"TITLE":"x"},"remove":["GENRE"]}],
                "cover":{"kind":"staged"},
                "writeFolderImage":true}"#,
        )
        .unwrap();
        assert_eq!(edit.cover, Some(CoverSource::Staged));
        assert!(edit.write_folder_image);
        assert_eq!(edit.tracks[0].set["TITLE"], "x");
        assert_eq!(edit.tracks[0].remove, vec!["GENRE"]);

        let none: AlbumEdit = serde_json::from_str(
            r#"{"folder":"f","tracks":[],"cover":null,"writeFolderImage":false}"#,
        )
        .unwrap();
        assert_eq!(none.cover, None);
    }

    #[test]
    fn results_serialize_in_camel_case_like_the_contract() {
        let inspection = serde_json::to_value(AlbumInspection {
            folder: "f".into(),
            cue: Some(CueInfo {
                file_name: "a.cue".into(),
                text: "t".into(),
            }),
            flacs: vec![FlacInspection {
                path: "p".into(),
                size_bytes: 7,
                declared_seconds: 1.5,
                audio_end_seconds: None,
                md5_unset: true,
            }],
        })
        .unwrap();
        assert_eq!(
            inspection,
            serde_json::json!({
                "folder": "f",
                "cue": { "fileName": "a.cue", "text": "t" },
                "flacs": [{ "path": "p", "sizeBytes": 7, "declaredSeconds": 1.5, "audioEndSeconds": null, "md5Unset": true }]
            })
        );
        let result = serde_json::to_value(AlbumApplyResult {
            index: library::empty_index(),
            written: 1,
            failed: vec![FailedFile {
                path: "p".into(),
                error: "e".into(),
            }],
        })
        .unwrap();
        assert_eq!(result["written"], 1);
        assert_eq!(result["failed"][0]["error"], "e");
        assert!(result["index"]["scannedAt"].is_string());
        assert_eq!(
            serde_json::to_value(StagedCover {
                mime: "image/png".into(),
                bytes: 3
            })
            .unwrap(),
            serde_json::json!({ "mime": "image/png", "bytes": 3 })
        );
        assert_eq!(
            serde_json::to_value(SplitProgress {
                percent: 5.0,
                text: "t".into()
            })
            .unwrap(),
            serde_json::json!({ "percent": 5.0, "text": "t" })
        );
    }
}
