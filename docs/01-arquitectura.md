# Rayao: arquitectura

## Tres procesos

```
+---------------------+     invoke / eventos     +---------------------+
|  UI (webview)       | <----------------------> |  Shell Tauri (Rust) |
|  React + Vite + TS  |                          |  src-tauri/         |
+---------------------+                          +----------+----------+
                                                            | stdin: stop / pause
                                                            | stdout: JSON lines
                                                 +----------v----------+
                                                 |  Motor (.NET 4.7.2) |
                                                 |  RayaoEngine.exe    |
                                                 |  + DLLs CUETools    |
                                                 +---------------------+
                                                            | SCSI (Bwg.Scsi)
                                                       [ lectora de CD ]
```

| Proceso | Carpeta | Responsabilidad |
|---|---|---|
| UI | `src/` | Estado de pantalla, edición de metadatos, ajustes, progreso y resultados. |
| Shell | `src-tauri/` | Resolver la ruta del motor, lanzarlo, reenviar sus líneas JSON como eventos Tauri, pasar `stop` y `pause` por stdin, persistir ajustes. No sabe nada de CDs. |
| Motor | `engine/` | Todo lo que toca el disco: lectura segura, offsets, AccurateRip, CTDB, metadatos, carátula, FLAC, cue, log, reparación. Construido sobre las librerías de CUETools 2.2.6 vendorizadas en `vendor/cuetools/`. |

## Por qué el motor es un proceso aparte

- **Aísla el runtime.** CUETools es .NET Framework 4.7 con DLL nativas (libFLAC,
  SCSI). Cargarlo dentro del binario Tauri no es posible; un sidecar lo mantiene en su
  propio dominio.
- **Se puede matar.** Un ripeo colgado por una lectora que no responde se corta
  terminando el proceso, sin llevarse la interfaz.
- **No contamina el binario.** Rayao.exe sigue siendo un ejecutable Tauri limpio; el
  motor y sus DLL viajan como recurso (`resources/engine`).
- **Contrato explícito.** Un protocolo de texto obliga a definir qué sale del motor,
  y hace que se pueda probar el motor solo, desde la consola.

Ver `docs/decisiones/ADR-0001-cuetools-como-motor-sidecar.md` para la justificación
frente al lineamiento "replicar antes que depender".

## Protocolo JSON lines

Cada línea de stdout del motor es un objeto JSON con un campo `ev`. Los comandos
de una sola respuesta (`drives`, `lookup`) emiten exactamente una línea `result`.
Los comandos largos (`rip`, `repair`) emiten una secuencia y terminan con `done`,
`stopped` o `error`. Cualquier salida de CUETools va a stderr y nunca al protocolo.
Los tipos viven en `engine/Protocol.cs` y se reflejan en `src/engine.ts`.

| `ev` | Emitido por | Campos | Significado |
|---|---|---|---|
| `result` | drives, lookup | `drives[]` o `drive`, `accurateRip`, `ctdb`, `releases[]` | Respuesta única. |
| `status` | todos | `text` | Texto de estado para la barra. |
| `speed` | rip | `requested`, `ok`, `problem` | Resultado del SET CD SPEED. |
| `databases` | rip | `accurateRip`, `ctdb`, `offset`, `offsetKnown` | Estado de las bases antes de leer. |
| `output` | rip | `cuePath`, `outDir` | Rutas de salida ya resueltas con las plantillas. |
| `read` | rip | `action`, `position`, `passStart`, `passEnd`, `pass`, `errors`, `speed`, `total`, `quality`, `track` | Progreso de lectura del ripper (sectores). `pass` mayor que 0 es un reintento. Se emite cada 120 ms como máximo, y siempre en los límites de pasada. |
| `progress` | rip, repair | `text`, `percent`, `input`, `output`, `phase` | Progreso de CUESheet (escritura, verificación, reparación). |
| `repair-start` | rip | `cuePath` | Comienza la reparación automática. |
| `repair-entry` | repair | `confidence`, `choices` | Entrada de CTDB elegida para reparar. |
| `done` | rip, repair | Ver `RipDone` en Protocol.cs | Resultado final con estado por pista. |
| `stopped` | rip | ninguno | El usuario detuvo el ripeo. |
| `error` | todos | `text`, `detail` | Fallo. `detail` trae la pila para el log. |
| `stderr` | shell | `text` | Línea de stderr del motor, reenviada por el shell. |

