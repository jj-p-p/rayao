# ADR-0011: ventanas de Webamp persistentes y a salvo de cambios de pantalla

Estado: aceptada, 2026-11-08.

## Contexto

El usuario arma su disposición (Winamp, EQ, playlist y Milkdrop con tamaños propios) y la
pierde al mover Rayao a otra pantalla o al reiniciar. El diagnóstico está en
`docs/05-edicion-y-ventanas.md`: coordenadas equivocadas, reescritura en cada `resize`, y
`ensureWindowsAreOnScreen` de Webamp, que resetea tamaños cuando las ventanas no caben.

## Decisión

1. **Coordenadas relativas al host.** Se elimina el desplazamiento por `stage.left/top`.
2. **Dos capas de posición.** La *deseada* es lo que el usuario decidió y es lo único que se
   guarda. La *efectiva* es la deseada ajustada al escenario actual: primero se intenta mover
   el grupo completo y, si no cabe, se ajusta cada ventana por separado, sin cambiar tamaños.
   Si el escenario crece de nuevo, las ventanas vuelven a la posición deseada.
3. **Webamp no decide.** El host mide 8192 x 8192 px dentro de un escenario con
   `overflow: hidden`, así que `ensureWindowsAreOnScreen` siempre ve que todo cabe y nunca
   llega a `RESET_WINDOW_SIZES`. El ajuste al escenario lo hace Rayao.
4. **Se restaura al construir.** La disposición guardada se pasa como `windowLayout` al
   constructor y las posiciones absolutas se aplican antes de `renderInto`. Así Butterchurn
   nace con su tamaño final; el log tiene un fallo de `setRendererSize` previo al primer
   frame que un cambio posterior de tamaño podría repetir.
5. **Archivo propio.** `<app config>/player-layout.json`, con comandos propios y escritura
   atómica. No va en `settings.json` porque se escribe seguido y el borrador del panel de
   Ajustes podría pisarlo con una copia vieja.
6. **Estado abierto o cerrado.** Se guarda con la disposición, incluido el de Milkdrop. Por
   eso desaparece el ajuste "Abrir al iniciar": `milkdropOnStart` solo se usa en el primer
   arranque, cuando no hay disposición guardada.
7. **El botón X de Winamp** detiene la reproducción y reabre la ventana. Dentro de Rayao no
   hay otro camino para traerla de vuelta.

## Alternativas descartadas

- **Restaurar después de que Webamp resetea:** parpadea y vuelve a redimensionar Butterchurn.
- **Parchear Webamp:** obliga a mantener un fork de un bundle fijado.
- **Interceptar acciones con un middleware:** Webamp no lo permite sin tocar su store.

## Consecuencias

- Se pierde el imán contra los bordes derecho e inferior del escenario: `snapWithin` ve el
  host de 8192 px. El imán entre ventanas y contra los bordes superior e izquierdo sigue.
- Sigue dependiendo de acciones internas del store (`UPDATE_WINDOW_POSITIONS`,
  `TOGGLE_WINDOW`), como el resto del host, con la versión de Webamp fijada.
