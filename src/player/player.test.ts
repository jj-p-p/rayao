// Pruebas de la lógica pura del reproductor: parser LRC, cursor de línea,
// caché y política de reintentos de letras, agrupación de biblioteca y
// conversión a pistas de Webamp.
//
// Sin dependencias: mini runner propio. Ejecutar desde la raíz del repo con
//   node src/player/player.test.ts

import { activeLineIndex, formatLrc, parseLrc, centeredScrollTop } from "./lrc.ts";
import { cacheKey, LyricsResolver, nextDelayMs, parseCacheEntry, pickSearchHit, CACHE_TTL_MS, ERROR_TTL_MS, type Backend, type Http, type Clock, type LrclibHit } from "./lyrics.ts";
import { clampVolume, skinBlob } from "./webampHost.ts";
import { captureLayout, clampMoved, defaultLayout, fitToStage, parseLayout, positionsOf, rescaleLayout, sameLayout, toWebampWindowLayout, windowPixelSize, type PlayerLayout, type WebampWindowsState } from "./webampLayout.ts";
import { captureSession, parseSession, restorable } from "./session.ts";
import { latestOnly, reconcileVolume, scaleFromDoubled, wheelStep, withoutSongTitle } from "./webampSync.ts";
import { clampMenuPosition, nextEnabledIndex } from "../components/menuLogic.ts";
import { fileNameFromUrl, fromPlaylist, moveId, pathFromAssetUrl, removeIds, totalDuration } from "./queue/queue.ts";
import { dirOf, isAbsolutePath, parseM3u, resolveEntryPath, serializeM3u } from "./queue/m3u.ts";
import { shortcutFor } from "./shortcuts.ts";
import { formatFormat } from "./format.ts";
import { acceptableSize, buildBrowseQuery, buildSearchQuery, clampFirst, createMuseumClient, encodeHeaderValue, filterNsfw, formatSize, mapResponse, mapSkin, nextAllowedAt, MAX_PAGE, MIN_GAP_MS, type MuseumSkin } from "./skins/museum.ts";
import { filterAlbums, findAlbumByFolder, groupByArtist, sortName, sortTracks, toWebampTracks, trackForUrl } from "./library.ts";
import { mergeSettings, DEFAULT_SETTINGS } from "../settings.ts";
import type { Album, LibraryIndex, Track } from "./types.ts";

declare const process: { exit(code: number): never };

let passed = 0;
let failed = 0;

function test(name: string, fn: () => void | Promise<void>): Promise<void> {
  return Promise.resolve()
    .then(fn)
    .then(() => {
      passed++;
      console.log("ok   " + name);
    })
    .catch((err) => {
      failed++;
      console.log("FAIL " + name);
      console.log("     " + (err instanceof Error ? err.message : String(err)));
    });
}

function ok(condition: boolean, msg = "") {
  if (!condition) throw new Error(msg || "se esperaba verdadero");
}

function eq<T>(actual: T, expected: T, msg = "") {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  if (a !== b) throw new Error(`${msg} esperado ${b}, obtenido ${a}`);
}

function assert(cond: unknown, msg: string) {
  if (!cond) throw new Error(msg);
}

function track(over: Partial<Track> = {}): Track {
  return {
    path: "C:\\Music\\A\\01. Uno.flac",
    title: "Uno",
    artist: "Artista",
    album: "Disco",
    albumArtist: null,
    year: "1999",
    trackNumber: 1,
    discNumber: 1,
    durationSeconds: 200,
    sampleRate: 44100,
    bitsPerSample: 16,
    channels: 2,
    hasLyrics: false,
    ...over,
  };
}

function album(over: Partial<Album> = {}): Album {
  return { id: "a1", artist: "Artista", title: "Disco", year: "1999", folder: "C:\\Music\\A", coverPath: null, tracks: [track()], ...over };
}

const tests: Array<() => Promise<void>> = [];
const it = (name: string, fn: () => void | Promise<void>) => tests.push(() => test(name, fn));

// ---------------------------------------------------------------- LRC

it("parseLrc lee marcas múltiples, metadatos y centésimas o milésimas", () => {
  const doc = parseLrc("[ar:Artista]\n[ti:Uno]\n[00:01.50]Hola\n[00:10.5][00:20.005]Coro\n\n[01:00.00]Fin");
  eq(doc.meta, { ar: "Artista", ti: "Uno" });
  eq(doc.synced, true);
  eq(
    doc.lines.map((l) => [Number(l.time.toFixed(3)), l.text]),
    [
      [1.5, "Hola"],
      [10.5, "Coro"],
      [20.005, "Coro"],
      [60, "Fin"],
    ],
  );
});

it("parseLrc aplica [offset:] (positivo adelanta la letra) y ordena por tiempo", () => {
  // Convención LRCLIB/MiniLyrics: tiempo efectivo = marca - offset.
  const doc = parseLrc("[offset:+500]\n[00:05.00]B\n[00:02.00]A");
  eq(
    doc.lines.map((l) => [l.time, l.text]),
    [
      [1.5, "A"],
      [4.5, "B"],
    ],
  );
  const late = parseLrc("[offset:-500]\n[00:02.00]A");
  eq(late.lines[0].time, 2.5, "offset negativo retrasa");
  const neg = parseLrc("[offset:5000]\n[00:02.00]A");
  eq(neg.lines[0].time, 0, "nunca negativo");
});

it("parseLrc descarta líneas sin marca cuando el documento está sincronizado", () => {
  const doc = parseLrc("[00:01.00]a\nComentario suelto\n[00:02.00]b");
  eq(doc.synced, true);
  eq(doc.lines.map((l) => l.text), ["a", "b"]);
});

it("parseLrc sin marcas devuelve texto plano sin sincronizar", () => {
  const doc = parseLrc("Primera línea\nSegunda");
  eq(doc.synced, false);
  eq(doc.lines.map((l) => l.text), ["Primera línea", "Segunda"]);
  eq(doc.lines.map((l) => l.time), [-1, -1]);
});

it("activeLineIndex devuelve la última línea alcanzada", () => {
  const lines = parseLrc("[00:01.00]a\n[00:05.00]b\n[00:09.00]c").lines;
  eq(activeLineIndex(lines, 0), -1);
  eq(activeLineIndex(lines, 1), 0);
  eq(activeLineIndex(lines, 4.99), 0);
  eq(activeLineIndex(lines, 5), 1);
  eq(activeLineIndex(lines, 100), 2);
  eq(activeLineIndex(lines, Number.NaN), -1);
  eq(activeLineIndex(parseLrc("solo texto").lines, 3), -1, "sin sincronizar");
});

it("formatLrc regenera un LRC legible que parseLrc reconoce", () => {
  const doc = parseLrc("[ti:Uno]\n[00:01.50]Hola\n[01:02.25]Fin");
  const text = formatLrc(doc);
  eq(text, "[ti:Uno]\n[00:01.50]Hola\n[01:02.25]Fin");
  eq(parseLrc(text).lines, doc.lines);
});

// ---------------------------------------------------------------- letras

it("cacheKey normaliza mayúsculas, espacios y redondea la duración", () => {
  eq(cacheKey({ artist: " The Smiths ", title: "Asleep", album: "Louder", durationSeconds: 199.6 }), "the smiths|asleep|louder|200");
  eq(cacheKey({ artist: "the smiths", title: "asleep", album: "louder", durationSeconds: 200.4 }), "the smiths|asleep|louder|200");
});

