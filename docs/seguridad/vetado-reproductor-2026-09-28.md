# Vetado previo — módulo reproductor estilo Winamp (skins, Milkdrop, letras) — 2026-09-28

Alcance: dependencias candidatas para un reproductor de la biblioteca FLAC de Rayao con skins
clásicas de Winamp (.wsz), visualizador tipo Milkdrop y panel de letras. Revisión de
solo lectura (registro npm, GitHub API, jsDelivr, OSV, curl a documentación oficial); no se
instaló ni descargó nada al repo. Fecha de referencia para el cooldown de 7 días (ADR-0002):
2026-09-28. Complementa `auditoria-dependencias-2026-09-28.md`.

## 1. Resumen y veredicto por dependencia

| Ítem | Veredicto | Motivo corto |
|---|---|---|
| `webamp` 2.3.1 (2026-06-16, MIT) | **Aceptar con condiciones** | Publicación con provenance SLSA (GitHub Actions OIDC), cero dependencias de runtime, sin scripts de instalación, sin advisories. Condiciones: versión exacta, entrada `webamp` o `webamp/butterchurn` (nunca `webamp/lazy`), aceptar un segundo React 19.1.0 empaquetado (≈300 kB gzip), ajustar CSP, no depender de internals (Redux store, `__customMediaClass`) para lo crítico. |
| `butterchurn` 3.0.0-beta.5 (2025-07-13, MIT) | **Aceptar con condiciones** (solo si no se usa vía `webamp/butterchurn`) | Beta desde 2021, mantenimiento mínimo (3 commits en 2026, todos de CI), sin provenance. Trae `eel-wasm`, `@assemblyscript/loader`, `ecma-proposal-math-extensions`. Exige `'wasm-unsafe-eval'` en CSP. |
| `butterchurn` 2.6.7 (dist-tag `latest`, 2019) | **Rechazar** | Es lo que instala `pnpm add butterchurn` sin versión. Código de 2019, depende de `@babel/runtime` (advisory GHSA-968p-4wvh-cqc8) y ejecuta presets con `new Function`. |
| `butterchurn-presets` 3.0.0-beta.4 (2021-02-10, MIT) | **Aceptar con condiciones** | 16,1 MB desempaquetados; usar solo `dist/base.min.js` (820 kB) o `dist/minimal.min.js` (230 kB), o mejor copiar los JSON de presets como recurso estático y no instalar el paquete (evita `@babel/runtime`). Repo sin commits desde 2021. |
| Musixmatch API (plan gratuito/no comercial) | **Rechazar como proveedor por defecto; Aceptar con condiciones solo como opción "trae tu propia clave", desactivada por defecto** | Términos no comerciales exigen crédito "powered by Musixmatch" con enlace (cl. 7.1.1) y la documentación exige incluir un script o píxel de tracking de terceros en cada letra mostrada. Fuentes secundarias coinciden en 30 % de la letra y sin sincronizadas en el plan gratis; no pudimos confirmar el precio/límites oficiales porque la página de planes es JS puro. Cargar un script remoto viola la CSP de Rayao. |
| LRCLIB (`lrclib.net`, API pública) | **Aceptar** | Gratis, sin API key, servidor MIT en GitHub con commits en 2026-08, entrega `plainLyrics` y `syncedLyrics` (LRC). Requisitos: cabecera `Lrclib-Client` identificando la app, 200-500 ms entre peticiones, respetar `Retry-After`. Los datos son letras aportadas por usuarios: no hay licencia declarada sobre el contenido. |
| Letras incrustadas en FLAC (`LYRICS`, `UNSYNCEDLYRICS`) | **Aceptar** (fuente primaria) | Lectura local de Vorbis comments en Rust, sin red. Convención de facto de foobar2000/MusicBee/Picard. |
| Reproducción FLAC en WebView2 | **Aceptar** | Chromium soporta FLAC en `<audio>` y `decodeAudioData` desde Chrome 56; WebView2 es Edge/Chromium. Gapless real no es posible con `<audio>`. |

Decisiones que requieren al dueño: (a) si acepta la excepción documentada de la capa
visual (Webamp + Butterchurn, ≈520 kB gzip, segundo React); (b) si Musixmatch entra
como proveedor opcional con clave del usuario, dado que sus términos exigen atribución
y tracking de terceros, o se descarta; (c) si el "núcleo" (motor de audio, biblioteca,
letras) se implementa en casa y Webamp se usa solo como UI vía `__customMediaClass`
(API marcada inestable) o si Webamp también reproduce.

## 2. Webamp

Datos verificados en el registro npm (`https://registry.npmjs.org/webamp`) y el repo
`https://github.com/captbaritone/webamp`:

- **Licencia:** MIT. **Última versión:** 2.3.1 publicada el 2026-06-16 (2.3.0 el mismo
  día; `next` = `0.0.0-next-0882aa7` del 2026-07-03). Cumple cooldown de 7 días.
- **Mantenimiento:** repo activo (11 275 estrellas, 176 issues abiertas, último push
  2026-08-28; 40 commits desde 2026-01-01, la mayoría del autor Jordan Eldredge). No
  hay releases de GitHub; el versionado va por npm y `docs/12_changelog.md`.
