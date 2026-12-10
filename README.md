# Rayao

[![CI](https://github.com/jj-p-p/rayao/actions/workflows/ci.yml/badge.svg)](https://github.com/jj-p-p/rayao/actions/workflows/ci.yml)
[![CodeQL](https://github.com/jj-p-p/rayao/actions/workflows/codeql.yml/badge.svg)](https://github.com/jj-p-p/rayao/actions/workflows/codeql.yml)
[![Release](https://img.shields.io/github/v/release/jj-p-p/rayao)](https://github.com/jj-p-p/rayao/releases/latest)

Rayao is a Windows desktop application that rips audio CDs in bit-perfect quality. It reads
the disc in secure mode, verifies the result against AccurateRip and CUETools DB (CTDB) and
repairs damaged sectors using the parity data that other users have already shared. It is
designed for scratched and physically damaged discs.

It also plays what it rips: a "Escuchar" (Listen) mode with Webamp (classic `.wsz` skins,
equalizer, Milkdrop visualizer), a library of the ripped albums and a synchronized lyrics
panel.

Rayao is built with Tauri v2, Rust and React/TypeScript, and published under GPL-3.0.

> The user interface is in Spanish, on purpose. The documentation and the code are in
> English. Spanish UI strings quoted in the documentation are followed by their English
> meaning the first time they appear.

## Download

[![Download Rayao](https://img.shields.io/github/v/release/jj-p-p/rayao?label=Download&style=for-the-badge)](https://github.com/jj-p-p/rayao/releases/latest)
[![Downloads](https://img.shields.io/github/downloads/jj-p-p/rayao/total?style=for-the-badge)](https://github.com/jj-p-p/rayao/releases)

Download `Rayao_<version>_x64-setup.exe` from the [latest release](https://github.com/jj-p-p/rayao/releases/latest)
and run it: it installs for the current user, without administrator rights (see Requirements).

The installer is not code-signed, so Windows SmartScreen may say "Windows protected your PC":
choose "More info" and then "Run anyway". Before that you can check the file:

- its SHA-256 is listed in the release notes and in `SHA256SUMS.txt`
  (`Get-FileHash .\Rayao_<version>_x64-setup.exe`);
- it carries a GitHub build provenance attestation, which proves it was built by this
  repository's release workflow from the tagged commit:
  `gh attestation verify Rayao_<version>_x64-setup.exe --repo jj-p-p/rayao`.

Security problems: see [SECURITY.md](SECURITY.md).

## Features

Ripping and verification:

- Secure-mode reading over SCSI (the CUETools ripper), with the drive's read offset looked up
  by its AccurateRip name and an optional Test & Copy pass.
- Read speed control through the MMC SET CD SPEED command (default 8x; 4x, 8x, 16x, 24x and
  maximum are offered), so that a cracked disc is not spun at full speed (ADR-0003).
- Per-track verification against AccurateRip and CUETools DB, with a status for every track.
  A copy that does not match, or that has failed sectors, is never presented as good.
- Automatic repair of failed sectors from CTDB's Reed-Solomon parity. The originals are moved
  to a backup folder and never overwritten or deleted.
- Output as one FLAC per track plus `.cue`, `.log` and cover art, with folder and track name
  templates and metadata lookup through CUETools DB and MusicBrainz.
- Verification and re-tagging of an existing rip (`verify --cue ... --retag`), and splitting
  of a single-file image into tracks with a PCM identity check (`split`).
- Optional submission of the result to CTDB, only if the user allows it. The audio never
  leaves the PC; only checksums are sent.
- Guided diagnosis when Windows Defender's controlled folder access blocks the engine
  (ADR-0004).

Listening:

- Webamp with classic `.wsz` skins, an in-app skin gallery backed by the Winamp Skin Museum
  (only queried when the user opens it), a 10-band equalizer with per-album profiles and
  Peace/Equalizer APO import and export, and a Milkdrop visualizer (Butterchurn).
- Library of the ripped folders, queue and `.m3u` playlists, keyboard shortcuts, media keys,
  buttons on the taskbar thumbnail, and restoration of the skin, window layout, window size
  and what was playing.
- Synchronized lyrics from the FLAC tags or from LRCLIB (off by default), shown in a panel
  that follows the song.
- Album editing from the library: tags and cover art (FLAC metadata writer that never touches
  the audio frames), MusicBrainz and Cover Art Archive lookup on request.

## Requirements

- Windows 10 (1803 or later) or Windows 11, 64-bit.
- .NET Framework 4.7.2 or later (included in Windows).
- Microsoft Edge WebView2 (included in Windows 11; on Windows 10 the installer installs it).
- A CD drive. If Defender's "Acceso controlado a carpetas" (Controlled folder access) is
  enabled, `RayaoEngine.exe` must be authorized; the app guides you on first start. See
  `docs/decisiones/ADR-0004-defender-acceso-controlado.md`.

## Build and run

Tools: stable Rust, Node 24, pnpm 11, .NET SDK 8 or later. The engine targets
.NET Framework 4.7.2, so the net472 reference assemblies are needed (Visual Studio or Build
Tools provide them; otherwise the SDK restores a NuGet package, see
`docs/seguridad/auditoria-dependencias-2026-09-28.md`, section 4).

```powershell
pnpm install          # UI dependencies (policy in pnpm-workspace.yaml)
pnpm engine           # builds the patched SCSI ripper and the C# engine into engine/bin/Release
pnpm engine:selftest  # engine self-tests (no drive needed)
pnpm tauri dev        # UI + shell in development mode
pnpm tauri build      # per-user NSIS setup (.exe) in src-tauri/target/release/bundle/nsis
```

Other scripts in `package.json`: `pnpm dev` (Vite dev server on port 1430, without the
shell), `pnpm build` (`tsc` type check and `vite build`), `pnpm preview`, and `pnpm ripper`
(only the patched SCSI ripper).

In development the shell looks for the engine in `<repo>\engine\bin\Release`. Do not rebuild
the engine while an installed copy of Rayao is open: it uses that same folder when run from
this repository.

The engine can also be run on its own:

```powershell
cd engine\bin\Release
.\RayaoEngine.exe drives
.\RayaoEngine.exe lookup --drive I
.\RayaoEngine.exe verify --cue "%USERPROFILE%\Music\Artist\Album\Artist - Album.cue" --retag
.\RayaoEngine.exe split --cue "%USERPROFILE%\Music\Artist\Album\Artist - Album.cue"
```

`split` separates a single-file image into FLAC tracks, without network access and without
touching the drive. It replaces the image only if the audio of the tracks is identical; the
original is kept in `original (imagen completa)` (original (full image)). A truncated or
damaged image is rejected without touching anything.

## Tests

`python -I scripts/cargo-cooldown.py` checks that no `src-tauri/Cargo.lock` version is yanked or
younger than 7 days (`--apply` fixes the lock); the release workflow runs it and refuses to
publish otherwise. The tests below also run in CI on every push and pull request.
Three manual Rust tests read real rips and are `#[ignore]`d: set `RAYAO_REAL_FLAC`,
`RAYAO_REAL_ALBUM` or `RAYAO_PROBE` and run `cargo test -- --include-ignored`; without the
variable they fail instead of passing.

```powershell
cd src-tauri; cargo test; cd ..             # Rust shell (FLAC parser and writer, library, skins, taskbar, ...)
node src/state.test.ts                      # UI state reducer and template preview
node src/player/player.test.ts              # player logic (lyrics, library, Webamp host, Milkdrop director)
node src/player/eq/eq.test.ts               # equalizer model
node src/player/album/album.test.ts         # album editing, .cue parser, MusicBrainz
pnpm engine:selftest                        # C# engine (requires `pnpm engine` first)
python scripts/check-css.py                 # balanced braces and comments in the stylesheets
node scripts/e2e/player-e2e.mjs             # player windows and controls in headless Edge (needs Microsoft Edge)
```

The Node test files have no dependencies and run directly under Node 24, which strips the
TypeScript types by itself (on Node 22 use `--experimental-strip-types`).

`bash scripts/mutation-check.sh` (Git Bash, from the repository root, clean working tree)
checks that the tests fail when the code is deliberately broken. It sources the per-phase
mutation lists in `scripts/mutation-check.d/`. `MUTATION_FILTER=<regex>` runs only the
mutations whose label matches, and `MUTATION_DRY=1` only checks that every mutation still
finds its target. A full run can take more than an hour.

Anything that touches the hardware (drive, Defender, taskbar, on-screen behavior) is covered
by the reproducible manual checklist in `docs/03-verificacion-manual.md`.

## Project layout

```
Rayao/
  engine/               C# engine (.NET Framework 4.7.2) on top of the CUETools libraries
  vendor/cuetools/      CUETools 2.2.6, trimmed to what is used (release verified by SHA-256)
  vendor/cuetools-src/  v2.2.6 sources of the SCSI ripper with Rayao's patch (ADR-0007)
  src-tauri/            Tauri v2 shell in Rust: launches the engine and forwards its events,
                        FLAC parser/writer, library index, skins, equalizer profiles,
                        taskbar buttons, window state
  src/                  React + Vite + TypeScript interface (src/player/ is the Listen mode)
  scripts/              mutation-check.sh and mutation-check.d/, check-css.py,
                        cargo-cooldown.py, e2e/player-e2e.mjs
  branding/             icon source (SVG) and installer art generation
  docs/                 vision, architecture, plan, manual verification, player and editing
                        notes, ADRs (decisiones/) and security reviews (seguridad/)
```

## Documentation

The documentation is written in English. The folder and file names keep their original
Spanish names.

- `docs/00-vision.md`: what Rayao is, the problem and the product principles.
- `docs/01-arquitectura.md`: the three processes, the JSON lines protocol, the rip and repair
  flows, the CSP.
- `docs/02-plan.md`: implementation plan by phases and parallel tracks.
- `docs/03-verificacion-manual.md`: manual verification with real hardware.
- `docs/04-reproductor.md`: design of the player (Listen mode).
- `docs/05-edicion-y-ventanas.md`: persistent windows, synchronized controls and disc editing.
- `docs/decisiones/`: architecture decision records (ADR-0001 to ADR-0018).
- `docs/seguridad/`: dependency audit and vetting reports.
- `branding/README.md`: icon and installer art.

## License

Rayao is published under the GNU GPL-3.0 (`LICENSE`), because it links and redistributes the
CUETools libraries, which are GPL-2.0-or-later.

Vendored third-party components:

- `vendor/cuetools/` holds the CUETools 2.2.6 release DLLs that the engine uses
  (CUETools.Processor, Codecs, CDImage, AccurateRip, CTDB, Ripper, Parity, Compression and
  others), plus TagLibSharp, Newtonsoft.Json and DeviceId, and in `plugins/` the
  Bwg.* libraries and the Flake FLAC encoder. The only license file shipped there is
  `vendor/cuetools/License.txt`: the CUETools GPL notice (version 2 or, at your option, any
  later version) followed by the notices of the components bundled with the original
  release. The vendor was later trimmed (no unrar, Monkey's Audio SDK or SharpZipLib, no
  native codec code); the inventory and the decisions are in
  `docs/seguridad/auditoria-dependencias-2026-09-28.md`.
- `vendor/cuetools-src/` holds the v2.2.6 sources of the CUETools SCSI ripper with Rayao's
  patch (`rayao-ripper.patch`). It is the only modified piece of CUETools, so the modified
  source travels with the repository.
- Webamp and Butterchurn are used as npm dependencies and are MIT-licensed (ADR-0005).

## Credits

- CUETools and CUETools DB, by Grigory Chudov: https://cue.tools
- AccurateRip, by Illustrate: https://www.accuraterip.com
- Metadata: MusicBrainz and freedb, through CUETools DB; MusicBrainz and Cover Art Archive
  queried directly when you ask for it.
- Webamp, by Jordan Eldredge, and Butterchurn, by Jordan Berg: https://webamp.org
- Skins: Winamp Skin Museum, queried only when you open the gallery.
- Synchronized lyrics: LRCLIB (https://lrclib.net), only if you enable it in the settings.
