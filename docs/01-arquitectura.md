# Rayao: architecture

## Three processes

```
+---------------------+     invoke / events      +---------------------+
|  UI (webview)       | <----------------------> |  Tauri shell (Rust) |
|  React + Vite + TS  |                          |  src-tauri/         |
+---------------------+                          +----------+----------+
                                                            | stdin: stop / pause
                                                            | stdout: JSON lines
                                                 +----------v----------+
                                                 |  Engine (.NET 4.7.2)|
                                                 |  RayaoEngine.exe    |
                                                 |  + CUETools DLLs    |
                                                 +---------------------+
                                                            | SCSI (Bwg.Scsi)
                                                       [ CD drive ]
```

| Process | Folder | Responsibility |
|---|---|---|
| UI | `src/` | Screen state, metadata editing, settings, progress and results. |
| Shell | `src-tauri/` | Resolve the engine path, launch it, forward its JSON lines as Tauri events, pass `stop` and `pause` through stdin, persist settings. It knows nothing about CDs. |
| Engine | `engine/` | Everything that touches the disc: secure reading, offsets, AccurateRip, CTDB, metadata, cover art, FLAC, cue, log, repair. Built on the CUETools 2.2.6 libraries vendored in `vendor/cuetools/`. |

## Why the engine is a separate process

- **It isolates the runtime.** CUETools is .NET Framework 4.7 with native DLLs (libFLAC,
  SCSI). Loading it inside the Tauri binary is not possible; a sidecar keeps it in its own
  domain.
- **It can be killed.** A rip hung by a drive that does not respond is cut off by
  terminating the process, without taking the interface down with it.
- **It does not contaminate the binary.** Rayao.exe remains a clean Tauri executable; the
  engine and its DLLs travel as a resource (`resources/engine`).
- **Explicit contract.** A text protocol forces a definition of what comes out of the
  engine, and makes it possible to test the engine alone, from the console.

See `docs/decisiones/ADR-0001-cuetools-como-motor-sidecar.md` for the justification against
the "replicate before depending" guideline.

## JSON lines protocol

Each line of the engine's stdout is a JSON object with an `ev` field. Single-response
commands (`drives`, `lookup`) emit exactly one `result` line. Long commands (`rip`,
`repair`) emit a sequence and end with `done`, `stopped` or `error`. Any CUETools output
goes to stderr and never to the protocol. The types live in `engine/Protocol.cs` and are
mirrored in `src/engine.ts`.

| `ev` | Emitted by | Fields | Meaning |
|---|---|---|---|
| `result` | drives, lookup | `drives[]` or `drive`, `accurateRip`, `ctdb`, `releases[]` | Single response. |
| `status` | all | `text` | Status text for the bar. |
| `speed` | rip | `requested`, `ok`, `problem` | Result of SET CD SPEED. |
| `databases` | rip | `accurateRip`, `ctdb`, `offset`, `offsetKnown` | State of the databases before reading. |
| `output` | rip | `cuePath`, `outDir` | Output paths already resolved with the templates. |
| `read` | rip | `action`, `position`, `passStart`, `passEnd`, `pass`, `errors`, `speed`, `total`, `quality`, `track` | Read progress of the ripper (sectors). A `pass` greater than 0 is a retry. Emitted every 120 ms at most, and always at pass boundaries. |
| `progress` | rip, repair | `text`, `percent`, `input`, `output`, `phase` | CUESheet progress (writing, verification, repair). |
| `repair-start` | rip | `cuePath` | Automatic repair begins. |
| `repair-entry` | repair | `confidence`, `choices` | CTDB entry chosen for repair. |
| `done` | rip, repair | See `RipDone` in Protocol.cs | Final result with per-track status. |
| `stopped` | rip | none | The user stopped the rip. |
| `error` | all | `text`, `detail` | Failure. `detail` carries the stack trace for the log. |
| `stderr` | shell | `text` | Engine stderr line, forwarded by the shell. |

Shared structures: `DriveDto`, `TocDto`, `TrackDto`, `ReleaseDto`, `DbStatusDto`,
`DbEntryDto`, `TrackResultDto`, `RipDone`, `RipRequest`.

### Verification state (`verification`)

