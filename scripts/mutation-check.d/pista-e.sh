# Fase 7, pista E: botones en la miniatura de la barra de tareas (ADR-0015).
# Sourced by scripts/mutation-check.sh; uses its run_mutation and $RUST.

echo "== Rust: taskbar.rs"
run_mutation "taskbar: click ignores the notification code" src-tauri/src/taskbar.rs \
  'if code != THBN_CLICKED {' 'if false {' "$RUST"
run_mutation "taskbar: click reads the id from the high word" src-tauri/src/taskbar.rs \
  'let id = (wparam & 0xFFFF) as u32;' 'let id = ((wparam >> 16) & 0xFFFF) as u32;' "$RUST"
run_mutation "taskbar: click code keeps the bits above the word" src-tauri/src/taskbar.rs \
  'let code = ((wparam >> 16) & 0xFFFF) as u32;' 'let code = (wparam >> 16) as u32;' "$RUST"
run_mutation "taskbar: previous button acts as next" src-tauri/src/taskbar.rs \
  'BUTTON_PREVIOUS => Some(ThumbAction::Previous),' 'BUTTON_PREVIOUS => Some(ThumbAction::Next),' "$RUST"
run_mutation "taskbar: unknown ids act as toggle" src-tauri/src/taskbar.rs \
  '        BUTTON_NEXT => Some(ThumbAction::Next),
        _ => None,' '        BUTTON_NEXT => Some(ThumbAction::Next),
        _ => Some(ThumbAction::Toggle),' "$RUST"
run_mutation "taskbar: payload names are not lowercase" src-tauri/src/taskbar.rs \
  '#[serde(rename_all = "lowercase")]' '#[serde(rename_all = "UPPERCASE")]' "$RUST"
run_mutation "taskbar: event name changed" src-tauri/src/taskbar.rs \
  'pub const TASKBAR_EVENT: &str = "rayao://taskbar";' 'pub const TASKBAR_EVENT: &str = "rayao://thumbbar";' "$RUST"

run_mutation "taskbar: center button shows play while playing" src-tauri/src/taskbar.rs \
  'let center = if playing {' 'let center = if !playing {' "$RUST"
run_mutation "taskbar: pause tooltip wrong" src-tauri/src/taskbar.rs \
  'glyph: Glyph::Pause, tip: "Pausar"' 'glyph: Glyph::Pause, tip: "Reproducir"' "$RUST"
run_mutation "taskbar: tip leaves no room for the NUL" src-tauri/src/taskbar.rs \
  'out.iter_mut().take(259)' 'out.iter_mut().take(260)' "$RUST"

run_mutation "taskbar: previous glyph is not mirrored" src-tauri/src/taskbar.rs \
  'Glyph::Previous => inside(Glyph::Next, 1.0 - x, y),' 'Glyph::Previous => inside(Glyph::Next, x, y),' "$RUST"
run_mutation "taskbar: play points left" src-tauri/src/taskbar.rs \
  'Glyph::Play => in_triangle(x, y, 0.24, 0.84),' 'Glyph::Play => in_triangle(x, y, 0.84, 0.24),' "$RUST"
run_mutation "taskbar: pause loses its second bar" src-tauri/src/taskbar.rs \
  'Glyph::Pause => in_bar(x, y, 0.22, 0.42) || in_bar(x, y, 0.58, 0.78),' 'Glyph::Pause => in_bar(x, y, 0.22, 0.42),' "$RUST"
run_mutation "taskbar: pause bars merge" src-tauri/src/taskbar.rs \
  'Glyph::Pause => in_bar(x, y, 0.22, 0.42) || in_bar(x, y, 0.58, 0.78),' 'Glyph::Pause => in_bar(x, y, 0.22, 0.78),' "$RUST"
run_mutation "taskbar: next loses its bar" src-tauri/src/taskbar.rs \
  'Glyph::Next => in_triangle(x, y, 0.16, 0.64) || in_bar(x, y, 0.70, 0.84),' 'Glyph::Next => in_triangle(x, y, 0.16, 0.64),' "$RUST"
run_mutation "taskbar: triangle does not narrow" src-tauri/src/taskbar.rs \
  '(y - 0.5).abs() <= half * (1.0 - t)' '(y - 0.5).abs() <= half' "$RUST"
run_mutation "taskbar: bars ignore the vertical limits" src-tauri/src/taskbar.rs \
  'x >= left && x <= right && y >= GLYPH_TOP && y <= GLYPH_BOTTOM' 'x >= left && x <= right' "$RUST"
run_mutation "taskbar: no antialiasing" src-tauri/src/taskbar.rs \
  'const SUBSAMPLES: u32 = 4;' 'const SUBSAMPLES: u32 = 1;' "$RUST"
