# Vetting: Winamp Skin Museum as the source of an in-app skin gallery (2026-09-29)

Scope: use the public API of the Winamp Skin Museum (skins.webamp.org, by the same author as
Webamp) to offer inside Rayao a gallery of classic skins with search, preview and on-demand
download. Read-only review: the museum's source code in the Webamp repository, real queries
to the API and the CDN from an `http://tauri.localhost` origin, and the npm/crates.io
registries. Nothing was installed or downloaded into the repository. It complements
`vetado-reproductor-2026-09-28.md` (ADR-0005).

## 1. Summary and verdict

| Item | Verdict | Short reason |
|---|---|---|
| Museum GraphQL API (`https://api.webamp.org/graphql`) | **Accept with conditions** | Public, no key, CORS open to any origin (verified with `Origin: http://tauri.localhost`), stable schema documented in the repo. No published terms of use or limits: use with moderation (pagination of 20 to 50, no per-keystroke queries without a wait). |
| File and screenshot CDN (`https://r2.webampskins.org`) | **Accept** | The project's Cloudflare R2. `GET` answers `Access-Control-Allow-Origin: *`, so the webview can download the `.wsz` with `fetch` without any HTTP client in Rust. The PNG screenshots are shown with `<img>`. |
| Skins as content | **Accept with conditions** | They are third-party works collected from Internet Archive's `winampskins` collection, with no declared license. Rayao does not redistribute them: it downloads a copy on the user's request and saves it on their machine. `nsfw` filter available and applied by default. |
| `tauri-plugin-http` or `reqwest` in Rust | **Unnecessary** | The CDN allows CORS on `GET`, so a native HTTP client is not needed; no crate is added. It would be reconsidered only if the CDN closed CORS. |

None of this touches the network until the user opens the gallery (ADR-0008).

## 2. The API, verified

Source: `packages/skin-database/` of the `captbaritone/webamp` repository (files
`api/graphql/schema.graphql`, `app/graphql/yoga.ts`, `app/graphql/route.ts`) and real queries.

- **Endpoint:** `https://api.webamp.org/graphql`. It accepts `GET`, `POST` and `OPTIONS`
  (`route.ts` exports all three). No authentication for reading; `me` and the review
  mutations require a Discord session, which is not used.
- **CORS:** `yoga.ts` configures `cors: { origin: "*" }`. Real response to a `POST` with
  `Origin: http://tauri.localhost`: `access-control-allow-origin: http://tauri.localhost`,
  `access-control-allow-methods: GET, POST, OPTIONS`, `access-control-allow-headers:
  content-type`. The `OPTIONS` preflight returns 204 with the same headers.
- **Useful queries** (from the schema):
  - `search_skins(first: Int = 10, offset: Int = 0, query: String!): [Skin]`: search with the
    museum's Algolia index. Tested with `query: "metallica"`.
  - `search_classic_skins(first, offset, query)`: search with the SQLite FTS index.
  - `skins(filter: SkinsFilterOption, first, offset, sort: SkinsSortOption): SkinsConnection
    { count, nodes }`: full listing; `sort: MUSEUM` gives the museum's order (the best ones
    first); `filter` accepts `APPROVED`, `NSFW`, `REJECTED`, `TWEETED`; the schema warns that
    sort and filter cannot be combined. Tested: `count: 93603`, first node `base-2.91.wsz`.
  - `fetch_skin_by_md5(md5: String!): Skin`.
  - `statistics { unique_classic_skins_count tweeted_skins_count approved_skins_count }`:
    today 102,831 unique skins, 13,475 posted by the bot, 12,699 approved.
- **`Skin` fields:** `md5`, `filename(normalize_extension: true)`, `screenshot_url`,
  `download_url`, `museum_url`, `nsfw`, `tweeted`, `average_color`, `readme_text`,
  `archive_files`, `internet_archive_item`. `ClassicSkin` adds `has_media_library`.
- **Real URLs returned:**
  - download: `https://r2.webampskins.org/skins/<md5>.wsz`
  - screenshot: `https://r2.webampskins.org/screenshots/<md5>.png`
  - page: `https://skins.webamp.org/skin/<md5>`
