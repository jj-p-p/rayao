# Rayao: player

Status: implemented as the Listen mode. This document started as the design proposal of
2026-09-28; the vetting (`docs/seguridad/vetado-reproductor-2026-09-28.md`) was completed and
ADR-0005 and ADR-0006 were accepted on 2026-09-29 before any dependency was installed.

## What it is

A Winamp-style desktop player inside Rayao: the same app that rips also listens. It uses
real classic skins (`.wsz`), Milkdrop visualizers and a synchronized lyrics panel. It plays
the FLAC files that Rayao produces directly, without transcoding.

The request that originated it, in the user's words (translated from Spanish): "a
Winamp-style player with cool visualizers and awesome skins, something that works for
ripping and for listening, and besides the cool skins I would like a lyrics reader powered
by Musixmatch".

## Who it is for

For anyone who rips their collection with Rayao and wants to listen to it right there, with
the look and feel of Winamp: main window with a skin, equalizer, playlist, full-screen
visualizer and lyrics that follow the song.

## Principles

- **Real Winamp.** `.wsz` skins exactly as they were published, Milkdrop visualizers with
  original presets. Not a CSS imitation.
- **No transcoding.** FLAC straight into the webview's audio pipeline. "Bit-perfect" does
  not apply here (the system mixes and resamples), but "no added loss" does.
- **Local first.** The library, the index and the lyrics cache live on the PC. Data goes to
  a lyrics provider only when the user enables that provider, and only the minimum: artist,
  title, album and duration.
- **Everything configurable.** Skin, presets, lyrics providers, library folders, behavior
  when a rip finishes, keys.
- **Module separate from ripping.** It shares the shell, settings and library; it shares no
  session state or contracts with the ripping engine.

## v1 scope

- Library: the folders that Rayao rips to (the configured output folder) plus folders the
  user adds. Local index per album and track.
- Playback: play, pause, next, previous, position, volume, balance, repeat, shuffle, queue
  (editable playlist).
- Classic `.wsz` skins loaded by the user from disk (no automatic downloads), with the base
  Winamp skin by default.
- Equalizer: the skin's, if the skin library exposes it; it connects to one
  `BiquadFilterNode` per band in Web Audio.
- Milkdrop visualizer with presets, its own window or full screen, manual and automatic
  preset change.
