//! Rayao shell: launches the C# engine (RayaoEngine.exe, built on the
//! CUETools libraries) and relays its JSON-lines protocol to the React UI.
//!
//! The Rust side deliberately knows nothing about CDs. It resolves the engine
//! path, runs one-shot commands (drives, lookup), streams the long-running
//! ones (rip, repair) as Tauri events, forwards stop/pause over stdin, and
//! persists user settings.

use serde::{Deserialize, Serialize};
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager, State};

pub const ENGINE_EVENT: &str = "rayao://engine";
pub const ENGINE_EXIT_EVENT: &str = "rayao://engine-exit";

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
}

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
    let joined = manifest_dir.join("..").join("engine").join("bin").join("Release");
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
                    error = v.get("text").and_then(|t| t.as_str()).map(|s| s.to_string())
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
        assert_eq!(control_write_error(true, broken()).to_string(), "El motor ya terminó.");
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
    std::fs::write(&state.settings_path, serde_json::to_string_pretty(&settings)?)?;
    Ok(())
}

// ------------------------------------------------------------ one-shots

#[tauri::command]
async fn engine_drives(state: State<'_, AppState>) -> Result<serde_json::Value> {
    run_oneshot_blocking(state.engine_dir.clone(), vec!["drives".into()]).await
}

#[tauri::command]
async fn engine_lookup(state: State<'_, AppState>, drive: String) -> Result<serde_json::Value> {
    let d = drive.chars().next().unwrap_or('?').to_string();
    run_oneshot_blocking(state.engine_dir.clone(), vec!["lookup".into(), "--drive".into(), d]).await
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
    let stdout = child.stdout.take().ok_or_else(|| AppError::Msg("sin stdout".into()))?;
    let stderr = child.stderr.take();
    let stdin = child.stdin.take().ok_or_else(|| AppError::Msg("sin stdin".into()))?;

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
                    let _ = app_err.emit(ENGINE_EVENT, serde_json::json!({ "ev": "stderr", "text": line }));
                }
            }
        });
    }
    Ok(())
}

#[tauri::command]
async fn start_rip(app: AppHandle, state: State<'_, AppState>, request: serde_json::Value) -> Result<()> {
    // Hand the request over as a file: it carries user-edited titles with
    // arbitrary characters, which is safer than a giant command line.
    let dir = app.path().app_local_data_dir().map_err(|e| AppError::Msg(e.to_string()))?;
    std::fs::create_dir_all(&dir)?;
    let path = dir.join("last-rip-request.json");
    std::fs::write(&path, serde_json::to_string_pretty(&request)?)?;
    spawn_streaming(
        app,
        &state,
        vec!["rip".into(), "--request".into(), path.to_string_lossy().to_string()],
    )
}

#[tauri::command]
async fn start_repair(app: AppHandle, state: State<'_, AppState>, cue_path: String) -> Result<()> {
    spawn_streaming(app, &state, vec!["repair".into(), "--cue".into(), cue_path])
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

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.set_focus();
            }
        }))
        .setup(|app| {
            let handle = app.handle().clone();
            let engine_dir = resolve_engine_dir(&handle);
            let settings_path = app
                .path()
                .app_config_dir()
                .map(|d| d.join("settings.json"))
                .unwrap_or_else(|_| PathBuf::from("rayao-settings.json"));
            app.manage(AppState {
                engine_dir,
                settings_path,
                active: Mutex::new(None),
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            engine_info,
            load_settings,
            save_settings,
            engine_drives,
            engine_lookup,
            start_rip,
            start_repair,
            rip_control,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Rayao");
}
