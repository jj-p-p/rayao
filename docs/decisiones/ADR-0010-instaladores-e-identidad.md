# ADR-0010: instaladores NSIS y MSI con identidad propia

Estado: aceptada, 2026-09-30.

## Contexto

El usuario pidió que Rayao se distribuya en NSIS y en MSI, con instaladores personalizados y
un logo propio en lugar del ícono por defecto de Tauri.

## Decisión

**Identidad.** El ícono (`branding/rayao-icon.svg`) retoma la marca que ya usa la interfaz
(`Logo` en `src/components/Icon.tsx`): un disco cruzado por una raya que se "cura", trazo
continuo que termina en puntos, en el acento naranja de la app (`#ff5c35`) sobre fondo oscuro.
Todos los íconos se generan desde ese SVG con `pnpm tauri icon branding/rayao-icon.svg`, y las
imágenes de los instaladores con `branding/build-installer-art.ps1` (System.Drawing, incluido
en Windows: sin dependencias nuevas). Se descartan las carpetas `icons/android` e `icons/ios`
que genera el comando, porque Rayao solo se distribuye para Windows.

**Instaladores** (`bundle` en `src-tauri/tauri.conf.json`):

| | NSIS (`.exe`) | MSI (`.msi`) |
|---|---|---|
| Ámbito | usuario actual, sin permisos de administrador | por máquina (Program Files), pide elevación |
| Idioma | español | es-ES (3082) |
| Imágenes | cabecera 150x57 y barra lateral 164x314 | banner 493x58 y fondo 493x312 |
| Licencia | página con la GPL-3.0 (`LICENSE`) | diálogo de licencia de WiX con la misma |

El MSI lleva un `upgradeCode` fijo, `DFAE2FFE-D06B-5165-813E-AB00AEA95CC0` (UUID v5 derivado
del identificador de la app). **No se cambia nunca**: es lo que permite que una versión nueva
del MSI reemplace a la anterior en vez de instalarse al lado.

**Herramientas.** El MSI lo produce WiX 3.14 y el NSIS, makensis; ambos los descarga y verifica
por hash el propio bundler de Tauri en `%LOCALAPPDATA%\tauri` (ya estaban en caché por OptiToggle).
No se añade nada al repositorio ni a las dependencias.

## Consecuencias

- `pnpm tauri build` genera los dos: `bundle/nsis/Rayao_<versión>_x64-setup.exe` y
  `bundle/msi/Rayao_<versión>_x64_es-ES.msi`.
- Con el MSI el motor queda en `C:\Program Files\Rayao\engine\RayaoEngine.exe`; si Defender
  tiene activo el acceso controlado a carpetas, esa ruta es la que hay que autorizar (la
  pantalla de bloqueo muestra la ruta real, ADR-0004).
- Si el logo cambia: editar el SVG, `pnpm tauri icon branding/rayao-icon.svg`, borrar
  `icons/android` e `icons/ios`, y ejecutar `branding/build-installer-art.ps1`.
