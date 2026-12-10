# Rayao: manual verification with hardware

Reference machine: external USB drive hp HLDS DVDRW GUD1N (letter `I:`), Windows 11.
Test disc: The Strokes, First Impressions of Earth, with a damaged corner.
Healthy test disc: The Smiths, The Queen Is Dead, 2017 reissue (barcode
0190295783365), disc 2 of 2.

## Result of the run of 2026-09-28

Disc: The Queen Is Dead, disc 2 of 2 (full version and demos), 13 tracks, 54.4 min.

| Step | Result |
|---|---|
| Defender | `RayaoEngine.exe` authorized with `Add-MpPreference`; before that it failed with `IoctlFailed`. |
| `drives` | `I:`, hp HLDS GUD1N, offset +6 known, `hasAudio: true`. |
| `lookup` | AccurateRip found, 158 references. CTDB found, 505, with parity (main entry confidence 496). 13 metadata editions, cover from MusicBrainz. |
| Speed | `speed` event with `ok: true` at 8x; effective speed between 4x and 8x because of the double read of secure mode. |
| Rip | Secure mode, about 25 minutes, 0 failed sectors, `pass` 1 only as a second verification read. |
| Files | 13 FLAC (367.6 MB), `.cue`, `.log`, `folder.jpg`. Names according to the template, folder `The Smiths\1986 - The Queen Is Dead (disc 2 of 2)`. |
| Tagging | Failed on track 9: "the file is being used by another process" (Windows message, originally in Spanish). Spotify, with local files enabled, was indexing the folder. Tracks 1 to 8 with tags and cover; 9 to 13 without tags. Resolved: the engine tags on its own with retries and `verify --cue --retag` completes an interrupted rip. |
| Repair | Did not apply (no failed sectors). Pending a test with the damaged disc. |

Pending: repeat step 3 with First Impressions of Earth at 4x in paranoid mode.

Before starting: `RayaoEngine.exe` must be authorized in Defender's controlled folder
access (see ADR-0004). Otherwise everything fails with `IoctlFailed`.

## 1. Drive detection

Command: `RayaoEngine.exe drives` from `engine/bin/Release`.

| Observe | Passed if |
|---|---|
| `letter` | `"I"`. |
| `arName` | Non-empty name with manufacturer and model. |
| `offsetKnown` | `true`. If it is `false`, note the `arName` to look up the offset by hand. |
| `hasAudio` | `true` with the disc inserted; `false` without a disc. |
| `toc.audioTracks` | Matches the back cover of the disc. |

## 2. Database and metadata lookup

Command: `RayaoEngine.exe lookup --drive I`.

| Observe | Passed if |
|---|---|
| `accurateRip.found` | `true` for a known commercial disc. |
| `ctdb.found` and `ctdb.total` | `true` and total greater than 0. |
| `ctdb.entries[].hasParity` | At least one entry with parity in order to repair. |
| `releases[0]` | Correct artist, album, year and titles; `coverThumb` present. |
| Total time | Less than 15 seconds on a normal network. |

## 3. Rip in secure mode at 8x

From the UI: Secure mode, speed 8x, Test & Copy off, automatic repair on, submission to
CTDB on, output folder in a test path.

| Observe | Passed if |
|---|---|
| `speed` event | `ok: true`. If `false`, note `problem`; the drive may not support the command. |
| Drive noise | Audible low speed. If it vibrates or sounds like knocking, stop and remove the disc. |
| `read` events | Advance per track; `pass` greater than 0 appears only in areas with errors. |
| Files in the folder | One `.flac` per track, `.cue`, `.log`, `.accurip`, `folder.jpg`. |
| Names | Follow the template `%artist%\[%year% - ]%album%\...`. |
| `done.tracks[].arConfidence` | Greater than 0 on tracks without errors. |
| `done.failedSectors` | 0 if the damage does not reach the data; greater than 0 if it does. |

## 4. Verification

| Observe | Passed if |
|---|---|
| `done.accurate` | `true` when all tracks match AccurateRip. |
| `done.status` | Contains `rip accurate` and the CTDB status. |
| Log | "AccurateRip summary" section with per-track confidence. |
| FLAC tags | `ACCURATERIPRESULT` and `CTDBTRACKCONFIDENCE` present (use a tag reader). |

