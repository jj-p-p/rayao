# ADR-0001: CUETools as the engine, in a .NET sidecar

Status: accepted. Date: 2026-09-28.

## Context

The user's global guideline is "replicate before depending": a feature is implemented in
Rust unless replicating it is disproportionate, and any large dependency or sidecar from
another runtime is an exception that is justified in writing.

Rayao needs secure ripping over SCSI, drive offset detection, checksums and AccurateRip
lookup, lookup and repair with CUETools DB (Reed-Solomon parity), gap detection, FLAC
encoding with tags and cue and log generation.

## Decision

Use the CUETools 2.2.6 libraries as the engine, inside a sidecar process of our own in C#
(.NET Framework 4.7.2) with a JSON text protocol toward the Tauri shell. The DLLs are
vendored unmodified in `vendor/cuetools/`.

## Reasons

- **Maturity.** CUETools has been ripping over SCSI on Windows for more than fifteen years,
  with C2 handling, retries, drive cache handling and per-model read commands.
- **Reference implementation.** CTDB and its repair are the work of the same author; there
  is no other complete client implementation.
- **AccurateRip.** Only approved applications can submit results. Using the CUETools
  libraries inherits that approval.
- **Explicit request.** The user asked to "use that other existing thing as a library"
  (translated from Spanish) in order to have an app with a good interface, not to rewrite
  the ripping.
- **Cost.** Reimplementing in Rust takes weeks (SCSI reading on Windows, offsets, CTDB's
  Reed-Solomon) and each iteration requires hardware and damaged discs to test. There is a
  physical disc waiting today.

## Alternatives considered

| Alternative | Why not |
|---|---|
| Native Rust with libcdio and cdparanoia | Immature Windows support, no CTDB, no AccurateRip approval, weeks of work. |
| whipper (Python) as a sidecar | Linux and macOS only, no CTDB repair. |
| Exact Audio Copy with the CTDB plugin | No API; a GUI would have to be automated. |
| CUETools.Ripper.Console as is | WAV image only, no FLAC, no repair, no speed control. |

## Consequences

- Rayao works only on Windows and requires .NET Framework 4.7.2 or later, which Windows 10
  (1803+) and 11 ship installed.
- CUETools is GPL-2.0-or-later (see `vendor/cuetools/License.txt`). RayaoEngine links its
  DLLs directly, so it is a derivative work: Rayao is published under GPL-3.0 (`LICENSE` in
  the root), compatible with "GPL v2 or later". The CUETools code is not modified. The
  vendor was trimmed to the set that Rayao uses (SCSI ripper, Bwg.*, Flake and the managed
  DLLs of the core); MAC_SDK and Unrar were left out, whose licenses are not free, and all
  the native code. Detail in `docs/seguridad/auditoria-dependencias-2026-09-28.md`, section
  5.
- The engine is a separate process: isolated, killable and testable from the console.
- Gradual migration path to Rust, if one day the sidecar is to be removed:
  1. checksums and AccurateRip lookup (simple protocol, one day of work);
  2. CTDB lookup and verification;
  3. secure SCSI reading;
  4. CTDB's Reed-Solomon repair, the last piece and the most costly.
