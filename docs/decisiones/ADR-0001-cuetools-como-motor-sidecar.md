# ADR-0001: CUETools como motor, en un sidecar .NET

Estado: aceptada. Fecha: 2026-09-28.

## Contexto

El lineamiento global del usuario es "replicar antes que depender": una funcionalidad
se implementa en Rust salvo que replicarla sea desproporcionado, y toda dependencia
grande o sidecar de otro runtime es una excepción que se justifica por escrito.

Rayao necesita ripeo seguro por SCSI, detección de offset de lectora, checksums y
consulta de AccurateRip, consulta y reparación con CUETools DB (paridad Reed-Solomon),
detección de gaps, codificación FLAC con tags y generación de cue y log.

## Decisión

Usar las librerías de CUETools 2.2.6 como motor, dentro de un proceso sidecar propio
en C# (.NET Framework 4.7.2) con un protocolo JSON de texto hacia el shell Tauri.
Las DLL se vendorizan sin modificar en `vendor/cuetools/`.

## Razones

- **Madurez.** CUETools lleva más de quince años ripeando por SCSI en Windows, con
  manejo de C2, reintentos, caché de la lectora y comandos de lectura por modelo.
- **Implementación de referencia.** CTDB y su reparación son obra del mismo autor; no
  existe otra implementación cliente completa.
- **AccurateRip.** Solo aplicaciones aprobadas pueden enviar resultados. Usar las
  librerías de CUETools hereda esa aprobación.
- **Pedido explícito.** El usuario pidió "usar eso otro ya existente como librería"
  para tener una app con buena interfaz, no reescribir el ripeo.
- **Costo.** Reimplementar en Rust son semanas (lectura SCSI en Windows, offsets,
  Reed-Solomon de CTDB) y cada iteración exige hardware y discos dañados para probar.
  Hay un disco físico esperando hoy.

## Alternativas consideradas

| Alternativa | Por qué no |
|---|---|
| Rust nativo con libcdio y cdparanoia | Soporte Windows inmaduro, sin CTDB, sin aprobación AccurateRip, semanas de trabajo. |
| whipper (Python) como sidecar | Solo Linux y macOS, sin reparación CTDB. |
| Exact Audio Copy con plugin CTDB | Sin API; habría que automatizar una GUI. |
| CUETools.Ripper.Console tal cual | Solo WAV en imagen, sin FLAC, sin reparación, sin control de velocidad. |

## Consecuencias

- Rayao funciona solo en Windows y requiere .NET Framework 4.7.2 o superior, que
  Windows 10 (1803+) y 11 traen instalado.
- CUETools es GPL-2.0-or-later (ver `vendor/cuetools/License.txt`). RayaoEngine enlaza
  sus DLL directamente, así que es un trabajo derivado: Rayao se publica bajo GPL-3.0
  (`LICENSE` en la raíz), compatible con "GPL v2 o posterior". El código de CUETools no
  se modifica. El vendor se recortó al conjunto que Rayao usa (ripper SCSI, Bwg.*, Flake
  y las DLL administradas del núcleo); quedaron fuera MAC_SDK y Unrar, cuyas licencias no
  son libres, y todo el código nativo. Detalle en
  `docs/seguridad/auditoria-dependencias-2026-09-28.md`, sección 5.
- El motor es un proceso aparte: aislado, matable y probable desde consola.
- Camino de migración gradual a Rust, si algún día se quiere eliminar el sidecar:
  1. checksums y consulta de AccurateRip (protocolo simple, un día de trabajo);
  2. consulta y verificación de CTDB;
  3. lectura SCSI segura;
  4. reparación Reed-Solomon de CTDB, la última pieza y la más costosa.
