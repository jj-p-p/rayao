//! Previous, play/pause and next buttons on the taskbar thumbnail (ADR-0015).
//!
//! The pure parts (glyph rasterizer, id translation, the state machine that
//! remembers the play state until the buttons exist) compile everywhere and are
//! covered by tests. The COM and subclassing glue lives in `win`, and other
//! platforms get no-ops.
//!
//! All Win32 work happens on the thread that owns the window: `SetWindowSubclass`
//! cannot cross threads, and that thread is the COM apartment of `ITaskbarList3`.
//! A COM call can dispatch sent messages while it waits for Explorer, so the
//! subclass procedure can be re-entered in the middle of one. That is why no
//! `RefCell` borrow is ever held across a COM call and the state is a `Cell`.

use serde::Serialize;
use std::cell::Cell;

pub const TASKBAR_EVENT: &str = "rayao://taskbar";

/// Notification code in the high word of `wParam` (`THBN_CLICKED` in shobjidl).
const THBN_CLICKED: u32 = 0x1800;

const BUTTON_PREVIOUS: u32 = 1;
const BUTTON_TOGGLE: u32 = 2;
const BUTTON_NEXT: u32 = 3;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum ThumbAction {
    Previous,
    Toggle,
    Next,
}

/// Payload of `TASKBAR_EVENT`.
#[derive(Debug, Clone, Copy, Serialize)]
pub struct TaskbarEvent {
    pub action: ThumbAction,
}

#[cfg_attr(not(windows), allow(dead_code))]
fn action_for_button(id: u32) -> Option<ThumbAction> {
    match id {
        BUTTON_PREVIOUS => Some(ThumbAction::Previous),
        BUTTON_TOGGLE => Some(ThumbAction::Toggle),
        BUTTON_NEXT => Some(ThumbAction::Next),
        _ => None,
    }
}

/// Reads a `WM_COMMAND` `wParam`. Anything but a thumbnail click (menus and
/// accelerators use the same message) is not ours.
#[cfg_attr(not(windows), allow(dead_code))]
fn click_from_wparam(wparam: usize) -> Option<ThumbAction> {
    let code = ((wparam >> 16) & 0xFFFF) as u32;
    let id = (wparam & 0xFFFF) as u32;
    if code != THBN_CLICKED {
        return None;
    }
    action_for_button(id)
}

// ---------------------------------------------------------------- buttons

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[cfg_attr(not(windows), allow(dead_code))]
enum Glyph {
    Previous,
    Play,
    Pause,
    Next,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[cfg_attr(not(windows), allow(dead_code))]
struct ButtonSpec {
    id: u32,
    glyph: Glyph,
    tip: &'static str,
}

/// The toolbar, left to right. `ThumbBarAddButtons` fixes this order for good.
#[cfg_attr(not(windows), allow(dead_code))]
fn button_specs(playing: bool) -> [ButtonSpec; 3] {
    let center = if playing {
        ButtonSpec {
            id: BUTTON_TOGGLE,
            glyph: Glyph::Pause,
            tip: "Pausar",
        }
    } else {
        ButtonSpec {
            id: BUTTON_TOGGLE,
            glyph: Glyph::Play,
            tip: "Reproducir",
        }
    };
    [
        ButtonSpec {
            id: BUTTON_PREVIOUS,
            glyph: Glyph::Previous,
            tip: "Anterior",
        },
        center,
        ButtonSpec {
            id: BUTTON_NEXT,
            glyph: Glyph::Next,
            tip: "Siguiente",
        },
    ]
}

/// `THUMBBUTTON.szTip`: UTF-16, truncated so the terminating NUL always fits.
#[cfg_attr(not(windows), allow(dead_code))]
fn tip_buffer(text: &str) -> [u16; 260] {
    let mut out = [0u16; 260];
    for (slot, unit) in out.iter_mut().take(259).zip(text.encode_utf16()) {
        *slot = unit;
    }
    out
}

// ---------------------------------------------------------------- rasterizer

/// Vertical extent shared by every glyph, in unit coordinates.
const GLYPH_TOP: f32 = 0.15;
const GLYPH_BOTTOM: f32 = 0.85;

/// Samples per pixel side. The glyphs have slanted edges, so hard edges would
/// look jagged at the 16 px they are shown at.
const SUBSAMPLES: u32 = 4;

fn in_bar(x: f32, y: f32, left: f32, right: f32) -> bool {
    (left..=right).contains(&x) && (GLYPH_TOP..=GLYPH_BOTTOM).contains(&y)
}

/// Triangle pointing right, with a vertical base and its apex at mid height.
fn in_triangle(x: f32, y: f32, base: f32, apex: f32) -> bool {
    let t = (x - base) / (apex - base);
    if !(0.0..=1.0).contains(&t) {
        return false;
    }
    let half = (GLYPH_BOTTOM - GLYPH_TOP) / 2.0;
    (y - 0.5).abs() <= half * (1.0 - t)
}

fn inside(glyph: Glyph, x: f32, y: f32) -> bool {
    match glyph {
        Glyph::Play => in_triangle(x, y, 0.24, 0.84),
        Glyph::Pause => in_bar(x, y, 0.22, 0.42) || in_bar(x, y, 0.58, 0.78),
        Glyph::Next => in_triangle(x, y, 0.16, 0.64) || in_bar(x, y, 0.70, 0.84),
        Glyph::Previous => inside(Glyph::Next, 1.0 - x, y),
    }
}

/// White glyph on transparent, top-down RGBA, `size * size * 4` bytes. Alpha is
/// straight (not premultiplied), which is what a 32-bit icon carries.
#[cfg_attr(not(windows), allow(dead_code))]
fn rasterize(glyph: Glyph, size: u32) -> Vec<u8> {
    let mut out = Vec::with_capacity((size * size * 4) as usize);
    let side = size as f32;
    let total = SUBSAMPLES * SUBSAMPLES;
    for py in 0..size {
        for px in 0..size {
            let mut covered = 0;
            for sy in 0..SUBSAMPLES {
                for sx in 0..SUBSAMPLES {
                    let x = (px as f32 + (sx as f32 + 0.5) / SUBSAMPLES as f32) / side;
                    let y = (py as f32 + (sy as f32 + 0.5) / SUBSAMPLES as f32) / side;
                    if inside(glyph, x, y) {
                        covered += 1;
                    }
                }
            }
            let alpha = (covered * 255 + total / 2) / total;
            out.extend_from_slice(&[255, 255, 255, alpha as u8]);
        }
    }
    out
}

/// GDI wants BGRA.
#[cfg_attr(not(windows), allow(dead_code))]
fn rgba_to_bgra(rgba: &[u8]) -> Vec<u8> {
    let mut out = rgba.to_vec();
    for px in out.chunks_exact_mut(4) {
        px.swap(0, 2);
    }
    out
}

/// Icon side from `GetSystemMetrics`, which answers 0 on failure.
#[cfg_attr(not(windows), allow(dead_code))]
fn icon_size(metric: i32) -> u32 {
    if metric <= 0 {
        16
    } else {
        (metric as u32).clamp(16, 256)
    }
}

/// Bytes of a 1-bit `CreateBitmap` buffer: its rows are aligned to 16 bits.
#[cfg_attr(not(windows), allow(dead_code))]
fn mask_len(size: u32) -> usize {
    (size.div_ceil(16) * 2 * size) as usize
}

// ---------------------------------------------------------------- state

/// What the UI asked for and what the toolbar shows. `shown` is `None` while
/// there are no buttons: before the taskbar button exists, or once Explorer
/// restarted and took them away.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[cfg_attr(not(windows), allow(dead_code))]
struct ThumbState {
    playing: bool,
    shown: Option<bool>,
}

#[cfg_attr(not(windows), allow(dead_code))]
impl ThumbState {
    const fn new() -> Self {
        Self {
            playing: false,
            shown: None,
        }
    }