- Lyrics: embedded in the tags, LRCLIB and Musixmatch (optional, with the user's key), in a
  panel of its own with synchronized highlighting when timings are available.
- Keyboard and system media keys (Media Session API).
- Integration with ripping: when a rip finishes, a "Escuchar ahora" (Listen now) button
  that loads the album into the queue.

## Out of scope for v1

- Streaming or online music services.
- ReplayGain and volume normalization.
- Perfect gapless playback (a minimal gap between tracks is accepted).
- ~~Tag editing from the player.~~ Implemented in Phase 7: see `docs/05-edicion-y-ventanas.md`.
- Modern Winamp 3/5 skins (`.wal`).
- Format conversion.

## Proposed architecture

The whole player lives in the UI layer (React webview). The Rust shell provides folder
scanning and tag reading; the C# engine does not take part.

```
+---------------------------------------------------------------------------+
| UI (React)                                                                |
|                                                                           |
|  Library  ---->  Player  ---->  Visualizer                                |
|    |               |   \                                                  |
|    |               |    +----> Skin (main window, EQ, playlist)           |
|    |               |                                                      |
|    +-------------> Lyrics (embedded > LRCLIB > Musixmatch)                |
+---------------------------------------------------------------------------+
        |  invoke                            |  asset://  (local files)
+-------v------------------------------------v------------------------------+
| Rust shell (Tauri)                                                        |
|  scan_library(paths) -> JSON index in app_local_data                      |
|  read_tags(file) -> title, artist, album, duration, embedded lyrics       |
|  lyrics_fetch(provider, query) -> text or LRC (only if the provider is    |
|  enabled; saves a local cache)                                            |
+---------------------------------------------------------------------------+
```

Contracts between modules:

| Module | Offers | Consumes |
|---|---|---|
| Library | `Track { id, path, title, artist, album, year, trackNumber, durationSec, hasEmbeddedLyrics }`, `Album { id, title, artist, year, cover, tracks[] }`, search and listing | `scan_library`, `read_tags` from the shell |
| Player | `play(track)`, `pause()`, `seek(sec)`, `setVolume`, `queue`, events `time`, `trackChanged`, `ended`; exposes the `AudioContext` and an `AnalyserNode` | `Track` from Library; `asset://` URL of the file |
| Skin | Window with a skin, controls, EQ, playlist; translates skin actions into Player calls | Player, the user's `.wsz` |
| Visualizer | Milkdrop render in a canvas; `setPreset`, `next`, `fullscreen` | `AnalyserNode` from Player |
| Lyrics | `LyricsResult { source, synced, lines: { timeSec?, text }[] }` for the current track | `Track` from Library, time from Player, `lyrics_fetch` from the shell |

Open decisions, resolved in the ADRs:

- Skins and visualizer with Webamp and Butterchurn, if the vetting approves them
  (ADR-0005). It is an exception to "replicate before depending": parsing `.wsz` skins and
  reimplementing Milkdrop are entire projects, and both libraries are MIT and mature.
- Lyrics providers and privacy (ADR-0006).

Serving local files: Tauri exposes files with the `asset://` protocol under an explicit
scope. The scope is limited to the library folders; the CSP in `tauri.conf.json` includes
`media-src asset: http://asset.localhost` and, since Phase 6, `connect-src` and `img-src` for
the Skin Museum (ADR-0008).

Reading tags: FLAC carries Vorbis comments; the Rust shell reads them with its own parser
(the `VORBIS_COMMENT` and `PICTURE` blocks of the FLAC container are simple and well
specified), with no external dependency. This respects "replicate before depending" in the
core.

## Complete player: capability list

Status as of 2026-09-29. "Done" means implemented and tested; "in progress" is Phase 6.

| Capability | Status | Notes |
|---|---|---|
| Transport: play, pause, stop, next, previous | done | Skin buttons and `webampHost` (play, pause, next, previous). |
| Position bar | done | The skin's. |
| Jump by clicking a lyrics line | in progress | `webamp.seekToTime(seconds)` from `LyricsPane` on synchronized lyrics. |
| Volume and balance | in progress | The skin's controls exist, but the main window was not visible (see "Window design"). An own volume control is added to the stage bar with `setVolume(0..100)` and the mouse wheel. |
| Shuffle and repeat | in progress | Store actions `TOGGLE_SHUFFLE` and `TOGGLE_REPEAT`; buttons in the own bar in addition to the skin's. |
| Queue and list: add, remove, reorder, save and load `.m3u` | in progress | Add and replace already exist (`appendTracks`, `setTracksToPlay`); remove and reorder with the skin's playlist; `.m3u` with relative paths written by the shell. |
| Media keys | done | Webamp's `enableMediaSession`: title, artist, album, cover, play/pause/next/previous. |
| Keyboard shortcuts in the app | in progress | Space (play/pause), arrows (skip 5 s, volume), N/P (track), L (lyrics), K (skins). |
| "Now playing" with cover | in progress | Card over the stage with a large cover, title, artist, album and year. |
| Equalizer with per-album profiles | in progress (ADR-0009) | Stage 1 over Webamp's 10 bands; approximate Peace/APO import and export. |
| Skins: gallery, import, installed | in progress (ADR-0008) | Winamp Skin Museum on demand, `<app local data>/skins/`, trash. |
| Milkdrop visualizer | pending decision | Its presets are compiled with `new Function`, blocked by the CSP (`script-src` without `unsafe-eval`). Enabling it requires opening `'unsafe-eval'` only in Listen mode or an own eval-free visualizer. The user decides. |
| Lyrics: embedded, LRCLIB, save `.lrc` | done | LRCLIB off by default (ADR-0006); "error" state for network failures. |
| Library: scan, search, root folders | done | Index with covers; explicit roots in the backend. |
| Integration with ripping ("Escuchar ahora") | done | Scans and enqueues the album just ripped. |

## Window design

Finding of 2026-09-29: Webamp does not draw its windows inside the node that receives
`renderInto`. That node only hosts the React root; the windows (main, equalizer, playlist,
Milkdrop) go to a `div.webamp-desktop` portal that Webamp hangs from `document.body`, with
absolute positioning relative to the page. Consequences the user saw: Rayao's stage looked
empty ("I miss the player"), the windows ended up out of view or behind other panels, and
the page had scroll because Webamp's desktop and the lyrics pushed the document height.

Solution:

1. Webamp's desktop is positioned with own CSS over the stage: `.webamp-desktop` becomes
   `position: fixed` with the stage rectangle (measured with `getBoundingClientRect` and
   updated with `ResizeObserver`), and the windows are placed with `windowLayout` in
   coordinates relative to that rectangle. When switching to Rip mode ("Ripear"), the
   desktop is hidden (`display: none`), not unmounted (Webamp leaks memory on unmount).
2. No page scroll in Listen mode ("Escuchar"): `html, body` with `overflow: hidden` while
   the mode is active, and each panel (library, lyrics, gallery) with its own internal
   scroll (`min-height: 0` and `overflow: auto` on the child, not on the page).
3. The lyrics panel is limited to the stage height; the highlight scrolls inside the panel,
   never the page.
4. 2x scale (`enableDoubleSizeMode`) is applied when the instance is created; if the stage is
   not big enough for 2x, the UI warns and goes back to 1x.

## Data and privacy

| Data | Where it lives | Leaves the PC |
|---|---|---|
| Library index | `app_local_data/library.json` | No |
| Skins and presets | User folder (`app_config/skins`, `app_config/presets`) | No |
| Embedded lyrics | Inside the FLAC | No |
| Cache of downloaded lyrics | `app_local_data/lyrics/<hash>.json`; optionally `.lrc` next to the FLAC if the user enables it | No |
| Query to LRCLIB | Artist, title, album and duration are sent | Yes, only with the provider enabled |
| Query to Musixmatch | The same, plus the user's API key | Yes, only with the provider enabled and an own key |
| Player settings | Existing `settings.json` | No |

The file path, the machine name and user identifiers are never sent. Third-party lyrics are
never embedded in a FLAC without an explicit action.

## Risks

| Risk | Impact | Mitigation |
|---|---|---|
| Webamp or Butterchurn do not pass the vetting (postinstall, maintenance, size) | No real skins or no Milkdrop | Alternative documented in ADR-0005: own WebGL visualizer and no skins in v1. |
| Musixmatch terms do not allow use in a desktop app with a personal key | Provider unavailable | LRCLIB as the main provider; Musixmatch strictly optional and disabled by default. |
| WebView2 does not decode some FLAC (24 bit, high rates) | Tracks that do not play | Rayao produces 16 bit 44.1 kHz; tested beforehand with the rip outputs; fallback documented, no transcoding in v1. |
| Malicious skins (`.wsz` is a zip with images and text) | Attack surface in the parser | Only user-chosen skins; parser in the webview sandbox; no execution of skin code. |
| CPU and GPU consumption of the visualizer | Battery and fan noise | Pause rendering when the window is not visible; presets with a configurable FPS limit. |
| Scope of the `asset://` protocol too wide | Exposure of files to the webview | Scope restricted to the library folders, reviewed in the code review. |

## Relationship with the rest of Rayao

- It shares `settings.json`, theme and accent, and the `Icon` component.
- The rip result view offers "Escuchar ahora" (Listen now).
- The player does not open the drive or talk to the engine; ripping and listening can
  happen at the same time.
