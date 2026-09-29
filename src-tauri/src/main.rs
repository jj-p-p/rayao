// Standard Tauri entry point: a release build is a GUI app, so Windows must not
// attach a console window to it (debug builds keep it for cargo output).
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    rayao_lib::run()
}