## 5. Repair

Only applies if step 3 left `failedSectors` greater than 0 and `canRepair: true`.

| Observe | Passed if |
|---|---|
| `repair-entry` event | `confidence` greater than 0. |
| Folder | `original (con errores)` (original (with errors)) appears with the previous files; the new FLAC files are in the album root. |
| `done.repaired` | `true`. |
| `done.tracks[].arConfidence` | Greater than 0 on the repaired tracks. |
| Listening | The repaired area plays without dropouts or clicks. |

## 6. Stop and pause

| Action | Passed if |
|---|---|
| Pause during the rip | `progress` event with "Paused"; the drive stops reading; it resumes when pressed again. |
| Stop | `stopped` event; the engine process ends; the drive is free for `lookup`. |

## 6b. Verification and re-tagging of an existing rip

Command: `RayaoEngine.exe verify --cue "<path to the .cue>" --retag`.

| Observe | Passed if |
|---|---|
| `progress` events with `phase: "verify"` | Advance up to 100 without touching the drive. |
| `done.accurate` or `done.ctdbAccurate` | `true` for a rip that already verified correctly. |
| `done.untaggedFiles` | Empty list; otherwise the listed files are still locked by another program. |
| Tags | All 13 tracks with title, artist, album, cover, `LOG`, `CTDBTRACKCONFIDENCE` and `ACCURATERIPCOUNT`. |

## 6c. Splitting an image into tracks (ADR-0014)

Always on a copy in `%TEMP%`, also copying the hidden files (`folder.jpg` and
`AlbumArtSmall.jpg` are hidden on the R.E.M. disc; in PowerShell, `Copy-Item -Recurse -Force`).
Command: `RayaoEngine.exe split --cue "<path to the .cue>"`.

| Case | Passed if |
|---|---|
| Full image (R.E.M., disc 1) | `split-done` with `tracks: 21`, `pcmVerified: true` and `pcmMd5` equal to `streamInfoMd5` (`ff029caf6f0d215c8269cd185e944e63`). |
| Originals | The image, the `.cue` and the `.accurip` are in `original (imagen completa)` (original (full image)) and are byte-for-byte identical to those in Music. `.log`, `folder.jpg` and `AlbumArtSmall.jpg` were not moved. |
| No network | `Get-NetTCPConnection -OwningProcess <pid>` shows no connections during `split`. |
| Afterwards | `verify --cue` opens the new `.cue` and AccurateRip answers `rip accurate`. `repair --cue X --out <new folder>` opens the `.cue` without an open error. |
| `stop` halfway through encoding | `stopped` event, exit code 0, identical folder and no `_rayao_separando`. |
| Truncated image (The Strokes) | `error` event, exit code 1 and identical folder, with no new tracks or folders. |

## 7. Negative cases

| Case | Passed if |
|---|---|
| No disc | `drives` returns `hasDisc: false` without a fatal error; the UI shows "sin disco" (no disc). |
| Data disc | `lookup` answers the error "no tiene pistas de audio" (it has no audio tracks). |
| No network | `lookup` answers with `accurateRip.found: false` and `ctdb.found: false`, and the rip is still possible. |
| Defender blocking | The UI shows the guide screen with the exact command. |

## 8. Damaged disc: hard read errors (ADR-0007)

Disc: First Impressions of Earth (The Strokes), chipped corner. First attempt
(2026-09-29 02:41, Tauri app, secure at 8x, destination Music): 11 of 14 tracks written and
it aborted on track 12 with `medium error: UNRECOVERED READ ERROR`; the USB drive was left
disconnected from the system after the failure. With the patched ripper the following is
expected:

| Step | What to observe | Passed if |
|---|---|---|
| Reconnect the drive, `drives` | I: appears with 14 tracks | `hasAudio: true` |
| `rip` in secure mode at 4x | On reaching the damaged area the status log shows lost sectors, but the rip continues | No `error` event; `done` arrives |
| Result | `failedSectors` greater than 0 concentrated in tracks 12 to 14; `canRepair` according to CTDB | Tracks 1 to 11 with correct AccurateRip |
| Automatic repair | If CTDB has a recoverable entry, `repair-start` and `repaired: true` | AccurateRip matches after repair |
| Time | The damaged area must not cost more than a few minutes (limit of two rejections per sector) | Complete rip in less than 1 hour |

