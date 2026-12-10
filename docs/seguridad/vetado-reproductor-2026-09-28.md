# Preliminary vetting — Winamp-style player module (skins, Milkdrop, lyrics) — 2026-09-28

Scope: candidate dependencies for a player of Rayao's FLAC library with classic Winamp skins
(.wsz), a Milkdrop-type visualizer and a lyrics panel. Read-only review (npm registry,
GitHub API, jsDelivr, OSV, curl to official documentation); nothing was installed or
downloaded into the repo. Reference date for the 7-day cooldown (ADR-0002): 2026-09-28.
It complements `auditoria-dependencias-2026-09-28.md`.

## 1. Summary and verdict per dependency

| Item | Verdict | Short reason |
|---|---|---|
| `webamp` 2.3.1 (2026-06-16, MIT) | **Accept with conditions** | Published with SLSA provenance (GitHub Actions OIDC), zero runtime dependencies, no install scripts, no advisories. Conditions: exact version, entry `webamp` or `webamp/butterchurn` (never `webamp/lazy`), accept a second bundled React 19.1.0 (about 300 kB gzip), adjust the CSP, do not depend on internals (Redux store, `__customMediaClass`) for anything critical. |
| `butterchurn` 3.0.0-beta.5 (2025-07-13, MIT) | **Accept with conditions** (only if not used via `webamp/butterchurn`) | Beta since 2021, minimal maintenance (3 commits in 2026, all CI), no provenance. Brings `eel-wasm`, `@assemblyscript/loader`, `ecma-proposal-math-extensions`. Requires `'wasm-unsafe-eval'` in the CSP. |
| `butterchurn` 2.6.7 (dist-tag `latest`, 2019) | **Reject** | It is what `pnpm add butterchurn` installs without a version. 2019 code, depends on `@babel/runtime` (advisory GHSA-968p-4wvh-cqc8) and runs presets with `new Function`. |
| `butterchurn-presets` 3.0.0-beta.4 (2021-02-10, MIT) | **Accept with conditions** | 16.1 MB unpacked; use only `dist/base.min.js` (820 kB) or `dist/minimal.min.js` (230 kB), or better, copy the preset JSONs as a static resource and do not install the package (avoids `@babel/runtime`). Repo with no commits since 2021. |
| Musixmatch API (free/non-commercial plan) | **Reject as the default provider; Accept with conditions only as a "bring your own key" option, disabled by default** | Non-commercial terms require a "powered by Musixmatch" credit with a link (cl. 7.1.1) and the documentation requires including a third-party tracking script or pixel on every lyric shown. Secondary sources agree on 30 % of the lyric and no synchronized lyrics on the free plan; we could not confirm the official price/limits because the plans page is pure JS. Loading a remote script violates Rayao's CSP. |
| LRCLIB (`lrclib.net`, public API) | **Accept** | Free, no API key, MIT server on GitHub with commits in 2026-08, delivers `plainLyrics` and `syncedLyrics` (LRC). Requirements: `Lrclib-Client` header identifying the app, 200-500 ms between requests, honor `Retry-After`. The data are user-contributed lyrics: there is no declared license on the content. |
| Lyrics embedded in FLAC (`LYRICS`, `UNSYNCEDLYRICS`) | **Accept** (primary source) | Local reading of Vorbis comments in Rust, no network. De facto convention of foobar2000/MusicBee/Picard. |
| FLAC playback in WebView2 | **Accept** | Chromium supports FLAC in `<audio>` and `decodeAudioData` since Chrome 56; WebView2 is Edge/Chromium. Real gapless is not possible with `<audio>`. |

Decisions that require the owner: (a) whether they accept the documented exception for the
visual layer (Webamp + Butterchurn, about 520 kB gzip, second React); (b) whether Musixmatch
comes in as an optional provider with the user's key, given that its terms require
attribution and third-party tracking, or is discarded; (c) whether the "core" (audio engine,
library, lyrics) is implemented in house and Webamp is used only as UI via
`__customMediaClass` (API marked unstable) or whether Webamp also plays.

## 2. Webamp

Data verified in the npm registry (`https://registry.npmjs.org/webamp`) and the repo
`https://github.com/captbaritone/webamp`:

- **License:** MIT. **Latest version:** 2.3.1 published on 2026-06-16 (2.3.0 the same day;
  `next` = `0.0.0-next-0882aa7` of 2026-07-03). Meets the 7-day cooldown.
