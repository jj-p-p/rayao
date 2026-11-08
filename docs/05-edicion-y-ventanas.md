# Rayao: ventanas persistentes, controles sincronizados y edición de discos

Estado: en implementación (2026-11-08). Decisiones en ADR-0011 a ADR-0014; plan en
`docs/02-plan.md`, Fase 7. Esta nota anula la línea "Edición de tags desde el reproductor"
de "Fuera de alcance v1" en `docs/04-reproductor.md`.

## Qué pidió el usuario

1. Milkdrop no debe perderse, y el orden y tamaño de las ventanas de Winamp deben resistir
   mover Rayao a otra pantalla y reiniciar la app.
2. Los controles deben conversar: el volumen y el EQ de Winamp y los de Rayao son el mismo
   valor, lo mueva quien lo mueva.
3. Scrollbars discretas: solo el detalle gris, sin la raya blanca.
4. Skins, Visualizer (antes "Milkdrop") y Ecualizador dentro de un solo botón con tuerca;
   el Ecualizador con un icono propio.
5. Clic derecho en un disco de la biblioteca: editar la información, recuperarla de
   internet y corregir la portada.
6. Separar en pistas un disco que quedó en un solo archivo (R.E.M.) y quitar del ripeo la
   opción de imagen única.
7. Completar el disco de The Strokes, que quedó incompleto.
8. Un disco que CTDB no conoce (Os Mutantes) no debe quedar como "Álbum desconocido" si la
   información existe en MusicBrainz.

## Diagnóstico

### Milkdrop y las ventanas

Tres defectos encadenados, confirmados leyendo `webamp.bundle.js` 2.3.1:

- `layoutWindows` calcula coordenadas de página, pero con `renderInto` las ventanas son
  relativas al nodo host. Cada `resize` desplazaba todo en `(stage.left, stage.top)`.
  Milkdrop caía debajo del alto del escenario, que tiene `overflow: hidden`. La ventana
  seguía abierta (el botón decía "Ocultar Milkdrop"), solo que recortada.
- El mismo `place()` reescribía todas las posiciones en cada `ResizeObserver` y al alternar
  Milkdrop, así que cualquier arreglo manual duraba hasta el siguiente cambio de tamaño.
- El manejador `resize` de Webamp llama a `ensureWindowsAreOnScreen`. Si las ventanas no
  caben, hace `RESET_WINDOW_SIZES` y las apila: por eso el playlist volvía al tamaño mínimo.

Nada se guardaba en disco, así que un reinicio siempre volvía al arreglo por defecto.

### Discos sin portada

- **Submarine:** las pistas tienen etiquetas y ningún bloque PICTURE, y no hay `folder.jpg`:
  CTDB no entregó carátula durante el ripeo.
- **First Impressions of Earth:** los 11 FLAC por pista no tienen ninguna etiqueta porque el
  ripeo abortó antes de etiquetar. Además hay una imagen `.flac` de un segundo intento, que
  el índice cuenta como pista 12.

### The Strokes: qué audio existe de verdad

La imagen declara 52:20 en STREAMINFO, pero su último frame válido termina en el minuto
43:12 y su MD5 está en ceros: es un ripeo abortado. Según el `.cue`, la pista 12 empieza en
41:33 y la 13 en 46:02. Por lo tanto contiene las pistas 1 a 11 (que ya existen sueltas) y
solo 1:39 de las 4:29 de la pista 12. **Las pistas 13 y 14 no existen en disco.** Rayao no
puede inventar ese audio: puede completar la información, mostrar lo que falta, apartar la
imagen rota y aceptar un archivo FLAC propio para cada pista faltante.

### R.E.M.

La imagen está completa: 76:26, con MD5 válido, `.cue` y `.log`. Se puede separar sin pérdida.

## Arquitectura

```
Ventanas (TS)              webampLayout.ts: captura, ajuste al escenario y validación (puro)
                           webampHost.ts: aplica al store de Webamp
                           player_layout_get/set (Rust): <app config>/player-layout.json

Controles (TS)             webampSync.ts: reconciliación pura de volumen y escala
                           store de Webamp = verdad; Rayao refleja y persiste

Edición (TS + Rust)        src/player/album/*: diálogo, cue, MusicBrainz (puro + UI)
                           src-tauri/src/album.rs: aplicar ediciones, portada, apartar, agregar
                           src-tauri/src/flac.rs: lector + escritor de metadatos

Separación (C# + Rust)     engine split --cue: CUETools decodifica y recodifica
                           album_split (Rust): lanza el motor, emite rayao://split
```

## Contrato entre pistas

### Comandos Tauri (Pista B los implementa; las pistas A y D los consumen)

Todas las rutas se validan: deben quedar dentro de una raíz de la biblioteca. Los JSON van
en camelCase. Los errores llegan como texto en español.

