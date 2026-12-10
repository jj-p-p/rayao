# ADR-0008: skin gallery inside the app

Status: accepted with conditions, 2026-09-29, after the vetting in
`docs/seguridad/vetado-museo-skins-2026-09-29.md`.

## Context

The first version of the player loaded `.wsz` skins with a file dialog and remembered the
last eight paths. The user has no skins on disk and does not want to hunt for them through
folders: they ask for a selector inside the app, no shortcuts. The Winamp Skin Museum, by
the same author as Webamp, exposes a public GraphQL API with search, uniform screenshots
and direct download of more than 93,000 classic skins, with CORS open from Tauri's origin
(vetting, sections 2 and 3).

## Decision

A skin gallery in Listen mode ("Escuchar"), with these pieces:

1. **Online gallery** ("Explorar" (Browse) tab): search with `search_skins`, initial listing
   with `skins(sort: MUSEUM)`, preview with the museum's screenshots, pagination of 30,
   `nsfw` filter excluded by default with an explicit switch, link to the museum page.
   Nothing leaves the PC until the user opens the tab; the search sends only the typed text.
2. **Download on demand**: the UI downloads the `.wsz` with `fetch` from
   `r2.webampskins.org` and hands it to the shell, which saves it in
   `<app local data>/skins/<md5>.wsz` together with a `skins.json` with name, md5, origin and
   date. Limit of 20 MB per skin and verification that the content is a ZIP (`PK` signature)
   before saving.
3. **Installed skins** ("Mis skins" (My skins) tab): list with a local screenshot (the first
   time it is generated from the museum's screenshot or, for imported ones, there is no
   screenshot), apply with one click, mark as default skin, and import a local `.wsz` (copied
   to the same folder).
4. **Non-destructive deletion**: removing a skin moves it to
   `<app local data>/skins/.papelera/` ("papelera" = trash) with confirmation; emptying the
   trash is a separate action, also confirmed.
5. **Configurable default skin** (settings): Webamp's classic one or an installed one; it is
   applied when the player is mounted.
6. **No new dependencies**: the CDN allows CORS on `GET`, so no HTTP client is added in Rust;
   the shell only saves, lists, imports and moves files.

Vetting conditions: maximum 50 results per query, 400 ms wait after the last keystroke, one
request in flight, network errors shown and not cached, `nsfw` filter by default, link and
mention of the museum as the source. CSP: `connect-src` adds `https://api.webamp.org` and
`https://r2.webampskins.org`; `img-src` adds `https://r2.webampskins.org`.

## Discarded alternatives

- **Watched folder** (what existed): forces the user to get skins outside the app and gives
  no preview.
- **Skins bundled with Rayao**: they are third-party works without a declared license;
  bundling is redistributing. Plus weight in the installer.
- **HTTP client in Rust (`tauri-plugin-http`)**: unnecessary while the CDN keeps CORS; it is
  reconsidered only if that changes.

## Consequences

- Two new tabs in the player panel and Rust commands `skins_list`, `skins_save`,
  `skins_import`, `skins_trash`, `skins_restore`, `skins_empty_trash`.
- The screenshot cache lives in memory during the session; no museum screenshots are saved to
  disk except those of installed skins.
- Record in `docs/01-arquitectura.md` of the two CSP openings.
- Accepted risk: the museum is a personal project without an SLA; if it disappears, the
  online gallery stops working and the installed skins remain available.
