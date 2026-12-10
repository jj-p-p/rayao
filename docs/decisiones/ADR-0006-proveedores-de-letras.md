# ADR-0006: lyrics providers and privacy

Status: accepted, 2026-09-29, with Musixmatch left out of v1. The vetting confirmed that its
non-commercial terms require a linked "powered by Musixmatch" credit and the inclusion of a
third-party tracking script or pixel with each lyric, incompatible with `script-src 'self'`
and with the local-first principle; in addition, the free plan seems limited to 30 % of each
lyric and without synchronized ones (not verified). Current order: lyrics embedded in the
FLAC, then LRCLIB (free, open, delivers synchronized LRC, `Lrclib-Client` header, 300 ms
between calls, respect `Retry-After`), local cache. Musixmatch could only come in later,
disabled by default and with the user's own key, if they accept those conditions.

## Context

The user asked for a "lyrics reader powered by Musixmatch" (translated from Spanish).
Musixmatch has the largest catalog and synchronized lyrics, but its API is commercial:
access depends on terms that may restrict use in desktop applications, require attribution
or limit the number of queries. In addition, Rayao is local first: any query to an external
service must be explicit, minimal and disableable.

Possible sources, from the most local to the least:

1. **Embedded lyrics** in the FLAC tags (`LYRICS`, `UNSYNCEDLYRICS`, and synchronized `LRC`
   if it exists). Nothing leaves the PC.
2. **LRCLIB**: an open lyrics database, with synchronized versions in LRC format, a public
   API with no key, designed for local players.
3. **Musixmatch**: commercial API with a key; wide catalog and synchronization.

## Proposed decision

- Resolution order: embedded, then LRCLIB, then Musixmatch. The first source with a result is
  used; the user can force another one from the lyrics panel.
- LRCLIB comes **disabled by default** and is enabled with a switch that explains what data
  is sent. Musixmatch comes disabled, requires the **user's own API key** and shows the terms
  notice before being enabled. Rayao includes no key of its own.
- Data that leaves the PC per query: artist, title, album and duration in seconds. Never the
  file path, audio fingerprints, or machine or user identifiers.
- Local cache: the lyrics obtained are stored in `app_local_data/lyrics/<hash>.json` with the
  source and the date, so as not to repeat queries. Optionally, if the user enables it, an
  `.lrc` is written next to the FLAC with the same name as the track.
- **Third-party lyrics are never embedded in the FLAC automatically.** Only with an explicit
  user action per track or per album, and always recording the source in a tag
  (`LYRICS_SOURCE`).
- Without network or with the provider disabled, the panel shows only the embedded ones or
  "sin letras" (no lyrics), with no noisy errors.

## Musixmatch terms (pending)

Before implementing the provider, the vetting verifies:

- Whether the API allows non-commercial use in a desktop application with a personal key,
  and under which plan.
- What attribution it requires (text, link) and where it must be shown.
- Query limits per day and whether the lyrics may be stored in a local cache.
- Whether full lyrics are available or only a percentage (some plans deliver truncated
  lyrics).

If the terms do not allow the intended use, Musixmatch stays out of v1 and it is documented
here; LRCLIB becomes the only online provider.

## Alternatives

1. **Embedded lyrics only.** Zero network, but almost no ripped FLAC carries them.
2. **Scraping lyrics sites.** Discarded: fragile, unlicensed, contrary to the security
   posture.
3. **Genius or other APIs.** No synchronized lyrics or with equally restrictive terms; they
   can be evaluated later as additional providers with the same `LyricsProvider` contract.

## Consequences

- The Lyrics module defines a single contract (`LyricsProvider { id, enabled,
  needsKey, fetch(query) -> LyricsResult | null }`), so adding or removing a provider does
  not touch the rest.
- The Rust shell makes the HTTP queries (not the webview) to keep the CSP closed and to be
  able to log exactly what is sent.
- A "Letras" (Lyrics) settings screen is added with switches per provider, key field, and
  cache and `.lrc` writing options.

References: `docs/04-reproductor.md`, ADR-0005, vetting pending in
`docs/seguridad/vetado-reproductor-2026-09-28.md`.
