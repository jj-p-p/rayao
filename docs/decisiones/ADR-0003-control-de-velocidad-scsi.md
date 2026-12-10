# ADR-0003: SCSI read speed control

Status: accepted. Date: 2026-09-28.

## Context

A CD with a crack or a chipped corner can shatter inside the drive when spinning at the
maximum speed (40x or more). That destroys the disc and often the drive. A heavily
scratched disc also reads better slowly, because the hardware's error correction has more
margin.

CUETools' SCSI ripper has the `SetCdSpeed` call commented out in its code: it does not limit
the speed, and the CUERipper graphical application does not expose it either.

## Decision

Rayao sends the MMC command SET CD SPEED (0xBB) on its own, using the `Bwg.Scsi` library that
ships with CUETools, **before** the ripper opens the drive. The speed is expressed in KB/s
(1x = 176 KB/s). The default value is **8x**; the interface offers 4x, 8x, 16x, 24x and
maximum.

The setting persists in the drive until the disc is changed or the drive is restarted; since
CUETools' ripper does not modify it, it holds for the whole rip.

## Reasons

- It is the only real control point over the physical risk; it cannot be delegated to the
  user pressing a button in time.
- The command is standard MMC and every drive of the last two decades understands it. If a
  drive rejects it, the `speed` event reports it and the rip continues.
- At 8x a full CD takes around ten minutes in secure mode, an acceptable cost compared with
  losing the disc.

## Consequences

- Ripping is slower than in other applications by default; the interface explains why and
  allows raising it.
- Some drives ignore the requested speed in CLV and apply the closest one they support. The
  `read.speed` event shows the effective speed.
- The call opens and closes the drive one extra time before ripping; the cost is under one
  second.
