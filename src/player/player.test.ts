// Tests for the player's pure logic: LRC parser, line cursor,
// lyrics cache and retry policy, library grouping and
// conversion to Webamp tracks.
//
// No dependencies: own mini runner. Run from the repo root with
//   node src/player/player.test.ts

import { activeLineIndex, formatLrc, parseLrc, centeredScrollTop } from "./lrc.ts";
import { cacheKey, LyricsResolver, nextDelayMs, parseCacheEntry, pickSearchHit, CACHE_TTL_MS, ERROR_TTL_MS, type Backend, type Http, type Clock, type LrclibHit } from "./lyrics.ts";
import { clampVolume, skinBlob } from "./webampHost.ts";
import { captureLayout, clampMoved, defaultLayout, fitToStage, parseLayout, positionsOf, rescaleLayout, sameLayout, toWebampWindowLayout, windowPixelSize, type PlayerLayout, type WebampWindowsState } from "./webampLayout.ts";
import { captureSession, parseSession, restorable } from "./session.ts";
import { latestOnly, nextScale, reconcileVolume, wheelStep } from "./webampSync.ts";
import { bandEnergies, createRhythm, forgetAverage, noteChange, pickPreset, relativeLoudness, RHYTHM, stepRhythm, type RhythmState } from "./milkdropRhythm.ts";
import { MilkdropDirector } from "./milkdropDirector.ts";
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
  // LRCLIB/MiniLyrics convention: effective time = mark - offset.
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
  // Within the short TTL it answers from cache without calling; after it, it retries only then.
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
  eq(mergeSettings({ webampScale: 1.5 }, "M").webampScale, 1.5);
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

// ---------------------------------------------------------------- Webamp window