- **Maintenance:** active repo (11,275 stars, 176 open issues, last push 2026-08-28; 40
  commits since 2026-01-01, most by the author Jordan Eldredge). There are no GitHub
  releases; versioning goes through npm and `docs/12_changelog.md`.
- **Publication:** 2.3.1 was published by "GitHub Actions" with `trustedPublisher` OIDC and
  an SLSA v1 provenance attestation
  (`https://registry.npmjs.org/-/npm/v1/attestations/webamp@2.3.1`). Single maintainer:
  `captbaritone` (jordan@jordaneldredge.com). No `postinstall`/`preinstall`/`prepare` (only
  `prepublishOnly`, which runs on the author's side).
- **Runtime dependencies:** none. Changelog 2.3.0: "Webamp no longer declares any runtime
  dependencies in package.json. All dependencies have always been bundled". React 19.1.0,
  Redux, JSZip and music-metadata are inside the bundle (`version:"19.1.0"` was verified in
  `webamp.bundle.min.mjs`). This duplicates Rayao's React but does not conflict because it
  is isolated in the bundle.
- **Size** (jsDelivr, `webamp@2.3.1/built/`): package 27.5 MB unpacked (153 files, almost all
  source maps). Relevant entries:
  - `webamp` (`webamp.bundle.min.mjs`): 917 kB minified, **298 kB gzip** measured
    (documentation says about 300 kB). Includes JSZip and music-metadata, without
    Butterchurn.
  - `webamp/butterchurn` (`webamp.butterchurn-bundle.min.mjs`): 1,981 kB minified, **519 kB
    gzip** measured (documentation says about 520 kB). Includes Butterchurn and a collection
    of presets.
  - `webamp/lazy`: 564 kB / about 200 kB gzip, but it forces installing `jszip` and
    `music-metadata` separately and injecting `requireJSZip`/`requireMusicMetadata`. Not
    recommended: it adds two dependency trees (jszip 3.10.2 with 4 deps and two historical
    advisories fixed in 3.7/3.8; music-metadata 11.16.1 with 10 deps and one advisory fixed
    in 11.12.3).
- **Skins:** classic `.wsz` (Winamp 2.x) with "pixel-perfect" reproduction of Winamp 2.9
  (`docs/05_features/05_skins.md`). Modern skins (`.wal`) only in the `packages/webamp-modern`
  prototype, not published on npm nor integrated into `webamp`.
- **Butterchurn:** integrated. Since 2.2.0 `webamp/butterchurn` brings the Milkdrop window by
  default; the `requireButterchurnPresets` option (2.3.0) allows passing own presets in
  Butterchurn JSON format. With `webamp` (without Butterchurn) `__butterchurnOptions`
  (`importButterchurn`, `getPresets`) can be injected.
- **Public API** (types `built/types/js/webampLazy.d.ts` and `types.d.ts`):
  - Tracks: `Track = URLTrack | BlobTrack` with `url` or `blob`, plus `metaData {artist,
    title, album?, albumArtUrl?}`, `duration` and `defaultName`. If `metaData` and
    `duration` are omitted, Webamp downloads the first bytes of the file to read tags and
    measure duration (requires CORS).
  - Control: `play`, `pause`, `stop`, `seekToTime`, `seekForward/Backward`,
    `setVolume(0-100)`, `nextTrack`, `previousTrack`, `setCurrentTrack(i)`, `appendTracks`,
    `setTracksToPlay`, `getPlaylistTracks`, `toggleShuffle/Repeat`, `getMediaStatus()`
    ("PLAYING" | "STOPPED" | "PAUSED"), `getPlayerMediaStatus()` (adds "ENDED" | "CLOSED").
  - Events: `onTrackDidChange(cb({url, metaData}))`, `onWillClose(cb(cancel))`, `onClose`,
    `onMinimize`. **There is no position/time event**; for synchronized lyrics one has to
    poll `webamp.media.timeElapsed()` (public property in the types but not documented as an
    API) or provide the own engine via `__customMediaClass` (`IMedia` interface:
    `timeElapsed`, `duration`, `getAnalyser`, `on(event)`, `loadFromUrl`, EQ, balance,
    preamp; documented as a "hack, unstable API").
  - Mounting: `renderWhenReady(node)` inserts Webamp at the end of `<body>` centered over
    `node`; `renderInto(node)` (since 2.3.0) inserts it as a child of `node`, which must
    have a non-static `position`. `zIndex` (default 99999). `dispose()` "is not fully
    functional... still leaks the entire instance" (text of the type).
  - Windows: `windowLayout` with keys `main`, `equalizer`, `playlist`, `milkdrop`; "Omitted
    windows will start hidden"; each accepts `position {top,left}`, `closed`, `shadeMode`
    (except milkdrop) and `size {extraHeight, extraWidth}` for playlist/milkdrop. That is how
    the "main window only" mode is achieved: pass only `main`.
  - Skins: `initialSkin {url}`, `availableSkins [{url,name}]`, `setSkinFromUrl(url)` (URL or
    base64), `skinIsLoaded()`. They require CORS or the same origin.
  - Others: `enableHotkeys`, `enableDoubleSizeMode`, `enableMediaSession` (2.2.0),
    `filePickers`, `handleTrackDropEvent`, `Webamp.browserIsSupported()`.
- **Audio:** `js/media/elementSource.ts` creates `document.createElement("audio")` with
  `crossOrigin = "anonymous"` and connects it with `createMediaElementSource` to a Web Audio
  graph (preamp, 10 BiquadFilter bands, balance, `AnalyserNode`). Format = whatever the
  webview decodes (FLAC yes in Chromium, see section 5). No gapless.
- **Dynamic code:** the `webamp` bundle contains a single `new Function` (a `setImmediate`
  polyfill for callbacks that are not functions; it does not run in normal use). The
  `webamp/butterchurn` bundle adds Butterchurn's `new Function`s (see section 3) and uses
  `WebAssembly.compile/instantiate`. There are no telemetry URLs (only references to
  webamp.org/about, react.dev/errors, musicbrainz.org in text).
- **Relevant issues:** #1315 (2025-09, open) `renderWhenReady` fails with
  `getBoundingClientRect` in certain containers; #1280 "Official desktop build?" closed;
  FLAC: #461 (2018) resolved with music-metadata.

## 3. Butterchurn

- **`butterchurn`** (`https://github.com/jberg/butterchurn`, MIT, 1,959 stars). Dist-tags:
  `latest` = 2.6.7 (2019-03-12), `beta` = 3.0.0-beta.5 (2025-07-13). The 3.0.0-beta.0..4 are
  from 2021. Commits in 2026: 3 (2026-01-03 x2, 2026-04-20), all CI/visual tests. Webamp's
  documentation describes it as "not being actively maintained, but it still works great".
  Published by hand by `jberg`, without provenance.
  - 3.0.0-beta.5: 687 kB unpacked, 6 files; `dist/butterchurn.min.js` 238 kB (62 kB gzip
    measured). Dependencies: `eel-wasm ^0.0.16` (author captbaritone, 0.0.16 of 2025-07-13,
    0.0.17 of 2025-12-16, no deps), `@assemblyscript/loader ^0.17.11` (resolves 0.17.14 of
    2021, Apache-2.0, no deps, maintainer dcode/AssemblyScript),
    `ecma-proposal-math-extensions 0.0.2` (2016, MIT, maintainer rwaldron, no deps). Total: 3
    transitive, none with install scripts, none with advisories in OSV.
  - 2.6.7 depends on `@babel/runtime ^7.0.0` (OSV: GHSA-968p-4wvh-cqc8, RegExp complexity in
    generated code; fixed in 7.26.10) and runs the EEL transpiled to JS with
    `eval`/`new Function`. Reject.
  - Requirements: `src/isSupported.js` requires `canvas.getContext("webgl2")` and
    `AudioContext`. WebGL2 is in Edge 79+ (BCD) and therefore in WebView2.
  - Usage: `butterchurn.createVisualizer(audioContext, canvas, {width, height})`,
    `visualizer.connectAudio(audioNode)` (any `AudioNode`, typically the `AnalyserNode` or
    the source before the destination), `loadPreset(preset, blendSeconds)`, `render()` per
    frame (`requestAnimationFrame`), `setRendererSize(w, h)`.
  - Security: since 3.0 the presets' EEL is compiled to WebAssembly with `eel-wasm` and runs
    in the Wasm sandbox (eel-wasm author's blog). The bundle keeps `loadJSPreset` with 8
    `new Function(...)` for legacy 2.x presets; with `script-src 'self'` without
    `'unsafe-eval'` that path fails closed. For the Wasm path `'wasm-unsafe-eval'` is needed
    in `script-src` (recommendation from Tauri's CSP page).
- **`butterchurn-presets`**: `latest` = 2.4.7 (2018, 11.9 MB, 1,765 files, depends on
  `babel-runtime` 6 and `lodash`); `beta` = 3.0.0-beta.4 (2021-02-10, 16.1 MB, 533 files,
  dependency `@babel/runtime ^7.12.5`). Bundles in `dist/`: `all.js` 3.5 MB, `base.min.js`
  820 kB, `extra.min.js` 1.25 MB, `image.min.js` 979 kB (presets with textures),
  `nonMinimal.min.js` 591 kB, `md1.min.js` 305 kB, `minimal.min.js` 230 kB. Repo with no
  commits since 2021-03. Alternative without the package: Webamp's
  `requireButterchurnPresets` accepts Butterchurn JSON (the `.json` files from
  `presets/converted/` or those of the Milkdrop Presets Collection on archive.org) served as
  a static resource.

## 4. Lyrics

### 4.1 Musixmatch

- **Program status (2026-09):** the `developer.musixmatch.com` portal redirects to login; the
  documentation lives at `https://docs.musixmatch.com` ("Musixmatch Pro API") and the "Get
  API Key" button leads to `https://www.musixmatch.com/pro/api/pricing` (JS-rendered page; we
  could not read plans or prices with curl). The documentation distinguishes "self-serve
  plans" and "Enterprise" (`/content-restrictions`).
- **Terms (non-commercial)** `https://developer.musixmatch.com/terms`: "THESE TERMS AND
  CONDITIONS APPLY TO NON-COMMERCIAL USE OF OUR SERVICES ONLY"; cl. 7.1.1 requires to
  "credit MusiXmatch and include links to the Site each time you use the MusiXmatch Data by
  linking to one of buttons labelled 'powered by MusiXmatch'"; cl. 7.2.1 prohibits
  commercial use or monetization; cl. 7.2.4 prohibits copying/harvesting data by any means
  other than the API with the key; cl. 7.1.3 allows "access, retrieve, store and use" in
  accordance with local law (it sets no cache period).
- **Mandatory tracking** (`/lyrics-views-tracking`): "Whether you access the catalog via API
  or feed, you are required to track the lyrics usage/views" including `script_tracking_url`
  as a `<script>` or, if that is not possible, `pixel_tracking_url` as an `<img>`.
  `/implementation-guidelines`: show `lyrics_copyright` with each lyric and use
  `track.subtitle.get` (LRC or DFXP format) for synchronized ones.
- **Free plan restrictions:** the accessible official sources do not publish figures.
  Secondary sources (publicapis.io, freeapihub.com, 2026) agree: free Developer plan, about
  2,000 calls/day, only 30 % of the lyric, synchronized and full lyrics only on commercial
  plans. Treat these figures as unverified.
- **Implications for Rayao:** a desktop app for personal use fits "non-commercial", but (1)
  the tracking script is incompatible with `script-src 'self'` and with Tauri's
  recommendation not to load remote scripts; the pixel is viable with
  `img-src https://tracking.musixmatch.com` but it is telemetry to a third party for each
  lyric; (2) attribution with a link is mandatory in the UI; (3) with 30 % of the lyric the
  panel stays incomplete. Verdict: only as an optional provider, off by default, with the
  user's key, pixel + credit, and a clear notice in the settings.

### 4.2 LRCLIB

- Service `https://lrclib.net`; Rust/Axum/SQLite server at
  `https://github.com/tranxuanthang/lrclib` (MIT, 2,082 stars, last push 2026-08-07). API
  documentation at `https://lrclib.net/docs` (source: `lrclib-homepage/src/docs/api.md`,
  MIT).
- "This API has a generous rate limiting in place and is openly accessible to all users and
  applications. There is no need for an API key or any kind of registering!"
- **Requirements:** identify the client with `User-Agent` or, if the browser does not allow
  it, `X-User-Agent` or `Lrclib-Client` (example: `LRCGET v0.2.0
  (https://github.com/tranxuanthang/lrcget)`); honor `429` + `Retry-After` ("Your client must
  honor this header"); sequential requests with a 200-500 ms pause, especially when scanning
  a library.
- **Endpoints:** `GET /api/get?track_name&artist_name&album_name&duration` (all four
  mandatory; duration with a ±2 s tolerance; it may query external sources if it is not in
  the database, with variable latency), `GET /api/get/{id}`, `GET /api/get-cached` (local
  database only), `GET /api/search?q|track_name[&artist_name&album_name]` (max. 20 results,
  no pagination), `POST /api/publish` and `POST /api/request-challenge` (proof of work,
  experimental). Response: `id, trackName, artistName, albumName, duration, instrumental,
  plainLyrics, syncedLyrics` (LRC with `[mm:ss.xx]`).
- Live test (2026-09-29, GET with `Lrclib-Client`): `/api/get` for Radiohead/Karma
  Police/OK Computer/264 returned 200 with `plainLyrics` and `syncedLyrics`;
  `access-control-allow-origin: *` (it can be called from the webview, although doing it
  from Rust is recommended in order to control headers and cache).
- **Data license:** not declared. They are user-contributed lyrics (content with third-party
  rights); there are database dumps at `https://db-dumps.lrclib.net/`. For personal use the
  risk is the same as displaying lyrics from any source; do not redistribute.

### 4.3 Embedded lyrics and other options

- FLAC stores tags in Vorbis comments (`KEY=value` UTF-8). There is no standard field for
  lyrics; the de facto convention is `LYRICS` (often with synchronized LRC) and
  `UNSYNCEDLYRICS` (plain text), which foobar2000, MusicBee and Picard read (ticket
  PICARD-3199). There is no equivalent of ID3's `SYLT`: the LRC is stored as text. Reading
  them from Rust is trivial (FLAC's `VORBIS_COMMENT` block); any crate chosen (`metaflac`,
  `lofty`) requires its own vetting.
- lyrics.ovh: no clear license or maintenance, plain text only; it adds nothing over LRCLIB.
  Genius: no full lyrics through the API. Discarded.
- **Recommended strategy:** resolution order (1) embedded tags, (2) LRCLIB `/api/get` with
  exact signature (title, artist, album, duration) and persistent local cache per track, (3)
  Musixmatch only if the user configured their key. Offer "save lyric in the file" (writes
  `LYRICS`/`UNSYNCEDLYRICS`) so that the library becomes self-sufficient.

## 5. Playback in WebView2

- **FLAC:** Chrome Platform Status "FLAC codec support for `<audio>` and WebAudio": "Enables
  support for the FLAC audio codec within the FLAC and Ogg containers for the HTML5 `<audio>`
  tag and WebAudio's `decodeAudioData()` API", enabled by default in Chrome 56. WebView2 uses
  Edge's Chromium engine (Evergreen), so it inherits the decoder. Verify in QA that the asset
  protocol response carries a reasonable `Content-Type` (Tauri detects it by magic bytes in
  `tauri_utils::mime_type`; Chromium usually sniffs audio if `application/octet-stream`
  arrives).
- **Gapless:** not with `<audio>`: the `ended` event and the start of the next element
  introduce audible gaps (Chromium issue 349781051 "HTML 5 audio loops with gaps"; W3C
  www-archive list 2014). Alternatives: Web Audio with `decodeAudioData` + scheduled
  `AudioBufferSourceNode`s (decoded PCM: about 10 MB per minute stereo 44.1 kHz float32;
  viable with prefetch of the next track, not of the library) or MSE with FLAC in ISO-BMFF
  (remuxed in Rust). Webamp does neither.
- **Analysis:** `createMediaElementSource(audio)` → `AnalyserNode` works if the audio is not
  "tainted": Tauri's asset protocol answers `Access-Control-Allow-Origin: <window origin>`
  (`protocol/asset.rs`), so `crossOrigin="anonymous"` (what Webamp does) is correct.
  `AnalyserNode`, `decodeAudioData` and `createMediaElementSource` are in Edge since version
  12 (BCD).
- **Media Session:** `navigator.mediaSession.setActionHandler` in Edge 79+ and
  `setPositionState` in Edge 81+ (BCD). On Windows the media keys and the SMTC overlay work,
  but the displayed name is "Microsoft Edge WebView2" and not the app: WebView2Feedback #2236
  (open since 2022-03, "tracked"), Tauri #11113 (open) and #13352/#14955 (closed as
  duplicates). Webamp exposes `enableMediaSession`.
- **CSP and asset protocol (Tauri v2):** today `tauri.conf.json` has `default-src 'self'`,
  `img-src ... asset: http://asset.localhost`, `connect-src ipc: http://ipc.localhost`, no
  `media-src` and no `assetProtocol`. Necessary changes:
  - `app.security.assetProtocol: { enable: true, scope: ["<library folder>/**/*"] }` (type
    `FsScope`, supports `allow`/`deny`, variables `$HOME`, `$APPDATA`, etc.;
    `requireLiteralLeadingDot` defaults to `true`).
  - `media-src 'self' asset: http://asset.localhost blob:` (on Windows and Android
    `convertFileSrc` produces `http://asset.localhost/...`; on macOS/Linux `asset://`).
  - `connect-src` add `asset: http://asset.localhost` (Webamp uses `fetch` for skins and to
    read tags/duration) and, if called from the webview, `https://lrclib.net`. It is
    preferable to call LRCLIB from Rust and not open `connect-src`.
  - `script-src 'self' 'wasm-unsafe-eval'` if Butterchurn is used.
  - `img-src` already accepts `data:` (Webamp injects sprites as data URIs) and `style-src`
    already has `'unsafe-inline'` (Webamp injects `<style>` with the skin's rules).
  - Range: the asset protocol answers `206` with `Accept-Ranges: bytes` (single range).
    Multi-range was fixed in PR #15838 (merged 2026-09-11) and included in tauri 2.12.0
    (2026-09-26); Rayao uses tauri 2.11.6 and 2.12.0 does not meet the cooldown until
    2026-10-03. It does not block: `<audio>` uses single ranges.
  - Alternative to asset: pass a `Blob` (`BlobTrack`) reading the file with the fs plugin or
    a command of our own; it loads the whole FLAC in memory (20-60 MB per track) and forces
    vetting `@tauri-apps/plugin-fs`. Prefer the asset protocol.

## 6. Risks

| Risk | Assessment |
|---|---|
| Legitimacy of publishers | `webamp`, `eel-wasm`, `ani-cursor`: captbaritone (Jordan Eldredge, author of the repo, Meta). `butterchurn*`: jberg (Jordan Berg, author of the repo). `@assemblyscript/loader`: dcode/AssemblyScript. They match the repos. |
| Provenance | Only `webamp` 2.3.1 has an SLSA attestation (trusted publisher). Butterchurn, presets and eel-wasm: manual publication without provenance; verify the tarball hash against the lockfile and review the bundle diff on every bump. |
| Install scripts | None in the packages reviewed (`allowBuilds: {}` stays empty). |
| CVEs (OSV, 2026-09-29) | `webamp`, `butterchurn`, `butterchurn-presets`, `eel-wasm`, `@assemblyscript/loader`, `ecma-proposal-math-extensions`: no entries. `@babel/runtime` (only if `butterchurn-presets` or `butterchurn` 2.x is installed): GHSA-968p-4wvh-cqc8, fixed in 7.26.10; the range `^7.12.5` resolves to a fixed version. `jszip`/`music-metadata` apply only with `webamp/lazy`. |
| Dynamic code | Butterchurn compiles presets to Wasm at runtime (`WebAssembly.compile/instantiate`): requires `'wasm-unsafe-eval'`. Legacy presets use `new Function` (blocked by the CSP; acceptable). The presets are code: only load the bundled ones or those the user chooses knowingly. |
| Added size | `webamp/butterchurn`: 2.0 MB min / 519 kB gzip (includes presets, React 19.1.0, Redux, JSZip, music-metadata, Butterchurn). `webamp` alone: 917 kB / 298 kB gzip. Butterchurn separately: +238 kB min + presets 230 kB-3.5 MB. In a desktop app the cost is startup and memory, not network. |
| Second React | Webamp bundles React 19.1.0 and renders outside Rayao's tree (`<body>` or `renderInto`). It shares no state or context with Rayao's UI; `dispose()` leaks memory: create a single instance per session. |
| Maintenance | Webamp: a single maintainer, very active. Butterchurn: maintenance mode since 2021, a single maintainer; the risk of abandonment is offset by Webamp vendoring it inside its bundle. Presets: unchanged since 2021 (they are data). |
| Musixmatch | Non-commercial terms with attribution and mandatory tracking; remote script incompatible with the CSP; personal key in plain text if stored badly (store in the Windows credential store or encrypted). |
| LRCLIB | Free community service with no SLA; content without a declared license. Mitigate with a local cache and strict respect of limits. |
| Origin of skins | A `.wsz` is a ZIP with BMPs and text; JSZip parses it in the webview. Low risk (it does not execute code), but a malicious ZIP can exhaust memory: limit size and open only skins chosen by the user. |

## 7. Estimate of the "replicate" alternative

Reference metric (GitHub API, `packages/webamp/js`): 132 TS/TSX/JS files and 440 kB of code
without tests, of which skin parsing (skinParser, skinSprites, regionParser, utilities) 6
files / 41 kB; UI components 79 files / 174 kB; CSS 319 kB; media 15 kB; `ani-cursor` 8 kB.
Repo with 4,208 commits since 2012. Butterchurn: 34 files / 327 kB in `src/` plus the
`eel-wasm` compiler.

**(a) Rendering of .wsz skins.** Format: a renamed ZIP with about 45 files at the root; 17
BMP sprite sheets (`main`, `titlebar`, `cbuttons`, `shufrep`, `text`, `numbers`, `nums_ex`,
`volume`, `balance`, `posbar`, `monoster`, `playpaus`, `eqmain`, `eq_ex`, `pledit`, `gen`,
`genex`) cut into about 230 sprites with fixed coordinates (`skinSprites.ts`), 24 `.cur`
cursors (`CLOSE`, `EQCLOSE`, `EQNORMAL`, `EQSLID`, `EQTITLE`, `MAINMENU`, `MMENU`, `MIN`,
`NORMAL`, `PCLOSE`, `PNORMAL`, `POSBAR`, `PSIZE`, `PTBAR`, `PVSCROLL`, `PWINBUT`, `PWSNORM`,
`PWSSIZE`, `SONGNAME`, `TITLEBAR`, `VOLBAL`, `WINBUT`, `WSNORMAL`, `WSPOSBAR`) and three
texts: `pledit.txt` (colors `Normal`, `Current`, `NormalBG`, `SelectedBG`, `MbFG`, `MbBG`,
`Font`), `viscolor.txt` (24 RGB lines: background, dots, 16 spectrum levels, 5 oscilloscope
levels, peak) and `region.txt` (`[Normal]`, `[WindowShade]`, `[Equalizer]`, `[EqualizerWS]`
with `NumPoints`/`PointList` to clip the window). In-house work:
- Easy part (1-2 weeks): unzip (Rust `zip` or our own), decode 8/24-bit BMP (about 300 lines
  in Rust or `image`), cut sprites by table, expose data URIs or textures, colors from
  `pledit.txt` and `viscolor.txt`, `region.txt` to `clip-path`, `.cur` cursors to PNG
  (`ani-cursor` covers the `.ani`).
- Costly part (2-4 months for reasonable parity): complete main window (marquee, bitmap font
  from `text.bmp`, digits, kbps/kHz/mono/stereo indicators, posbar, volume/balance with 28
  frames), equalizer with curve, resizable playlist with `gen`/`genex` and detected letter
  widths, shade and double-size modes, fallback to the base skin when files are missing
  (very common), window dragging and docking, context menus. Webamp needed years to reach
  "pixel-perfect with Winamp 2.9" and its UI is 79 components.
- Honest verdict: replicating the parser is reasonable and aligned with "replicate before
  depending"; replicating Winamp's complete UI with fidelity is not. It is the case foreseen
  for the visual-layer exception.

**(b) Own WebGL visualizer (without Milkdrop presets).**
- Classic spectrum and oscilloscope with `AnalyserNode` (`getByteFrequencyData`,
  `getByteTimeDomainData`) painted on Canvas 2D with the palette of `viscolor.txt`: 1-3 days.
  This is already what Winamp's main window shows.
- Own WebGL visualizer (feedback buffer with warp, particles, 5-10 scenes parameterized by
  per-band energy): 1-3 weeks for something showy and stable; no external dependency;
  `'wasm-unsafe-eval'` unnecessary.
- What is not replicated: the Milkdrop ecosystem (thousands of presets, EEL language,
  translated HLSL shaders, transitions). Butterchurn is 327 kB of source plus an EEL→Wasm
  compiler; rewriting it would take months and would add nothing new.

## 8. Architecture recommendation (10 lines)

1. Core in house: TS playback engine over `<audio>` + Web Audio graph (source → EQ →
   `AnalyserNode` → destination), queue/library in Rust, own Media Session.
2. Files through the asset protocol (`convertFileSrc`) with scope on the library folder; CSP
   with `media-src`/`connect-src` for `asset:`/`http://asset.localhost`.
3. Metadata and duration from Rust (FLAC tags) and passed to Webamp in `Track`, so that it
   never downloads or parses files on its own.
4. Visual layer as an exception documented in an ADR: `webamp` 2.3.1 (exact version) mounted
   with `renderInto`, `windowLayout` only `main` (+ optional `equalizer`/`playlist`), `.wsz`
   skins chosen by the user.
5. Milkdrop optional: `webamp/butterchurn` entry with `requireButterchurnPresets` loading a
   subset of own JSON as a resource; add `'wasm-unsafe-eval'`.
6. Phase 2 (if the core is wanted inside Webamp's UI): implement own `IMedia` via
   `__customMediaClass`, accepting that it is an unstable API and pinning the version.
7. Lyrics: embedded tags → LRCLIB from Rust (`Lrclib-Client`, 300 ms between calls, SQLite/JSON
   cache per track, `Retry-After`) → Musixmatch only with the user's key, off by default,
   with linked credit and tracking pixel.
8. Lyrics synchronization by polling `timeElapsed()`/`currentTime` at 4-10 Hz.
9. Own fallback visualizer (spectrum/oscilloscope with `viscolor.txt`) for when Milkdrop is
   disabled or WebGL2 is not available.
10. Version locking: `webamp@2.3.1`, and if installed separately `butterchurn@3.0.0-beta.5`
    (never the `latest` tag); presets as data, not as a package.

## 9. Method and sources

Method: `curl` to the npm registry (`registry.npmjs.org/<pkg>`) and the GitHub API (repos,
commits since 2026-01-01, issues, trees); listing of sizes and types through jsDelivr
(`data.jsdelivr.com/v1/packages/npm/<pkg>@<ver>?structure=flat`); reading of
`webamp.bundle.min.mjs`, `webamp.butterchurn-bundle.min.mjs` and `butterchurn.min.js` from
jsDelivr to measure gzip and search for `eval`/`new Function`/`WebAssembly`/URLs; `POST
api.osv.dev/v1/query` queries; `@mdn/browser-compat-data` for Edge versions; reading of
official documentation with curl (Tauri, Musixmatch, LRCLIB, Chrome Platform Status).
`pnpm`, `npm` and `cargo` were not run and nothing was saved in the repo; the temporary
artifacts stayed in the session scratchpad.

Sources:
- Webamp: https://github.com/captbaritone/webamp ; https://registry.npmjs.org/webamp ;
  https://registry.npmjs.org/-/npm/v1/attestations/webamp@2.3.1 ;
  https://docs.webamp.org (source: `packages/webamp-docs/docs/`: `02_install.md`,
  `03_initialization.md`, `05_features/02_mikdrop.md`, `05_features/05_skins.md`,
  `06_API/00_entrypoints.md`, `01_track.md`, `02_webamp-constructor.md`,
  `03_instance-methods.md`, `05_custom-media-impl.md`, `06_acessing-internals.md`,
  `07_guides/01_cors.md`, `07_guides/03_bundle-size.md`, `12_changelog.md`);
  types `https://cdn.jsdelivr.net/npm/webamp@2.3.1/built/types/js/{webampLazy,types,media/index}.d.ts` ;
  `packages/webamp/js/{media/elementSource.ts,skinParser.js,skinSprites.ts}` ;
  https://github.com/captbaritone/webamp/issues/1315 ;
  https://github.com/captbaritone/webamp/issues/1280 .
- Butterchurn: https://github.com/jberg/butterchurn ; https://registry.npmjs.org/butterchurn ;
  https://registry.npmjs.org/butterchurn-presets ; `src/isSupported.js` ;
  https://cdn.jsdelivr.net/npm/butterchurn@3.0.0-beta.5/package.json ;
  https://github.com/captbaritone/eel-wasm ;
  https://jordaneldredge.com/blog/speeding-up-winamps-music-visualizer-with-webassembly/ .
- OSV: https://api.osv.dev/v1/query (packages webamp, butterchurn, butterchurn-presets,
  eel-wasm, @assemblyscript/loader, ecma-proposal-math-extensions, @babel/runtime, jszip,
  music-metadata); https://github.com/advisories/GHSA-968p-4wvh-cqc8 .
- Musixmatch: https://docs.musixmatch.com/getting-started ;
  https://docs.musixmatch.com/content-restrictions ;
  https://docs.musixmatch.com/lyrics-views-tracking ;
  https://docs.musixmatch.com/implementation-guidelines ;
  https://docs.musixmatch.com/api-methods ; https://developer.musixmatch.com/terms ;
  https://www.musixmatch.com/pro/api/pricing (not readable without JS). Secondary:
  https://publicapis.io/musixmatch-api ; https://freeapihub.com/apis/musixmatch .
- LRCLIB: https://lrclib.net/docs ;
  https://raw.githubusercontent.com/tranxuanthang/lrclib-homepage/main/src/docs/api.md ;
  https://github.com/tranxuanthang/lrclib ; https://db-dumps.lrclib.net/ .
- Embedded lyrics: https://tickets.metabrainz.org/browse/PICARD-3199 ;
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
- Skin format: https://winampskins.neocities.org/config ;
  https://jordaneldredge.com/blog/how-winamp2-js-loads-native-skins-in-your-browser/ ;
  `packages/webamp/js/skinParser.js` (cursor list and quote from the "Skinners Atlas").
