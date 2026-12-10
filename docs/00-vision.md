# Rayao: vision

## What it is

Rayao is a Windows desktop application that copies audio CDs to the PC in bit-perfect
quality. It reads the disc in secure mode, compares the result against two collaborative
databases (AccurateRip and CUETools DB) and, when the disc has damaged sectors,
reconstructs the correct version using the parity data that other users have already
uploaded.

The name comes from "rayado" (Spanish for "scratched"): the app exists to rescue scratched
discs.

## Who it is for

For anyone with a physical CD collection who wants a faithful digital copy, in particular
old, scratched or physically damaged discs. The case that started the project is a CD with
a chipped corner after a fall (First Impressions of Earth, The Strokes).

## The problem

- A CD drive corrects errors on its own and, when it cannot, interpolates or hands over
  garbage without warning. Scratches, fingerprints and cracks produce files that sound fine
  on the surface but are not an exact copy of the disc.
- Ripping in "secure" mode (reading each block several times, using the drive's C2
  pointers, correcting the drive's offset) reduces the problem but does not eliminate it: an
  unreadable sector is still unreadable.
- **AccurateRip** stores per-track checksums submitted by thousands of users. It lets you
  know whether your copy matches everyone else's. It only verifies.
- **CUETools DB (CTDB)** additionally stores a recovery record (Reed-Solomon parity). If
  your copy differs in a few sectors and the disc is in the database, it reconstructs the
  exact version. It verifies and repairs.
- Niche discs may not be in any database. There the only defense is secure mode with
  retries, and uploading your result for the next person who has that disc.

## Product principles

1. **Bit-perfect or a clear warning.** A copy that does not match the databases or has
   failed sectors is never presented as good. The status of each track is always shown.
2. **Non-destructive.** A rip is never deleted or overwritten. When a repair replaces
   files, the originals are kept in a subfolder.
3. **Local first.** The audio never leaves the PC. Only checksums are sent to the
   databases, and only if the user allows it.
4. **Everything configurable.** Folder and naming templates, format, compression level,
   read mode, speed, Test & Copy, automatic repair, submission to CTDB, eject when done,
   cover art, log. With defaults designed for a damaged disc.
5. **Lightweight.** Small installer, instant startup, no heavy component libraries in the
   interface.

## What Rayao is not

- It is not a general-purpose music player. Its Listen mode plays the FLAC files it rips
  (see [`04-reproductor.md`](04-reproductor.md)), but it does not try to replace a full
  media player.
- It is not a general format converter or a library manager.
- It does not replace the drive: a disc whose crack reaches the data area may be
  unrecoverable, and spinning it at high speed is dangerous. Rayao lowers the speed and
  warns, but it does not work miracles.