it("parseCacheEntry descarta entradas vencidas o corruptas", () => {
  const now = 1_000_000_000_000;
  const fresh = JSON.stringify({ at: now - 1000, source: "lrclib", synced: "[00:01.00]x", plain: "x", notFound: false });
  eq(parseCacheEntry(fresh, now)?.synced, "[00:01.00]x");
  const old = JSON.stringify({ at: now - CACHE_TTL_MS - 1, source: "lrclib", synced: null, plain: "x", notFound: false });
  eq(parseCacheEntry(old, now), null);
  eq(parseCacheEntry("{no json", now), null);
  eq(parseCacheEntry(null, now), null);
  const nf = JSON.stringify({ at: now, source: "lrclib", synced: null, plain: null, notFound: true });
  eq(parseCacheEntry(nf, now)?.notFound, true);
});

it("nextDelayMs respeta 300 ms entre llamadas y Retry-After en 429", () => {
  eq(nextDelayMs({ status: 200, retryAfter: null, lastRequestAt: null, now: 10_000 }), 0);
  eq(nextDelayMs({ status: 200, retryAfter: null, lastRequestAt: 9_900, now: 10_000 }), 200);
  eq(nextDelayMs({ status: 200, retryAfter: null, lastRequestAt: 9_000, now: 10_000 }), 0);
  eq(nextDelayMs({ status: 429, retryAfter: "3", lastRequestAt: 9_900, now: 10_000 }), 3000);
  eq(nextDelayMs({ status: 429, retryAfter: null, lastRequestAt: null, now: 10_000 }), 5000);
  const date = new Date(10_000 + 7000).toUTCString();
  const d = nextDelayMs({ status: 429, retryAfter: date, lastRequestAt: null, now: 10_000 });
  assert(d >= 6000 && d <= 7000, "fecha Retry-After -> ~7 s, obtenido " + d);
});

it("pickSearchHit prefiere duración cercana y letra sincronizada", () => {
  const hits: LrclibHit[] = [
    { id: 1, trackName: "x", artistName: "a", albumName: "b", duration: 300, instrumental: false, plainLyrics: "lejos", syncedLyrics: "[00:01.00]lejos" },
    { id: 2, trackName: "x", artistName: "a", albumName: "b", duration: 201, instrumental: false, plainLyrics: "cerca plano", syncedLyrics: null },
    { id: 3, trackName: "x", artistName: "a", albumName: "b", duration: 199, instrumental: false, plainLyrics: "cerca", syncedLyrics: "[00:01.00]cerca" },
  ];
  eq(pickSearchHit(hits, { durationSeconds: 200 })?.id, 3);
  eq(pickSearchHit(hits.slice(0, 2), { durationSeconds: 200 })?.id, 2, "cercana aunque sea plana");
  eq(pickSearchHit([hits[0]], { durationSeconds: 200 })?.id, 1, "sin cercanas, cualquiera");
  eq(pickSearchHit([], { durationSeconds: 200 }), null);
});

function fakeWorld(opts: { embedded?: { plain: string | null; synced: string | null } | null; cache?: Record<string, string>; responses?: Array<{ status: number; body: unknown; retryAfter?: string; throws?: boolean }> }) {
  const cache = new Map(Object.entries(opts.cache ?? {}));
  const calls: string[] = [];
  const sleeps: number[] = [];
  let t = 1_000_000;
  const backend: Backend = {
    embedded: async () => opts.embedded ?? null,
    cacheGet: async (k) => cache.get(k) ?? null,
    cacheSet: async (k, v) => {
      cache.set(k, v);
    },
  };
  const queue = [...(opts.responses ?? [])];
  const http: Http = {
    get: async (url) => {
      calls.push(url);
      const r = queue.shift() ?? { status: 404, body: null };
      if (r.throws) throw new TypeError("Failed to fetch");
      return { status: r.status, headers: { get: (n: string) => (n === "Retry-After" ? (r.retryAfter ?? null) : null) }, json: async () => r.body };
    },
  };
  const clock: Clock = {
    now: () => t,
    sleep: async (ms) => {
      sleeps.push(ms);
      t += ms;
    },
  };
  return { backend, http, clock, calls, sleeps, cache };
}

it("LyricsResolver usa la letra incrustada sin tocar la red", async () => {
  const w = fakeWorld({ embedded: { plain: "texto", synced: null } });
  const r = new LyricsResolver(w.backend, w.http, w.clock, { useLrclib: true });
  const res = await r.resolve(track());
  eq(res, { source: "embedded", synced: null, plain: "texto" });
  eq(w.calls.length, 0);
});

it("LyricsResolver sirve desde caché y no consulta si el proveedor está apagado", async () => {
  const key = cacheKey(track());
  const w = fakeWorld({ cache: { [key]: JSON.stringify({ at: 1_000_000, source: "lrclib", synced: "[00:01.00]a", plain: "a", notFound: false }) } });
  const r = new LyricsResolver(w.backend, w.http, w.clock, { useLrclib: false });
  const res = await r.resolve(track());
  eq(res.source, "cache");
  eq(w.calls.length, 0);
  const off = new LyricsResolver(fakeWorld({}).backend, w.http, w.clock, { useLrclib: false });
  const none = await off.resolve(track({ title: "otra" }));
  eq(none.source, "none");
  eq(w.calls.length, 0, "apagado: ninguna llamada");
});

it("LyricsResolver consulta /api/get, cae a /api/search y guarda en caché", async () => {
  const w = fakeWorld({
    responses: [
      { status: 404, body: null },
      { status: 200, body: [{ id: 9, trackName: "Uno", artistName: "Artista", albumName: "Disco", duration: 200, instrumental: false, plainLyrics: "p", syncedLyrics: "[00:01.00]s" }] },
    ],
  });
  const r = new LyricsResolver(w.backend, w.http, w.clock, { useLrclib: true });
  const res = await r.resolve(track());
  eq(res.source, "lrclib");
  eq(res.synced, "[00:01.00]s");
  assert(w.calls[0].startsWith("https://lrclib.net/api/get?"), "primero get");
  assert(w.calls[1].startsWith("https://lrclib.net/api/search?"), "luego search");
  assert(w.calls[0].includes("duration=200"), "duración redondeada");
  const cached = w.cache.get(cacheKey(track()));
  assert(cached && JSON.parse(cached).synced === "[00:01.00]s", "guardado en caché");
  eq(w.sleeps, [300], "300 ms entre las dos llamadas");
});

it("LyricsResolver recuerda un 'no encontrado' y no vuelve a llamar salvo con force", async () => {
  const w = fakeWorld({ responses: [{ status: 404, body: null }, { status: 200, body: [] }, { status: 404, body: null }, { status: 200, body: [] }] });
  const r = new LyricsResolver(w.backend, w.http, w.clock, { useLrclib: true });
  const first = await r.resolve(track());
  eq(first.notFound, true);
  eq(w.calls.length, 2);
  const second = await r.resolve(track());
  eq(second.notFound, true);
  eq(w.calls.length, 2, "sin nuevas llamadas");
  await r.resolve(track(), true);
  eq(w.calls.length, 4, "force vuelve a consultar");
});

