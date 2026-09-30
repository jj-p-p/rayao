# Identidad de Rayao

- `rayao-icon.svg`: fuente única del ícono (disco con una raya que se "cura"). Mismo concepto
  que el logotipo de la interfaz (`Logo` en `src/components/Icon.tsx`).
- `build-installer-art.ps1`: genera las imágenes de los instaladores en `installer/`.

Regenerar todo después de cambiar el SVG:

```powershell
pnpm tauri icon branding/rayao-icon.svg
Remove-Item -Recurse src-tauri/icons/android, src-tauri/icons/ios
powershell -NoProfile -ExecutionPolicy Bypass -File branding/build-installer-art.ps1
```

Colores: fondo `#2a211c` a `#110d0b`, borde del disco `#fbf5f0` a `#a99d94`, raya `#ff7a45` a
`#ff4d2e` (acento de la app `#ff5c35`). Decisión completa en
`docs/decisiones/ADR-0010-instaladores-e-identidad.md`.
