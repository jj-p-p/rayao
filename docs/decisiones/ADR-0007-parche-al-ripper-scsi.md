# ADR-0007: patch to CUETools' SCSI ripper to tolerate hard read errors

Status: accepted, 2026-09-29.

## Context

The first rip of the damaged disc (First Impressions of Earth, chipped corner) reached
track 11 of 14 and aborted with:

```
CUETools.Ripper.SCSI.SCSIException: Error reading CD: medium error: UNRECOVERED READ ERROR
```

In `CDDriveReader.FetchSectors` (CUETools 2.2.6) a block that the reader rejects is retried
sector by sector only when the SCSI sense is ASC 0x64 ("illegal mode for this track"); any
other failure, including the medium error produced by a scratched or cracked disc, throws an
exception that goes up through `CUESheet.Go()` and ends the whole rip. This is Rayao's
central use case, so it is not acceptable.

## Decision

Compile our own build of `CUETools.Ripper.SCSI` from the sources of the `v2.2.6` tag (the
same version as the vendored binaries) with a minimal patch, and replace the DLL in
`vendor/cuetools/plugins/`. Sources and patch in `vendor/cuetools-src/`:

- `CUETools.Ripper.SCSI/SCSIDrive.cs` (patched), `Resource1.*` and
  `Rayao.Ripper.SCSI.csproj` (SDK project that compiles against the vendored DLLs).
- `rayao-ripper.patch`: unified diff against the original, for review and for redoing the
  patch on a future version.

What the patch does:

1. Any block rejected by the reader is re-read sector by sector, not only on ASC 0x64.
2. A sector that the reader cannot deliver is marked as suspect (all its bytes with the C2
   flag), instead of throwing. CUETools' correction passes retry it up to the usual limit
   and, if it is never read, it ends up in `FailedSectors` and the result reports it as a
   failed sector (and CTDB can repair it).
3. A sector that the reader rejected twice (`HardFailLimit`) is not requested again: the
   hardware's internal retries on a medium error take seconds per sector, and without this
   limit a damaged edge could cost hours. The block that contains it is read sector by
   sector skipping the known ones.

## Discarded alternatives

- Wrapping `ICDRipper` from the outside and skipping the whole block after the exception:
  it loses up to 2,400 sectors (32 s of audio) for each bad sector, without marking them.
- Reimplementing the ripper in Rust: it is the long-term path, not the answer to a disc that
  has to be ripped this week.

## Consequences

- GPL obligations met: the modified source and the patch travel in the repository.
- The build is done with `pnpm engine` (it compiles the ripper first and then the engine).
  `RestorePackagesWithLockFile` records that no package is restored.
- Verification: only with hardware and a damaged disc (`docs/03-verificacion-manual.md`,
  section 7). A rip of a healthy disc must not change at all.
- Risk: if a future CUETools version changes `FetchSectors`, the patch must be redone by
  hand; the diff is 107 lines.
