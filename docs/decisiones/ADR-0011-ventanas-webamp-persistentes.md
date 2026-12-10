# ADR-0011: persistent Webamp windows, safe from screen changes

Status: accepted, 2026-11-08.

## Context

The user builds their layout (Winamp, EQ, playlist and Milkdrop with sizes of their own) and
loses it when moving Rayao to another screen or restarting. The diagnosis is in
`docs/05-edicion-y-ventanas.md`: wrong coordinates, rewriting on every `resize`, and Webamp's
`ensureWindowsAreOnScreen`, which resets sizes when the windows do not fit.

## Decision

1. **Coordinates relative to the host.** The offset by `stage.left/top` is removed.
2. **Two position layers.** The *desired* one is what the user decided and is the only one
   that is saved. The *effective* one is the desired one adjusted to the current stage:
   first it tries to move the whole group and, if it does not fit, each window is adjusted
   separately, without changing sizes. If the stage grows again, the windows go back to the
   desired position.
3. **Webamp does not decide.** The host measures 8192 x 8192 px inside a stage with
   `overflow: hidden`, so `ensureWindowsAreOnScreen` always sees that everything fits and
   never reaches `RESET_WINDOW_SIZES`. Fitting to the stage is done by Rayao.
4. **Restored on construction.** The saved layout is passed as `windowLayout` to the
   constructor and the absolute positions are applied before `renderInto`. That way
   Butterchurn is born with its final size; the log has a `setRendererSize` failure prior to
   the first frame that a later size change could repeat.
5. **Own file.** `<app config>/player-layout.json`, with its own commands and atomic writing.
   It does not go in `settings.json` because it is written often and the Settings panel's
   draft could overwrite it with an old copy.
6. **Open or closed state.** It is saved with the layout, including Milkdrop's. That is why
   the "Abrir al iniciar" (Open at startup) setting disappears: `milkdropOnStart` is only
   used on first start, when there is no saved layout.
7. **Winamp's X button** stops playback and reopens the window. Inside Rayao there is no
   other way to bring it back.

## Discarded alternatives

- **Restoring after Webamp resets:** it flickers and resizes Butterchurn again.
- **Patching Webamp:** forces maintaining a fork of a pinned bundle.
- **Intercepting actions with a middleware:** Webamp does not allow it without touching its
  store.

## Consequences

- The snap against the right and bottom edges of the stage is lost: `snapWithin` sees the
  8192 px host. The snap between windows and against the top and left edges remains.
- It still depends on internal store actions (`UPDATE_WINDOW_POSITIONS`, `TOGGLE_WINDOW`), as
  does the rest of the host, with the Webamp version pinned.
