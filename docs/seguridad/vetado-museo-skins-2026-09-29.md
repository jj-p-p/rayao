# Vetado: Museo de Skins de Winamp como fuente de una galería de skins en la app (2026-09-29)

Alcance: usar la API pública del Winamp Skin Museum (skins.webamp.org, del mismo autor que
Webamp) para ofrecer dentro de Rayao una galería de skins clásicas con búsqueda, vista previa
y descarga bajo demanda. Revisión de solo lectura: código fuente del museo en el repositorio de
Webamp, consultas reales a la API y al CDN desde un origen `http://tauri.localhost`, y registro
npm/crates.io. No se instaló ni descargó nada al repositorio. Complementa
`vetado-reproductor-2026-09-28.md` (ADR-0005).

## 1. Resumen y veredicto

| Ítem | Veredicto | Motivo corto |
|---|---|---|
| API GraphQL del museo (`https://api.webamp.org/graphql`) | **Aceptar con condiciones** | Pública, sin clave, CORS abierto a cualquier origen (verificado con `Origin: http://tauri.localhost`), esquema estable y documentado en el repo. Sin términos de uso ni límites publicados: usar con moderación (paginación de 20 a 50, sin consultas por tecla sin espera). |
| CDN de archivos y capturas (`https://r2.webampskins.org`) | **Aceptar** | Cloudflare R2 del proyecto. `GET` responde `Access-Control-Allow-Origin: *`, así que el webview puede descargar el `.wsz` con `fetch` sin ningún cliente HTTP en Rust. Las capturas PNG se muestran con `<img>`. |
| Skins como contenido | **Aceptar con condiciones** | Son obras de terceros recopiladas desde la colección `winampskins` de Internet Archive, sin licencia declarada. Rayao no las redistribuye: descarga una copia a petición del usuario y la guarda en su equipo. Filtro `nsfw` disponible y se aplica por defecto. |
| `tauri-plugin-http` o `reqwest` en Rust | **Innecesario** | El CDN permite CORS en `GET`, por lo que no hace falta un cliente HTTP nativo; no se agrega ningún crate. Se reconsideraría solo si el CDN cerrara CORS. |

Nada de esto toca la red hasta que el usuario abre la galería (ADR-0008).

## 2. La API, verificada

Fuente: `packages/skin-database/` del repositorio `captbaritone/webamp` (archivos
`api/graphql/schema.graphql`, `app/graphql/yoga.ts`, `app/graphql/route.ts`) y consultas reales.

- **Endpoint:** `https://api.webamp.org/graphql`. Acepta `GET`, `POST` y `OPTIONS`
  (`route.ts` exporta los tres). Sin autenticación para lectura; `me` y las mutaciones de
  revisión requieren sesión de Discord, que no se usa.
- **CORS:** `yoga.ts` configura `cors: { origin: "*" }`. Respuesta real a un `POST` con
  `Origin: http://tauri.localhost`: `access-control-allow-origin: http://tauri.localhost`,
  `access-control-allow-methods: GET, POST, OPTIONS`, `access-control-allow-headers:
  content-type`. El preflight `OPTIONS` devuelve 204 con las mismas cabeceras.
- **Consultas útiles** (del esquema):
  - `search_skins(first: Int = 10, offset: Int = 0, query: String!): [Skin]`: búsqueda
    con el índice Algolia del museo. Probada con `query: "metallica"`.
  - `search_classic_skins(first, offset, query)`: búsqueda con el índice FTS de SQLite.
  - `skins(filter: SkinsFilterOption, first, offset, sort: SkinsSortOption): SkinsConnection
    { count, nodes }`: listado completo; `sort: MUSEUM` da el orden del museo (las mejores
    primero); `filter` admite `APPROVED`, `NSFW`, `REJECTED`, `TWEETED`; el esquema advierte
    que no combina orden y filtro. Probada: `count: 93603`, primer nodo `base-2.91.wsz`.
  - `fetch_skin_by_md5(md5: String!): Skin`.
  - `statistics { unique_classic_skins_count tweeted_skins_count approved_skins_count }`:
    hoy 102 831 skins únicas, 13 475 publicadas por el bot, 12 699 aprobadas.
- **Campos de `Skin`:** `md5`, `filename(normalize_extension: true)`, `screenshot_url`,
  `download_url`, `museum_url`, `nsfw`, `tweeted`, `average_color`, `readme_text`,
  `archive_files`, `internet_archive_item`. `ClassicSkin` agrega `has_media_library`.
- **URLs reales devueltas:**
  - descarga: `https://r2.webampskins.org/skins/<md5>.wsz`
  - captura: `https://r2.webampskins.org/screenshots/<md5>.png`
  - página: `https://skins.webamp.org/skin/<md5>`
