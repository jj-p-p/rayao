// Pruebas del modelo de ecualización (sin dependencias):
//   node src/player/eq/eq.test.ts
// Se validan por mutación con scripts/mutation-check.sh (sección eq).

import {
  albumIdForTrack,
  biquadFor,
  biquadMagnitudeDb,
  bandwidthToQ,
  clampDb,
  clampProfile,
  dbToEqf,
  describeApproximation,
  eqfToDb,
  EQ_BANDS,
  flatProfile,
  fromApoConfig,
  graphicEqDb,
  isFlat,
  normalizeProfiles,
  parseApoConfig,
  responseDb,
  toApoConfig,
  WINAMP_PRESETS,
} from "./model.ts";
import { applyProfile, dbToSlider, readProfile, sliderToDb, type EqStoreLike } from "./webampEq.ts";

declare const process: { exit(code: number): never };

let passed = 0;
let failed = 0;
const queue: Array<Promise<void>> = [];

function it(name: string, fn: () => void | Promise<void>): void {
  queue.push(
    Promise.resolve()
      .then(fn)
      .then(() => {
        passed++;
        console.log("ok   " + name);
      })
      .catch((err) => {
        failed++;
        console.log("FAIL " + name);
        console.log("     " + (err instanceof Error ? err.message : String(err)));
      }),
  );
}

function eq<T>(actual: T, expected: T, msg = "") {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  if (a !== b) throw new Error(`${msg} esperado ${b}, obtenido ${a}`);
}

function assert(cond: unknown, msg: string) {
  if (!cond) throw new Error(msg);
}

function close(actual: number, expected: number, tol: number, msg = "") {
  if (Math.abs(actual - expected) > tol) throw new Error(`${msg} esperado ${expected}±${tol}, obtenido ${actual}`);
}

// ---------------------------------------------------------------- modelo

it("clampDb acota a -12..12, redondea a décimas y convierte basura en 0", () => {
  eq(clampDb(4.26), 4.3);
  eq(clampDb(40), 12);
  eq(clampDb(-40), -12);
  eq(clampDb("3.5"), 3.5);
  eq(clampDb(Number.NaN), 0);
  eq(clampDb(undefined), 0);
});

it("clampProfile rellena diez bandas, nombra y conserva la fuente válida", () => {
  const p = clampProfile({ name: " ", preamp: 99, bands: [1, 2], source: "peace" }, "X");
  eq(p.name, "X");
  eq(p.preamp, 12);
  eq(p.bands.length, 10);
  eq(p.bands[1], 2);
  eq(p.bands[9], 0);
  eq(p.source, "peace");
  eq(clampProfile({ source: "otro" as never }).source, undefined);
  assert(isFlat(flatProfile()), "el perfil plano es plano");
  assert(!isFlat({ ...flatProfile(), preamp: 1 }), "un preamp distinto de 0 no es plano");
});

it("eqfToDb y dbToEqf: 33 es 0 dB, 64 es +12, 1 es -12, e invierten entre sí", () => {
  eq(eqfToDb(33), 0.2);
  eq(eqfToDb(64), 12);
  eq(eqfToDb(1), -12);
  eq(dbToEqf(0), 33);
  eq(dbToEqf(12), 64);
  eq(dbToEqf(-12), 1);
  for (const v of [1, 10, 33, 50, 64]) close(dbToEqf(eqfToDb(v)), v, 1, "round trip eqf " + v);
});

it("los presets de Winamp están en rango y Rock realza graves y agudos", () => {
  eq(WINAMP_PRESETS.length, 15);
  for (const p of WINAMP_PRESETS) {
    eq(p.bands.length, 10, p.name);
    assert(p.bands.every((b) => b >= -12 && b <= 12), p.name + " fuera de rango");
  }
  const rock = WINAMP_PRESETS.find((p) => p.name === "Rock")!;
  assert(rock.bands[0] > 3 && rock.bands[9] > 5 && rock.bands[3] < -4, "curva Rock: " + rock.bands.join(","));
});