    /// The value the toolbar must be updated to, if it exists and is out of date.
    fn pending(self) -> Option<bool> {
        match self.shown {
            Some(shown) if shown != self.playing => Some(self.playing),
            _ => None,
        }
    }
}

/// The two `ITaskbarList3` calls, apart so the logic below can be tested.
#[cfg_attr(not(windows), allow(dead_code))]
trait ThumbBar {
    fn add(&self, playing: bool) -> Result<(), String>;
    fn update(&self, playing: bool) -> Result<(), String>;
}

#[cfg_attr(not(windows), allow(dead_code))]
fn record_playing(state: &Cell<ThumbState>, playing: bool) {
    let mut s = state.get();
    s.playing = playing;
    state.set(s);
}

#[cfg_attr(not(windows), allow(dead_code))]
fn mark_shown(state: &Cell<ThumbState>, playing: bool) {
    let mut s = state.get();
    s.shown = Some(playing);
    state.set(s);
}

/// Brings the toolbar up to date. The state is read again after every call
/// because the UI may have changed it while COM was dispatching messages.
#[cfg_attr(not(windows), allow(dead_code))]
fn reconcile(state: &Cell<ThumbState>, bar: &impl ThumbBar) -> Result<(), String> {
    while let Some(playing) = state.get().pending() {
        bar.update(playing)?;
        mark_shown(state, playing);
    }
    Ok(())
}

/// The UI changed the play state. Without buttons this only remembers it.
#[cfg_attr(not(windows), allow(dead_code))]
fn change_playing(
    state: &Cell<ThumbState>,
    playing: bool,
    bar: &impl ThumbBar,
) -> Result<(), String> {
    record_playing(state, playing);
    reconcile(state, bar)
}

/// A taskbar button appeared: a new one, or Explorer restarted and any previous
/// toolbar is gone. The add may be turned down, or do nothing, when a toolbar
/// already exists, and only `ThumbBarUpdateButtons` alters one. So both calls
/// always go out, and either one succeeding counts.
#[cfg_attr(not(windows), allow(dead_code))]
fn publish_buttons(state: &Cell<ThumbState>, bar: &impl ThumbBar) -> Result<(), String> {
    let mut s = state.get();
    s.shown = None;
    state.set(s);
    let playing = s.playing;
    let added = bar.add(playing);
    let updated = bar.update(playing);
    if let (Err(add_err), Err(update_err)) = (&added, &updated) {
        return Err(format!(
            "ThumbBarAddButtons: {add_err}; ThumbBarUpdateButtons: {update_err}"
        ));
    }
    mark_shown(state, playing);
    reconcile(state, bar)
}

// ---------------------------------------------------------------- entry points

/// Installs the toolbar on the main window. Call from `setup`, which runs on the
/// thread that owns the window. A failure is logged and the app goes on without
/// buttons.
pub fn install(app: &tauri::AppHandle) {
    #[cfg(windows)]
    win::install(app);
    #[cfg(not(windows))]
    let _ = app;
}

/// Tells the toolbar whether music is playing. May be called at any moment,
/// even before the buttons exist: the value is remembered and applied then.
#[tauri::command]
pub fn taskbar_set_playing(app: tauri::AppHandle, playing: bool) {
    #[cfg(windows)]
    win::set_playing(&app, playing);
    #[cfg(not(windows))]
    let _ = (app, playing);
}

// ---------------------------------------------------------------- Win32 declarations

/// Hand-written Win32 and COM declarations, so the feature adds no crate
/// (ADR-0015). Layouts, GUIDs, constants and the vtable order were checked
/// against the headers of Windows SDK 10.0.26100; the tests pin them.
#[cfg(windows)]
mod ffi {
    use std::ffi::c_void;

    pub type Hwnd = *mut c_void;
    pub type Hicon = *mut c_void;
    pub type Hbitmap = *mut c_void;
    pub type Hgdiobj = *mut c_void;
    pub type Hdc = *mut c_void;
    pub type Hresult = i32;
    pub type Bool = i32;

    pub const WM_NCDESTROY: u32 = 0x0082;
    pub const WM_COMMAND: u32 = 0x0111;
    pub const SM_CXSMICON: i32 = 49;
    pub const COINIT_APARTMENTTHREADED: u32 = 0x2;
    pub const CLSCTX_INPROC_SERVER: u32 = 0x1;
    pub const BI_RGB: u32 = 0;
    pub const DIB_RGB_COLORS: u32 = 0;
    pub const THB_ICON: u32 = 0x2;
    pub const THB_TOOLTIP: u32 = 0x4;
    pub const THB_FLAGS: u32 = 0x8;
    pub const THBF_ENABLED: u32 = 0;

    #[repr(C)]
    #[derive(Debug, Clone, Copy, PartialEq, Eq)]
    pub struct Guid {
        pub data1: u32,
        pub data2: u16,
        pub data3: u16,
        pub data4: [u8; 8],
    }

    /// 56FDF344-FD6D-11d0-958A-006097C9A090
    pub const CLSID_TASKBAR_LIST: Guid = Guid {
        data1: 0x56FD_F344,
        data2: 0xFD6D,
        data3: 0x11D0,
        data4: [0x95, 0x8A, 0x00, 0x60, 0x97, 0xC9, 0xA0, 0x90],
    };

    /// ea1afb91-9e28-4b86-90e9-9e9f8a5eefaf
    pub const IID_ITASKBAR_LIST3: Guid = Guid {
        data1: 0xEA1A_FB91,
        data2: 0x9E28,
        data3: 0x4B86,
        data4: [0x90, 0xE9, 0x9E, 0x9F, 0x8A, 0x5E, 0xEF, 0xAF],
    };

    /// The SDK wraps this struct in pshpack8. No member is wider than 8 bytes, so
    /// that is natural alignment and plain `repr(C)`, not `packed`.
    #[repr(C)]
    #[derive(Clone, Copy)]
    pub struct ThumbButton {
        pub dw_mask: u32,
        pub i_id: u32,
        pub i_bitmap: u32,
        pub h_icon: Hicon,
        pub sz_tip: [u16; 260],
        pub dw_flags: u32,
    }

    #[repr(C)]
    #[derive(Clone, Copy)]
    pub struct IconInfo {
        pub f_icon: Bool,
        pub x_hotspot: u32,
        pub y_hotspot: u32,
        pub hbm_mask: Hbitmap,
        pub hbm_color: Hbitmap,
    }

    #[repr(C)]
    #[derive(Clone, Copy, Default)]
    pub struct BitmapInfoHeader {
        pub bi_size: u32,
        pub bi_width: i32,
        pub bi_height: i32,
        pub bi_planes: u16,
        pub bi_bit_count: u16,
        pub bi_compression: u32,
        pub bi_size_image: u32,
        pub bi_x_pels_per_meter: i32,
        pub bi_y_pels_per_meter: i32,
        pub bi_clr_used: u32,
        pub bi_clr_important: u32,
    }

    #[repr(C)]
    #[derive(Clone, Copy, Default)]
    pub struct BitmapInfo {
        pub header: BitmapInfoHeader,
        pub colors: [u32; 1],
    }

    pub type ThumbBarButtonsFn =
        unsafe extern "system" fn(*mut c_void, Hwnd, u32, *const ThumbButton) -> Hresult;

    /// `ITaskbarList3Vtbl` slot by slot: IUnknown (0-2), ITaskbarList (3-7),
    /// ITaskbarList2 (8), ITaskbarList3 (9-20). Slots we never call stay as `usize`
    /// placeholders, the same size as a function pointer.
    #[repr(C)]
    #[allow(dead_code)]
    pub struct ITaskbarList3Vtbl {
        pub query_interface: usize,
        pub add_ref: usize,
        pub release: unsafe extern "system" fn(*mut c_void) -> u32,
        pub hr_init: unsafe extern "system" fn(*mut c_void) -> Hresult,
        pub add_tab: usize,
        pub delete_tab: usize,
        pub activate_tab: usize,
        pub set_active_alt: usize,
        pub mark_fullscreen_window: usize,
        pub set_progress_value: usize,
        pub set_progress_state: usize,
        pub register_tab: usize,
        pub unregister_tab: usize,
        pub set_tab_order: usize,
        pub set_tab_active: usize,
        pub thumb_bar_add_buttons: ThumbBarButtonsFn,
        pub thumb_bar_update_buttons: ThumbBarButtonsFn,
        pub thumb_bar_set_image_list: usize,
        pub set_overlay_icon: usize,
        pub set_thumbnail_tooltip: usize,
        pub set_thumbnail_clip: usize,
    }

    pub type SubclassProc =
        unsafe extern "system" fn(Hwnd, u32, usize, isize, usize, usize) -> isize;

    #[link(name = "user32")]
    extern "system" {
        pub fn RegisterWindowMessageW(name: *const u16) -> u32;
        pub fn GetSystemMetrics(index: i32) -> i32;
        pub fn IsWindowVisible(hwnd: Hwnd) -> Bool;
        pub fn CreateIconIndirect(info: *const IconInfo) -> Hicon;
        pub fn DestroyIcon(icon: Hicon) -> Bool;
    }

    #[link(name = "gdi32")]
    extern "system" {
        pub fn CreateDIBSection(
            hdc: Hdc,
            info: *const BitmapInfo,
            usage: u32,
            bits: *mut *mut c_void,
            section: *mut c_void,
            offset: u32,
        ) -> Hbitmap;
        pub fn CreateBitmap(
            width: i32,
            height: i32,
            planes: u32,
            bit_count: u32,
            bits: *const c_void,
        ) -> Hbitmap;
        pub fn DeleteObject(object: Hgdiobj) -> Bool;
    }

    #[link(name = "ole32")]
    extern "system" {
        pub fn CoInitializeEx(reserved: *mut c_void, flags: u32) -> Hresult;
        pub fn CoCreateInstance(
            clsid: *const Guid,
            outer: *mut c_void,
            context: u32,
            iid: *const Guid,
            out: *mut *mut c_void,
        ) -> Hresult;
    }

