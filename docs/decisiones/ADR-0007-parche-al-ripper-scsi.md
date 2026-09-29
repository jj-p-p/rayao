# ADR-0007: parche al ripper SCSI de CUETools para tolerar errores duros de lectura

Estado: aceptada, 2026-09-29.

## Contexto

El primer ripeo del disco dañado (First Impressions of Earth, esquina saltada) llegó a la
pista 11 de 14 y abortó con:

```
CUETools.Ripper.SCSI.SCSIException: Error reading CD: medium error: UNRECOVERED READ ERROR
```

En `CDDriveReader.FetchSectors` (CUETools 2.2.6) un bloque que el lector rechaza solo se
reintenta sector a sector cuando el sentido SCSI es ASC 0x64 ("illegal mode for this
track"); cualquier otro fallo, incluido el error de medio que produce un disco rayado o
partido, lanza una excepción que sube por `CUESheet.Go()` y termina el ripeo completo.
Es el caso de uso central de Rayao, así que no es aceptable.

## Decisión

Compilar nuestra propia build de `CUETools.Ripper.SCSI` a partir de las fuentes del tag
`v2.2.6` (misma versión que los binarios vendorizados) con un parche mínimo, y reemplazar
la DLL en `vendor/cuetools/plugins/`. Fuentes y parche en `vendor/cuetools-src/`:

- `CUETools.Ripper.SCSI/SCSIDrive.cs` (parcheado), `Resource1.*` y
  `Rayao.Ripper.SCSI.csproj` (proyecto SDK que compila contra las DLL vendorizadas).
- `rayao-ripper.patch`: diff unificado contra el original, para revisión y para rehacer
  el parche sobre una versión futura.

Qué hace el parche:

1. Cualquier bloque rechazado por el lector se relee sector a sector, no solo ante ASC 0x64.
2. Un sector que el lector no puede entregar se marca como sospechoso (todos sus bytes con
   indicador C2), en vez de lanzar. Las pasadas de corrección de CUETools lo reintentan
   hasta el límite habitual y, si nunca se lee, queda en `FailedSectors` y el resultado lo
   informa como sector fallido (y CTDB puede repararlo).
3. Un sector que el lector rechazó dos veces (`HardFailLimit`) no se vuelve a pedir: los
   reintentos internos del hardware ante un error de medio tardan segundos por sector, y
   sin este límite un borde dañado podía costar horas. El bloque que lo contiene se lee
   sector a sector saltando los conocidos.

## Alternativas descartadas

- Envolver `ICDRipper` desde fuera y saltar el bloque completo tras la excepción: pierde
  hasta 2 400 sectores (32 s de audio) por cada sector malo, sin marcarlos.
- Reimplementar el ripper en Rust: es el camino a largo plazo, no la respuesta a un disco
  que hay que ripear esta semana.

## Consecuencias

- Obligaciones GPL cumplidas: la fuente modificada y el parche viajan en el repositorio.
- La build se hace con `pnpm engine` (compila primero el ripper y luego el motor). El
  `RestorePackagesWithLockFile` deja constancia de que no se restaura ningún paquete.
- Verificación: solo con hardware y un disco dañado (`docs/03-verificacion-manual.md`,
  sección 7). Un ripeo de un disco sano no debe cambiar en nada.
- Riesgo: si una versión futura de CUETools cambia `FetchSectors`, el parche debe
  rehacerse a mano; el diff es de 107 líneas.