// ---------------------------------------------------------------- parser APO

it("parseApoConfig lee preamp, filtros con y sin índice, mayúsculas, comas y OFF", () => {
  const text = [
    "# comentario",
    "Preamp: -6,5 dB",
    "Filter 1: ON PK Fc 1000 Hz Gain -3 dB Q 1.41",
    "filter: on peq fc 2,5 khz gain 4 db q 2",
    "Filter 3: OFF LS Fc 100 Hz Gain 6 dB",
    "Filter 4: ON HS Fc 8000 Hz Gain -2 dB Q 0.7",
    "Filter 5: ON LP Fc 12000 Hz",
    "Filter 6: ON PK Fc 300 Hz Gain 2 dB BW Oct 1",
    "Channel: L R",
    "Filter 7: ON XX Fc 300 Hz Gain 2 dB",
    "",
  ].join("\n");
  const c = parseApoConfig(text);
  eq(c.preamp, -6.5);
  eq(c.filters.length, 6);
  eq(c.filters[0], { index: 1, on: true, type: "PK", fc: 1000, gain: -3, q: 1.41, raw: "Filter 1: ON PK Fc 1000 Hz Gain -3 dB Q 1.41" });
  eq(c.filters[1].type, "PK");
  eq(c.filters[1].fc, 2500);
  eq(c.filters[1].index, null);
  eq(c.filters[2].on, false);
  eq(c.filters[3].type, "HS");
  eq(c.filters[4].type, "LP");
  eq(c.filters[4].q, null);
  close(c.filters[5].q!, bandwidthToQ(1), 1e-9, "BW Oct 1 -> Q 1.414");
  eq(c.graphicEq, null);
  eq(c.ignored, ["Channel: L R", "Filter 7: ON XX Fc 300 Hz Gain 2 dB"]);
});

it("parseApoConfig lee GraphicEQ y lo ordena por frecuencia", () => {
  const c = parseApoConfig("GraphicEQ: 1000 -3; 60 2,5; 16000 1");
  eq(c.graphicEq, [
    [60, 2.5],
    [1000, -3],
    [16000, 1],
  ]);
});

it("bandwidthToQ: una octava es Q 1.414", () => {
  close(bandwidthToQ(1), 1.4142, 0.001);
});

// ---------------------------------------------------------------- respuesta

it("un PK de -6 dB en 1 kHz baja 6 dB en su centro y mucho menos en las bandas vecinas", () => {
  const f = { index: 1, on: true, type: "PK" as const, fc: 1000, gain: -6, q: 1.41, raw: "" };
  const bq = biquadFor(f);
  close(biquadMagnitudeDb(bq, 1000), -6, 0.05, "centro");
  const at310 = biquadMagnitudeDb(bq, 310);
  const at3000 = biquadMagnitudeDb(bq, 3000);
  assert(at310 > -1.2 && at310 < 0, "310 Hz apenas afectado: " + at310);
  assert(at3000 > -1.2 && at3000 < 0, "3 kHz apenas afectado: " + at3000);
  close(biquadMagnitudeDb(bq, 30), 0, 0.05, "lejos del centro no hay cambio");
});

it("estantes y cortes se comportan: LS sube los graves, HP corta los graves", () => {
  const ls = biquadFor({ index: 1, on: true, type: "LS", fc: 200, gain: 6, q: null, raw: "" });
  close(biquadMagnitudeDb(ls, 30), 6, 0.3, "LS en la banda de paso");
  close(biquadMagnitudeDb(ls, 8000), 0, 0.2, "LS fuera de la banda");
  const hp = biquadFor({ index: 1, on: true, type: "HP", fc: 200, gain: 0, q: null, raw: "" });
  assert(biquadMagnitudeDb(hp, 40) < -20, "HP atenúa fuerte por debajo de Fc");
  close(biquadMagnitudeDb(hp, 5000), 0, 0.2, "HP transparente arriba");
});

