# Rayao: implementation plan

Conventions: "main" is the session that coordinates; "subagent" is a fork with context
that executes a track without touching the others. A task is done only when it meets its
criterion and has been reviewed.

## Phase 0: foundations (done, 2026-09-28)

| Task | Owner | Done when |
|---|---|---|
| Study of the CUETools API (CUESheet, SCSI ripper, CTDB, AccurateRip) | main | Rip and repair flows mapped to the source code. |
| C# engine compiling against the vendored DLLs | main | `dotnet build` without errors; `drives` and `lookup` respond. |
| Rust shell with commands and event streaming | main | `cargo build` without errors. |
| Frontend skeleton (Vite, protocol types, settings) | main | `pnpm build` without errors. |

## Phase 1: parallel tracks (done, 2026-09-28)

The three tracks are independent: none modifies another's files. Result: audit report with
decisions applied (trimmed vendor, lockfiles regenerated under cooldown, licenses
corrected), documentation and ADRs in `docs/` and the vault, complete interface with 22
tests. Phase closing: `scripts/mutation-check.sh` with 24 of 24 mutations detected in Rust,
C# and TypeScript; `scripts/cargo-cooldown.py` applied.

### Track A: dependency audit

| Task | Owner | Depends on | Done when |
|---|---|---|---|
| Inventory of what was downloaded (pnpm-lock, Cargo.lock, NuGet, CUETools) | subagent A | nothing | Complete table with version and origin. |
| Verdict per new package relative to OptiToggle | subagent A | inventory | Report in `docs/seguridad/auditoria-dependencias-2026-09-28.md`. |
| Reinstall under `pnpm-workspace.yaml` with cooldown | main | report | Lockfile regenerated with the policy active. |

### Track B: documentation and decisions

| Task | Owner | Depends on | Done when |
|---|---|---|---|
| Vision, architecture, plan, manual verification | subagent B | nothing | Files in `docs/`. |
| ADR-0001 to ADR-0004 | subagent B | nothing | In `docs/decisiones/`. |
| README and mirror in the vault | subagent B | docs | Rayao MOC linked in the vault. |

### Track C: interface

| Task | Owner | Depends on | Done when |
|---|---|---|---|
| `Icon` component (SVG, no emojis) and theme | subagent C | `settings.ts` | Icons used by every screen. |
| Disc screen: cover, editable metadata, releases, tracks | subagent C | `engine.ts` | Edits and sends a valid `RipRequest`. |
| Rip panel: progress, passes, errors, speed, tracks | subagent C | `read` and `progress` events | Reflects all events without losing any. |
| Result: per-track status, repair, log, open folder | subagent C | `done` event | Shows `canRepair` and `repaired` correctly. |
| Persistent settings with all the engine options | subagent C | `settings.ts` | Round trip with `save_settings`/`load_settings`. |
| Defender block screen | subagent C | `isDeviceBlocked` | Shows the exact command and retries. |

## Phase 2: validation with real hardware

Requires the user to authorize `RayaoEngine.exe` in Defender's controlled folder access
(ADR-0004). Detailed checklist in `docs/03-verificacion-manual.md`.

| Task | Owner | Depends on | Done when |
|---|---|---|---|
| `drives` detects drive I: with a disc (done 2026-09-28: hp HLDS GUD1N, offset +6, 14 tracks) | main | Defender | JSON with `hasAudio: true` and known offset. |
| `lookup` returns releases and database status | main | drives | Correct artist, album and tracks; AR and CTDB with total greater than 0. |
| Rip in secure mode at 8x | main | lookup | FLAC per track, cue, log; `done` with confidences. |
| AR/CTDB verification | main | rip | All tracks with confidence greater than 0 or failed sectors reported. |
| Repair if there are failed sectors | main | rip | `repaired: true` and AccurateRip matches after repair. |
| Fix bugs found | main and subagents | everything above | Checklist approved end to end. |

## Phase 3: product polish