- **Publicación:** 2.3.1 fue publicada por "GitHub Actions" con `trustedPublisher`
  OIDC y attestation de provenance SLSA v1
  (`https://registry.npmjs.org/-/npm/v1/attestations/webamp@2.3.1`). Único maintainer:
  `captbaritone` (jordan@jordaneldredge.com). Sin `postinstall`/`preinstall`/`prepare`
  (solo `prepublishOnly`, que corre en el lado del autor).
- **Dependencias de runtime:** ninguna. Changelog 2.3.0: "Webamp no longer declares any
  runtime dependencies in package.json. All dependencies have always been bundled".
  React 19.1.0, Redux, JSZip y music-metadata van dentro del bundle (se verificó
  `version:"19.1.0"` en `webamp.bundle.min.mjs`). Esto duplica el React de Rayao pero no
  entra en conflicto porque está aislado en el bundle.
- **Tamaño** (jsDelivr, `webamp@2.3.1/built/`): paquete 27,5 MB desempaquetado (153
  archivos, casi todo source maps). Entradas relevantes:
  - `webamp` (`webamp.bundle.min.mjs`): 917 kB minificado, **298 kB gzip** medido
    (documentación dice ≈300 kB). Incluye JSZip y music-metadata, sin Butterchurn.
  - `webamp/butterchurn` (`webamp.butterchurn-bundle.min.mjs`): 1 981 kB minificado,
    **519 kB gzip** medido (documentación dice ≈520 kB). Incluye Butterchurn y una
    colección de presets.
  - `webamp/lazy`: 564 kB / ≈200 kB gzip, pero obliga a instalar `jszip` y
    `music-metadata` aparte y a inyectar `requireJSZip`/`requireMusicMetadata`.
    No recomendado: añade dos árboles de dependencias (jszip 3.10.2 con 4 deps y dos
    advisories históricos corregidos en 3.7/3.8; music-metadata 11.16.1 con 10 deps y un
    advisory corregido en 11.12.3).
- **Skins:** clásicas `.wsz` (Winamp 2.x) con reproducción "pixel a pixel" de Winamp 2.9
  (`docs/05_features/05_skins.md`). Skins modernas (`.wal`) solo en el prototipo
  `packages/webamp-modern`, no publicado en npm ni integrado en `webamp`.
- **Butterchurn:** integrado. Desde 2.2.0 `webamp/butterchurn` trae la ventana Milkdrop
  por defecto; la opción `requireButterchurnPresets` (2.3.0) permite pasar presets
  propios en formato JSON de Butterchurn. Con `webamp` (sin Butterchurn) se puede
  inyectar `__butterchurnOptions` (`importButterchurn`, `getPresets`).
