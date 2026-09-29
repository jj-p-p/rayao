# ADR-0006: proveedores de letras y privacidad

Estado: aceptada, 2026-09-29, con Musixmatch fuera de la v1. El vetado confirmó que sus
términos no comerciales exigen crédito enlazado "powered by Musixmatch" y la inclusión de un
script o píxel de tracking de terceros con cada letra, incompatible con `script-src 'self'` y
con el principio local primero; además el plan gratuito parece limitado al 30 % de cada letra
y sin sincronizadas (no verificado). Orden vigente: letras incrustadas en el FLAC, luego LRCLIB
(gratuito, abierto, entrega LRC sincronizado, cabecera `Lrclib-Client`, 300 ms entre llamadas,
respetar `Retry-After`), caché local. Musixmatch solo podría entrar después, desactivado por
defecto y con la clave del propio usuario, si él acepta esas condiciones.

## Contexto

El usuario pidió un "lector de letras potenciado con Musixmatch". Musixmatch tiene el
catálogo más grande y letras sincronizadas, pero su API es comercial: el acceso
depende de términos que pueden restringir el uso en aplicaciones de escritorio, exigir
atribución o limitar el número de consultas. Además, Rayao es local primero: cualquier
consulta a un servicio externo debe ser explícita, mínima y desactivable.

Fuentes posibles, de la más local a la menos:

1. **Letras incrustadas** en los tags del FLAC (`LYRICS`, `UNSYNCEDLYRICS`, y `LRC`
   sincronizado si existe). No sale nada del PC.
2. **LRCLIB**: base de datos abierta de letras, con versiones sincronizadas en formato
   LRC, API pública sin clave, pensada para reproductores locales.
3. **Musixmatch**: API comercial con clave; catálogo amplio y sincronización.

## Decisión propuesta

- Orden de resolución: incrustadas, luego LRCLIB, luego Musixmatch. La primera fuente
  con resultado se usa; el usuario puede forzar otra desde el panel de letras.
- LRCLIB viene **desactivado por defecto** y se activa con un interruptor que explica
  qué datos se envían. Musixmatch viene desactivado, requiere la **API key del propio
  usuario** y muestra el aviso de términos antes de activarse. Rayao no incluye ninguna
  clave propia.
- Datos que salen del PC por consulta: artista, título, álbum y duración en segundos.
  Nunca la ruta del archivo, huellas de audio, identificadores del equipo ni del usuario.
- Caché local: las letras obtenidas se guardan en `app_local_data/lyrics/<hash>.json`
  con la fuente y la fecha, para no repetir consultas. Opcionalmente, si el usuario lo
  activa, se escribe un `.lrc` junto al FLAC con el mismo nombre de la pista.
- **Nunca se incrustan letras de terceros en el FLAC de forma automática.** Solo con
  una acción explícita del usuario por pista o por álbum, y siempre dejando constancia
  de la fuente en un tag (`LYRICS_SOURCE`).
- Sin red o con el proveedor desactivado, el panel muestra solo las incrustadas o
  "sin letras", sin errores ruidosos.

## Términos de Musixmatch (pendiente)

Antes de implementar el proveedor se verifica en el vetado:

- Si la API permite uso no comercial en una aplicación de escritorio con clave
  personal, y bajo qué plan.
- Qué atribución exige (texto, enlace) y dónde debe mostrarse.
- Límites de consultas por día y si las letras pueden almacenarse en caché local.
- Si las letras completas están disponibles o solo un porcentaje (algunos planes
  entregan letras truncadas).

Si los términos no permiten el uso previsto, Musixmatch queda fuera de v1 y se
documenta aquí; LRCLIB pasa a ser el único proveedor en línea.

## Alternativas

1. **Solo letras incrustadas.** Cero red, pero casi ningún FLAC ripeado las trae.
2. **Scraping de sitios de letras.** Descartado: frágil, sin licencia, contrario a la
   postura de seguridad.
3. **Genius u otras API.** Sin letras sincronizadas o con términos igual de
   restrictivos; se pueden evaluar después como proveedores adicionales con el mismo
   contrato `LyricsProvider`.

## Consecuencias

- El módulo Lyrics define un contrato único (`LyricsProvider { id, enabled,
  needsKey, fetch(query) -> LyricsResult | null }`), así agregar o quitar un proveedor
  no toca el resto.
- El shell Rust hace las consultas HTTP (no el webview) para mantener el CSP cerrado
  y poder registrar exactamente qué se envía.
- Se agrega una pantalla de ajustes "Letras" con interruptores por proveedor, campo
  de clave, opciones de caché y de escritura de `.lrc`.

Referencias: `docs/04-reproductor.md`, ADR-0005, vetado pendiente en
`docs/seguridad/vetado-reproductor-2026-09-28.md`.
