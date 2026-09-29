# Auditoría de dependencias a posteriori — 2026-09-28

Alcance: todo lo descargado el 2026-09-28 para Rayao sin vetado previo (ver ADR-0002):
paquetes npm (`pnpm-lock.yaml`), crates (`src-tauri/Cargo.lock`), restauración NuGet
(`engine/obj/project.assets.json`) y binarios vendorizados (`vendor/cuetools`).
Fecha de referencia para el cooldown: 2026-09-28. Auditor: revisión asistida, comandos
de solo lectura; no se instaló ni actualizó nada.

## 1. Resumen y veredicto

| Ítem | Veredicto | Motivo |
|---|---|---|
| Node (67 entradas de lock, 63 paquetes) | **Aceptar con cambios** | Todos legítimos, sin advisories, sin scripts de instalación ejecutados. 31 entradas (vite, rolldown, @tauri-apps/*) violan el cooldown de 7 días porque `pnpm-workspace.yaml` se creó después del `pnpm install`. `allowBuilds: esbuild` sobra: esbuild no está en el árbol. |
| Rust (483 crates) | **Aceptar con cambios** | Todos de crates.io, propietarios esperados, sin `build.rs` con acceso a red, `cargo audit` sin vulnerabilidades. 17 crates (familia tauri 2.12 / plugins, tao, serde_with, brotli-decompressor, window-vibrancy) tienen menos de 7 días. `dirs` está duplicado (6.0.0 y 7.0.0). |
| .NET | **Aceptar** | NuGet no restauró ningún paquete (`libraries: {}`). `Microsoft.NETFramework.ReferenceAssemblies` no se descargó; las referencias salen del targeting pack instalado en la máquina. Nada que vetar. |
| Binarios vendorizados (CUETools 2.2.6) | **Aceptar con cambios** | Release oficial del repo `gchudov/cuetools.net`, licencia GPL-2.0-or-later (no "GPL v3" como dice ADR-0001). Trae 6 DLL nativas y 20 plugins de los que Rayao usa 5; incluye `Unrar.dll 6.11` y `SharpZipLib 0.85` con CVE conocidos. Se recomienda recortar el vendor a lo que se usa. |

Decisiones que requieren al dueño: (a) regenerar lockfiles con cooldown o aceptar
explícitamente las versiones recientes; (b) qué encoder FLAC conservar (solo Flake,
administrado, o Flake + libFLAC nativo); (c) corregir la licencia declarada en ADR-0001
y definir bajo qué licencia se distribuye Rayao.

## 2. Inventario Node

Gestor: pnpm 11.7.0, Node 24.14.1. Lockfile v9.0, 67 entradas (63 paquetes únicos, 38
opcionales por plataforma). `pnpm audit --json`: 0 advisories. OSV (ecosistema npm) sobre
las 63 versiones: 0 advisories. Ninguna versión deprecada.

Momento real de instalación: `pnpm-lock.yaml` y `node_modules/.modules.yaml` fechados
2026-09-28 22:17 (UTC-3) = 2026-09-29T01:17Z. `pnpm-workspace.yaml` fechado 22:29, es decir
**12 minutos después**: el cooldown de 10080 min no regía. Sí regía el default de pnpm 11
(`minimumReleaseAge` = 1440 min), que todas las versiones cumplen. Umbral de 7 días
respecto al instante de instalación: 2026-09-22T01:17Z.

### 2.1 Paquetes, publicador y fecha (registro npm)

| Paquete | Versión | Publicado (UTC) | Publica | Provenance | Cooldown 7d |
|---|---|---|---|---|---|
| @tauri-apps/api | 2.12.0 | 2026-09-26 16:05 | GitHub Actions (tauri-apps) | sí | **viola** (2 días) |
| @tauri-apps/cli (+11 binarios `cli-*`) | 2.12.0 | 2026-09-26 17:08–17:11 | GitHub Actions (tauri-apps) | sí | **viola** |
| @tauri-apps/plugin-dialog | 2.8.0 | 2026-09-26 22:55 | GitHub Actions (tauri-apps) | sí | **viola** |
| @tauri-apps/plugin-opener | 2.6.0 | 2026-09-26 22:59 | GitHub Actions (tauri-apps) | sí | **viola** |
| vite | 8.3.1 | 2026-09-24 12:26 | GitHub Actions (vitejs) | sí | **viola** (4 días) |
| rolldown (+15 binarios `@rolldown/binding-*`) | 1.2.11 | 2026-09-24 13:54–14:30 | GitHub Actions (rolldown) | sí | **viola** |
| @oxc-project/types | 0.151.0 | 2026-09-21 12:25 | GitHub Actions (oxc-project) | sí | cumple por 13 h |
| @rolldown/pluginutils | 1.0.1 | 2026-05-13 | GitHub Actions | sí | cumple |
| react, react-dom, scheduler | 19.3.0 / 19.3.0 / 0.28.0 | 2026-09-09 | GitHub Actions (fb, react-bot) | sí | cumple |
| @types/react, @types/react-dom | 19.3.0 | 2026-09-09 | `types` (DefinitelyTyped) | no | cumple |
| @vitejs/plugin-react | 6.1.1 | 2026-08-28 | GitHub Actions (vitejs) | sí | cumple |
| typescript | 6.0.3 | 2026-04-16 | typescript-bot (Microsoft) | no | cumple |
| lightningcss (+11 binarios) | 1.33.0 | 2026-07-20 | devongovett (Parcel) | no | cumple |
| postcss | 8.5.28 | 2026-09-03 | GitHub Actions (postcss) | sí | cumple |
| nanoid | 3.3.19 | 2026-09-10 | GitHub Actions (ai) | sí | cumple |
| picomatch | 4.0.7 | 2026-08-24 | doowb (micromatch) | no | cumple |
| tinyglobby | 0.2.17 | 2026-05-30 | GitHub Actions (SuperchupuDev) | sí | cumple |
| fdir | 6.5.0 | 2025-08-14 | thecodrr | no | cumple |
| detect-libc | 2.1.2 | 2025-10-05 | GitHub Actions (lovell) | sí | cumple |
| csstype | 3.2.3 | 2025-11-17 | faddee | no | cumple |
| picocolors | 1.1.1 | 2024-10-16 | alexeyraspopov | no | cumple |
| source-map-js | 1.2.1 | 2024-09-08 | 7rulnik | no | cumple |
| fsevents | 2.3.3 | 2023-08-21 | pipobscure | no | cumple (solo darwin, no instalado) |

Legitimidad: los 63 nombres coinciden letra por letra con los paquetes canónicos y sus
`repository` apuntan a los repos oficiales (tauri-apps/tauri, tauri-apps/plugins-workspace,
vitejs/vite, rolldown/rolldown, oxc-project/oxc, facebook react, microsoft/TypeScript,
parcel-bundler/lightningcss, postcss/postcss, ai/nanoid, micromatch/picomatch, etc.).
Los mantenedores listados en el registro son los históricos de cada proyecto. No hay
typosquats ni paquetes de publicadores desconocidos. `nanoid` queda en la rama 3.x
porque `postcss` exige `^3.3.11`; 3.3.19 es una publicación de mantenimiento del mismo
autor con provenance.

Versión más nueva que sí cumpliría el cooldown (para regenerar el lock): vite 8.3.0
(2026-09-10), rolldown 1.2.9 (2026-09-16), @tauri-apps/api 2.11.1 (2026-06-17),
@tauri-apps/cli 2.11.5 (2026-09-20), plugin-dialog 2.7.3 y plugin-opener 2.5.5 (2026-08-31).
Salvo vite/rolldown, son exactamente las versiones del lock ya aceptado de OptiToggle.

### 2.2 Scripts de instalación

Se leyeron los `package.json` instalados en `node_modules/.pnpm` y los metadatos del
registro de las 63 versiones:

- Ningún paquete instalado declara `preinstall`, `install` ni `postinstall`.
- `lightningcss@1.33.0` declara `prepare: patch-package`; pnpm no ejecuta `prepare` en
  dependencias de registro (solo en dependencias git). No corrió.
- `fsevents@2.3.3` declara `install: node-gyp rebuild`; es `os: [darwin]`, optativo, y
  figura en `.modules.yaml` como omitido en Windows. No se descargó ni corrió.
- `.modules.yaml` no registra ningún build ejecutado ni ignorado. Consistente con pnpm 11,
  que bloquea builds no listados en `allowBuilds` (`strictDepBuilds` por defecto).
- **esbuild no está en el árbol.** Vite 8 usa rolldown (binario napi, sin postinstall) y
  declara esbuild solo como peer opcional. La entrada `allowBuilds: { esbuild: true }` no
  autoriza nada hoy; si en el futuro algo arrastra esbuild, quedaría preaprobado sin
  revisión. Conviene quitarla.

### 2.3 Comparación con OptiToggle (lock aceptado)

Idéntico en 48 entradas (react 19.3.0, vite 8.3.1, rolldown 1.2.11 y bindings,
lightningcss 1.33.0, typescript 6.0.3, postcss 8.5.28, @vitejs/plugin-react 6.1.1, etc.).
Diferencias:

- Nuevo en Rayao (solo cambios de versión, mismos publicadores): @tauri-apps/api
  2.11.1 → 2.12.0, @tauri-apps/cli 2.11.5 → 2.12.0 (y sus 11 binarios), plugin-dialog
  2.7.3 → 2.8.0, plugin-opener 2.5.5 → 2.6.0.
- Ausente en Rayao: toda la cadena de pruebas de OptiToggle (vitest 5.0.1, chai,
  @vitest/*, @jridgewell/*, magic-string, tinybench, etc.). Rayao no tiene tests JS aún.
- Nota colateral: `OptiToggle/pnpm-workspace.yaml` usa `onlyBuiltDependencies`, clave
  eliminada en pnpm 11 (reemplazada por `allowBuilds`). Con pnpm 11.7 esa allowlist ya no
  tiene efecto allí.

## 3. Inventario Rust

`Cargo.lock` con 483 crates + `rayao`, todos con `source = registry+https://github.com/rust-lang/crates.io-index`
(ninguna dependencia git ni path externa). Toolchain: cargo/rustc 1.96.0. Fecha del lock:
2026-09-28 22:26 (UTC-3) = 2026-09-29T01:26Z; umbral de 7 días: 2026-09-22T01:26Z.

Herramientas: `cargo audit` 0.22.2 (ya instalado; base RustSec de 1273 advisories
actualizada 2026-09-28) y consulta OSV por lote de las 483 versiones.

- Vulnerabilidades: **0**.
- Avisos: RUSTSEC-2024-0370 `proc-macro-error 1.0.4` (sin mantenimiento) y RUSTSEC-2024-0429
  `glib 0.18.5` (unsoundness). Ambos están solo en el subárbol GTK de Linux:
  `cargo tree -i` para el target Windows no los encuentra ("nothing to print"). No se
  compilan en el binario de Rayao. Ambos existen también en el lock de OptiToggle.

### 3.1 Los 46 crates nuevos o actualizados respecto a OptiToggle

Fuente: `https://crates.io/api/v1/crates/<name>` y `/owners`. Ninguno yanked. Columna
`build.rs` según el código descargado en `~/.cargo/registry/src`.

| Crate | Versión | Publicado | Publica / propietarios | Repositorio | build.rs | Cooldown 7d |
|---|---|---|---|---|---|---|
| tauri | 2.12.0 | 2026-09-26 | tauri-bot | tauri-apps/tauri | sí (cfg, Android; sin red) | **viola** |
| tauri-build | 2.7.0 | 2026-09-26 | tauri-bot | tauri-apps/tauri | no | **viola** |
| tauri-codegen | 2.7.0 | 2026-09-26 | tauri-bot | tauri-apps/tauri | no | **viola** |
| tauri-macros | 2.7.0 | 2026-09-26 | tauri-bot | tauri-apps/tauri | no | **viola** |
| tauri-plugin | 2.7.0 | 2026-09-26 | tauri-bot | tauri-apps/tauri | no | **viola** |
| tauri-runtime | 2.12.0 | 2026-09-26 | tauri-bot | tauri-apps/tauri | sí (cfg) | **viola** |
| tauri-runtime-wry | 2.12.0 | 2026-09-26 | tauri-bot | tauri-apps/tauri | sí (cfg) | **viola** |
| tauri-utils | 2.10.0 | 2026-09-26 | tauri-bot, nothingismagick | tauri-apps/tauri | no | **viola** |
| tauri-plugin-dialog | 2.8.0 | 2026-09-26 | tauri-bot | tauri-apps/plugins-workspace | sí (permisos) | **viola** |
| tauri-plugin-fs | 2.6.0 | 2026-09-26 | tauri-bot | tauri-apps/plugins-workspace | sí (permisos) | **viola** |
| tauri-plugin-opener | 2.6.0 | 2026-09-26 | tauri-bot | tauri-apps/plugins-workspace | sí (permisos) | **viola** |
| tauri-plugin-single-instance | 2.5.0 | 2026-09-26 | tauri-bot | tauri-apps/plugins-workspace | no | **viola** |
| tao | 0.37.1 | 2026-09-26 | tauri-bot | tauri-apps/tao | no | **viola** |
| serde_with | 3.24.0 | 2026-09-26 | trusted publishing GitHub `jonasbb/serde_with` (run 36256488764) | jonasbb/serde_with | no | **viola** |
| serde_with_macros | 3.24.0 | 2026-09-26 | ídem | jonasbb/serde_with | no | **viola** |
| brotli-decompressor | 6.0.1 | 2026-09-24 | danielrh (Dropbox) | dropbox/rust-brotli-decompressor | no | **viola** |
| window-vibrancy | 0.8.1 | 2026-09-22 17:05 | tauri-bot | tauri-apps/tauri-plugin-vibrancy | no | **viola** (6 d 8 h) |
| tray-icon | 0.25.1 | 2026-09-16 | tauri-bot | tauri-apps/tray-icon | sí (cfg) | cumple |
| muda | 0.20.0 | 2026-09-11 | tauri-bot | tauri-apps/muda | sí (cfg) | cumple |
| wry | 0.57.0 | 2026-09-08 | tauri-bot, wusyong | tauri-apps/wry | sí (cfg; Kotlin solo Android) | cumple |
| cssparser-macros | 0.7.1 | 2026-09-07 | SimonSapin, servo:cargo-publish | servo/rust-cssparser | no | cumple |
| dirs | 7.0.0 | 2026-09-05 | soc | codeberg.org/dirs/dirs-rs | no | cumple |
| brotli | 9.0.0 | 2026-09-02 | danielrh; SimonSapin, servo | dropbox/rust-brotli | no | cumple |
| cargo_toml | 1.0.1 | 2026-09-01 | kornelski | gitlab.com/lib.rs/cargo_toml | no | cumple |
| ctor | 1.0.13 | 2026-08-09 | mmastrac | mmastrac/linktime | no | cumple |
| infer | 0.22.0 | 2026-07-15 | bojand | bojand/infer | no | cumple |
| alloc-no-stdlib | 3.0.0 | 2026-06-14 | danielrh | dropbox/rust-alloc-no-stdlib | no | cumple |
| alloc-stdlib | 0.3.0 | 2026-06-14 | danielrh | dropbox/rust-alloc-no-stdlib | no | cumple |
| dom_query | 0.28.0 | 2026-05-18 | niklak | niklak/dom_query | no | cumple |
| selectors | 0.38.0 | 2026-05-06 | mrobinson; servo | servo/stylo | sí (genera tabla de atributos; sin red) | cumple |
| json-patch | 4.2.0 | 2026-04-30 | idubrov | idubrov/json-patch | no | cumple |
| cssparser | 0.37.0 | 2026-03-17 | emilio; servo | servo/rust-cssparser | no | cumple |
| html5ever | 0.39.0 | 2026-03-13 | jdm; servo | servo/html5ever | no | cumple |
| markup5ever | 0.39.0 | 2026-03-13 | jdm; servo | servo/html5ever | no | cumple |
| webview2-com | 0.39.1 | 2026-03-11 | wravery | wravery/webview2-rs | no | cumple |
| webview2-com-sys | 0.39.1 | 2026-03-11 | wravery | wravery/webview2-rs | sí (copia el SDK WebView2 incluido en el crate; sin red) | cumple |
| cfb | 0.14.0 | 2026-02-13 | mdsteele | mdsteele/rust-cfb | no | cumple |
| urlpattern | 0.6.0 | 2026-02-12 | trusted publishing GitHub `denoland/rust-urlpattern` | denoland/rust-urlpattern | no | cumple |
| windows | 0.62.2 | 2025-10-06 | kennykerr (Microsoft) | microsoft/windows-rs | no | cumple |
| windows-collections | 0.3.2 | 2025-10-06 | kennykerr | microsoft/windows-rs | no | cumple |
| windows-future | 0.3.2 | 2025-10-06 | kennykerr | microsoft/windows-rs | no | cumple |
| windows-numerics | 0.3.1 | 2025-10-06 | kennykerr | microsoft/windows-rs | no | cumple |
| windows-threading | 0.2.1 | 2025-10-06 | kennykerr | microsoft/windows-rs | no | cumple |
| keyboard-types | 0.8.3 | 2025-10-02 | madsmtm; rust-windowing | rust-windowing/keyboard-types | no | cumple |
| jsonptr | 0.7.1 | 2025-02-16 | chanced | chanced/jsonptr | no | cumple |
| ndk-context | 0.1.1 | 2022-04-19 | francesca64; rust-windowing, rust-mobile | rust-windowing/android-ndk-rs | — (solo Android; ni siquiera se descargó) | cumple |

Observaciones:

- Todos los propietarios son los esperados para cada proyecto (organización tauri-apps
  vía `tauri-bot`, Servo, Dropbox, Microsoft, Deno, rust-windowing, y autores individuales
  de larga trayectoria). `dirs` se movió de GitHub a Codeberg por decisión de su autor
  (`soc`); es el mismo crate y propietario.
- `build.rs`: 11 de los 46 tienen script de build. Ninguno abre conexiones ni ejecuta
  descargas: emiten `cargo:rustc-cfg`, leen variables `CARGO_CFG_*`, generan esquemas de
  permisos (plugins) o copian archivos incluidos en el propio `.crate`.
- `dirs 7.0.0` entra porque `tauri 2.12.0` y `tauri-build 2.7.0` declaran `dirs = "7"`;
  Rayao declara `dirs = "6"`, así que el lock contiene **dos copias** (6.0.0 y 7.0.0).
- Con `cargo tree -i` se confirmó que brotli, cfb/infer, dom_query, cargo_toml, etc. son
  transitivas de `tauri-utils`, `tauri-codegen` y `tauri-build` (procesado de
  `tauri.conf.json`, HTML e íconos en tiempo de compilación), no de código de Rayao.

Versión más nueva que cumpliría el cooldown para los 17 que lo violan: tauri 2.11.6
(2026-09-19), tauri-build/codegen/macros/plugin 2.6.3, tauri-runtime 2.11.3,
tauri-runtime-wry 2.11.4, tauri-utils 2.9.3, plugin-dialog 2.7.3, plugin-fs 2.5.2,
plugin-opener 2.5.5, plugin-single-instance 2.4.5, tao 0.37.0, serde_with 3.23.0,
brotli-decompressor 6.0.0, window-vibrancy 0.8.0. Coinciden con el lock de OptiToggle
(salvo tao y window-vibrancy, cuya versión la fija tauri-runtime-wry).

### 3.2 Cooldown equivalente en Rust

Cargo no tiene `minimumReleaseAge`. Opciones, en orden de esfuerzo:

1. **Política de lockfile (ya aplicable).** `Cargo.lock` está versionado; cada cambio de
   dependencias se hace con `cargo update -p <crate> --precise <ver>` y se revisa el diff
   del lock antes de commitear. Nunca `cargo update` a ciegas.
2. **Verificador de antigüedad (script propio, sin instalar nada).** Un script que lea
   `Cargo.lock`, consulte `https://crates.io/api/v1/crates/<name>/versions` y falle si
   alguna versión tiene menos de N días. Esbozo (Python 3, ya disponible en la máquina):

   ```python
   # scripts/cargo-cooldown.py  --  falla si un crate del lock tiene < 7 dias
   import re, json, sys, time, urllib.request
   from datetime import datetime, timezone, timedelta
   MIN = timedelta(days=7); HDR = {"User-Agent": "rayao-cooldown (juanpbarrigaq@gmail.com)"}
   lock = open("src-tauri/Cargo.lock", encoding="utf-8").read()
   pairs = re.findall(r'name = "([^"]+)"\nversion = "([^"]+)"\nsource = "registry', lock)
   bad = []
   for name, ver in pairs:
       d = json.load(urllib.request.urlopen(urllib.request.Request(
           f"https://crates.io/api/v1/crates/{name}/versions", headers=HDR)))
       ts = next(v["created_at"] for v in d["versions"] if v["num"] == ver)
       age = datetime.now(timezone.utc) - datetime.fromisoformat(ts.replace("Z", "+00:00"))
       if age < MIN: bad.append(f"{name}@{ver} ({age.days} d)")
       time.sleep(1)  # limite de crates.io: 1 req/s
   print("\n".join(bad) or "OK"); sys.exit(1 if bad else 0)
   ```

3. **`cargo audit` en cada cambio.** Ya está instalado (0.22.2). Ejecutar
   `cargo audit` y adjuntar la salida al PR/commit que toque `Cargo.lock`.
4. **`cargo deny` (futuro, requiere vetar e instalar la herramienta).** Cubre advisories,
   licencias, fuentes permitidas (`sources.allow-registry`) y bans de crates. No tiene
   cooldown, pero permite prohibir versiones concretas hasta que cumplan la edad.
5. **Pin exacto opcional.** `tauri = "=2.11.6"` en `Cargo.toml` tras vetado. Da control
   total pero obliga a editar `Cargo.toml` en cada actualización; el lock ya cumple ese
   papel si se respeta el punto 1.

## 4. .NET

Proyecto: `engine/RayaoEngine.csproj`, `net472`, SDK 10.0.201, `PlatformTarget x64`.

- `engine/obj/project.assets.json`: `"libraries": {}` y
  `"projectFileDependencyGroups": { ".NETFramework,Version=v4.7.2": [] }`. **NuGet no
  restauró ningún paquete.** No hay `PackageReference` en el csproj.
- `Microsoft.NETFramework.ReferenceAssemblies` **no** fue descargado: no existe en
  `%USERPROFILE%\.nuget\packages`. El SDK lo agrega implícitamente solo cuando falta el
  targeting pack; aquí las referencias se resolvieron desde
  `C:\Program Files (x86)\Reference Assemblies\Microsoft\Framework\.NETFramework\v4.7.2`
  (instalado con Visual Studio / Build Tools).
- Fuentes de restauración configuradas: `https://api.nuget.org/v3/index.json` y la carpeta
  local `C:\Program Files (x86)\Microsoft SDKs\NuGetPackages\` (offline de Visual Studio).
- Si en otra máquina falta el targeting pack, el SDK restaurará
  `Microsoft.NETFramework.ReferenceAssemblies.net472` (autor Microsoft, licencia MIT,
  repo `dotnet/reference-assemblies`, nuget.org). En ese caso hay que vetarlo y registrar
  la versión en este documento antes de aceptar el lock.
- Referencias privadas: todas apuntan a `vendor/cuetools` (`Private=false`); ver sección 5.

Recomendación: activar `<RestorePackagesWithLockFile>true</RestorePackagesWithLockFile>`
para que aparezca `engine/packages.lock.json` y cualquier paquete futuro quede fijado y
visible en el diff.

## 5. Binarios vendorizados: `vendor/cuetools` (CUETools 2.2.6)

- **Origen.** Release `v2.2.6` del repo `gchudov/cuetools.net`, publicado 2024-06-28T20:47Z.
  Assets según la API de GitHub: `CUETools_2.2.6.zip` (4 129 596 bytes, 127 424 descargas)
  y `CUETools_2.2.6.zip.sha256` (85 bytes), ambos subidos por `c72578` (colaborador del
  repo que mantiene los releases). El SHA-256
  `103b209502935c911f2162a5babfb21550476413aee13d88187e39783a2a2e32` fue verificado por el
  dueño contra el `.sha256` publicado; en esta auditoría no se recalculó porque el zip ya no
  está en disco. Las DLL administradas llevan `ProductVersion 2.2.6.0+4ddf769c…`
  (commit de build) y `CompanyName "Grigory Chudov"`.
- **Autor y licencia.** CUETools: Copyright 2006-2008 Moitah, 2008-2024 Gregory S. Chudov.
  `License.txt` dice "GNU General Public License … either version 2 of the License, or
  (at your option) any later version", es decir **GPL-2.0-or-later**, no GPL v3 en
  exclusiva. ADR-0001 debe corregirse. El mismo archivo agrega licencias de componentes:
  hdcd.dll (Christopher Key, permisiva), unrar.dll (freeware de A. Roshal, no libre),
  ALACDotNet, libFLAC (BSD-3), MAC_SDK (licencia propia de Monkey's Audio, no OSI, con
  obligación de contribuir cambios), libwavpack (BSD-3), FFmpeg.AutoGen (LGPL).
- **Tamaño.** 9,8 MB en total; `plugins/` 5,8 MB, `interop/` 856 KB, ejecutables 1,2 MB.

### 5.1 DLL nativas incluidas (x64) y quién las carga

| DLL nativa (plugins\x64) | Versión | Cargada por | Licencia | ¿La usa Rayao? |
|---|---|---|---|---|
| libFLAC_dynamic.dll | (sin VersionInfo) | CUETools.Codecs.libFLAC.dll | BSD-3 | No por defecto (ver 5.2) |
| hdcd.dll | (sin VersionInfo) | CUETools.Codecs.HDCD.dll | permisiva (C. Key) | No (`detectHDCD=false`) |
| libmp3lame.dll | 3.100 | CUETools.Codecs.libmp3lame.dll | LGPL | No |
| MACLibDll.dll | (sin VersionInfo) | CUETools.Codecs.MACLib.dll | Monkey's Audio (no libre) | No |
| Unrar.dll | 6.11.0 | CUETools.Compression.Rar.dll (mixed-mode) | freeware Roshal | No |
| wavpackdll.dll | 5.7.0 | CUETools.Codecs.libwavpack.dll | BSD-3 | No |

Además hay una copia completa para 32 bits en `plugins\win32` (el motor es x64) y
`plugins\x64\CUETools.Codecs.TTA.dll` (mixed-mode, C++/CLI). Plugins que dependen de
librerías del sistema o externas: `OpenCLNet.dll → opencl.dll`, `WindowsMediaLib.dll →
WMVCore.dll`, `CUETools.Codecs.ffmpegdll.dll → ffmpeg.dll` (no incluido; ese plugin falla
siempre al cargar).

Otras DLL administradas de terceros en el vendor: Newtonsoft.Json 13.0.3 (versión con el
fix de CVE-2024-21907), TagLibSharp 2.3.0, DeviceId 4.0.0, Freedb 1.0.0.1,
ICSharpCode.SharpZipLib **0.85.5** (2010; afectada por zip-slip CVE-2018-1002208 y
CVE-2021-32840/32841/32842, corregidas en 1.3.3), FFmpeg.AutoGen 6.1.0, OpenCLNet 0.5.1,
WindowsMediaLib 1.1.0.

### 5.2 Qué necesita Rayao

Código del motor (`engine/*.cs`): `CUEProcessorPlugins.ripper` (ICDRipper),
`AccurateRipVerify`, `CUESheet.OpenCD/UseAccurateRip/UseCUEToolsDB`, codificación FLAC vía
`config.formats["flac"].encoderLossless`, reparación CTDB (`CUETools.Parity`), tags
(TagLibSharp), JSON (Newtonsoft). `detectHDCD/decodeHDCD = false`. No decodifica archivos
de entrada (la fuente es la lectora), no lee archivos comprimidos.

Encoder FLAC por defecto: con una `CUEConfig` nueva, `CUEToolsCodecsConfig` registra
`flac` con `encoders.GetDefault("flac", true)`, que elige la **mayor** `Priority` entre
los encoders cargados. En el código fuente: Flake (`Name "cuetools"`, Priority 4) >
libFLAC (Priority 2) = FLACCL (Priority 2). Por tanto Rayao codifica con
**CUETools.Codecs.Flake.dll, 100 % administrado**, y no toca `libFLAC_dynamic.dll`.

Cargador de plugins (`CUEProcessorPlugins.cs`): enumera `plugins\CUETools.*.dll` solo en
el primer nivel, carga cada uno dentro de `try/catch` y registra encoders/decoders por
interfaz; el ripper es el primer tipo que implementa `ICDRipper`. Quitar plugins es
seguro por diseño: hoy ya falla silenciosamente `Codecs.ffmpegdll` (falta ffmpeg.dll).

Conjunto mínimo a conservar:

- Raíz: CUETools.Processor, Codecs, CDImage, AccurateRip, CTDB, CTDB.Types, Ripper,
  Parity, Compression (referenciada por Processor), Codecs.LossyWAV (ídem), TagLibSharp,
  Newtonsoft.Json, Freedb, DeviceId, License.txt. (CUEControls.dll y ProgressODoom.dll son
  controles WinForms de la GUI; probablemente prescindibles, verificar con `selftest`.)
- `plugins\`: CUETools.Ripper.SCSI.dll, Bwg.Scsi.dll, Bwg.Logging.dll, Bwg.Hardware.dll,
  CUETools.Codecs.Flake.dll. Opcional: CUETools.Codecs.libFLAC.dll + `x64\libFLAC_dynamic.dll`
  como respaldo nativo (BSD). Con solo Flake el vendor queda **sin código nativo de
  codecs**; Bwg.Scsi usa P/Invoke a `ntdll`/`kernel32` del sistema.

Prescindible (recomendado eliminar del vendor): todos los `*.exe` y `*.exe.config`,
`interop\`, `de-DE\`, `ru-RU\`, `plugins\de-DE\`, `plugins\ru-RU\`, `plugins\win32\`,
`plugins\flac.cl`, `user_profiles_enabled`, y los plugins ALAC, FLACCL, HDCD, MACLib,
MPEG, WMA, ffmpegdll, libmp3lame, libwavpack, Compression.Zip, junto con sus nativas y
auxiliares (OpenCLNet, WindowsMediaLib, FFmpeg.AutoGen, ICSharpCode.SharpZipLib, hdcd.dll,
MACLibDll.dll, libmp3lame.dll, wavpackdll.dll, Unrar.dll, CUETools.Compression.Rar.dll,
CUETools.Codecs.TTA.dll). Reduce el vendor de 9,8 MB a menos de 3 MB y elimina las dos
librerías con CVE (Unrar 6.11, SharpZipLib 0.85) y las dos licencias no libres.

### 5.3 Licencia y distribución

CUETools es GPL-2.0-or-later. `RayaoEngine.exe` enlaza y llama directamente a
`CUETools.Processor` y demás DLL, así que es un trabajo derivado: **si Rayao se distribuye,
el motor (y con criterio conservador, el paquete completo) debe publicarse bajo GPL v2 o
v3, con código fuente disponible y el texto de la licencia y los avisos de terceros
incluidos** (el `License.txt` del vendor ya trae los de hdcd, libFLAC, wavpack, etc.).
Mantener el shell Tauri con licencia distinta es defendible solo si la separación por
proceso y protocolo JSON se documenta como frontera; lo más simple y seguro es todo GPL-3.0.
Eliminar MACLib y Unrar evita además distribuir componentes con licencias que la FSF no
considera libres. El `LICENSE` del repo debe ser coherente con esto (revisar).

## 6. Hallazgos (por severidad)

| # | Severidad | Hallazgo | Evidencia |
|---|---|---|---|
| H1 | Media | 31 entradas npm y 17 crates con menos de 7 días al instalarse; el cooldown se configuró 12 min después del `pnpm install` y Cargo no lo tiene. Ninguna presenta indicios de compromiso, pero la política no se cumplió. | mtimes 22:17 vs 22:29; fechas del registro y de crates.io (secciones 2.1 y 3.1) |
| H2 | Media | El vendor incluye `Unrar.dll 6.11.0` (CVE-2022-30333, corregido en 6.12) y `ICSharpCode.SharpZipLib 0.85.5` (zip-slip, CVE-2021-3284x). Rayao no los usa, pero se copian a `engine/bin/Release` y viajan en el instalador. | VersionInfo de los archivos; `CopyCueTools` en el csproj |
| H3 | Media | Licencia mal declarada: ADR-0001 dice "GPL v3"; `License.txt` es GPL-2.0-or-later y además agrega MAC_SDK y unrar (no libres). Afecta la decisión de licencia de Rayao. | `vendor/cuetools/License.txt` líneas 1-20, 49-70, 144-178 |
| H4 | Baja | `allowBuilds: { esbuild: true }` preaprueba un paquete que no está en el árbol (Vite 8 usa rolldown). ADR-0002 repite la premisa incorrecta. | `pnpm-lock.yaml` sin esbuild; `vite@8.3.1` lo declara solo como peer opcional |
| H5 | Baja | `dirs` duplicado (6.0.0 por Rayao, 7.0.0 por tauri). Más código compilado del necesario. | `cargo tree -i dirs@6.0.0` / `dirs@7.0.0` |
| H6 | Baja | `CopyCueTools` excluye `de-DE`, `ru-RU` e `interop` de la raíz pero no `plugins\de-DE`, `plugins\ru-RU` ni `plugins\win32`; el `bin` recibe binarios de 32 bits y recursos que no se usan. | `engine/RayaoEngine.csproj`, target `CopyCueTools` |
| H7 | Baja | `Codecs.ffmpegdll` referencia `ffmpeg.dll`, que no está en el vendor: falla en cada arranque (silenciado por el try/catch del loader). Ruido y superficie sin función. | mapeo de referencias nativas (sección 5.1) |
| H8 | Info | Dos avisos RustSec (proc-macro-error unmaintained, glib unsound) solo en el subárbol Linux/GTK; no se compilan en Windows. Heredados de tauri, también en OptiToggle. | `cargo audit`; `cargo tree -i` vacío para el target actual |
| H9 | Info | `OptiToggle/pnpm-workspace.yaml` usa `onlyBuiltDependencies`, clave sin efecto en pnpm 11. Fuera de alcance de Rayao, pero conviene alinear. | doc pnpm "Build settings": removida en v11 |
| H10 | Info | Paquetes npm sin provenance: @types/*, typescript, lightningcss, csstype, fdir, picomatch, picocolors, source-map-js, fsevents. Son los publicadores históricos; se anota para seguimiento. | registro npm, campo `dist.attestations` |

## 6.1 Decisiones tomadas (2026-09-28, mismo día)

- H1: se regeneraron ambos lockfiles bajo el cooldown de 7 días (npm: vite 8.3.0,
  rolldown 1.2.9, @tauri-apps/api 2.11.1, cli 2.11.5, dialog 2.7.3, opener 2.5.5; Rust:
  tauri 2.11.6, tauri-build 2.6.3, plugins 2.7.3/2.5.5/2.4.5, serde_with 3.23.0,
  brotli-decompressor 6.0.0). `pnpm audit`: sin vulnerabilidades.
- H2, H3, H6, H7: vendor recortado al conjunto mínimo de la sección 5.2 (1,9 MB, sin
  código nativo, sin Unrar ni SharpZipLib ni MAC_SDK); ADR-0001, README y LICENSE
  corregidos a GPL-2.0-or-later (CUETools) y GPL-3.0 (Rayao).
- H4: `allowBuilds: {}` y ADR-0002 corregida.
- H5: con tauri 2.11.6 la versión compartida de `dirs` es 6.0.0, así que Rayao declara
  `dirs = "6"` (no "7" como se propuso asumiendo tauri 2.12); una sola copia en el árbol.
- Acción 5 hecha: `scripts/cargo-cooldown.py` resuelve el lock desde cero
  (`cargo generate-lockfile`) y baja cada crate con menos de 7 días a su versión compatible
  más antigua que cumpla; los grupos con versiones fijadas entre sí (wasm-bindgen, js-sys,
  web-sys) se bajan editando el lock y validando con `cargo fetch`. No se toma ningún
  lock de otro proyecto como referencia. Pendiente: evaluar `cargo deny` en una auditoría aparte.

## 6.2 Adenda 2026-09-29: reproductor

- `webamp` 2.3.1 (exacto): vetado en `vetado-reproductor-2026-09-28.md`; cero dependencias
  transitivas, sin scripts, provenance SLSA. `pnpm audit`: sin vulnerabilidades.
- Función `protocol-asset` de `tauri` (necesaria para reproducir archivos locales): añade un
  único crate, `http-range` 0.1.5 (MIT, 2022, más de 19 millones de descargas, dependencia
  declarada por Tauri para el manejo de `Range`). `scripts/cargo-cooldown.py`: el lock cumple.
  Aceptar.
- `CUETools.Ripper.SCSI.dll` ya no es el binario del release: se compila desde las fuentes del
  tag v2.2.6 con el parche de ADR-0007 (`vendor/cuetools-src`). Ningún paquete NuGet restaurado.

## 7. Acciones recomendadas

1. **Regenerar el lock npm con la política activa** (decisión del dueño: regenerar o
   aceptar las versiones actuales por escrito en este documento).

   ```powershell
   # en C:\Users\kakas\dev\Rayao
   Remove-Item pnpm-lock.yaml
   pnpm install            # minimumReleaseAge 10080 ya vigente
   pnpm audit
   git diff --stat         # revisar: se esperan vite 8.3.0, rolldown 1.2.9, @tauri-apps/api 2.11.1, cli 2.11.5, dialog 2.7.3, opener 2.5.5
   ```

   Si se prefiere conservar `@tauri-apps/*` 2.12 (misma versión que el crate `tauri`),
   agregar `minimumReleaseAgeExclude` con justificación:

   ```yaml
   minimumReleaseAgeExclude:
     - "@tauri-apps/api@2.12.0"
     - "@tauri-apps/cli@2.12.0"
   ```

2. **Ajustar `pnpm-workspace.yaml`**: quitar `esbuild` de `allowBuilds` (dejar el mapa
   vacío para que cualquier build futuro falle y obligue a revisión) y corregir el
   comentario en ADR-0002.

   ```yaml
   minimumReleaseAge: 10080
   allowBuilds: {}
   ```

3. **Alinear `Cargo.lock` con versiones de 7 días o más** (o aceptar por escrito):

   ```powershell
   # en C:\Users\kakas\dev\Rayao\src-tauri
   cargo update -p tauri --precise 2.11.6
   cargo update -p tauri-build --precise 2.6.3
   cargo update -p tauri-plugin-dialog --precise 2.7.3
   cargo update -p tauri-plugin-opener --precise 2.5.5
   cargo update -p tauri-plugin-single-instance --precise 2.4.5
   cargo update -p serde_with --precise 3.23.0
   cargo update -p brotli-decompressor --precise 6.0.0
   cargo audit
   git diff src-tauri/Cargo.lock   # confirmar que tao, tauri-runtime*, tauri-utils, window-vibrancy bajaron por arrastre
   ```

   Si se conserva tauri 2.12.0, alinear `@tauri-apps/api` 2.12.0 en npm (misma decisión)
   y dejar constancia aquí.

4. **Eliminar la copia duplicada de `dirs`**: en `Cargo.toml` cambiar `dirs = "6"` por
   `dirs = "7"` (7.0.0 tiene 23 días y mismo autor) y verificar la API usada; luego
   `cargo update -p dirs@6.0.0 --precise 7.0.0`.

5. **Adoptar el cooldown en Rust**: agregar `scripts/cargo-cooldown.py` (sección 3.2) y
   correrlo junto con `cargo audit` en cada cambio de `Cargo.lock`. Evaluar `cargo deny`
   como dependencia de herramienta en una auditoría aparte.

6. **Recortar `vendor/cuetools`** al conjunto de la sección 5.2 y probar:

   ```powershell
   # en C:\Users\kakas\dev\Rayao\vendor\cuetools
   Remove-Item *.exe, *.exe.config, user_profiles_enabled
   Remove-Item -Recurse interop, de-DE, ru-RU, plugins\de-DE, plugins\ru-RU, plugins\win32
   Remove-Item plugins\flac.cl, plugins\OpenCLNet.dll, plugins\WindowsMediaLib.dll, plugins\FFmpeg.AutoGen.dll, plugins\ICSharpCode.SharpZipLib.dll
   Remove-Item plugins\CUETools.Codecs.ALAC.dll, plugins\CUETools.Codecs.FLACCL.dll, plugins\CUETools.Codecs.HDCD.dll, plugins\CUETools.Codecs.MACLib.dll, plugins\CUETools.Codecs.MPEG.dll, plugins\CUETools.Codecs.WMA.dll, plugins\CUETools.Codecs.ffmpegdll.dll, plugins\CUETools.Codecs.libmp3lame.dll, plugins\CUETools.Codecs.libwavpack.dll, plugins\CUETools.Compression.Zip.dll
   Remove-Item plugins\x64\hdcd.dll, plugins\x64\MACLibDll.dll, plugins\x64\libmp3lame.dll, plugins\x64\wavpackdll.dll, plugins\x64\Unrar.dll, plugins\x64\CUETools.Compression.Rar.dll, plugins\x64\CUETools.Codecs.TTA.dll
   # Decision del dueno: conservar o no plugins\CUETools.Codecs.libFLAC.dll + plugins\x64\libFLAC_dynamic.dll
   cd ..\..
   pnpm engine
   engine\bin\Release\RayaoEngine.exe selftest
   engine\bin\Release\RayaoEngine.exe drives
   ```

   Registrar en este documento la lista final de archivos y su SHA-256
   (`Get-FileHash -Algorithm SHA256 vendor\cuetools\**\*.dll`).

7. **Corregir el csproj**: en `CopyCueTools`, agregar al `Exclude`
   `$(CueToolsDir)\plugins\de-DE\**;$(CueToolsDir)\plugins\ru-RU\**;$(CueToolsDir)\plugins\win32\**`
   (innecesario si se aplica el punto 6, pero protege ante un vendor futuro). Añadir
   `<RestorePackagesWithLockFile>true</RestorePackagesWithLockFile>`.

8. **Licencia**: corregir ADR-0001 ("GPL-2.0-or-later; Rayao se distribuye bajo GPL-3.0"),
   revisar `LICENSE` del repo, e incluir `vendor/cuetools/License.txt` en los recursos del
   instalador (ya se copia con el motor; confirmar que quede tras el recorte).

9. **Documentar la aceptación**: una vez aplicado lo anterior, anotar al pie de este
   archivo las versiones finales del lock y la fecha de aceptación.

## 8. Método

Comandos y fuentes (todo de solo lectura; sin instalaciones):

- Lockfiles: lectura íntegra de `pnpm-lock.yaml` (67 entradas) y extracción
  `name/version/source` de `Cargo.lock` (483 + rayao). Diferencias contra
  `C:\Users\kakas\dev\OptiToggle\pnpm-lock.yaml` y `...\OptiToggle\src-tauri\Cargo.lock`
  con `comm`.
- Registro npm: `https://registry.npmjs.org/<pkg>` para los 63 paquetes; campos
  `time[version]`, `versions[v]._npmUser`, `maintainers`, `repository`, `scripts`,
  `dist.attestations`, `deprecated`, `dist-tags.latest`. Versiones alternativas que cumplen
  el cooldown calculadas a partir de `time`.
- Scripts instalados: `node_modules/.pnpm/*/node_modules/**/package.json` y
  `node_modules/.modules.yaml` (sección `skipped`, sin builds ejecutados).
- Advisories npm: `pnpm audit --json` (0) y `https://api.osv.dev/v1/querybatch` con
  ecosistema `npm` (0).
- Documentación pnpm: `https://pnpm.io/settings/dependency-resolution` (`minimumReleaseAge`
  en minutos, default 1440 desde v11; `minimumReleaseAgeExclude`) y
  `https://pnpm.io/settings/build` (`allowBuilds` desde v10.26, `onlyBuiltDependencies`
  removido en v11, `strictDepBuilds` por defecto).
- crates.io: `https://crates.io/api/v1/crates/<name>` y `/owners` (46 crates; `created_at`,
  `published_by`, `yanked`, `repository`), `/crates/<name>/<ver>` para `trustpub_data` de
  serde_with y urlpattern, `/crates/<name>/versions` para las alternativas de cooldown.
  Checksum del lock cotejado con `checksum` de crates.io (serde_with 3.24.0
  `df9adc19…`); cargo verifica todos los checksums en cada build.
- RustSec: `cargo audit --json` (cargo-audit 0.22.2 preinstalado; base 1273 advisories,
  2026-09-28) y OSV `querybatch` con ecosistema `crates.io` para las 483 versiones.
  Localización de los avisos con `cargo tree --offline -i <crate>`.
- Árbol: `cargo tree --offline -i dirs@7.0.0`, `-i cargo_toml`, `-i dom_query`, `-i brotli`,
  `-i cfb`, `-i dirs@6.0.0`.
- `build.rs`: presencia y `grep -E 'http|reqwest|ureq|curl|download|Command::new'` sobre
  `~/.cargo/registry/src/index.crates.io-*/<crate>/build.rs` de los 46 crates.
- .NET: `engine/obj/project.assets.json`, `RayaoEngine.csproj.nuget.dgspec.json`,
  `RayaoEngine.csproj.nuget.g.props`; listado de `%USERPROFILE%\.nuget\packages`; existencia
  de `C:\Program Files (x86)\Reference Assemblies\Microsoft\Framework\.NETFramework\v4.7.2`.
- Vendor: `find` del árbol (98 archivos, 9,8 MB); `VersionInfo` de las DLL con PowerShell;
  búsqueda de cadenas ASCII/UTF-16 terminadas en `.dll` dentro de cada plugin para mapear
  dependencias nativas; `License.txt` completo. Release:
  `https://api.github.com/repos/gchudov/cuetools.net/releases/tags/v2.2.6`. Comportamiento
  del loader y encoder por defecto leído del código fuente en
  `https://github.com/gchudov/cuetools.net` (`CUETools.Processor/CUEProcessorPlugins.cs`,
  `CUETools.Codecs/CUEToolsCodecsConfig.cs`, `CUETools.Codecs/ViewModel/EncoderListViewModel.cs`,
  `CUETools.Codecs.Flake/EncoderSettings.cs`, `CUETools.Codecs.libFLAC/Writer.cs`,
  `CUETools.Codecs.FLACCL/FLACCLWriter.cs`).
- Uso real en Rayao: lectura de `engine/Session.cs`, `Commands.cs`, `Program.cs`,
  `RayaoEngine.csproj`, `src-tauri/Cargo.toml`, `tauri.conf.json`,
  `capabilities/default.json`, `.npmrc` del repo y del usuario, ADR-0001 a 0004.

Limitaciones: no se recalculó el SHA-256 del zip original (no está en disco); las
prioridades de encoder se leyeron del código en `master`, no del tag exacto 2.2.6 (los
valores 4/2/2 llevan años sin cambios, pero conviene confirmarlo con `selftest` tras el
recorte).