    #[link(name = "comctl32")]
    extern "system" {
        pub fn SetWindowSubclass(
            hwnd: Hwnd,
            proc_: SubclassProc,
            id: usize,
            ref_data: usize,
        ) -> Bool;
        pub fn RemoveWindowSubclass(hwnd: Hwnd, proc_: SubclassProc, id: usize) -> Bool;
        pub fn DefSubclassProc(hwnd: Hwnd, msg: u32, wparam: usize, lparam: isize) -> isize;
    }
}

// ---------------------------------------------------------------- Win32 glue

#[cfg(windows)]
mod win {
    use super::ffi::{self, Hbitmap, Hicon, Hresult, Hwnd};
    use super::*;
    use std::cell::RefCell;
    use std::ffi::c_void;
    use std::mem::{size_of, ManuallyDrop};
    use std::panic::{catch_unwind, AssertUnwindSafe};
    use std::ptr::{null_mut, NonNull};
    use std::rc::Rc;
    use tauri::{Emitter, Manager};

    const SUBCLASS_ID: usize = 0x5241_5941;

    /// `SUCCEEDED(hr)`: S_FALSE and other positive codes are successes too.
    pub(super) fn check(hr: Hresult) -> Result<(), String> {
        if hr >= 0 {
            Ok(())
        } else {
            Err(format!("HRESULT 0x{:08X}", hr as u32))
        }
    }

    pub(super) fn wide(text: &str) -> Vec<u16> {
        text.encode_utf16().chain(std::iter::once(0)).collect()
    }

    // ------------------------------------------------ COM

    /// An owned `ITaskbarList3` reference, released exactly once on drop.
    pub(super) struct TaskbarList {
        object: NonNull<c_void>,
    }

    impl TaskbarList {
        /// # Safety
        /// `object` must be a live COM object with the `ITaskbarList3` layout whose
        /// reference passes to the returned value.
        pub(super) unsafe fn from_raw(object: NonNull<c_void>) -> Self {
            Self { object }
        }

        pub(super) fn create() -> Result<Self, String> {
            let mut out: *mut c_void = null_mut();
            // SAFETY: both GUIDs and `out` are valid for the call. On success `out`
            // holds an ITaskbarList3 reference, as IID_ITASKBAR_LIST3 asks.
            let hr = unsafe {
                ffi::CoCreateInstance(
                    &ffi::CLSID_TASKBAR_LIST,
                    null_mut(),
                    ffi::CLSCTX_INPROC_SERVER,
                    &ffi::IID_ITASKBAR_LIST3,
                    &mut out,
                )
            };
            check(hr).map_err(|e| format!("CoCreateInstance(TaskbarList): {e}"))?;
            let object = NonNull::new(out)
                .ok_or("CoCreateInstance(TaskbarList) devolvió un puntero nulo")?;
            // SAFETY: just created above, and this is its only owner.
            let list = unsafe { Self::from_raw(object) };
            // Wrapped before HrInit so a failure here still releases the object.
            // SAFETY: `object` is live; HrInit takes only the interface pointer.
            check(unsafe { (list.vtbl().hr_init)(list.object.as_ptr()) })
                .map_err(|e| format!("HrInit: {e}"))?;
            Ok(list)
        }

        fn vtbl(&self) -> &ffi::ITaskbarList3Vtbl {
            // SAFETY: a COM interface pointer points at a pointer to its vtable,
            // which outlives the reference this struct holds.
            unsafe { &**(self.object.as_ptr() as *const *const ffi::ITaskbarList3Vtbl) }
        }

        pub(super) fn add_buttons(
            &self,
            hwnd: Hwnd,
            buttons: &[ffi::ThumbButton; 3],
        ) -> Result<(), String> {
            // SAFETY: `object` is live and `buttons` holds the count passed, for the
            // whole call. The icons stay ours; the taskbar makes its own copies.
            check(unsafe {
                (self.vtbl().thumb_bar_add_buttons)(self.object.as_ptr(), hwnd, 3, buttons.as_ptr())
            })
        }

        pub(super) fn update_buttons(
            &self,
            hwnd: Hwnd,
            buttons: &[ffi::ThumbButton; 3],
        ) -> Result<(), String> {
            // SAFETY: as in `add_buttons`.
            check(unsafe {
                (self.vtbl().thumb_bar_update_buttons)(
                    self.object.as_ptr(),
                    hwnd,
                    3,
                    buttons.as_ptr(),
                )
            })
        }
    }

    impl Drop for TaskbarList {
        fn drop(&mut self) {
            // SAFETY: this struct owns one reference and gives it up here, once.
            unsafe { (self.vtbl().release)(self.object.as_ptr()) };
        }
    }

    // ------------------------------------------------ icons

    /// One HICON per glyph, destroyed with the host. The taskbar keeps its own
    /// copies, so these only have to live while they are being passed in.
    pub(super) struct Icons {
        previous: Hicon,
        play: Hicon,
        pause: Hicon,
        next: Hicon,
    }

    impl Icons {
        pub(super) fn create(size: u32) -> Result<Self, String> {
            // Fields fill in one by one so Drop frees whatever was made before a failure.
            let mut icons = Self {
                previous: null_mut(),
                play: null_mut(),
                pause: null_mut(),
                next: null_mut(),
            };
            icons.previous = create_icon(Glyph::Previous, size)?;
            icons.play = create_icon(Glyph::Play, size)?;
            icons.pause = create_icon(Glyph::Pause, size)?;
            icons.next = create_icon(Glyph::Next, size)?;
            Ok(icons)
        }

        pub(super) fn get(&self, glyph: Glyph) -> Hicon {
            match glyph {
                Glyph::Previous => self.previous,
                Glyph::Play => self.play,
                Glyph::Pause => self.pause,
                Glyph::Next => self.next,
            }
        }
    }

    impl Drop for Icons {
        fn drop(&mut self) {
            for icon in [self.previous, self.play, self.pause, self.next] {
                if !icon.is_null() {
                    // SAFETY: created by CreateIconIndirect and owned only by this struct.
                    unsafe { ffi::DestroyIcon(icon) };
                }
            }
        }
    }

    /// A GDI bitmap deleted on every way out of `create_icon`.
    struct OwnedBitmap(Hbitmap);

    impl Drop for OwnedBitmap {
        fn drop(&mut self) {
            // SAFETY: created by this module and not selected into any DC.
            unsafe { ffi::DeleteObject(self.0) };
        }
    }

    pub(super) fn bitmap_info(size: u32) -> ffi::BitmapInfo {
        let mut info = ffi::BitmapInfo::default();
        info.header.bi_size = size_of::<ffi::BitmapInfoHeader>() as u32;
        info.header.bi_width = size as i32;
        info.header.bi_height = -(size as i32); // negative: top-down rows
        info.header.bi_planes = 1;
        info.header.bi_bit_count = 32;
        info.header.bi_compression = ffi::BI_RGB;
        info
    }

    fn create_color_bitmap(size: u32, bgra: &[u8]) -> Result<OwnedBitmap, String> {
        let info = bitmap_info(size);
        let mut bits: *mut c_void = null_mut();
        // SAFETY: `info` and `bits` outlive the call; no DC or section is needed.
        let handle = unsafe {
            ffi::CreateDIBSection(
                null_mut(),
                &info,
                ffi::DIB_RGB_COLORS,
                &mut bits,
                null_mut(),
                0,
            )
        };
        if handle.is_null() {
            return Err("CreateDIBSection falló".into());
        }
        let bitmap = OwnedBitmap(handle);
        if bits.is_null() {
            return Err("CreateDIBSection no devolvió píxeles".into());
        }
        debug_assert_eq!(bgra.len(), (size * size * 4) as usize);
        // SAFETY: a 32-bit size * size DIB has exactly the bytes of `bgra`, and the
        // section's memory does not overlap a Vec the caller owns.
        unsafe { std::ptr::copy_nonoverlapping(bgra.as_ptr(), bits as *mut u8, bgra.len()) };
        Ok(bitmap)
    }

    /// The AND mask stays zeroed: with an alpha channel the alpha decides.
    fn create_mask_bitmap(size: u32) -> Result<OwnedBitmap, String> {
        let zeros = vec![0u8; mask_len(size)];
        // SAFETY: `zeros` has the word-aligned length GDI reads for this size, and
        // GDI copies it during the call.
        let handle = unsafe {
            ffi::CreateBitmap(
                size as i32,
                size as i32,
                1,
                1,
                zeros.as_ptr() as *const c_void,
            )
        };
        if handle.is_null() {
            return Err("CreateBitmap falló".into());
        }
        Ok(OwnedBitmap(handle))
    }

    pub(super) fn create_icon(glyph: Glyph, size: u32) -> Result<Hicon, String> {
        let color = create_color_bitmap(size, &rgba_to_bgra(&rasterize(glyph, size)))?;
        let mask = create_mask_bitmap(size)?;
        let info = ffi::IconInfo {
            f_icon: 1,
            x_hotspot: 0,
            y_hotspot: 0,
            hbm_mask: mask.0,
            hbm_color: color.0,
        };
        // SAFETY: `info` is valid for the call. It copies both bitmaps, which are
        // still ours and get deleted when they go out of scope.
        let icon = unsafe { ffi::CreateIconIndirect(&info) };
        if icon.is_null() {
            return Err("CreateIconIndirect falló".into());
        }
        Ok(icon)
    }