```ts
// Ventanas
player_layout_get(): unknown | null
player_layout_set({ layout: unknown }): void     // máx. 64 KiB, escritura atómica

// Inspección
album_inspect({ folder }): AlbumInspection
interface AlbumInspection {
  folder: string;
  cue: { fileName: string; text: string } | null; // primer .cue de la carpeta, máx. 1 MiB
  flacs: Array<{
    path: string;
    sizeBytes: number;
    declaredSeconds: number;        // STREAMINFO
    audioEndSeconds: number | null; // último frame válido; null si no se pudo medir
    md5Unset: boolean;              // STREAMINFO con MD5 en ceros
  }>;
}

// Edición. Solo se reescriben los archivos con cambios.
album_cover_stage(<cuerpo binario>): { mime: string; bytes: number }
album_apply_edit({ edit: AlbumEdit }): AlbumApplyResult
interface AlbumEdit {
  folder: string;
  tracks: Array<{ path: string; set: Record<string, string>; remove: string[] }>;
  // "staged": lo último de album_cover_stage; "file": imagen elegida en el disco.
  cover: { kind: "staged" } | { kind: "file"; path: string } | null;
  // La portada va a todos los FLAC de la carpeta, salvo estos: los que el editor
  // muestra como "no se modifica" (una imagen truncada o redundante).
  locked: string[];
  writeFolderImage: boolean; // crea folder.jpg/png solo si no existe ninguno
}
interface AlbumApplyResult {
  index: LibraryIndex;
  written: number;
  failed: Array<{ path: string; error: string }>;
}

album_rescan({ folder }): LibraryIndex                  // relee solo esa carpeta
album_set_aside({ folder, path }): LibraryIndex         // mueve a "original (con errores)"
album_add_track({ folder, source, set }): LibraryIndex  // copia un FLAC; nunca sobrescribe

// Separación
album_split({ cuePath, trackTemplate, embedCover }): LibraryIndex
album_split_cancel(): void
// evento rayao://split: { percent: number; text: string }
```

`album_split` no usa el espacio del ripeo activo: no toca la lectora y puede correr mientras
se ripea, pero solo una separación a la vez.

### CLI del motor (Pista C la implementa; la Pista B la lanza)

```
RayaoEngine split --cue <ruta> [--track-template "%tracknumber%. %title%"] [--no-cover]
```

Eventos en stdout: `{ "ev": "split-progress", "percent": 0..100, "text": "..." }`, y al final
`{ "ev": "split-done", "tracks": N, "keepDir": "...", "cuePath": "...", "pcmVerified": true }`.
Los errores van como `{ "ev": "error", "text": "..." }` y código de salida distinto de cero.
Lee `stop` por stdin.

Reglas: el audio se escribe primero en `_rayao_separando`; se compara el MD5 del PCM de la
imagen contra el de las pistas nuevas; solo entonces la imagen, el `.cue` y sus `.accurip`/
`.m3u` se mueven a `original (imagen completa)` y las pistas se ponen en su lugar. Cualquier
falla revierte todo. Si el audio decodificado es más corto que lo que indica el `.cue`, el
motor se niega y no toca nada.

Detalles del contrato tal como quedó:

- `split-done` trae además `pcmMd5` (el MD5 común de la imagen y las pistas) y, si la imagen
  lo declara, `streamInfoMd5`. Un `stop` termina con `{ "ev": "stopped" }` y código de salida 0,
  igual que `rip` y `verify`.
- La imagen se decodifica entera antes de escribir nada, porque el decodificador de CUETools
  (`CUETools.Codecs.Flake`) devuelve lecturas cortas sin avisar cuando se acaban los frames y
  lanza una excepción si el último quedó cortado. Se niega si las muestras decodificadas no
  llegan a lo que declaran el lector o STREAMINFO, si no pasan del último `INDEX` del `.cue`,
  si el decodificador falla o si el MD5 de STREAMINFO no coincide.
- El audio previo a la pista 1 se conserva como `00. (HTOA).flac`, aunque dure menos de los
  5 segundos que CUETools descarta por defecto: sin él, la prueba de identidad no se cumpliría.
  Ese archivo no lleva etiquetas, igual que en un ripeo.
- `tracks` cuenta las pistas del `.cue`, sin el archivo HTOA.
- Las etiquetas se escriben antes de calcular el MD5 de las pistas, así la prueba cubre los
  archivos finales. Una pista que no se pudo etiquetar aborta la separación.
- La portada incrustada se copia tal cual, sin redimensionar. Una imagen sin portada incrustada
  produce pistas sin portada, aunque exista `folder.jpg`, que se queda en la carpeta.

### Lo que dejó la revisión final

- **Versión de la portada:** cada álbum trae `coverVersion`, un hash de los bytes de su imagen.
  El archivo en caché conserva su nombre, así que la versión es lo que obliga al webview a
  pedirlo de nuevo. Cambia solo en el álbum editado: el resto no recarga su miniatura.
  `scannedAt` no cambia al refrescar una carpeta, porque no hubo escaneo completo.
- **Escaneo y edición:** un escaneo completo retiene el índice de principio a fin. Una edición
  que llega mientras tanto escribe sus archivos, espera, y al terminar el escaneo relee su carpeta.
- **`.cue` aceptados al separar:** nombres sin comillas y un `.wav` cuyo archivo es hoy el `.flac`
  del mismo nombre. El nombre exacto siempre gana.
- **Imagen sin terminar:** sin largo declarado ni MD5 no se puede saber si la última pista está
  entera. La interfaz no ofrece separarla y el motor se niega.
- **Búsqueda por disco:** los resultados de MusicBrainz llevan el `tocId` del disco consultado y
  se descartan si en la lectora ya hay otro.
- **Búsqueda sobre la edición en blanco:** reemplaza artista y álbum escritos a mano si los títulos
  siguen sin tocar. Es a propósito: esos campos suelen ser lo que se escribió para buscar.
- **Ventanas:** `player_layout_set` y `album_cover_stage` corren fuera del hilo principal. Las
  escrituras de disposición van de a una y solo se escribe la más nueva de las que se juntan.

### Carpetas reservadas

`IGNORED_DIRS` (Rust) debe incluir `original (imagen completa)` y `_rayao_separando`, además
de las dos existentes. El motor usa los mismos nombres.

## Fuera de alcance

- Renombrar carpetas o archivos existentes al editar: el id del álbum y sus perfiles de EQ
  dependen de la ruta de la carpeta.
- Editar formatos distintos de FLAC.
- Recuperar audio que nunca se leyó.
