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

struct ActiveJob {
    child: Child,
    stdin: ChildStdin,
}

// ------------------------------------------------------------ engine path

/// Dev: `<repo>/engine/bin/Release`. Bundled: `<resources>/engine`.
fn resolve_engine_dir(app: &AppHandle) -> PathBuf {
    let dev = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("engine")
        .join("bin")
        .join("Release");
    if dev.join("RayaoEngine.exe").exists() {
        return dev.canonicalize().unwrap_or(dev);
    }
    if let Ok(res) = app.path().resource_dir() {
        let bundled = res.join("engine");
        if bundled.join("RayaoEngine.exe").exists() {
            return bundled;
        }
    }
    dev
}

fn engine_exe(state: &AppState) -> Result<PathBuf> {
    let exe = state.engine_dir.join("RayaoEngine.exe");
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

/// Runs a one-shot engine command and returns the last `result` line as JSON.
fn run_oneshot(state: &AppState, args: &[&str]) -> Result<serde_json::Value> {
    let exe = engine_exe(state)?;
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
    run_oneshot(&state, &["drives"])
}

#[tauri::command]
async fn engine_lookup(state: State<'_, AppState>, drive: String) -> Result<serde_json::Value> {
    let d = drive.chars().next().unwrap_or('?').to_string();
    run_oneshot(&state, &["lookup", "--drive", &d])
}

// ------------------------------------------------------------ streaming jobs

fn spawn_streaming(app: AppHandle, state: &AppState, args: Vec<String>) -> Result<()> {
    let mut guard = state.active.lock().unwrap();
    if let Some(job) = guard.as_mut() {
        if let Ok(None) = job.child.try_wait() {
            return Err(AppError::Msg("Ya hay un ripeo en curso.".into()));
        }
    }
    let exe = engine_exe(state)?;
    let mut child = base_command(&exe)
        .args(&args)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .stdin(Stdio::piped())
        .spawn()?;
    let stdout = child.stdout.take().ok_or_else(|| AppError::Msg("sin stdout".into()))?;
    let stderr = child.stderr.take();
    let stdin = child.stdin.take().ok_or_else(|| AppError::Msg("sin stdin".into()))?;

    let app_out = app.clone();
    std::thread::spawn(move || {
        let reader = BufReader::new(stdout);
        for line in reader.lines() {
            let Ok(line) = line else { break };
            if let Some(payload) = parse_event_line(&line) {
                let _ = app_out.emit(ENGINE_EVENT, payload);
            }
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
    *guard = Some(ActiveJob { child, stdin });
    drop(guard);

    // Watch for exit on a separate thread so the UI learns about crashes.
    let app_exit = app.clone();
    std::thread::spawn(move || loop {
        std::thread::sleep(std::time::Duration::from_millis(300));
        let state = app_exit.state::<AppState>();
        let mut guard = state.active.lock().unwrap();
        let Some(job) = guard.as_mut() else { break };
        match job.child.try_wait() {
            Ok(Some(status)) => {
                let _ = app_exit.emit(ENGINE_EXIT_EVENT, serde_json::json!({ "code": status.code() }));
                *guard = None;
                break;
            }
            Ok(None) => {}
            Err(_) => {
                *guard = None;
                break;
            }
        }
    });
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

/// `stop` or `pause` (pause toggles).
#[tauri::command]
fn rip_control(state: State<AppState>, command: String) -> Result<()> {
    let mut guard = state.active.lock().unwrap();
    let Some(job) = guard.as_mut() else {
        return Err(AppError::Msg("No hay ripeo activo.".into()));
    };
    writeln!(job.stdin, "{}", command.trim())?;
    job.stdin.flush()?;
    if command.trim() == "kill" {
        let _ = job.child.kill();
        *guard = None;
    }
    Ok(())
}

#[tauri::command]
fn read_text_file(path: String) -> Result<String> {
    Ok(std::fs::read_to_string(path)?)
}

#[tauri::command]
fn list_dir(path: String) -> Result<Vec<String>> {
    let mut out = Vec::new();
    for entry in std::fs::read_dir(path)? {
        let entry = entry?;
        out.push(entry.file_name().to_string_lossy().to_string());
    }
    out.sort();
    Ok(out)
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
            read_text_file,
            list_dir,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Rayao");
}