it("responseDb suma solo filtros activos y la curva GraphicEQ", () => {
  const c = parseApoConfig("Filter 1: ON PK Fc 1000 Hz Gain -6 dB Q 1.41\nFilter 2: OFF PK Fc 1000 Hz Gain -6 dB Q 1.41\nGraphicEQ: 20 1; 20000 1");
  close(responseDb(c, 1000), -5, 0.1, "un PK activo más 1 dB de la curva");
});

it("graphicEqDb interpola en escala logarítmica y es plana fuera de los puntos", () => {
  const pts: Array<[number, number]> = [
    [100, 0],
    [1000, 10],
  ];
  close(graphicEqDb(pts, 316.2), 5, 0.05, "la media geométrica está a mitad de camino");
  eq(graphicEqDb(pts, 10), 0);
  eq(graphicEqDb(pts, 20000), 10);
  eq(graphicEqDb([], 500), 0);
});

// ---------------------------------------------------------------- importación y exportación

it("fromApoConfig aproxima un PK en 1 kHz: la banda de 1k baja más que las vecinas", () => {
  const { profile, report } = fromApoConfig("Preamp: -2 dB\nFilter 1: ON PK Fc 1000 Hz Gain -6 dB Q 1.41");
  eq(profile.preamp, -2);
  eq(profile.source, "apo");
  const i1k = EQ_BANDS.indexOf(1000);
  close(profile.bands[i1k], -6, 0.1, "banda de 1k");
  assert(profile.bands[i1k] < profile.bands[i1k - 1] && profile.bands[i1k] < profile.bands[i1k + 1], "vecinas menos afectadas");
  eq(report.filters, 1);
  eq(report.clippedBands, []);
  assert(report.maxDeviationDb >= 0 && report.maxDeviationDb < 6, "desviación calculada: " + report.maxDeviationDb);
});

it("fromApoConfig recorta a +-12 dB y lo reporta; detecta Peace por el texto", () => {
  const { profile, report } = fromApoConfig("# Peace\nFilter 1: ON LS Fc 400 Hz Gain 20 dB");
  eq(profile.bands[0], 12);
  assert(report.clippedBands.includes(60), "60 Hz recortado");
  eq(profile.source, "peace");
});

it("describeApproximation es honesta: casi exacta, aceptable o con pérdidas, más recortes e ignoradas", () => {
  const base = { filters: 1, ignored: [], maxDeviationDb: 0.4, worstFrequency: 500, clippedBands: [] };
  assert(describeApproximation(base).includes("casi exacta"), "0.4 dB es casi exacta");
  assert(describeApproximation({ ...base, maxDeviationDb: 2.5 }).includes("aceptable"), "2.5 dB aceptable");
  const bad = describeApproximation({ ...base, maxDeviationDb: 7.2, clippedBands: [60], ignored: ["Channel: L"] });
  assert(bad.includes("no reproducen") && bad.includes("60 Hz") && bad.includes("ignoradas: 1"), bad);
  assert(describeApproximation({ ...base, filters: 0 }).includes("solo se toma el preamp"), "sin filtros");
});

it("toApoConfig exporta preamp y GraphicEQ, y volver a importarlo reproduce el perfil", () => {
  const p = { name: "Mío", preamp: -3.5, bands: [4, 2.5, 0, -1, -2, 0, 1, 3, 3, 3.5] };
  const text = toApoConfig(p);
  assert(text.includes("Preamp: -3.5 dB"), text);
  assert(text.includes("GraphicEQ: 60 4; 170 2.5; 310 0; 600 -1; 1000 -2; 3000 0; 6000 1; 12000 3; 14000 3; 16000 3.5"), text);
  const back = fromApoConfig(text);
  eq(back.profile.preamp, -3.5);
  eq(back.profile.bands, p.bands);
  eq(back.report.maxDeviationDb, 0);
});

// ---------------------------------------------------------------- perfiles y álbumes

