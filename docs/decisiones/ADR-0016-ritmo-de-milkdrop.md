# ADR-0016: el ritmo y los presets de Milkdrop

Estado: aceptada, 2026-11-08.

## Contexto

Al usuario el visualizador le parece peor que el que recuerda: no por la resolución ni por los
presets en sí, sino por "las formas, cómo cambia de una a otra, el ritmo". Más tarde lo precisó:
"presets más como caleidoscopios, no tan erráticos".

Leído en el código de Webamp 2.3.1 (`MilkdropWindow/index.tsx`, `Visualizer.tsx`):

- Cambia de preset con un `setInterval` fijo de **15 segundos**, sordo a la música.
- Mezcla siempre en 2,7 segundos y nunca corta en seco.
- Elige al azar, y puede repetir el mismo que está sonando.
- Trae 107 presets y usa una malla de 32 x 24.
- Dibuja el título de la canción, con una fuente que el usuario pidió quitar. No hay opción.

## Decisión

Un **director propio**, sin dependencias nuevas, que entra a Webamp como middleware
(`__customMiddlewares`, su único punto de extensión; es privado, y la versión está fijada).

1. **Temporizador de Webamp apagado** desde el estado inicial. Scroll Lock en la ventana de
   Milkdrop, que lo encendería, ahora bloquea el visual actual en el director.
2. **Mezclas a intervalos irregulares**, de 16 a 26 segundos.
3. **Cortes en seco cuando la música pega fuerte**, comparando graves, medios y agudos con su
   promedio de los últimos 10 segundos.
4. **Sin repetir** entre los últimos 24 presets vistos.
5. **Malla de 48 x 36** y sin título de la canción.
6. **Solo los presets más simétricos y estables**: lista en `milkdropPresets.ts`.

Se cuenta solo el tiempo con música sonando y Milkdrop a la vista. Un cambio a mano reinicia la
cuenta, y una canción nueva olvida el promedio de la anterior.

### De dónde salen los números

Los valores de 16 + 10 segundos, 2,7 segundos y 48 x 36 son **los de MilkDrop según lo recuerdo:
no se pudieron verificar**. Un espejo del código de Winamp rechaza accesos automatizados y otro no
tiene los archivos. Por eso son constantes en un solo lugar (`RHYTHM`), y lo que importa es cómo se
ve, no el parecido con esos números.

El umbral de corte sí se midió, sobre seis canciones reales de la biblioteca del usuario. Con 2,5,
el valor que recordaba, los cortes se amontonaban al inicio de cada canción (8, 17 y 26 segundos):
en una intro suave cualquier sonido parece enorme, y el 1 % más fuerte de los momentos llega a 5 a
9 veces el promedio. Se ajustó a:

| Regla | Valor | Por qué |
|---|---|---|
| Umbral de corte | 4,5 veces | Un golpe de verdad, no el 1 % más fuerte de cualquier canción |
| Tope por banda | 12 veces | Un platillo tras un compás suave se lee como 100 o más |
| Calentamiento | 15 segundos | La intro de una canción no sirve de referencia |
| Pausa mínima entre cambios | 12 segundos | Más seguido se ve nervioso |
| Tras un corte | La vara sube a ese golpe y baja con vida media de 60 s | Un coro entero no dispara varios cortes |

Resultado en esas canciones: de 0 a 4 cortes por canción, separados, y unas 10 mezclas.

## Alternativas descartadas

- **Solo alargar el intervalo:** seguiría sordo a la música.
- **Más presets con otro paquete:** es una dependencia nueva que vetar, y el usuario dijo que el
  problema no eran los presets en sí. Queda abierto si la selección se queda corta.
- **Parchear Webamp:** el middleware basta y no obliga a mantener una copia.

## Consecuencias

- Depende de nombres internos de Webamp: `GOT_BUTTERCHURN`, `SELECT_PRESET_AT_INDEX`,
  `milkdrop.cycling`. La prueba de integración falla si cambian al actualizar la versión.
- Es una decisión de gusto: solo el usuario puede decir si se acerca a lo que recuerda.
