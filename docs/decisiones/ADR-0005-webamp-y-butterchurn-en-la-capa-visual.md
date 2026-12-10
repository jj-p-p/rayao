# ADR-0005: Webamp and Butterchurn in the player's visual layer

Status: accepted with conditions, 2026-09-29, after the vetting in
`docs/seguridad/vetado-reproductor-2026-09-28.md`. Conditions: `webamp` pinned to exactly
2.3.1 (SLSA provenance, zero runtime dependencies, no install scripts), entry
`webamp/butterchurn` (Milkdrop and presets included, about 520 kB gzip) and never
`webamp/lazy` nor the `butterchurn` package on its own (its `latest` tag dates from 2019 and
drags in an advisory); Webamp plays the audio in v1 (the unstable `__customMediaClass` API is
not used); a single instance mounted with `renderInto` because `dispose()` leaks memory; CSP
with `'wasm-unsafe-eval'` only for Milkdrop. The second React (19.1.0) isolated in the bundle
is accepted.

## Context

Rayao's player (`docs/04-reproductor.md`) must load classic Winamp skins (`.wsz`) and show
Milkdrop visualizers. Both are entire projects:

- A `.wsz` skin is a zip with dozens of bitmaps and text files that define regions,
  cursors, playlist and visualizer colors, and the behavior of each button. Rendering it
  faithfully requires reproducing Winamp 2's layout pixel by pixel.
- Milkdrop is a preset engine with its own expression language, shaders and per-frame and
  per-vertex equations. There are thousands of presets that depend on that exact semantics.

The global guideline is "replicate before depending", with a foreseen exception: when
replicating would mean reinventing something huge and critical, a dependency is justified in
an ADR. In MiniMnst that exception was already applied to the visual layer (MiniMnst's
ADR-0004, pmndrs ecosystem): the guideline protects the core, not the UI.

Candidates:

- **Webamp**: a reimplementation of Winamp 2 in JavaScript. It loads original `.wsz` skins,
  exposes playlist, equalizer and an API to integrate it into an app. MIT license.
- **Butterchurn**: an implementation of Milkdrop 2 in WebGL, with a separate preset package.
  Webamp uses it as its visualizer. MIT license.

## Proposed decision

Adopt Webamp for the skinned window and Butterchurn for the visualizer, both only in the
webview's UI layer, if and only if they pass the dependency vetting.

Integration conditions, whatever the vetting results are:

- Skins are loaded from files the user chooses; Rayao does not download skins or presets on
  its own.
- Audio is controlled by Rayao's Player module; Webamp receives the audio source and the
  events, not the other way around, so that the playback logic does not depend on the skin.
- Butterchurn is fed from an `AnalyserNode` of Rayao's `AudioContext`.
- The exact version is pinned in `package.json` (`save-exact`), under the 7-day cooldown,
  with `allowBuilds` empty.

## Alternatives

1. **Replicate skins and visualizer.** Faithful to the guideline, but it is months of work
   and the result would be a worse copy of two mature MIT projects. Discarded for v1; it
   remains a future option if the libraries stop being maintained.
2. **Own WebGL visualizer only, no skins.** A spectrum analyzer and own shapes in a canvas.
   It meets "replicate", costs days, but does not deliver what was asked: neither real skins
   nor Milkdrop. It is plan B if the vetting rejects Webamp or Butterchurn.
3. **Original Winamp as a sidecar.** Discarded: it is proprietary Win32 software, not
   integrable into Tauri and contrary to "local first" regarding control of the code.

## Consequences

- Two large dependencies in the UI, with their transitive ones; the vetting must list the
  full tree and its size.
- The webview bundle grows noticeably; they are loaded lazily (dynamic import) only when the
  user opens the player.
- If a skin or preset breaks the render, the failure stays contained in the webview; the
  ripping is not affected.
- The exception to the guideline is recorded here; the core (Rust, C#) still has no new
  dependencies.

## Acceptance criteria

| Criterion | Threshold |
|---|---|
| License | MIT or an equivalent permissive one, in the package and in its transitive dependencies. |
| Install scripts | None (`preinstall`, `install`, `postinstall`) in the tree; `allowBuilds` stays empty. |
| Maintenance | Repository activity in the last 12 months and published versions with provenance when available. |
| Size | Justified in the vetting; lazy loading mandatory if it exceeds what is reasonable for a lightweight app. |
| Cooldown | Version at least 7 days old (`minimumReleaseAge: 10080`). |
| Security | No open advisories; zip and image parsing reviewed in the vetting. |
| Isolation | Works without network access; no fetch to the libraries' own servers. |

References: `docs/seguridad/vetado-reproductor-2026-09-28.md` (pending),
`docs/04-reproductor.md`, MiniMnst guidelines in the vault.

## Addendum 2026-09-29: `'unsafe-eval'` for Milkdrop

The Milkdrop presets that Webamp bundles are compiled with `new Function` (Butterchurn's
`loadJSPreset`), which the CSP blocked. The user decided to allow `'unsafe-eval'` in
`script-src` so that the visualizers work. The risk is bounded and documented: the app does
not load remote scripts (`script-src` is still limited to `'self'`), the network is
restricted to the origins listed in `connect-src` and `img-src`, and the only code that can
evaluate strings is the packaged bundle itself. If Butterchurn later distributes presets
precompiled to WebAssembly, this permission is withdrawn.

## Addendum 2026-12-10: `'unsafe-eval'` withdrawn from the production CSP

Webamp 2.3.1 creates its Butterchurn visualizer with `onlyUseWASM: true`, and the presets it
bundles carry their equations as EEL (`init_eqs_eel`, `frame_eqs_eel`, ...) for the
WebAssembly path; none is marked `useJS`. With that option Butterchurn never reaches
`loadJSPreset`, the only place that calls `new Function` on preset code. Rayao's
`tuneButterchurn` spreads the options it receives, so the flag survives.

Verification: the unmodified `webamp.butterchurn-bundle.min.mjs` was served with
`script-src 'self' 'wasm-unsafe-eval'` (no `'unsafe-eval'`) in Chromium, playing a test tone with
the Milkdrop window open. All 107 bundled presets (a superset of `MILKDROP_PRESETS`) were
selected one after another: every one loaded, the visualizer drew, and there were no
`securitypolicyviolation` events or page errors. The production `csp` in `tauri.conf.json` now
has `'wasm-unsafe-eval'` only; `devCsp` is unchanged. `src/security.test.ts` asserts it.
The earlier addendum is superseded. Presets dropped by the user are blocked separately
(see the Milkdrop drop guard in `src/player/milkdropDirector.ts`).