it("LyricsResolver no confunde un fallo de red con un 'no encontrado'", async () => {
  const w = fakeWorld({ responses: [{ status: 0, body: null, throws: true }] });
  const r = new LyricsResolver(w.backend, w.http, w.clock, { useLrclib: true });
  const res = await r.resolve(track());
  eq(res.source, "error");
  assert(res.error && res.error.includes("LRCLIB"), "explica el fallo");
  eq(res.notFound, undefined, "no es un miss");
  const cached = w.cache.get(cacheKey(track()));
  assert(cached, "se recuerda brevemente");
  const entry = JSON.parse(cached!) as { notFound: boolean; ttl: number; source: string };
  eq(entry.notFound, false, "nunca se cachea como no encontrado");
  eq(entry.source, "error");
  eq(entry.ttl, ERROR_TTL_MS);
  // Dentro del TTL corto se responde desde caché sin llamar; pasado, se reintenta solo.
  eq(w.calls.length, 1);
  const again = await r.resolve(track());
  eq(again.source, "error");
  eq(w.calls.length, 1, "sin llamada dentro del TTL de error");
  assert(parseCacheEntry(cached!, 1_000_000 + ERROR_TTL_MS + 1) === null, "expira a los 10 minutos");
  assert(ERROR_TTL_MS < CACHE_TTL_MS, "TTL de error mucho menor que el de un miss real");
});

it("LyricsResolver cachea un 404 real como no encontrado por 7 días", async () => {
  const w = fakeWorld({ responses: [{ status: 404, body: null }, { status: 200, body: [] }] });
  const r = new LyricsResolver(w.backend, w.http, w.clock, { useLrclib: true });
  const res = await r.resolve(track());
  eq(res.source, "none");
  eq(res.notFound, true);
  const entry = JSON.parse(w.cache.get(cacheKey(track()))!) as { notFound: boolean; ttl?: number };
  eq(entry.notFound, true);
  eq(entry.ttl, undefined, "TTL por defecto (7 días)");
});

it("LyricsResolver trata un 5xx persistente y un 429 agotado como fallo, no como miss", async () => {
  const w = fakeWorld({ responses: [{ status: 503, body: null, retryAfter: "1" }, { status: 503, body: null }] });
  const r = new LyricsResolver(w.backend, w.http, w.clock, { useLrclib: true });
  const res = await r.resolve(track());
  eq(res.source, "error");
  assert(res.error && res.error.includes("503"), "menciona el estado");
  eq(w.sleeps, [1000], "esperó Retry-After antes del reintento");
  const entry = JSON.parse(w.cache.get(cacheKey(track()))!) as { notFound: boolean; ttl: number };
  eq(entry.notFound, false);
  eq(entry.ttl, ERROR_TTL_MS);

  const w2 = fakeWorld({ responses: [{ status: 429, body: null, retryAfter: "2" }, { status: 429, body: null }] });
  const r2 = new LyricsResolver(w2.backend, w2.http, w2.clock, { useLrclib: true });
  const res2 = await r2.resolve(track());
  eq(res2.source, "error");
  assert(res2.error && res2.error.includes("esperar"), "explica el límite");
});

it("skinBlob envuelve ArrayBuffer y Uint8Array sin copiar a number[]", () => {
  const buf = new Uint8Array([80, 75, 3, 4]).buffer;
  const a = skinBlob(buf);
  const b = skinBlob(new Uint8Array(buf));
  eq(a.size, 4);
  eq(b.size, 4);
  eq(a.type, "application/zip");
});

it("LyricsResolver espera Retry-After ante un 429 y reintenta una vez", async () => {
  const w = fakeWorld({
    responses: [
      { status: 429, body: null, retryAfter: "2" },
      { status: 200, body: { id: 1, trackName: "Uno", artistName: "Artista", albumName: "Disco", duration: 200, instrumental: false, plainLyrics: "p", syncedLyrics: null } },
    ],
  });
  const r = new LyricsResolver(w.backend, w.http, w.clock, { useLrclib: true });
  const res = await r.resolve(track());
  eq(res.source, "lrclib");
  eq(res.plain, "p");
  eq(w.calls.length, 2);
  eq(w.sleeps, [2000]);
});

// ---------------------------------------------------------------- biblioteca

it("sortName ignora el artículo inicial y los acentos", () => {
  eq(sortName("The Smiths"), "smiths");
  eq(sortName("Los Prisioneros"), "prisioneros");
  eq(sortName("Ángel"), "angel");
});

it("groupByArtist agrupa sin distinguir mayúsculas y ordena por año", () => {
  const groups = groupByArtist([
    album({ id: "1", artist: "the smiths", title: "B", year: "1986" }),
    album({ id: "2", artist: "Abba", title: "Z", year: "1976" }),
    album({ id: "3", artist: "The Smiths", title: "A", year: "1984" }),
  ]);
  eq(groups.map((g) => g.artist), ["Abba", "the smiths"]);
  eq(groups[1].albums.map((a) => a.id), ["3", "1"]);
});

it("filterAlbums busca por artista, álbum y pista, sin acentos y por términos", () => {
  const albums = [album({ id: "1", title: "Canción", tracks: [track({ title: "Asleep" })] }), album({ id: "2", artist: "Otro", title: "Disco dos" })];
  eq(filterAlbums(albums, "cancion").map((a) => a.id), ["1"]);
  eq(filterAlbums(albums, "asleep artista").map((a) => a.id), ["1"]);
  eq(filterAlbums(albums, "dos otro").map((a) => a.id), ["2"]);
  eq(filterAlbums(albums, "asleep otro").length, 0, "todos los términos deben coincidir en el mismo álbum");
  eq(filterAlbums(albums, "   ").length, 2);
  eq(filterAlbums(albums, "nada").length, 0);
});

it("sortTracks ordena por disco, número y ruta", () => {
  const t = sortTracks([
    track({ path: "c", discNumber: 2, trackNumber: 1 }),
    track({ path: "b", discNumber: 1, trackNumber: 2 }),
    track({ path: "a", discNumber: null, trackNumber: 2 }),
    track({ path: "d", discNumber: 1, trackNumber: 1 }),
  ]);
  eq(t.map((x) => x.path), ["d", "a", "b", "c"]);
});

it("findAlbumByFolder compara carpetas ignorando barras finales y mayúsculas", () => {
  const index: LibraryIndex = { scannedAt: "", roots: [], albums: [album({ folder: "C:\\Music\\The Smiths\\1986 - Disco" })] };
  assert(findAlbumByFolder(index, "c:/music/the smiths/1986 - disco/"), "coincide");
  eq(findAlbumByFolder(index, "C:\\Music\\Otro"), null);
  eq(findAlbumByFolder(null, "x"), null);
});

it("toWebampTracks construye url, duración, metadatos y carátula", () => {
  const toUrl = (p: string) => "asset://" + p;
  const out = toWebampTracks([track(), track({ path: "p2", title: "", artist: "", albumArtist: "Varios" })], toUrl, "C:\\folder.jpg");
  eq(out[0], { url: "asset://C:\\Music\\A\\01. Uno.flac", duration: 200, metaData: { artist: "Artista", title: "Uno", album: "Disco", albumArtUrl: "asset://C:\\folder.jpg" } });
  eq(out[1].metaData.title, "p2", "sin título: nombre de archivo");
  eq(out[1].metaData.artist, "Varios", "sin artista: artista del álbum");
  eq(toWebampTracks([track()], toUrl)[0].metaData.albumArtUrl, undefined);
});