// The arrangement from the user's report: 2x, shaded equalizer, large Milkdrop. In Webamp's
// units; on screen the group measures 1150 x 492 and starts at (20, 34).
function reportedLayout(): PlayerLayout {
  return {
    version: 2,
    scale: 2,
    windows: {
      main: { x: 10, y: 17, open: true, shade: false, size: [0, 0] },
      equalizer: { x: 10, y: 133, open: true, shade: true, size: [0, 0] },
      playlist: { x: 10, y: 147, open: true, shade: false, size: [0, 0] },
      milkdrop: { x: 285, y: 17, open: true, shade: false, size: [1, 4] },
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
    ok(p[id].x >= 0 && p[id].x * layout.scale + s.width <= stage.width, id + " en X: " + JSON.stringify(p[id]));
    ok(p[id].y >= 0 && p[id].y * layout.scale + s.height <= stage.height, id + " en Y: " + JSON.stringify(p[id]));
  }
}

it("windowPixelSize agranda todas las ventanas por igual y respeta el modo enrollado", () => {
  const w = { shade: false, size: [0, 0] as [number, number] };
  eq(windowPixelSize("main", w, 2), { width: 550, height: 232 });
  eq(windowPixelSize("equalizer", { shade: true, size: [0, 0] }, 2), { width: 550, height: 28 });
  eq(windowPixelSize("playlist", w, 2), { width: 550, height: 232 }, "la lista crece con el resto");
  eq(windowPixelSize("milkdrop", { shade: false, size: [1, 4] }, 2), { width: 600, height: 464 });
  eq(windowPixelSize("main", w, 1.5), { width: 412.5, height: 174 });
  eq(windowPixelSize("playlist", w, 1.5), { width: 412.5, height: 174 });
  eq(windowPixelSize("milkdrop", { shade: false, size: [1, 4] }, 1), { width: 300, height: 232 });
});

it("defaultLayout pone Milkdrop al lado y la lista del ancho de Winamp en cualquier escala", () => {
  for (const scale of [1, 1.5, 2] as const) {
    const w = defaultLayout(scale, true).windows;
    eq(w.milkdrop.x - w.main.x, 275);
    eq(w.playlist.size[0], 0);
    eq(w.equalizer.y - w.main.y, 116);
  }
  eq(defaultLayout(2, true).windows.equalizer.shade, true, "a 2x no cabe desplegado");
  eq(defaultLayout(1.5, true).windows.equalizer.shade, false);
  eq(defaultLayout(1, true).windows.equalizer.shade, false);
  eq(defaultLayout(1, true).windows.main.x, 12);
  eq(defaultLayout(2, true).windows.main.x, 6, "el margen se ve igual en pantalla");
  const milk = (scale: 1 | 1.5 | 2) => windowPixelSize("milkdrop", defaultLayout(scale, true).windows.milkdrop, scale);
  eq(milk(1), { width: 550, height: 290 });
  eq(milk(2), { width: 550, height: 290 });
  eq(milk(1.5), { width: 562.5, height: 304.5 }, "en pasos de Webamp, lo más cerca posible");
});

it("defaultLayout cabe en el escenario más bajo a cualquier escala, con Milkdrop a la vista", () => {
  for (const scale of [1, 1.5, 2] as const) {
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
  // The group is 1150 x 492 on screen: it fits, but its right and bottom edges stick out.
  const p = fitToStage(l, { width: 1160, height: 500 });
  eq(p.main, { x: 5, y: 4 });
  eq(p.milkdrop.x - p.main.x, 275);
  eq(p.playlist.y - p.main.y, 130);
  inside(l, { width: 1160, height: 500 });
});

it("fitToStage corrige coordenadas negativas: nada queda arriba o a la izquierda del escenario", () => {
  const l = reportedLayout();
  l.windows.main = { ...l.windows.main, x: -15, y: -20 };
  const p = fitToStage(l, { width: 1400, height: 800 });
  eq(p.main, { x: 0, y: 0 });
  eq(p.milkdrop.x, 300);
  inside(l, { width: 1400, height: 800 });
});

it("fitToStage nunca pierde Milkdrop: si el grupo no cabe, ajusta cada ventana", () => {
  const l = reportedLayout();
  const stage = { width: 700, height: 500 };
  const p = fitToStage(l, stage);
  inside(l, stage);
  eq(p.main, { x: 10, y: 17 }, "lo que ya estaba dentro no se mueve");
  eq(p.milkdrop, { x: 50, y: 17 });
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
  // The open windows span 615 units and stick out by 5: they fit as a group, so the
  // whole group shifts. Counting the closed window would make it "not fit" instead.
  l.windows.playlist = { ...l.windows.playlist, x: 350 };
  const p = fitToStage(l, { width: 1240, height: 560 });
  eq(p.main, { x: 5, y: 17 }, "Milkdrop cerrado no cuenta para el grupo");
  eq(p.playlist.x, 345);
});

it("clampMoved solo devuelve al escenario las ventanas que el usuario soltó", () => {
  const l = reportedLayout();
  l.windows.playlist = { ...l.windows.playlist, x: 450, y: 450 };
  l.windows.milkdrop = { ...l.windows.milkdrop, x: 2000, y: 2000 };
  const out = clampMoved(l, ["playlist"], { width: 1000, height: 600 });
  eq({ x: out.windows.playlist.x, y: out.windows.playlist.y }, { x: 225, y: 184 }, "en pantalla, 500 + 550 y 368 + 232");
  eq(out.windows.milkdrop.x, 2000, "la otra no se toca");
  eq(out.scale, 2);
});

it("rescaleLayout cambia la escala sin mover nada: todo crece junto", () => {
  const l = reportedLayout();
  const small = rescaleLayout(l, 1.5);
  eq(small.scale, 1.5);
  eq(small.windows, l.windows);
  eq(fitToStage(l, { width: 1188, height: 560 }), positionsOf(l), "a 2x cabe");
  const tight = { width: 900, height: 400 };
  inside(rescaleLayout(l, 1.5), tight);
  eq(fitToStage(small, tight).main, { x: 10, y: 17 }, "la escala cuenta al ajustar");
});

it("parseLayout acepta lo que guarda y rechaza archivos dañados", () => {
  const good = reportedLayout();
  eq(parseLayout(JSON.parse(JSON.stringify(good))), good);
  eq(parseLayout(null), null);
  eq(parseLayout("x"), null);
  eq(parseLayout({ ...good, version: 3 }), null);
  eq(parseLayout({ ...good, scale: 3 }), null);
  eq(parseLayout({ ...good, scale: 1.5 })?.scale, 1.5);
  eq(parseLayout({ version: 2, scale: 1 }), null);
  const missing = JSON.parse(JSON.stringify(good));
  delete missing.windows.milkdrop;
  eq(parseLayout(missing), null);
  for (const bad of [{ x: "1" }, { x: Number.NaN }, { x: 1e9 }, { open: 1 }, { shade: "no" }, { size: [1] }, { size: [1.5, 0] }, { size: [-1, 0] }, { size: [9999, 0] }]) {
    const copy = JSON.parse(JSON.stringify(good));
    copy.windows.playlist = { ...copy.windows.playlist, ...bad };
    eq(parseLayout(copy), null, JSON.stringify(bad));
  }
});

it("parseLayout convierte una disposición de la primera versión para que se vea igual", () => {
  // Stored in screen pixels, with Webamp's double mode: only Winamp and the equalizer grew.
  const old = {
    version: 1,
    scale: 2,
    windows: {
      main: { x: 20, y: 34, open: true, shade: false, size: [0, 0] },
      equalizer: { x: 20, y: 266, open: true, shade: true, size: [0, 0] },
      playlist: { x: 20, y: 294, open: true, shade: false, size: [11, 4] },
      milkdrop: { x: 570, y: 34, open: true, shade: false, size: [12, 12] },
    },
  };
  const now = parseLayout(old)!;
  eq(now.version, 2);
  eq(now.scale, 2);
  eq(now.windows.main, { x: 10, y: 17, open: true, shade: false, size: [0, 0] });
  eq(now.windows.equalizer, { x: 10, y: 133, open: true, shade: true, size: [0, 0] });
  eq(now.windows.playlist.size, [0, 0], "ya medía 550 x 232 en pantalla");
  eq(windowPixelSize("playlist", now.windows.playlist, 2), { width: 550, height: 232 });
  eq(now.windows.milkdrop.size, [1, 4], "575 x 464: el paso más cercano");
  eq(now.windows.milkdrop.x, 285);
  // At 1x nothing changed size: it stays as is.
  const single = parseLayout({ ...old, scale: 1 })!;
  eq(single.version, 2);
  eq(single.windows.playlist, old.windows.playlist);
  eq(single.windows.milkdrop.size, [12, 12]);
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
  eq(fitted.layout.windows.milkdrop.x, 285, "lo deseado sobrevive al ajuste");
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
  eq(w.playlist.position, { left: 10, top: 147 });
  eq(w.playlist.size, { extraWidth: 0, extraHeight: 0 });
  eq(w.milkdrop.closed, true);
  eq(w.main.closed, false);
  eq(w.equalizer.shadeMode, true);
  eq(w.milkdrop.size, { extraWidth: 1, extraHeight: 4 });
  eq("size" in w.main, false, "Webamp no redimensiona la ventana principal");
});

it("reconcileVolume sigue el control de Winamp y respeta el silencio de Rayao", () => {
  eq(reconcileVolume(50, { volume: 50, muted: false }), null);
  eq(reconcileVolume(30, { volume: 50, muted: false }), { volume: 30, muted: false });
  eq(reconcileVolume(0, { volume: 50, muted: false }), { volume: 0, muted: false }, "bajarlo a 0 en Winamp también cuenta");
  eq(reconcileVolume(0, { volume: 50, muted: true }), null, "el 0 del silencio no borra el volumen");
  eq(reconcileVolume(40, { volume: 50, muted: true }), { volume: 40, muted: false }, "mover Winamp quita el silencio");
});

it("nextScale recorre los tamaños y vuelve al inicio", () => {
  eq(nextScale(1), 1.5);
  eq(nextScale(1.5), 2);
  eq(nextScale(2), 1);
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

// ---------------------------------------------------------------- skin museum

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

// ---------------------------------------------------------------- Milkdrop rhythm

const QUIET = { bass: 1e-3, mid: 1e-3, treble: 1e-3 };
const HIT = { bass: 1, mid: 1, treble: 1 };
const half = () => 0.5;

/** Advances `seconds` with the same sound and returns what happened, with its second. */
function hear(start: RhythmState, seconds: number, bands = QUIET, random = half) {
  let state = start;
  const changes: Array<{ at: number; change: string }> = [];
  for (let i = 0; i < Math.round(seconds * 20); i++) {
    const r = stepRhythm(state, 0.05, bands, random);
    state = r.state;
    if (r.change) changes.push({ at: Math.round(state.clock * 100) / 100, change: r.change });
  }
  return { state, changes };
}

it("el ritmo mezcla a intervalos de 16 a 26 segundos", () => {
  eq(hear(createRhythm(() => 0), 15.9).changes, [], "todavía no");
  eq(hear(createRhythm(() => 0), 16.1).changes.map((c) => c.change), ["blend"]);
  eq(hear(createRhythm(() => 0.999), 25.9).changes, [], "lo más largo");
  eq(hear(createRhythm(() => 0.999), 26.1).changes.length, 1);
  // Each interval is drawn again: it is not a clock.
  const values = [0, 0.9, 0.1];
  let n = 0;
  const seq = () => values[n++ % values.length];
  const { changes } = hear(createRhythm(seq), 70, QUIET, seq);
  eq(changes[1].at - changes[0].at > 20, true, "el segundo es largo");
  eq(changes[2].at - changes[1].at < 20, true, "el tercero es corto");
});

it("el ritmo corta en un golpe fuerte, y solo pasado el calentamiento", () => {
  const warm = hear(createRhythm(half), 14).state;
  eq(hear(warm, 0.1, HIT).changes, [], "a los 14 s la media todavía no dice nada");
  const ready = hear(createRhythm(half), 15.1).state;
  const hit = hear(ready, 0.05, HIT);
  eq(hit.changes.map((c) => c.change), ["cut"]);
  eq(hit.state.lastChangeAt, hit.state.clock, "cuenta como cambio");
  eq(hit.state.nextBlendAt > hit.state.clock + RHYTHM.minSeconds - 0.01, true, "y aleja la próxima mezcla");
});

it("el ritmo no corta dos veces seguidas y un golpe sube la vara", () => {
  const ready = hear(createRhythm(() => 0.999), 15.1).state;
  const first = stepRhythm(ready, 0.05, HIT, () => 0.999);
  eq(first.change, "cut");
  eq(first.state.bar, RHYTHM.bandRatioCap, "la vara queda en lo que causó el corte");
  // Just before the minimum pause it does not cut.
  const soon = hear(first.state, RHYTHM.minHardCutGapSeconds - 0.2, QUIET, () => 0.999);
  eq(soon.changes, []);
  eq(stepRhythm(soon.state, 0.05, HIT, () => 0.999).change, null, "demasiado pronto");
  // After the pause, the bar is still high: an equally strong hit does not manage to exceed it.
  const later = hear(soon.state, 1, QUIET, () => 0.999).state;
  eq(later.bar > RHYTHM.hardCutRatio + 2, true, "la vara baja de a poco");
  eq(stepRhythm(later, 0.05, { bass: later.average!.bass * 5, mid: later.average!.mid * 5, treble: later.average!.treble * 5 }, () => 0.999).change, null, "cinco veces no alcanza todavía");
});

it("la vara vuelve a su piso con la vida media", () => {
  const start: RhythmState = { ...createRhythm(() => 0.999), bar: RHYTHM.hardCutRatio + 4 };
  const { state } = hear(start, RHYTHM.barHalflifeSeconds, QUIET, () => 0.999);
  eq(Math.abs(state.bar - (RHYTHM.hardCutRatio + 2)) < 0.01, true, "a la mitad: " + state.bar);
  const low: RhythmState = { ...createRhythm(() => 0.999), bar: RHYTHM.hardCutRatio };
  eq(hear(low, 10, QUIET, () => 0.999).state.bar, RHYTHM.hardCutRatio, "nunca baja del piso");
});

it("relativeLoudness compara con lo reciente, limita cada banda y calla en el silencio", () => {
  eq(relativeLoudness({ bass: 2, mid: 2, treble: 2 }, { bass: 1, mid: 1, treble: 1 }), 2);
  eq(relativeLoudness({ bass: 3, mid: 0, treble: 0 }, { bass: 1, mid: 1, treble: 1 }), 1, "promedia las tres");
  eq(relativeLoudness({ bass: 0, mid: 0, treble: 1000 }, { bass: 1, mid: 1, treble: 1 }), RHYTHM.bandRatioCap / 3, "un platillo no basta");
  eq(relativeLoudness(HIT, { bass: 1e-9, mid: 1e-9, treble: 1e-9 }), 0, "tras el silencio no hay proporción");
  const silent = hear(createRhythm(() => 0.999), 20, { bass: 0, mid: 0, treble: 0 }, () => 0.999).state;
  eq(stepRhythm(silent, 0.05, HIT, () => 0.999).change, null, "lo primero tras un silencio no corta");
});

it("noteChange aleja la próxima mezcla y forgetAverage olvida la canción anterior", () => {
  const later = hear(createRhythm(() => 0), 10, QUIET, () => 0).state;
  const noted = noteChange(later, () => 0);
  eq(noted.nextBlendAt, later.clock + RHYTHM.minSeconds);
  eq(noted.lastChangeAt, later.clock);
  const forgotten = forgetAverage(later);
  eq(forgotten.average, null);
  eq(forgotten.averageAge, 0);
  eq(forgotten.clock, later.clock, "el reloj sigue");
  eq(stepRhythm({ ...forgotten, clock: 40, lastChangeAt: 0, nextBlendAt: 99 }, 0.05, HIT, half).change, null, "sin media no se corta");
});

it("bandEnergies reparte el espectro en graves, medios y agudos", () => {
  // 1024 bins a 44100/2048 = 21.5 Hz por bin.
  const db = new Float32Array(1024).fill(-Infinity);
  db[0] = 0; // continua: no es sonido
  db[5] = 0; // 107 Hz
  db[50] = -10; // 1076 Hz
  db[200] = -20; // 4306 Hz
  db[600] = 0; // 12.9 kHz: fuera
  const b = bandEnergies(db, 44100, 2048);
  eq(b.bass, 1);
  eq(Math.abs(b.mid - 0.1) < 1e-6, true, String(b.mid));
  eq(Math.abs(b.treble - 0.01) < 1e-6, true, String(b.treble));
  // Exact limits at 1 Hz per bin.
  const edge = new Float32Array(9000).fill(-Infinity);
  edge[250] = 0;
  edge[251] = 0;
  edge[2000] = 0;
  edge[2001] = 0;
  edge[8000] = 0;
  edge[8001] = 0;
  const e = bandEnergies(edge, 2, 2);
  eq([e.bass, e.mid, e.treble], [1, 2, 2]);
});

it("pickPreset no repite lo reciente y respeta el orden si no es aleatorio", () => {
  eq(pickPreset(0, null, [], true, half), null);
  eq(pickPreset(5, 1, [], false, half), 2, "sigue");
  eq(pickPreset(5, 4, [], false, half), 0, "da la vuelta");
  eq(pickPreset(5, null, [], false, half), 0);
  eq(pickPreset(3, 2, [0, 1], true, () => 0.99), 0, "se evita la mitad: con tres, solo la última");
  eq(pickPreset(2, 1, [0, 1], true, () => 0.99), 0, "con todo reciente, cualquiera menos la actual");
  eq(pickPreset(1, 0, [0], true, half), 0, "con una sola no hay otra");
  const history = Array.from({ length: 24 }, (_, i) => i);
  const seen = new Set<number>();
  for (let r = 0; r < 1; r += 0.01) seen.add(pickPreset(50, 24, history, true, () => r)!);
  eq(Math.min(...seen), 25, "solo las que no salieron hace poco");
  eq(Math.max(...seen), 49);
  // The recent ones are the last 24; anything older counts again.
  const older = [0, ...history.map((i) => i + 1)];
  eq(pickPreset(50, 25, older, true, () => 0), 0);
  // With few presets half are avoided, and there is always one left to come up.
  const few = Array.from({ length: 22 }, (_, i) => i);
  const open = new Set<number>();
  for (let r = 0; r < 1; r += 0.01) open.add(pickPreset(22, 21, few, true, () => r)!);
  eq([...open].sort((a, b) => a - b), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
});

// ---------------------------------------------------------------- Milkdrop director

function director(over: { allowedPresets?: string[]; playing?: boolean; open?: boolean; randomize?: boolean } = {}) {
  const log: Array<Record<string, unknown>> = [];
  const state = {
    media: { status: over.playing === false ? "STOPPED" : "PLAYING" },
    windows: { genWindows: { milkdrop: { open: over.open !== false } } },
    milkdrop: {
      presets: ["a", "b", "c"].map((name) => ({ name, type: "RESOLVED" as const })) as Array<{ name: string; type: "RESOLVED" | "UNRESOLVED"; getPreset?: () => Promise<unknown> }>,
      currentPresetIndex: 0 as number | null,
      presetHistory: [] as number[],
      randomize: over.randomize !== false,
      butterchurn: {} as unknown,
    },
  };
  const d = new MilkdropDirector({ random: () => 0, allowedPresets: over.allowedPresets });
  const store = { getState: () => state, dispatch: (a: unknown): unknown => send(a) };
  const send: (a: unknown) => unknown = d.middleware(store)((a: unknown) => {
    const action = a as Record<string, unknown>;
    log.push(action);
    if (action.type === "SELECT_PRESET_AT_INDEX") state.milkdrop.currentPresetIndex = action.index as number;
    return a;
  });
  let level = -40;
  const analyser = { fftSize: 0, smoothingTimeConstant: 1, frequencyBinCount: 1024, context: { sampleRate: 44100 }, getFloatFrequencyData: (b: Float32Array) => b.fill(level) };
  const connected: unknown[] = [];
  const made = { launchSongTitleAnim: (t: string) => titles.push(t), connectAudio: (n: unknown) => connected.push(n), render: () => "dibuja" };
  const titles: string[] = [];
  const createArgs: unknown[][] = [];
  send({ type: "GOT_BUTTERCHURN", butterchurn: { createVisualizer: (...args: unknown[]) => { createArgs.push(args); return made; } } });
  const got = log.pop() as { butterchurn: { createVisualizer: (...args: unknown[]) => typeof made } };
  const visualizer = got.butterchurn.createVisualizer("ctx", "canvas", { width: 10, meshWidth: 32, meshHeight: 24 });
  const node = { context: { createAnalyser: () => analyser }, connect: (t: unknown) => connected.push(t) };
  visualizer.connectAudio(node as never);
  const run = (seconds: number) => {
    for (let i = 0; i < Math.round(seconds * 20); i++) d.tick(0.05);
  };
  return { d, log, state, send, run, setLevel: (v: number) => (level = v), analyser, connected, visualizer, node, titles, createArgs, selects: () => log.filter((a) => a.type === "SELECT_PRESET_AT_INDEX") };
}

it("el director quita el título, usa la malla clásica y escucha el audio sin robárselo", () => {
  const t = director();
  t.visualizer.launchSongTitleAnim("Baby's in Black");
  eq(t.titles, [], "no se dibuja");
  eq(t.visualizer.render(), "dibuja", "el resto sigue igual");
  eq(t.createArgs[0][0], "ctx");
  eq(t.createArgs[0][1], "canvas");
  eq(t.createArgs[0][2], { width: 10, meshWidth: 48, meshHeight: 36 });
  eq(t.connected, [t.node, t.analyser], "Butterchurn recibe el audio y el analizador también");
  eq(t.analyser.fftSize, 2048);
  eq(t.analyser.smoothingTimeConstant, 0, "un golpe no debe llegar suavizado");
});

it("el director deja pasar las demás acciones intactas", () => {
  const t = director();
  const other = { type: "PLAY" };
  t.send(other);
  eq(t.log[t.log.length - 1], other);
});

it("el director mezcla con la transición normal y corta sin ella", () => {
  const t = director();
  t.run(16.1);
  eq(t.log.filter((a) => a.type === "PRESET_REQUESTED").length, 1, "pasa por el historial de Webamp");
  eq(t.selects().map((a) => a.transitionType), [0]);
  const c = director();
  c.run(15.1);
  c.setLevel(0);
  c.run(0.1);
  eq(c.selects().map((a) => a.transitionType), [1]);
});

it("el director elige otro preset distinto del actual", () => {
  const t = director();
  t.run(16.1);
  eq(t.selects()[0].index !== 0, true);
  const inOrder = director({ randomize: false });
  inOrder.run(16.1);
  eq(inOrder.selects()[0].index, 1, "sin aleatorio sigue el orden");
});

it("el director espera si nada suena o si Milkdrop está cerrado", () => {
  const stopped = director({ playing: false });
  stopped.run(40);
  eq(stopped.selects(), [], "detenido");
  const closed = director({ open: false });
  closed.run(40);
  eq(closed.selects(), [], "cerrado");
  // Pausing stops its clock: on return it does not change abruptly.
  const t = director({ playing: false });
  t.run(100);
  t.state.media.status = "PLAYING";
  t.run(15);
  eq(t.selects(), []);
  t.state.milkdrop.presets = [];
  t.run(30);
  eq(t.selects(), [], "sin presets no hay nada que elegir");
});

it("el director respeta Scroll Lock sin que el temporizador de Webamp se encienda", () => {
  const t = director();
  const before = t.log.length;
  t.send({ type: "TOGGLE_PRESET_CYCLING" });
  eq(t.log.length, before, "esa acción no llega al estado de Webamp");
  eq(t.d.isLocked, true);
  t.run(40);
  eq(t.selects(), [], "bloqueado");
  t.send({ type: "TOGGLE_PRESET_CYCLING" });
  eq(t.d.isLocked, false);
  t.run(17);
  eq(t.selects().length, 1, "y vuelve a cambiar");
});

it("un cambio a mano reinicia la cuenta; el propio no la reinicia dos veces", () => {
  const t = director();
  t.run(15);
  t.send({ type: "SELECT_PRESET_AT_INDEX", index: 2, transitionType: 2 });
  t.log.length = 0;
  t.run(15);
  eq(t.selects(), [], "cuenta desde el cambio a mano");
  t.run(1.2);
  eq(t.selects().length, 1);
});

it("una canción nueva olvida lo fuerte de la anterior", () => {
  const t = director();
  t.run(15.1);
  t.send({ type: "PLAY_TRACK", id: 1 });
  t.setLevel(0);
  t.run(0.1);
  eq(t.selects(), [], "la media ya no sirve para comparar");
  const buffered = director();
  buffered.run(15.1);
  buffered.send({ type: "BUFFER_TRACK", id: 1 });
  buffered.setLevel(0);
  buffered.run(0.1);
  eq(buffered.selects(), []);
});

it("el director filtra los presets y nunca deja a Milkdrop sin visuales", () => {
  const presets = [{ name: "a" }, { name: "b" }, { name: "c" }];
  const some = director({ allowedPresets: ["b"] });
  some.send({ type: "GOT_BUTTERCHURN_PRESETS", presets });
  eq((some.log[some.log.length - 1] as { presets: unknown[] }).presets, [{ name: "b" }]);
  const none = director({ allowedPresets: ["zz"] });
  none.send({ type: "GOT_BUTTERCHURN_PRESETS", presets });
  eq((none.log[none.log.length - 1] as { presets: unknown[] }).presets, presets, "sin coincidencias, todos");
  const all = director();
  all.send({ type: "GOT_BUTTERCHURN_PRESETS", presets });
  eq((all.log[all.log.length - 1] as { presets: unknown[] }).presets, presets);
});

it("el director descarta los presets que llegan después de la lista inicial (soltados por el usuario)", () => {
  const presets = [{ name: "a" }, { name: "b" }];
  const t = director({ allowedPresets: ["b"] });
  t.send({ type: "GOT_BUTTERCHURN_PRESETS", presets });
  const forwarded = () => t.log.filter((a) => a.type === "GOT_BUTTERCHURN_PRESETS").length;
  eq(forwarded(), 1);
  // Webamp dispatches the same action for files dropped on the Milkdrop window.
  t.send({ type: "GOT_BUTTERCHURN_PRESETS", presets: [{ name: "evil" }] });
  t.send({ type: "GOT_BUTTERCHURN_PRESETS", presets: [{ name: "b" }] });
  eq(forwarded(), 1, "solo pasa la lista inicial");
  // Without an allowlist (no filtering requested) nothing changes.
  const open = director();
  open.send({ type: "GOT_BUTTERCHURN_PRESETS", presets });
  open.send({ type: "GOT_BUTTERCHURN_PRESETS", presets });
  eq(open.log.filter((a) => a.type === "GOT_BUTTERCHURN_PRESETS").length, 2);
});

it("el director resuelve un preset perezoso antes de elegirlo", async () => {
  const t = director({ randomize: false });
  t.state.milkdrop.presets[1] = { name: "b", type: "UNRESOLVED", getPreset: async () => ({ json: 1 }) };
  t.run(16.1);
  await new Promise((r) => setTimeout(r, 0));
  eq(t.log.filter((a) => a.type !== "GOT_BUTTERCHURN").map((a) => a.type), ["PRESET_REQUESTED", "RESOLVE_PRESET_AT_INDEX", "SELECT_PRESET_AT_INDEX"]);
  eq((t.log.find((a) => a.type === "RESOLVE_PRESET_AT_INDEX") as { json: unknown }).json, { json: 1 });
});

it("un temporizador atrasado no cuenta como minutos de música", () => {
  const t = director();
  t.d.tick(1000);
  eq(t.selects(), []);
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
