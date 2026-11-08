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
| Etiquetado final con reintentos y comando `verify` (hecho 2026-09-28) | principal | Fase 2 | El motor escribe las etiquetas por su cuenta con reintentos ante bloqueos; `verify --cue --retag` verifica y re-etiqueta un rip existente. Origen: en el ripeo de prueba, Spotify indexaba la carpeta y bloqueó la pista 9 durante el etiquetado de CUETools; el audio ya estaba verificado. |

## Fase 4: empaquetado

| Tarea | Responsable | Depende de | Listo cuando |
|---|---|---|---|
| NSIS con `engine/` en resources | principal | Fase 3 | Instalador funcional en un Windows limpio. |
| README de instalación | subagente | instalador | Requisitos y pasos verificados. |
| Paso opcional de Defender en el instalador | principal | ADR-0004 | Con consentimiento explícito y explicación. |

## Fase 5: reproductor (hecha, 2026-09-29)

Estado 2026-09-29: las cinco pistas implementadas, con code review aplicado (10 hallazgos
corregidos en dos ramas integradas) y commiteadas (vetado en
`docs/seguridad/vetado-reproductor-2026-09-28.md`, ADR-0005 y ADR-0006 aceptadas con
condiciones). Pruebas: Rust 37, player 23, mutaciones 15 + 20 detectadas. Pendiente:
validación manual en pantalla (skins, Milkdrop, letras) y code review de la fase.

Diseño en `docs/04-reproductor.md`. Regla de entrada: no se instala ninguna dependencia
hasta que `docs/seguridad/vetado-reproductor-2026-09-28.md` esté escrito y las
ADR-0005 y ADR-0006 pasen de "propuesta" a "aceptada". Las cinco pistas son
independientes salvo donde se indica; la E integra al final.

### Pista A: biblioteca e indexado (shell Rust)

| Tarea | Responsable | Depende de | Listo cuando |
|---|---|---|---|
| Parser propio de FLAC (`STREAMINFO`, `VORBIS_COMMENT`, `PICTURE`) | subagente A | nada | Lee título, artista, álbum, año, número, duración, letras incrustadas y carátula de los FLAC de Rayao; pruebas con archivos sintéticos y mutación. |
| `scan_library(paths)` con índice en `app_local_data/library.json` | subagente A | parser | Escaneo incremental por fecha de modificación; carpeta de salida del ripeo incluida por defecto. |
| Alcance `asset://` restringido a la biblioteca | subagente A | scan | Solo las carpetas indexadas son accesibles desde el webview; revisado en code review. |

### Pista B: motor de reproducción y visualizador (UI)

| Tarea | Responsable | Depende de | Listo cuando |
|---|---|---|---|
| Módulo Player sobre `HTMLAudioElement` + Web Audio (`AudioContext`, `AnalyserNode`) | subagente B | nada | Play, pausa, seek, volumen, cola, eventos; reducer puro con pruebas y mutación. |
| Media Session y teclas multimedia | subagente B | Player | Play/pausa/siguiente desde el teclado y el sistema. |
| Visualizer con Butterchurn y presets locales | subagente B | vetado, ADR-0005 | Render en canvas, cambio de preset, pantalla completa, pausa cuando no es visible. |

### Pista C: skins (UI)

| Tarea | Responsable | Depende de | Listo cuando |
|---|---|---|---|
| Integración de Webamp con la fuente de audio de Player | subagente C | vetado, ADR-0005, Player | Los controles del skin operan el Player de Rayao, no al revés. |
| Carga de `.wsz` elegidas por el usuario y skin base por defecto | subagente C | Webamp | Skins persistidas en `app_config/skins`, selección en ajustes. |
| Ecualizador del skin conectado a filtros Web Audio | subagente C | Webamp, Player | Bandas del skin modifican el audio; preajuste plano por defecto. |

### Pista D: letras (shell Rust + UI)

| Tarea | Responsable | Depende de | Listo cuando |
|---|---|---|---|
| Contrato `LyricsProvider` y proveedor de incrustadas | subagente D | parser FLAC (A) | Muestra `LYRICS`/`UNSYNCEDLYRICS`/LRC incrustado. |
| Proveedor LRCLIB con caché local | subagente D | ADR-0006 | Consulta solo con el interruptor activo; caché en `app_local_data/lyrics`. |
| Proveedor Musixmatch con clave del usuario | subagente D | ADR-0006, términos verificados | Desactivado por defecto; aviso de términos; atribución donde corresponda. |
| Panel de letras con resaltado sincronizado | subagente D | Player | Línea actual resaltada según el tiempo del Player; sin tiempos, texto plano. |

