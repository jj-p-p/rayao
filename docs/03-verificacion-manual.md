# Rayao: verificación manual con hardware

Equipo de referencia: lectora externa USB hp HLDS DVDRW GUD1N (letra `I:`), Windows 11.
Disco de prueba: The Strokes, First Impressions of Earth, con una esquina dañada.
Disco de prueba sano: The Smiths, The Queen Is Dead, reedición 2017 (código de barras
0190295783365), disco 2 de 2.

## Resultado de la corrida del 2026-09-28

Disco: The Queen Is Dead, disco 2 de 2 (versión completa y demos), 13 pistas, 54,4 min.

| Paso | Resultado |
|---|---|
| Defender | Autorizado `RayaoEngine.exe` con `Add-MpPreference`; antes fallaba con `IoctlFailed`. |
| `drives` | `I:`, hp HLDS GUD1N, offset +6 conocido, `hasAudio: true`. |
| `lookup` | AccurateRip encontrado, 158 referencias. CTDB encontrado, 505, con paridad (entrada principal confianza 496). 13 ediciones de metadatos, carátula de MusicBrainz. |
| Velocidad | Evento `speed` con `ok: true` a 8x; velocidad efectiva entre 4x y 8x por la doble lectura del modo seguro. |
| Ripeo | Modo seguro, unos 25 minutos, 0 sectores fallidos, `pass` 1 solo como segunda lectura de verificación. |
| Archivos | 13 FLAC (367,6 MB), `.cue`, `.log`, `folder.jpg`. Nombres según plantilla, carpeta `The Smiths\1986 - The Queen Is Dead (disc 2 of 2)`. |
| Etiquetado | Falló en la pista 9: "el archivo está siendo utilizado por otro proceso". Spotify, con archivos locales activados, indexaba la carpeta. Pistas 1 a 8 con tags y carátula; 9 a 13 sin tags. Resuelto: el motor etiqueta por su cuenta con reintentos y `verify --cue --retag` completa un rip interrumpido. |
| Reparación | No aplicó (sin sectores fallidos). Pendiente de probar con el disco dañado. |

Pendiente: repetir el paso 3 con First Impressions of Earth a 4x en modo paranoico.

Antes de empezar: `RayaoEngine.exe` debe estar autorizado en el acceso controlado a
carpetas de Defender (ver ADR-0004). Si no, todo falla con `IoctlFailed`.

## 1. Detección de unidades

Comando: `RayaoEngine.exe drives` desde `engine/bin/Release`.

| Observar | Aprobado si |
|---|---|
| `letter` | `"I"`. |
| `arName` | Nombre no vacío con fabricante y modelo. |
| `offsetKnown` | `true`. Si es `false`, anotar el `arName` para buscar el offset a mano. |
| `hasAudio` | `true` con el disco puesto; `false` sin disco. |
| `toc.audioTracks` | Coincide con la contraportada del disco. |

## 2. Consulta de bases y metadatos

Comando: `RayaoEngine.exe lookup --drive I`.

| Observar | Aprobado si |
|---|---|
| `accurateRip.found` | `true` para un disco comercial conocido. |
| `ctdb.found` y `ctdb.total` | `true` y total mayor que 0. |
| `ctdb.entries[].hasParity` | Al menos una entrada con paridad para poder reparar. |
| `releases[0]` | Artista, álbum, año y títulos correctos; `coverThumb` presente. |
| Tiempo total | Menos de 15 segundos con red normal. |

## 3. Ripeo en modo seguro a 8x

Desde la UI: modo Seguro, velocidad 8x, Test & Copy apagado, reparación automática
encendida, envío a CTDB encendido, carpeta de salida en una ruta de prueba.

| Observar | Aprobado si |
|---|---|
| Evento `speed` | `ok: true`. Si `false`, anotar `problem`; la lectora puede no soportar el comando. |
| Ruido de la unidad | Baja velocidad audible. Si vibra o suena a golpes, detener y sacar el disco. |
| Eventos `read` | Avanzan por pista; `pass` mayor que 0 aparece solo en zonas con errores. |
| Archivos en la carpeta | Un `.flac` por pista, `.cue`, `.log`, `.accurip`, `folder.jpg`. |
| Nombres | Siguen la plantilla `%artist%\[%year% - ]%album%\...`. |
| `done.tracks[].arConfidence` | Mayor que 0 en pistas sin errores. |
| `done.failedSectors` | 0 si el daño no alcanza los datos; mayor que 0 si sí. |

## 4. Verificación

| Observar | Aprobado si |
|---|---|
| `done.accurate` | `true` cuando todas las pistas coinciden con AccurateRip. |
| `done.status` | Contiene `rip accurate` y el estado de CTDB. |
| Log | Sección "AccurateRip summary" con confianza por pista. |
| Tags del FLAC | `ACCURATERIPRESULT` y `CTDBTRACKCONFIDENCE` presentes (usar un lector de tags). |