run_mutation "taskbar: glyph is black" src-tauri/src/taskbar.rs \
  'out.extend_from_slice(&[255, 255, 255, alpha as u8]);' 'out.extend_from_slice(&[0, 0, 0, alpha as u8]);' "$RUST"
run_mutation "taskbar: alpha is inverted" src-tauri/src/taskbar.rs \
  'out.extend_from_slice(&[255, 255, 255, alpha as u8]);' 'out.extend_from_slice(&[255, 255, 255, 255 - alpha as u8]);' "$RUST"
run_mutation "taskbar: alpha is always opaque" src-tauri/src/taskbar.rs \
  'out.extend_from_slice(&[255, 255, 255, alpha as u8]);' 'out.extend_from_slice(&[255, 255, 255, 255]);' "$RUST"
run_mutation "taskbar: BGRA keeps RGBA order" src-tauri/src/taskbar.rs \
  'px.swap(0, 2);' 'px.swap(0, 0);' "$RUST"
run_mutation "taskbar: icon size ignores the metric" src-tauri/src/taskbar.rs \
  '(metric as u32).clamp(16, 256)' '16' "$RUST"
run_mutation "taskbar: a failed metric yields size 0" src-tauri/src/taskbar.rs \
  'if metric <= 0 {
        16' 'if metric <= 0 {
        0' "$RUST"
run_mutation "taskbar: mask rows are not word aligned" src-tauri/src/taskbar.rs \
  '(((size + 15) / 16) * 2 * size) as usize' '(((size + 7) / 8) * size) as usize' "$RUST"

run_mutation "taskbar: play state is forgotten" src-tauri/src/taskbar.rs \
  '    s.playing = playing;
    state.set(s);' '    state.set(s);' "$RUST"
run_mutation "taskbar: buttons always start as paused" src-tauri/src/taskbar.rs \
  'let playing = s.playing;' 'let playing = false;' "$RUST"
run_mutation "taskbar: publishing skips the update" src-tauri/src/taskbar.rs \
  'let updated = bar.update(playing);' 'let updated: Result<(), String> = Err("skipped".into());' "$RUST"
run_mutation "taskbar: any publish failure is fatal" src-tauri/src/taskbar.rs \
  'if let (Err(add_err), Err(update_err)) = (&added, &updated) {
        return Err(format!("ThumbBarAddButtons: {add_err}; ThumbBarUpdateButtons: {update_err}"));
    }' 'if added.is_err() || updated.is_err() {
        return Err("ThumbBarAddButtons: x; ThumbBarUpdateButtons: y".into());
    }' "$RUST"
run_mutation "taskbar: a total publish failure counts as shown" src-tauri/src/taskbar.rs \
  'return Err(format!("ThumbBarAddButtons: {add_err}; ThumbBarUpdateButtons: {update_err}"));' \
  'let _ = (add_err, update_err);' "$RUST"
run_mutation "taskbar: a change made during the add is lost" src-tauri/src/taskbar.rs \
  '    mark_shown(state, playing);
    reconcile(state, bar)' '    mark_shown(state, playing);
    Ok(())' "$RUST"
run_mutation "taskbar: an old toolbar counts as present while adding" src-tauri/src/taskbar.rs \
  '    s.shown = None;
    state.set(s);
    let playing = s.playing;' '    state.set(s);
    let playing = s.playing;' "$RUST"
run_mutation "taskbar: update without buttons" src-tauri/src/taskbar.rs \
  'Some(shown) if shown != self.playing => Some(self.playing),
            _ => None,' 'Some(shown) if shown != self.playing => Some(self.playing),
            _ => Some(self.playing),' "$RUST"
run_mutation "taskbar: a failed update still counts as shown" src-tauri/src/taskbar.rs \
  '        bar.update(playing)?;
        mark_shown(state, playing);' '        let result = bar.update(playing);
        mark_shown(state, playing);
        result?;' "$RUST"

echo "== Rust: taskbar.rs, declaraciones FFI"
run_mutation "taskbar ffi: CLSID wrong" src-tauri/src/taskbar.rs \
  'data1: 0x56FD_F344,' 'data1: 0x56FD_F342,' "$RUST"
run_mutation "taskbar ffi: IID wrong" src-tauri/src/taskbar.rs \
  'data4: [0x90, 0xE9, 0x9E, 0x9F, 0x8A, 0x5E, 0xEF, 0xAF],' 'data4: [0x90, 0xE9, 0x9E, 0x9F, 0x8A, 0x5E, 0xEF, 0xAE],' "$RUST"
