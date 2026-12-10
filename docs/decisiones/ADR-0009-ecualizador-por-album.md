# ADR-0009: per-album equalizer (a Peace replica inside Rayao)

Status: proposed, 2026-09-29.

## Context

The user uses Peace, the graphical interface for Equalizer APO, and wants to apply a
different equalization setting for each disc from Rayao: "a replica of Peace inside Rayao to
be able to apply configs per disc" (translated from Spanish).

What each thing is, verified in the documentation of both projects:

- **Equalizer APO** is a system audio processing object on Windows: it equalizes everything
  that plays through a device. It reads `config.txt` with lines such as
  `Preamp: -6.5 dB`, `Filter 3: ON PK Fc 42 Hz Gain 4.5 dB Q 1.41`, `Filter 4: ON LS Fc
  300 Hz Gain 5.0 dB`, `GraphicEQ: 25 6; 40 4.5; 63 3`, `Channel: L R`, `Include:`,
  `Copy:` and `Delay:`. Filter types: `PK`/`Modal`/`PEQ` (parametric with Fc, gain and Q),
  `LP`, `LPQ`, `HP`, `HPQ`, `BP`, `LS`, `LSC`, `HS`, `HSC`, `NO`, `AP`.
- **Peace** is a front end for APO: configurations (profiles) with up to 31 sliders, each
  with its own frequency, gain and Q; preamp; per-channel targets; keyboard shortcuts per
  profile; effects (bass, treble, mixes, crossfeed, balance); a panel to write APO commands
  by hand; import of AutoEQ's `ParametricEQ.txt`. Peace writes `config.txt` (and its own
  `peace.txt`) for APO to apply.
- **Webamp** ships Winamp's graphic equalizer: 10 fixed bands (60, 170, 310, 600, 1,000,
  3,000, 6,000, 12,000, 14,000 and 16,000 Hz) plus preamp, with `.eqf` presets (values from
  1 to 64 per band; the `winamp-eqf` package by the same author parses them). Its state lives
  in the Redux store (`equalizer: { on, auto, sliders }`) and is controlled with the actions
  `setEqBand(band, value 0..100)`, `setPreamp`, `toggleEq`, `SET_EQ_ON/OFF`.

Mandatory clarification: Rayao equalizes **its own playback** inside the app. It does not
replace APO or change the system audio. For the user this is an advantage (per-album
profiles without touching the system) and a limitation (Rayao does not equalize Spotify or
other programs).

## Proposed decision, in two stages

### Stage 1: per-album profiles on Webamp's 10-band equalizer

1. **Profile** = `{ preamp: dB, bands: [10 gains in dB, -12..+12], on: boolean, name }`. It is
   saved in `<app local data>/eq-profiles.json` with two maps: per album (key: the album id
   from the index) and reusable named profiles. An album can point to a named profile or have
   its own.
2. **Automatic application**: when the current track changes to another album, Rayao looks
   up its profile and applies it to Webamp with `setEqBand`/`setPreamp`/`SET_EQ_ON`. Without
   a profile, it applies the default profile (flat, or the one the user marks). When a skin
   slider is moved, the UI offers "Guardar para este álbum" (Save for this album).
3. **Own "Ecualizador" (Equalizer) panel** with the 10 sliders and the preamp reflecting
   Webamp's state (read from the store), list of profiles, buttons Save for the album, Save
   as profile, Flat, and classic Winamp presets (Rock, Pop, Classical, etc. from `.eqf`).
4. **Import Peace/APO**: reads `config.txt` or an exported `peace.txt`/profile and also
   AutoEQ's `ParametricEQ.txt`. Conversion to 10 bands: for each Webamp band the magnitude
   response of the filter chain is evaluated (biquads computed with the Audio EQ Cookbook
   formulas: PK, LS, HS, LP, HP, BP, NO, AP) at the band's center frequency, plus the
   preamp, and clipped to the -12..+12 dB range. It is an honest approximation: 10 fixed
   points do not reproduce a narrow filter (high Q) or cutoff slopes; the importer shows the
   original and the approximated curve superimposed and warns when the maximum difference
   exceeds 3 dB.
5. **Export to APO**: `config.txt` with `Preamp:` and a `GraphicEQ:` line with the 10 points
   (APO interpolates on a logarithmic scale), so that the user can take a Rayao profile to
   Peace.
6. Tests: `config.txt` parser (all the variants of `Filter`, `Preamp`, `GraphicEQ`, comments,
   units with and without a space), computation of biquads and of the curve, conversion to
   10 bands with known cases (a +6 dB PK at 1 kHz with Q 1.41 must give +6 at the 1,000 band
   and less than 1 dB at 310 and 3,000), export and its re-reading, all validated by
   mutation.

### Stage 2: own parametric equalizer (faithful replica)

A chain of Web Audio `BiquadFilterNode`s (up to 31 filters with type, Fc, gain and Q, plus
preamp and balance `GainNode`s) inserted between the audio source and the output. It
requires the audio to pass through a graph of our own: either Webamp's `__customMediaClass`
(an API marked as unstable; version 2.3.1 is pinned and covered with integration tests) or
the own playback engine foreseen in ADR-0005 point 6. With this the UI can truly replicate
Peace: parametric sliders, real-time response curve, lossless per-album profiles and exact
import and export of `config.txt`. It is decided when stage 1 is finished and after
measuring the cost of the own graph.

## Discarded alternatives

- **Writing to APO's `config.txt` from Rayao** to equalize the system per album: it modifies
  another program's installation, requires APO to be installed, affects all of the PC's audio
  and clashes with "non-destructive by default". It could be offered later as a manual
  export, never as automatic writing.
- **Global presets only** (no per-album profile): it does not cover the request.

## Consequences

- New module `src/player/eq/` (model, APO parser, conversion, panel) and Rust commands to
  read and save `eq-profiles.json`, with no new dependencies.
- Webamp's EQ state is read and written through its Redux store, which is an internal API
  (like the Milkdrop toggle): accepted risk with a pinned version.
- Document in the panel, in one sentence, that Rayao equalizes its playback and not the
  system.
