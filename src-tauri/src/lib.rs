//! Rayao shell: launches the C# engine (RayaoEngine.exe, built on the
//! CUETools libraries) and relays its JSON-lines protocol to the React UI.
//!
//! The Rust side deliberately knows nothing about CDs. It resolves the engine
//! path, runs one-shot commands (drives, lookup), streams the long-running
//! ones (rip, repair) as Tauri events, forwards stop/pause over stdin, and
//! persists user settings.

#![warn(clippy::undocumented_unsafe_blocks)]

pub mod album;
pub mod dialogs;
pub mod eq_profiles;
pub mod flac;
pub mod library;
pub mod lyrics_cache;
pub mod md5;
pub mod paths;
pub mod playlists;
pub mod skins;
pub mod taskbar;
pub mod window_state;
pub mod zipcheck;

use library::{EmbeddedLyrics, LibraryIndex, ScanProgress};
use lyrics_cache::LyricsCache;
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter, Manager, State};

pub const ENGINE_EVENT: &str = "rayao://engine";
pub const ENGINE_EXIT_EVENT: &str = "rayao://engine-exit";
pub const SPLIT_EVENT: &str = "rayao://split";

#[derive(Debug, thiserror::Error)]
pub enum AppError {
    #[error("{0}")]
    Msg(String),
    #[error("io: {0}")]
    Io(#[from] std::io::Error),
    #[error("json: {0}")]
    Json(#[from] serde_json::Error),
}

impl Serialize for AppError {
    fn serialize<S: serde::Serializer>(&self, s: S) -> std::result::Result<S::Ok, S::Error> {
        s.serialize_str(&self.to_string())
    }
}

type Result<T> = std::result::Result<T, AppError>;

pub struct AppState {
    engine_dir: PathBuf,
    settings_path: PathBuf,
    active: Mutex<Option<ActiveJob>>,
    /// Player library: saved roots, cached index, cover cache and lyrics cache.
    library: LibraryPaths,
    lyrics: Mutex<LyricsCache>,
    /// A debounced save of the lyrics cache is already scheduled.
    lyrics_save_pending: AtomicBool,
    /// Folders currently opened in the asset:// scope, so removing a library
    /// root can revoke exactly what was granted (the scope has no listing API).
    allowed_roots: Mutex<BTreeSet<String>>,
    /// Installed Winamp skins (ADR-0008).
    skins: skins::SkinStore,
    /// The one split that may run; independent of the rip's slot in `active`.
    split: Arc<album::SplitRunner>,
    /// Serializes the read-modify-write of the saved library index.
    index_lock: Arc<Mutex<()>>,
}

#[derive(Debug, Clone)]
pub struct LibraryPaths {
    /// `<app config>/library.json`: the folders the user chose.
    roots_file: PathBuf,
    /// `<app local data>/library-index.json`: last scan result.
    index_file: PathBuf,
    /// `<app local data>/covers/`: one image per album.
    covers_dir: PathBuf,
    /// `<app local data>/lyrics-cache.json`.
    lyrics_file: PathBuf,
    /// `<app local data>/covers-staged/`: the image waiting for an album edit.
    staged_dir: PathBuf,
    /// `<app config>/player-layout.json`: the Winamp windows.
    layout_file: PathBuf,
    /// `<app config>/player-session.json`: what was playing.
    session_file: PathBuf,
}

pub const LIBRARY_PROGRESS_EVENT: &str = "rayao://library-progress";

/// The streaming engine process currently running (rip or repair).
struct ActiveJob {
    /// Distinguishes this job from a later one that may replace it in the
    /// slot, so a finishing reader thread never takes somebody else's job.
    id: u64,
    child: Child,
    stdin: ChildStdin,
}

static NEXT_JOB_ID: AtomicU64 = AtomicU64::new(1);

// ------------------------------------------------------------ engine path

/// Dev location of the engine: `<repo>/engine/bin/Release`, derived from the
/// crate's manifest directory (`<repo>/src-tauri`).
///
/// Made absolute with `std::path::absolute`, which on Windows resolves `..`
/// lexically (GetFullPathNameW) and never produces a `\\?\C:\...` verbatim
/// path. `canonicalize()` would: that prefix is unreadable in the UI and does
/// not match the entry Defender needs in its allow list.
fn dev_engine_dir(manifest_dir: &Path) -> PathBuf {
    let joined = manifest_dir
        .join("..")
        .join("engine")
        .join("bin")
        .join("Release");
    std::path::absolute(&joined).unwrap_or(joined)
}

/// Dev: `<repo>/engine/bin/Release`. Bundled: `<resources>/engine`.
fn resolve_engine_dir(app: &AppHandle) -> PathBuf {
    let dev = dev_engine_dir(Path::new(env!("CARGO_MANIFEST_DIR")));
    if dev.join("RayaoEngine.exe").exists() {
        return dev;
    }
    if let Ok(res) = app.path().resource_dir() {
        let bundled = res.join("engine");
        if bundled.join("RayaoEngine.exe").exists() {
            return bundled;
        }
    }
    dev
}

fn engine_exe(engine_dir: &Path) -> Result<PathBuf> {
    let exe = engine_dir.join("RayaoEngine.exe");
    if !exe.exists() {
        return Err(AppError::Msg(format!(
            "No encuentro el motor en {}. Compílalo con `pnpm engine`.",
            exe.display()
        )));
    }
    Ok(exe)
}

fn base_command(exe: &Path) -> Command {
    let mut cmd = Command::new(exe);
    cmd.current_dir(exe.parent().unwrap_or(Path::new(".")));
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd
}

/// Runs a one-shot engine command to completion and returns the last
/// `result` line as JSON. Blocking: callers run it on a blocking thread.
fn run_oneshot(engine_dir: &Path, args: &[String]) -> Result<serde_json::Value> {
    let exe = engine_exe(engine_dir)?;
    let output = base_command(&exe)
        .args(args)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .stdin(Stdio::null())
        .output()?;
    parse_oneshot(
        &String::from_utf8_lossy(&output.stdout),
        &String::from_utf8_lossy(&output.stderr),
        output.status.code(),
    )
}

/// Same as `run_oneshot`, off the async runtime so a ten-second lookup never
/// freezes the UI thread pool.
async fn run_oneshot_blocking(engine_dir: PathBuf, args: Vec<String>) -> Result<serde_json::Value> {
    tauri::async_runtime::spawn_blocking(move || run_oneshot(&engine_dir, &args))
        .await
        .map_err(|e| AppError::Msg(format!("El motor no pudo ejecutarse: {e}")))?
}

/// Pure part of `run_oneshot`: picks the last `result` line out of the
/// engine's JSON-lines output, or turns its `error` line / stderr / exit code
/// into an `AppError`. Kept separate so it can be unit-tested without a drive.
fn parse_oneshot(stdout: &str, stderr: &str, code: Option<i32>) -> Result<serde_json::Value> {
    let mut result: Option<serde_json::Value> = None;
    let mut error: Option<String> = None;
    for line in stdout.lines() {
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        if let Ok(v) = serde_json::from_str::<serde_json::Value>(line) {
            match v.get("ev").and_then(|e| e.as_str()) {
                Some("result") => result = Some(v),
                Some("error") => {
                    error = v
                        .get("text")
                        .and_then(|t| t.as_str())
                        .map(|s| s.to_string())
                }
                _ => {}
            }
        }
    }
    if let Some(v) = result {
        return Ok(v);
    }
    Err(AppError::Msg(error.unwrap_or_else(|| {
        if stderr.trim().is_empty() {
            format!("El motor terminó sin resultado (código {:?}).", code)
        } else {
            stderr.trim().to_string()
        }
    })))
}

/// Turns one line of engine stdout into the event payload the UI receives.
/// Non-JSON lines are wrapped so nothing the engine prints is ever lost.
fn parse_event_line(line: &str) -> Option<serde_json::Value> {
    let line = line.trim();
    if line.is_empty() {
        return None;
    }
    Some(
        serde_json::from_str::<serde_json::Value>(line)
            .unwrap_or_else(|_| serde_json::json!({ "ev": "raw", "text": line })),
    )
}

/// Error shown when a control command could not be written to the engine.
/// A closed pipe on an engine that already exited is not a bug to surface
/// as "io: broken pipe"; it means there is nothing left to control.
fn control_write_error(engine_exited: bool, err: std::io::Error) -> AppError {
    if engine_exited {
        AppError::Msg("El motor ya terminó.".into())
    } else {
        AppError::Io(err)
    }
}

/// Whether the reader thread that owns job `mine` may take the slot: only if
/// the slot still holds that very job (a later job may have replaced it).
fn owns_slot(slot_id: Option<u64>, mine: u64) -> bool {
    slot_id == Some(mine)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn oneshot_returns_last_result_line() {
        let out = "{\"ev\":\"status\",\"text\":\"leyendo\"}\n{\"ev\":\"result\",\"n\":1}\n{\"ev\":\"result\",\"n\":2}\n";
        let v = parse_oneshot(out, "", Some(0)).unwrap();
        assert_eq!(v["ev"], "result");
        assert_eq!(v["n"], 2, "the last result line must win");
    }

    #[test]
    fn oneshot_result_beats_earlier_error() {
        // An engine that recovers and still prints a result is a success.
        let out = "{\"ev\":\"error\",\"text\":\"transitorio\"}\n{\"ev\":\"result\",\"ok\":true}\n";
        assert!(parse_oneshot(out, "", Some(0)).is_ok());
    }

    #[test]
    fn oneshot_prefers_engine_error_text() {
        let out = "{\"ev\":\"error\",\"text\":\"El disco no tiene pistas de audio.\"}\n";
        let err = parse_oneshot(out, "ruido", Some(1)).unwrap_err();
        assert_eq!(err.to_string(), "El disco no tiene pistas de audio.");
    }

    #[test]
    fn oneshot_falls_back_to_stderr_then_exit_code() {
        let err = parse_oneshot("", "  falla nativa  ", Some(3)).unwrap_err();
        assert_eq!(err.to_string(), "falla nativa");
        let err = parse_oneshot("", "", Some(3)).unwrap_err();
        assert!(err.to_string().contains("Some(3)"));
    }

    #[test]
    fn oneshot_ignores_garbage_lines() {
        let out = "CUERipper v2.2.6\n{not json}\n{\"ev\":\"result\",\"ok\":true}\n";
        let v = parse_oneshot(out, "", Some(0)).unwrap();
        assert_eq!(v["ok"], true);
    }

    #[test]
    fn trim_log_keeps_the_newest_half_on_a_line_boundary() {
        let text = "linea 1\nlinea 2\nlinea 3\nlinea 4\n";
        let kept = trim_log(text);
        assert!(kept.len() <= text.len() / 2 + 8);
        assert!(kept.starts_with("linea "), "must start at a line: {kept:?}");
        assert!(kept.ends_with("linea 4\n"));
        assert_eq!(trim_log("sin salto de linea"), "");
    }

    #[test]
    fn log_entries_are_capped_on_a_char_boundary() {
        let exact = "a".repeat(FRONTEND_LOG_ENTRY_MAX);
        assert_eq!(cap_log_entry(&exact), exact, "at the cap nothing is cut");
        let over = "a".repeat(FRONTEND_LOG_ENTRY_MAX * 3);
        let capped = cap_log_entry(&over);
        assert!(capped.len() < over.len());
        assert!(
            capped.len() <= FRONTEND_LOG_ENTRY_MAX + 64,
            "{}",
            capped.len()
        );
        assert!(capped.ends_with("[truncated]"));
        // A multi-byte character straddling the limit must not be split.
        let wide = "é".repeat(FRONTEND_LOG_ENTRY_MAX);
        let capped = cap_log_entry(&wide);
        assert!(capped.len() <= FRONTEND_LOG_ENTRY_MAX + 64);
        assert!(capped.starts_with('é'));
    }

    #[test]
    fn the_output_folder_cannot_be_a_drive_a_profile_or_a_system_folder() {
        for bad in [r"C:\", r"C:\Windows", r"C:\Windows\System32"] {
            let doc = serde_json::json!({ "outDir": bad });
            assert!(settings_text(&doc).is_err(), "{bad}");
            assert!(check_out_dir(&doc).is_err(), "{bad}");
        }
        if let Some(home) = dirs::home_dir() {
            let doc = serde_json::json!({ "outDir": home.to_string_lossy() });
            assert!(settings_text(&doc).is_err());
            let music = serde_json::json!({ "outDir": home.join("Music").to_string_lossy() });
            assert!(settings_text(&music).is_ok());
        }
        // An empty folder means "use the default" and a document without one is fine.
        assert!(settings_text(&serde_json::json!({ "outDir": "" })).is_ok());
        assert!(settings_text(&serde_json::json!({ "other": 1 })).is_ok());
    }

    #[test]
    fn bad_templates_are_not_stored_or_started_and_the_defaults_are_fine() {
        let defaults = serde_json::json!({
            "outDir": "",
            "folderTemplate": "%artist%\\[%year% - ]%album%[ '('disc %discnumberandname%')'][ '('%unique%')']\\%artist% - %album%",
            "trackTemplate": "%tracknumber%. %title%",
        });
        assert!(settings_text(&defaults).is_ok());
        assert!(check_out_dir(&defaults).is_ok());
        for (key, bad) in [
            ("folderTemplate", r"C:\Windows\%album%"),
            ("folderTemplate", r"\Windows\x"),
            ("folderTemplate", r"%artist%\..\..\x"),
            ("trackTemplate", r"..\..\evil"),
            ("trackTemplate", "/abs/%title%"),
            ("trackTemplate", "%title%:stream"),
        ] {
            let doc = serde_json::json!({ key: bad });
            assert!(settings_text(&doc).is_err(), "{key} {bad}");
            assert!(check_out_dir(&doc).is_err(), "{key} {bad}");
        }
    }

    #[test]
    fn settings_over_one_mebibyte_are_refused() {
        let small = serde_json::json!({ "outDir": "C:\\Music" });
        assert!(settings_text(&small).is_ok());
        let filler = |n: usize| serde_json::json!({ "x": "a".repeat(n) });
        // The pretty-printed wrapper adds a few bytes: probe both sides of the limit.
        assert!(settings_text(&filler(SETTINGS_MAX_BYTES - 64)).is_ok());
        let err = settings_text(&filler(SETTINGS_MAX_BYTES)).unwrap_err();
        assert!(err.to_string().contains("demasiado grande"), "{err}");
    }

    #[test]
    fn event_line_wraps_non_json() {
        let v = parse_event_line("  Progress 12%  ").unwrap();
        assert_eq!(v["ev"], "raw");
        assert_eq!(v["text"], "Progress 12%");
        assert!(parse_event_line("   ").is_none());
        let v = parse_event_line("{\"ev\":\"read\",\"position\":10}").unwrap();
        assert_eq!(v["ev"], "read");
    }

    #[test]
    fn dev_engine_dir_is_plain_absolute_without_dotdot() {
        let dir = dev_engine_dir(Path::new(r"C:\repo\Rayao\src-tauri"));
        let text = dir.to_string_lossy().to_string();
        assert_eq!(dir, PathBuf::from(r"C:\repo\Rayao\engine\bin\Release"));
        assert!(!text.starts_with(r"\\?\"), "verbatim prefix leaked: {text}");
        assert!(!text.contains(".."), "unresolved parent component: {text}");
        assert!(dir.is_absolute());
    }

    #[test]
    fn dev_engine_dir_for_the_real_tree_is_not_verbatim() {
        // The manifest dir exists on disk, so a canonicalize() here would
        // succeed and leak the \\?\ prefix; absolute() must not.
        let dir = dev_engine_dir(Path::new(env!("CARGO_MANIFEST_DIR")));
        let text = dir.to_string_lossy().to_string();
        assert!(!text.starts_with(r"\\?\"), "verbatim prefix leaked: {text}");
        assert!(!text.contains(".."), "unresolved parent component: {text}");
        assert!(text.ends_with(r"engine\bin\Release"), "{text}");
    }

    #[test]
    fn control_error_names_a_finished_engine() {
        let broken = || std::io::Error::new(std::io::ErrorKind::BrokenPipe, "pipe");
        assert_eq!(
            control_write_error(true, broken()).to_string(),
            "El motor ya terminó."
        );
        assert_eq!(control_write_error(false, broken()).to_string(), "io: pipe");
    }

    #[test]
    fn reader_thread_only_takes_its_own_job() {
        assert!(owns_slot(Some(7), 7));
        assert!(!owns_slot(Some(8), 7), "a newer job must not be taken");
        assert!(!owns_slot(None, 7), "an empty slot must not be taken");
    }
}

// ------------------------------------------------------------ settings

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EngineInfo {
    pub engine_path: String,
    pub engine_present: bool,
    pub music_dir: String,
    pub settings_path: String,
}

/// Diagnostics log the frontend appends to (uncaught errors, CSP violations,
/// boundary catches): `<app local data>/frontend.log`, capped at 1 MiB by
/// keeping the newest half when it grows past that.
fn frontend_log_path(app: &AppHandle) -> Result<PathBuf> {
    let dir = app
        .path()
        .app_local_data_dir()
        .map_err(|e| AppError::Msg(e.to_string()))?;
    std::fs::create_dir_all(&dir)?;
    Ok(dir.join("frontend.log"))
}

const FRONTEND_LOG_MAX: u64 = 1024 * 1024;

#[tauri::command]
fn frontend_log(app: AppHandle, entry: String) -> Result<()> {
    let path = frontend_log_path(&app)?;
    if let Ok(meta) = std::fs::metadata(&path) {
        if meta.len() > FRONTEND_LOG_MAX {
            let text = std::fs::read_to_string(&path).unwrap_or_default();
            std::fs::write(&path, trim_log(&text))?;
        }
    }
    let mut file = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&path)?;
    file.write_all(cap_log_entry(&entry).as_bytes())?;
    file.write_all(b"\n")?;
    Ok(())
}

/// Longest diagnostics entry kept; a longer one is cut and marked.
const FRONTEND_LOG_ENTRY_MAX: usize = 16 * 1024;

/// The entry as it is written: at most `FRONTEND_LOG_ENTRY_MAX` bytes, cut on a
/// character boundary, with a marker when something was dropped.
fn cap_log_entry(entry: &str) -> String {
    if entry.len() <= FRONTEND_LOG_ENTRY_MAX {
        return entry.to_string();
    }
    let mut end = FRONTEND_LOG_ENTRY_MAX;
    while !entry.is_char_boundary(end) {
        end -= 1;
    }
    format!("{} ...[truncated]", &entry[..end])
}

/// What a rip request or the settings may name: the output folder must be an acceptable
/// folder (not a drive root, the profile or a system folder) and the folder and track
/// templates must stay relative to it. The engine checks the same; this is the shell's
/// own gate before anything is stored or started.
fn check_out_dir(document: &serde_json::Value) -> Result<()> {
    let text = |key: &str| document.get(key).and_then(|v| v.as_str());
    if let Some(dir) = text("outDir").filter(|d| !d.trim().is_empty()) {
        paths::check_user_folder(Path::new(dir.trim())).map_err(AppError::Msg)?;
    }
    for key in ["folderTemplate", "trackTemplate"] {
        if let Some(template) = text(key) {
            paths::check_template(key, template).map_err(AppError::Msg)?;
        }
    }
    Ok(())
}

/// Largest settings document the shell will write.
const SETTINGS_MAX_BYTES: usize = 1024 * 1024;

/// Serializes the settings for disk, refusing a document over the cap.
fn settings_text(settings: &serde_json::Value) -> Result<String> {
    check_out_dir(settings)?;
    let text = serde_json::to_string_pretty(settings)?;
    if text.len() > SETTINGS_MAX_BYTES {
        return Err(AppError::Msg(
            "La configuración es demasiado grande para guardarla.".into(),
        ));
    }
    Ok(text)
}

/// Keeps the newest half of a log, cutting at a line boundary so no entry is torn.
fn trim_log(text: &str) -> &str {
    let half = text.len() / 2;
    match text[half..].find('\n') {
        Some(i) => &text[half + i + 1..],
        None => "",
    }
}

#[tauri::command]
fn frontend_log_info(app: AppHandle) -> Result<String> {
    Ok(frontend_log_path(&app)?.to_string_lossy().to_string())
}

// ---------------------------------------------------------------- equalizer profiles (ADR-0009)

fn eq_profiles_path(app: &AppHandle) -> Result<PathBuf> {
    let dir = app
        .path()
        .app_local_data_dir()
        .map_err(|e| AppError::Msg(e.to_string()))?;
    Ok(dir.join("eq-profiles.json"))
}

#[tauri::command]
fn eq_profiles_get(app: AppHandle) -> Result<eq_profiles::EqProfiles> {
    eq_profiles::load(&eq_profiles_path(&app)?).map_err(AppError::Msg)
}

#[tauri::command]
fn eq_profiles_set(app: AppHandle, profiles: eq_profiles::EqProfiles) -> Result<()> {
    eq_profiles::save(&eq_profiles_path(&app)?, &profiles.normalized()).map_err(AppError::Msg)
}

/// A file the user picked in a native dialog, with its text.
#[derive(Debug, Serialize)]
pub struct PickedText {
    pub path: String,
    pub text: String,
}

const APO_FILTER: dialogs::Filter = dialogs::Filter {
    name: "Configuración APO",
    extensions: &["txt"],
};

const PLAYLIST_FILTER: dialogs::Filter = dialogs::Filter {
    name: "Lista M3U",
    extensions: &["m3u8", "m3u"],
};

/// Exports an Equalizer APO config. The save dialog opens here, in Rust, so the
/// webview never chooses where the file goes; the dialog asks before replacing a file.
/// Returns false when the user cancelled.
#[tauri::command]
async fn eq_export_apo(app: AppHandle, text: String) -> Result<bool> {
    let Some(chosen) =
        dialogs::pick_save(&app, "Exportar a Equalizer APO", "config.txt", APO_FILTER).await?
    else {
        return Ok(false);
    };
    let (target, renamed) = eq_profiles::apo_target(&chosen).map_err(AppError::Msg)?;
    eq_profiles::export_apo(&target, &text, !renamed).map_err(AppError::Msg)?;
    Ok(true)
}

/// Reads a `.txt` config from Equalizer APO or Peace (bounded to 1 MiB) from a file
/// the user picks in a native dialog.
#[tauri::command]
async fn eq_import_file(app: AppHandle) -> Result<Option<PickedText>> {
    let Some(path) =
        dialogs::pick_file(&app, "Configuración de Equalizer APO o Peace", APO_FILTER).await?
    else {
        return Ok(None);
    };
    let text = eq_profiles::read_import(&path).map_err(AppError::Msg)?;
    Ok(Some(PickedText {
        path: path.to_string_lossy().to_string(),
        text,
    }))
}

#[tauri::command]
fn engine_info(state: State<AppState>) -> EngineInfo {
    let exe = state.engine_dir.join("RayaoEngine.exe");
    EngineInfo {
        engine_present: exe.exists(),
        engine_path: exe.to_string_lossy().to_string(),
        music_dir: dirs::audio_dir()
            .unwrap_or_else(|| dirs::home_dir().unwrap_or_default().join("Music"))
            .to_string_lossy()
            .to_string(),
        settings_path: state.settings_path.to_string_lossy().to_string(),
    }
}

#[tauri::command]
fn load_settings(state: State<AppState>) -> Result<serde_json::Value> {
    match std::fs::read_to_string(&state.settings_path) {
        Ok(text) => Ok(serde_json::from_str(&text).unwrap_or(serde_json::Value::Null)),
        Err(_) => Ok(serde_json::Value::Null),
    }
}

#[tauri::command]
fn save_settings(state: State<AppState>, settings: serde_json::Value) -> Result<()> {
    if let Some(dir) = state.settings_path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    std::fs::write(&state.settings_path, settings_text(&settings)?)?;
    Ok(())
}

// ------------------------------------------------------------ player library

/// Roots the scan uses right now: the saved ones, or the defaults.
fn current_roots(state: &AppState) -> Vec<String> {
    let defaults = library::default_roots(
        dirs::audio_dir(),
        library::settings_out_dir(&state.settings_path),
    );
    safe_roots(library::load_roots(&state.library.roots_file, defaults))
}

/// What to open and what to revoke so the asset:// scope holds exactly
/// `wanted`. Comparison is exact on the normalized strings the roots use.
fn scope_diff(current: &BTreeSet<String>, wanted: &BTreeSet<String>) -> (Vec<String>, Vec<String>) {
    let allow = wanted.difference(current).cloned().collect();
    let forbid = current.difference(wanted).cloned().collect();
    (allow, forbid)
}

/// Makes the asset:// scope match the library roots (plus the cover cache,
/// which must always be reachable): folders the user removed are revoked, not
/// just no longer re-added.
fn sync_asset_roots(app: &AppHandle, state: &AppState, roots: &[String]) {
    let mut wanted: BTreeSet<String> = roots.iter().cloned().collect();
    wanted.insert(state.library.covers_dir.to_string_lossy().to_string());
    let scope = app.asset_protocol_scope();
    let mut current = state.allowed_roots.lock().unwrap();
    let (allow, forbid) = scope_diff(&current, &wanted);
    for root in forbid {
        match scope.forbid_directory(&root, true) {
            Ok(()) => {
                current.remove(&root);
            }
            Err(e) => eprintln!("asset scope: no se pudo revocar {root}: {e}"),
        }
    }
    for root in allow {
        match scope.allow_directory(&root, true) {
            Ok(()) => {
                current.insert(root);
            }
            Err(e) => eprintln!("asset scope: no se pudo permitir {root}: {e}"),
        }
    }
}

/// Whether two folder spellings name the same place (case, separators, trailing dots).
fn same_folder(a: &str, b: &str) -> bool {
    match (
        album::comparable(Path::new(a)),
        album::comparable(Path::new(b)),
    ) {
        (Some(x), Some(y)) => x == y,
        _ => false,
    }
}

/// The saved roots that are still acceptable: a root saved by an older version (a drive
/// root, the profile, a system folder) is ignored instead of exposed.
fn safe_roots(roots: Vec<String>) -> Vec<String> {
    roots
        .into_iter()
        .filter(|r| paths::check_user_folder(Path::new(r)).is_ok())
        .collect()
}

/// The new root list for `library_roots_set`: the webview may only keep or drop roots
/// that already exist; adding one goes through the folder picker in Rust.
fn roots_after_removal(requested: Vec<String>, current: &[String]) -> Result<Vec<String>> {
    let mut out: Vec<String> = Vec::new();
    for wanted in clean_roots(requested) {
        let Some(known) = current.iter().find(|c| same_folder(c, &wanted)) else {
            return Err(AppError::Msg(
                "Para agregar una carpeta usa el selector de carpetas de la biblioteca.".into(),
            ));
        };
        if !out.contains(known) {
            out.push(known.clone());
        }
    }
    Ok(out)
}

/// `current` plus the folder the user picked, after checking that it is allowed.
fn roots_with(current: &[String], chosen: &Path) -> Result<Vec<String>> {
    paths::check_user_folder(chosen).map_err(AppError::Msg)?;
    if !chosen.is_dir() {
        return Err(AppError::Msg(format!(
            "La carpeta no existe: {}",
            chosen.display()
        )));
    }
    let text = chosen
        .to_string_lossy()
        .trim_end_matches(['\\', '/'])
        .to_string();
    let mut out = current.to_vec();
    if !out.iter().any(|r| same_folder(r, &text)) {
        out.push(text);
    }
    Ok(out)
}

/// The `.cue` an engine repair may work on: an existing file with the `.cue` extension
/// inside one of `places` (library roots and the output folder), links followed.
fn repair_cue(cue: &str, places: &[String]) -> Result<PathBuf> {
    let file = album::ensure_within_roots(cue, places).map_err(AppError::Msg)?;
    let is_cue = file
        .extension()
        .is_some_and(|e| e.eq_ignore_ascii_case("cue"));
    if !is_cue || !file.is_file() {
        return Err(AppError::Msg(format!(
            "No es un archivo .cue válido: {cue}"
        )));
    }
    Ok(file)
}

/// A file or folder the UI may ask to see in the file manager: it must exist and lie
/// inside one of `places`.
fn reveal_target(path: &str, places: &[String]) -> Result<PathBuf> {
    let target = album::ensure_within_roots(path, places).map_err(AppError::Msg)?;
    if !target.exists() {
        return Err(AppError::Msg(format!("No existe: {path}")));
    }
    Ok(target)
}

/// Where the UI may point the shell at: the library roots and the rip output folder.
fn known_places(state: &AppState) -> Vec<String> {
    let mut places = current_roots(state);
    if let Some(out) = library::settings_out_dir(&state.settings_path) {
        let out = out.trim().trim_end_matches(['\\', '/']).to_string();
        let acceptable = !out.is_empty() && paths::check_user_folder(Path::new(&out)).is_ok();
        if acceptable && !places.iter().any(|p| same_folder(p, &out)) {
            places.push(out);
        }
    }
    places
}

/// Shows a file or folder of the library or the output folder in the file manager.
#[tauri::command]
fn reveal_path(app: AppHandle, state: State<AppState>, path: String) -> Result<()> {
    use tauri_plugin_opener::OpenerExt;
    let target = reveal_target(&path, &known_places(&state))?;
    app.opener()
        .reveal_item_in_dir(target)
        .map_err(|e| AppError::Msg(format!("No se pudo abrir el explorador: {e}")))
}

/// The rip output folder, chosen in a native dialog opened here. `None`: cancelled.
#[tauri::command]
async fn pick_output_folder(
    app: AppHandle,
    title: String,
    current: Option<String>,
) -> Result<Option<String>> {
    let start = dialogs::start_dir(current.as_deref());
    let Some(chosen) = dialogs::pick_folder(&app, &title, start).await? else {
        return Ok(None);
    };
    paths::check_user_folder(&chosen).map_err(AppError::Msg)?;
    Ok(Some(chosen.to_string_lossy().to_string()))
}

/// Normalizes user-provided roots: trims, drops trailing separators and
/// empties. Existence is checked separately so this stays pure.
fn clean_roots(roots: Vec<String>) -> Vec<String> {
    roots
        .into_iter()
        .map(|r| r.trim().trim_end_matches(['\\', '/']).to_string())
        .filter(|r| !r.is_empty())
        .collect()
}

#[tauri::command]
fn library_roots_get(state: State<AppState>) -> Vec<String> {
    current_roots(&state)
}

#[tauri::command]
fn library_roots_set(app: AppHandle, state: State<AppState>, roots: Vec<String>) -> Result<()> {
    // Only removal: a root that is not already in the library cannot be named here.
    let kept = roots_after_removal(roots, &current_roots(&state))?;
    library::save_roots(&state.library.roots_file, &kept)?;
    sync_asset_roots(&app, &state, &current_roots(&state));
    Ok(())
}

/// Adds a library folder chosen in a native dialog opened here. Returns the new list,
/// or `None` when the user cancelled.
#[tauri::command]
async fn library_root_add(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<Option<Vec<String>>> {
    let Some(chosen) = dialogs::pick_folder(&app, "Carpeta de música", None).await? else {
        return Ok(None);
    };
    let roots = roots_with(&current_roots(&state), &chosen)?;
    library::save_roots(&state.library.roots_file, &roots)?;
    sync_asset_roots(&app, &state, &current_roots(&state));
    Ok(Some(current_roots(&state)))
}

/// Opens a library folder in the file manager. Only a directory inside a library root
/// qualifies, so this cannot launch a file.
#[tauri::command]
fn open_album_folder(app: AppHandle, state: State<AppState>, folder: String) -> Result<()> {
    use tauri_plugin_opener::OpenerExt;
    let folder =
        album::ensure_openable_folder(&folder, &current_roots(&state)).map_err(AppError::Msg)?;
    app.opener()
        .open_path(folder.to_string_lossy(), None::<&str>)
        .map_err(|e| AppError::Msg(format!("No se pudo abrir la carpeta: {e}")))
}

#[tauri::command]
async fn library_scan(app: AppHandle, state: State<'_, AppState>) -> Result<LibraryIndex> {
    let roots = current_roots(&state);
    sync_asset_roots(&app, &state, &roots);
    let paths = state.library.clone();
    if roots.is_empty() {
        // Nothing to scan: an explicitly empty library is a valid state.
        let index = library::empty_index();
        library::save_index(&paths.index_file, &index)?;
        return Ok(index);
    }
    let emitter = app.clone();
    let ctx = album_ctx(&state);
    album_blocking(move || {
        album::scan_all(&ctx, |progress: ScanProgress| {
            let _ = emitter.emit(LIBRARY_PROGRESS_EVENT, progress);
        })
    })
    .await
}

#[tauri::command]
fn library_get(state: State<AppState>) -> Option<LibraryIndex> {
    library::load_index(&state.library.index_file)
}

#[tauri::command]
fn track_lyrics_embedded(state: State<AppState>, path: String) -> Result<Option<EmbeddedLyrics>> {
    let file = album::ensure_library_flac(&path, &current_roots(&state)).map_err(AppError::Msg)?;
    let meta = flac::read_file(&file).map_err(|e| AppError::Msg(e.to_string()))?;
    Ok(library::embedded_lyrics(&meta))
}

#[tauri::command]
fn lyrics_cache_get(state: State<AppState>, key: String) -> Option<String> {
    state
        .lyrics
        .lock()
        .unwrap()
        .get(&key)
        .map(|s| s.to_string())
}

/// How long writes to the lyrics cache are coalesced before hitting the disk.
const LYRICS_SAVE_DEBOUNCE: std::time::Duration = std::time::Duration::from_secs(2);

#[tauri::command]
fn lyrics_cache_set(
    app: AppHandle,
    state: State<AppState>,
    key: String,
    value: String,
) -> Result<()> {
    state
        .lyrics
        .lock()
        .unwrap()
        .try_set(key, value)
        .map_err(AppError::Msg)?;
    schedule_lyrics_save(app);
    Ok(())
}

/// Persists the cache at most once per debounce window, off the command
/// thread; `flush_lyrics_cache` covers app exit.
fn schedule_lyrics_save(app: AppHandle) {
    let state = app.state::<AppState>();
    if state
        .lyrics_save_pending
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return;
    }
    std::thread::spawn(move || {
        std::thread::sleep(LYRICS_SAVE_DEBOUNCE);
        let state = app.state::<AppState>();
        state.lyrics_save_pending.store(false, Ordering::SeqCst);
        flush_lyrics_cache(&state);
    });
}

fn flush_lyrics_cache(state: &AppState) {
    let mut cache = state.lyrics.lock().unwrap();
    if cache.is_dirty() {
        if let Err(e) = cache.save(&state.library.lyrics_file) {
            eprintln!("caché de letras: no se pudo guardar: {e}");
        }
    }
}

// ------------------------------------------------------------ skins (ADR-0008)

fn skin_err(e: skins::SkinError) -> AppError {
    AppError::Msg(e.to_string())
}

#[tauri::command]
fn skins_list(state: State<AppState>) -> Vec<skins::SkinInfo> {
    state.skins.list()
}

#[tauri::command]
fn skins_trash_list(state: State<AppState>) -> Vec<skins::SkinInfo> {
    state.skins.list_trash()
}

/// The skin arrives as the raw request body (the UI downloaded it with fetch);
/// `name` and `md5` travel as percent-encoded headers.
#[tauri::command]
async fn skins_save(
    state: State<'_, AppState>,
    request: tauri::ipc::Request<'_>,
) -> Result<skins::SkinInfo> {
    let headers = request.headers();
    let name = headers
        .get("name")
        .and_then(|v| v.to_str().ok())
        .map(skins::percent_decode)
        .unwrap_or_default();
    let md5 = headers
        .get("md5")
        .and_then(|v| v.to_str().ok())
        .map(|s| s.to_string());
    let bytes = match request.body() {
        tauri::ipc::InvokeBody::Raw(b) => b.as_slice(),
        _ => {
            return Err(AppError::Msg(
                "La skin debe enviarse como cuerpo binario.".into(),
            ))
        }
    };
    state
        .skins
        .save_bytes(&name, md5.as_deref(), bytes)
        .map_err(skin_err)
}

/// Imports a `.wsz`/`.zip` the user picks in a native dialog. `None`: cancelled.
#[tauri::command]
async fn skins_import(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<Option<skins::SkinInfo>> {
    let Some(path) = dialogs::pick_file(
        &app,
        "Importar skin de Winamp",
        dialogs::Filter {
            name: "Skin de Winamp",
            extensions: &["wsz", "zip"],
        },
    )
    .await?
    else {
        return Ok(None);
    };
    state.skins.import(&path).map(Some).map_err(skin_err)
}

#[tauri::command]
fn skins_read(state: State<AppState>, file: String) -> Result<tauri::ipc::Response> {
    Ok(tauri::ipc::Response::new(
        state.skins.read(&file).map_err(skin_err)?,
    ))
}

#[tauri::command]
fn skins_trash(state: State<AppState>, file: String) -> Result<()> {
    state.skins.trash(&file).map_err(skin_err)
}

#[tauri::command]
fn skins_restore(state: State<AppState>, file: String) -> Result<skins::SkinInfo> {
    state.skins.restore(&file).map_err(skin_err)
}

#[tauri::command]
fn skins_empty_trash(state: State<AppState>) -> Result<usize> {
    state.skins.empty_trash().map_err(skin_err)
}

/// Writes `<track>.lrc` beside a library track. Never overwrites: an existing file is
/// the user's, not ours.
#[tauri::command]
fn save_lrc_next_to_track(state: State<AppState>, path: String, lrc: String) -> Result<()> {
    write_lrc(&path, &lrc, &current_roots(&state))
}

fn write_lrc(track: &str, lrc: &str, roots: &[String]) -> Result<()> {
    if lrc.len() > lyrics_cache::MAX_VALUE_BYTES {
        return Err(AppError::Msg("La letra es demasiado grande.".into()));
    }
    let track = album::ensure_library_flac(track, roots).map_err(AppError::Msg)?;
    let target = lrc_path_for(&track);
    let mut file = match std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&target)
    {
        Ok(file) => file,
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {
            return Err(AppError::Msg(format!(
                "Ya existe {} y no se sobrescribe.",
                target
                    .file_name()
                    .map(|s| s.to_string_lossy().to_string())
                    .unwrap_or_default()
            )))
        }
        Err(e) => return Err(e.into()),
    };
    file.write_all(lrc.as_bytes())?;
    Ok(())
}

/// Saves the queue as a playlist. The save dialog opens here and asks before
/// replacing a file. Returns false when the user cancelled.
#[tauri::command]
async fn playlist_write(app: AppHandle, text: String) -> Result<bool> {
    let Some(path) =
        dialogs::pick_save(&app, "Guardar lista", "lista.m3u8", PLAYLIST_FILTER).await?
    else {
        return Ok(false);
    };
    playlists::write_playlist(&path, &text, true).map_err(|e| AppError::Msg(e.to_string()))?;
    Ok(true)
}

/// Loads a playlist the user picks in a native dialog. `None`: cancelled.
#[tauri::command]
async fn playlist_read(app: AppHandle) -> Result<Option<PickedText>> {
    let Some(path) = dialogs::pick_file(&app, "Cargar lista", PLAYLIST_FILTER).await? else {
        return Ok(None);
    };
    let text = playlists::read_playlist(&path).map_err(|e| AppError::Msg(e.to_string()))?;
    Ok(Some(PickedText {
        path: path.to_string_lossy().to_string(),
        text,
    }))
}

fn lrc_path_for(track: &Path) -> PathBuf {
    track.with_extension("lrc")
}

#[cfg(test)]
mod library_command_tests {
    use super::*;

    #[test]
    fn clean_roots_trims_and_drops_empties() {
        let out = clean_roots(vec![
            "  C:\\Music\\  ".into(),
            "".into(),
            "D:\\x/".into(),
            "   ".into(),
        ]);
        assert_eq!(out, vec!["C:\\Music".to_string(), "D:\\x".to_string()]);
    }

    #[test]
    fn saved_roots_that_are_unsafe_are_dropped() {
        let kept = safe_roots(vec![
            r"C:\".into(),
            r"C:\Windows\System32".into(),
            r"D:\Music".into(),
        ]);
        assert_eq!(kept, vec![r"D:\Music".to_string()]);
    }

    #[test]
    fn the_webview_can_remove_roots_but_not_add_them() {
        let current = vec![r"D:\Music".to_string(), r"E:\Rips".to_string()];
        let removed = roots_after_removal(vec![r"e:\rips\".into()], &current).unwrap();
        assert_eq!(
            removed,
            vec![r"E:\Rips".to_string()],
            "spelling comes from the saved root"
        );
        assert_eq!(
            roots_after_removal(vec![], &current).unwrap(),
            Vec::<String>::new()
        );
        for sneaky in [r"C:\", r"D:\Music\sub", r"F:\Other"] {
            let err =
                roots_after_removal(vec![r"D:\Music".into(), sneaky.into()], &current).unwrap_err();
            assert!(err.to_string().contains("selector"), "{sneaky}: {err}");
        }
    }

    fn scratch(tag: &str) -> (PathBuf, PathBuf, PathBuf) {
        let base = std::env::temp_dir().join(format!("rayao-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        let inside = base.join("lib");
        let outside = base.join("elsewhere");
        std::fs::create_dir_all(&inside).unwrap();
        std::fs::create_dir_all(&outside).unwrap();
        (base, inside, outside)
    }

    #[test]
    fn repair_only_accepts_an_existing_cue_inside_the_known_folders() {
        let (base, inside, outside) = scratch("repair");
        let places = vec![inside.to_string_lossy().to_string()];
        let text = |p: &Path| p.to_string_lossy().to_string();
        let cue = inside.join("Album.CUE");
        std::fs::write(&cue, "x").unwrap();
        assert!(repair_cue(&text(&cue), &places).is_ok());

        let stray = outside.join("a.cue");
        std::fs::write(&stray, "x").unwrap();
        assert!(
            repair_cue(&text(&stray), &places).is_err(),
            "outside the roots"
        );
        let exe = inside.join("run.exe");
        std::fs::write(&exe, "x").unwrap();
        assert!(repair_cue(&text(&exe), &places).is_err(), "not a .cue");
        assert!(
            repair_cue(&text(&inside.join("gone.cue")), &places).is_err(),
            "missing"
        );
        let dir_cue = inside.join("dir.cue");
        std::fs::create_dir_all(&dir_cue).unwrap();
        assert!(
            repair_cue(&text(&dir_cue), &places).is_err(),
            "a folder named .cue"
        );
        assert!(repair_cue(&text(&inside.join("..\\elsewhere\\a.cue")), &places).is_err());
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn reveal_only_accepts_existing_paths_inside_the_known_folders() {
        let (base, inside, outside) = scratch("reveal");
        let places = vec![inside.to_string_lossy().to_string()];
        let text = |p: &Path| p.to_string_lossy().to_string();
        let file = inside.join("a.flac");
        std::fs::write(&file, "x").unwrap();
        assert!(reveal_target(&text(&file), &places).is_ok());
        assert!(reveal_target(&text(&inside), &places).is_ok());
        assert!(reveal_target(&text(&outside), &places).is_err());
        assert!(reveal_target(&text(&inside.join("missing.flac")), &places).is_err());
        assert!(reveal_target(r"C:\Windows\System32\calc.exe", &places).is_err());
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn picking_a_folder_validates_and_appends_it() {
        let base = std::env::temp_dir().join(format!("rayao-addroot-{}", std::process::id()));
        std::fs::create_dir_all(&base).unwrap();
        let current = vec![r"D:\Music".to_string()];
        let added = roots_with(&current, &base).unwrap();
        assert_eq!(added.len(), 2);
        assert_eq!(added[0], r"D:\Music");
        // Already present (any spelling): nothing is duplicated.
        let again = roots_with(&added, &base).unwrap();
        assert_eq!(again, added);
        // A drive root, a missing folder and a file are refused.
        assert!(roots_with(&current, Path::new(r"C:\")).is_err());
        assert!(roots_with(&current, &base.join("missing")).is_err());
        let file = base.join("f.txt");
        std::fs::write(&file, "x").unwrap();
        assert!(roots_with(&current, &file).is_err());
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn lrc_sits_next_to_the_track_with_its_name() {
        assert_eq!(
            lrc_path_for(Path::new(r"C:\M\03. I Know It's Over.flac")),
            PathBuf::from(r"C:\M\03. I Know It's Over.lrc")
        );
    }

    #[test]
    fn lrc_is_written_only_next_to_library_tracks_and_never_overwrites() {
        let base = std::env::temp_dir().join(format!("rayao-lrc-{}", std::process::id()));
        let lib = base.join("lib");
        let elsewhere = base.join("elsewhere");
        std::fs::create_dir_all(&lib).unwrap();
        std::fs::create_dir_all(&elsewhere).unwrap();
        let roots = vec![lib.to_string_lossy().to_string()];
        let text = |p: &Path| p.to_string_lossy().to_string();

        let track = lib.join("t.flac");
        std::fs::write(&track, "x").unwrap();
        write_lrc(&text(&track), "[00:01.00]a", &roots).unwrap();
        assert_eq!(
            std::fs::read_to_string(lib.join("t.lrc")).unwrap(),
            "[00:01.00]a"
        );
        let err = write_lrc(&text(&track), "otro", &roots).unwrap_err();
        assert!(err.to_string().contains("no se sobrescribe"));
        assert_eq!(
            std::fs::read_to_string(lib.join("t.lrc")).unwrap(),
            "[00:01.00]a"
        );

        // Outside the roots, not a FLAC, or too large: error and no file created.
        let stray = elsewhere.join("s.flac");
        std::fs::write(&stray, "x").unwrap();
        assert!(write_lrc(&text(&stray), "x", &roots).is_err());
        assert!(!elsewhere.join("s.lrc").exists());
        let exe = lib.join("run.exe");
        std::fs::write(&exe, "x").unwrap();
        assert!(write_lrc(&text(&exe), "x", &roots).is_err());
        assert!(!lib.join("run.lrc").exists());
        let other = lib.join("u.flac");
        std::fs::write(&other, "x").unwrap();
        let huge = "x".repeat(lyrics_cache::MAX_VALUE_BYTES + 1);
        assert!(write_lrc(&text(&other), &huge, &roots).is_err());
        assert!(!lib.join("u.lrc").exists());
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn scope_diff_opens_new_roots_and_revokes_removed_ones() {
        let current: BTreeSet<String> = ["C:\\Music", "D:\\Private", "C:\\covers"]
            .iter()
            .map(|s| s.to_string())
            .collect();
        let wanted: BTreeSet<String> = ["C:\\Music", "E:\\New", "C:\\covers"]
            .iter()
            .map(|s| s.to_string())
            .collect();
        let (allow, forbid) = scope_diff(&current, &wanted);
        assert_eq!(allow, vec!["E:\\New".to_string()]);
        assert_eq!(forbid, vec!["D:\\Private".to_string()]);
        // Nothing to do when both sides agree.
        let (a, f) = scope_diff(&wanted, &wanted);
        assert!(a.is_empty() && f.is_empty());
    }
}

// ------------------------------------------------------------ album editing (docs/05)

#[tauri::command]
fn player_layout_get(state: State<AppState>) -> Option<serde_json::Value> {
    album::layout_load(&state.library.layout_file)
}

/// On a blocking thread: it syncs the file and may wait out an antivirus, and a sync
/// command would do that on the main thread, freezing the window.
#[tauri::command]
async fn player_layout_set(state: State<'_, AppState>, layout: serde_json::Value) -> Result<()> {
    let path = state.library.layout_file.clone();
    album_blocking(move || album::layout_save(&path, &layout)).await
}

#[tauri::command]
fn player_session_get(state: State<AppState>) -> Option<serde_json::Value> {
    album::layout_load(&state.library.session_file)
}

#[tauri::command]
async fn player_session_set(state: State<'_, AppState>, session: serde_json::Value) -> Result<()> {
    let path = state.library.session_file.clone();
    album_blocking(move || album::session_save(&path, &session)).await
}

fn album_ctx(state: &AppState) -> album::AlbumCtx {
    album::AlbumCtx {
        roots: current_roots(state),
        index_file: state.library.index_file.clone(),
        covers_dir: state.library.covers_dir.clone(),
        staged_dir: state.library.staged_dir.clone(),
        index_lock: state.index_lock.clone(),
    }
}

/// Album work reads and rewrites whole files: it never runs on the command thread.
async fn album_blocking<T, F>(work: F) -> Result<T>
where
    T: Send + 'static,
    F: FnOnce() -> std::result::Result<T, String> + Send + 'static,
{
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|e| AppError::Msg(format!("La operación se interrumpió: {e}")))?
        .map_err(AppError::Msg)
}

#[tauri::command]
async fn album_inspect(
    state: State<'_, AppState>,
    folder: String,
) -> Result<album::AlbumInspection> {
    let ctx = album_ctx(&state);
    album_blocking(move || album::inspect(&ctx, &folder)).await
}

/// The image arrives as the raw request body, like a skin from the museum.
#[tauri::command]
async fn album_cover_stage(
    state: State<'_, AppState>,
    request: tauri::ipc::Request<'_>,
) -> Result<album::StagedCover> {
    let bytes = match request.body() {
        tauri::ipc::InvokeBody::Raw(b) => b.clone(),
        _ => {
            return Err(AppError::Msg(
                "La imagen debe enviarse como cuerpo binario.".into(),
            ))
        }
    };
    let dir = state.library.staged_dir.clone();
    album_blocking(move || album::stage_cover(&dir, &bytes)).await
}

/// The user picks a cover image in a native dialog opened here; it is validated and
/// staged like a downloaded one. `None`: cancelled.
#[tauri::command]
async fn album_cover_pick(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<Option<album::StagedCover>> {
    let Some(path) = dialogs::pick_file(
        &app,
        "Elegir portada",
        dialogs::Filter {
            name: "Imagen JPEG o PNG",
            extensions: &["jpg", "jpeg", "png"],
        },
    )
    .await?
    else {
        return Ok(None);
    };
    let dir = state.library.staged_dir.clone();
    album_blocking(move || album::stage_cover_file(&dir, &path))
        .await
        .map(Some)
}

/// The staged image, for the preview (binary response).
#[tauri::command]
async fn album_cover_staged(state: State<'_, AppState>) -> Result<tauri::ipc::Response> {
    let dir = state.library.staged_dir.clone();
    let bytes = album_blocking(move || album::staged_cover_bytes(&dir)).await?;
    Ok(tauri::ipc::Response::new(bytes))
}

#[tauri::command]
async fn album_apply_edit(
    state: State<'_, AppState>,
    edit: album::AlbumEdit,
) -> Result<album::AlbumApplyResult> {
    let ctx = album_ctx(&state);
    album_blocking(move || album::apply_edit(&ctx, &edit)).await
}

#[tauri::command]
async fn album_rescan(state: State<'_, AppState>, folder: String) -> Result<LibraryIndex> {
    let ctx = album_ctx(&state);
    album_blocking(move || album::rescan(&ctx, &folder)).await
}

#[tauri::command]
async fn album_set_aside(
    state: State<'_, AppState>,
    folder: String,
    path: String,
) -> Result<LibraryIndex> {
    let ctx = album_ctx(&state);
    album_blocking(move || album::set_aside(&ctx, &folder, &path)).await
}

#[tauri::command]
async fn album_add_track(
    app: AppHandle,
    state: State<'_, AppState>,
    folder: String,
    track_number: u32,
    set: std::collections::BTreeMap<String, String>,
) -> Result<Option<LibraryIndex>> {
    let title = format!("Archivo FLAC para la pista {track_number}");
    let Some(source) = dialogs::pick_file(
        &app,
        &title,
        dialogs::Filter {
            name: "FLAC",
            extensions: &["flac"],
        },
    )
    .await?
    else {
        return Ok(None);
    };
    let ctx = album_ctx(&state);
    album_blocking(move || album::add_track(&ctx, &folder, &source.to_string_lossy(), &set))
        .await
        .map(Some)
}

/// Runs `RayaoEngine split` to the end. It does not use the rip's job slot: it
/// never touches the drive and may run during a rip, but only one at a time.
#[tauri::command]
async fn album_split(
    app: AppHandle,
    state: State<'_, AppState>,
    cue_path: String,
    track_template: Option<String>,
    embed_cover: bool,
) -> Result<LibraryIndex> {
    let ctx = album_ctx(&state);
    let engine_dir = state.engine_dir.clone();
    let runner = state.split.clone();
    album_blocking(move || {
        let (cue, folder) = album::split_paths(&ctx, &cue_path)?;
        let exe = engine_exe(&engine_dir).map_err(|e| e.to_string())?;
        let mut command = base_command(&exe);
        command.args(album::split_args(
            &cue,
            track_template.as_deref(),
            embed_cover,
        ));
        runner.run(command, |progress| {
            let _ = app.emit(SPLIT_EVENT, progress);
        })?;
        album::refresh_folder(&ctx, &folder)
    })
    .await
}

#[tauri::command]
fn album_split_cancel(state: State<AppState>) {
    state.split.cancel();
}

// ------------------------------------------------------------ one-shots

#[tauri::command]
async fn engine_drives(state: State<'_, AppState>) -> Result<serde_json::Value> {
    run_oneshot_blocking(state.engine_dir.clone(), vec!["drives".into()]).await
}

#[tauri::command]
async fn engine_lookup(state: State<'_, AppState>, drive: String) -> Result<serde_json::Value> {
    let d = drive.chars().next().unwrap_or('?').to_string();
    run_oneshot_blocking(
        state.engine_dir.clone(),
        vec!["lookup".into(), "--drive".into(), d],
    )
    .await
}

// ------------------------------------------------------------ streaming jobs

fn spawn_streaming(app: AppHandle, state: &AppState, args: Vec<String>) -> Result<()> {
    let mut guard = state.active.lock().unwrap();
    if let Some(job) = guard.as_mut() {
        if let Ok(None) = job.child.try_wait() {
            return Err(AppError::Msg("Ya hay un ripeo en curso.".into()));
        }
    }
    let exe = engine_exe(&state.engine_dir)?;
    let mut child = base_command(&exe)
        .args(&args)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .stdin(Stdio::piped())
        .spawn()?;
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| AppError::Msg("sin stdout".into()))?;
    let stderr = child.stderr.take();
    let stdin = child
        .stdin
        .take()
        .ok_or_else(|| AppError::Msg("sin stdin".into()))?;

    // Register the job before any reader thread runs: an engine that exits
    // immediately must still find its slot when the stdout reader hits EOF.
    let id = NEXT_JOB_ID.fetch_add(1, Ordering::Relaxed);
    *guard = Some(ActiveJob { id, child, stdin });
    drop(guard);

    // stdout reader. Reaching EOF means the engine has written everything it
    // will ever write, so this is the only place that may announce the exit:
    // `done`/`error`/`stopped` always precede `engine-exit`.
    let app_out = app.clone();
    std::thread::spawn(move || {
        let reader = BufReader::new(stdout);
        for line in reader.lines() {
            let Ok(line) = line else { break };
            if let Some(payload) = parse_event_line(&line) {
                let _ = app_out.emit(ENGINE_EVENT, payload);
            }
        }
        let state = app_out.state::<AppState>();
        let taken = {
            let mut guard = state.active.lock().unwrap();
            if owns_slot(guard.as_ref().map(|j| j.id), id) {
                guard.take()
            } else {
                None
            }
        };
        if let Some(mut job) = taken {
            let code = job.child.wait().ok().and_then(|s| s.code());
            let _ = app_out.emit(ENGINE_EXIT_EVENT, serde_json::json!({ "code": code }));
        }
    });

    if let Some(stderr) = stderr {
        let app_err = app.clone();
        std::thread::spawn(move || {
            let reader = BufReader::new(stderr);
            for line in reader.lines() {
                let Ok(line) = line else { break };
                if !line.trim().is_empty() {
                    let _ = app_err.emit(
                        ENGINE_EVENT,
                        serde_json::json!({ "ev": "stderr", "text": line }),
                    );
                }
            }
        });
    }
    Ok(())
}

#[tauri::command]
async fn start_rip(
    app: AppHandle,
    state: State<'_, AppState>,
    request: serde_json::Value,
) -> Result<()> {
    check_out_dir(&request)?;
    // Hand the request over as a file: it carries user-edited titles with
    // arbitrary characters, which is safer than a giant command line.
    let dir = app
        .path()
        .app_local_data_dir()
        .map_err(|e| AppError::Msg(e.to_string()))?;
    std::fs::create_dir_all(&dir)?;
    let path = dir.join("last-rip-request.json");
    std::fs::write(&path, serde_json::to_string_pretty(&request)?)?;
    spawn_streaming(
        app,
        &state,
        vec![
            "rip".into(),
            "--request".into(),
            path.to_string_lossy().to_string(),
        ],
    )
}

#[tauri::command]
async fn start_repair(app: AppHandle, state: State<'_, AppState>, cue_path: String) -> Result<()> {
    let cue = repair_cue(&cue_path, &known_places(&state))?;
    spawn_streaming(
        app,
        &state,
        vec![
            "repair".into(),
            "--cue".into(),
            cue.to_string_lossy().to_string(),
        ],
    )
}

/// `stop`, `pause` (toggles) or `kill`.
///
/// `kill` terminates the process outright; the stdout reader then sees EOF
/// and emits `engine-exit` like for any other ending, so the UI always
/// leaves the ripping phase.
#[tauri::command]
fn rip_control(state: State<AppState>, command: String) -> Result<()> {
    let mut guard = state.active.lock().unwrap();
    let Some(job) = guard.as_mut() else {
        return Err(AppError::Msg("No hay ripeo activo.".into()));
    };
    let command = command.trim();
    if command == "kill" {
        let _ = job.child.kill();
        return Ok(());
    }
    let written = writeln!(job.stdin, "{command}").and_then(|_| job.stdin.flush());
    if let Err(err) = written {
        let exited = !matches!(job.child.try_wait(), Ok(None));
        return Err(control_write_error(exited, err));
    }
    Ok(())
}

// ------------------------------------------------------------ app

/// The last size and place of the main window, kept up to date by its events.
struct WindowMemory {
    file: PathBuf,
    last: Mutex<Option<window_state::SavedWindow>>,
}

/// Puts the window where it was and only then shows it, so it does not jump on screen.
fn restore_main_window(app: &tauri::App, file: PathBuf) {
    let saved = window_state::load(&file);
    app.manage(WindowMemory {
        file,
        last: Mutex::new(saved),
    });
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    if let Some(saved) = saved {
        let monitors: Vec<window_state::Area> = window
            .available_monitors()
            .unwrap_or_default()
            .iter()
            .map(|m| window_state::Area {
                x: m.position().x,
                y: m.position().y,
                width: m.size().width,
                height: m.size().height,
            })
            .collect();
        if let Some(place) = window_state::placement(&saved, &monitors, (960, 640)) {
            let _ = window.set_size(tauri::PhysicalSize::new(place.width, place.height));
            if let Some((x, y)) = place.position {
                let _ = window.set_position(tauri::PhysicalPosition::new(x, y));
            }
            if place.maximized {
                let _ = window.maximize();
            }
        }
    }
    let _ = window.show();
}

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.set_focus();
            }
        }))
        .on_window_event(|window, event| {
            use tauri::WindowEvent::{CloseRequested, Moved, Resized};
            if window.label() != "main"
                || !matches!(event, CloseRequested { .. } | Moved(_) | Resized(_))
            {
                return;
            }
            let (Ok(position), Ok(size)) = (window.outer_position(), window.inner_size()) else {
                return;
            };
            let now = window_state::SavedWindow {
                x: position.x,
                y: position.y,
                width: size.width,
                height: size.height,
                maximized: window.is_maximized().unwrap_or(false),
            };
            let minimized = window.is_minimized().unwrap_or(false);
            let state = window.state::<WindowMemory>();
            let mut last = state.last.lock().unwrap_or_else(|e| e.into_inner());
            *last = window_state::remember(*last, now, minimized);
            if matches!(event, CloseRequested { .. }) {
                if let Some(saved) = *last {
                    if let Err(e) = window_state::save(&state.file, &saved) {
                        eprintln!("No se pudo guardar el tamaño de la ventana: {e}");
                    }
                }
            }
        })
        .setup(|app| {
            let handle = app.handle().clone();
            let engine_dir = resolve_engine_dir(&handle);
            let settings_path = app
                .path()
                .app_config_dir()
                .map(|d| d.join("settings.json"))
                .unwrap_or_else(|_| PathBuf::from("rayao-settings.json"));
            let config_dir = app
                .path()
                .app_config_dir()
                .unwrap_or_else(|_| PathBuf::from("."));
            let data_dir = app
                .path()
                .app_local_data_dir()
                .unwrap_or_else(|_| PathBuf::from("."));
            let library = LibraryPaths {
                roots_file: config_dir.join("library.json"),
                index_file: data_dir.join("library-index.json"),
                covers_dir: data_dir.join("covers"),
                lyrics_file: data_dir.join("lyrics-cache.json"),
                staged_dir: data_dir.join("covers-staged"),
                layout_file: config_dir.join("player-layout.json"),
                session_file: config_dir.join("player-session.json"),
            };
            let lyrics = Mutex::new(LyricsCache::load(&library.lyrics_file));
            app.manage(AppState {
                engine_dir,
                settings_path,
                active: Mutex::new(None),
                library,
                lyrics,
                lyrics_save_pending: AtomicBool::new(false),
                allowed_roots: Mutex::new(BTreeSet::new()),
                skins: skins::SkinStore::new(data_dir.join("skins")),
                split: Arc::new(album::SplitRunner::default()),
                index_lock: Arc::new(Mutex::new(())),
            });
            // The library folders and the cover cache must be reachable through
            // asset:// from the first frame.
            let state = app.state::<AppState>();
            let _ = std::fs::create_dir_all(&state.library.covers_dir);
            let roots = current_roots(&state);
            sync_asset_roots(&handle, &state, &roots);
            taskbar::install(&handle);
            restore_main_window(app, config_dir.join("window-state.json"));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            frontend_log,
            frontend_log_info,
            engine_info,
            load_settings,
            save_settings,
            engine_drives,
            engine_lookup,
            start_rip,
            start_repair,
            rip_control,
            library_roots_get,
            library_roots_set,
            library_scan,
            library_get,
            track_lyrics_embedded,
            lyrics_cache_get,
            lyrics_cache_set,
            skins_list,
            skins_trash_list,
            skins_save,
            skins_import,
            skins_read,
            skins_trash,
            skins_restore,
            skins_empty_trash,
            save_lrc_next_to_track,
            eq_profiles_get,
            eq_profiles_set,
            eq_export_apo,
            eq_import_file,
            library_root_add,
            reveal_path,
            pick_output_folder,
            open_album_folder,
            album_cover_pick,
            album_cover_staged,
            playlist_write,
            playlist_read,
            taskbar::taskbar_set_playing,
            player_layout_get,
            player_layout_set,
            player_session_get,
            player_session_set,
            album_inspect,
            album_cover_stage,
            album_apply_edit,
            album_rescan,
            album_set_aside,
            album_add_track,
            album_split,
            album_split_cancel,
        ])
        .build(tauri::generate_context!())
        .expect("error while building Rayao")
        .run(|app, event| {
            // Whatever the debounce thread has not written yet goes to disk now.
            if let tauri::RunEvent::Exit = event {
                flush_lyrics_cache(&app.state::<AppState>());
            }
        });
}
