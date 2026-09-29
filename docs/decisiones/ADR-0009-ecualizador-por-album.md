# ADR-0009: ecualizador por álbum (réplica de Peace dentro de Rayao)

Estado: propuesta, 2026-09-29.

## Contexto

El usuario usa Peace, la interfaz gráfica de Equalizer APO, y quiere aplicar una
configuración de ecualización distinta por cada disco desde Rayao: "una réplica de Peace
dentro de Rayao para poder aplicar configs por disco".

Qué es cada cosa, verificado en la documentación de ambos proyectos:

- **Equalizer APO** es un objeto de procesamiento de audio del sistema en Windows: ecualiza
  todo lo que suena por un dispositivo. Lee `config.txt` con líneas como
  `Preamp: -6.5 dB`, `Filter 3: ON PK Fc 42 Hz Gain 4.5 dB Q 1.41`, `Filter 4: ON LS Fc
  300 Hz Gain 5.0 dB`, `GraphicEQ: 25 6; 40 4.5; 63 3`, `Channel: L R`, `Include:`,
  `Copy:` y `Delay:`. Tipos de filtro: `PK`/`Modal`/`PEQ` (paramétrico con Fc, ganancia y
  Q), `LP`, `LPQ`, `HP`, `HPQ`, `BP`, `LS`, `LSC`, `HS`, `HSC`, `NO`, `AP`.
- **Peace** es un frontal para APO: configuraciones (perfiles) con hasta 31 deslizadores,
  cada uno con frecuencia, ganancia y Q propios; preamp; objetivos por canal; atajos de
  teclado por perfil; efectos (graves, agudos, mezclas, crossfeed, balance); un panel para
  escribir comandos de APO a mano; importación de `ParametricEQ.txt` de AutoEQ. Peace
  escribe `config.txt` (y su propio `peace.txt`) para que APO lo aplique.
- **Webamp** trae el ecualizador gráfico de Winamp: 10 bandas fijas (60, 170, 310, 600,
  1 000, 3 000, 6 000, 12 000, 14 000 y 16 000 Hz) más preamp, con presets `.eqf` (valores
  de 1 a 64 por banda; el paquete `winamp-eqf` del mismo autor los parsea). Su estado vive
  en el store de Redux (`equalizer: { on, auto, sliders }`) y se controla con las acciones
  `setEqBand(band, valor 0..100)`, `setPreamp`, `toggleEq`, `SET_EQ_ON/OFF`.

Aclaración obligatoria: Rayao ecualiza **su propia reproducción** dentro de la app. No
sustituye a APO ni cambia el audio del sistema. Para el usuario esto es una ventaja
(perfiles por álbum sin tocar el sistema) y una limitación (Rayao no ecualiza Spotify ni
otros programas).

## Decisión propuesta, en dos etapas

### Etapa 1: perfiles por álbum sobre el ecualizador de 10 bandas de Webamp

1. **Perfil** = `{ preamp: dB, bands: [10 ganancias en dB, -12..+12], on: boolean, nombre }`.
   Se guarda en `<app local data>/eq-profiles.json` con dos mapas: por álbum (clave: id del
   álbum del índice) y perfiles con nombre reutilizables. Un álbum puede apuntar a un perfil
   con nombre o tener el suyo propio.
2. **Aplicación automática**: al cambiar la pista actual a otro álbum, Rayao busca su
   perfil y lo aplica a Webamp con `setEqBand`/`setPreamp`/`SET_EQ_ON`. Sin perfil, aplica
   el perfil por defecto (plano, o el que el usuario marque). Al mover un deslizador del
   skin, la UI ofrece "Guardar para este álbum".
3. **Panel propio "Ecualizador"** con los 10 deslizadores y el preamp reflejando el estado
   de Webamp (leído del store), lista de perfiles, botones Guardar para el álbum, Guardar como
   perfil, Plano, y presets clásicos de Winamp (Rock, Pop, Classical, etc. desde `.eqf`).
4. **Importar Peace/APO**: lee `config.txt` o un `peace.txt`/perfil exportado y también
   `ParametricEQ.txt` de AutoEQ. Conversión a 10 bandas: para cada banda de Webamp se
   evalúa la respuesta en magnitud de la cadena de filtros (biquads calculados con las
   fórmulas del Audio EQ Cookbook: PK, LS, HS, LP, HP, BP, NO, AP) en la frecuencia central
   de la banda, más el preamp, y se recorta al rango de -12..+12 dB. Es una aproximación
   honesta: 10 puntos fijos no reproducen un filtro estrecho (Q alto) ni pendientes de
   corte; el importador muestra la curva original y la aproximada superpuestas y avisa cuando
   la diferencia máxima supera 3 dB.
5. **Exportar a APO**: `config.txt` con `Preamp:` y una línea `GraphicEQ:` con los 10 puntos
   (APO interpola en escala logarítmica), para que el usuario pueda llevar un perfil de
   Rayao a Peace.
6. Pruebas: parser de `config.txt` (todas las variantes de `Filter`, `Preamp`, `GraphicEQ`,
   comentarios, unidades con y sin espacio), cálculo de biquads y de la curva, conversión a
   10 bandas con casos conocidos (un PK de +6 dB en 1 kHz con Q 1.41 debe dar +6 en la banda
   de 1 000 y menos de 1 dB en 310 y 3 000), exportación y su relectura, todo validado por
   mutación.

### Etapa 2: ecualizador paramétrico propio (réplica fiel)

Cadena de `BiquadFilterNode` de Web Audio (hasta 31 filtros con tipo, Fc, ganancia y Q,
más `GainNode` de preamp y balance) insertada entre la fuente de audio y la salida. Requiere
que el audio pase por un grafo propio: o bien `__customMediaClass` de Webamp (API marcada
como inestable; se fija la versión 2.3.1 y se cubre con pruebas de integración) o el motor
de reproducción propio previsto en ADR-0005 punto 6. Con esto la UI puede replicar Peace de
verdad: deslizadores paramétricos, curva de respuesta en tiempo real, perfiles por álbum
sin pérdida y exportación e importación exactas de `config.txt`. Se decide al terminar la
etapa 1 y tras medir el costo del grafo propio.

## Alternativas descartadas

- **Escribir en el `config.txt` de APO desde Rayao** para ecualizar el sistema por álbum:
  modifica la instalación de otro programa, requiere que APO esté instalado, afecta a todo
  el audio del PC y choca con "no destructivo por defecto". Podría ofrecerse más adelante
  como exportación manual, nunca como escritura automática.
- **Solo presets globales** (sin perfil por álbum): no cubre la petición.

## Consecuencias

- Nuevo módulo `src/player/eq/` (modelo, parser APO, conversión, panel) y comandos Rust
  para leer y guardar `eq-profiles.json`, sin dependencias nuevas.
- El estado del EQ de Webamp se lee y escribe a través de su store de Redux, que es API
  interna (igual que el toggle de Milkdrop): riesgo aceptado con versión fijada.
- Documentar en el panel, con una frase, que Rayao ecualiza su reproducción y no el sistema.
