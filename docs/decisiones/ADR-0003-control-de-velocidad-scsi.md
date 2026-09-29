# ADR-0003: control de velocidad de lectura por SCSI

Estado: aceptada. Fecha: 2026-09-28.

## Contexto

Un CD con una grieta o una esquina saltada puede fragmentarse dentro de la lectora
al girar a la velocidad máxima (40x o más). Eso destruye el disco y con frecuencia la
unidad. Un disco muy rayado también lee mejor despacio, porque la corrección de
errores del hardware tiene más margen.

El ripper SCSI de CUETools tiene la llamada `SetCdSpeed` comentada en su código: no
limita la velocidad, y la aplicación gráfica CUERipper tampoco lo expone.

## Decisión

Rayao envía el comando MMC SET CD SPEED (0xBB) por su cuenta, usando la librería
`Bwg.Scsi` que viene con CUETools, **antes** de que el ripper abra la unidad. La
velocidad se expresa en KB/s (1x = 176 KB/s). El valor por defecto es **8x**; la
interfaz ofrece 4x, 8x, 16x, 24x y máximo.

El ajuste persiste en la unidad hasta que se cambia el disco o se reinicia la
lectora; como el ripper de CUETools no lo modifica, se mantiene durante todo el
ripeo.

## Razones

- Es el único punto de control real sobre el riesgo físico; no se puede delegar al
  usuario apretar un botón a tiempo.
- El comando es estándar MMC y lo entienden todas las lectoras de las últimas dos
  décadas. Si una unidad lo rechaza, el evento `speed` lo informa y el ripeo sigue.
- Con 8x un CD completo tarda alrededor de diez minutos en modo seguro, un costo
  aceptable frente a perder el disco.

## Consecuencias

- El ripeo es más lento que en otras aplicaciones por defecto; la interfaz explica por
  qué y permite subirlo.
- Algunas lectoras ignoran la velocidad pedida en CLV y aplican la más cercana que
  soportan. El evento `read.speed` muestra la velocidad efectiva.
- La llamada abre y cierra la unidad una vez extra antes del ripeo; el costo es
  inferior a un segundo.
