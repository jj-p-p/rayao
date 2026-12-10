# ADR-0014: split images into tracks and remove the single-image output

Status: accepted, 2026-11-08.

## Context

The user has an R.E.M. disc in a single file and wants to split it. They also asked to remove
the option: "it is confusing and I do not know what use it can have" (translated from
Spanish).

Splitting FLAC is not cutting bytes: the track boundaries do not coincide with the frames, so
the audio has to be decoded and re-encoded. The result is lossless, but the file changes.

## Decision

1. **The C# engine splits** (`RayaoEngine split`), because CUETools already converts image
   plus `.cue` into tracks with appended gaps, with the same codecs as ripping. Writing a FLAC
   decoder and encoder in Rust is not justified when the engine exists.
2. **Identity test:** the PCM MD5 of the image must match that of the new tracks
   concatenated. Without that equality nothing is replaced.
3. **Non-destructive:** the original image is not deleted. It is moved to
   `original (imagen completa)` (original (full image)), which the library ignores. The user
   removes it whenever they want.
4. **Truncated image:** the engine refuses. Splitting it would produce false or cut-off
   tracks without warning. The interface offers to set it aside in `original (con errores)`
   (original (with errors)).
5. **Ripping:** the option disappears from Options ("Opciones") and from Settings
   ("Ajustes"). A saved `style: "image"` goes back to `tracks` when the settings are read.
6. **The engine still reads images:** `repair` and `verify` keep that path for the rips that
   already exist, such as the R.E.M. one before splitting it.

## Discarded alternatives

- **Playing the image using the `.cue`, without splitting:** the player and the library work
  per file, and it is not what the user asked for.
- **Stream copy by frames:** the boundaries do not coincide, so it cuts samples.

## Consequences

Splitting takes double the space until the user deletes the `original` folder. The new
tracks carry tags from the `.cue`; the image's `ACCURATERIP*` signatures are not copied, and
are regenerated with a verification if the user asks for it.
