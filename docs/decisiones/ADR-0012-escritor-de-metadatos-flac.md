# ADR-0012: own FLAC metadata writer

Status: accepted, 2026-11-08.

## Context

Fixing a disc requires writing tags and cover art to FLAC files that were already ripped and
verified. Those files are the user's bit-perfect copy: an error here is the worst possible
one.

## Decision

Own writer in `src-tauri/src/flac.rs`, with no dependencies, following "replicate before
depending". The format of the metadata blocks is simple and the reader already exists.

Non-negotiable rules:

1. **The audio frames are never touched.** They are copied byte by byte. Before replacing the
   original, the audio bytes of the temporary file are compared against those of the original
   and, if they differ in anything, it aborts.
2. **Atomic writing.** Temporary file in the same folder, `sync_all`, re-reading with the own
   reader and only then `rename` over the original. A power cut leaves the original intact or
   the new one complete, never a half-written file. Nothing is ever written in place.
3. **Everything that was not asked to change is preserved:** STREAMINFO, SEEKTABLE, CUESHEET,
   APPLICATION, the vendor, and any tag not mentioned (`ACCURATERIP*`, `CTDB*`, `LOG`,
   `ISRC`). A leading `ID3v2`, if present, is kept. Pictures that are not the front cover
   too.
4. **Only what changed is rewritten.** The interface computes the difference; a
   `DATE=2011-03-14` is not truncated to `2011` because nobody edited the year.
5. **Cover:** JPEG or PNG recognized by their signature, not by the extension, up to
   `MAX_PICTURE_BYTES` (12 MiB). It replaces only the type 3 block.
6. **Format limits:** a block cannot exceed 16 MiB - 1; it is rejected before writing.
7. **Files in use:** retry with a wait on a sharing violation; if it persists, the file is
   reported in `failed` and the rest of the disc continues. The temporary file is cleaned up.

The user's confirmation is the dialog's Save button ("Guardar"), which shows what is going to
change.

If the edited disc is playing, the interface stops playback before saving: the size of the
metadata block changes and the player's range reads would be out of step with the new file.

## Discarded alternatives

- **`metaflac`:** forces carrying an external binary and writes in place.
- **TagLib in the C# engine:** the engine is launched as a process and does not follow these
  guarantees.
- **Using PADDING to write in place:** it is faster, but a cut during writing corrupts the
  header. Safety takes priority.

## Consequences

Each save rewrites whole files: on the order of seconds for a disc, acceptable for a manual
action. The padding is kept unchanged instead of being recomputed.
