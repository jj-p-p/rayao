# Rayao

Ripea tus CDs de audio en calidad bit-perfect, con verificación contra AccurateRip y
CUETools DB y reparación de sectores dañados usando la paridad que otros usuarios ya
compartieron. Pensado para discos rayados y con daño físico. Y los escucha: modo
"Escuchar" con Webamp (skins clásicas `.wsz`, ecualizador, visualizador Milkdrop),
biblioteca de lo ripeado y panel de letras sincronizadas.

Documentación: `docs/00-vision.md`, `docs/01-arquitectura.md`, `docs/02-plan.md`,
decisiones en `docs/decisiones/`.

## Requisitos

- Windows 10 (1803 o superior) o Windows 11, 64 bits.
- .NET Framework 4.7.2 o superior (incluido en Windows).
- Microsoft Edge WebView2 (incluido en Windows 11; en Windows 10 lo instala el
  instalador).
- Una lectora de CD. Si tienes activo el "Acceso controlado a carpetas" de Defender,
  debes autorizar `RayaoEngine.exe`; la app te guía en el primer arranque. Ver
  `docs/decisiones/ADR-0004-defender-acceso-controlado.md`.

## Compilar

Herramientas: Rust estable, Node 24, pnpm 11, .NET SDK 8 o superior.

```powershell
pnpm install          # dependencias de la interfaz (politica en pnpm-workspace.yaml)
pnpm engine           # compila el ripper SCSI parcheado y el motor C# en engine/bin/Release
pnpm engine:selftest  # autotests del motor (sin lectora)
pnpm tauri dev        # interfaz + shell en modo desarrollo
pnpm tauri build      # instaladores NSIS (.exe) y MSI (.msi) en src-tauri/target/release/bundle
```

El motor se puede probar solo:

```powershell
cd engine\bin\Release
.\RayaoEngine.exe drives
.\RayaoEngine.exe lookup --drive I
.\RayaoEngine.exe verify --cue "C:\Musica\Artista\Album\Artista - Album.cue" --retag
.\RayaoEngine.exe split --cue "C:\Musica\Artista\Album\Artista - Album.cue"
```

`split` separa una imagen de un solo archivo en pistas FLAC, sin red y sin tocar la lectora. Solo
reemplaza la imagen si el audio de las pistas es idéntico; la original queda en
`original (imagen completa)`. Una imagen truncada o dañada se rechaza sin tocar nada.

Pruebas: `cargo test` en `src-tauri`, `node src/state.test.ts`, `node src/player/player.test.ts`,
`pnpm engine:selftest`, `python scripts/check-css.py`; `bash scripts/mutation-check.sh` comprueba que las pruebas fallan
cuando el código se rompe a propósito.

## Estructura

```
Rayao/
  engine/          motor C# (.NET Framework 4.7.2) sobre las librerias de CUETools
  vendor/cuetools/ CUETools 2.2.6 recortado a lo que se usa (release verificado por SHA-256)
  vendor/cuetools-src/ fuentes v2.2.6 del ripper SCSI con el parche de Rayao (ADR-0007)
  src-tauri/       shell Tauri v2 en Rust: lanza el motor y reenvia sus eventos
  src/             interfaz React + Vite + TypeScript
  docs/            vision, arquitectura, plan, verificacion manual y ADRs
```

## Licencia

Rayao se publica bajo GNU GPL-3.0 (`LICENSE`), porque enlaza y redistribuye las
librerías de CUETools, que son GPL-2.0-or-later. La única pieza modificada de CUETools es
el ripper SCSI; su fuente y el parche están en `vendor/cuetools-src/`. Los avisos de terceros
están en `vendor/cuetools/License.txt`. Webamp y Butterchurn son MIT.

## Créditos

- CUETools y CUETools DB, de Grigory Chudov: https://cue.tools
- AccurateRip, de Illustrate: https://www.accuraterip.com
- Metadatos: MusicBrainz y freedb, a través de CUETools DB.
- Webamp, de Jordan Eldredge, y Butterchurn, de Jordan Berg: https://webamp.org
- Letras sincronizadas: LRCLIB (https://lrclib.net), solo si lo activas en ajustes.
