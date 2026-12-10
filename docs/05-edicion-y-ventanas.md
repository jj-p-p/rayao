# Rayao: persistent windows, synchronized controls and disc editing

Status: under implementation (2026-11-08). Decisions in ADR-0011 to ADR-0014; plan in
`docs/02-plan.md`, Phase 7. This note overrides the line "Tag editing from the player" in
"Out of scope for v1" in `docs/04-reproductor.md`.

## What the user asked for

1. Milkdrop must not get lost, and the order and size of the Winamp windows must survive
   moving Rayao to another screen and restarting the app.
2. The controls must talk to each other: Winamp's volume and EQ and Rayao's are the same
   value, no matter who moves it.
3. Discreet scrollbars: only the gray thumb, without the white line.
4. Skins, Visualizer (formerly "Milkdrop") and Equalizer inside a single button with a gear;
   the Equalizer with an icon of its own.
5. Right click on a disc in the library: edit the information, recover it from the internet
   and fix the cover.
6. Split into tracks a disc that was left as a single file (R.E.M.) and remove the
   single-image option from ripping.
7. Complete The Strokes disc, which was left incomplete.
8. A disc that CTDB does not know (Os Mutantes) must not be left as "Álbum desconocido"
   (Unknown album) if the information exists in MusicBrainz.

## Diagnosis

### Milkdrop and the windows

Three chained defects, confirmed by reading `webamp.bundle.js` 2.3.1:

- `layoutWindows` computes page coordinates, but with `renderInto` the windows are relative
  to the host node. Every `resize` shifted everything by `(stage.left, stage.top)`. Milkdrop
  fell below the height of the stage, which has `overflow: hidden`. The window was still
  open (the button said "Ocultar Milkdrop" (Hide Milkdrop)), just clipped.
- The same `place()` rewrote all the positions on every `ResizeObserver` callback and when
  toggling Milkdrop, so any manual fix lasted until the next size change.
- Webamp's `resize` handler calls `ensureWindowsAreOnScreen`. If the windows do not fit, it
  does `RESET_WINDOW_SIZES` and stacks them: that is why the playlist went back to its
  minimum size.

Nothing was saved to disk, so a restart always went back to the default arrangement.

### Discs without a cover

- **Submarine:** the tracks have tags and no PICTURE block, and there is no `folder.jpg`:
  CTDB did not deliver cover art during the rip.
- **First Impressions of Earth:** the 11 per-track FLAC files have no tags at all because the
  rip aborted before tagging. There is also an `.flac` image from a second attempt, which the
  index counts as track 12.

### The Strokes: what audio really exists

The image declares 52:20 in STREAMINFO, but its last valid frame ends at minute 43:12 and
its MD5 is all zeros: it is an aborted rip. According to the `.cue`, track 12 starts at
41:33 and track 13 at 46:02. It therefore contains tracks 1 to 11 (which already exist as
separate files) and only 1:39 of the 4:29 of track 12. **Tracks 13 and 14 do not exist on
disk.** Rayao cannot invent that audio: it can complete the information, show what is
missing, set the broken image aside and accept a FLAC file of the user's own for each
missing track.

### R.E.M.

The image is complete: 76:26, with a valid MD5, `.cue` and `.log`. It can be split without
loss.

## Architecture

```
Windows (TS)               webampLayout.ts: capture, fit to the stage and validation (pure)
                           webampHost.ts: applies to Webamp's store
                           player_layout_get/set (Rust): <app config>/player-layout.json

Controls (TS)              webampSync.ts: pure reconciliation of volume and scale
                           Webamp's store = truth; Rayao reflects and persists

Editing (TS + Rust)        src/player/album/*: dialog, cue, MusicBrainz (pure + UI)
                           src-tauri/src/album.rs: apply edits, cover, set aside, add
                           src-tauri/src/flac.rs: metadata reader + writer

Splitting (C# + Rust)      engine split --cue: CUETools decodes and re-encodes
                           album_split (Rust): launches the engine, emits rayao://split
```

## Contract between tracks

### Tauri commands (Track B implements them; tracks A and D consume them)

All paths are validated: they must stay inside a library root. The JSON uses camelCase.
Errors arrive as text in Spanish.