it("trackForUrl encuentra la pista de la biblioteca a partir de la url de Webamp", () => {
  const toUrl = (p: string) => "asset://" + p;
  const index: LibraryIndex = { scannedAt: "", roots: [], albums: [album({ tracks: [track(), track({ path: "x" })] })] };
  eq(trackForUrl(index, "asset://x", toUrl)?.path, "x");
  eq(trackForUrl(index, "asset://nope", toUrl), null);
});

// ---------------------------------------------------------------- ajustes

it("mergeSettings valida los ajustes del reproductor", () => {
  const good = mergeSettings({ uiMode: "listen", webampScale: 2, useLrclib: false, defaultSkin: "s.wsz" }, "M");
  eq(good.uiMode, "listen");
  eq(good.webampScale, 2);
  eq(good.useLrclib, false);
  eq(good.defaultSkin, "s.wsz");
  const bad = mergeSettings({ uiMode: "x", webampScale: 3, defaultSkin: "..\\evil.wsz" }, "M");
  eq(bad.uiMode, DEFAULT_SETTINGS.uiMode);
  eq(bad.webampScale, 1);
  eq(bad.defaultSkin, null);
  eq(mergeSettings({ defaultSkin: null }, "M").defaultSkin, null);
  eq(mergeSettings({ defaultSkin: 7 }, "M").defaultSkin, null);
});

(async () => {
  for (const t of tests) await t();
  console.log(`\n${passed} pruebas ok, ${failed} fallidas`);
  if (failed > 0) process.exit(1);
})();

// ---------------------------------------------------------------- ventana de Webamp

// The arrangement from the user's report: 2x, shaded equalizer, tall playlist, large Milkdrop.
function reportedLayout(): PlayerLayout {
  return {
    version: 1,
    scale: 2,
    windows: {
      main: { x: 20, y: 34, open: true, shade: false, size: [0, 0] },
      equalizer: { x: 20, y: 266, open: true, shade: true, size: [0, 0] },
      playlist: { x: 20, y: 294, open: true, shade: false, size: [11, 4] },
      milkdrop: { x: 570, y: 34, open: true, shade: false, size: [12, 12] },
    },
  };
}

function inside(layout: PlayerLayout, stage: { width: number; height: number }) {
  const p = fitToStage(layout, stage);
  for (const id of ["main", "equalizer", "playlist", "milkdrop"] as const) {
    const w = layout.windows[id];
    if (!w.open) continue;
    const s = windowPixelSize(id, w, layout.scale);
    if (s.width > stage.width || s.height > stage.height) continue;
    ok(p[id].x >= 0 && p[id].x + s.width <= stage.width, id + " en X: " + JSON.stringify(p[id]));
    ok(p[id].y >= 0 && p[id].y + s.height <= stage.height, id + " en Y: " + JSON.stringify(p[id]));
  }
}

it("windowPixelSize dobla solo Winamp y el ecualizador, y respeta el modo enrollado", () => {
  const w = { shade: false, size: [0, 0] as [number, number] };
  eq(windowPixelSize("main", w, 2), { width: 550, height: 232 });
  eq(windowPixelSize("equalizer", { shade: true, size: [0, 0] }, 2), { width: 550, height: 28 });
  eq(windowPixelSize("playlist", { shade: false, size: [11, 4] }, 2), { width: 550, height: 232 });
  eq(windowPixelSize("milkdrop", { shade: false, size: [12, 12] }, 2), { width: 575, height: 464 });
});

it("defaultLayout ajusta la columna a la escala: Milkdrop al lado y el playlist del mismo ancho", () => {
  const one = defaultLayout(1, true).windows;
  eq(one.milkdrop.x - one.main.x, 275);
  eq(one.playlist.size[0], 0);
  const two = defaultLayout(2, true).windows;
  eq(two.milkdrop.x - two.main.x, 550);
  eq(two.playlist.size[0], 11, "275 px más en segmentos de 25");
});

it("defaultLayout cabe en el escenario más bajo a 1x y a 2x, con Milkdrop a la vista", () => {
  for (const scale of [1, 2] as const) {
    const l = defaultLayout(scale, true);
    eq(l.scale, scale);
    eq(l.windows.milkdrop.open, true);
    const unchanged = fitToStage(l, { width: 1188, height: 560 });
    eq(unchanged, positionsOf(l), "no hace falta ajustarla a " + scale + "x");
    eq(defaultLayout(scale, false).windows.milkdrop.open, false);
  }
});

it("fitToStage deja intacta una disposición que cabe, sin importar el tamaño de la pantalla", () => {
  const l = reportedLayout();
  eq(fitToStage(l, { width: 1188, height: 560 }), positionsOf(l));
  eq(fitToStage(l, { width: 3000, height: 2000 }), positionsOf(l));
});

it("fitToStage mueve el grupo completo si cabe, conservando las distancias", () => {
  const l = reportedLayout();
  // The group is 1125 x 492: it fits, but its right and bottom edges stick out.
  const p = fitToStage(l, { width: 1130, height: 500 });
  eq(p.main, { x: 5, y: 8 });
  eq(p.milkdrop.x - p.main.x, 550);
  eq(p.playlist.y - p.main.y, 260);
  inside(l, { width: 1130, height: 500 });
});

it("fitToStage corrige coordenadas negativas: nada queda arriba o a la izquierda del escenario", () => {
  const l = reportedLayout();
  l.windows.main = { ...l.windows.main, x: -30, y: -40 };
  const p = fitToStage(l, { width: 1400, height: 800 });
  eq(p.main, { x: 0, y: 0 });
  eq(p.milkdrop.x, 600);
  inside(l, { width: 1400, height: 800 });
});

it("fitToStage nunca pierde Milkdrop: si el grupo no cabe, ajusta cada ventana", () => {
  const l = reportedLayout();
  const stage = { width: 700, height: 500 };
  const p = fitToStage(l, stage);
  inside(l, stage);
  eq(p.main, { x: 20, y: 34 }, "lo que ya estaba dentro no se mueve");
  eq(p.milkdrop, { x: 125, y: 34 });
});

it("fitToStage no toca los tamaños ni la disposición deseada", () => {
  const l = reportedLayout();
  const before = JSON.stringify(l);
  fitToStage(l, { width: 300, height: 200 });
  eq(JSON.stringify(l), before);
});

it("fitToStage pone en 0 una ventana más grande que el escenario", () => {
  const l = reportedLayout();
  const p = fitToStage(l, { width: 300, height: 200 });
  eq(p.milkdrop, { x: 0, y: 0 });
});

it("fitToStage ignora las ventanas cerradas al calcular el grupo", () => {
  const l = reportedLayout();
  l.windows.milkdrop = { ...l.windows.milkdrop, open: false, x: 5000, y: 5000 };
  // The open windows span 1230 px and stick out by 10: they fit as a group, so the
  // whole group shifts. Counting the closed window would make it "not fit" instead.
  l.windows.playlist = { ...l.windows.playlist, x: 700 };
  const p = fitToStage(l, { width: 1240, height: 560 });
  eq(p.main, { x: 10, y: 34 }, "Milkdrop cerrado no cuenta para el grupo");
  eq(p.playlist.x, 690);
});