- **Pagination:** classic `first` and `offset`. No cursors.
- **Limits and terms:** not published. The server is behind Cloudflare (`Server: cloudflare`
  on the CDN). Prudent behavior: maximum 50 results per query, search with a 400 ms wait
  after the last keystroke, a single request in flight; a custom `User-Agent` is not possible
  from the webview, but the `Origin` identifies the app.

## 3. The CDN, verified

`r2.webampskins.org` is Cloudflare R2. Checked with a partial `GET` (`Range: bytes=0-99`) and
`Origin: http://tauri.localhost`:

| Resource | Response | CORS |
|---|---|---|
| `/skins/<md5>.wsz` | `206 Partial Content`, `Content-Type: binary/octet-stream`, `Accept-Ranges: bytes`, 363,283 bytes for the test skin | `Access-Control-Allow-Origin: *` |
| `/screenshots/<md5>.png` | `206`, `application/octet-stream`, 92,207 bytes | `Access-Control-Allow-Origin: *` |

Note: the response to `HEAD` does not carry the CORS header; the one to `GET` does. The
gallery uses `GET`. The screenshots are loaded with `<img>`, which does not require CORS; the
`.wsz` is downloaded with `fetch` and passed to the shell as bytes to save it in
`<app local data>/skins/`.

Typical sizes: a classic skin weighs between 100 KB and 2 MB; the 20 MB limit of
`read_skin_file` is kept for local imports and is also applied to downloads.

## 4. License and content

- The skins come from Internet Archive's `winampskins` collection
  (`https://archive.org/details/winampskins`) and from user uploads; the museum is "a fast,
  searchable, shareable interface" (translated from Spanish) over that collection. There is
  no declared license either in the museum or in the collection: they are works of their
  original authors, mostly from 1997 to 2007.
- Consequences for Rayao: the app does not bundle or redistribute skins; it downloads a
  private copy when the user asks, saves it on their machine and shows the link to the
  museum page (`museum_url`) with the file name. Nothing is uploaded to the museum.
- `nsfw`: the museum flags unsuitable skins; the gallery excludes them by default and offers
  an explicit switch to show them.
- Attribution: not required. Even so, the gallery indicates "Winamp Skin Museum" with a link,
  as a courtesy and because the user should know where what they download comes from.

## 5. Origins that the gallery opens

In `tauri.conf.json` (`csp` and `devCsp`):

- `connect-src`: add `https://api.webamp.org` (GraphQL) and `https://r2.webampskins.org`
  (`.wsz` download).
- `img-src`: add `https://r2.webampskins.org` (screenshots).

No new `script-src` or changes to the scope of the `asset:` protocol are required; the saved
`.wsz` files are read with `read_skin_file`, which already exists. There is no Tauri network
scope to configure because the requests leave from the webview.

## 6. Risks

| Risk | Mitigation |
|---|---|
| The museum changes or withdraws the API (one person's project, no SLA) | The gallery is optional; already downloaded skins stay local. Network errors are shown, not cached as "does not exist". |
| Quota or block by Cloudflare under heavy use | Search with a wait, small pagination, in-memory cache of results and screenshots during the session. |
| Malicious file disguised as a skin | Webamp opens it as a ZIP in the webview (JSZip) and only reads images and texts; the shell only saves bytes and verifies extension and size. Nothing from the content is executed. |
| Unsuitable content | `nsfw` filter on by default. |
| Privacy | Only the search typed by the user and the hash of the requested skin are sent; nothing from the library. No request until the gallery is opened. |

## 7. Method and sources

- Schema: `https://raw.githubusercontent.com/captbaritone/webamp/master/packages/skin-database/api/graphql/schema.graphql`
- Server: `.../packages/skin-database/app/graphql/yoga.ts` (CORS `origin: "*"`) and
  `.../app/graphql/route.ts` (methods).
- Real queries (2026-09-29): `POST https://api.webamp.org/graphql` with
  `search_skins`, `skins(sort: MUSEUM)` and `statistics`; preflight `OPTIONS`; partial `GET`s
  to `r2.webampskins.org` with `Origin: http://tauri.localhost`.
- Public context: `https://skins.webamp.org/about`, `https://jordaneldredge.com/winamp-sqlite/`
  ("The data is all exposed in a GraphQL endpoint at https://api.webamp.org/graphql").
- crates.io, `tauri-plugin-http` (2.8.0, 2026-09-26): consulted only to rule it out.
