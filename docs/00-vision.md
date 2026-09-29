# Rayao: visión

## Qué es

Rayao es una aplicación de escritorio para Windows que pasa CDs de audio al PC en
calidad bit-perfect. Lee el disco en modo seguro, compara el resultado con dos bases
de datos colaborativas (AccurateRip y CUETools DB) y, cuando el disco tiene sectores
dañados, reconstruye la versión correcta con la paridad que otros usuarios ya subieron.

El nombre viene de "rayado": la app existe para salvar discos rayaos.

## Para quién

Para quien tiene una colección física de CDs y quiere una copia digital fiel, en
particular discos viejos, rayados o con daño físico. El caso que originó el proyecto es
un CD con una esquina saltada tras una caída (First Impressions of Earth, The Strokes).

## El problema

- Una lectora de CD corrige errores por su cuenta y, cuando no puede, interpola o
  entrega basura sin avisar. Rayas, huellas y grietas producen archivos que suenan
  bien en apariencia pero no son la copia exacta del disco.
- Ripear "en seguro" (leer cada bloque varias veces, usar los punteros C2 de la
  unidad, corregir el offset del lector) reduce el problema pero no lo elimina: un
  sector ilegible sigue siendo ilegible.
- **AccurateRip** guarda checksums por pista enviados por miles de usuarios. Permite
  saber si tu copia coincide con la de los demás. Solo verifica.
- **CUETools DB (CTDB)** guarda además un registro de recuperación (paridad
  Reed-Solomon). Si tu copia difiere en pocos sectores y el disco está en la base,
  reconstruye la versión exacta. Verifica y repara.
- Discos de nicho pueden no estar en ninguna base. Ahí la única defensa es el modo
  seguro con reintentos, y subir tu resultado para el próximo que tenga ese disco.

## Principios del producto

1. **Bit-perfect o avisar claramente.** Nunca se presenta como buena una copia que
   no coincide con las bases o que tiene sectores fallidos. El estado de cada pista
   se muestra siempre.
2. **No destructivo.** Un rip no se borra ni se sobrescribe. Cuando una reparación
   reemplaza archivos, los originales se conservan en una subcarpeta.
3. **Local primero.** El audio no sale del PC. A las bases solo se envían checksums,
   y solo si el usuario lo permite.
4. **Todo configurable.** Carpeta y plantillas de nombres, formato, nivel de
   compresión, modo de lectura, velocidad, Test & Copy, reparación automática, envío a
   CTDB, expulsar al terminar, carátula, log. Con valores por defecto pensados para un
   disco dañado.
5. **Liviano.** Instalador pequeño, arranque inmediato, sin librerías de componentes
   pesadas en la interfaz.

## Lo que Rayao no es

- No es un reproductor de música.
- No es un conversor general de formatos ni un gestor de biblioteca.
- No sustituye a la lectora: un disco cuya grieta llega a la zona de datos puede ser
  irrecuperable, y girarlo a alta velocidad es peligroso. Rayao baja la velocidad y
  avisa, pero no hace milagros.
