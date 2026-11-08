# Rayao: reproductor

Estado: propuesta de diseño (2026-09-28). No hay código todavía. Ninguna dependencia
se instala hasta que el vetado (`docs/seguridad/vetado-reproductor-2026-09-28.md`,
pendiente) y las ADR-0005 y ADR-0006 estén aceptadas.

## Qué es

Un reproductor de escritorio al estilo Winamp dentro de Rayao: la misma app que ripea
también escucha. Usa skins clásicas reales (`.wsz`), visualizadores Milkdrop y un panel
de letras sincronizadas. Reproduce directamente los FLAC que Rayao produce, sin
transcodificar.

La petición que lo origina, en palabras del usuario: "un reproductor corte winamp con
los visualizadores bacanes y sus skins pulentas, onda que sirva para rippear y para
escuchar, además de las skins bacanes me gustaría tener lector de letras potenciado
con musixmatch".

## Para quién

Para quien ripea su colección con Rayao y quiere escucharla ahí mismo, con la estética
y la sensación de Winamp: ventana principal con skin, ecualizador, lista de
reproducción, visualizador a pantalla completa y letras que siguen la canción.

## Principios

- **Winamp de verdad.** Skins `.wsz` tal como se publicaron, visualizadores Milkdrop
  con presets originales. No una imitación con CSS.
- **Sin transcodificar.** FLAC directo al pipeline de audio del webview. Aquí no aplica
  "bit-perfect" (el sistema mezcla y remuestrea), pero sí "sin pérdida añadida".
- **Local primero.** La biblioteca, el índice y la caché de letras viven en el PC. Solo
  salen datos hacia un proveedor de letras cuando el usuario activa ese proveedor, y
  solo los mínimos: artista, título, álbum y duración.
- **Todo configurable.** Skin, presets, proveedores de letras, carpetas de biblioteca,
  comportamiento al terminar un rip, teclas.
- **Módulo separado del ripeo.** Comparte shell, ajustes y biblioteca, no comparte
  estado de sesión ni contratos con el motor de ripeo.

## Alcance v1

- Biblioteca: las carpetas que Rayao ripea (la carpeta de salida configurada) más
  carpetas que el usuario agregue. Índice local por álbum y pista.
- Reproducción: play, pausa, siguiente, anterior, posición, volumen, balance, repetir,
  aleatorio, cola (lista de reproducción editable).
- Skins clásicas `.wsz` cargadas por el usuario desde disco (sin descargas
  automáticas), con la skin base de Winamp por defecto.
- Ecualizador: el del skin, si la librería de skins lo expone; se conecta a un
  `BiquadFilterNode` por banda en Web Audio.
- Visualizador Milkdrop con presets, ventana propia o a pantalla completa, cambio de
  preset manual y automático.
- Letras: incrustadas en los tags, LRCLIB y Musixmatch (opcional, con la key del
  usuario), en un panel propio con resaltado sincronizado cuando hay tiempos.
- Teclas multimedia del teclado y del sistema (Media Session API).
- Integración con el ripeo: al terminar un rip, botón "Escuchar ahora" que carga el
  álbum en la cola.

## Fuera de alcance v1

- Streaming o servicios en línea de música.
- ReplayGain y normalización de volumen.
- Reproducción gapless perfecta (se acepta un hueco mínimo entre pistas).
- ~~Edición de tags desde el reproductor.~~ Implementada en la Fase 7: ver `docs/05-edicion-y-ventanas.md`.
- Skins modernas de Winamp 3/5 (`.wal`).
- Conversión de formatos.

## Arquitectura propuesta

Todo el reproductor vive en la capa de UI (webview React). El shell Rust aporta
escaneo de carpetas y lectura de tags; el motor C# no participa.

```
+---------------------------------------------------------------------------+
| UI (React)                                                                |
|                                                                           |
|  Library  ---->  Player  ---->  Visualizer                                |
|    |               |   \                                                  |
|    |               |    +----> Skin (ventana principal, EQ, playlist)     |
|    |               |                                                      |
|    +-------------> Lyrics (incrustadas > LRCLIB > Musixmatch)             |
+---------------------------------------------------------------------------+
        |  invoke                            |  asset://  (archivos locales)
+-------v------------------------------------v------------------------------+
| Shell Rust (Tauri)                                                        |
|  scan_library(paths) -> índice JSON en app_local_data                     |
|  read_tags(file) -> título, artista, álbum, duración, letras incrustadas  |
|  lyrics_fetch(provider, query) -> texto o LRC (solo si el proveedor está  |
|  activado; guarda caché local)                                            |
+---------------------------------------------------------------------------+
```