```ts
// Windows
player_layout_get(): unknown | null
player_layout_set({ layout: unknown }): void     // max. 64 KiB, atomic write

// Inspection
album_inspect({ folder }): AlbumInspection
interface AlbumInspection {
  folder: string;
  cue: { fileName: string; text: string } | null; // first .cue in the folder, max. 1 MiB
  flacs: Array<{
    path: string;
    sizeBytes: number;
    declaredSeconds: number;        // STREAMINFO
    audioEndSeconds: number | null; // last valid frame; null if it could not be measured
    md5Unset: boolean;              // STREAMINFO with an all-zero MD5
  }>;
}

// Editing. Only the files with changes are rewritten.
album_cover_stage(<binary body>): { mime: string; bytes: number }
album_apply_edit({ edit: AlbumEdit }): AlbumApplyResult
interface AlbumEdit {
  folder: string;
  tracks: Array<{ path: string; set: Record<string, string>; remove: string[] }>;
  // "staged": the latest from album_cover_stage; "file": image chosen on disk.
  cover: { kind: "staged" } | { kind: "file"; path: string } | null;
  // The cover goes to all FLAC files in the folder, except these: the ones the editor
  // shows as "no se modifica" (not modified) (a truncated or redundant image).
  locked: string[];
  writeFolderImage: boolean; // creates folder.jpg/png only if none exists
}
interface AlbumApplyResult {
  index: LibraryIndex;
  written: number;
  failed: Array<{ path: string; error: string }>;
}

album_rescan({ folder }): LibraryIndex                  // re-reads only that folder
album_set_aside({ folder, path }): LibraryIndex         // moves to "original (con errores)"
album_add_track({ folder, source, set }): LibraryIndex  // copies a FLAC; never overwrites

// Splitting
album_split({ cuePath, trackTemplate, embedCover }): LibraryIndex
album_split_cancel(): void
// event rayao://split: { percent: number; text: string }
```

`album_split` does not use the active rip's slot: it does not touch the drive and can run
while ripping, but only one split at a time.

### Engine CLI (Track C implements it; Track B launches it)

```
RayaoEngine split --cue <path> [--track-template "%tracknumber%. %title%"] [--no-cover]
```

Events on stdout: `{ "ev": "split-progress", "percent": 0..100, "text": "..." }`, and at the
end `{ "ev": "split-done", "tracks": N, "keepDir": "...", "cuePath": "...", "pcmVerified": true }`.
Errors go as `{ "ev": "error", "text": "..." }` and a non-zero exit code. It reads `stop`
from stdin.

Rules: the audio is written first to `_rayao_separando`; the PCM MD5 of the image is
compared against that of the new tracks; only then are the image, the `.cue` and its
`.accurip`/`.m3u` moved to `original (imagen completa)` (original (full image)) and the
tracks put in their place. Any failure reverts everything. If the decoded audio is shorter
than what the `.cue` indicates, the engine refuses and touches nothing.

Details of the contract as it ended up:

- `split-done` also carries `pcmMd5` (the common MD5 of the image and the tracks) and, if the
  image declares it, `streamInfoMd5`. A `stop` ends with `{ "ev": "stopped" }` and exit code
  0, just like `rip` and `verify`.
- The image is decoded entirely before writing anything, because the CUETools decoder
  (`CUETools.Codecs.Flake`) returns short reads without warning when the frames run out and
  throws an exception if the last one was cut off. It refuses if the decoded samples do not
  reach what the reader or STREAMINFO declare, if they do not go past the last `INDEX` of the
  `.cue`, if the decoder fails or if the STREAMINFO MD5 does not match.
- The audio before track 1 is kept as `00. (HTOA).flac`, even if it lasts less than the 5
  seconds that CUETools discards by default: without it, the identity test would not hold.
  That file carries no tags, just as in a rip.
- `tracks` counts the tracks of the `.cue`, without the HTOA file.
- The tags are written before computing the MD5 of the tracks, so the test covers the final
  files. A track that could not be tagged aborts the split.
- The embedded cover is copied as is, without resizing. An image without an embedded cover
  produces tracks without a cover, even if `folder.jpg` exists, which stays in the folder.

### What the final review left

- **Cover version:** every album carries `coverVersion`, a hash of its image's bytes. The
  cached file keeps its name, so the version is what forces the webview to request it
  again. It changes only on the edited album: the rest do not reload their thumbnail.
  `scannedAt` does not change when refreshing a folder, because there was no full scan.
- **Scan and edit:** a full scan holds the index from start to finish. An edit that arrives
  in the meantime writes its files, waits, and when the scan ends re-reads its folder.
- **`.cue` files accepted when splitting:** unquoted names and a `.wav` whose file is today
  the `.flac` with the same name. The exact name always wins.
- **Unfinished image:** with neither declared length nor MD5 there is no way to know whether
  the last track is complete. The interface does not offer to split it and the engine
  refuses.
- **Search by disc:** the MusicBrainz results carry the `tocId` of the disc queried and are
  discarded if another one is already in the drive.
- **Search over the blank edition:** it replaces hand-written artist and album if the titles
  are still untouched. This is on purpose: those fields are usually what was typed in to
  search.
- **Windows:** `player_layout_set` and `album_cover_stage` run off the main thread. Layout
  writes go one at a time and only the newest of those that pile up is written.

### Reserved folders

`IGNORED_DIRS` (Rust) must include `original (imagen completa)` and `_rayao_separando`, in
addition to the two existing ones. The engine uses the same names.

## Out of scope

- Renaming existing folders or files when editing: the album id and its EQ profiles depend
  on the folder path.
- Editing formats other than FLAC.
- Recovering audio that was never read.
