# ADR-0010: NSIS and MSI installers with their own identity

Status: accepted, 2026-09-30. Amended 2026-12-10: only the per-user NSIS installer is shipped;
the MSI target and its `wix` configuration were removed (the MSI notes below are historical).

## Context

The user asked for Rayao to be distributed as NSIS and MSI, with customized installers and a
logo of its own instead of Tauri's default icon.

## Decision

**Identity.** The icon (`branding/rayao-icon.svg`) takes up the brand that the interface
already uses (`Logo` in `src/components/Icon.tsx`): a disc crossed by a scratch that "heals",
a continuous stroke ending in dots, in the app's orange accent (`#ff5c35`) on a dark
background. All the icons are generated from that SVG with
`pnpm tauri icon branding/rayao-icon.svg`, and the installer images with
`branding/build-installer-art.ps1` (System.Drawing, included in Windows: no new
dependencies). The `icons/android` and `icons/ios` folders that the command generates are
discarded, because Rayao is only distributed for Windows.

**Installers** (`bundle` in `src-tauri/tauri.conf.json`):

| | NSIS (`.exe`) | MSI (`.msi`) |
|---|---|---|
| Scope | current user, no administrator permissions | per machine (Program Files), asks for elevation |
| Language | Spanish | es-ES (3082) |
| Images | header 150x57 and sidebar 164x314 | banner 493x58 and background 493x312 |
| License | page with the GPL-3.0 (`LICENSE`) | WiX license dialog with the same |

The MSI carries a fixed `upgradeCode`, `DFAE2FFE-D06B-5165-813E-AB00AEA95CC0` (UUID v5
derived from the app identifier). **It is never changed**: it is what lets a new version of
the MSI replace the previous one instead of installing alongside it.

**Tools.** The MSI is produced by WiX 3.14 and the NSIS by makensis; both are downloaded and
hash-verified by Tauri's own bundler in `%LOCALAPPDATA%\tauri` (they were already cached
because of OptiToggle). Nothing is added to the repository or to the dependencies.

## Consequences

- `pnpm tauri build` generates both: `bundle/nsis/Rayao_<version>_x64-setup.exe` and
  `bundle/msi/Rayao_<version>_x64_es-ES.msi`.
- With the MSI the engine ends up in `C:\Program Files\Rayao\engine\RayaoEngine.exe`; if
  Defender has controlled folder access active, that path is the one to authorize (the block
  screen shows the real path, ADR-0004).
- If the logo changes: edit the SVG, `pnpm tauri icon branding/rayao-icon.svg`, delete
  `icons/android` and `icons/ios`, and run `branding/build-installer-art.ps1`.