it("clampMoved solo devuelve al escenario las ventanas que el usuario soltó", () => {
  const l = reportedLayout();
  l.windows.playlist = { ...l.windows.playlist, x: 900, y: 900 };
  l.windows.milkdrop = { ...l.windows.milkdrop, x: 4000, y: 4000 };
  const out = clampMoved(l, ["playlist"], { width: 1000, height: 600 });
  eq({ x: out.windows.playlist.x, y: out.windows.playlist.y }, { x: 450, y: 368 });
  eq(out.windows.milkdrop.x, 4000, "la otra no se toca");
  eq(out.scale, 2);
});

it("rescaleLayout empuja lo que está debajo y a la derecha, sin solapar", () => {
  const l = defaultLayout(1, true);
  const big = rescaleLayout(l, 2);
  eq(big.scale, 2);
  eq(big.windows.main, l.windows.main, "el origen no cambia");
  eq(big.windows.equalizer.y, l.windows.equalizer.y + 116);
  eq(big.windows.playlist.y, l.windows.playlist.y + 232, "bajo Winamp y bajo el ecualizador");
  eq(big.windows.milkdrop.x, l.windows.milkdrop.x + 275);
  eq(big.windows.milkdrop.y, l.windows.milkdrop.y, "al lado no baja");
  eq(rescaleLayout(big, 1).windows.playlist.y, l.windows.playlist.y, "ida y vuelta");
  eq(rescaleLayout(l, 1), l, "misma escala, misma disposición");
});

it("parseLayout acepta lo que guarda y rechaza archivos dañados", () => {
  const good = reportedLayout();
  eq(parseLayout(JSON.parse(JSON.stringify(good))), good);
  eq(parseLayout(null), null);
  eq(parseLayout("x"), null);
  eq(parseLayout({ ...good, version: 2 }), null);
  eq(parseLayout({ ...good, scale: 3 }), null);
  eq(parseLayout({ version: 1, scale: 1 }), null);
  const missing = JSON.parse(JSON.stringify(good));
  delete missing.windows.milkdrop;
  eq(parseLayout(missing), null);
  for (const bad of [{ x: "1" }, { x: Number.NaN }, { x: 1e9 }, { open: 1 }, { shade: "no" }, { size: [1] }, { size: [1.5, 0] }, { size: [-1, 0] }, { size: [9999, 0] }]) {
    const copy = JSON.parse(JSON.stringify(good));
    copy.windows.playlist = { ...copy.windows.playlist, ...bad };
    eq(parseLayout(copy), null, JSON.stringify(bad));
  }
});

it("parseLayout nunca deja la ventana principal cerrada", () => {
  const l = reportedLayout();
  l.windows.main = { ...l.windows.main, open: false };
  eq(parseLayout(l)?.windows.main.open, true);
});

function stateFrom(l: PlayerLayout, over: Partial<Record<"main" | "equalizer" | "playlist" | "milkdrop", Partial<{ open: boolean; shade: boolean; size: [number, number]; position: { x: number; y: number } }>>> = {}): WebampWindowsState {
  const gen = {} as WebampWindowsState["windows"]["genWindows"];
  for (const id of ["main", "equalizer", "playlist", "milkdrop"] as const) {
    const w = l.windows[id];
    gen[id] = { open: w.open, shade: w.shade, size: w.size, position: { x: w.x, y: w.y }, ...over[id] };
  }
  return { windows: { genWindows: gen } };
}

it("captureLayout distingue el arrastre del usuario del ajuste que hizo Rayao", () => {
  const desired = reportedLayout();
  // Rayao fitted Milkdrop to (125, 34); the store shows exactly that: not a drag.
  const applied = { ...positionsOf(desired), milkdrop: { x: 125, y: 34 } };
  const fitted = captureLayout(stateFrom(desired, { milkdrop: { position: { x: 125, y: 34 } } }), desired, applied);
  eq(fitted.moved, []);
  eq(fitted.layout.windows.milkdrop.x, 570, "lo deseado sobrevive al ajuste");
  ok(sameLayout(fitted.layout, desired));
  // Now the user drags it.
  const dragged = captureLayout(stateFrom(desired, { milkdrop: { position: { x: 200, y: 50 } } }), desired, applied);
  eq(dragged.moved, ["milkdrop"]);
  eq(dragged.layout.windows.milkdrop.x, 200);
  ok(!sameLayout(dragged.layout, desired));
});

it("captureLayout guarda tamaño, enrollado y ventana cerrada sin contarlos como movimiento", () => {
  const desired = reportedLayout();
  const c = captureLayout(stateFrom(desired, { playlist: { size: [11, 9] }, equalizer: { shade: false }, milkdrop: { open: false } }), desired, positionsOf(desired));
  eq(c.moved, []);
  eq(c.layout.windows.playlist.size, [11, 9]);
  eq(c.layout.windows.equalizer.shade, false);
  eq(c.layout.windows.milkdrop.open, false);
  eq(c.layout.scale, 2);
  ok(!sameLayout(c.layout, desired));
});

it("sameLayout detecta cada campo que importa", () => {
  const base = reportedLayout();
  const change = (patch: Partial<PlayerLayout["windows"]["main"]>) => {
    const l = reportedLayout();
    l.windows.main = { ...l.windows.main, ...patch };
    return l;
  };
  ok(sameLayout(base, reportedLayout()));
  ok(!sameLayout(base, change({ x: 1 })));
  ok(!sameLayout(base, change({ y: 1 })));
  ok(!sameLayout(base, change({ open: false })));
  ok(!sameLayout(base, change({ shade: true })));
  ok(!sameLayout(base, change({ size: [1, 0] })));
  ok(!sameLayout(base, change({ size: [0, 1] })));
  ok(!sameLayout(base, { ...reportedLayout(), scale: 1 }));
});

it("toWebampWindowLayout traduce al formato del constructor y cierra lo cerrado", () => {
  const l = reportedLayout();
  l.windows.milkdrop = { ...l.windows.milkdrop, open: false };
  const w = toWebampWindowLayout(l);
  eq(w.playlist.position, { left: 20, top: 294 });
  eq(w.playlist.size, { extraWidth: 11, extraHeight: 4 });
  eq(w.milkdrop.closed, true);
  eq(w.main.closed, false);
  eq(w.equalizer.shadeMode, true);
  eq(w.milkdrop.size, { extraWidth: 12, extraHeight: 12 });
  eq("size" in w.main, false, "Webamp no redimensiona la ventana principal");
});

it("reconcileVolume sigue el control de Winamp y respeta el silencio de Rayao", () => {
  eq(reconcileVolume(50, { volume: 50, muted: false }), null);
  eq(reconcileVolume(30, { volume: 50, muted: false }), { volume: 30, muted: false });
  eq(reconcileVolume(0, { volume: 50, muted: false }), { volume: 0, muted: false }, "bajarlo a 0 en Winamp también cuenta");
  eq(reconcileVolume(0, { volume: 50, muted: true }), null, "el 0 del silencio no borra el volumen");
  eq(reconcileVolume(40, { volume: 50, muted: true }), { volume: 40, muted: false }, "mover Winamp quita el silencio");
});

it("scaleFromDoubled traduce el estado de Webamp", () => {
  eq(scaleFromDoubled(true), 2);
  eq(scaleFromDoubled(false), 1);
});

