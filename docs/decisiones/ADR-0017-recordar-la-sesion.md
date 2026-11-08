# ADR-0017: Rayao vuelve como quedó al cerrarla

Estado: aceptada, 2026-11-08.

## Contexto

El usuario pidió que se recuerden la skin elegida, lo que estaba reproduciendo y el tamaño de
la ventana. Hasta ahora solo volvía la disposición de las ventanas de Winamp (ADR-0011). La
skin volvía solo si se la marcaba "por defecto", un paso aparte que nadie espera.

## Decisión

1. **Skin:** aplicarla es elegirla. `settings.defaultSkin` guarda la que está en uso y desaparece
   el botón "Por defecto".
2. **Lo que sonaba:** `player-session.json` guarda rutas, pista actual y posición, con la misma
   escritura atómica de la disposición. Se guarda al cambiar la cola o la pista, cada 5 segundos
   mientras suena y al cerrar. Vuelve **en pausa**: abrir una app no debe poner música sola.
   - Se restaura cuando hay índice, porque es lo que convierte rutas en pistas con sus datos.
   - Lo que ya no está en la biblioteca se salta. Si era la pista actual, sigue la siguiente desde
     el inicio. Una pista a menos de 3 segundos del final vuelve desde el inicio.
   - "Escuchar ahora" al terminar un ripeo, o un clic mientras carga, tienen prioridad.
   - No se guarda nada antes de restaurar, o se pisaría lo que está por volver.
3. **Ventana:** `window-state.json`, escrito al cerrar, con `src-tauri/src/window_state.rs`, sin
   plugin (replicar antes que depender). La ventana arranca oculta y se muestra ya en su lugar.
   - Minimizada o maximizada no pisa el tamaño normal: Windows reporta ahí otros valores.
   - Si esa posición ya no está en ninguna pantalla, se conserva el tamaño y no el lugar. Se exige
     que se pueda agarrar la barra de título: 120 x 30 px dentro de un monitor.

Junto con esto, un clic en un disco de la biblioteca lo reproduce y ya no abre una lista de
pistas: para elegir una están la lista de Winamp y la Cola de Rayao, oculta por defecto.

## Consecuencias

- La ventana depende de que `setup` llegue a mostrarla. Un fallo antes de ese punto ya impedía
  arrancar la app, así que no agrega un modo de falla nuevo.
- La posición guardada se pierde si la app se cae antes de cerrar: se acepta, porque solo cuesta
  acomodar la ventana una vez. La de la música se guarda cada 5 segundos.
- La vuelta a la posición exacta depende de cuándo el archivo termina de cargar, y eso no se puede
  probar con el audio simulado: queda en la verificación manual.
