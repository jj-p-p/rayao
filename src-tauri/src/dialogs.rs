//! Native file dialogs opened from Rust. A path that goes on to be read or written must
//! come from the user's own click in one of these, never from the webview: a script
//! running in the webview can call any command with any string, but it cannot answer a
//! dialog on the user's behalf.
//!
//! The dialogs are blocking, so they run on the blocking pool and never on the thread
//! that serves the window. The native save dialog asks before replacing a file, which
//! is the consent for overwriting that the callers rely on.

use crate::{AppError, Result};
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager};
use tauri_plugin_dialog::{DialogExt, FileDialogBuilder};

/// A file type filter of a dialog: display name and extensions without the dot.
#[derive(Clone, Copy)]
pub struct Filter {
    pub name: &'static str,
    pub extensions: &'static [&'static str],
}

fn builder(app: &AppHandle, title: &str, filter: Option<Filter>) -> FileDialogBuilder<tauri::Wry> {
    let mut dialog = app.dialog().file().set_title(title);
    if let Some(window) = app.get_webview_window("main") {
        dialog = dialog.set_parent(&window);
    }
    if let Some(f) = filter {
        dialog = dialog.add_filter(f.name, f.extensions);
    }
    dialog
}

async fn on_blocking_pool<F>(work: F) -> Result<Option<PathBuf>>
where
    F: FnOnce() -> Option<tauri_plugin_dialog::FilePath> + Send + 'static,
{
    let chosen = tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|e| AppError::Msg(format!("No se pudo abrir el diálogo: {e}")))?;
    match chosen {
        None => Ok(None),
        Some(path) => path
            .into_path()
            .map(Some)
            .map_err(|e| AppError::Msg(format!("La ruta elegida no sirve: {e}"))),
    }
}

/// Where a folder dialog should open: the current folder when it still exists as a
/// directory. Anything else (empty, a file, a missing path) lets the system choose.
/// It only positions the dialog; the user still picks, and the result is validated.
pub fn start_dir(current: Option<&str>) -> Option<PathBuf> {
    let current = current?.trim();
    if current.is_empty() {
        return None;
    }
    let path = Path::new(current);
    path.is_dir().then(|| path.to_path_buf())
}

/// The folder the user picked, or `None` when the dialog was cancelled. `start` is
/// where the dialog opens (see [`start_dir`]).
pub async fn pick_folder(
    app: &AppHandle,
    title: &str,
    start: Option<PathBuf>,
) -> Result<Option<PathBuf>> {
    let mut dialog = builder(app, title, None);
    if let Some(dir) = start {
        dialog = dialog.set_directory(dir);
    }
    on_blocking_pool(move || dialog.blocking_pick_folder()).await
}

/// The file the user picked, or `None` when the dialog was cancelled.
pub async fn pick_file(app: &AppHandle, title: &str, filter: Filter) -> Result<Option<PathBuf>> {
    let dialog = builder(app, title, Some(filter));
    on_blocking_pool(move || dialog.blocking_pick_file()).await
}

/// The file the user chose to write (the dialog confirms a replacement), or `None`
/// when it was cancelled.
pub async fn pick_save(
    app: &AppHandle,
    title: &str,
    file_name: &str,
    filter: Filter,
) -> Result<Option<PathBuf>> {
    let dialog = builder(app, title, Some(filter)).set_file_name(file_name);
    on_blocking_pool(move || dialog.blocking_save_file()).await
}

#[cfg(test)]
mod tests {
    use super::start_dir;

    #[test]
    fn the_folder_dialog_opens_at_the_current_folder_only_when_it_exists() {
        let dir = std::env::temp_dir().join(format!("rayao-start-dir-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("a.txt");
        std::fs::write(&file, b"x").unwrap();
        let dir_s = dir.to_string_lossy().to_string();

        assert_eq!(start_dir(Some(&dir_s)), Some(dir.clone()));
        assert_eq!(
            start_dir(Some(&format!("  {dir_s}  "))),
            Some(dir.clone()),
            "surrounding spaces are ignored"
        );
        assert_eq!(
            start_dir(Some(&file.to_string_lossy())),
            None,
            "a file is not a starting folder"
        );
        assert_eq!(
            start_dir(Some(&dir.join("missing").to_string_lossy())),
            None
        );
        assert_eq!(start_dir(Some("   ")), None);
        assert_eq!(start_dir(None), None);

        std::fs::remove_dir_all(&dir).unwrap();
    }
}