| Task | Owner | Depends on | Done when |
|---|---|---|---|
| First start: engine and Defender diagnosis with a guide | subagent | Phase 2 | A new user gets to rip without reading documentation. |
| Rip history (folder, date, status, reopen log) | subagent | done | Persisted next to settings. |
| Light and dark theme, accent color | subagent | settings | Changes live without reloading. |
| Rust tests: protocol parsing and `run_oneshot` | subagent | lib.rs | `cargo test` green. |
| C# tests: `EscapeTemplate`, DTOs, stdin control | subagent | engine | Test project with `dotnet test` green. |
| TS tests: rip state reducers | subagent | UI | `vitest` green. |
| Full code review | main | everything | Findings resolved or documented. |
| Final tagging with retries and `verify` command (done 2026-09-28) | main | Phase 2 | The engine writes the tags on its own with retries on locks; `verify --cue --retag` verifies and re-tags an existing rip. Origin: in the test rip, Spotify indexed the folder and locked track 9 during CUETools tagging; the audio was already verified. |

## Phase 4: packaging

| Task | Owner | Depends on | Done when |
|---|---|---|---|
| NSIS with `engine/` in resources | main | Phase 3 | Working installer on a clean Windows. |
| Installation README | subagent | installer | Requirements and steps verified. |
| Optional Defender step in the installer | main | ADR-0004 | With explicit consent and explanation. |

## Phase 5: player (done, 2026-09-29)

Status 2026-09-29: the five tracks implemented, with code review applied (10 findings
fixed in two integrated branches) and committed (vetting in
`docs/seguridad/vetado-reproductor-2026-09-28.md`, ADR-0005 and ADR-0006 accepted with
conditions). Tests: Rust 37, player 23, mutations 15 + 20 detected. Pending: manual
on-screen validation (skins, Milkdrop, lyrics) and code review of the phase.

Design in `docs/04-reproductor.md`. Entry rule: no dependency is installed until
`docs/seguridad/vetado-reproductor-2026-09-28.md` is written and ADR-0005 and ADR-0006 move
from "proposed" to "accepted". The five tracks are independent except where indicated; E
integrates at the end.

### Track A: library and indexing (Rust shell)

| Task | Owner | Depends on | Done when |
|---|---|---|---|
| Own FLAC parser (`STREAMINFO`, `VORBIS_COMMENT`, `PICTURE`) | subagent A | nothing | Reads title, artist, album, year, number, duration, embedded lyrics and cover from Rayao's FLAC files; tests with synthetic files and mutation. |
| `scan_library(paths)` with index in `app_local_data/library.json` | subagent A | parser | Incremental scan by modification date; rip output folder included by default. |
| `asset://` scope restricted to the library | subagent A | scan | Only the indexed folders are accessible from the webview; reviewed in code review. |

### Track B: playback engine and visualizer (UI)

| Task | Owner | Depends on | Done when |
|---|---|---|---|
| Player module on `HTMLAudioElement` + Web Audio (`AudioContext`, `AnalyserNode`) | subagent B | nothing | Play, pause, seek, volume, queue, events; pure reducer with tests and mutation. |
| Media Session and media keys | subagent B | Player | Play/pause/next from the keyboard and the system. |
| Visualizer with Butterchurn and local presets | subagent B | vetting, ADR-0005 | Canvas rendering, preset change, full screen, pause when not visible. |

### Track C: skins (UI)

| Task | Owner | Depends on | Done when |
|---|---|---|---|
| Webamp integration with the Player's audio source | subagent C | vetting, ADR-0005, Player | The skin's controls operate Rayao's Player, not the other way around. |
| Loading of user-chosen `.wsz` files and default base skin | subagent C | Webamp | Skins persisted in `app_config/skins`, selection in settings. |
| Skin equalizer connected to Web Audio filters | subagent C | Webamp, Player | The skin's bands modify the audio; flat preset by default. |

### Track D: lyrics (Rust shell + UI)

