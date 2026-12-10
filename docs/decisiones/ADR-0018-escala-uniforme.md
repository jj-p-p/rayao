# ADR-0018: a single scale for all the Winamp windows

Status: accepted, 2026-11-08. Replaces what ADR-0011 said about scale.

## Context

The user asked for a 1.5x size that also applies to the playlist, and said that the playlist's
text looked very small compared with the rest and that Milkdrop's header did not match.

Webamp's double-size mode is the cause: it only enlarges the main window and the equalizer,
always to double. The playlist and Milkdrop stay at 1x, with the text and titles at half the
size, and Webamp has that factor fixed in its size and window-snapping calculations.

## Decision

**A CSS `zoom` on the node that hosts Webamp, with its double-size mode always off.**
Everything grows equally, at 1x, 1.5x and 2x.

- **Units:** positions and sizes are saved in Webamp's units, and the scale only says how they
  look. When fitting to the stage, its size divided by the scale is used. Changing scale does
  not move anything: it only re-fits.
- **Format:** `player-layout.json` goes to version 2. A version 1 is converted when read so
  that it looks the same: positions divided by the scale and, in the playlist and Milkdrop,
  the closest size in Webamp's steps (25 x 29 units).
- **Dragging:** Webamp adds the distance the mouse traveled, in screen pixels, to positions in
  its units, so under zoom the window would get ahead of the pointer and snapping would fail.
  While a title bar or a corner is dragged, a capture-phase listener makes it read that
  distance in its units. Sliders are left out: they compare the mouse with its position on
  screen, and that is already correct under zoom.
- **Winamp's size button and Ctrl+D:** they no longer touch double-size mode. They move to the
  next size. There is also an entry in the gear and another in the settings.

## Discarded alternatives

- **`transform: scale`:** it breaks the measurements with which Webamp positions its menus and
  sliders, and would force fixing those as well.
- **Applying the factor window by window:** Webamp would keep computing sizes and snapping
  with its fixed factor, with no way to change it without patching it.

## Consequences

- An old layout may change a little, because Webamp's steps do not always coincide.
- At 1.5x the bitmaps do not land on whole pixels: they are softer or more irregular than at
  1x and 2x. It is accepted because the user asked for it that way; manual verification
  decides whether it looks good.
- Milkdrop's canvas is drawn in Webamp's units and the zoom stretches it. It is not noticeable
  in images this soft, and the size of that canvas is decided by Webamp.
- The listener covers mouse only: on touch screens the drag is not corrected. Rayao is a
  desktop app and was not tested with touch.
