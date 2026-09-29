# Rayao: plan de implementación

Convenciones: "principal" es la sesión que coordina; "subagente" es un fork con
contexto que ejecuta una pista sin tocar las otras. Una tarea está lista solo cuando
cumple su criterio y fue revisada.

## Fase 0: cimientos (hecha, 2026-09-28)

| Tarea | Responsable | Listo cuando |
|---|---|---|
| Estudio de la API de CUETools (CUESheet, ripper SCSI, CTDB, AccurateRip) | principal | Flujo de rip y repair mapeados al código fuente. |
| Motor C# compilando contra las DLL vendorizadas | principal | `dotnet build` sin errores; `drives` y `lookup` responden. |
| Shell Rust con comandos y streaming de eventos | principal | `cargo build` sin errores. |
| Esqueleto frontend (Vite, tipos del protocolo, ajustes) | principal | `pnpm build` sin errores. |

## Fase 1: pistas paralelas (hecha, 2026-09-28)

Las tres pistas son independientes: ninguna modifica archivos de otra. Resultado: informe
de auditoría con decisiones aplicadas (vendor recortado, lockfiles regenerados bajo
cooldown, licencias corregidas), documentación y ADRs en `docs/` y el vault, interfaz
completa con 22 pruebas. Cierre de fase: `scripts/mutation-check.sh` con 24 mutaciones
detectadas de 24 en Rust, C# y TypeScript; `scripts/cargo-cooldown.py` aplicado.

### Pista A: auditoría de dependencias

| Tarea | Responsable | Depende de | Listo cuando |
|---|---|---|---|
| Inventario de lo descargado (pnpm-lock, Cargo.lock, NuGet, CUETools) | subagente A | nada | Tabla completa con versión y origen. |
| Veredicto por paquete nuevo respecto a OptiToggle | subagente A | inventario | Informe en `docs/seguridad/auditoria-dependencias-2026-09-28.md`. |
| Reinstalación bajo `pnpm-workspace.yaml` con cooldown | principal | informe | Lockfile regenerado con la política activa. |

### Pista B: documentación y decisiones

| Tarea | Responsable | Depende de | Listo cuando |
|---|---|---|---|
| Visión, arquitectura, plan, verificación manual | subagente B | nada | Archivos en `docs/`. |
| ADR-0001 a ADR-0004 | subagente B | nada | En `docs/decisiones/`. |
| README y espejo en el vault | subagente B | docs | MOC de Rayao enlazado en el vault. |

### Pista C: interfaz

| Tarea | Responsable | Depende de | Listo cuando |
|---|---|---|---|
| Componente `Icon` (SVG, sin emojis) y tema | subagente C | `settings.ts` | Iconos usados por todas las pantallas. |
| Pantalla de disco: carátula, metadatos editables, releases, pistas | subagente C | `engine.ts` | Edita y envía `RipRequest` válido. |
| Panel de ripeo: progreso, pasadas, errores, velocidad, pistas | subagente C | eventos `read` y `progress` | Refleja todos los eventos sin perder ninguno. |
| Resultado: estado por pista, reparación, log, abrir carpeta | subagente C | evento `done` | Muestra `canRepair` y `repaired` correctamente. |
| Ajustes persistentes con todas las opciones del motor | subagente C | `settings.ts` | Round-trip con `save_settings`/`load_settings`. |
| Pantalla de bloqueo por Defender | subagente C | `isDeviceBlocked` | Muestra el comando exacto y reintenta. |

## Fase 2: validación con hardware real

Requiere que el usuario autorice `RayaoEngine.exe` en el acceso controlado a carpetas
de Defender (ADR-0004). Checklist detallado en `docs/03-verificacion-manual.md`.

| Tarea | Responsable | Depende de | Listo cuando |
|---|---|---|---|
| `drives` detecta la unidad I: con disco (hecho 2026-09-28: hp HLDS GUD1N, offset +6, 14 pistas) | principal | Defender | JSON con `hasAudio: true` y offset conocido. |
| `lookup` devuelve releases y estado de las bases | principal | drives | Artista, álbum y pistas correctos; AR y CTDB con total mayor que 0. |
| Rip en modo seguro a 8x | principal | lookup | FLAC por pista, cue, log; `done` con confianzas. |
| Verificación AR/CTDB | principal | rip | Todas las pistas con confianza mayor que 0 o sectores fallidos reportados. |
| Reparación si hay sectores fallidos | principal | rip | `repaired: true` y AccurateRip coincide tras reparar. |
| Corrección de bugs encontrados | principal y subagentes | todo lo anterior | Checklist aprobado de punta a punta. |

## Fase 3: pulido de producto

| Tarea | Responsable | Depende de | Listo cuando |
|---|---|---|---|
| Primer arranque: diagnóstico del motor y de Defender con guía | subagente | Fase 2 | Un usuario nuevo llega a ripear sin leer documentación. |
| Historial de rips (carpeta, fecha, estado, reabrir log) | subagente | done | Persistido junto a settings. |
| Tema claro y oscuro, color de acento | subagente | settings | Cambia en vivo sin recargar. |
| Pruebas Rust: parseo del protocolo y `run_oneshot` | subagente | lib.rs | `cargo test` verde. |
| Pruebas C#: `EscapeTemplate`, DTOs, control por stdin | subagente | engine | Proyecto de pruebas con `dotnet test` verde. |
| Pruebas TS: reductores de estado de ripeo | subagente | UI | `vitest` verde. |
| Revisión de código completa | principal | todo | Hallazgos resueltos o documentados. |

## Fase 4: empaquetado

| Tarea | Responsable | Depende de | Listo cuando |
|---|---|---|---|
| NSIS con `engine/` en resources | principal | Fase 3 | Instalador funcional en un Windows limpio. |
| README de instalación | subagente | instalador | Requisitos y pasos verificados. |
| Paso opcional de Defender en el instalador | principal | ADR-0004 | Con consentimiento explícito y explicación. |

## Riesgos

| Riesgo | Impacto | Mitigación |
|---|---|---|
| Disco partido gira a alta velocidad y se rompe dentro de la lectora | Pérdida del disco y de la unidad | Velocidad forzada a 8x por defecto, aviso en la UI, 4x disponible. |
| Disco de nicho sin entrada en AccurateRip ni CTDB | No hay contra qué verificar ni reparar | Modo seguro con reintentos, Test & Copy, mostrar claramente "sin referencia", enviar a CTDB al terminar. |
| AccurateRip solo acepta envíos de aplicaciones aprobadas | Rayao no alimenta AccurateRip por sí mismo | Se hereda la aprobación de CUETools vía sus librerías; el envío a CTDB sí es abierto. |
| Licencia GPL v3 de CUETools | Obliga a distribuir Rayao bajo GPL compatible | Rayao se publica bajo GPL v3; el código de CUETools no se modifica. |
| Defender bloquea el acceso SCSI | La app no funciona de fábrica | Diagnóstico y guía en el primer arranque; paso opcional en el instalador. |
| .NET Framework 4.7.2 ausente | El motor no arranca | Presente en Windows 10 1803+ y 11; el instalador lo verifica. |
