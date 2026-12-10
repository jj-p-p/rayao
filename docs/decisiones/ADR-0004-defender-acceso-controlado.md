# ADR-0004: Defender block due to controlled folder access

Status: accepted. Date: 2026-09-28.

## Context

With Microsoft Defender's "Controlled folder access" (ransomware protection) active, both
`RayaoEngine.exe` and the original `CUETools.Ripper.Console.exe` fail to open the drive with
`Error querying drive: IoctlFailed`. That feature blocks untrusted applications from direct
access to disk devices through IOCTL, which is exactly what SCSI ripping needs. Windows
shows a notice: "Se bloquearon los cambios no autorizados" (Unauthorized changes were
blocked).

During development, Claude Code refused to run the command that authorizes the executable,
because it is a weakening of security. That refusal is correct: the application must not
alter the system's security configuration on its own.

## Options

1. **Guide the user.** Detect the symptom and show the exact command for them to run in a
   PowerShell with administrator permissions:

   ```powershell
   Add-MpPreference -ControlledFolderAccessAllowedApplications "C:\path\to\RayaoEngine.exe"
   ```

2. **Have the installer do it**, with an optional checkbox, explanatory text and explicit
   consent, taking advantage of the fact that NSIS already runs elevated.
3. **Request elevation from the app** on first start. Discarded: a ripping app must not ask
   for administrator permissions.

## Decision

- **First start with diagnosis.** Rayao runs `drives`; if the engine answers `IoctlFailed`,
  it shows a screen that explains the block, offers to copy the command with the engine's
  real path and a button to retry.
- **The installer only offers it.** An optional step, unchecked by default, that explains
  what it does and why. Without the checkbox, it does not touch Defender.
- The app never disables controlled folder access; it only authorizes its own executable,
  and only with the user's action.

## Consequences

- A user with Defender in its default configuration (controlled access off) sees none of
  this.
- Every update that changes the engine's path requires repeating the authorization; that is
  why the engine is installed in a stable path inside `resources/engine`.
- The path shown in the guide must be the real path of the executable on that machine
  (`engine_info.engine_path`), never a fixed one.