run_mutation "taskbar ffi: THUMBBUTTON fields out of order" src-tauri/src/taskbar.rs \
  '        pub i_bitmap: u32,
        pub h_icon: Hicon,' '        pub h_icon: Hicon,
        pub i_bitmap: u32,' "$RUST"
run_mutation "taskbar ffi: vtable HrInit in the wrong slot" src-tauri/src/taskbar.rs \
  '        pub hr_init: unsafe extern "system" fn(*mut c_void) -> Hresult,
        pub add_tab: usize,' '        pub add_tab: usize,
        pub hr_init: unsafe extern "system" fn(*mut c_void) -> Hresult,' "$RUST"
run_mutation "taskbar ffi: vtable ITaskbarList2 slot misplaced" src-tauri/src/taskbar.rs \
  '        pub mark_fullscreen_window: usize,
        pub set_progress_value: usize,' '        pub set_progress_value: usize,
        pub mark_fullscreen_window: usize,' "$RUST"
run_mutation "taskbar ffi: vtable add and update swapped" src-tauri/src/taskbar.rs \
  '        pub thumb_bar_add_buttons: ThumbBarButtonsFn,
        pub thumb_bar_update_buttons: ThumbBarButtonsFn,' '        pub thumb_bar_update_buttons: ThumbBarButtonsFn,
        pub thumb_bar_add_buttons: ThumbBarButtonsFn,' "$RUST"
run_mutation "taskbar ffi: wrong WM_COMMAND" src-tauri/src/taskbar.rs \
  'pub const WM_COMMAND: u32 = 0x0111;' 'pub const WM_COMMAND: u32 = 0x0112;' "$RUST"
run_mutation "taskbar ffi: wrong small icon metric" src-tauri/src/taskbar.rs \
  'pub const SM_CXSMICON: i32 = 49;' 'pub const SM_CXSMICON: i32 = 11;' "$RUST"

echo "== Rust: taskbar.rs, enlace con Win32"
run_mutation "taskbar win: S_FALSE treated as failure" src-tauri/src/taskbar.rs \
  'if hr >= 0 {' 'if hr == 0 {' "$RUST"
run_mutation "taskbar win: wide string without NUL" src-tauri/src/taskbar.rs \
  'text.encode_utf16().chain(std::iter::once(0)).collect()' 'text.encode_utf16().collect()' "$RUST"
run_mutation "taskbar win: add goes through the update slot" src-tauri/src/taskbar.rs \
  '(self.vtbl().thumb_bar_add_buttons)(self.object.as_ptr(), hwnd, 3, buttons.as_ptr())' \
  '(self.vtbl().thumb_bar_update_buttons)(self.object.as_ptr(), hwnd, 3, buttons.as_ptr())' "$RUST"
run_mutation "taskbar win: COM reference never released" src-tauri/src/taskbar.rs \
  'unsafe { (self.vtbl().release)(self.object.as_ptr()) };' 'let _ = self.vtbl();' "$RUST"
run_mutation "taskbar win: subclass swallows every message" src-tauri/src/taskbar.rs \
  'unsafe { ffi::DefSubclassProc(hwnd, msg, wparam, lparam) }' '{ let _ = (hwnd, lparam); 0 }' "$RUST"
run_mutation "taskbar win: clicks do not reach the UI" src-tauri/src/taskbar.rs \
  '(host.on_action)(action);' 'let _ = action;' "$RUST"
run_mutation "taskbar win: button-created message ignored" src-tauri/src/taskbar.rs \
  'if msg == host.button_created {' 'if false {' "$RUST"
run_mutation "taskbar win: window destruction keeps the host" src-tauri/src/taskbar.rs \
  'let host = HOST.with(|slot| slot.borrow_mut().take());' 'let host = current_host();' "$RUST"
run_mutation "taskbar win: buttons lose their flags mask" src-tauri/src/taskbar.rs \
  'dw_mask: ffi::THB_ICON | ffi::THB_TOOLTIP | ffi::THB_FLAGS,' 'dw_mask: ffi::THB_ICON | ffi::THB_TOOLTIP,' "$RUST"
run_mutation "taskbar win: buttons get the wrong icon" src-tauri/src/taskbar.rs \
  'Glyph::Play => self.play,' 'Glyph::Play => self.pause,' "$RUST"
run_mutation "taskbar win: DIB rows are bottom-up" src-tauri/src/taskbar.rs \
  'info.header.bi_height = -(size as i32); // negative: top-down rows' 'info.header.bi_height = size as i32;' "$RUST"
run_mutation "taskbar win: failed subclass keeps the host" src-tauri/src/taskbar.rs \
  '            HOST.with(|slot| *slot.borrow_mut() = None);
            return Err("SetWindowSubclass falló".into());' '            return Err("SetWindowSubclass falló".into());' "$RUST"