If `failedSectors` is very high and CTDB cannot repair, the result is reported as "con
errores" (with errors) and the files are kept anyway: audio that was read is never discarded.

## 9. On-screen run of 2026-09-29 (release build and installer)

| Time | What happened | Cause | Status |
|---|---|---|---|
| 15:11 | `pnpm tauri build` and installation; on entering Listen mode ("Escuchar") the window was left empty ("died") | The production CSP did not allow `data:` in `connect-src`; Webamp loads its default skin with `fetch` of a `data:` URL and the failure unmounted the interface | Fixed (commit dd4df84); the app ran 20 s in Listen mode without errors |
| 15:11 | A cmd console appeared when opening the app | `main.rs` without `windows_subsystem = "windows"` (it had been omitted because of a security classifier block) | Fixed (dd4df84) |
| 15:25 | Installer regenerated with both fixes, engine and patched ripper included | | Delivered |
| Afterwards | "The app has scroll when it should not", "I can't jump in the lyrics by clicking", "I miss the player", "I want to change the volume" | Webamp draws its windows in a `.webamp-desktop` portal hanging from `document.body`, not in the stage; the long lyrics and the desktop push the page; there was no jump by click or own volume | Phase 6, track A |
| Afterwards | "Skins: the folder has none; I want an in-app selector" | Only the file dialog existed | Phase 6, track B (ADR-0008) |
| Afterwards | "A replica of Peace to apply configs per disc" | It did not exist | Phase 6, track C (ADR-0009) |

Note: starting with this build, every uncaught error, rejected promise and CSP block
is left in `AppData\Local\com.kakas.rayao\frontend.log`, and a section that fails shows the
error with a button to go back instead of leaving the window empty.

## 10. Buttons on the taskbar thumbnail (ADR-0015)

Not executed yet. It requires the Rayao build with the interface connected to
`rayao://taskbar` and to `taskbar_set_playing`. Without that connection only steps 1, 2, 3
and 8 apply.

Do it with no rip in progress: step 7 restarts Explorer. Keep
`AppData\Local\com.kakas.rayao\frontend.log` open and look for lines with `[barra de tareas]`
(taskbar).

| Step | Action | Passed if |
|---|---|---|
| 1 | Open Rayao and hover the pointer over its icon in the taskbar | Under the thumbnail three buttons appear, in order: previous, play, next |
| 2 | Leave the pointer over each button | Tooltips "Anterior" (Previous), "Reproducir" (Play) and "Siguiente" (Next) |
| 3 | Look at the glyphs up close, with the screen scale at 100 % and then at 150 % (restart Rayao when changing it) | White, sharp, with no black background or border and the size of other taskbar buttons. If they look blurry or small, note it: ADR-0015 explains the difference between `SM_CXSMICON` and `SM_CXICON` |
| 4 | With a track loaded, press the center button | It starts playing; the button changes to pause, with the tooltip "Pausar" (Pause). Another click pauses and goes back to "Reproducir" |
| 5 | Press next and previous | The track changes in the correct direction, and the thumbnail stays open after the click |
| 6 | Pause and resume from Rayao's own window | The thumbnail's center button follows the state without touching it |
| 7 | With music playing, restart Explorer: `Stop-Process -Name explorer` (Windows reopens it; if not, run `explorer.exe`) | The music does not cut out, Rayao stays open and, when the taskbar returns, the three buttons reappear with the center one on pause |
| 8 | Minimize Rayao and use the buttons from the thumbnail | All three respond without restoring the window, and the center button changes state |
| 9 | Close Rayao | It closes without error; the process disappears from Task Manager |
| 10 | Check `frontend.log` | No error `[barra de tareas]` lines. A line "botones pendientes de TaskbarButtonCreated" (buttons pending TaskbarButtonCreated) at startup is acceptable if the buttons appear |

