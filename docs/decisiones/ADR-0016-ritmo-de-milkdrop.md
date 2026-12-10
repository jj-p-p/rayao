# ADR-0016: Milkdrop's rhythm and presets

Status: accepted, 2026-11-08.

## Context

The user finds the visualizer worse than the one they remember: not because of the resolution
or the presets themselves, but because of "the shapes, how it changes from one to the next,
the rhythm" (translated from Spanish). Later they put it more precisely: "presets more like
kaleidoscopes, not so erratic" (translated from Spanish).

Read in Webamp 2.3.1's code (`MilkdropWindow/index.tsx`, `Visualizer.tsx`):

- It changes preset with a fixed `setInterval` of **15 seconds**, deaf to the music.
- It always blends over 2.7 seconds and never cuts abruptly.
- It picks at random, and can repeat the one that is playing.
- It ships 107 presets and uses a 32 x 24 mesh.
- It draws the song title, with a font that the user asked to remove. There is no option.

## Decision

An **own director**, with no new dependencies, that enters Webamp as middleware
(`__customMiddlewares`, its only extension point; it is private, and the version is pinned).

1. **Webamp's timer off** from the initial state. Scroll Lock in the Milkdrop window, which
   would turn it on, now locks the current visual in the director.
2. **Blends at irregular intervals**, from 16 to 26 seconds.
3. **Hard cuts when the music hits hard**, comparing bass, mids and treble against their
   average of the last 10 seconds.
4. **No repeats** among the last 24 presets seen.
5. **48 x 36 mesh** and no song title.
6. **Only the most symmetrical and stable presets**: list in `milkdropPresets.ts`.

Only the time with music playing and Milkdrop in view is counted. A manual change restarts the
count, and a new song forgets the previous one's average.

### Where the numbers come from

The values of 16 + 10 seconds, 2.7 seconds and 48 x 36 are **those of MilkDrop as I remember
them: they could not be verified**. A mirror of Winamp's code rejects automated access and
another does not have the files. That is why they are constants in a single place (`RHYTHM`),
and what matters is how it looks, not the resemblance to those numbers.

The cut threshold was measured, on six real songs from the user's library. With 2.5, the value
that was remembered, the cuts piled up at the start of each song (8, 17 and 26 seconds): in a
soft intro any sound seems enormous, and the loudest 1 % of the moments reaches 5 to 9 times
the average. It was adjusted to:

| Rule | Value | Why |
|---|---|---|
| Cut threshold | 4.5 times | A real hit, not the loudest 1 % of any song |
| Cap per band | 12 times | A cymbal after a soft bar reads as 100 or more |
| Warm-up | 15 seconds | A song's intro is no use as a reference |
| Minimum pause between changes | 12 seconds | More often looks jittery |
| After a cut | The bar rises to that hit and decays with a 60 s half-life | A whole chorus does not trigger several cuts |

Result on those songs: from 0 to 4 cuts per song, spaced out, and about 10 blends.

## Discarded alternatives

- **Just lengthening the interval:** it would still be deaf to the music.
- **More presets with another package:** it is a new dependency to vet, and the user said the
  problem was not the presets themselves. It stays open if the selection falls short.
- **Patching Webamp:** the middleware is enough and does not force maintaining a copy.

## Consequences

- It depends on internal Webamp names: `GOT_BUTTERCHURN`, `SELECT_PRESET_AT_INDEX`,
  `milkdrop.cycling`. The integration test fails if they change when the version is updated.
- It is a matter of taste: only the user can say whether it comes close to what they
  remember.