- **Paginación:** `first` y `offset` clásicos. Sin cursores.
- **Límites y términos:** no publicados. El servidor va detrás de Cloudflare
  (`Server: cloudflare` en el CDN). Comportamiento prudente: máximo 50 resultados por
  consulta, búsqueda con espera de 400 ms tras la última tecla, una sola petición en vuelo,
  `User-Agent` propio no es posible desde el webview, pero el `Origin` identifica la app.

## 3. El CDN, verificado

`r2.webampskins.org` es Cloudflare R2. Comprobado con `GET` parcial (`Range: bytes=0-99`) y
`Origin: http://tauri.localhost`:

| Recurso | Respuesta | CORS |
|---|---|---|
| `/skins/<md5>.wsz` | `206 Partial Content`, `Content-Type: binary/octet-stream`, `Accept-Ranges: bytes`, 363 283 bytes para la skin de prueba | `Access-Control-Allow-Origin: *` |
| `/screenshots/<md5>.png` | `206`, `application/octet-stream`, 92 207 bytes | `Access-Control-Allow-Origin: *` |

Nota: la respuesta a `HEAD` no trae la cabecera CORS; la de `GET` sí. La galería usa `GET`.
Las capturas se cargan con `<img>`, que no requiere CORS; el `.wsz` se descarga con `fetch`
y se pasa al shell como bytes para guardarlo en `<app local data>/skins/`.

Tamaños típicos: una skin clásica pesa entre 100 KB y 2 MB; el límite de 20 MB de
`read_skin_file` se mantiene para las importaciones locales y se aplica también a las descargas.

## 4. Licencia y contenido

- Las skins provienen de la colección `winampskins` de Internet Archive
  (`https://archive.org/details/winampskins`) y de subidas de usuarios; el museo es "una
  interfaz rápida, con búsqueda y compartible" sobre esa colección. No hay licencia declarada
  ni en el museo ni en la colección: son obras de sus autores originales, en su mayoría de
  1997 a 2007.
- Consecuencias para Rayao: la app no empaqueta ni redistribuye skins; descarga una copia
  privada cuando el usuario lo pide, la guarda en su equipo y muestra el enlace a la página
  del museo (`museum_url`) con el nombre del archivo. No se sube nada al museo.
- `nsfw`: el museo marca skins no aptas; la galería las excluye por defecto y ofrece un
  interruptor explícito para mostrarlas.
- Atribución: no exigida. Aun así, la galería indica "Winamp Skin Museum" con enlace, por
  cortesía y porque el usuario debe saber de dónde viene lo que descarga.

## 5. Orígenes que abre la galería

En `tauri.conf.json` (`csp` y `devCsp`):

- `connect-src`: agregar `https://api.webamp.org` (GraphQL) y `https://r2.webampskins.org`
  (descarga del `.wsz`).
- `img-src`: agregar `https://r2.webampskins.org` (capturas).

No se requiere `script-src` nuevo ni cambios en el scope del protocolo `asset:`; los `.wsz`
guardados se leen con `read_skin_file`, que ya existe. No hay scope de red de Tauri que
configurar porque las peticiones salen del webview.

## 6. Riesgos

| Riesgo | Mitigación |
|---|---|
| El museo cambia o retira la API (proyecto de una persona, sin SLA) | La galería es opcional; las skins ya descargadas siguen en local. Errores de red se muestran, no se cachean como "no existe". |
| Cuota o bloqueo por Cloudflare ante uso intensivo | Búsqueda con espera, paginación pequeña, caché en memoria de resultados y de capturas durante la sesión. |
| Archivo malicioso disfrazado de skin | Webamp lo abre como ZIP en el webview (JSZip) y solo lee imágenes y textos; el shell solo guarda bytes y verifica extensión y tamaño. No se ejecuta nada del contenido. |
| Contenido no apto | Filtro `nsfw` activado por defecto. |
| Privacidad | Solo se envía la búsqueda escrita por el usuario y el hash de la skin pedida; nada de la biblioteca. Ninguna petición hasta abrir la galería. |

## 7. Método y fuentes

- Esquema: `https://raw.githubusercontent.com/captbaritone/webamp/master/packages/skin-database/api/graphql/schema.graphql`
- Servidor: `.../packages/skin-database/app/graphql/yoga.ts` (CORS `origin: "*"`) y
  `.../app/graphql/route.ts` (métodos).
- Consultas reales (2026-09-29): `POST https://api.webamp.org/graphql` con
  `search_skins`, `skins(sort: MUSEUM)` y `statistics`; `OPTIONS` de preflight; `GET`
  parciales a `r2.webampskins.org` con `Origin: http://tauri.localhost`.
- Contexto público: `https://skins.webamp.org/about`, `https://jordaneldredge.com/winamp-sqlite/`
  ("The data is all exposed in a GraphQL endpoint at https://api.webamp.org/graphql").
- crates.io, `tauri-plugin-http` (2.8.0, 2026-09-26): consultado solo para descartarlo.