A COM `S_OK` does not prove that the buttons exist (ADR-0015): the result of this section is
what is seen on screen, not the absence of errors in the log.

## 11. Dialogs opened by the shell (security hardening)

These flows replaced paths chosen in the webview with native dialogs opened from Rust. They
cannot be covered by automated tests because they need a human to answer the dialog.

| Step | Action | Passed if |
|---|---|---|
| 1 | Library, "Agregar carpeta" | A native folder dialog opens. Choosing `C:\` or your user folder shows an error and adds nothing; choosing a Music subfolder adds it |
| 2 | Equalizer, export to Equalizer APO. Save as an existing file | Windows asks before replacing it; cancelling the dialog changes nothing and shows no error |
| 3 | Equalizer, import a `.txt` | A native file dialog opens; the preview of the import appears |
| 4 | Queue, save list over an existing `.m3u8` | Windows asks before replacing it. Loading a list opens a native dialog and the tracks resolve relative to that file |
| 5 | Skins, "Importar" a `.wsz` | A native file dialog opens and the skin is applied |
| 6 | Album editor, choose a cover, and "agregar pista" with a FLAC | Native dialogs open; the cover preview shows the chosen image |
| 7 | Library, open the folder of an album | The folder opens in Explorer |
| 8 | Skins, "Ver en el museo" | The default browser opens skins.webamp.org |
| 9 | Open the Milkdrop window and let it cycle for a minute | Visuals draw; `frontend.log` has no CSP violation lines |

## 12. Security hardening of the engine (2026-12-10)

Offline checks live in `pnpm engine:selftest`. These steps cover what needs the real
network or a real drive. Run the optional network check with
`$env:RAYAO_SELFTEST_NET='1'; engine\bin\Release\RayaoEngine.exe selftest`: its
`F-01 (red)` line must pass (the AccurateRip pass over a synthetic album, over https).

| Step | What to do | Passed if |
|---|---|---|
| AccurateRip over https | Start a capture (Wireshark, or the proxy of your choice) and run `lookup` on a disc | No plain-HTTP request to `www.accuraterip.com`; port 443 traffic appears; `drive.offsetKnown` and `accurateRip.found` are as before |
| CTDB stays http | Same capture, `db.cuetools.net` | Requests still go over port 80 (CTDB has no TLS): this is why `verification` never calls a CTDB-only result verified |
| Verify, disc known to both databases | `verify --cue <rip>` of a disc with AccurateRip and CTDB entries | `done.verification == "accuraterip"` and `accurate: true` |
| Verify, disc only in CTDB | `verify --cue <rip>` of a disc AccurateRip does not know (`accurateRip.found: false`, `ctdb.found: true` in `lookup`) | `verification == "ctdb-only"` and `accurate: false` |
| Repair, AccurateRip knows the disc | On a damaged disc (section 8) with a recoverable CTDB entry, let the automatic repair run | `repair-start`, then the status "Comprobando el resultado con AccurateRip...", then `done.repaired: true`, `done.verification == "repaired-accuraterip"`, `accurate: true`, `failedSectors` still the original count; the `.log` ends with the matching RAYAO line |
| Repair, AccurateRip does not know the disc | Same, with a disc AccurateRip lacks | `verification == "repaired-ctdb-only"`, `accurate: false` |
| Unread sectors, no repair | Section 8 with `autoRepair: false` | `verification == "failed-sectors"`, `accurate: false`, and the `.log` ends with the "NO está completa" warning naming the tracks |
| Cover | `lookup` and `rip` on a disc with MusicBrainz metadata | `coverThumb` present; the rip embeds the cover. With a forged `coverUrl` (edit the request JSON to `https://evil.example/x.jpg` or `file:///C:/Windows/win.ini`) the rip finishes and the status says "Sin carátula: ..." |
| Cue confinement | Edit a copy of a rip's `.cue`, set a `FILE` line to an absolute path of a scratch file, run `verify --cue ... --retag` and `repair --cue ...` | Both fail with "El cue nombra un archivo que Rayao no sigue"; the scratch file is untouched and no `_rayao_reparando` folder appears |
| Freedb | Rip and verify a disc | Works; `engine\bin\Release` has no `Freedb.dll` |
