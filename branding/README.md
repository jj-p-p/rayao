# Rayao identity

- `rayao-icon.svg`: single source of the icon (a disc with a scratch that "heals"). Same
  concept as the interface's logo (`Logo` in `src/components/Icon.tsx`).
- `build-installer-art.ps1`: generates the installer images in `installer/`.

Regenerate everything after changing the SVG:

```powershell
pnpm tauri icon branding/rayao-icon.svg
Remove-Item -Recurse src-tauri/icons/android, src-tauri/icons/ios
powershell -NoProfile -ExecutionPolicy Bypass -File branding/build-installer-art.ps1
```

Colors: background `#2a211c` to `#110d0b`, disc border `#fbf5f0` to `#a99d94`, scratch
`#ff7a45` to `#ff4d2e` (app accent `#ff5c35`). Full decision in
`docs/decisiones/ADR-0010-instaladores-e-identidad.md`.