it("clampMenuPosition abre junto al puntero y voltea en los bordes", () => {
  const vp = { width: 1000, height: 800 };
  const m = { width: 200, height: 150 };
  eq(clampMenuPosition({ x: 100, y: 100 }, m, vp), { x: 100, y: 100 });
  eq(clampMenuPosition({ x: 900, y: 100 }, m, vp), { x: 700, y: 100 }, "voltea a la izquierda");
  eq(clampMenuPosition({ x: 100, y: 750 }, m, vp), { x: 100, y: 600 }, "voltea hacia arriba");
  eq(clampMenuPosition({ x: 100, y: 100 }, { width: 1200, height: 150 }, vp).x, 8, "más ancho que la ventana: al borde");
});

it("nextEnabledIndex salta lo deshabilitado y da la vuelta", () => {
  eq(nextEnabledIndex([false, true, false], 0, 1), 2);
  eq(nextEnabledIndex([false, true, false], 2, 1), 0);
  eq(nextEnabledIndex([false, true, false], 0, -1), 2);
  eq(nextEnabledIndex([false, false], -1, 1), 0);
  eq(nextEnabledIndex([true, true], 0, 1), -1);
  eq(nextEnabledIndex([], 0, 1), -1);
});

it("clampVolume acota a 0..100 y rechaza valores no numéricos", () => {
  eq(clampVolume(50), 50);
  eq(clampVolume(140), 100);
  eq(clampVolume(-3), 0);
  eq(clampVolume(33.6), 34);
  eq(clampVolume("abc"), 75);
  eq(clampVolume(Number.NaN, 20), 20);
});

// ---------------------------------------------------------------- cola

it("moveId desplaza dentro de la lista y acota en los extremos", () => {
  eq(moveId([1, 2, 3, 4], 3, -1), [1, 3, 2, 4]);
  eq(moveId([1, 2, 3, 4], 1, 1), [2, 1, 3, 4]);
  eq(moveId([1, 2, 3, 4], 1, -5), [1, 2, 3, 4], "arriba del todo no cambia");
  eq(moveId([1, 2, 3, 4], 4, 9), [1, 2, 3, 4], "abajo del todo no cambia");
  eq(moveId([1, 2, 3, 4], 2, 10), [1, 3, 4, 2], "se acota al final");
  eq(moveId([1, 2, 3], 42, 1), [1, 2, 3], "id desconocido: sin cambios");
});

it("removeIds conserva el orden y totalDuration ignora las no medidas", () => {
  eq(removeIds([5, 6, 7, 8], [6, 8]), [5, 7]);
  const items = fromPlaylist([
    { id: 1, url: "http://asset.localhost/C%3A%5CM%5Ca.flac", title: "A", artist: "X", defaultName: null, duration: 100 },
    { id: 2, url: "http://asset.localhost/C%3A%5CM%5Cb.flac", defaultName: "b", duration: null },
  ]);
  eq(items[1].title, "b");
  eq(items[1].artist, "");
  eq(totalDuration(items), 100);
});

it("pathFromAssetUrl decodifica la ruta y rechaza otros esquemas", () => {
  eq(pathFromAssetUrl("http://asset.localhost/C%3A%5CMusic%5CA%5C01.%20Uno.flac"), "C:\\Music\\A\\01. Uno.flac");
  eq(pathFromAssetUrl("asset://localhost/D%3A%5Cx.flac"), "D:\\x.flac");
  eq(pathFromAssetUrl("blob:http://tauri.localhost/abc"), null);
  eq(pathFromAssetUrl("https://example.com/song.mp3"), null);
  eq(fileNameFromUrl("http://asset.localhost/C%3A%5CM%5C02.%20Dos.flac"), "02. Dos");
});

// ---------------------------------------------------------------- m3u

it("serializeM3u escribe EXTINF con duración y etiqueta artista - título", () => {
  const text = serializeM3u([
    { path: "C:\\M\\a.flac", title: "A", artist: "X", duration: 200.4 },
    { path: "C:\\M\\b.flac", title: "B" },
    { path: "C:\\M\\c.flac" },
  ]);
  eq(text.split("\n"), ["#EXTM3U", "#EXTINF:200,X - A", "C:\\M\\a.flac", "#EXTINF:-1,B", "C:\\M\\b.flac", "#EXTINF:-1,c", "C:\\M\\c.flac", ""]);
});

it("parseM3u tolera BOM, comentarios, líneas vacías y EXTINF sin duración o sin coma", () => {
  const text = "\uFEFF#EXTM3U\r\n\r\n# comentario\r\n#EXTINF:123,Artista - Título con - guion\r\nC:\\M\\a.flac\r\n#EXTINF:-1,Solo título\r\nsub\\b.flac\r\n#EXTINF:5\r\n..\\c.flac\r\nd.flac\r\n";
  const entries = parseM3u(text, "C:\\Listas\\rock");
  eq(entries.length, 4);
  eq(entries[0], { duration: 123, artist: "Artista", title: "Título con - guion", path: "C:\\M\\a.flac" });
  eq(entries[1], { title: "Solo título", path: "C:\\Listas\\rock\\sub\\b.flac" });
  eq(entries[2], { duration: 5, path: "C:\\Listas\\c.flac" });
  eq(entries[3], { path: "C:\\Listas\\rock\\d.flac" });
});

it("parseM3u y serializeM3u hacen ida y vuelta", () => {
  const entries = [
    { path: "C:\\M\\a.flac", title: "A", artist: "X", duration: 10 },
    { path: "C:\\M\\dos palabras.flac", title: "B", artist: "Y", duration: 20 },
  ];
  const norm = (e: { path: string; title?: string; artist?: string; duration?: number }) => ({ path: e.path, title: e.title, artist: e.artist, duration: e.duration });
  eq(parseM3u(serializeM3u(entries), "C:\\").map(norm), entries.map(norm));
});

it("resolveEntryPath resuelve relativas, absolutas, file: y barras", () => {
  eq(isAbsolutePath("C:\\x"), true);
  eq(isAbsolutePath("\\\\srv\\share\\x"), true);
  eq(isAbsolutePath("rel\\x"), false);
  eq(resolveEntryPath("file:///C:/M/a.flac", "D:\\ignored"), "C:\\M\\a.flac");
  eq(resolveEntryPath("./x/y.flac", "C:\\base"), "C:\\base\\x\\y.flac");
  eq(resolveEntryPath("..\\..\\z.flac", "C:\\a\\b"), "C:\\z.flac");
  eq(resolveEntryPath("..\\..\\..\\z.flac", "C:\\a"), "C:\\z.flac", "no sube más allá de la unidad");
  eq(dirOf("C:\\a\\b\\lista.m3u8"), "C:\\a\\b");
  eq(dirOf("lista.m3u8"), "");
});

// ---------------------------------------------------------------- atajos

