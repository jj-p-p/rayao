# ADR-0012: escritor propio de metadatos FLAC

Estado: aceptada, 2026-11-08.

## Contexto

Corregir un disco exige escribir etiquetas y portada en FLAC ya ripeados y verificados. Esos
archivos son la copia bit-perfect del usuario: un error aquí es el peor posible.

## Decisión

Escritor propio en `src-tauri/src/flac.rs`, sin dependencias, siguiendo "replicar antes que
depender". El formato de los bloques de metadatos es simple y el lector ya existe.

Reglas no negociables:

1. **Los frames de audio no se tocan nunca.** Se copian byte a byte. Antes de reemplazar el
   original se comparan los bytes de audio del temporal contra los del original y, si
   difieren en algo, se aborta.
2. **Escritura atómica.** Temporal en la misma carpeta, `sync_all`, relectura con el lector
   propio y solo entonces `rename` sobre el original. Un corte de luz deja el original
   intacto o el nuevo completo, nunca un archivo a medias. Nunca se escribe en el lugar.
3. **Se preserva todo lo que no se pidió cambiar:** STREAMINFO, SEEKTABLE, CUESHEET,
   APPLICATION, el vendor, y cualquier etiqueta no mencionada (`ACCURATERIP*`, `CTDB*`,
   `LOG`, `ISRC`). Un `ID3v2` inicial, si existe, se conserva. Las imágenes que no son
   portada frontal también.
4. **Solo se reescribe lo que cambió.** La interfaz calcula la diferencia; un `DATE=2011-03-14`
   no se trunca a `2011` porque nadie editó el año.
5. **Portada:** JPEG o PNG reconocidos por su firma, no por la extensión, hasta
   `MAX_PICTURE_BYTES` (12 MiB). Reemplaza solo el bloque de tipo 3.
6. **Límites del formato:** un bloque no puede superar 16 MiB - 1; se rechaza antes de escribir.
7. **Archivos en uso:** reintento con espera ante violación de uso compartido; si persiste,
   el archivo se informa en `failed` y el resto del disco continúa. El temporal se limpia.

La confirmación del usuario es el botón Guardar del diálogo, que muestra lo que va a cambiar.

Si el disco editado está sonando, la interfaz detiene la reproducción antes de guardar: el
tamaño del bloque de metadatos cambia y las lecturas por rango del reproductor quedarían
desfasadas respecto del archivo nuevo.

## Alternativas descartadas

- **`metaflac`:** obliga a llevar un binario externo y escribe en el lugar.
- **TagLib en el motor C#:** el motor se lanza como proceso y no sigue estas garantías.
- **Aprovechar el relleno PADDING para escribir en el lugar:** es más rápido, pero un corte
  durante la escritura corrompe la cabecera. Prima la seguridad.

## Consecuencias

Cada guardado reescribe archivos completos: del orden de segundos para un disco, aceptable
para una acción manual. El relleno se conserva sin cambios en vez de recalcularse.