Estructuras compartidas: `DriveDto`, `TocDto`, `TrackDto`, `ReleaseDto`, `DbStatusDto`,
`DbEntryDto`, `TrackResultDto`, `RipDone`, `RipRequest`.

### Control por stdin

El shell escribe `stop` o `pause` (alterna) en el stdin del motor, que llama a
`CUESheet.Stop()` o `Pause()`. `kill` termina el proceso desde el shell.

## Flujo de un ripeo

1. **Velocidad.** `DriveSpeed.Apply` envía SET CD SPEED con Bwg.Scsi antes de que el
   ripper abra la unidad. Evento `speed`. Ver ADR-0003.
2. **Abrir unidad.** Se instancia el ripper SCSI de CUETools, se lee la TOC y se aplica
   el nivel de corrección (`mode`: 0 rápido, 1 seguro, 2 paranoico).
3. **Offset.** `AccurateRipVerify.FindDriveReadOffset` busca el offset de lectura de
   la lectora por su nombre AccurateRip. Si no se conoce, se usa 0 y se avisa.
4. **Bases de datos.** `UseCUEToolsDB` y `UseAccurateRip` consultan CTDB y AccurateRip
   con la TOC. Evento `databases`.
5. **Metadatos y carátula.** Se copia la metadata editada en la UI (`ReleaseDto`) al
   `CUESheet`. Si hay `coverUrl` y el usuario lo permite, se descarga vía CTDB y se
   embebe como portada.
6. **Rutas.** Se arma la plantilla `outDir\<folderTemplate>.cue` y CUETools resuelve
   `%artist%`, `%album%`, `%year%`, etc. `trackTemplate` nombra cada pista. Evento
   `output`.
7. **Test & Copy** (opcional). `TestBeforeCopy` lee el disco entero una vez más y
   compara.
8. **Go().** CUESheet lee el disco, escribe FLAC por pista (o imagen única con cue
   embebido), calcula checksums, escribe cue, log y accurip. Eventos `read` y
   `progress`.
9. **Envío a CTDB** (opcional). `CTDB.Submit` con la confianza de AccurateRip y una
   estimación de calidad basada en sectores fallidos.
10. **Resultados por pista.** Confianza AccurateRip, confianza CTDB, CRC, sectores
    fallidos por pista, estado global y log. Se decide `canRepair`: hubo sectores
    fallidos, CTDB respondió y existe una entrada recuperable.
11. **Reparación automática** (opcional, si `canRepair`). Se cierra la unidad y se
    ejecuta el flujo de reparación sobre los archivos recién escritos. Al terminar,
    los originales se mueven a `original (con errores)` dentro de la carpeta del
    álbum y los reparados ocupan su lugar.
12. **Expulsar** (opcional). Evento `done`.

## Flujo de reparación

1. Se abre el `.cue` con un `CUESheet` nuevo y se generan nombres de salida en una
   carpeta temporal (`_rayao_reparando`).
2. Se ejecuta el script `repair` de CUESheet: verifica contra CTDB en modo difuso,
   corre AccurateRip sobre los datos, y pide elegir una entrada de CTDB.
3. Rayao responde al evento de selección con la entrada de **mayor confianza** que
   tenga errores respecto a nuestro rip y sea recuperable (`hasErrors && canRecover`).
   Si no hay ninguna, no se escribe nada y se informa el estado.
4. CUESheet reescribe el audio aplicando la paridad, y vuelve a verificar con
   AccurateRip lo reparado.
5. Swap de archivos, no destructivo: solo se mueven los archivos que el `.cue` nombra
   más el propio `.cue` y sus hermanos `.accurip`/`.m3u` (el `.log` del ripeo físico y
   `folder.jpg` se quedan). Los originales van a una carpeta de resguardo nueva,
   `original (con errores)` o `original (con errores) (2)`, `(3)`... si ya existía;
   los reparados ocupan su lugar; ningún archivo se sobrescribe. Si cualquier
   movimiento falla, todos los anteriores se deshacen y la carpeta queda como estaba.
   La carpeta temporal se elimina solo si el motor la creó en esta ejecución y quedó
   vacía. Con `repair --cue X --out D`, `D` debe ser nueva o estar vacía: los reparados
   se escriben ahí y los originales no se tocan.
