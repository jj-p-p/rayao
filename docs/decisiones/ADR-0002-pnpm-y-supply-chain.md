# ADR-0002: pnpm and anti-supply-chain posture

Status: accepted. Date: 2026-09-28.

## Context

Rayao's interface is React + Vite + TypeScript and brings npm dependencies. The user has
kept an explicit policy since MiniMnst (vault: `10 - Proyectos/MiniMnst/
Decisiones/ADR-0006 - pnpm como gestor de paquetes y postura anti-supply-chain.md`):
pnpm only, publication cooldown and install scripts blocked except for an allowlist, in
addition to vetting every dependency before installing it.

## Decision

Adopt that policy in Rayao, with two hardenings:

```yaml
# pnpm-workspace.yaml
minimumReleaseAge: 10080   # 7 days, not 24 hours
allowBuilds: {}            # no install script approved; Vite 8 uses rolldown, not esbuild
```

- **Vet before installing.** Every new dependency (npm, crate, NuGet or vendored binary)
  goes through a supply-chain review with a report in `docs/seguridad/`, and is installed
  only with a favorable verdict.
- **pnpm in this repo, hardened npm on the machine.** The repo's manager is pnpm
  (`pnpm-lock.yaml`). Since 2026-09-28 npm is also configured securely in `~/.npmrc`
  (`min-release-age=7`, `ignore-scripts=true`, `save-exact=true`, `audit-level=moderate`,
  `lockfile-version=3`) and the repo carries an `.npmrc` with the same policy, so that using
  npm out of habit does not weaken anything.
- **Versioned lockfile.** `pnpm-lock.yaml`, `Cargo.lock` and
  `engine/obj/project.assets.json` are reviewed on every dependency change.

## Acknowledgment

Rayao's first `pnpm install` was run before creating `pnpm-workspace.yaml`, without
cooldown and without prior vetting. The install scripts did not run because pnpm 11 blocks
them by default. The after-the-fact audit of everything downloaded that day (npm, crates,
NuGet and CUETools) is in `docs/seguridad/auditoria-dependencias-2026-09-28.md`. After the
report, the lockfile is regenerated with the policy active.

## Rust: equivalent cooldown for Cargo

Cargo has no `minimumReleaseAge`. The policy is applied with `scripts/cargo-cooldown.py`:
it reads `src-tauri/Cargo.lock`, queries crates.io for the publication date of each locked
version and, with `--apply`, lowers each crate that is less than 7 days old to its newest
compatible version that does comply (`cargo update -p ... --precise`), repeating until the
lock is clean. It is run on every `Cargo.lock` change and before every release. No lock from
another project is taken as a reference: resolution starts from scratch
(`cargo generate-lockfile`) and the policy decides.

## Consequences

- Adopting a freshly published version takes at least seven days, except for an explicit
  exclusion with `minimumReleaseAgeExclude` and a justification.
- Every new `postinstall` requires reading it before approving it in `allowBuilds`.
- Vendored binaries (CUETools) are verified against the hash published by their author and
  the hash is recorded in the audit.
