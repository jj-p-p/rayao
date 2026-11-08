# ADR-0015: botones de la canción en la miniatura de la barra de tareas

Estado: aceptada, 2026-11-08.

## Contexto

El usuario pidió que, al pasar el puntero por el icono de Rayao en la barra de tareas, la
miniatura muestre anterior, reproducir o pausar y siguiente, como hace Spotify. Windows lo
ofrece con la interfaz COM `ITaskbarList3` (`ThumbBarAddButtons` y `ThumbBarUpdateButtons`).
Los clics llegan a la ventana como `WM_COMMAND`, con `THBN_CLICKED` en la palabra alta de
`wParam`.

## Decisión

1. **Sin dependencias: FFI a mano en `src-tauri/src/taskbar.rs`.** Decisión del usuario. Se
   declaran con `extern "system"` y `#[repr(C)]` solo las funciones de user32, gdi32, ole32 y
   comctl32 que se usan, y la vtable de `ITaskbarList3` completa, con un marcador `usize` en
   las ranuras que no se llaman. `Cargo.toml` y `Cargo.lock` no cambian.
2. **Subclase sobre la ventana de Tauri.** `SetWindowSubclass` sobre el HWND de `main`,
   instalada desde `setup`, en el hilo dueño de la ventana. Todo mensaje sigue a
   `DefSubclassProc`, también los que se atienden. La subclase se quita en `WM_NCDESTROY`,
   donde además se liberan COM y los HICON.
3. **Iconos sin archivos.** Un rasterizador puro dibuja glifos blancos sobre transparente,
   con 4x4 submuestras por píxel, y `CreateIconIndirect` los convierte en HICON.
4. **Contrato con la interfaz.** El comando `taskbar_set_playing({ playing })` puede llamarse
   en cualquier momento: sin botones, el estado se recuerda y se aplica al crearlos. Cada clic
   emite `rayao://taskbar` con `{ "action": "previous" | "toggle" | "next" }`.
5. **Un fallo nunca tumba la app.** Los errores van a `frontend.log` y la app sigue sin
   botones. `catch_unwind` impide que un pánico cruce la frontera `extern "system"`.
6. **Otras plataformas:** `install` y el comando son no-ops.

## Cuándo se agregan los botones

La documentación de `ITaskbarList3` indica que `TaskbarButtonCreated` debe recibirse antes de
llamar a cualquiera de sus métodos. El código de las versiones bloqueadas muestra un problema
con eso: tao hace visible la ventana al crearla (`set_visible` en `window.rs`) y wry bombea
mensajes mientras espera el webview (`wait_with_pump`), todo antes del `setup` de la app. El
mensaje puede pasar antes de que exista la subclase. Esto se dedujo leyendo el código, no se
observó en ejecución.

Por eso hay dos caminos:

- Al instalar, si la ventana ya es visible, se publican los botones de inmediato. Esto se
  aparta de la letra de la documentación, a propósito.
- Cada `TaskbarButtonCreated` vuelve a publicarlos con un `ITaskbarList3` nuevo. Ese mensaje
  se repite cuando Explorer se reinicia.

Publicar siempre llama a `ThumbBarAddButtons` y luego a `ThumbBarUpdateButtons`. La
documentación dice que los botones no se pueden agregar dos veces y que solo `Update` los
altera, de modo que `Update` asegura el estado visible si el segundo `Add` no surtió efecto.
Basta con que una de las dos llamadas tenga éxito.

## Diferencias observadas frente a la documentación

- **`ThumbBarAddButtons` devolvió `S_OK` con una ventana sin botón.** La documentación anuncia
  `E_INVALIDARG` si el HWND no pertenece al proceso o no está asociado a un botón de la barra.
  En esta máquina (Windows 11 10.0.26200) respondió `S_OK` con una ventana solo de mensajes y
  también con un HWND nulo. Por eso un `S_OK` no prueba que los botones existan, y las pruebas
  no dependen de esa respuesta. Una consecuencia: casi ningún fallo real de la barra llegará al
  registro, y solo la verificación manual confirma que los botones aparecen.
- **Tamaño del icono.** La documentación de `THUMBBUTTON` pide `SM_CXICON`. El encargo pidió
  `SM_CXSMICON`, y es lo que se implementó. No se sabe cuál se ve mejor sin ejecutar la app: se
  comprueba en el paso 3 de la verificación manual, y cambiarlo es tocar una constante.

## Verificación de las declaraciones

Contra Windows SDK 10.0.26100, con MSVC 14.50 y solo compilando:

- `static_assert` de C++ sobre tamaños y desplazamientos de `THUMBBUTTON` (552 bytes en x64,
  `hIcon` en 16, `szTip` en 24, `dwFlags` en 544), `ICONINFO`, `BITMAPINFOHEADER` y
  `BITMAPINFO`, y sobre las constantes usadas.
- Comprobación en C de las 21 ranuras de `ITaskbarList3Vtbl`, usando la vtable que genera el
  propio encabezado.
- Una aserción deliberadamente falsa no compila, de modo que la comprobación sí discrimina.
- Los GUID se leyeron de `ShObjIdl_core.h`. `CoCreateInstance` real con ellos funciona en una
  prueba.

`THUMBBUTTON` usa `pshpack8` en el SDK. Ningún miembro pasa de 8 bytes, así que es alineación
natural: `repr(C)`, no `packed`. Las pruebas de `size_of` y `offset_of` fijan estos valores.

## Dependencias: por qué no hay veredicto de supply chain

La primera opción del plan era el crate `windows`, ya presente en `Cargo.lock` como transitivo
de Tauri. El usuario rechazó el comando de vetado de ese crate y luego eligió el FFI a mano.
Por eso no hay veredicto del crate en este documento, ni hace falta: no entra ninguna
dependencia.

`WebviewWindow::hwnd()` devuelve un tipo de la dependencia `windows` de Tauri. Se usa su campo
público sin nombrar el tipo, sin declarar el crate.

## Alternativas descartadas

- **Crate `windows` como dependencia directa:** descartado por decisión del usuario. Daba
  enlaces ya generados a cambio de fijar una versión atada a Tauri.
- **Crate `windows-sys`:** descartado por la misma decisión.
- **Crear la ventana oculta y mostrarla tras instalar la subclase:** evitaría la carrera, pero
  cambia el arranque de toda la app y tocaría `tauri.conf.json`, por una función secundaria.

## Consecuencias

- Las declaraciones a mano son código nuestro y `unsafe`. Están contenidas en un módulo, y sus
  bloques `unsafe` llevan comentario `SAFETY`.
- Declarar `#[link(name = "comctl32")]` crea una importación estática. `SetWindowSubclass`
  existe desde comctl32 5.8, así que también funciona sin el manifiesto de la versión 6, como
  ocurre en el binario de pruebas.
- El tamaño de los iconos se fija al arrancar: un cambio de DPI en caliente exige reiniciar.
- Si Rayao corriera elevada, UIPI podría bloquear los mensajes de Explorer. No se abrió ese
  filtro porque ADR-0004 establece que el ripeo no pide permisos de administrador.
- La parte que toca Explorer no tiene prueba automática fiable: se cubre en la sección 10 de
  `docs/03-verificacion-manual.md`.
- La interfaz debe escuchar `rayao://taskbar` y llamar a `taskbar_set_playing`. Sin ese cableado
  en `src/`, los botones aparecen pero no controlan el reproductor.