## 5. Reparación

Solo aplica si el paso 3 dejó `failedSectors` mayor que 0 y `canRepair: true`.

| Observar | Aprobado si |
|---|---|
| Evento `repair-entry` | `confidence` mayor que 0. |
| Carpeta | Aparece `original (con errores)` con los archivos previos; los nuevos FLAC están en la raíz del álbum. |
| `done.repaired` | `true`. |
| `done.tracks[].arConfidence` | Mayor que 0 en las pistas reparadas. |
| Escucha | La zona reparada se reproduce sin cortes ni chasquidos. |

## 6. Detener y pausar

| Acción | Aprobado si |
|---|---|
| Pausar durante el rip | Evento `progress` con "Paused"; la unidad deja de leer; reanuda al pulsar de nuevo. |
| Detener | Evento `stopped`; el proceso del motor termina; la unidad queda libre para `lookup`. |

## 6b. Verificación y re-etiquetado de un rip existente

Comando: `RayaoEngine.exe verify --cue "<ruta al .cue>" --retag`.

| Observar | Aprobado si |
|---|---|
| Eventos `progress` con `phase: "verify"` | Avanzan hasta 100 sin tocar la lectora. |
| `done.accurate` o `done.ctdbAccurate` | `true` para un rip que ya verificó bien. |
| `done.untaggedFiles` | Lista vacía; si no, los archivos listados siguen bloqueados por otro programa. |
| Tags | Las 13 pistas con título, artista, álbum, carátula, `LOG`, `CTDBTRACKCONFIDENCE` y `ACCURATERIPCOUNT`. |

## 6c. Separar una imagen en pistas (ADR-0014)

Siempre sobre una copia en `%TEMP%`, copiando también los archivos ocultos (`folder.jpg` y
`AlbumArtSmall.jpg` lo son en el disco de R.E.M.; en PowerShell, `Copy-Item -Recurse -Force`).
Comando: `RayaoEngine.exe split --cue "<ruta al .cue>"`.

| Caso | Aprobado si |
|---|---|
| Imagen completa (R.E.M., disco 1) | `split-done` con `tracks: 21`, `pcmVerified: true` y `pcmMd5` igual a `streamInfoMd5` (`ff029caf6f0d215c8269cd185e944e63`). |
| Originales | La imagen, el `.cue` y el `.accurip` están en `original (imagen completa)` y son idénticos byte a byte a los de Música. `.log`, `folder.jpg` y `AlbumArtSmall.jpg` no se movieron. |
| Sin red | `Get-NetTCPConnection -OwningProcess <pid>` no muestra conexiones durante `split`. |
| Después | `verify --cue` abre el `.cue` nuevo y AccurateRip responde `rip accurate`. `repair --cue X --out <carpeta nueva>` abre el `.cue` sin error de apertura. |
| `stop` a mitad de la codificación | Evento `stopped`, código de salida 0, carpeta idéntica y sin `_rayao_separando`. |
| Imagen truncada (The Strokes) | Evento `error`, código de salida 1 y carpeta idéntica, sin pistas ni carpetas nuevas. |

## 7. Casos negativos

| Caso | Aprobado si |
|---|---|
| Sin disco | `drives` devuelve `hasDisc: false` sin error fatal; la UI muestra "sin disco". |
| Disco de datos | `lookup` responde error "no tiene pistas de audio". |
| Sin red | `lookup` responde con `accurateRip.found: false` y `ctdb.found: false`, y el rip sigue siendo posible. |
| Defender bloqueando | La UI muestra la pantalla de guía con el comando exacto. |

## 8. Disco dañado: errores duros de lectura (ADR-0007)

Disco: First Impressions of Earth (The Strokes), esquina saltada. Primer intento
(2026-09-29 02:41, app Tauri, seguro a 8x, destino Música): 11 de 14 pistas escritas y
abortó en la pista 12 con `medium error: UNRECOVERED READ ERROR`; la lectora USB quedó
desconectada del sistema tras el fallo. Con el ripper parcheado se espera:

| Paso | Qué observar | Aprobado si |
|---|---|---|
| Reconectar la lectora, `drives` | Aparece I: con 14 pistas | `hasAudio: true` |
| `rip` en modo seguro a 4x | Al llegar a la zona dañada el log de estado muestra sectores perdidos, pero el ripeo continúa | No hay evento `error`; llega `done` |
| Resultado | `failedSectors` mayor que 0 concentrado en las pistas 12 a 14; `canRepair` según CTDB | Las pistas 1 a 11 con AccurateRip correcto |
| Reparación automática | Si CTDB tiene una entrada recuperable, `repair-start` y `repaired: true` | AccurateRip coincide tras reparar |
| Tiempo | La zona dañada no debe costar más de unos minutos (límite de dos rechazos por sector) | Ripeo completo en menos de 1 hora |