### Pista E: integración y ajustes

| Tarea | Responsable | Depende de | Listo cuando |
|---|---|---|---|
| Navegación ripear / escuchar y botón "Escuchar ahora" al terminar un rip | principal | A, B | Un rip recién hecho suena sin salir de la app. |
| Ajustes del reproductor (skin, presets, proveedores, carpetas, `.lrc`) | principal | B, C, D | Persistidos en `settings.json`; validados en `mergeSettings` con pruebas. |
| Code review y verificación manual del reproductor | principal | todo | Hallazgos resueltos; checklist en `docs/03-verificacion-manual.md` ampliado. |

## Fase 6: reproductor completo

Estado 2026-09-29 17:00: pistas A a D integradas en `main` (galería de skins con el Museo de
Winamp, ecualizador por álbum etapa 1 con importación y exportación Peace/APO, transporte, cola,
listas .m3u8, atajos, "sonando ahora"); `'unsafe-eval'` habilitado para Milkdrop por decisión del
usuario; Webamp con nodo DOM propio (corrigió un fallo de React detectado por el registro de
diagnóstico). Pruebas: Rust 64, player 49, eq 20, state 26, C# 20; mutaciones 139 detectadas, 0
sobrevivientes. Instalador 16:55. Pendiente: pista E (verificación manual en pantalla por el
usuario) y la etapa 2 del ecualizador (paramétrico, ADR-0009).

Origen: prueba en pantalla del 2026-09-29. El usuario pidió scroll cero, salto por clic en la
letra, ver el reproductor (sus ventanas no se dibujaban en el escenario), volumen, un selector
de skins dentro de la app, todo lo que debe tener un reproductor, y un ecualizador por disco al
estilo Peace. Diseño en `docs/04-reproductor.md` (capacidades y diseño de ventana), ADR-0008
(galería de skins, aceptada con condiciones) y ADR-0009 (ecualizador por álbum, propuesta).
Regla de entrada: sin dependencias nuevas (el vetado del museo no requiere ninguna); nada de
red hasta que el usuario abra la galería.

### Pista A: ventana, scroll, volumen y salto por clic (principal, en curso)

| Tarea | Responsable | Depende de | Listo cuando |
|---|---|---|---|
| Escritorio de Webamp superpuesto al escenario (`.webamp-desktop` fijado al rectángulo del escenario, `ResizeObserver`) | principal | nada | Las tres ventanas se ven dentro del escenario en 1x y 2x; ocultas en modo Ripear. |
| Sin scroll de página en Escuchar; scroll interno por panel | principal | nada | `document.documentElement.scrollHeight === clientHeight` en Escuchar con una letra larga. |
| Salto por clic en la letra sincronizada (`seekToTime`) | principal | nada | Clic en una línea mueve la reproducción a su tiempo; prueba de la función pura que resuelve línea a segundos. |
| Volumen propio (deslizador y rueda) y balance | principal | ventana | `setVolume` refleja y controla el del skin; persistido entre sesiones. |

### Pista B: galería de skins (Rust + UI)

| Tarea | Responsable | Depende de | Listo cuando |
|---|---|---|---|
| Comandos `skins_list`, `skins_save(md5, bytes, meta)`, `skins_import(path)`, `skins_trash`, `skins_restore`, `skins_empty_trash` con `skins.json` | subagente B-Rust | ADR-0008 | Guardado atómico, verificación de firma ZIP y límite de 20 MB; pruebas con archivos sintéticos y mutación. |
| Cliente GraphQL del museo (búsqueda, listado, ficha) con espera, una petición en vuelo y caché de sesión | subagente B-UI | vetado | Funciones puras probadas: construcción de consultas, paginación, filtro `nsfw`, manejo de errores de red sin cachear. |
| Pestañas "Explorar" y "Mis skins", vista previa, aplicar, por defecto, importar, papelera con confirmación | subagente B-UI | comandos | Sin emojis; teclado accesible; estados vacío, cargando y error. |
| CSP: `connect-src` e `img-src` para `api.webamp.org` y `r2.webampskins.org`, documentado en `01-arquitectura.md` | subagente B-Rust | vetado | Solo esos dos orígenes. |

### Pista C: ecualizador por álbum, etapa 1 (UI + Rust)