Contratos entre módulos:

| Módulo | Ofrece | Consume |
|---|---|---|
| Library | `Track { id, path, title, artist, album, year, trackNumber, durationSec, hasEmbeddedLyrics }`, `Album { id, title, artist, year, cover, tracks[] }`, búsqueda y listado | `scan_library`, `read_tags` del shell |
| Player | `play(track)`, `pause()`, `seek(sec)`, `setVolume`, `queue`, eventos `time`, `trackChanged`, `ended`; expone el `AudioContext` y un `AnalyserNode` | `Track` de Library; URL `asset://` del archivo |
| Skin | Ventana con skin, controles, EQ, playlist; traduce acciones del skin a llamadas de Player | Player, `.wsz` del usuario |
| Visualizer | Render Milkdrop en un canvas; `setPreset`, `next`, `fullscreen` | `AnalyserNode` de Player |
| Lyrics | `LyricsResult { source, synced, lines: { timeSec?, text }[] }` para la pista actual | `Track` de Library, tiempo de Player, `lyrics_fetch` del shell |

Decisiones abiertas, resueltas en las ADR:

- Skins y visualizador con Webamp y Butterchurn, si el vetado los aprueba
  (ADR-0005). Es una excepción a "replicar antes que depender": parsear skins
  `.wsz` y reimplementar Milkdrop son proyectos enteros, y ambas librerías son MIT
  y maduras.
- Proveedores de letras y privacidad (ADR-0006).

Servir archivos locales: Tauri expone archivos con el protocolo `asset://` bajo un
alcance explícito. El alcance se limita a las carpetas de la biblioteca; el CSP de
`tauri.conf.json` incluye `media-src asset: http://asset.localhost` y, desde la Fase 6,
`connect-src` e `img-src` para el Museo de Skins (ADR-0008).

Lectura de tags: FLAC lleva comentarios Vorbis; el shell Rust los lee con un parser
propio (bloques `VORBIS_COMMENT` y `PICTURE` del contenedor FLAC son sencillos y bien
especificados), sin dependencia externa. Esto respeta "replicar antes que depender"
en el núcleo.

## Reproductor completo: lista de capacidades

Estado al 2026-09-29. "Hecho" significa implementado y con pruebas; "en curso" es la Fase 6.

| Capacidad | Estado | Notas |
|---|---|---|
| Transporte: play, pausa, stop, siguiente, anterior | hecho | Botones del skin y `webampHost` (play, pause, next, previous). |
| Barra de posición | hecho | La del skin. |
| Salto por clic en una línea de la letra | en curso | `webamp.seekToTime(segundos)` desde `LyricsPane` en letras sincronizadas. |
| Volumen y balance | en curso | Los controles del skin existen, pero la ventana principal no era visible (ver "Diseño de ventana"). Se agrega un control de volumen propio en la barra del escenario con `setVolume(0..100)` y la rueda del ratón. |
| Aleatorio y repetición | en curso | Acciones del store `TOGGLE_SHUFFLE` y `TOGGLE_REPEAT`; botones en la barra propia además de los del skin. |
| Cola y lista: agregar, quitar, reordenar, guardar y cargar `.m3u` | en curso | Agregar y reemplazar ya existen (`appendTracks`, `setTracksToPlay`); quitar y reordenar con la playlist del skin; `.m3u` con rutas relativas escrito por el shell. |
| Teclas multimedia | hecho | `enableMediaSession` de Webamp: título, artista, álbum, carátula, play/pausa/siguiente/anterior. |
| Atajos de teclado en la app | en curso | Espacio (play/pausa), flechas (saltar 5 s, volumen), N/P (pista), L (letra), K (skins). |
| "Sonando ahora" con carátula | en curso | Tarjeta sobre el escenario con carátula grande, título, artista, álbum y año. |
| Ecualizador con perfiles por álbum | en curso (ADR-0009) | Etapa 1 sobre las 10 bandas de Webamp; importación y exportación Peace/APO aproximadas. |
| Skins: galería, importación, instaladas | en curso (ADR-0008) | Museo de Skins de Winamp bajo demanda, `<app local data>/skins/`, papelera. |
| Visualizador Milkdrop | pendiente de decisión | Sus presets se compilan con `new Function`, bloqueado por el CSP (`script-src` sin `unsafe-eval`). Activarlo requiere abrir `'unsafe-eval'` solo en el modo Escuchar o un visualizador propio sin eval. Lo decide el usuario. |
| Letras: incrustadas, LRCLIB, guardar `.lrc` | hecho | LRCLIB apagado por defecto (ADR-0006); estado "error" para fallos de red. |
| Biblioteca: escaneo, búsqueda, carpetas raíz | hecho | Índice con carátulas; raíces explícitas en el backend. |
| Integración con el ripeo ("Escuchar ahora") | hecho | Escanea y encola el álbum recién ripeado. |