Si `failedSectors` es muy alto y CTDB no puede reparar, el resultado se informa como "con
errores" y los archivos se conservan igual: nunca se descarta audio leído.

## 9. Corrida en pantalla del 2026-09-29 (build de release e instalador)

| Hora | Qué pasó | Causa | Estado |
|---|---|---|---|
| 15:11 | `pnpm tauri build` e instalación; al entrar en Escuchar la ventana quedó vacía ("murió") | El CSP de producción no permitía `data:` en `connect-src`; Webamp carga su skin por defecto con `fetch` de una URL `data:` y el fallo desmontó la interfaz | Corregido (commit dd4df84); la app corrió 20 s en Escuchar sin errores |
| 15:11 | Al abrir la app aparecía una consola cmd | `main.rs` sin `windows_subsystem = "windows"` (se había omitido por un bloqueo del clasificador de seguridad) | Corregido (dd4df84) |
| 15:25 | Instalador regenerado con ambas correcciones, motor y ripper parcheado incluidos | | Entregado |
| Después | "La app tiene scroll cuando no debería", "no puedo saltar en la letra con clic", "extraño el reproductor", "quiero cambiar el volumen" | Webamp dibuja sus ventanas en un portal `.webamp-desktop` colgado de `document.body`, no en el escenario; la letra larga y el escritorio empujan la página; no había salto por clic ni volumen propio | Fase 6, pista A |
| Después | "Las skins: la carpeta no tiene ninguna; quiero un selector in app" | Solo existía el diálogo de archivo | Fase 6, pista B (ADR-0008) |
| Después | "Una réplica de Peace para aplicar configs por disco" | No existía | Fase 6, pista C (ADR-0009) |

Nota: a partir de este build, todo error no capturado, promesa rechazada y bloqueo del CSP
queda en `AppData\Local\com.kakas.rayao\frontend.log`, y una sección que falla muestra el
error con un botón para volver en vez de dejar la ventana vacía.

## 10. Botones en la miniatura de la barra de tareas (ADR-0015)

Sin ejecutar todavía. Requiere el build de Rayao con la interfaz conectada a `rayao://taskbar`
y a `taskbar_set_playing`. Sin esa conexión solo aplican los pasos 1, 2, 3 y 8.

Hazlo sin ningún ripeo en curso: el paso 7 reinicia Explorer. Ten abierto
`AppData\Local\com.kakas.rayao\frontend.log` y busca líneas con `[barra de tareas]`.

| Paso | Acción | Aprobado si |
|---|---|---|
| 1 | Abre Rayao y pasa el puntero por su icono en la barra de tareas | Bajo la miniatura aparecen tres botones, en orden: anterior, reproducir, siguiente |
| 2 | Deja el puntero sobre cada botón | Ayudas "Anterior", "Reproducir" y "Siguiente" |
| 3 | Mira los glifos de cerca, con la escala de pantalla al 100 % y luego al 150 % (reinicia Rayao al cambiarla) | Blancos, nítidos, sin fondo ni borde negro y del tamaño de otros botones de la barra. Si se ven borrosos o pequeños, anótalo: ADR-0015 explica la diferencia entre `SM_CXSMICON` y `SM_CXICON` |
| 4 | Con una pista cargada, pulsa el botón central | Empieza a sonar; el botón pasa a pausa, con la ayuda "Pausar". Otro clic pausa y vuelve a "Reproducir" |
| 5 | Pulsa siguiente y anterior | Cambia la pista en el sentido correcto, y la miniatura sigue abierta tras el clic |
| 6 | Pausa y reanuda desde la propia ventana de Rayao | El botón central de la miniatura sigue el estado sin tocarlo |
| 7 | Con música sonando, reinicia Explorer: `Stop-Process -Name explorer` (Windows lo vuelve a abrir; si no, ejecuta `explorer.exe`) | La música no se corta, Rayao sigue abierta y, al volver la barra, los tres botones reaparecen con el central en pausa |
| 8 | Minimiza Rayao y usa los botones desde la miniatura | Los tres responden sin restaurar la ventana, y el botón central cambia de estado |
| 9 | Cierra Rayao | Se cierra sin error; el proceso desaparece del Administrador de tareas |
| 10 | Revisa `frontend.log` | Sin líneas `[barra de tareas]` de error. Una línea "botones pendientes de TaskbarButtonCreated" al arrancar es aceptable si los botones aparecen |

Un `S_OK` de COM no prueba que los botones existan (ADR-0015): el resultado de esta sección es
lo que se ve en pantalla, no la ausencia de errores en el registro.