    // ------------------------------------------------ host

    pub(super) struct Host {
        hwnd: Hwnd,
        /// The id `RegisterWindowMessageW` gave to "TaskbarButtonCreated".
        button_created: u32,
        icons: Icons,
        list: RefCell<Option<Rc<TaskbarList>>>,
        on_action: Box<dyn Fn(ThumbAction)>,
        log: Box<dyn Fn(&str)>,
    }

    thread_local! {
        static STATE: Cell<ThumbState> = const { Cell::new(ThumbState::new()) };
        // ManuallyDrop means no TLS destructor: if the process exits with the window
        // still alive, nothing calls into COM during teardown, and a message can
        // never find this slot already destroyed.
        static HOST: ManuallyDrop<RefCell<Option<Rc<Host>>>> =
            const { ManuallyDrop::new(RefCell::new(None)) };
    }

    fn current_host() -> Option<Rc<Host>> {
        HOST.with(|slot| slot.borrow().clone())
    }

    pub(super) fn thumb_buttons(icons: &Icons, playing: bool) -> [ffi::ThumbButton; 3] {
        button_specs(playing).map(|spec| ffi::ThumbButton {
            dw_mask: ffi::THB_ICON | ffi::THB_TOOLTIP | ffi::THB_FLAGS,
            i_id: spec.id,
            i_bitmap: 0,
            h_icon: icons.get(spec.glyph),
            sz_tip: tip_buffer(spec.tip),
            dw_flags: ffi::THBF_ENABLED,
        })
    }

    struct ComBar<'a> {
        host: &'a Host,
        list: Rc<TaskbarList>,
    }

    impl ThumbBar for ComBar<'_> {
        fn add(&self, playing: bool) -> Result<(), String> {
            self.list
                .add_buttons(self.host.hwnd, &thumb_buttons(&self.host.icons, playing))
        }

        fn update(&self, playing: bool) -> Result<(), String> {
            self.list
                .update_buttons(self.host.hwnd, &thumb_buttons(&self.host.icons, playing))
        }
    }

    impl Host {
        /// The cached `ITaskbarList3`, or a new one. The borrow ends before any
        /// call goes out to COM, which may re-enter the subclass procedure.
        fn bar(&self) -> Result<ComBar<'_>, String> {
            let cached = self.list.borrow().clone();
            let list = match cached {
                Some(list) => list,
                None => {
                    let list = Rc::new(TaskbarList::create()?);
                    *self.list.borrow_mut() = Some(list.clone());
                    list
                }
            };
            Ok(ComBar { host: self, list })
        }

        fn publish(&self) -> Result<(), String> {
            // A new instance every time: the old one may have been talking to an
            // Explorer that no longer exists.
            let stale = self.list.borrow_mut().take();
            drop(stale);
            let bar = self.bar()?;
            STATE.with(|state| publish_buttons(state, &bar))
        }
    }

    fn on_message(hwnd: Hwnd, msg: u32, wparam: usize) {
        if msg == ffi::WM_NCDESTROY {
            // SAFETY: same window, procedure and id as the install. The window is
            // going away, so a failure here has no consequence.
            unsafe { ffi::RemoveWindowSubclass(hwnd, subclass_proc, SUBCLASS_ID) };
            // Dropping the host releases COM and destroys the icons.
            let host = HOST.with(|slot| slot.borrow_mut().take());
            drop(host);
            STATE.with(|state| {
                let mut s = state.get();
                s.shown = None;
                state.set(s);
            });
            return;
        }
        let Some(host) = current_host() else { return };
        if msg == host.button_created {
            if let Err(e) = host.publish() {
                (host.log)(&format!("no se pudieron crear los botones: {e}"));
            }
        } else if msg == ffi::WM_COMMAND {
            if let Some(action) = click_from_wparam(wparam) {
                (host.on_action)(action);
            }
        }
    }

    /// Whatever happens in here, the message goes on to the original procedure,
    /// and a panic must not unwind across this `extern "system"` boundary.
    ///
    /// # Safety
    /// Only Windows calls it, through the subclass chain installed by `install`, with the
    /// arguments of a message sent to the subclassed window on its own thread.
    unsafe extern "system" fn subclass_proc(
        hwnd: Hwnd,
        msg: u32,
        wparam: usize,
        lparam: isize,
        _id: usize,
        _ref_data: usize,
    ) -> isize {
        if catch_unwind(AssertUnwindSafe(|| on_message(hwnd, msg, wparam))).is_err() {
            eprintln!("barra de tareas: fallo interno al procesar el mensaje {msg}");
        }
        // SAFETY: forwards the arguments received, from inside the subclass chain.
        unsafe { ffi::DefSubclassProc(hwnd, msg, wparam, lparam) }
    }

    pub(super) fn init_com() {
        // SAFETY: the same call wry makes on this thread. An apartment that already
        // exists is not an error for us, and it stays open for the app's life.
        let _ = unsafe { ffi::CoInitializeEx(null_mut(), ffi::COINIT_APARTMENTTHREADED) };
    }

    pub(super) fn attach(
        hwnd: Hwnd,
        on_action: Box<dyn Fn(ThumbAction)>,
        log: Box<dyn Fn(&str)>,
    ) -> Result<(), String> {
        init_com();

        // SAFETY: no pointers involved.
        let metric = unsafe { ffi::GetSystemMetrics(ffi::SM_CXSMICON) };
        let icons = Icons::create(icon_size(metric))?;
        let name = wide("TaskbarButtonCreated");
        // SAFETY: `name` is NUL-terminated and outlives the call.
        let button_created = unsafe { ffi::RegisterWindowMessageW(name.as_ptr()) };
        if button_created == 0 {
            return Err("RegisterWindowMessageW falló".into());
        }

        let host = Rc::new(Host {
            hwnd,
            button_created,
            icons,
            list: RefCell::new(None),
            on_action,
            log,
        });
        HOST.with(|slot| *slot.borrow_mut() = Some(host.clone()));
        // SAFETY: `hwnd` is live and belongs to this thread; the procedure takes
        // its data from HOST, so there is no reference data to keep alive.
        if unsafe { ffi::SetWindowSubclass(hwnd, subclass_proc, SUBCLASS_ID, 0) } == 0 {
            HOST.with(|slot| *slot.borrow_mut() = None);
            return Err("SetWindowSubclass falló".into());
        }

        // tao shows the window before wry creates the webview, and wry pumps
        // messages while it waits, so TaskbarButtonCreated may already have gone
        // by. If the button is not there yet this has no lasting effect (an S_OK
        // here does not prove a button exists, see ADR-0015) and the message repeats it.
        // SAFETY: `hwnd` is live.
        if unsafe { ffi::IsWindowVisible(hwnd) } != 0 {
            if let Err(e) = host.publish() {
                (host.log)(&format!("botones pendientes de TaskbarButtonCreated: {e}"));
            }
        }
        Ok(())
    }

    /// Applies a play state on the window's thread.
    pub(super) fn apply_playing(playing: bool) {
        STATE.with(|state| {
            record_playing(state, playing);
            // No buttons means nothing to update, so COM stays out of it.
            if state.get().pending().is_none() {
                return;
            }
            let Some(host) = current_host() else { return };
            let result = host
                .bar()
                .and_then(|bar| change_playing(state, playing, &bar));
            if let Err(e) = result {
                (host.log)(&format!("no se pudo actualizar el botón central: {e}"));
            }
        });
    }

    #[cfg(test)]
    pub(super) fn state_for_tests() -> ThumbState {
        STATE.with(|state| state.get())
    }

    #[cfg(test)]
    pub(super) fn has_host_for_tests() -> bool {
        current_host().is_some()
    }

    fn log_failure(app: &tauri::AppHandle, message: &str) {
        let entry = format!("[barra de tareas] {message}");
        eprintln!("{entry}");
        let _ = crate::frontend_log(app.clone(), entry);
    }

    pub(super) fn install(app: &tauri::AppHandle) {
        let Some(window) = app.get_webview_window("main") else {
            log_failure(
                app,
                "no existe la ventana principal; la app sigue sin botones",
            );
            return;
        };
        // `hwnd()` returns a type from Tauri's own `windows` dependency, which this
        // crate does not depend on; its public field is all we need from it.
        let hwnd: Hwnd = match window.hwnd() {
            Ok(handle) => handle.0 as Hwnd,
            Err(e) => {
                log_failure(
                    app,
                    &format!("no se obtuvo el HWND: {e}; la app sigue sin botones"),
                );
                return;
            }
        };
        let emit_app = app.clone();
        let on_action = Box::new(move |action: ThumbAction| {
            // We may be inside a message sent during some other call on this
            // thread, so the event goes out from elsewhere and the runtime queues it.
            let app = emit_app.clone();
            tauri::async_runtime::spawn(async move {
                if let Err(e) = app.emit(TASKBAR_EVENT, TaskbarEvent { action }) {
                    log_failure(&app, &format!("no se pudo avisar a la interfaz: {e}"));
                }
            });
        });
        let log_app = app.clone();
        let log = Box::new(move |message: &str| log_failure(&log_app, message));
        if let Err(e) = attach(hwnd, on_action, log) {
            log_failure(app, &format!("{e}; la app sigue sin botones"));
        }
    }

    pub(super) fn set_playing(app: &tauri::AppHandle, playing: bool) {
        if let Err(e) = app.run_on_main_thread(move || apply_playing(playing)) {
            log_failure(app, &format!("no se pudo cambiar el estado: {e}"));
        }
    }
}

