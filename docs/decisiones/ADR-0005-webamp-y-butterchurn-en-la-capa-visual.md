# ADR-0005: Webamp y Butterchurn en la capa visual del reproductor

Estado: aceptada con condiciones, 2026-09-29, tras el vetado en
`docs/seguridad/vetado-reproductor-2026-09-28.md`. Condiciones: `webamp` fijado en 2.3.1
exacto (provenance SLSA, cero dependencias de runtime, sin scripts de instalación), entrada
`webamp/butterchurn` (Milkdrop y presets incluidos, unos 520 kB gzip) y nunca `webamp/lazy`
ni el paquete `butterchurn` por separado (su tag `latest` es de 2019 y arrastra un advisory);
Webamp reproduce el audio en la v1 (no se usa la API inestable `__customMediaClass`); una sola
instancia montada con `renderInto` porque `dispose()` filtra memoria; CSP con
`'wasm-unsafe-eval'` solo para Milkdrop. Se acepta el segundo React (19.1.0) aislado en el
bundle.

## Contexto

El reproductor de Rayao (`docs/04-reproductor.md`) debe cargar skins clásicas de
Winamp (`.wsz`) y mostrar visualizadores Milkdrop. Ambas cosas son proyectos enteros:

- Una skin `.wsz` es un zip con decenas de bitmaps y archivos de texto que definen
  regiones, cursores, colores de la playlist y del visualizador, y el comportamiento
  de cada botón. Renderizarla fielmente exige reproducir el layout de Winamp 2 píxel
  a píxel.
- Milkdrop es un motor de presets con su propio lenguaje de expresiones, shaders y
  ecuaciones por frame y por vértice. Existen miles de presets que dependen de esa
  semántica exacta.

El lineamiento global es "replicar antes que depender", con una excepción prevista:
cuando replicar sería reinventar algo enorme y crítico, se justifica una dependencia
en una ADR. En MiniMnst ya se aplicó esa excepción a la capa visual (ADR-0004 de
MiniMnst, ecosistema pmndrs): el lineamiento protege el núcleo, no la UI.

Candidatas:

- **Webamp**: reimplementación de Winamp 2 en JavaScript. Carga skins `.wsz`
  originales, expone playlist, ecualizador y una API para integrarla en una app.
  Licencia MIT.
- **Butterchurn**: implementación de Milkdrop 2 en WebGL, con un paquete de presets
  aparte. Webamp la usa como visualizador. Licencia MIT.

## Decisión propuesta

Adoptar Webamp para la ventana con skin y Butterchurn para el visualizador, ambas
solo en la capa de UI del webview, si y solo si pasan el vetado de dependencias.

Condiciones de integración, sean cuales sean los resultados del vetado:

- Las skins se cargan desde archivos que el usuario elige; Rayao no descarga skins
  ni presets por su cuenta.
- El audio lo controla el módulo Player de Rayao; Webamp recibe la fuente de audio y
  los eventos, no al revés, para que la lógica de reproducción no dependa de la skin.
- Butterchurn se alimenta de un `AnalyserNode` del `AudioContext` de Rayao.
- Se fija la versión exacta en `package.json` (`save-exact`), bajo el cooldown de 7
  días, con `allowBuilds` vacío.

## Alternativas

1. **Replicar skins y visualizador.** Fiel al lineamiento, pero son meses de trabajo
   y el resultado sería una copia peor de dos proyectos MIT maduros. Descartada para
   v1; queda como opción futura si las librerías dejan de mantenerse.
2. **Solo visualizador propio con WebGL, sin skins.** Un analizador de espectro y
   formas propias en un canvas. Cumple "replicar", cuesta días, pero no entrega lo
   pedido: ni skins reales ni Milkdrop. Es el plan B si el vetado rechaza a Webamp o
   Butterchurn.
3. **Winamp original como sidecar.** Descartada: es software propietario para Win32,
   no integrable en Tauri y contrario a "local primero" en cuanto a control del código.

## Consecuencias

- Dos dependencias grandes en la UI, con sus transitivas; el vetado debe listar el
  árbol completo y su tamaño.
- El bundle del webview crece de forma apreciable; se cargan de manera diferida
  (import dinámico) solo cuando el usuario abre el reproductor.
- Si una skin o preset revienta el render, el fallo queda contenido en el webview;
  el ripeo no se ve afectado.
- La excepción al lineamiento queda registrada aquí; el núcleo (Rust, C#) sigue sin
  dependencias nuevas.

## Criterios para aceptar

| Criterio | Umbral |
|---|---|
| Licencia | MIT o equivalente permisiva, en el paquete y en sus transitivas. |
| Scripts de instalación | Ninguno (`preinstall`, `install`, `postinstall`) en el árbol; `allowBuilds` sigue vacío. |
| Mantenimiento | Actividad en el repositorio en los últimos 12 meses y versiones publicadas con provenance cuando exista. |
| Tamaño | Justificado en el vetado; carga diferida obligatoria si supera lo razonable para una app liviana. |
| Cooldown | Versión con al menos 7 días de publicada (`minimumReleaseAge: 10080`). |
| Seguridad | Sin advisories abiertos; parseo de zip y de imágenes revisado en el vetado. |
| Aislamiento | Funciona sin acceso a red; ningún fetch a servidores propios de las librerías. |

Referencias: `docs/seguridad/vetado-reproductor-2026-09-28.md` (pendiente),
`docs/04-reproductor.md`, lineamientos de MiniMnst en el vault.

## Adenda 2026-09-29: `'unsafe-eval'` para Milkdrop

Los presets de Milkdrop que Webamp empaqueta se compilan con `new Function`
(`loadJSPreset` de Butterchurn), que el CSP bloqueaba. El usuario decidió permitir
`'unsafe-eval'` en `script-src` para que los visualizadores funcionen. Riesgo acotado y
documentado: la app no carga scripts remotos (`script-src` sigue limitado a `'self'`), la red
está restringida a los orígenes listados en `connect-src` y `img-src`, y el único código que
puede evaluar cadenas es el propio bundle empaquetado. Si más adelante Butterchurn distribuye
presets precompilados a WebAssembly, se retira este permiso.
