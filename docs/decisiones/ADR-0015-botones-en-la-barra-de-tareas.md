# ADR-0015: song buttons on the taskbar thumbnail

Status: accepted, 2026-11-08.

## Context

The user asked that, when hovering the pointer over Rayao's icon in the taskbar, the
thumbnail shows previous, play or pause, and next, as Spotify does. Windows offers this with
the COM interface `ITaskbarList3` (`ThumbBarAddButtons` and `ThumbBarUpdateButtons`). The
clicks arrive at the window as `WM_COMMAND`, with `THBN_CLICKED` in the high word of
`wParam`.

## Decision

1. **No dependencies: hand-written FFI in `src-tauri/src/taskbar.rs`.** The user's decision.
   Only the user32, gdi32, ole32 and comctl32 functions that are used are declared with
   `extern "system"` and `#[repr(C)]`, along with the complete `ITaskbarList3` vtable, with a
   `usize` placeholder in the slots that are not called. `Cargo.toml` and `Cargo.lock` do not
   change.
2. **Subclass over the Tauri window.** `SetWindowSubclass` over the `main` HWND, installed
   from `setup`, on the thread that owns the window. Every message continues to
   `DefSubclassProc`, including the ones that are handled. The subclass is removed in
   `WM_NCDESTROY`, where COM and the HICONs are also released.
3. **Icons without files.** A pure rasterizer draws white glyphs on transparent, with 4x4
   subsamples per pixel, and `CreateIconIndirect` turns them into HICONs.
4. **Contract with the interface.** The command `taskbar_set_playing({ playing })` can be
   called at any time: without buttons, the state is remembered and applied when they are
   created. Each click emits `rayao://taskbar` with
   `{ "action": "previous" | "toggle" | "next" }`.
5. **A failure never takes the app down.** Errors go to `frontend.log` and the app continues
   without buttons. `catch_unwind` prevents a panic from crossing the `extern "system"`
   boundary.
6. **Other platforms:** `install` and the command are no-ops.

## When the buttons are added

The `ITaskbarList3` documentation states that `TaskbarButtonCreated` must be received before
calling any of its methods. The code of the pinned versions shows a problem with that: tao
makes the window visible when creating it (`set_visible` in `window.rs`) and wry pumps
messages while waiting for the webview (`wait_with_pump`), all before the app's `setup`. The
message may pass before the subclass exists. This was deduced by reading the code; it was not
observed at runtime.

That is why there are two paths:

- On install, if the window is already visible, the buttons are published immediately. This
  departs from the letter of the documentation, on purpose.
- Each `TaskbarButtonCreated` publishes them again with a new `ITaskbarList3`. That message
  repeats when Explorer restarts.

Publishing always calls `ThumbBarAddButtons` and then `ThumbBarUpdateButtons`. The
documentation says the buttons cannot be added twice and that only `Update` alters them, so
`Update` ensures the visible state if the second `Add` had no effect. It is enough for one of
the two calls to succeed.

## Differences observed against the documentation

- **`ThumbBarAddButtons` returned `S_OK` with a window without a button.** The documentation
  announces `E_INVALIDARG` if the HWND does not belong to the process or is not associated
  with a taskbar button. On this machine (Windows 11 10.0.26200) it answered `S_OK` with a
  message-only window and also with a null HWND. That is why an `S_OK` does not prove that the
  buttons exist, and the tests do not depend on that answer. One consequence: almost no real
  taskbar failure will reach the log, and only manual verification confirms that the buttons
  appear.
- **Icon size.** The `THUMBBUTTON` documentation asks for `SM_CXICON`. The assignment asked
  for `SM_CXSMICON`, and that is what was implemented. It is not known which looks better
  without running the app: it is checked in step 3 of the manual verification, and changing it
  means touching a constant.

## Verification of the declarations

Against Windows SDK 10.0.26100, with MSVC 14.50 and only compiling:

- C++ `static_assert`s on sizes and offsets of `THUMBBUTTON` (552 bytes on x64, `hIcon` at 16,
  `szTip` at 24, `dwFlags` at 544), `ICONINFO`, `BITMAPINFOHEADER` and `BITMAPINFO`, and on
  the constants used.
- A C check of the 21 slots of `ITaskbarList3Vtbl`, using the vtable that the header itself
  generates.
- A deliberately false assertion does not compile, so the check does discriminate.
- The GUIDs were read from `ShObjIdl_core.h`. A real `CoCreateInstance` with them works in a
  test.

`THUMBBUTTON` uses `pshpack8` in the SDK. No member exceeds 8 bytes, so it is natural
alignment: `repr(C)`, not `packed`. The `size_of` and `offset_of` tests pin these values.

## Dependencies: why there is no supply-chain verdict

The plan's first option was the `windows` crate, already present in `Cargo.lock` as a
transitive dependency of Tauri. The user rejected the vetting command for that crate and then
chose the hand-written FFI. That is why there is no verdict on the crate in this document,
nor is one needed: no dependency comes in.

`WebviewWindow::hwnd()` returns a type from Tauri's `windows` dependency. Its public field is
used without naming the type, without declaring the crate.

## Discarded alternatives

- **`windows` crate as a direct dependency:** discarded by the user's decision. It gave
  already-generated bindings in exchange for pinning a version tied to Tauri.
- **`windows-sys` crate:** discarded by the same decision.
- **Creating the window hidden and showing it after installing the subclass:** it would avoid
  the race, but it changes the startup of the whole app and would touch `tauri.conf.json`, for
  a secondary feature.

## Consequences

- The hand-written declarations are our own `unsafe` code. They are contained in one module,
  and their `unsafe` blocks carry a `SAFETY` comment.
- Declaring `#[link(name = "comctl32")]` creates a static import. `SetWindowSubclass` exists
  since comctl32 5.8, so it also works without the version 6 manifest, as happens in the test
  binary.
- The icon size is fixed at startup: a live DPI change requires a restart.
- If Rayao ran elevated, UIPI could block Explorer's messages. That filter was not opened
  because ADR-0004 establishes that ripping does not ask for administrator permissions.
- The part that touches Explorer has no reliable automated test: it is covered in section 10
  of `docs/03-verificacion-manual.md`.
- The interface must listen to `rayao://taskbar` and call `taskbar_set_playing`. Without that
  wiring in `src/`, the buttons appear but do not control the player.