it("normalizeProfiles descarta claves vacías, nombra presets por su clave y acota", () => {
  const n = normalizeProfiles({
    byAlbum: { "": { bands: [] }, a1: { name: "", preamp: 50, bands: [1] } },
    presets: { Rock: { name: "otro", bands: [] } },
    global: { bands: [3] },
  });
  eq(Object.keys(n.byAlbum), ["a1"]);
  eq(n.byAlbum.a1.preamp, 12);
  eq(n.byAlbum.a1.name, "Álbum");
  eq(n.presets.Rock.name, "Rock");
  eq(n.global?.bands[0], 3);
  eq(normalizeProfiles(null), { byAlbum: {}, presets: {}, global: null });
});

it("albumIdForTrack encuentra el álbum por la ruta de la pista", () => {
  const albums = [
    { id: "a", tracks: [{ path: "x\\1.flac" }] },
    { id: "b", tracks: [{ path: "y\\1.flac" }, { path: "y\\2.flac" }] },
  ];
  eq(albumIdForTrack(albums, "y\\2.flac"), "b");
  eq(albumIdForTrack(albums, "z\\1.flac"), null);
  eq(albumIdForTrack(albums, null), null);
});

// ---------------------------------------------------------------- puente con Webamp

it("dbToSlider y sliderToDb: 0 dB es 50, +12 es 100, -12 es 0, e invierten", () => {
  eq(dbToSlider(0), 50);
  eq(dbToSlider(12), 100);
  eq(dbToSlider(-12), 0);
  eq(dbToSlider(99), 100);
  eq(sliderToDb(50), 0);
  eq(sliderToDb(100), 12);
  eq(sliderToDb(0), -12);
  eq(sliderToDb(Number.NaN), 0);
  for (const v of [-12, -3, 0, 4.5, 12]) close(sliderToDb(dbToSlider(v)), v, 0.15, "round trip " + v);
});

interface FakeStore extends EqStoreLike {
  getState(): { equalizer: { on: boolean; auto: boolean; sliders: Record<string, number> } };
  actions: unknown[];
}

function fakeStore(): FakeStore {
  const sliders: Record<string, number> = { preamp: 50 };
  for (const b of EQ_BANDS) sliders[String(b)] = 50;
  const state = { equalizer: { on: false, auto: false, sliders } };
  const actions: unknown[] = [];
  return {
    actions,
    getState: () => state,
    dispatch: (a) => {
      actions.push(a);
      if (a.type === "SET_BAND_VALUE" && a.band !== undefined && a.value !== undefined) sliders[String(a.band)] = a.value;
      if (a.type === "SET_EQ_ON") state.equalizer.on = true;
      if (a.type === "SET_EQ_OFF") state.equalizer.on = false;
    },
    subscribe: () => () => {},
  };
}

it("applyProfile fija las diez bandas y el preamp y enciende el EQ si no es plano", () => {
  const store = fakeStore();
  const p = { name: "p", preamp: -3, bands: [6, 0, 0, 0, 0, 0, 0, 0, 0, -6] };
  applyProfile(store, p);
  eq(store.getState().equalizer.sliders["60"], 75);
  eq(store.getState().equalizer.sliders["16000"], 25);
  eq(store.getState().equalizer.sliders["preamp"], 38);
  assert(store.getState().equalizer.on, "EQ encendido");
  const flat = fakeStore();
  applyProfile(flat, flatProfile());
  assert(!flat.getState().equalizer.on, "un perfil plano no enciende el EQ");
});

it("readProfile devuelve lo que hay en el store, incluido el preamp", () => {
  const store = fakeStore();
  store.dispatch({ type: "SET_BAND_VALUE", band: 1000, value: 100 });
  store.dispatch({ type: "SET_BAND_VALUE", band: "preamp", value: 0 });
  const p = readProfile(store, "x");
  eq(p.name, "x");
  eq(p.bands[EQ_BANDS.indexOf(1000)], 12);
  eq(p.preamp, -12);
  eq(p.bands[0], 0);
});

Promise.all(queue).then(() => {
  console.log(`\n${passed} pruebas ok, ${failed} fallidas`);
  if (failed > 0) process.exit(1);
});
