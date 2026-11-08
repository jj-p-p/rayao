# ADR-0014: separar imágenes en pistas y retirar la salida de imagen única

Estado: aceptada, 2026-11-08.

## Contexto

El usuario tiene un disco de R.E.M. en un solo archivo y quiere separarlo. Además pidió retirar
la opción: "confunde y no sé qué uso se le puede dar".

Separar FLAC no es cortar bytes: los límites de pista no coinciden con los frames, así que hay
que decodificar y recodificar. El resultado es sin pérdida, pero el archivo cambia.

## Decisión

1. **El motor C# separa** (`RayaoEngine split`), porque CUETools ya convierte imagen más `.cue`
   a pistas con huecos anexados, con los mismos códecs del ripeo. Escribir un decodificador y
   un codificador FLAC en Rust no se justifica teniendo el motor.
2. **Prueba de identidad:** el MD5 del PCM de la imagen debe coincidir con el de las pistas
   nuevas concatenadas. Sin esa igualdad no se reemplaza nada.
3. **No destructivo:** la imagen original no se borra. Se mueve a `original (imagen completa)`,
   que la biblioteca ignora. El usuario la elimina cuando quiera.
4. **Imagen truncada:** el motor se niega. Separarla produciría pistas falsas o cortadas sin
   aviso. La interfaz ofrece apartarla a `original (con errores)`.
5. **Ripeo:** la opción desaparece de Opciones y de Ajustes. Un `style: "image"` guardado vuelve
   a `tracks` al leer los ajustes.
6. **El motor sigue leyendo imágenes:** `repair` y `verify` conservan ese camino para los rips
   que ya existen, como el de R.E.M. antes de separarlo.

## Alternativas descartadas

- **Reproducir la imagen usando el `.cue`, sin separar:** el reproductor y la biblioteca
  trabajan por archivo, y no es lo que el usuario pidió.
- **Copia de flujo por frames:** los límites no coinciden, de modo que corta muestras.

## Consecuencias

Separar ocupa espacio doble hasta que el usuario borre la carpeta `original`. Las pistas nuevas
llevan etiquetas del `.cue`; las firmas `ACCURATERIP*` de la imagen no se copian, y se regeneran
con una verificación si el usuario la pide.