// ---------------------------------------------------------------- tests

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;

    fn alpha(pixels: &[u8], size: u32, x: u32, y: u32) -> u8 {
        pixels[((y * size + x) * 4 + 3) as usize]
    }

    // ------------------------------------------------ ids and payload

    #[test]
    fn button_ids_translate_to_actions() {
        assert_eq!(
            action_for_button(BUTTON_PREVIOUS),
            Some(ThumbAction::Previous)
        );
        assert_eq!(action_for_button(BUTTON_TOGGLE), Some(ThumbAction::Toggle));
        assert_eq!(action_for_button(BUTTON_NEXT), Some(ThumbAction::Next));
        assert_eq!(action_for_button(0), None);
        assert_eq!(action_for_button(4), None);
    }

    #[test]
    fn wparam_needs_the_thumbnail_click_code() {
        let click = |id: usize| ((THBN_CLICKED as usize) << 16) | id;
        assert_eq!(click_from_wparam(click(1)), Some(ThumbAction::Previous));
        assert_eq!(click_from_wparam(click(2)), Some(ThumbAction::Toggle));
        assert_eq!(click_from_wparam(click(3)), Some(ThumbAction::Next));
        assert_eq!(click_from_wparam(click(99)), None);
        // Same ids from a menu (code 0) or an accelerator (code 1) are not clicks.
        assert_eq!(click_from_wparam(2), None);
        assert_eq!(click_from_wparam((1 << 16) | 2), None);
    }

    #[test]
    #[cfg(target_pointer_width = "64")]
    fn wparam_ignores_bits_above_the_two_words() {
        let wparam = (1usize << 40) | ((THBN_CLICKED as usize) << 16) | 3;
        assert_eq!(click_from_wparam(wparam), Some(ThumbAction::Next));
    }

    #[test]
    fn event_payload_is_the_contract_with_the_ui() {
        assert_eq!(TASKBAR_EVENT, "rayao://taskbar");
        let json = |action| serde_json::to_string(&TaskbarEvent { action }).unwrap();
        assert_eq!(json(ThumbAction::Previous), r#"{"action":"previous"}"#);
        assert_eq!(json(ThumbAction::Toggle), r#"{"action":"toggle"}"#);
        assert_eq!(json(ThumbAction::Next), r#"{"action":"next"}"#);
    }

    // ------------------------------------------------ buttons

    #[test]
    fn center_button_offers_the_opposite_of_the_current_state() {
        let playing = button_specs(true)[1];
        assert_eq!(
            (playing.id, playing.glyph, playing.tip),
            (BUTTON_TOGGLE, Glyph::Pause, "Pausar")
        );
        let paused = button_specs(false)[1];
        assert_eq!(
            (paused.id, paused.glyph, paused.tip),
            (BUTTON_TOGGLE, Glyph::Play, "Reproducir")
        );
    }

    #[test]
    fn side_buttons_do_not_depend_on_the_state() {
        for playing in [false, true] {
            let [left, _, right] = button_specs(playing);
            assert_eq!(
                (left.id, left.glyph, left.tip),
                (BUTTON_PREVIOUS, Glyph::Previous, "Anterior")
            );
            assert_eq!(
                (right.id, right.glyph, right.tip),
                (BUTTON_NEXT, Glyph::Next, "Siguiente")
            );
        }
    }

    #[test]
    fn tip_is_utf16_and_always_terminated() {
        let tip = tip_buffer("Pausar");
        let expected: Vec<u16> = "Pausar".encode_utf16().collect();
        assert_eq!(&tip[..6], expected.as_slice());
        assert_eq!(tip[6], 0);

        let long = tip_buffer(&"x".repeat(500));
        assert_eq!(long[258], u16::from(b'x'));
        assert_eq!(long[259], 0);
    }

    // ------------------------------------------------ rasterizer

    #[test]
    fn rasterize_has_the_right_dimensions_and_is_white() {
        for size in [16, 20, 24, 32] {
            for glyph in [Glyph::Previous, Glyph::Play, Glyph::Pause, Glyph::Next] {
                let pixels = rasterize(glyph, size);
                assert_eq!(pixels.len(), (size * size * 4) as usize);
                assert!(pixels
                    .chunks_exact(4)
                    .all(|p| p[0] == 255 && p[1] == 255 && p[2] == 255));
            }
        }
        assert!(rasterize(Glyph::Play, 0).is_empty());
    }

    #[test]
    fn every_glyph_is_opaque_inside_and_clear_at_the_corners() {
        for glyph in [Glyph::Previous, Glyph::Play, Glyph::Pause, Glyph::Next] {
            let pixels = rasterize(glyph, 16);
            assert_eq!(
                pixels.chunks_exact(4).map(|p| p[3]).max(),
                Some(255),
                "{glyph:?}"
            );
            for (x, y) in [(0, 0), (15, 0), (0, 15), (15, 15)] {
                assert_eq!(alpha(&pixels, 16, x, y), 0, "{glyph:?} corner {x},{y}");
            }
        }
    }

    #[test]
    fn play_is_a_triangle_pointing_right() {
        let p = rasterize(Glyph::Play, 16);
        assert_eq!(alpha(&p, 16, 6, 8), 255);
        assert_eq!(alpha(&p, 16, 2, 8), 0);
        assert_eq!(alpha(&p, 16, 15, 8), 0);
        let column = |x| (0..16).filter(|&y| alpha(&p, 16, x, y) > 0).count();
        assert!(
            column(5) > column(11),
            "wider at the base than near the tip"
        );
    }

    #[test]
    fn pause_is_two_bars_with_a_gap() {
        let p = rasterize(Glyph::Pause, 16);
        assert_eq!(alpha(&p, 16, 5, 8), 255);
        assert_eq!(alpha(&p, 16, 10, 8), 255);
        assert_eq!(alpha(&p, 16, 7, 8), 0);
        assert_eq!(alpha(&p, 16, 8, 8), 0);
        assert_eq!(alpha(&p, 16, 5, 1), 0);
        assert_eq!(alpha(&p, 16, 5, 3), 255);
    }

    #[test]
    fn next_is_a_triangle_and_a_bar_with_a_gap() {
        let p = rasterize(Glyph::Next, 16);
        assert_eq!(alpha(&p, 16, 3, 8), 255);
        assert_eq!(alpha(&p, 16, 12, 8), 255);
        assert_eq!(alpha(&p, 16, 1, 8), 0);
        assert_eq!(alpha(&p, 16, 15, 8), 0);
        // Near the top the triangle has narrowed away but the bar is still there.
        assert_eq!(alpha(&p, 16, 8, 3), 0);
        assert_eq!(alpha(&p, 16, 12, 3), 255);
    }

    #[test]
    fn previous_mirrors_next() {
        for size in [16u32, 20, 24] {
            let next = rasterize(Glyph::Next, size);
            let previous = rasterize(Glyph::Previous, size);
            assert_ne!(next, previous);
            for y in 0..size {
                for x in 0..size {
                    assert_eq!(
                        alpha(&previous, size, x, y),
                        alpha(&next, size, size - 1 - x, y),
                        "size {size}, pixel {x},{y}"
                    );
                }
            }
        }
    }

    #[test]
    fn edges_are_antialiased() {
        let p = rasterize(Glyph::Play, 16);
        assert!(p.chunks_exact(4).any(|px| px[3] > 0 && px[3] < 255));
    }

    #[test]
    fn glyphs_scale_with_the_requested_size() {
        let p = rasterize(Glyph::Pause, 32);
        assert_eq!(alpha(&p, 32, 10, 16), 255);
        assert_eq!(alpha(&p, 32, 15, 16), 0);
        assert_eq!(alpha(&p, 32, 21, 16), 255);
    }

    #[test]
    fn bgra_swaps_red_and_blue_only() {
        assert_eq!(
            rgba_to_bgra(&[1, 2, 3, 4, 5, 6, 7, 8]),
            vec![3, 2, 1, 4, 7, 6, 5, 8]
        );
    }

    #[test]
    fn icon_size_follows_the_metric_within_limits() {
        assert_eq!(icon_size(0), 16);
        assert_eq!(icon_size(-4), 16);
        assert_eq!(icon_size(16), 16);
        assert_eq!(icon_size(20), 20);
        assert_eq!(icon_size(24), 24);
        assert_eq!(icon_size(400), 256);
    }

    #[test]
    fn mask_rows_are_word_aligned() {
        assert_eq!(mask_len(16), 32);
        assert_eq!(mask_len(17), 68);
        assert_eq!(mask_len(20), 80);
        assert_eq!(mask_len(24), 96);
        assert_eq!(mask_len(32), 128);
    }

    // ------------------------------------------------ state

    #[derive(Default)]
    struct FakeBar<'a> {
        calls: RefCell<Vec<(&'static str, bool)>>,
        add_fails: Cell<bool>,
        update_fails: Cell<bool>,
        /// Simulates the UI calling in while COM dispatches messages during an add.
        during_add: Option<(&'a Cell<ThumbState>, bool)>,
    }

    impl ThumbBar for FakeBar<'_> {
        fn add(&self, playing: bool) -> Result<(), String> {
            self.calls.borrow_mut().push(("add", playing));
            if let Some((state, value)) = self.during_add {
                // The same path the real command takes when it re-enters.
                let _ = change_playing(state, value, self);
            }
            if self.add_fails.get() {
                Err("add".into())
            } else {
                Ok(())
            }
        }

        fn update(&self, playing: bool) -> Result<(), String> {
            self.calls.borrow_mut().push(("update", playing));
            if self.update_fails.get() {
                Err("update".into())
            } else {
                Ok(())
            }
        }
    }

    fn fresh() -> Cell<ThumbState> {
        Cell::new(ThumbState::new())
    }

    #[test]
    fn state_set_before_the_buttons_exist_is_applied_when_they_appear() {
        let state = fresh();
        let bar = FakeBar::default();
        change_playing(&state, true, &bar).unwrap();
        assert!(
            bar.calls.borrow().is_empty(),
            "no buttons yet, nothing to call"
        );

        publish_buttons(&state, &bar).unwrap();
        assert_eq!(*bar.calls.borrow(), vec![("add", true), ("update", true)]);
        assert_eq!(state.get().shown, Some(true));
    }

    #[test]
    fn a_change_updates_existing_buttons_only_once() {
        let state = fresh();
        let bar = FakeBar::default();
        publish_buttons(&state, &bar).unwrap();
        change_playing(&state, true, &bar).unwrap();
        change_playing(&state, true, &bar).unwrap();
        assert_eq!(
            *bar.calls.borrow(),
            vec![("add", false), ("update", false), ("update", true)]
        );
    }

    #[test]
    fn explorer_restart_adds_the_buttons_again_with_the_current_state() {
        let state = fresh();
        let bar = FakeBar::default();
        publish_buttons(&state, &bar).unwrap();
        change_playing(&state, true, &bar).unwrap();
        bar.calls.borrow_mut().clear();

        publish_buttons(&state, &bar).unwrap();
        assert_eq!(*bar.calls.borrow(), vec![("add", true), ("update", true)]);
    }

    #[test]
    fn a_failed_update_after_a_good_add_still_counts() {
        let state = fresh();
        let bar = FakeBar::default();
        bar.update_fails.set(true);
        publish_buttons(&state, &bar).unwrap();
        assert_eq!(state.get().shown, Some(false));
    }

    #[test]
    fn a_refused_add_falls_back_to_update() {
        let state = fresh();
        let bar = FakeBar::default();
        bar.add_fails.set(true);
        publish_buttons(&state, &bar).unwrap();
        assert_eq!(*bar.calls.borrow(), vec![("add", false), ("update", false)]);
        assert_eq!(state.get().shown, Some(false));
    }

    #[test]
    fn with_no_taskbar_button_nothing_is_marked_as_shown_and_a_later_try_works() {
        let state = fresh();
        let bar = FakeBar::default();
        bar.add_fails.set(true);
        bar.update_fails.set(true);
        record_playing(&state, true);

        let err = publish_buttons(&state, &bar).unwrap_err();
        assert!(
            err.contains("ThumbBarAddButtons") && err.contains("ThumbBarUpdateButtons"),
            "{err}"
        );
        assert_eq!(state.get().shown, None);
        assert!(state.get().playing, "the wish survives the failure");

        bar.add_fails.set(false);
        publish_buttons(&state, &bar).unwrap();
        assert_eq!(state.get().shown, Some(true));
    }

    #[test]
    fn a_lost_toolbar_is_not_updated_while_the_new_one_is_being_added() {
        let state = fresh();
        let plain = FakeBar::default();
        publish_buttons(&state, &plain).unwrap();

        // Buttons existed, Explorer restarted, and the UI calls during the add:
        // that must only be remembered, then applied once the add is done.
        let bar = FakeBar {
            during_add: Some((&state, true)),
            ..FakeBar::default()
        };
        publish_buttons(&state, &bar).unwrap();
        assert_eq!(
            *bar.calls.borrow(),
            vec![("add", false), ("update", false), ("update", true)]
        );
        assert_eq!(
            state.get(),
            ThumbState {
                playing: true,
                shown: Some(true)
            }
        );
    }

    #[test]
    fn a_failed_update_is_retried_by_the_next_change() {
        let state = fresh();
        let bar = FakeBar::default();
        publish_buttons(&state, &bar).unwrap();

        bar.update_fails.set(true);
        assert!(change_playing(&state, true, &bar).is_err());
        assert_eq!(
            state.get().shown,
            Some(false),
            "the toolbar still shows the old state"
        );

        bar.update_fails.set(false);
        change_playing(&state, true, &bar).unwrap();
        assert_eq!(state.get().shown, Some(true));
    }
}

/// The real Win32 glue on a message-only window: it has no taskbar button and
/// never shows, so nothing appears on screen. Explorer answers S_OK for such a
/// window, against what the documentation suggests, so no test here relies on
/// the answer it gives for one (ADR-0015).
#[cfg(all(test, windows))]
mod win_tests {
    use super::ffi::{self, Hdc, Hgdiobj, Hicon, Hwnd, ITaskbarList3Vtbl, ThumbButton};
    use super::win::*;
    use super::*;
    use std::cell::RefCell;
    use std::ffi::c_void;
    use std::mem::{offset_of, size_of};
    use std::ptr::{null, null_mut, NonNull};
    use std::rc::Rc;

    type WndProc = unsafe extern "system" fn(Hwnd, u32, usize, isize) -> isize;

    #[repr(C)]
    struct WndClassW {
        style: u32,
        wnd_proc: WndProc,
        cls_extra: i32,
        wnd_extra: i32,
        instance: *mut c_void,
        icon: *mut c_void,
        cursor: *mut c_void,
        background: *mut c_void,
        menu_name: *const u16,
        class_name: *const u16,
    }

    #[repr(C)]
    #[derive(Default)]
    struct Bitmap {
        bm_type: i32,
        width: i32,
        height: i32,
        width_bytes: i32,
        planes: u16,
        bits_pixel: u16,
        bits: usize,
    }

    const WM_USER: u32 = 0x0400;
    const HWND_MESSAGE: isize = -3;
    const E_INVALIDARG: u32 = 0x8007_0057;

    #[link(name = "user32")]
    extern "system" {
        fn RegisterClassW(class: *const WndClassW) -> u16;
        #[allow(clippy::too_many_arguments)]
        fn CreateWindowExW(
            ex_style: u32,
            class: *const u16,
            name: *const u16,
            style: u32,
            x: i32,
            y: i32,
            width: i32,
            height: i32,
            parent: Hwnd,
            menu: *mut c_void,
            instance: *mut c_void,
            param: *mut c_void,
        ) -> Hwnd;
        fn DefWindowProcW(hwnd: Hwnd, msg: u32, wparam: usize, lparam: isize) -> isize;
        fn DestroyWindow(hwnd: Hwnd) -> i32;
        fn SendMessageW(hwnd: Hwnd, msg: u32, wparam: usize, lparam: isize) -> isize;
        fn RegisterWindowMessageW(name: *const u16) -> u32;
        fn GetIconInfo(icon: Hicon, info: *mut ffi::IconInfo) -> i32;
        fn GetDC(hwnd: Hwnd) -> Hdc;
        fn ReleaseDC(hwnd: Hwnd, hdc: Hdc) -> i32;
        fn DestroyIcon(icon: Hicon) -> i32;
    }

    #[link(name = "gdi32")]
    extern "system" {
        fn GetObjectW(object: Hgdiobj, size: i32, out: *mut c_void) -> i32;
        fn GetDIBits(
            hdc: Hdc,
            bitmap: *mut c_void,
            start: u32,
            lines: u32,
            bits: *mut c_void,
            info: *mut ffi::BitmapInfo,
            usage: u32,
        ) -> i32;
        fn DeleteObject(object: Hgdiobj) -> i32;
    }

    thread_local! {
        static SEEN: RefCell<Vec<u32>> = const { RefCell::new(Vec::new()) };
    }

    unsafe extern "system" fn recording_proc(
        hwnd: Hwnd,
        msg: u32,
        wparam: usize,
        lparam: isize,
    ) -> isize {
        SEEN.with(|seen| seen.borrow_mut().push(msg));
        // SAFETY: forwards the arguments received.
        unsafe { DefWindowProcW(hwnd, msg, wparam, lparam) }
    }

    fn message_window() -> Hwnd {
        let class = wide("RayaoTaskbarTest");
        let title = wide("rayao");
        let wc = WndClassW {
            style: 0,
            wnd_proc: recording_proc,
            cls_extra: 0,
            wnd_extra: 0,
            instance: null_mut(),
            icon: null_mut(),
            cursor: null_mut(),
            background: null_mut(),
            menu_name: null(),
            class_name: class.as_ptr(),
        };
        // SAFETY: valid class data. Registering twice fails, which is fine: tests
        // run on parallel threads and the first one wins.
        let hwnd = unsafe {
            RegisterClassW(&wc);
            CreateWindowExW(
                0,
                class.as_ptr(),
                title.as_ptr(),
                0,
                0,
                0,
                0,
                0,
                HWND_MESSAGE as Hwnd,
                null_mut(),
                null_mut(),
                null_mut(),
            )
        };
        assert!(!hwnd.is_null(), "message-only window");
        hwnd
    }

    type Actions = Rc<RefCell<Vec<ThumbAction>>>;
    type Logs = Rc<RefCell<Vec<String>>>;

    fn attached(hwnd: Hwnd) -> (Actions, Logs) {
        let actions: Actions = Rc::default();
        let logs: Logs = Rc::default();
        let (a, l) = (actions.clone(), logs.clone());
        attach(
            hwnd,
            Box::new(move |x| a.borrow_mut().push(x)),
            Box::new(move |m| l.borrow_mut().push(m.to_string())),
        )
        .expect("attach");
        (actions, logs)
    }

    fn send(hwnd: Hwnd, msg: u32, wparam: usize) {
        // SAFETY: the window belongs to this thread.
        unsafe { SendMessageW(hwnd, msg, wparam, 0) };
    }

    fn seen(msg: u32) -> usize {
        SEEN.with(|s| s.borrow().iter().filter(|&&m| m == msg).count())
    }

    fn destroy(hwnd: Hwnd) {
        // SAFETY: the window belongs to this thread.
        assert_ne!(unsafe { DestroyWindow(hwnd) }, 0, "DestroyWindow");
    }

    fn button_created_message() -> u32 {
        let name = wide("TaskbarButtonCreated");
        // SAFETY: `name` is NUL-terminated and outlives the call.
        unsafe { RegisterWindowMessageW(name.as_ptr()) }
    }

    // ------------------------------------------------ declared layouts

    #[test]
    #[cfg(target_pointer_width = "64")]
    fn thumbbutton_layout_matches_the_sdk_on_x64() {
        assert_eq!(size_of::<ThumbButton>(), 552);
        assert_eq!(offset_of!(ThumbButton, dw_mask), 0);
        assert_eq!(offset_of!(ThumbButton, i_id), 4);
        assert_eq!(offset_of!(ThumbButton, i_bitmap), 8);
        assert_eq!(offset_of!(ThumbButton, h_icon), 16);
        assert_eq!(offset_of!(ThumbButton, sz_tip), 24);
        assert_eq!(offset_of!(ThumbButton, dw_flags), 544);
    }

    #[test]
    #[cfg(target_pointer_width = "64")]
    fn gdi_structs_match_the_sdk_on_x64() {
        assert_eq!(size_of::<ffi::IconInfo>(), 32);
        assert_eq!(offset_of!(ffi::IconInfo, hbm_mask), 16);
        assert_eq!(offset_of!(ffi::IconInfo, hbm_color), 24);
        assert_eq!(size_of::<ffi::BitmapInfoHeader>(), 40);
        assert_eq!(size_of::<ffi::BitmapInfo>(), 44);
        assert_eq!(offset_of!(ffi::BitmapInfoHeader, bi_compression), 16);
    }

    #[test]
    fn vtable_slots_follow_the_sdk_order() {
        let slot = size_of::<usize>();
        assert_eq!(size_of::<ITaskbarList3Vtbl>(), 21 * slot);
        assert_eq!(offset_of!(ITaskbarList3Vtbl, release), 2 * slot);
        assert_eq!(offset_of!(ITaskbarList3Vtbl, hr_init), 3 * slot);
        assert_eq!(
            offset_of!(ITaskbarList3Vtbl, mark_fullscreen_window),
            8 * slot
        );
        assert_eq!(offset_of!(ITaskbarList3Vtbl, set_progress_value), 9 * slot);
        assert_eq!(
            offset_of!(ITaskbarList3Vtbl, thumb_bar_add_buttons),
            15 * slot
        );
        assert_eq!(
            offset_of!(ITaskbarList3Vtbl, thumb_bar_update_buttons),
            16 * slot
        );
        assert_eq!(offset_of!(ITaskbarList3Vtbl, set_thumbnail_clip), 20 * slot);
    }

    fn guid_text(g: ffi::Guid) -> String {
        let d = g.data4;
        format!(
            "{:08X}-{:04X}-{:04X}-{:02X}{:02X}-{:02X}{:02X}{:02X}{:02X}{:02X}{:02X}",
            g.data1, g.data2, g.data3, d[0], d[1], d[2], d[3], d[4], d[5], d[6], d[7]
        )
    }

    #[test]
    fn guids_are_the_ones_in_the_sdk() {
        assert_eq!(size_of::<ffi::Guid>(), 16);
        assert_eq!(
            guid_text(ffi::CLSID_TASKBAR_LIST),
            "56FDF344-FD6D-11D0-958A-006097C9A090"
        );
        assert_eq!(
            guid_text(ffi::IID_ITASKBAR_LIST3),
            "EA1AFB91-9E28-4B86-90E9-9E9F8A5EEFAF"
        );
    }

    #[test]
    fn local_constants_are_the_ones_in_the_sdk() {
        assert_eq!(THBN_CLICKED, 0x1800);
        assert_eq!(ffi::WM_COMMAND, 0x0111);
        assert_eq!(ffi::WM_NCDESTROY, 0x0082);
        assert_eq!(ffi::SM_CXSMICON, 49);
        assert_eq!(ffi::THB_ICON | ffi::THB_TOOLTIP | ffi::THB_FLAGS, 0xE);
    }

    #[test]
    fn hresults_follow_succeeded() {
        assert!(check(0).is_ok());
        assert!(check(1).is_ok(), "S_FALSE is a success");
        let err = check(E_INVALIDARG as i32).unwrap_err();
        assert!(err.contains("0x80070057"), "{err}");
    }

    #[test]
    fn wide_strings_end_in_nul() {
        assert_eq!(wide("Ab"), vec![u16::from(b'A'), u16::from(b'b'), 0]);
    }

    // ------------------------------------------------ COM wrapper on a fake object

    #[repr(C)]
    struct FakeCom {
        vtbl: *const ITaskbarList3Vtbl,
        released: u32,
        added: Vec<(u32, u32)>,
        updated: Vec<(u32, u32)>,
    }

    // The `fake_*` functions stand in for COM methods: the vtable below points at them and
    // the wrapper under test is the only caller, always with a pointer to a live `FakeCom`.
    unsafe extern "system" fn fake_release(this: *mut c_void) -> u32 {
        // SAFETY: `this` is the FakeCom the test passed in.
        let fake = unsafe { &mut *(this as *mut FakeCom) };
        fake.released += 1;
        0
    }

    unsafe extern "system" fn fake_init(_this: *mut c_void) -> i32 {
        0
    }

    unsafe extern "system" fn fake_add(
        this: *mut c_void,
        _: Hwnd,
        count: u32,
        buttons: *const ThumbButton,
    ) -> i32 {
        // SAFETY: the wrapper passes a live array of `count` buttons, and `this` as above.
        unsafe {
            let fake = &mut *(this as *mut FakeCom);
            fake.added.push((count, (*buttons.add(1)).i_id));
        }
        0
    }

    unsafe extern "system" fn fake_update(
        this: *mut c_void,
        _: Hwnd,
        count: u32,
        buttons: *const ThumbButton,
    ) -> i32 {
        // SAFETY: as in `fake_add`.
        unsafe {
            let fake = &mut *(this as *mut FakeCom);
            fake.updated.push((count, (*buttons.add(1)).i_id));
        }
        E_INVALIDARG as i32
    }

    static FAKE_VTBL: ITaskbarList3Vtbl = ITaskbarList3Vtbl {
        query_interface: 0,
        add_ref: 0,
        release: fake_release,
        hr_init: fake_init,
        add_tab: 0,
        delete_tab: 0,
        activate_tab: 0,
        set_active_alt: 0,
        mark_fullscreen_window: 0,
        set_progress_value: 0,
        set_progress_state: 0,
        register_tab: 0,
        unregister_tab: 0,
        set_tab_order: 0,
        set_tab_active: 0,
        thumb_bar_add_buttons: fake_add,
        thumb_bar_update_buttons: fake_update,
        thumb_bar_set_image_list: 0,
        set_overlay_icon: 0,
        set_thumbnail_tooltip: 0,
        set_thumbnail_clip: 0,
    };

    #[test]
    fn the_wrapper_calls_the_right_slots_and_releases_once() {
        let mut fake = FakeCom {
            vtbl: &FAKE_VTBL,
            released: 0,
            added: vec![],
            updated: vec![],
        };
        let icons = Icons::create(16).expect("icons");
        let buttons = thumb_buttons(&icons, true);
        {
            let object = NonNull::new(&mut fake as *mut FakeCom as *mut c_void).unwrap();
            // SAFETY: `fake` outlives the wrapper and starts with a vtable pointer.
            let list = unsafe { TaskbarList::from_raw(object) };
            list.add_buttons(null_mut(), &buttons)
                .expect("the fake add succeeds");
            let err = list
                .update_buttons(null_mut(), &buttons)
                .expect_err("the fake update fails");
            assert!(err.contains("0x80070057"), "{err}");
        }
        assert_eq!(fake.added, vec![(3, BUTTON_TOGGLE)]);
        assert_eq!(fake.updated, vec![(3, BUTTON_TOGGLE)]);
        assert_eq!(fake.released, 1);
    }

    #[test]
    fn thumb_buttons_carry_icon_tooltip_and_flags() {
        let icons = Icons::create(16).expect("icons");
        let playing = thumb_buttons(&icons, true);
        let paused = thumb_buttons(&icons, false);

        assert_eq!(playing[1].h_icon, icons.get(Glyph::Pause));
        assert_eq!(paused[1].h_icon, icons.get(Glyph::Play));
        assert_eq!(playing[0].h_icon, icons.get(Glyph::Previous));
        assert_eq!(playing[2].h_icon, icons.get(Glyph::Next));
        assert_eq!(playing[1].sz_tip, tip_buffer("Pausar"));
        assert_eq!(paused[1].sz_tip, tip_buffer("Reproducir"));
        for button in playing.iter().chain(paused.iter()) {
            assert_eq!(button.dw_mask, 0xE, "icon, tooltip and flags are valid");
            assert_eq!(button.dw_flags, ffi::THBF_ENABLED);
        }
        assert_eq!(
            playing.map(|b| b.i_id),
            [BUTTON_PREVIOUS, BUTTON_TOGGLE, BUTTON_NEXT]
        );
    }

    // ------------------------------------------------ the real system

    #[test]
    fn the_real_taskbar_list_is_created_and_survives_the_calls() {
        init_com();
        let list = TaskbarList::create()
            .expect("the GUIDs resolve to a real ITaskbarList3 and HrInit works");
        let hwnd = message_window();
        let icons = Icons::create(16).expect("icons");
        let buttons = thumb_buttons(&icons, false);
        // Only that the slots can be called and the object released. The answers
        // prove nothing: Explorer says S_OK even with no taskbar button (ADR-0015).
        let _ = list.add_buttons(hwnd, &buttons);
        let _ = list.update_buttons(hwnd, &buttons);
        drop(list);
        destroy(hwnd);
    }

    #[test]
    fn attaching_to_a_bad_window_fails_without_leaving_anything_behind() {
        let result = attach(null_mut(), Box::new(|_| {}), Box::new(|_| {}));
        assert!(result.unwrap_err().contains("SetWindowSubclass"));
        assert!(!has_host_for_tests());
    }

    #[test]
    fn a_click_reaches_the_sink_and_the_original_procedure() {
        let hwnd = message_window();
        let (actions, _) = attached(hwnd);
        send(
            hwnd,
            ffi::WM_COMMAND,
            ((THBN_CLICKED as usize) << 16) | BUTTON_TOGGLE as usize,
        );
        send(
            hwnd,
            ffi::WM_COMMAND,
            ((THBN_CLICKED as usize) << 16) | BUTTON_NEXT as usize,
        );
        assert_eq!(
            *actions.borrow(),
            vec![ThumbAction::Toggle, ThumbAction::Next]
        );
        assert_eq!(seen(ffi::WM_COMMAND), 2);
        destroy(hwnd);
    }

    #[test]
    fn other_messages_pass_through_untouched() {
        let hwnd = message_window();
        let (actions, _) = attached(hwnd);
        send(hwnd, ffi::WM_COMMAND, BUTTON_TOGGLE as usize);
        send(hwnd, WM_USER + 7, 0);
        assert!(actions.borrow().is_empty());
        assert_eq!(seen(ffi::WM_COMMAND), 1);
        assert_eq!(seen(WM_USER + 7), 1);
        destroy(hwnd);
    }

    #[test]
    fn the_button_created_message_publishes_with_the_remembered_state() {
        let hwnd = message_window();
        let (_, logs) = attached(hwnd);
        assert!(
            logs.borrow().is_empty(),
            "hidden window: no attempt until the message arrives"
        );
        assert_eq!(state_for_tests().shown, None);

        let created = button_created_message();
        apply_playing(true);
        assert_eq!(
            state_for_tests().shown,
            None,
            "still no buttons, only remembered"
        );
        send(hwnd, created, 0);

        // Either the buttons went out with the remembered state, or it was logged.
        let state = state_for_tests();
        assert!(state.playing);
        assert_ne!(
            state.shown == Some(true),
            logs.borrow().len() == 1,
            "{state:?} {:?}",
            logs.borrow()
        );
        assert_eq!(seen(created), 1, "the message still reaches the window");
        destroy(hwnd);
    }

    #[test]
    fn destroying_the_window_releases_everything_once() {
        let hwnd = message_window();
        let _ = attached(hwnd);
        assert!(has_host_for_tests());
        apply_playing(true);
        destroy(hwnd);

        assert!(!has_host_for_tests());
        assert_eq!(seen(ffi::WM_NCDESTROY), 1);
        // Calls after the window is gone are remembered, not fatal.
        apply_playing(false);
        assert_eq!(
            state_for_tests(),
            ThumbState {
                playing: false,
                shown: None
            }
        );
    }

    #[test]
    fn a_state_set_before_attaching_survives_the_attach() {
        apply_playing(true);
        let hwnd = message_window();
        let _ = attached(hwnd);
        assert_eq!(
            state_for_tests(),
            ThumbState {
                playing: true,
                shown: None
            }
        );
        destroy(hwnd);
    }

    /// The color bitmap of a real HICON, read back from GDI as top-down BGRA. The
    /// request is built here, apart from the code under test.
    fn icon_pixels(icon: Hicon, size: u32) -> Vec<u8> {
        let mut info = ffi::IconInfo {
            f_icon: 0,
            x_hotspot: 0,
            y_hotspot: 0,
            hbm_mask: null_mut(),
            hbm_color: null_mut(),
        };
        let mut request = ffi::BitmapInfo::default();
        request.header.bi_size = 40;
        request.header.bi_width = size as i32;
        request.header.bi_height = -(size as i32);
        request.header.bi_planes = 1;
        request.header.bi_bit_count = 32;
        // SAFETY: `icon` is live, every buffer outlives its call, and each handle
        // GetIconInfo returns is deleted below.
        unsafe {
            assert_ne!(GetIconInfo(icon, &mut info), 0, "GetIconInfo");
            assert_eq!(info.f_icon, 1, "an icon, not a cursor");

            let mut bitmap = Bitmap::default();
            let written = GetObjectW(
                info.hbm_color,
                size_of::<Bitmap>() as i32,
                &mut bitmap as *mut Bitmap as *mut c_void,
            );
            assert!(written > 0);
            assert_eq!((bitmap.width, bitmap.height), (size as i32, size as i32));
            assert_eq!(bitmap.bits_pixel, 32);

            let mut read = vec![0u8; (size * size * 4) as usize];
            let dc = GetDC(null_mut());
            let lines = GetDIBits(
                dc,
                info.hbm_color,
                0,
                size,
                read.as_mut_ptr() as *mut c_void,
                &mut request,
                ffi::DIB_RGB_COLORS,
            );
            ReleaseDC(null_mut(), dc);
            assert_eq!(lines, size as i32);

            DeleteObject(info.hbm_color);
            DeleteObject(info.hbm_mask);
            read
        }
    }

    #[test]
    fn the_real_icon_has_the_rasterized_size_and_pixels() {
        let icon = create_icon(Glyph::Pause, 24).expect("icon");
        assert_eq!(
            icon_pixels(icon, 24),
            rgba_to_bgra(&rasterize(Glyph::Pause, 24))
        );
        // SAFETY: `icon` is live and nothing uses it afterwards.
        assert_ne!(unsafe { DestroyIcon(icon) }, 0, "DestroyIcon");
    }

    #[test]
    fn each_glyph_gets_its_own_icon() {
        let icons = Icons::create(16).expect("icons");
        for glyph in [Glyph::Previous, Glyph::Play, Glyph::Pause, Glyph::Next] {
            assert_eq!(
                icon_pixels(icons.get(glyph), 16),
                rgba_to_bgra(&rasterize(glyph, 16)),
                "{glyph:?}"
            );
        }
    }

    #[test]
    fn the_icon_bitmap_is_a_32_bit_top_down_dib() {
        let header = bitmap_info(20).header;
        assert_eq!(header.bi_size, 40);
        assert_eq!(header.bi_width, 20);
        assert_eq!(header.bi_height, -20, "negative height: first row on top");
        assert_eq!(header.bi_planes, 1);
        assert_eq!(header.bi_bit_count, 32);
        assert_eq!(header.bi_compression, ffi::BI_RGB);
    }
}
