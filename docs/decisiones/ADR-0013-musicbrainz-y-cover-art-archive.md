# ADR-0013: MusicBrainz y Cover Art Archive como fuente de información

Estado: aceptada, 2026-11-08.

## Contexto

CTDB no conoce todos los discos: "Everything Is Possible!" de Os Mutantes aparece como "Álbum
desconocido" aunque AccurateRip lo reconoce con 48 coincidencias, y "Submarine" quedó sin
portada. MusicBrainz tiene ambos; las 14 duraciones de Os Mutantes coinciden con el disco.

## Decisión

Consultar MusicBrainz y Cover Art Archive desde el webview, con `fetch`, igual que LRCLIB y el
Museo de Skins, y **solo cuando el usuario pulsa buscar**.

- **Ripeo:** búsqueda por tabla de contenidos (`/ws/2/discid/-?toc=...`), sin leer audio, y por
  texto si no hay resultado. Los resultados se suman a las ediciones del disco; el usuario elige.
- **Biblioteca:** búsqueda por artista y álbum.
- **Portada:** `coverartarchive.org/release/<mbid>/front-1200`, con 500 como alternativa. Los
  bytes se validan por firma y pasan a Rust para incrustarlos.
- **Ritmo:** máximo una petición por segundo a MusicBrainz, como exige su política, con un
  cliente que serializa las llamadas y la misma forma que el del Museo.

Datos que salen del PC: artista, álbum y tabla de contenidos. Nunca rutas, nombres de archivo
ni identificadores del usuario.

**CSP:** se agregan a `connect-src` e `img-src` `https://musicbrainz.org`,
`https://coverartarchive.org`, `https://archive.org` y `https://*.archive.org` (las imágenes
redirigen ahí). CORS verificado el 2026-11-08: `Access-Control-Allow-Origin: *` en ambos.

## Alternativas descartadas

- **HTTP desde Rust:** agrega un cliente HTTP y su árbol de dependencias para algo que el
  webview ya hace.
- **Consultar CTDB de nuevo:** no ayuda en los casos que motivan esto.

## Consecuencias

El navegador no permite fijar `User-Agent`, por lo que MusicBrainz ve el del webview. Su
política pide identificarse, pero es la vía normal para clientes web. Si limitara el acceso,
la alternativa es enviar la consulta por el motor C#, que sí puede fijarlo.
