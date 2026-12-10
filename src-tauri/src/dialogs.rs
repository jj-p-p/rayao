//! Native file dialogs opened from Rust. A path that goes on to be read or written must
//! come from the user's own click in one of these, never from the webview: a script
//! running in the webview can call any command with any string, but it cannot answer a
//! dialog on the user's behalf.
//!
//! The dialogs are blocking, so they run on the blocking pool and never on the thread
//! that serves the window. The native save dialog asks before replacing a file, which
//! is the consent for overwriting that the callers rely on.

use crate::{AppError, Result};
use std::path::PathBuf;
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

/// The folder the user picked, or `None` when the dialog was cancelled.
pub async fn pick_folder(app: &AppHandle, title: &str) -> Result<Option<PathBuf>> {
    let dialog = builder(app, title, None);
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