6. Un `stop` recibido antes de que exista la hoja (apertura de unidad, consultas) o
   entre el ripeo y la reparación queda latente y se aplica en el siguiente límite de
   fase; nunca se ignora.

## Dónde viven las cosas

| Qué | Dónde |
|---|---|
| Ajustes del usuario | `settings.json` en `app_config_dir` (`%APPDATA%\com.kakas.rayao`). |
| Última petición de ripeo | `last-rip-request.json` en `app_local_data_dir`. Se pasa al motor como archivo porque lleva títulos editados con caracteres arbitrarios. |
| Motor en desarrollo | `engine/bin/Release/` (salida de `pnpm engine`). |
| Motor empaquetado | `resources/engine/` junto a `Rayao.exe`. |
| Salida de audio | `outDir` elegido por el usuario; por defecto la carpeta Música. |

## Restricciones duras

- **Nunca se borra un rip.** Ni el motor ni el shell eliminan archivos de audio. La
  reparación mueve, no borra; solo elimina su carpeta temporal.
- **Los originales con errores se conservan** siempre que una reparación los reemplaza.
- **El motor solo escribe dentro de `outDir`.** Las únicas excepciones son los archivos
  de estado del shell (`settings.json`, `last-rip-request.json`) y la caché de
  metadatos de CUETools.
- **La app no debilita la seguridad del sistema.** El bloqueo de Defender se
  diagnostica y se guía, no se salta. Ver ADR-0004.

## Reproductor: CSP y asset protocol

- `script-src 'unsafe-eval'` (2026-09-29): Milkdrop compila sus presets con `new Function`.
  Decisión del usuario; detalle y riesgo en la adenda de ADR-0005.

El reproductor (Fase 5) necesita que el webview lea archivos locales y ejecute
Milkdrop. Cada apertura del CSP en `tauri.conf.json` tiene un motivo concreto y no se
amplía más de lo necesario:

| Directiva | Valor añadido | Por qué |
|---|---|---|
| `assetProtocol.enable` + `scope` | `true`, `["$AUDIO/**"]` | Los FLAC se sirven al `<audio>` por `asset://` (`convertFileSrc`). El alcance inicial es la carpeta Música; al arrancar y al cambiar las carpetas de biblioteca, el shell amplía el alcance en tiempo de ejecución solo a esas carpetas y a la caché de carátulas (`allow_directory`). |
| `media-src` | `'self' blob: asset: http://asset.localhost` | Reproducción de los archivos de la biblioteca; `blob:` para skins y audio cargados en memoria. |
| `img-src` | `blob: asset: http://asset.localhost` | Carátulas cacheadas en app_local_data/covers y sprites de skins descomprimidos en memoria. |
| `connect-src` | `blob: asset: http://asset.localhost https://lrclib.net` | `fetch` de archivos locales y el único proveedor de letras activo por defecto (ADR-0006). `blob:` porque Webamp 2.3.1 carga toda skin con `fetch(url)`, incluidas las que la UI entrega desde bytes leídos por `read_skin_file` como URL `blob:`. |
| `script-src` | `'wasm-unsafe-eval'` | Butterchurn compila los presets Milkdrop a WebAssembly en tiempo de ejecución. No se agrega `'unsafe-eval'`. |
| `worker-src` | `'self' blob:` | Workers del decodificador y del visualizador. |

Comandos del shell para el reproductor: `library_roots_get/set`, `library_scan`
(emite `rayao://library-progress`), `library_get`, `track_lyrics_embedded`,
`lyrics_cache_get/set`, `read_skin_file` (solo `.wsz`/`.zip`, máximo 20 MB) y
`save_lrc_next_to_track` (nunca sobrescribe). Los metadatos FLAC se leen con un parser
propio (`src-tauri/src/flac.rs`) que solo recorre los bloques de metadatos.
Habilitar `protocol-asset` en tauri añade el crate `http-range` (rangos HTTP para el
`<audio>`), verificado con `scripts/cargo-cooldown.py`.
- `connect-src https://api.webamp.org https://r2.webampskins.org` e `img-src https://r2.webampskins.org`:
  galería de skins (ADR-0008). La búsqueda va al GraphQL del Museo de Skins y las capturas y
  archivos `.wsz` se descargan del CDN con `fetch`, solo cuando el usuario abre la pestaña Museo.

