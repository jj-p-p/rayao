# ADR-0008: galería de skins dentro de la app

Estado: aceptada con condiciones, 2026-09-29, tras el vetado en
`docs/seguridad/vetado-museo-skins-2026-09-29.md`.

## Contexto

La primera versión del reproductor cargaba skins `.wsz` con un diálogo de archivo y
recordaba las últimas ocho rutas. El usuario no tiene skins en el disco y no quiere
buscarlas por carpetas: pide un selector dentro de la app, sin atajos. El Winamp Skin
Museum, del mismo autor de Webamp, expone una API GraphQL pública con búsqueda, capturas
uniformes y descarga directa de más de 93 000 skins clásicas, con CORS abierto desde el
origen de Tauri (vetado, sección 2 y 3).

## Decisión

Una galería de skins en el modo Escuchar, con estas piezas:

1. **Galería en línea** (pestaña "Explorar"): búsqueda con `search_skins`, listado
   inicial con `skins(sort: MUSEUM)`, vista previa con las capturas del museo, paginación
   de 30, filtro `nsfw` excluido por defecto con interruptor explícito, enlace a la página
   del museo. Nada sale del PC hasta que el usuario abre la pestaña; la búsqueda envía solo
   el texto escrito.
2. **Descarga bajo demanda**: la UI descarga el `.wsz` con `fetch` desde
   `r2.webampskins.org` y lo entrega al shell, que lo guarda en
   `<app local data>/skins/<md5>.wsz` junto con un `skins.json` con nombre, md5, origen y
   fecha. Límite de 20 MB por skin y verificación de que el contenido es un ZIP (firma
   `PK`) antes de guardar.
3. **Skins instaladas** (pestaña "Mis skins"): lista con captura local (la primera vez se
   genera desde la captura del museo o, para importadas, no hay captura), aplicar con un
   clic, marcar como skin por defecto, e importar un `.wsz` local (copia a la misma
   carpeta).
4. **Borrado no destructivo**: quitar una skin la mueve a `<app local data>/skins/.papelera/`
   con confirmación; vaciar la papelera es una acción aparte, también confirmada.
5. **Skin por defecto configurable** (ajustes): la clásica de Webamp o una instalada; se
   aplica al montar el reproductor.
6. **Sin dependencias nuevas**: el CDN permite CORS en `GET`, así que no se agrega ningún
   cliente HTTP en Rust; el shell solo guarda, lista, importa y mueve archivos.

Condiciones del vetado: máximo 50 resultados por consulta, espera de 400 ms tras la última
tecla, una petición en vuelo, errores de red mostrados y no cacheados, filtro `nsfw` por
defecto, enlace y mención al museo como fuente. CSP: `connect-src` agrega
`https://api.webamp.org` y `https://r2.webampskins.org`; `img-src` agrega
`https://r2.webampskins.org`.

## Alternativas descartadas

- **Carpeta vigilada** (lo que había): obliga al usuario a conseguir skins fuera de la app y
  no da vista previa.
- **Skins empaquetadas con Rayao**: son obras de terceros sin licencia declarada; empaquetar
  es redistribuir. Además de peso en el instalador.
- **Cliente HTTP en Rust (`tauri-plugin-http`)**: innecesario mientras el CDN mantenga CORS;
  se reconsidera solo si eso cambia.

## Consecuencias

- Dos pestañas nuevas en el panel del reproductor y comandos Rust `skins_list`,
  `skins_save`, `skins_import`, `skins_trash`, `skins_restore`, `skins_empty_trash`.
- La caché de capturas vive en memoria durante la sesión; no se guardan capturas del museo
  en disco salvo la de las skins instaladas.
- Registro en `docs/01-arquitectura.md` de las dos aperturas de CSP.
- Riesgo asumido: el museo es un proyecto personal sin SLA; si desaparece, la galería en
  línea deja de funcionar y las skins instaladas siguen disponibles.