## Diseño de ventana

Hallazgo del 2026-09-29: Webamp no dibuja sus ventanas dentro del nodo que recibe
`renderInto`. Ese nodo solo aloja la raíz de React; las ventanas (principal, ecualizador,
lista, Milkdrop) van a un portal `div.webamp-desktop` que Webamp cuelga de `document.body`,
con posición absoluta respecto a la página. Consecuencias que el usuario vio: el escenario
de Rayao aparecía vacío ("extraño el reproductor"), las ventanas quedaban fuera de la vista
o detrás de otros paneles, y la página tenía scroll porque el escritorio de Webamp y la
letra empujaban el alto del documento.

Solución:

1. El escritorio de Webamp se posiciona con CSS propio sobre el escenario: `.webamp-desktop`
   pasa a `position: fixed` con el rectángulo del escenario (medido con
   `getBoundingClientRect` y actualizado con `ResizeObserver`), y las ventanas se colocan
   con `windowLayout` en coordenadas relativas a ese rectángulo. Al cambiar a Ripear, el
   escritorio se oculta (`display: none`), no se desmonta (Webamp filtra memoria al
   desmontar).
2. Sin scroll de página en modo Escuchar: `html, body` con `overflow: hidden` mientras el
   modo está activo, y cada panel (biblioteca, letra, galería) con su propio scroll interno
   (`min-height: 0` y `overflow: auto` en el hijo, no en la página).
3. El panel de letra se limita al alto del escenario; el resaltado se desplaza dentro del
   panel, nunca la página.
4. Escala 2x (`enableDoubleSizeMode`) se aplica al crear la instancia; si el escenario no
   alcanza para 2x, la UI lo avisa y vuelve a 1x.

## Datos y privacidad

| Dato | Dónde vive | Sale del PC |
|---|---|---|
| Índice de biblioteca | `app_local_data/library.json` | No |
| Skins y presets | Carpeta del usuario (`app_config/skins`, `app_config/presets`) | No |
| Letras incrustadas | Dentro del FLAC | No |
| Caché de letras descargadas | `app_local_data/lyrics/<hash>.json`; opcionalmente `.lrc` junto al FLAC si el usuario lo activa | No |
| Consulta a LRCLIB | Se envía artista, título, álbum y duración | Sí, solo con el proveedor activado |
| Consulta a Musixmatch | Igual, más la API key del usuario | Sí, solo con el proveedor activado y key propia |
| Ajustes del reproductor | `settings.json` existente | No |

Nunca se envía la ruta del archivo, el nombre del equipo ni identificadores del
usuario. Nunca se incrustan letras de terceros en un FLAC sin una acción explícita.

## Riesgos

| Riesgo | Impacto | Mitigación |
|---|---|---|
| Webamp o Butterchurn no pasan el vetado (postinstall, mantenimiento, tamaño) | Sin skins reales o sin Milkdrop | Alternativa documentada en ADR-0005: visualizador propio con WebGL y sin skins en v1. |
| Términos de Musixmatch no permiten uso en una app de escritorio con key personal | Proveedor no disponible | LRCLIB como proveedor principal; Musixmatch estrictamente opcional y desactivado por defecto. |
| WebView2 no decodifica algún FLAC (24 bit, tasas altas) | Pistas que no suenan | Rayao produce 16 bit 44,1 kHz; se prueba antes con las salidas del ripeo; fallback documentado, sin transcodificar en v1. |
| Skins maliciosas (`.wsz` es un zip con imágenes y texto) | Superficie de ataque en el parser | Solo skins elegidas por el usuario; parser en el sandbox del webview; sin ejecución de código de la skin. |
| Consumo de CPU y GPU del visualizador | Batería y ruido de ventiladores | Pausar el render cuando la ventana no es visible; presets con límite de FPS configurable. |
| Alcance del protocolo `asset://` demasiado amplio | Exposición de archivos al webview | Alcance restringido a las carpetas de la biblioteca, revisado en el code review. |

## Relación con el resto de Rayao

- Comparte `settings.json`, tema y acento, y el componente `Icon`.
- La vista de resultado del ripeo ofrece "Escuchar ahora".
- El reproductor no abre la lectora ni habla con el motor; ripear y escuchar pueden
  ocurrir a la vez.
