# ADR-0002: pnpm y postura anti supply-chain

Estado: aceptada. Fecha: 2026-09-28.

## Contexto

La interfaz de Rayao es React + Vite + TypeScript y trae dependencias npm. El usuario
mantiene una política explícita desde MiniMnst (vault: `10 - Proyectos/MiniMnst/
Decisiones/ADR-0006 - pnpm como gestor de paquetes y postura anti-supply-chain.md`):
solo pnpm, cooldown de publicación y scripts de instalación bloqueados salvo
allowlist, además de vetar toda dependencia antes de instalarla.

## Decisión

Adoptar esa política en Rayao, con dos endurecimientos:

```yaml
# pnpm-workspace.yaml
minimumReleaseAge: 10080   # 7 dias, no 24 horas
allowBuilds:
  esbuild: true            # unico postinstall aceptado (lo usa Vite)
```

- **Vetar antes de instalar.** Toda dependencia nueva (npm, crate, NuGet o binario
  vendorizado) pasa por una revisión de supply chain con informe en
  `docs/seguridad/`, y solo con veredicto favorable se instala.
- **pnpm en este repo, npm endurecido en la máquina.** El gestor del repo es pnpm (`pnpm-lock.yaml`). Desde el 2026-09-28 npm también está configurado de forma segura en `~/.npmrc` (`min-release-age=7`, `ignore-scripts=true`, `save-exact=true`, `audit-level=moderate`, `lockfile-version=3`) y el repo lleva un `.npmrc` con la misma política, para que usar npm por inercia no debilite nada.
- **Lockfile versionado.** `pnpm-lock.yaml`, `Cargo.lock` y `engine/obj/project.assets.json`
  se revisan en cada cambio de dependencias.

## Reconocimiento

El primer `pnpm install` de Rayao se ejecutó antes de crear `pnpm-workspace.yaml`,
sin cooldown y sin vetado previo. Los scripts de instalación no corrieron porque pnpm
11 los bloquea por defecto. La auditoría a posteriori de todo lo descargado ese día
(npm, crates, NuGet y CUETools) está en
`docs/seguridad/auditoria-dependencias-2026-09-28.md`. Tras el informe, el lockfile se
regenera con la política activa.

## Consecuencias

- Adoptar una versión recién publicada tarda al menos siete días, salvo exclusión
  explícita con `minimumReleaseAgeExclude` y justificación.
- Cada `postinstall` nuevo obliga a leerlo antes de aprobarlo en `allowBuilds`.
- Los binarios vendorizados (CUETools) se verifican contra el hash publicado por su
  autor y el hash queda registrado en la auditoría.