| Tarea | Responsable | Depende de | Listo cuando |
|---|---|---|---|
| Modelo de perfil y `eq-profiles.json` (por álbum y con nombre) | subagente C | ADR-0009 aceptada | Comandos `eq_profiles_get/set`; escritura atómica; pruebas. |
| Aplicación automática al cambiar de álbum y panel de 10 bandas sincronizado con el store de Webamp | subagente C | modelo | Al saltar a otro álbum el EQ cambia; mover un deslizador ofrece guardar para el álbum. |
| Parser de `config.txt`/Peace/AutoEQ, biquads del Audio EQ Cookbook, conversión a 10 bandas y exportación `GraphicEQ:` | subagente C | nada | Casos conocidos con tolerancias documentadas; curva original y aproximada mostradas; mutación. |

### Pista D: capacidades de reproductor (UI + Rust)

| Tarea | Responsable | Depende de | Listo cuando |
|---|---|---|---|
| Cola: quitar, reordenar, limpiar; guardar y cargar `.m3u` (rutas relativas, UTF-8) | subagente D | ventana (A) | `.m3u` releído da la misma cola; pruebas del parser y del escritor. |
| Aleatorio y repetición desde la barra propia | subagente D | nada | Reflejan y controlan el estado de Webamp. |
| Atajos de teclado y tarjeta "sonando ahora" | subagente D | ventana (A) | Atajos documentados en ajustes; no interfieren con campos de texto. |

### Pista E: verificación en pantalla

| Tarea | Responsable | Depende de | Listo cuando |
|---|---|---|---|
| Checklist manual del modo Escuchar (ventana, scroll, volumen, letra, galería, EQ por álbum, cola) | principal con el usuario | A a D | `docs/03-verificacion-manual.md` sección 9 aprobada por el usuario. |
| Code review de la fase | principal | A a D | Hallazgos resueltos y mutaciones en verde. |

## Fase 7: ventanas, controles y edición de discos (2026-11-08)

Contrato entre pistas en `docs/05-edicion-y-ventanas.md`; decisiones en ADR-0011 a ADR-0014.
Las pistas B, C y D corren en worktrees. **El motor no se compila en el árbol principal
mientras la app instalada esté abierta**: esa app usa `engine/bin/Release` de este repo.

| Pista | Alcance | Responsable | Listo cuando |
|---|---|---|---|
| Base | `Menu`, iconos nuevos, docs y ADR | principal | Commit en `main` del que salen las pistas. |
| A: ventanas y controles | Disposición persistente, volumen y EQ sincronizados, tuerca, scrollbars, retiro de la imagen única en la UI | principal | Prueba de integración en Edge sin interfaz: mover, redimensionar y reiniciar conservan la disposición. |
| B: backend de edición | Escritor FLAC, `album.rs`, comandos del contrato, disposición en disco | subagente B | Audio byte a byte idéntico; `cargo test` y mutaciones en rojo. |
| C: separación en el motor | `RayaoEngine split` con prueba de PCM | subagente C | Imagen sintética y copia del R.E.M. separadas con MD5 igual; selftest en verde. |
| D: interfaz de edición | Menú contextual, diálogo, cue, MusicBrainz, búsqueda en el ripeo, CSP | subagente D | Lógica pura probada; compila contra el contrato. |
| Integración | Fusión de pistas, conexión en `PlayerView`, code review, mutaciones | principal | Todo en verde y verificación manual documentada. |

## Riesgos

| Riesgo | Impacto | Mitigación |
|---|---|---|
| Disco partido gira a alta velocidad y se rompe dentro de la lectora | Pérdida del disco y de la unidad | Velocidad forzada a 8x por defecto, aviso en la UI, 4x disponible. |
| Disco de nicho sin entrada en AccurateRip ni CTDB | No hay contra qué verificar ni reparar | Modo seguro con reintentos, Test & Copy, mostrar claramente "sin referencia", enviar a CTDB al terminar. |
| AccurateRip solo acepta envíos de aplicaciones aprobadas | Rayao no alimenta AccurateRip por sí mismo | Se hereda la aprobación de CUETools vía sus librerías; el envío a CTDB sí es abierto. |
| Licencia GPL v3 de CUETools | Obliga a distribuir Rayao bajo GPL compatible | Rayao se publica bajo GPL v3; el código de CUETools no se modifica. |
| Defender bloquea el acceso SCSI | La app no funciona de fábrica | Diagnóstico y guía en el primer arranque; paso opcional en el instalador. |
| .NET Framework 4.7.2 ausente | El motor no arranca | Presente en Windows 10 1803+ y 11; el instalador lo verifica. |