| Task | Owner | Depends on | Done when |
|---|---|---|---|
| `LyricsProvider` contract and embedded-lyrics provider | subagent D | FLAC parser (A) | Shows embedded `LYRICS`/`UNSYNCEDLYRICS`/LRC. |
| LRCLIB provider with local cache | subagent D | ADR-0006 | Queries only with the switch on; cache in `app_local_data/lyrics`. |
| Musixmatch provider with the user's key | subagent D | ADR-0006, verified terms | Disabled by default; terms notice; attribution where applicable. |
| Lyrics panel with synchronized highlighting | subagent D | Player | Current line highlighted according to the Player's time; without timings, plain text. |

### Track E: integration and settings

| Task | Owner | Depends on | Done when |
|---|---|---|---|
| Rip / listen navigation and "Escuchar ahora" (Listen now) button when a rip finishes | main | A, B | A freshly made rip plays without leaving the app. |
| Player settings (skin, presets, providers, folders, `.lrc`) | main | B, C, D | Persisted in `settings.json`; validated in `mergeSettings` with tests. |
| Code review and manual verification of the player | main | everything | Findings resolved; checklist in `docs/03-verificacion-manual.md` extended. |

## Phase 6: complete player

Status 2026-09-29 17:00: tracks A to D integrated into `main` (skin gallery with the Winamp
Museum, per-album equalizer stage 1 with Peace/APO import and export, transport, queue,
.m3u8 playlists, shortcuts, "now playing"); `'unsafe-eval'` enabled for Milkdrop by the
user's decision; Webamp with its own DOM node (fixed a React failure detected by the
diagnostics log). Tests: Rust 64, player 49, eq 20, state 26, C# 20; mutations 139
detected, 0 survivors. Installer 16:55. Pending: track E (manual on-screen verification by
the user) and stage 2 of the equalizer (parametric, ADR-0009).

Origin: on-screen test of 2026-09-29. The user asked for zero scroll, jump by click in the
lyrics, seeing the player (its windows were not drawn on the stage), volume, a skin
selector inside the app, everything a player should have, and a per-disc equalizer in the
style of Peace. Design in `docs/04-reproductor.md` (capabilities and window design),
ADR-0008 (skin gallery, accepted with conditions) and ADR-0009 (per-album equalizer,
proposed). Entry rule: no new dependencies (the museum vetting does not require any); no
network until the user opens the gallery.

### Track A: window, scroll, volume and jump by click (main, in progress)

| Task | Owner | Depends on | Done when |
|---|---|---|---|
| Webamp desktop overlaid on the stage (`.webamp-desktop` pinned to the stage rectangle, `ResizeObserver`) | main | nothing | The three windows are visible inside the stage at 1x and 2x; hidden in Rip mode. |
| No page scroll in Listen mode; internal scroll per panel | main | nothing | `document.documentElement.scrollHeight === clientHeight` in Listen mode with a long lyric. |
| Jump by click in the synchronized lyrics (`seekToTime`) | main | nothing | Clicking a line moves playback to its time; test of the pure function that resolves a line to seconds. |
| Own volume (slider and wheel) and balance | main | window | `setVolume` reflects and controls the skin's; persisted between sessions. |

### Track B: skin gallery (Rust + UI)

| Task | Owner | Depends on | Done when |
|---|---|---|---|
| Commands `skins_list`, `skins_save(md5, bytes, meta)`, `skins_import(path)`, `skins_trash`, `skins_restore`, `skins_empty_trash` with `skins.json` | subagent B-Rust | ADR-0008 | Atomic save, ZIP signature verification and 20 MB limit; tests with synthetic files and mutation. |
| Museum GraphQL client (search, listing, detail) with throttling, one request in flight and session cache | subagent B-UI | vetting | Pure functions tested: query construction, pagination, `nsfw` filter, network error handling without caching. |
| Tabs "Explorar" (Browse) and "Mis skins" (My skins), preview, apply, default, import, trash with confirmation | subagent B-UI | commands | No emojis; keyboard accessible; empty, loading and error states. |
| CSP: `connect-src` and `img-src` for `api.webamp.org` and `r2.webampskins.org`, documented in `01-arquitectura.md` | subagent B-Rust | vetting | Only those two origins. |