it("shortcutFor mapea las teclas y respeta los modificadores", () => {
  eq(shortcutFor({ key: " " }), { type: "play-pause" });
  eq(shortcutFor({ key: "ArrowRight" }), { type: "seek", seconds: 5 });
  eq(shortcutFor({ key: "ArrowLeft" }), { type: "seek", seconds: -5 });
  eq(shortcutFor({ key: "ArrowRight", ctrlKey: true }), { type: "track", delta: 1 });
  eq(shortcutFor({ key: "ArrowLeft", ctrlKey: true }), { type: "track", delta: -1 });
  eq(shortcutFor({ key: "ArrowUp" }), { type: "volume", delta: 5 });
  eq(shortcutFor({ key: "ArrowDown" }), { type: "volume", delta: -5 });
  eq(shortcutFor({ key: "m" }), { type: "mute" });
  eq(shortcutFor({ key: "L" }), { type: "toggle-lyrics" });
  eq(shortcutFor({ key: "q" }), { type: "toggle-queue" });
  eq(shortcutFor({ key: "x" }), null);
  eq(shortcutFor({ key: " ", ctrlKey: true }), null);
  eq(shortcutFor({ key: "m", altKey: true }), null);
  eq(shortcutFor({ key: "m", metaKey: true }), null);
});

it("shortcutFor no actúa en campos de texto, editables ni dentro de Winamp", () => {
  eq(shortcutFor({ key: " ", targetTag: "INPUT" }), null);
  eq(shortcutFor({ key: " ", targetTag: "TEXTAREA" }), null);
  eq(shortcutFor({ key: " ", targetTag: "SELECT" }), null);
  eq(shortcutFor({ key: " ", targetTag: "DIV", editable: true }), null);
  eq(shortcutFor({ key: " ", targetTag: "DIV", insideWebamp: true }), null);
  eq(shortcutFor({ key: " ", targetTag: "BUTTON" }), { type: "play-pause" });
});

// ---------------------------------------------------------------- sonando ahora

it("formatFormat describe la resolución del archivo", () => {
  eq(formatFormat(track({ sampleRate: 44100, bitsPerSample: 16, channels: 2 })), "44,1 kHz · 16 bit · estéreo");
  eq(formatFormat(track({ sampleRate: 96000, bitsPerSample: 24, channels: 1 })), "96 kHz · 24 bit · mono");
  eq(formatFormat(track({ sampleRate: 0, bitsPerSample: 0, channels: 6 })), "6 canales");
});

// ---------------------------------------------------------------- museo de skins

function museumSkin(over: Partial<MuseumSkin> = {}): MuseumSkin {
  return {
    md5: "0123456789abcdef0123456789abcdef",
    filename: "base.wsz",
    name: "base",
    screenshotUrl: "https://r2.webampskins.org/screenshots/0123456789abcdef0123456789abcdef.png",
    downloadUrl: "https://r2.webampskins.org/skins/0123456789abcdef0123456789abcdef.wsz",
    museumUrl: "https://skins.webamp.org/skin/0123456789abcdef0123456789abcdef",
    nsfw: false,
    ...over,
  };
}

it("las consultas al museo respetan el máximo de resultados y recortan el texto", () => {
  const s = buildSearchQuery("  metallica ", 500, -3);
  eq(s.variables, { query: "metallica", first: MAX_PAGE, offset: 0 });
  assert(s.query.includes("search_skins(query: $query, first: $first, offset: $offset)"), "search_skins");
  const b = buildBrowseQuery(30, 60.7);
  eq(b.variables, { first: 30, offset: 60 });
  assert(b.query.includes("sort: MUSEUM"), "orden del museo");
  eq(clampFirst(0), 1);
  eq(clampFirst(Number.NaN), 1);
  eq(clampFirst(12.9), 12);
});

it("mapSkin construye las URL del CDN y descarta nodos sin md5 válido", () => {
  const m = mapSkin({ md5: "0123456789ABCDEF0123456789abcdef", filename: "Cool Skin.wsz", nsfw: true });
  eq(m?.md5, "0123456789abcdef0123456789abcdef");
  eq(m?.name, "Cool Skin");
  eq(m?.screenshotUrl, "https://r2.webampskins.org/screenshots/0123456789abcdef0123456789abcdef.png");
  eq(m?.downloadUrl, "https://r2.webampskins.org/skins/0123456789abcdef0123456789abcdef.wsz");
  eq(m?.museumUrl, "https://skins.webamp.org/skin/0123456789abcdef0123456789abcdef");
  eq(m?.nsfw, true);
  eq(mapSkin({ md5: "nope", filename: "x.wsz" }), null);
  eq(mapSkin(null), null);
  eq(mapSkin({ md5: "0123456789abcdef0123456789abcdef" })?.filename, "0123456789abcdef0123456789abcdef.wsz");
});

it("mapResponse entiende ambas formas de respuesta, deduplica y propaga errores GraphQL", () => {
  const search = mapResponse({ data: { search_skins: [{ md5: "0123456789abcdef0123456789abcdef", filename: "a.wsz" }, { md5: "0123456789abcdef0123456789abcdef", filename: "a.wsz" }, { md5: "zz" }] } });
  eq(search.skins.length, 1);
  eq(search.count, null);
  const browse = mapResponse({ data: { skins: { count: 93603, nodes: [{ md5: "ffffffffffffffffffffffffffffffff", filename: "b.wsz", nsfw: false }] } } });
  eq(browse.skins[0].name, "b");
  eq(browse.count, 93603);
  eq(mapResponse({}).skins, []);
  let threw = false;
  try {
    mapResponse({ data: { search_skins: [] }, errors: [{ message: "rate limited" }] });
  } catch (err) {
    threw = err instanceof Error && err.message.includes("rate limited");
  }
  assert(threw, "los errores GraphQL se propagan");
});

it("filterNsfw oculta las marcadas salvo que se pida verlas", () => {
  const list = [museumSkin(), museumSkin({ md5: "ffffffffffffffffffffffffffffffff", nsfw: true })];
  eq(filterNsfw(list, false).length, 1);
  eq(filterNsfw(list, true).length, 2);
});

it("nextAllowedAt impone 400 ms entre peticiones y acceptableSize el tope de 20 MB", () => {
  eq(nextAllowedAt(null, 1000), 1000);
  eq(nextAllowedAt(1000, 1100), 1000 + MIN_GAP_MS);
  eq(nextAllowedAt(1000, 5000), 5000);
  eq(acceptableSize(null), true);
  eq(acceptableSize(""), true);
  eq(acceptableSize("1048576"), true);
  eq(acceptableSize(String(20 * 1024 * 1024 + 1)), false);
  eq(acceptableSize("abc"), false);
  eq(acceptableSize("0"), false);
});

it("encodeHeaderValue deja el nombre apto para una cabecera HTTP", () => {
  eq(encodeHeaderValue("Año Nuevo.wsz"), "A%C3%B1o%20Nuevo.wsz");
  eq(encodeHeaderValue("plain"), "plain");
});

it("formatSize muestra KB o MB legibles", () => {
  eq(formatSize(512), "1 KB");
  eq(formatSize(300 * 1024), "300 KB");
  eq(formatSize(2.5 * 1024 * 1024), "2.5 MB");
  eq(formatSize(-1), "0 KB");
});

it("el cliente del museo serializa peticiones y espera 400 ms entre ellas", async () => {
  let clock = 0;
  const calls: number[] = [];
  const sleeps: number[] = [];
  const fetchImpl = async (input: string) => {
    calls.push(clock);
    return new Response(JSON.stringify({ data: { search_skins: [{ md5: "0123456789abcdef0123456789abcdef", filename: input.length ? "a.wsz" : "b.wsz" }] } }), { status: 200 });
  };
  const client = createMuseumClient(fetchImpl, () => clock, async (ms) => { sleeps.push(ms); clock += ms; });
  const a = client.search("a");
  const b = client.search("b");
  const ra = await a;
  const rb = await b;
  eq(ra.skins.length, 1);
  eq(rb.skins.length, 1);
  eq(calls.length, 2);
  assert(calls[1] - calls[0] >= MIN_GAP_MS, "segunda petición tras el mínimo de 400 ms: " + calls.join(","));
  eq(sleeps.length, 1);
});

