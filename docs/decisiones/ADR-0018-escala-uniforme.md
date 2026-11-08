# ADR-0018: una sola escala para todas las ventanas de Winamp

Estado: aceptada, 2026-11-08. Reemplaza lo que ADR-0011 decía de la escala.

## Contexto

El usuario pidió un tamaño 1.5x que también aplique a la lista de reproducción, y dijo que la letra
de la lista se veía muy chica frente al resto y que el encabezado de Milkdrop no conversaba.

El modo doble de Webamp es la causa: solo agranda la ventana principal y el ecualizador, siempre al
doble. La lista y Milkdrop quedan a 1x, con la letra y los títulos a la mitad de tamaño, y Webamp
tiene ese factor fijo en sus cálculos de tamaño y de pegado entre ventanas.

## Decisión

**Un `zoom` de CSS sobre el nodo que aloja a Webamp, con su modo doble siempre apagado.** Todo crece
igual, en 1x, 1.5x y 2x.

- **Unidades:** posiciones y tamaños se guardan en las unidades de Webamp, y la escala solo dice
  cómo se ven. Al ajustar al escenario se usa su tamaño dividido por la escala. Cambiar de escala no
  mueve nada: solo vuelve a ajustar.
- **Formato:** `player-layout.json` pasa a la versión 2. Una versión 1 se convierte al leerla para
  que se vea igual: posiciones divididas por la escala y, en la lista y Milkdrop, el tamaño más
  cercano en los pasos de Webamp (25 x 29 unidades).
- **Arrastre:** Webamp suma la distancia que recorrió el mouse, en píxeles de pantalla, a posiciones
  en sus unidades, así que bajo zoom la ventana se adelantaría al puntero y el pegado fallaría.
  Mientras se arrastra una barra de título o una esquina, un escuchador en fase de captura le hace
  leer esa distancia en sus unidades. Los deslizadores quedan fuera: comparan el mouse con su
  posición en pantalla, y eso ya es correcto bajo zoom.
- **Botón de tamaño de Winamp y Ctrl+D:** ya no tocan el modo doble. Pasan al tamaño siguiente.
  También hay una entrada en la tuerca y otra en los ajustes.

## Alternativas descartadas

- **`transform: scale`:** rompe las medidas con las que Webamp posiciona sus menús y deslizadores, y
  obligaría a corregir también esas.
- **Aplicar el factor ventana por ventana:** Webamp seguiría calculando tamaños y pegado con su
  factor fijo, sin forma de cambiarlo sin parchearlo.

## Consecuencias

- Una disposición antigua puede cambiar un poco, porque los pasos de Webamp no siempre coinciden.
- A 1.5x los bitmaps no caen en píxeles enteros: son más suaves o más irregulares que a 1x y 2x.
  Se acepta porque el usuario lo pidió así; la verificación manual decide si se ve bien.
- El lienzo de Milkdrop se dibuja en unidades de Webamp y el zoom lo estira. No se nota en imágenes
  así de suaves, y el tamaño de ese lienzo lo decide Webamp.
- El escuchador cubre solo mouse: en pantallas táctiles el arrastre no se corrige. Rayao es de
  escritorio y no se probó con toque.