### Track C: per-album equalizer, stage 1 (UI + Rust)

| Task | Owner | Depends on | Done when |
|---|---|---|---|
| Profile model and `eq-profiles.json` (per album and named) | subagent C | ADR-0009 accepted | Commands `eq_profiles_get/set`; atomic write; tests. |
| Automatic application when the album changes and a 10-band panel synchronized with Webamp's store | subagent C | model | When jumping to another album the EQ changes; moving a slider offers to save for the album. |
| Parser for `config.txt`/Peace/AutoEQ, Audio EQ Cookbook biquads, conversion to 10 bands and `GraphicEQ:` export | subagent C | nothing | Known cases with documented tolerances; original and approximated curve shown; mutation. |

### Track D: player capabilities (UI + Rust)

| Task | Owner | Depends on | Done when |
|---|---|---|---|
| Queue: remove, reorder, clear; save and load `.m3u` (relative paths, UTF-8) | subagent D | window (A) | A re-read `.m3u` gives the same queue; parser and writer tests. |
| Shuffle and repeat from the own bar | subagent D | nothing | They reflect and control Webamp's state. |
| Keyboard shortcuts and "now playing" card | subagent D | window (A) | Shortcuts documented in settings; they do not interfere with text fields. |

### Track E: on-screen verification

| Task | Owner | Depends on | Done when |
|---|---|---|---|
| Manual checklist of Listen mode (window, scroll, volume, lyrics, gallery, per-album EQ, queue) | main with the user | A to D | `docs/03-verificacion-manual.md` section 9 approved by the user. |
| Code review of the phase | main | A to D | Findings resolved and mutations green. |

## Phase 7: windows, controls and disc editing (2026-11-08)

Contract between tracks in `docs/05-edicion-y-ventanas.md`; decisions in ADR-0011 to
ADR-0014. Tracks B, C and D run in worktrees. **The engine is not compiled in the main tree
while the installed app is open**: that app uses `engine/bin/Release` from this repo.

| Track | Scope | Owner | Done when |
|---|---|---|---|
| Base | `Menu`, new icons, docs and ADRs | main | Commit on `main` from which the tracks branch. |
| A: windows and controls | Persistent layout, synchronized volume and EQ, gear, scrollbars, removal of the single image in the UI | main | Integration test in headless Edge: moving, resizing and restarting preserve the layout. |
| B: editing backend | FLAC writer, `album.rs`, contract commands, layout on disk | subagent B | Byte-for-byte identical audio; `cargo test` and mutations red. |
| C: splitting in the engine | `RayaoEngine split` with a PCM test | subagent C | Synthetic image and the R.E.M. copy split with equal MD5; selftest green. |
| D: editing interface | Context menu, dialog, cue, MusicBrainz, search during the rip, CSP | subagent D | Pure logic tested; compiles against the contract. |
| Integration | Track merge, wiring in `PlayerView`, code review, mutations | main | Everything green and manual verification documented. |

## Risks

| Risk | Impact | Mitigation |
|---|---|---|
| A cracked disc spins at high speed and breaks inside the drive | Loss of the disc and the drive | Speed forced to 8x by default, warning in the UI, 4x available. |
| Niche disc with no entry in AccurateRip or CTDB | Nothing to verify or repair against | Secure mode with retries, Test & Copy, clearly showing "sin referencia" (no reference), submitting to CTDB when finished. |
| AccurateRip only accepts submissions from approved applications | Rayao does not feed AccurateRip by itself | The CUETools approval is inherited through its libraries; submission to CTDB is open. |
| CUETools GPL v3 license | Requires distributing Rayao under a compatible GPL | Rayao is published under GPL v3; the CUETools code is not modified. |
| Defender blocks SCSI access | The app does not work out of the box | Diagnosis and guide on first start; optional step in the installer. |
| .NET Framework 4.7.2 missing | The engine does not start | Present in Windows 10 1803+ and 11; the installer checks it. |