`done` (rip, verify, and a rip's automatic repair) and `repair-done` carry a `verification`
string. It says which source vouches for the copy, because the two databases are not equally
trustworthy: AccurateRip is fetched over https (authenticated); CUETools DB (CTDB) only
answers over plain http, so anyone on the network path can forge its answers and its repair
parity. The UI must not show "verified" or "accurate" for anything that rests on CTDB alone.
`accurate` stays in the protocol and is now true only for the two `*accuraterip` values.

| `verification` | Meaning | Show as |
|---|---|---|
| `accuraterip` | AccurateRip has the disc and every track matches. | Verified. |
| `ctdb-only` | Only CTDB matches (AccurateRip has no entry, or does not match). Unauthenticated. | Matches CTDB only: not independently confirmed. |
| `unverified` | No database confirms the copy. | Not verified. |
| `failed-sectors` | The drive could not read `failedSectors` sectors and nothing repaired them. Never accurate, whatever the databases say. The `.log` carries the same warning. | Incomplete. |
| `repaired-accuraterip` | Repaired from CTDB parity; the repaired files, read back from disk, match AccurateRip. | Repaired and verified. |
| `repaired-ctdb-only` | Repaired from CTDB parity; AccurateRip has no entry for the disc, so only CTDB vouches for it. | Repaired, confirmed only by CTDB (unauthenticated). |
| `repaired-unconfirmed` | Repaired, but AccurateRip knows the disc and the result does not match it (or it could not be asked). | Repaired, not confirmed: do not trust it. |
| `not-repaired` | `repair` ran and changed nothing (`repair-done` only). | Nothing repaired. |

After an automatic repair, `done.failedSectors` keeps the count from the original read,
`done.repaired` is true, and `done.verification` is the repair's value. `done.accurate` is
true only for `repaired-accuraterip`. `ctdbAccurate` is unchanged and informational. A
consumer that does not know the field keeps working: `accurate` is the conservative reading
of it.

### Control through stdin

The shell writes `stop` or `pause` (toggles) to the engine's stdin, which calls
`CUESheet.Stop()` or `Pause()`. `kill` terminates the process from the shell.

## Flow of a rip

1. **Speed.** `DriveSpeed.Apply` sends SET CD SPEED with Bwg.Scsi before the ripper opens
   the drive. `speed` event. See ADR-0003.
2. **Open the drive.** The CUETools SCSI ripper is instantiated, the TOC is read and the
   correction level is applied (`mode`: 0 fast, 1 secure, 2 paranoid).
3. **Offset.** `AccurateRipVerify.FindDriveReadOffset` looks up the drive's read offset by
   its AccurateRip name. If it is not known, 0 is used and a warning is issued.
4. **Databases.** `UseCUEToolsDB` and `UseAccurateRip` query CTDB and AccurateRip with the
   TOC. `databases` event.
5. **Metadata and cover art.** The metadata edited in the UI (`ReleaseDto`) is copied to
   the `CUESheet`. If there is a `coverUrl` and the user allows it, the engine downloads it
   itself (`CoverFetch`): https only, Cover Art Archive and archive.org hosts, every
   redirect hop validated, at most 12 MiB, JPEG/PNG/WebP signature required. Anything else
   is refused and the rip goes on without a cover.
6. **Paths.** The template `outDir\<folderTemplate>.cue` is assembled and CUETools resolves
   `%artist%`, `%album%`, `%year%`, etc. `trackTemplate` names each track. `output` event.
7. **Test & Copy** (optional). `TestBeforeCopy` reads the whole disc one more time and
   compares.
8. **Go().** CUESheet reads the disc, writes a FLAC per track (or a single image with an
   embedded cue), computes checksums, writes the cue, log and accurip. `read` and
   `progress` events.
9. **Submission to CTDB** (optional). `CTDB.Submit` with the AccurateRip confidence and a
   quality estimate based on failed sectors.
10. **Per-track results.** AccurateRip confidence, CTDB confidence, CRC, failed sectors per
    track, overall status and log. `canRepair` is decided: there were failed sectors, CTDB
    responded and a recoverable entry exists.
11. **Automatic repair** (optional, if `canRepair`). The drive is closed and the repair flow
    runs over the files just written. When it finishes, the originals are moved to
    `original (con errores)` (original (with errors)) inside the album folder and the
    repaired files take their place.
12. **Eject** (optional). `done` event.

## Repair flow

1. The `.cue` is opened with a new `CUESheet` and output names are generated in a
   temporary folder (`_rayao_reparando`).
2. The CUESheet `repair` script runs: it verifies against CTDB in fuzzy mode, runs
   AccurateRip over the data, and asks for a CTDB entry to be chosen.
3. Rayao answers the selection event with the **highest-confidence** entry that has errors
   relative to our rip and is recoverable (`hasErrors && canRecover`). If there is none,
   nothing is written and the status is reported.
4. CUESheet rewrites the audio applying the parity. The engine then reads the repaired files
   back from the staging folder and runs its own AccurateRip-only pass (`CheckAccurateRip`),
   before the swap. That result, not CTDB, decides `verification` (see above).
5. Non-destructive file swap: only the files that the `.cue` names are moved, plus the
   `.cue` itself and its `.accurip`/`.m3u` siblings (the physical rip's `.log` and
   `folder.jpg` stay). The originals go to a new backup folder, `original (con errores)` or
   `original (con errores) (2)`, `(3)`... if it already existed; the repaired files take
   their place; no file is overwritten. If any move fails, all the previous ones are undone
   and the folder is left as it was. The temporary folder is removed only if the engine
   created it in this run and it was left empty. With `repair --cue X --out D`, `D` must be
   new or empty: the repaired files are written there and the originals are not touched.
6. A `stop` received before the sheet exists (drive opening, queries) or between the rip and
   the repair stays latent and is applied at the next phase boundary; it is never ignored.

## Where things live

| What | Where |
|---|---|
| User settings | `settings.json` in `app_config_dir` (`%APPDATA%\com.kakas.rayao`). |
| Last rip request | `last-rip-request.json` in `app_local_data_dir`. It is passed to the engine as a file because it carries edited titles with arbitrary characters. |
| Engine in development | `engine/bin/Release/` (output of `pnpm engine`). |
| Packaged engine | `resources/engine/` next to `Rayao.exe`. |
| Audio output | `outDir` chosen by the user; by default the Music folder. |

## Hard constraints

- **A rip is never deleted.** Neither the engine nor the shell removes audio files. Repair
  moves, it does not delete; it only removes its own temporary folder.
- **The originals with errors are always kept** when a repair replaces them.
- **The engine only writes inside `outDir`.** The only exceptions are the shell's state
  files (`settings.json`, `last-rip-request.json`) and the CUETools metadata cache.
- **The app does not weaken system security.** The Defender block is diagnosed and
  guided, not bypassed. See ADR-0004.

## Player: CSP and asset protocol

- `script-src` has no `'unsafe-eval'` (withdrawn 2026-12-10): Webamp runs Butterchurn with
  `onlyUseWASM`, so Milkdrop presets are compiled to WebAssembly only. Evidence in the
  addendum to ADR-0005.

The player (Phase 5) needs the webview to read local files and run Milkdrop. Each opening
of the CSP in `tauri.conf.json` has a concrete reason and is not widened more than
necessary:

| Directive | Value added | Why |
|---|---|---|
| `assetProtocol.enable` + `scope` | `true`, `["$AUDIO/**"]` | FLAC files are served to the `<audio>` element through `asset://` (`convertFileSrc`). The initial scope is the Music folder; at startup and when the library folders change, the shell widens the scope at runtime only to those folders and the cover cache (`allow_directory`). |
| `media-src` | `'self' blob: asset: http://asset.localhost` | Playback of the library files; `blob:` for skins and audio loaded in memory. |
| `img-src` | `blob: asset: http://asset.localhost` | Covers cached in app_local_data/covers and skin sprites decompressed in memory. |
| `connect-src` | `blob: asset: http://asset.localhost https://lrclib.net` | `fetch` of local files and the only lyrics provider active by default (ADR-0006). `blob:` because Webamp 2.3.1 loads every skin with `fetch(url)`, including those the UI delivers from validated skin bytes as a `blob:` URL. |
| `script-src` | `'wasm-unsafe-eval'` | Butterchurn compiles the Milkdrop presets to WebAssembly at runtime. `'unsafe-eval'` is not added. |
| `worker-src` | `'self' blob:` | Decoder and visualizer workers. |

Shell commands for the player: `library_roots_get/set`, `library_scan` (emits
`rayao://library-progress`), `library_get`, `track_lyrics_embedded`,
`lyrics_cache_get/set` (values up to 256 KB) and `save_lrc_next_to_track` (only next to a
library FLAC, never overwrites). Skin archives are checked by `zipcheck.rs` (entry and size
caps, ratio cap, every entry inflated and verified) and museum downloads by MD5
(`md5.rs`). The webview never chooses a path: file and folder dialogs open from Rust
(`dialogs.rs`), library roots and the output folder go through `paths.rs` (no drive roots,
profile or system folders), and `open_album_folder` only opens a folder inside the library. FLAC metadata is read with a custom parser
(`src-tauri/src/flac.rs`) that only walks the metadata blocks.
Enabling `protocol-asset` in tauri adds the `http-range` crate (HTTP ranges for the
`<audio>` element), verified with `scripts/cargo-cooldown.py`.
- `connect-src https://api.webamp.org https://r2.webampskins.org` and `img-src https://r2.webampskins.org`:
  skin gallery (ADR-0008). The search goes to the Skin Museum's GraphQL and the screenshots
  and `.wsz` files are downloaded from the CDN with `fetch`, only when the user opens the
  Museum tab.