it("el cliente del museo rechaza descargas grandes y errores HTTP", async () => {
  const big = async () => new Response("x", { status: 200, headers: { "content-length": String(30 * 1024 * 1024) } });
  const client = createMuseumClient(big, () => 0, async () => {});
  let msg = "";
  try {
    await client.download(museumSkin());
  } catch (err) {
    msg = err instanceof Error ? err.message : "";
  }
  assert(msg.includes("20 MB"), "tope de tamaño: " + msg);
  const fail = async () => new Response("", { status: 503 });
  const client2 = createMuseumClient(fail, () => 0, async () => {});
  let msg2 = "";
  try {
    await client2.search("x");
  } catch (err) {
    msg2 = err instanceof Error ? err.message : "";
  }
  assert(msg2.includes("503"), "estado HTTP en el error: " + msg2);
});

it("centeredScrollTop centra la línea sin salirse de la lista", () => {
  eq(centeredScrollTop(1000, 30, 400, 3000), 1000 + 15 - 200);
  eq(centeredScrollTop(10, 30, 400, 3000), 0, "arriba del todo");
  eq(centeredScrollTop(2950, 30, 400, 3000), 2600, "abajo del todo");
  eq(centeredScrollTop(50, 30, 400, 200), 0, "todo cabe");
});

it("withoutSongTitle deja el visualizador sin el título de la canción", () => {
  const seen: unknown[] = [];
  const titles: string[] = [];
  const dispatch = withoutSongTitle()((a) => seen.push(a));
  const made = { launchSongTitleAnim: (t: string) => titles.push(t), render: () => "dibuja" };
  dispatch({ type: "GOT_BUTTERCHURN", butterchurn: { createVisualizer: (x: unknown) => { eq(x, "canvas", "los argumentos pasan tal cual"); return made; } } });
  const got = seen[0] as { type: string; butterchurn: { createVisualizer: (x: unknown) => typeof made } };
  eq(got.type, "GOT_BUTTERCHURN");
  const visualizer = got.butterchurn.createVisualizer("canvas");
  visualizer.launchSongTitleAnim("Baby's in Black");
  eq(titles, [], "no se dibuja");
  eq(visualizer.render(), "dibuja", "el resto sigue igual");
  const other = { type: "PLAY" };
  dispatch(other);
  eq(seen[1], other, "las demás acciones pasan intactas");
});

it("captureSession guarda la cola y la pista actual; lo que no se puede nombrar no cuenta", () => {
  const list = [{ id: 7, url: "u1" }, { id: 8, url: "x" }, { id: 9, url: "u3" }];
  const pathOf = (u: string) => (u === "x" ? null : "C:\\" + u);
  eq(captureSession(list, 9, 42.5, pathOf), { version: 1, paths: ["C:\\u1", "C:\\u3"], current: 1, seconds: 42.5 });
  eq(captureSession(list, null, 42.5, pathOf).current, -1);
  eq(captureSession(list, null, 42.5, pathOf).seconds, 0, "sin pista actual no hay posición");
  eq(captureSession(list, 8, 42.5, pathOf).current, -1, "la actual es la que no se puede nombrar");
  eq(captureSession(list, 7, Number.NaN, pathOf).seconds, 0);
  eq(captureSession([], null, 0, pathOf).paths, []);
});

it("parseSession rechaza lo que no es una sesión y corrige lo dudoso", () => {
  const good = { version: 1, paths: ["a", "b"], current: 1, seconds: 3 };
  eq(parseSession(good), good);
  for (const bad of [null, 1, {}, { version: 2, paths: [] }, { version: 1 }, { version: 1, paths: [1] }]) eq(parseSession(bad), null);
  eq(parseSession({ ...good, current: 9 })!.current, -1, "fuera de rango");
  eq(parseSession({ ...good, current: 0.5 })!.current, -1);
  eq(parseSession({ ...good, seconds: -1 })!.seconds, 0);
  eq(parseSession({ ...good, seconds: "x" })!.seconds, 0);
});

it("restorable vuelve a la misma pista y posición, y salta lo que ya no está", () => {
  const known = new Map([["a", { n: "a", durationSeconds: 100 }], ["b", { n: "b", durationSeconds: 100 }], ["c", { n: "c", durationSeconds: 100 }]]);
  const find = (p: string) => known.get(p);
  const r = restorable({ version: 1, paths: ["a", "b", "c"], current: 1, seconds: 40 }, find)!;
  eq(r.tracks.map((t) => t.n), ["a", "b", "c"]);
  eq([r.current, r.seconds], [1, 40]);
  const gone = restorable({ version: 1, paths: ["zz", "b"], current: 1, seconds: 40 }, find)!;
  eq([gone.tracks.length, gone.current, gone.seconds], [1, 0, 40], "la anterior ya no está");
  const lost = restorable({ version: 1, paths: ["a", "zz", "c"], current: 1, seconds: 40 }, find)!;
  eq([lost.current, lost.seconds], [1, 0], "la actual ya no está: sigue la que venía, desde el inicio");
  const ended = restorable({ version: 1, paths: ["a", "zz"], current: 1, seconds: 40 }, find)!;
  eq([ended.current, ended.seconds], [0, 0], "y si no venía ninguna, la primera");
  eq(restorable({ version: 1, paths: ["zz"], current: 0, seconds: 1 }, find), null);
  eq(restorable({ version: 1, paths: ["a", "b"], current: -1, seconds: 0 }, find)!.current, 0);
  eq(restorable({ version: 1, paths: ["a"], current: 0, seconds: 96.9 }, find)!.seconds, 96.9);
  eq(restorable({ version: 1, paths: ["a"], current: 0, seconds: 97 }, find)!.seconds, 0, "ya casi terminaba");
});

it("wheelStep sube con la rueda hacia arriba, baja hacia abajo y no se sale", () => {
  eq(wheelStep(50, -100, 5, 100), 55);
  eq(wheelStep(50, 100, 5, 100), 45);
  eq(wheelStep(98, -100, 5, 100), 100);
  eq(wheelStep(2, 100, 5, 100), 0);
  eq(wheelStep(50, 0, 5, 100), 50, "un gesto horizontal no cambia nada");
  eq(wheelStep(50, -3, 5, 100), 55, "un paso igual en mouse y en panel táctil");
});

it("latestOnly escribe de a una y solo la última de las que se juntaron", async () => {
  const seen: number[] = [];
  const finish: Array<() => void> = [];
  const push = latestOnly<number>((v) => {
    seen.push(v);
    return new Promise<void>((r) => finish.push(r));
  });
  const settle = () => new Promise((r) => setTimeout(r, 0));
  push(1);
  push(2);
  push(3);
  eq(seen, [1], "no empieza otra mientras una sigue en curso");
  finish[0]();
  await settle();
  eq(seen, [1, 3], "salta a la más nueva");
  finish[1]();
  await settle();
  push(4);
  eq(seen, [1, 3, 4], "libre, escribe de inmediato");
});