- **API pública** (tipos `built/types/js/webampLazy.d.ts` y `types.d.ts`):
  - Pistas: `Track = URLTrack | BlobTrack` con `url` o `blob`, más `metaData {artist,
    title, album?, albumArtUrl?}`, `duration` y `defaultName`. Si se omiten `metaData`
    y `duration`, Webamp descarga los primeros bytes del archivo para leer tags y
    medir duración (requiere CORS).
  - Control: `play`, `pause`, `stop`, `seekToTime`, `seekForward/Backward`,
    `setVolume(0-100)`, `nextTrack`, `previousTrack`, `setCurrentTrack(i)`,
    `appendTracks`, `setTracksToPlay`, `getPlaylistTracks`, `toggleShuffle/Repeat`,
    `getMediaStatus()` ("PLAYING" | "STOPPED" | "PAUSED"), `getPlayerMediaStatus()`
    (añade "ENDED" | "CLOSED").
  - Eventos: `onTrackDidChange(cb({url, metaData}))`, `onWillClose(cb(cancel))`,
    `onClose`, `onMinimize`. **No hay evento de posición/tiempo**; para letras
    sincronizadas hay que sondear `webamp.media.timeElapsed()` (propiedad pública en
    tipos pero no documentada como API) o proveer el motor propio vía
    `__customMediaClass` (interfaz `IMedia`: `timeElapsed`, `duration`, `getAnalyser`,
    `on(event)`, `loadFromUrl`, EQ, balance, preamp; documentada como "hack, API no
    estable").
  - Montaje: `renderWhenReady(node)` inserta Webamp al final de `<body>` centrado sobre
    `node`; `renderInto(node)` (desde 2.3.0) lo inserta como hijo de `node`, que debe
    tener `position` no estática. `zIndex` (default 99999). `dispose()` "no es
    completamente funcional... aún filtra la instancia entera" (texto del tipo).
  - Ventanas: `windowLayout` con claves `main`, `equalizer`, `playlist`, `milkdrop`;
    "Omitted windows will start hidden"; cada una acepta `position {top,left}`,
    `closed`, `shadeMode` (salvo milkdrop) y `size {extraHeight, extraWidth}` para
    playlist/milkdrop. Así se logra el modo "solo ventana principal": pasar solo `main`.
  - Skins: `initialSkin {url}`, `availableSkins [{url,name}]`, `setSkinFromUrl(url)`
    (URL o base64), `skinIsLoaded()`. Requieren CORS o mismo origen.
  - Otros: `enableHotkeys`, `enableDoubleSizeMode`, `enableMediaSession` (2.2.0),
    `filePickers`, `handleTrackDropEvent`, `Webamp.browserIsSupported()`.
- **Audio:** `js/media/elementSource.ts` crea `document.createElement("audio")` con
  `crossOrigin = "anonymous"` y lo conecta con `createMediaElementSource` a un grafo Web
  Audio (preamp, 10 bandas BiquadFilter, balance, `AnalyserNode`). Formato = lo que
  decodifique el webview (FLAC sí en Chromium, ver §5). Sin gapless.
- **Código dinámico:** el bundle `webamp` contiene un solo `new Function` (polyfill de
  `setImmediate` para callbacks que no son función; no se ejecuta en uso normal). El
  bundle `webamp/butterchurn` añade los `new Function` de Butterchurn (ver §3) y usa
  `WebAssembly.compile/instantiate`. No hay URLs de telemetría (solo referencias a
  webamp.org/about, react.dev/errors, musicbrainz.org en texto).
- **Issues relevantes:** #1315 (2025-09, abierta) `renderWhenReady` falla con
  `getBoundingClientRect` en ciertos contenedores; #1280 "Official desktop build?"
  cerrada; FLAC: #461 (2018) resuelto con music-metadata.

## 3. Butterchurn

- **`butterchurn`** (`https://github.com/jberg/butterchurn`, MIT, 1 959 estrellas).
  Dist-tags: `latest` = 2.6.7 (2019-03-12), `beta` = 3.0.0-beta.5 (2025-07-13). Los
  3.0.0-beta.0..4 son de 2021. Commits en 2026: 3 (2026-01-03 x2, 2026-04-20), todos de
  CI/pruebas visuales. La documentación de Webamp lo describe como "not being actively
  maintained, but it still works great". Publicado a mano por `jberg`, sin provenance.
  - 3.0.0-beta.5: 687 kB desempaquetado, 6 archivos; `dist/butterchurn.min.js` 238 kB
    (62 kB gzip medido). Dependencias: `eel-wasm ^0.0.16` (autor captbaritone, 0.0.16
    del 2025-07-13, 0.0.17 del 2025-12-16, sin deps), `@assemblyscript/loader ^0.17.11`
    (resuelve 0.17.14 de 2021, Apache-2.0, sin deps, maintainer dcode/AssemblyScript),
    `ecma-proposal-math-extensions 0.0.2` (2016, MIT, maintainer rwaldron, sin deps).
    Total: 3 transitivas, ninguna con scripts de instalación, ninguna con advisories en
    OSV.
  - 2.6.7 depende de `@babel/runtime ^7.0.0` (OSV: GHSA-968p-4wvh-cqc8, complejidad
    RegExp en código generado; corregido en 7.26.10) y ejecuta el EEL transpilado a JS
    con `eval`/`new Function`. Rechazar.
  - Requisitos: `src/isSupported.js` exige `canvas.getContext("webgl2")` y
    `AudioContext`. WebGL2 está en Edge 79+ (BCD) y por tanto en WebView2.
  - Uso: `butterchurn.createVisualizer(audioContext, canvas, {width, height})`,
    `visualizer.connectAudio(audioNode)` (cualquier `AudioNode`, típicamente el
    `AnalyserNode` o la fuente antes del destino), `loadPreset(preset, blendSeconds)`,
    `render()` por frame (`requestAnimationFrame`), `setRendererSize(w, h)`.
  - Seguridad: desde 3.0 el EEL de los presets se compila a WebAssembly con `eel-wasm`
    y corre en el sandbox Wasm (blog del autor de eel-wasm). El bundle conserva
    `loadJSPreset` con 8 `new Function(...)` para presets legados 2.x; con
    `script-src 'self'` sin `'unsafe-eval'` ese camino falla cerrado. Para el camino
    Wasm hace falta `'wasm-unsafe-eval'` en `script-src` (recomendación de la página de
    CSP de Tauri).
- **`butterchurn-presets`**: `latest` = 2.4.7 (2018, 11,9 MB, 1 765 archivos, depende
  de `babel-runtime` 6 y `lodash`); `beta` = 3.0.0-beta.4 (2021-02-10, 16,1 MB, 533
  archivos, dependencia `@babel/runtime ^7.12.5`). Bundles en `dist/`: `all.js` 3,5 MB,
  `base.min.js` 820 kB, `extra.min.js` 1,25 MB, `image.min.js` 979 kB (presets con
  texturas), `nonMinimal.min.js` 591 kB, `md1.min.js` 305 kB, `minimal.min.js` 230 kB.
  Repo sin commits desde 2021-03. Alternativa sin paquete: `requireButterchurnPresets`
  de Webamp acepta JSON de Butterchurn (los `.json` de `presets/converted/` o los del
  Milkdrop Presets Collection de archive.org) servidos como recurso estático.

## 4. Letras

### 4.1 Musixmatch

- **Estado del programa (2026-09):** el portal `developer.musixmatch.com` redirige a
  login; la documentación vive en `https://docs.musixmatch.com` ("Musixmatch Pro API")
  y el botón "Get API Key" lleva a `https://www.musixmatch.com/pro/api/pricing` (página
  renderizada por JS; no pudimos leer planes ni precios con curl). La documentación
  distingue "self-serve plans" y "Enterprise" (`/content-restrictions`).
- **Términos (no comerciales)** `https://developer.musixmatch.com/terms`: "THESE TERMS
  AND CONDITIONS APPLY TO NON-COMMERCIAL USE OF OUR SERVICES ONLY"; cl. 7.1.1 obliga a
  "credit MusiXmatch and include links to the Site each time you use the MusiXmatch
  Data by linking to one of buttons labelled 'powered by MusiXmatch'"; cl. 7.2.1
  prohíbe uso comercial o monetización; cl. 7.2.4 prohíbe copiar/recolectar datos por
  otra vía que la API con la clave; cl. 7.1.3 permite "access, retrieve, store and use"
  conforme a la ley local (no fija un plazo de caché).
- **Tracking obligatorio** (`/lyrics-views-tracking`): "Whether you access the catalog
  via API or feed, you are required to track the lyrics usage/views" incluyendo
  `script_tracking_url` como `<script>` o, si no es posible, `pixel_tracking_url` como
  `<img>`. `/implementation-guidelines`: mostrar `lyrics_copyright` con cada letra y
  usar `track.subtitle.get` (formato LRC o DFXP) para sincronizadas.
- **Restricciones del plan gratis:** las fuentes oficiales accesibles no publican
  cifras. Fuentes secundarias (publicapis.io, freeapihub.com, 2026) coinciden: plan
  Developer gratuito, ≈2 000 llamadas/día, solo 30 % de la letra, sincronizadas y letra
  completa solo en planes comerciales. Tratar estas cifras como no verificadas.
- **Implicaciones para Rayao:** una app de escritorio de uso personal encaja en "no
  comercial", pero (1) el script de tracking es incompatible con `script-src 'self'` y
  con la recomendación de Tauri de no cargar scripts remotos; el píxel es viable con
  `img-src https://tracking.musixmatch.com` pero es telemetría a un tercero por cada
  letra; (2) la atribución con enlace es obligatoria en la UI; (3) con 30 % de letra el
  panel queda incompleto. Veredicto: solo como proveedor opcional, apagado por defecto,
  con la clave del usuario, píxel + crédito, y aviso claro en la configuración.

### 4.2 LRCLIB

- Servicio `https://lrclib.net`; servidor Rust/Axum/SQLite en
  `https://github.com/tranxuanthang/lrclib` (MIT, 2 082 estrellas, último push
  2026-08-07). Documentación de la API en `https://lrclib.net/docs` (fuente:
  `lrclib-homepage/src/docs/api.md`, MIT).
- "This API has a generous rate limiting in place and is openly accessible to all users
  and applications. There is no need for an API key or any kind of registering!"
- **Requisitos:** identificar el cliente con `User-Agent` o, si el navegador no lo
  permite, `X-User-Agent` o `Lrclib-Client` (ejemplo: `LRCGET v0.2.0
  (https://github.com/tranxuanthang/lrcget)`); respetar `429` + `Retry-After` ("Your
  client must honor this header"); peticiones secuenciales con 200-500 ms de pausa,
  especialmente al escanear una biblioteca.
- **Endpoints:** `GET /api/get?track_name&artist_name&album_name&duration` (los cuatro
  obligatorios; duración con tolerancia ±2 s; puede consultar fuentes externas si no
  está en base, con latencia variable), `GET /api/get/{id}`, `GET /api/get-cached`
  (solo base local), `GET /api/search?q|track_name[&artist_name&album_name]` (máx. 20
  resultados, sin paginación), `POST /api/publish` y `POST /api/request-challenge`
  (prueba de trabajo, experimental). Respuesta: `id, trackName, artistName, albumName,
  duration, instrumental, plainLyrics, syncedLyrics` (LRC con `[mm:ss.xx]`).
- Prueba en vivo (2026-09-29, GET con `Lrclib-Client`): `/api/get` para
  Radiohead/Karma Police/OK Computer/264 devolvió 200 con `plainLyrics` y
  `syncedLyrics`; `access-control-allow-origin: *` (se puede llamar desde el webview,
  aunque se recomienda hacerlo desde Rust para controlar cabeceras y caché).
- **Licencia de datos:** no declarada. Son letras aportadas por usuarios (contenido
  con derechos de terceros); hay volcados de la base en `https://db-dumps.lrclib.net/`.
  Para uso personal el riesgo es el mismo que mostrar letras de cualquier fuente; no
  redistribuir.

### 4.3 Letras incrustadas y otras opciones

- FLAC guarda tags en Vorbis comments (`KEY=valor` UTF-8). No hay campo estándar para
  letras; la convención de facto es `LYRICS` (a menudo con LRC sincronizado) y
  `UNSYNCEDLYRICS` (texto plano), que leen foobar2000, MusicBee y Picard
  (ticket PICARD-3199). No existe equivalente de `SYLT` de ID3: el LRC se guarda como
  texto. Leerlas desde Rust es trivial (bloque `VORBIS_COMMENT` del FLAC); cualquier
  crate elegido (`metaflac`, `lofty`) requiere su propio vetado.
- lyrics.ovh: sin licencia ni mantenimiento claros, solo texto plano; no aporta nada
  sobre LRCLIB. Genius: sin letras completas por API. Descartadas.
- **Estrategia recomendada:** orden de resolución (1) tags incrustados, (2) LRCLIB
  `/api/get` con firma exacta (título, artista, álbum, duración) y caché local
  persistente por pista, (3) Musixmatch solo si el usuario configuró su clave. Ofrecer
  "guardar letra en el archivo" (escribe `LYRICS`/`UNSYNCEDLYRICS`) para que la
  biblioteca quede autosuficiente.

## 5. Reproducción en WebView2

- **FLAC:** Chrome Platform Status "FLAC codec support for `<audio>` and WebAudio":
  "Enables support for the FLAC audio codec within the FLAC and Ogg containers for the
  HTML5 `<audio>` tag and WebAudio's `decodeAudioData()` API", enabled by default en
  Chrome 56. WebView2 usa el motor Chromium de Edge (Evergreen), así que hereda el
  decodificador. Verificar en QA que la respuesta del asset protocol lleve un
  `Content-Type` razonable (Tauri lo detecta por magic bytes en
  `tauri_utils::mime_type`; Chromium suele sniffear audio si llega
  `application/octet-stream`).
- **Gapless:** no con `<audio>`: el evento `ended` y el arranque del siguiente
  elemento introducen huecos audibles (Chromium issue 349781051 "HTML 5 audio loops
  with gaps"; lista www-archive W3C 2014). Alternativas: Web Audio con
  `decodeAudioData` + `AudioBufferSourceNode` programados (PCM decodificado: ≈10 MB por
  minuto estéreo 44,1 kHz float32; viable con prefetch de la siguiente pista, no de
  la biblioteca) o MSE con FLAC en ISO-BMFF (remuxado en Rust). Webamp no hace ninguna
  de las dos.
- **Análisis:** `createMediaElementSource(audio)` → `AnalyserNode` funciona si el
  audio no está "tainted": el asset protocol de Tauri responde
  `Access-Control-Allow-Origin: <origen de la ventana>` (`protocol/asset.rs`), por lo
  que `crossOrigin="anonymous"` (lo que hace Webamp) es correcto. `AnalyserNode`,
  `decodeAudioData` y `createMediaElementSource` están en Edge desde la versión 12
  (BCD).
- **Media Session:** `navigator.mediaSession.setActionHandler` en Edge 79+ y
  `setPositionState` en Edge 81+ (BCD). En Windows las teclas multimedia y el overlay
  SMTC funcionan, pero el nombre mostrado es "Microsoft Edge WebView2" y no la app:
  WebView2Feedback #2236 (abierta desde 2022-03, "tracked"), Tauri #11113 (abierta) y
  #13352/#14955 (cerradas como duplicadas). Webamp expone `enableMediaSession`.
- **CSP y protocolo asset (Tauri v2):** hoy `tauri.conf.json` tiene `default-src
  'self'`, `img-src ... asset: http://asset.localhost`, `connect-src ipc:
  http://ipc.localhost`, sin `media-src` y sin `assetProtocol`. Cambios necesarios:
  - `app.security.assetProtocol: { enable: true, scope: ["<carpeta biblioteca>/**/*"]
    }` (tipo `FsScope`, admite `allow`/`deny`, variables `$HOME`, `$APPDATA`, etc.;
    `requireLiteralLeadingDot` por defecto `true`).
  - `media-src 'self' asset: http://asset.localhost blob:` (en Windows y Android
    `convertFileSrc` produce `http://asset.localhost/...`; en macOS/Linux `asset://`).
  - `connect-src` añadir `asset: http://asset.localhost` (Webamp usa `fetch` para
    skins y para leer tags/duración) y, si se llama desde el webview,
    `https://lrclib.net`. Preferible llamar a LRCLIB desde Rust y no abrir `connect-src`.
  - `script-src 'self' 'wasm-unsafe-eval'` si se usa Butterchurn.
  - `img-src` ya admite `data:` (Webamp inyecta sprites como data URI) y `style-src` ya
    tiene `'unsafe-inline'` (Webamp inyecta `<style>` con las reglas de la skin).
  - Rango: el asset protocol responde `206` con `Accept-Ranges: bytes` (single range).
    El multi-range se corrigió en PR #15838 (merged 2026-09-11) e incluido en tauri
    2.12.0 (2026-09-26); Rayao usa tauri 2.11.6 y 2.12.0 no cumple el cooldown hasta
    2026-10-03. No bloquea: `<audio>` usa rangos simples.
  - Alternativa a asset: pasar `Blob` (`BlobTrack`) leyendo el archivo con el plugin fs
    o un comando propio; carga el FLAC completo en memoria (20-60 MB por pista) y
    obliga a vetar `@tauri-apps/plugin-fs`. Preferir asset protocol.

## 6. Riesgos

| Riesgo | Evaluación |
|---|---|
| Legitimidad de publicadores | `webamp`, `eel-wasm`, `ani-cursor`: captbaritone (Jordan Eldredge, autor del repo, Meta). `butterchurn*`: jberg (Jordan Berg, autor del repo). `@assemblyscript/loader`: dcode/AssemblyScript. Coinciden con los repos. |
| Provenance | Solo `webamp` 2.3.1 tiene attestation SLSA (trusted publisher). Butterchurn, presets y eel-wasm: publicación manual sin provenance; verificar hash del tarball frente al lockfile y revisar diff del bundle en cada bump. |
| Scripts de instalación | Ninguno en los paquetes revisados (`allowBuilds: {}` sigue vacío). |
| CVEs (OSV, 2026-09-29) | `webamp`, `butterchurn`, `butterchurn-presets`, `eel-wasm`, `@assemblyscript/loader`, `ecma-proposal-math-extensions`: sin entradas. `@babel/runtime` (solo si se instala `butterchurn-presets` o `butterchurn` 2.x): GHSA-968p-4wvh-cqc8, corregido en 7.26.10; el rango `^7.12.5` resuelve a una versión corregida. `jszip`/`music-metadata` solo aplican con `webamp/lazy`. |
| Código dinámico | Butterchurn compila presets a Wasm en runtime (`WebAssembly.compile/instantiate`): exige `'wasm-unsafe-eval'`. Presets legados usan `new Function` (bloqueado por la CSP; aceptable). Los presets son código: solo cargar los empaquetados o los que el usuario elija a sabiendas. |
| Tamaño añadido | `webamp/butterchurn`: 2,0 MB min / 519 kB gzip (incluye presets, React 19.1.0, Redux, JSZip, music-metadata, Butterchurn). `webamp` solo: 917 kB / 298 kB gzip. Butterchurn aparte: +238 kB min + presets 230 kB-3,5 MB. En una app de escritorio el coste es de arranque y memoria, no de red. |
| Segundo React | Webamp empaqueta React 19.1.0 y renderiza fuera del árbol de Rayao (`<body>` o `renderInto`). No comparte estado ni contexto con la UI de Rayao; `dispose()` filtra memoria: crear una sola instancia por sesión. |
| Mantenimiento | Webamp: un solo maintainer, muy activo. Butterchurn: modo mantenimiento desde 2021, un maintainer; riesgo de abandono compensado por que Webamp lo vendoriza dentro de su bundle. Presets: sin cambios desde 2021 (son datos). |
| Musixmatch | Términos no comerciales con atribución y tracking obligatorio; script remoto incompatible con la CSP; clave personal en texto plano si se guarda mal (guardar en el almacén de credenciales de Windows o cifrado). |
| LRCLIB | Servicio comunitario gratuito sin SLA; contenido sin licencia declarada. Mitigar con caché local y respeto estricto de límites. |
| Origen de skins | Un `.wsz` es un ZIP con BMP y texto; JSZip lo parsea en el webview. Riesgo bajo (no ejecuta código), pero un ZIP malicioso puede agotar memoria: limitar tamaño y abrir solo skins elegidas por el usuario. |

## 7. Estimación de la alternativa "replicar"

Métrica de referencia (GitHub API, `packages/webamp/js`): 132 archivos TS/TSX/JS y 440
kB de código sin pruebas, de los cuales parseo de skin (skinParser, skinSprites,
regionParser, utilidades) 6 archivos / 41 kB; componentes de UI 79 archivos / 174 kB;
CSS 319 kB; media 15 kB; `ani-cursor` 8 kB. Repo con 4 208 commits desde 2012.
Butterchurn: 34 archivos / 327 kB en `src/` más el compilador `eel-wasm`.

**(a) Renderizado de skins .wsz.** Formato: ZIP renombrado con ~45 archivos en la raíz;
17 hojas de sprites BMP (`main`, `titlebar`, `cbuttons`, `shufrep`, `text`, `numbers`,
`nums_ex`, `volume`, `balance`, `posbar`, `monoster`, `playpaus`, `eqmain`, `eq_ex`,
`pledit`, `gen`, `genex`) recortadas en ≈230 sprites de coordenadas fijas
(`skinSprites.ts`), 24 cursores `.cur` (`CLOSE`, `EQCLOSE`, `EQNORMAL`, `EQSLID`,
`EQTITLE`, `MAINMENU`, `MMENU`, `MIN`, `NORMAL`, `PCLOSE`, `PNORMAL`, `POSBAR`, `PSIZE`,
`PTBAR`, `PVSCROLL`, `PWINBUT`, `PWSNORM`, `PWSSIZE`, `SONGNAME`, `TITLEBAR`, `VOLBAL`,
`WINBUT`, `WSNORMAL`, `WSPOSBAR`) y tres textos: `pledit.txt` (colores `Normal`,
`Current`, `NormalBG`, `SelectedBG`, `MbFG`, `MbBG`, `Font`), `viscolor.txt` (24 líneas
RGB: fondo, puntos, 16 niveles de espectro, 5 de osciloscopio, pico) y `region.txt`
(`[Normal]`, `[WindowShade]`, `[Equalizer]`, `[EqualizerWS]` con `NumPoints`/`PointList`
para recortar la ventana). Trabajo en casa:
- Parte fácil (1-2 semanas): descomprimir (Rust `zip` o propio), decodificar BMP
  8/24 bits (≈300 líneas en Rust o `image`), recortar sprites por tabla, exponer
  data URIs o texturas, colores de `pledit.txt` y `viscolor.txt`, `region.txt` a
  `clip-path`, cursores `.cur` a PNG (`ani-cursor` cubre los `.ani`).
- Parte cara (2-4 meses para paridad razonable): ventana principal completa (marquee,
  fuente bitmap de `text.bmp`, dígitos, indicadores kbps/kHz/mono/estéreo, posbar,
  volumen/balance con 28 frames), ecualizador con curva, playlist redimensionable con
  `gen`/`genex` y anchos de letra detectados, modos shade y doble tamaño, fallback a
  la skin base cuando faltan archivos (muy común), arrastre y acoplamiento de ventanas,
  menús contextuales. Webamp necesitó años para "pixel a pixel con Winamp 2.9" y su
  UI son 79 componentes.
- Veredicto honesto: replicar el parser es razonable y alineado con "replicar antes que
  depender"; replicar la UI completa de Winamp con fidelidad no lo es. Es el caso
  previsto para la excepción de la capa visual.

**(b) Visualizador propio con WebGL (sin presets Milkdrop).**
- Espectro y osciloscopio clásicos con `AnalyserNode` (`getByteFrequencyData`,
  `getByteTimeDomainData`) pintados en Canvas 2D con la paleta de `viscolor.txt`:
  1-3 días. Esto ya es lo que muestra la ventana principal de Winamp.
- Visualizador WebGL propio (feedback buffer con warp, partículas, 5-10 escenas
  parametrizadas por energía por bandas): 1-3 semanas para algo vistoso y estable; sin
  dependencia externa; `'wasm-unsafe-eval'` innecesario.
- Lo que no se replica: el ecosistema Milkdrop (miles de presets, lenguaje EEL, shaders
  HLSL traducidos, transiciones). Butterchurn son 327 kB de fuente más un compilador
  EEL→Wasm; reescribirlo sería meses y no aportaría nada nuevo.

## 8. Recomendación de arquitectura (10 líneas)

1. Núcleo en casa: motor de reproducción TS sobre `<audio>` + grafo Web Audio (fuente
   → EQ → `AnalyserNode` → destino), cola/biblioteca en Rust, Media Session propio.
2. Archivos por asset protocol (`convertFileSrc`) con scope a la carpeta de la
   biblioteca; CSP con `media-src`/`connect-src` para `asset:`/`http://asset.localhost`.
3. Metadatos y duración desde Rust (tags FLAC) y pasados a Webamp en `Track`, para que
   nunca descargue ni parsee archivos por su cuenta.
4. Capa visual como excepción documentada en una ADR: `webamp` 2.3.1 (versión exacta)
   montado con `renderInto`, `windowLayout` solo `main` (+ `equalizer`/`playlist`
   opcionales), skins `.wsz` elegidas por el usuario.
5. Milkdrop opcional: entrada `webamp/butterchurn` con `requireButterchurnPresets`
   cargando un subconjunto de JSON propio como recurso; añadir `'wasm-unsafe-eval'`.
6. Fase 2 (si se quiere el núcleo dentro de la UI de Webamp): implementar `IMedia`
   propio vía `__customMediaClass`, aceptando que es API inestable y fijando la versión.
7. Letras: tags incrustados → LRCLIB desde Rust (`Lrclib-Client`, 300 ms entre
   llamadas, caché SQLite/JSON por pista, `Retry-After`) → Musixmatch solo con clave
   del usuario, apagado por defecto, con crédito enlazado y píxel de tracking.
8. Sincronización de letras por sondeo de `timeElapsed()`/`currentTime` a 4-10 Hz.
9. Visualizador de respaldo propio (espectro/osciloscopio con `viscolor.txt`) para
   cuando Milkdrop esté desactivado o WebGL2 no esté disponible.
10. Bloqueo de versiones: `webamp@2.3.1`, y si se instala aparte `butterchurn@3.0.0-beta.5`
    (nunca el tag `latest`); presets como datos, no como paquete.

## 9. Método y fuentes

Método: `curl` al registro npm (`registry.npmjs.org/<pkg>`) y a la API de GitHub
(repos, commits desde 2026-01-01, issues, árboles); listado de tamaños y tipos por
jsDelivr (`data.jsdelivr.com/v1/packages/npm/<pkg>@<ver>?structure=flat`); lectura de
`webamp.bundle.min.mjs`, `webamp.butterchurn-bundle.min.mjs` y `butterchurn.min.js`
desde jsDelivr para medir gzip y buscar `eval`/`new Function`/`WebAssembly`/URLs;
consultas `POST api.osv.dev/v1/query`; `@mdn/browser-compat-data` para versiones de
Edge; lectura de documentación oficial con curl (Tauri, Musixmatch, LRCLIB, Chrome
Platform Status). No se ejecutó `pnpm`, `npm`, `cargo` ni se guardó nada en el repo;
los artefactos temporales quedaron en el scratchpad de la sesión.

Fuentes:
- Webamp: https://github.com/captbaritone/webamp ; https://registry.npmjs.org/webamp ;
  https://registry.npmjs.org/-/npm/v1/attestations/webamp@2.3.1 ;
  https://docs.webamp.org (fuente: `packages/webamp-docs/docs/`: `02_install.md`,
  `03_initialization.md`, `05_features/02_mikdrop.md`, `05_features/05_skins.md`,
  `06_API/00_entrypoints.md`, `01_track.md`, `02_webamp-constructor.md`,
  `03_instance-methods.md`, `05_custom-media-impl.md`, `06_acessing-internals.md`,
  `07_guides/01_cors.md`, `07_guides/03_bundle-size.md`, `12_changelog.md`);
  tipos `https://cdn.jsdelivr.net/npm/webamp@2.3.1/built/types/js/{webampLazy,types,media/index}.d.ts` ;
  `packages/webamp/js/{media/elementSource.ts,skinParser.js,skinSprites.ts}` ;
  https://github.com/captbaritone/webamp/issues/1315 ;
  https://github.com/captbaritone/webamp/issues/1280 .
- Butterchurn: https://github.com/jberg/butterchurn ; https://registry.npmjs.org/butterchurn ;
  https://registry.npmjs.org/butterchurn-presets ; `src/isSupported.js` ;
  https://cdn.jsdelivr.net/npm/butterchurn@3.0.0-beta.5/package.json ;
  https://github.com/captbaritone/eel-wasm ;
  https://jordaneldredge.com/blog/speeding-up-winamps-music-visualizer-with-webassembly/ .
- OSV: https://api.osv.dev/v1/query (paquetes webamp, butterchurn, butterchurn-presets,
  eel-wasm, @assemblyscript/loader, ecma-proposal-math-extensions, @babel/runtime, jszip,
  music-metadata); https://github.com/advisories/GHSA-968p-4wvh-cqc8 .
- Musixmatch: https://docs.musixmatch.com/getting-started ;
  https://docs.musixmatch.com/content-restrictions ;
  https://docs.musixmatch.com/lyrics-views-tracking ;
  https://docs.musixmatch.com/implementation-guidelines ;
  https://docs.musixmatch.com/api-methods ; https://developer.musixmatch.com/terms ;
  https://www.musixmatch.com/pro/api/pricing (no legible sin JS). Secundarias:
  https://publicapis.io/musixmatch-api ; https://freeapihub.com/apis/musixmatch .
- LRCLIB: https://lrclib.net/docs ;
  https://raw.githubusercontent.com/tranxuanthang/lrclib-homepage/main/src/docs/api.md ;
  https://github.com/tranxuanthang/lrclib ; https://db-dumps.lrclib.net/ .
- Letras incrustadas: https://tickets.metabrainz.org/browse/PICARD-3199 ;
  https://en.wikipedia.org/wiki/Vorbis_comment .
- WebView2 / Chromium: https://chromestatus.com/feature/5744731434778624 ;
  https://learn.microsoft.com/en-us/microsoft-edge/webview2/ ;
  https://issues.chromium.org/issues/349781051 ;
  https://lists.w3.org/Archives/Public/www-archive/2014Oct/0007.html ;
  https://github.com/MicrosoftEdge/WebView2Feedback/issues/2236 ;
  https://github.com/tauri-apps/tauri/issues/11113 ;
  https://github.com/tauri-apps/tauri/issues/13352 ;
  https://github.com/tauri-apps/tauri/issues/14955 ;
  https://developer.mozilla.org/en-US/docs/Web/API/Media_Session_API ;
  https://cdn.jsdelivr.net/npm/@mdn/browser-compat-data/data.json .
- Tauri v2: https://v2.tauri.app/security/csp/ ; https://v2.tauri.app/security/asset-protocol/ ;
  https://v2.tauri.app/reference/javascript/api/namespacecore/#convertfilesrc ;
  https://v2.tauri.app/reference/config/#assetprotocolconfig ;
  https://raw.githubusercontent.com/tauri-apps/tauri/dev/crates/tauri/src/protocol/asset.rs ;
  https://github.com/tauri-apps/tauri/pull/15838 ; `crates/tauri/CHANGELOG.md` (2.12.0) ;
  https://crates.io/api/v1/crates/tauri .
- Formato de skins: https://winampskins.neocities.org/config ;
  https://jordaneldredge.com/blog/how-winamp2-js-loads-native-skins-in-your-browser/ ;
  `packages/webamp/js/skinParser.js` (lista de cursores y cita del "Skinners Atlas").
