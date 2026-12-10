# ADR-0013: MusicBrainz and Cover Art Archive as a source of information

Status: accepted, 2026-11-08.

## Context

CTDB does not know every disc: Os Mutantes' "Everything Is Possible!" appears as "Álbum
desconocido" (Unknown album) even though AccurateRip recognizes it with 48 matches, and
"Submarine" was left without a cover. MusicBrainz has both; the 14 durations of Os Mutantes
match the disc.

## Decision

Query MusicBrainz and Cover Art Archive from the webview, with `fetch`, just like LRCLIB and
the Skin Museum, and **only when the user presses search**.

- **Ripping:** search by table of contents (`/ws/2/discid/-?toc=...`), without reading audio,
  and by text if there is no result. The results are added to the disc's editions; the user
  chooses.
- **Library:** search by artist and album.
- **Cover:** `coverartarchive.org/release/<mbid>/front-1200`, with 500 as the fallback. The
  bytes are validated by signature and passed to Rust to be embedded.
- **Pace:** at most one request per second to MusicBrainz, as its policy requires, with a
  client that serializes the calls and has the same shape as the Museum's.

Data that leaves the PC: artist, album and table of contents. Never paths, file names or user
identifiers.

**CSP:** `https://musicbrainz.org`, `https://coverartarchive.org`, `https://archive.org` and
`https://*.archive.org` are added to `connect-src` and `img-src` (the images redirect there).
CORS verified on 2026-11-08: `Access-Control-Allow-Origin: *` on both.

## Discarded alternatives

- **HTTP from Rust:** it adds an HTTP client and its dependency tree for something the
  webview already does.
- **Querying CTDB again:** it does not help in the cases that motivate this.

## Consequences

The browser does not allow setting `User-Agent`, so MusicBrainz sees the webview's. Its
policy asks for identification, but it is the normal route for web clients. If it were to
restrict access, the alternative is to send the query through the C# engine, which can set
it.
