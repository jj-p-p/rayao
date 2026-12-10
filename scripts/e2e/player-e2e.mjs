#!/usr/bin/env node
// Integration test of the player's windows and controls against the real UI and
// the real Webamp, in headless Edge driven over the DevTools protocol. No
// dependencies: Node's own fetch and WebSocket. The Tauri shell is replaced by a
// mock, so it needs no build, no drive and no running app.
//
//   node scripts/e2e/player-e2e.mjs [--shots <dir>] [--no-fix-check]
//
// Exit code 0 = every check passed. This covers what the unit tests cannot: that
// Webamp's own resize handling and Rayao's layout really cooperate on screen.

import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const VITE_PORT = 1530;
const DEBUG_PORT = 9333;
const shotsArg = process.argv.indexOf("--shots");
const SHOTS = shotsArg > 0 ? resolve(process.argv[shotsArg + 1]) : null;
if (SHOTS) mkdirSync(SHOTS, { recursive: true });

const EDGE = ["C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "C:/Program Files/Microsoft/Edge/Application/msedge.exe"].find(existsSync);
if (!EDGE) {
  console.error("No se encontró Microsoft Edge.");
  process.exit(2);
}

// ---------------------------------------------------------------- mock of the shell

// Runs in the page before any script. Survives reloads through localStorage, which
// is what makes a reload equivalent to restarting the app.
const MOCK = `(() => {
  const albums = [];
  for (let i = 0; i < 40; i++) {
    const tracks = [];
    for (let n = 1; n <= 14; n++) tracks.push({ path: "C:\\\\M\\\\A" + i + "\\\\" + n + ".flac", title: "Pista " + n + " del disco " + i, artist: "Artista " + i, album: "Disco " + i, albumArtist: null, year: "19" + (60 + i), trackNumber: n, discNumber: 1, durationSeconds: 200, sampleRate: 44100, bitsPerSample: 16, channels: 2, hasLyrics: false });
    albums.push({ id: "a" + i, artist: "Artista " + i, title: "Disco " + i, year: "19" + (60 + i), folder: "C:\\\\M\\\\A" + i, coverPath: null, tracks });
  }
  // The two real folders from the user's report.
  const STROKES = "C:\\\\M\\\\Strokes";
  const REM = "C:\\\\M\\\\REM";
  const STROKES_TITLES = ["You Only Live Once", "Juicebox", "Heart in a Cage", "Razorblade", "On the Other Side", "Vision of Division", "Ask Me Anything", "Electricityscape", "Killing Lies", "Fear of Sleep", "15 Minutes", "Ize of the World", "Evening Sun", "Red Light"];
  const STROKES_STARTS = ["00:00:00", "03:09:17", "06:23:00", "09:40:00", "12:50:00", "17:50:00", "22:00:00", "24:00:00", "28:00:00", "32:30:00", "36:58:52", "41:33:07", "46:02:20", "49:08:20"];
  const bare = (name, folder, seconds) => ({ path: folder + "\\\\" + name + ".flac", title: name, artist: "Artista desconocido", album: "2005 - First Impressions of Earth", albumArtist: null, year: null, trackNumber: null, discNumber: null, durationSeconds: seconds, sampleRate: 44100, bitsPerSample: 16, channels: 2, hasLyrics: false });
  const strokesTracks = STROKES_TITLES.slice(0, 11).map((title, i) => bare(String(i + 1).padStart(2, "0") + ". " + title, STROKES, 240));
  strokesTracks.push(bare("The Strokes - First Impressions of Earth", STROKES, 3139.96));
  albums.unshift({ id: "strokes", artist: "Artista desconocido", title: "2005 - First Impressions of Earth", year: "", folder: STROKES, coverPath: null, tracks: strokesTracks });
  albums.unshift({ id: "rem", artist: "R.E.M.", title: "Part Lies", year: "2011", folder: REM, coverPath: null, tracks: [{ ...bare("R.E.M. - Part Lies", REM, 240), album: "Part Lies", artist: "R.E.M.", year: "2011", durationSeconds: 300 }] });
  const cueOf = (file, performer, title, year, titles, starts) => 'PERFORMER "' + performer + '"\\nTITLE "' + title + '"\\nREM DATE ' + year + '\\nFILE "' + file + '" WAVE\\n' + titles.map((t, i) => "  TRACK " + String(i + 1).padStart(2, "0") + ' AUDIO\\n    PERFORMER "' + performer + '"\\n    TITLE "' + t + '"\\n    INDEX 01 ' + starts[i] + "\\n").join("");
  const inspections = {
    [STROKES]: { folder: STROKES, cue: { fileName: "The Strokes - First Impressions of Earth.cue", text: cueOf("The Strokes - First Impressions of Earth.flac", "The Strokes", "First Impressions of Earth", "2005", STROKES_TITLES, STROKES_STARTS) }, flacs: strokesTracks.map((t, i) => (i === 11 ? { path: t.path, sizeBytes: 304461736, declaredSeconds: 3139.96, audioEndSeconds: 2592, md5Unset: true } : { path: t.path, sizeBytes: 25000000, declaredSeconds: 240, audioEndSeconds: 240, md5Unset: false })) },
    [REM]: { folder: REM, cue: { fileName: "R.E.M. - Part Lies.cue", text: cueOf("R.E.M. - Part Lies.flac", "R.E.M.", "Part Lies", "2011", ["Uno", "Dos"], ["00:00:00", "02:30:00"]) }, flacs: [{ path: REM + "\\\\R.E.M. - Part Lies.flac", sizeBytes: 50000000, declaredSeconds: 300, audioEndSeconds: 300, md5Unset: false }] },
  };
  const index = { scannedAt: "2026-11-08T00:00:00Z", roots: ["C:\\\\M"], albums };
  const seconds = [183, 140, 242, 220, 221, 279, 186, 171, 235, 218, 281, 190, 216, 181];
  let at = 0;
  const msf = (s) => String(Math.floor(s / 60)).padStart(2, "0") + ":" + String(s % 60).padStart(2, "0") + ":00";
  const tocTracks = seconds.map((s, i) => { const t = { number: i + 1, startMsf: msf(at), lengthMsf: msf(s), seconds: s, isAudio: true, preEmphasis: false }; at += s; return t; });
  const unknownDisc = { drive: { letter: "I", offset: 6, offsetKnown: true, hasDisc: true, hasAudio: true, toc: { tocId: "x", musicBrainzId: "x", arId: "x", cddbId: "x", trackCount: 14, audioTracks: 14, firstAudio: 1, totalSeconds: at, tracks: tocTracks } }, accurateRip: { found: true, status: "", confidence: 48 }, ctdb: { found: false, status: "", entries: [] }, releases: [{ source: "blank", artist: "Artista desconocido", album: "Álbum desconocido", year: "", genre: "", tracks: tocTracks.map((t) => ({ title: "Track " + String(t.number).padStart(2, "0"), artist: "Artista desconocido" })) }] };
  const mutantes = { id: "8f4991ca-76e7-480e-ae01-13fc13974b40", title: "Everything Is Possible! The Best of Os Mutantes", date: "1999", country: "US", "artist-credit": [{ name: "Os Mutantes" }], "cover-art-archive": { front: true }, media: [{ position: 1, format: "CD", "track-count": 14, tracks: seconds.map((s, i) => ({ number: String(i + 1), position: i + 1, title: "Tema " + (i + 1), length: s * 1000, "artist-credit": [{ name: "Os Mutantes" }] })) }] };
  const realFetch = window.fetch.bind(window);
  window.fetch = (url, init) => {
    if (String(url).startsWith("https://musicbrainz.org/ws/2/discid/")) {
      (window.__mbUrls = window.__mbUrls || []).push(String(url));
      return Promise.resolve(new Response(JSON.stringify({ "release-count": 1, releases: [mutantes] }), { status: 200, headers: { "Content-Type": "application/json" } }));
    }
    if (String(url).startsWith("https://musicbrainz.org/ws/2/release?")) return Promise.resolve(new Response(JSON.stringify({ releases: [mutantes] }), { status: 200, headers: { "Content-Type": "application/json" } }));
    if (String(url).startsWith("https://musicbrainz.org/ws/2/release/")) return Promise.resolve(new Response(JSON.stringify(mutantes), { status: 200, headers: { "Content-Type": "application/json" } }));
    // The download of a cover stays pending until the test lets it go.
    if (String(url).startsWith("https://coverartarchive.org/release/")) return new Promise((resolve) => { window.__releaseCover = () => resolve(new Response(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]), { status: 200, headers: { "Content-Type": "image/jpeg" } })); });
    return realFetch(url, init);
  };
  const defaults = { uiMode: "listen", milkdropOnStart: true, webampScale: 2, volume: 60, showQueuePane: true, showNowPlaying: true, showLyrics: true, outDir: "C:\\\\M" };
  const read = (k, d) => { try { const v = localStorage.getItem(k); return v === null ? d : JSON.parse(v); } catch { return d; } };
  const handlers = {
    engine_info: () => ({ engine_path: "x", engine_present: true, music_dir: "C:\\\\M", settings_path: "x" }),
    load_settings: () => read("settings", defaults),
    save_settings: (a) => { localStorage.setItem("settings", JSON.stringify(a.settings)); return null; },
    library_get: () => index,
    library_roots_get: () => ["C:\\\\M"],
    eq_profiles_get: () => ({ byAlbum: {}, presets: {}, global: null }),
    player_session_get: () => read("session", null),
    player_session_set: (a) => { localStorage.setItem("session", JSON.stringify(a.session)); return null; },
    player_layout_get: () => read("layout", null),
    player_layout_set: (a) => { localStorage.setItem("layout", JSON.stringify(a.layout)); window.__layoutWrites = (window.__layoutWrites || 0) + 1; return null; },
    frontend_log: (a) => { (window.__log = window.__log || []).push(a.entry); return null; },
    skins_list: () => [], skins_trash_list: () => [],
    engine_drives: () => ({ drives: [unknownDisc.drive] }),
    engine_lookup: () => unknownDisc,
    album_inspect: (a) => inspections[a.folder],
    track_lyrics_embedded: () => ({ synced: Array.from({ length: 60 }, (_, i) => "[" + String(Math.floor(i * 5 / 60)).padStart(2, "0") + ":" + String(i * 5 % 60).padStart(2, "0") + ".00]Verso número " + i).join("\\n"), plain: null }),
    album_cover_stage: () => ({ mime: "image/jpeg", bytes: 7 }),
    album_apply_edit: (a) => { window.__lastEdit = a.edit; return { index, written: a.edit.tracks.length, failed: [] }; },
    album_split: (a) => { window.__lastSplit = a; return index; },
    album_set_aside: (a) => { window.__lastAside = a; return index; },
  };
  let nextId = 1;
  const callbacks = new Map();
  const listeners = [];
  handlers["plugin:event|listen"] = (a) => { listeners.push({ event: a.event, handler: a.handler }); return listeners.length; };
  handlers.taskbar_set_playing = (a) => { (window.__taskbarPlaying = window.__taskbarPlaying || []).push(a.playing); return null; };
  // Delivers an event the way the shell would.
  window.__emit = (event, payload) => { for (const l of listeners) if (l.event === event && callbacks.has(l.handler)) callbacks.get(l.handler)({ event, id: 0, payload }); };
  window.__TAURI_INTERNALS__ = {
    invoke: async (cmd, args) => (handlers[cmd] ? handlers[cmd](args || {}) : null),
    transformCallback: (cb) => { const id = nextId++; callbacks.set(id, cb); return id; },
    unregisterCallback: (id) => callbacks.delete(id),
    convertFileSrc: (p) => "data:," + encodeURIComponent(p),
    metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main", windowLabel: "main" } },
  };
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} };
  window.addEventListener("error", (e) => (window.__errors = window.__errors || []).push(String(e.message)));
  window.addEventListener("unhandledrejection", (e) => (window.__errors = window.__errors || []).push(String(e.reason)));
})();`;

// ---------------------------------------------------------------- DevTools client

class Cdp {
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.pending = new Map();
    ws.addEventListener("message", (m) => {
      const msg = JSON.parse(m.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { ok, fail } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) fail(new Error(msg.error.message));
        else ok(msg.result);
      }
    });
    // If the browser goes away, every pending call fails instead of waiting forever.
    this.closed = null;
    ws.addEventListener("close", () => {
      this.closed = new Error("se cerró la conexión con el navegador");
      for (const { fail } of this.pending.values()) fail(this.closed);
      this.pending.clear();
    });
  }
  send(method, params = {}) {
    if (this.closed) return Promise.reject(this.closed);
    const id = ++this.id;
    return new Promise((ok, fail) => {
      this.pending.set(id, { ok, fail });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async ev(expression) {
    const r = await this.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value;
  }
  // Runs `fn` in the page with `args` passed as values over the protocol: no code is assembled
  // from strings, so no value can become code.
  async call(fn, ...args) {
    const global = await this.send("Runtime.evaluate", { expression: "globalThis" });
    const r = await this.send("Runtime.callFunctionOn", {
      functionDeclaration: fn.toString(),
      objectId: global.result.objectId,
      arguments: args.map((value) => ({ value })),
      awaitPromise: true,
      returnByValue: true,
    });
    await this.send("Runtime.releaseObject", { objectId: global.result.objectId });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value;
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function until(what, fn, timeoutMs = 20000) {
  const start = Date.now();
  let last;
  while (Date.now() - start < timeoutMs) {
    try {
      last = await fn();
      if (last) return last;
    } catch (err) {
      last = err;
    }
    await sleep(100);
  }
  throw new Error(`Tiempo agotado esperando ${what}: ${last instanceof Error ? last.message : JSON.stringify(last)}`);
}

// ---------------------------------------------------------------- checks

let passed = 0;
let failed = 0;

function check(name, condition, detail = "") {
  if (condition) {
    passed++;
    console.log("ok   " + name);
  } else {
    failed++;
    console.log("FAIL " + name + (detail ? "\n     " + detail : ""));
  }
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// Reads the same module instance the app uses, through Vite's module graph.
const HOST = `(await import("/src/player/webampHost.ts")).webampHost`;
const WINDOWS = `(() => { const out = {}; for (const [id, sel] of Object.entries({ main: "#main-window", equalizer: "#equalizer-window", playlist: "#playlist-window", milkdrop: ".gen-window" })) { const el = document.querySelector(sel); if (!el) continue; const r = el.getBoundingClientRect(); out[id] = { left: r.left, top: r.top, width: r.width, height: r.height }; } const s = document.querySelector(".webamp-stage").getBoundingClientRect(); return { stage: { left: s.left, top: s.top, width: s.width, height: s.height }, windows: out }; })()`;

function allInside({ stage, windows }) {
  const out = [];
  for (const [id, w] of Object.entries(windows)) {
    if (w.left < stage.left - 1 || w.top < stage.top - 1 || w.left + w.width > stage.left + stage.width + 1 || w.top + w.height > stage.top + stage.height + 1) out.push(id);
  }
  return out;
}

async function main() {
  const profile = mkdtempSync(join(tmpdir(), "rayao-e2e-"));
  const vite = spawn(process.execPath, [join(ROOT, "node_modules/vite/bin/vite.js"), "--port", String(VITE_PORT), "--strictPort"], { cwd: ROOT, stdio: "ignore" });
  const edge = spawn(EDGE, ["--headless=new", `--remote-debugging-port=${DEBUG_PORT}`, `--user-data-dir=${profile}`, "--no-first-run", "--enable-unsafe-swiftshader", "--use-angle=swiftshader", "--autoplay-policy=no-user-gesture-required", "about:blank"], { stdio: "ignore" });
  const cleanup = async () => {
    edge.kill();
    vite.kill();
    await sleep(1000);
    try {
      rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
    } catch {
      // Edge may still hold the folder for a moment; it is a temp folder.
    }
  };

  try {
    await until("Vite", () => fetch(`http://localhost:${VITE_PORT}/`).then((r) => r.ok));
    const target = await until("Edge", () => fetch(`http://127.0.0.1:${DEBUG_PORT}/json/new?about:blank`, { method: "PUT" }).then((r) => r.json()));
    const ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((ok, fail) => {
      ws.addEventListener("open", ok);
      ws.addEventListener("error", fail);
      ws.addEventListener("close", () => fail(new Error("se cerró la conexión con el navegador")));
    });
    const cdp = new Cdp(ws);
    await cdp.send("Page.enable");
    await cdp.send("Runtime.enable");
    await cdp.send("Emulation.setFocusEmulationEnabled", { enabled: true });
    await cdp.send("Page.addScriptToEvaluateOnNewDocument", { source: MOCK });

    const viewport = (width, height) => cdp.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
    const shot = async (name) => {
      if (!SHOTS) return;
      const { data } = await cdp.send("Page.captureScreenshot", { format: "png" });
      writeFileSync(join(SHOTS, name + ".png"), Buffer.from(data, "base64"));
    };
    const ready = () => until("Webamp", () => cdp.ev(`(async () => { const h = ${HOST}; return h.ready && document.querySelector("#main-window") !== null; })()`));
    const load = async () => {
      await cdp.send("Page.navigate", { url: `http://localhost:${VITE_PORT}/` });
      await ready();
      await sleep(600);
    };
    const geometry = () => cdp.ev(WINDOWS);
    const saved = () => cdp.ev(`JSON.parse(localStorage.getItem("layout"))`);
    const storeWindows = () => cdp.ev(`(async () => { const g = (${HOST}).getStore().getState().windows.genWindows; const out = {}; for (const k of Object.keys(g)) out[k] = { open: g[k].open, shade: g[k].shade, size: g[k].size, position: g[k].position }; return out; })()`);
    const dispatch = (action) =>
      cdp.call(async (action) => {
        (await import("/src/player/webampHost.ts")).webampHost.getStore().dispatch(action);
      }, action);
    const drag = async (from, to) => {
      await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: from.x, y: from.y });
      await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: from.x, y: from.y, button: "left", clickCount: 1 });
      const steps = 6;
      for (let i = 1; i <= steps; i++) {
        await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: from.x + ((to.x - from.x) * i) / steps, y: from.y + ((to.y - from.y) * i) / steps, button: "left", buttons: 1 });
      }
      await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: to.x, y: to.y, button: "left", clickCount: 1 });
      await sleep(100);
    };
    const clickAt = async (x, y) => {
      await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
      await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 });
      await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 });
      await sleep(100);
    };
    const center = (selector) =>
      cdp.call((selector) => {
        const r = document.querySelector(selector).getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      }, selector);
    const openTools = async () => {
      const c = await center(`button[aria-haspopup="menu"]`);
      await clickAt(c.x, c.y);
      await until("el menú", () => cdp.ev(`document.querySelector(".menu") !== null`));
    };
    const pickTool = async (label) => {
      await openTools();
      const pos = await cdp.call((label) => {
        const b = [...document.querySelectorAll(".menu-item")].find((x) => x.textContent.trim().startsWith(label));
        const r = b.getBoundingClientRect();
        return { x: r.left + 20, y: r.top + r.height / 2 };
      }, label);
      await clickAt(pos.x, pos.y);
      await sleep(150);
    };

    // ---------------------------------------------------------- first run
    await viewport(1919, 1031);
    await load();
    await shot("01-primer-arranque");
    let g = await geometry();
    check("primer arranque: Milkdrop está a la vista", Boolean(g.windows.milkdrop), JSON.stringify(g.windows));
    check("primer arranque: todas las ventanas caben en el escenario", allInside(g).length === 0, "fuera: " + allInside(g) + " " + JSON.stringify(g));
    check("primer arranque: Winamp en 2x", g.windows.main?.width === 550, JSON.stringify(g.windows.main));

    // ---------------------------------------------------------- the user's arrangement
    const milkdropTop = await cdp.ev(`(() => { const r = document.querySelector(".gen-window .gen-top").getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    await drag(milkdropTop, { x: milkdropTop.x + 40, y: milkdropTop.y + 30 });
    await dispatch({ type: "WINDOW_SIZE_CHANGED", windowId: "playlist", size: [0, 3] });
    await dispatch({ type: "WINDOW_SIZE_CHANGED", windowId: "milkdrop", size: [0, 4] });
    await sleep(600);
    const arranged = await storeWindows();
    let disk = await saved();
    check("mover con el ratón cambia la posición de Milkdrop", disk?.windows?.milkdrop?.x === arranged.milkdrop.position.x && disk?.windows?.milkdrop?.y === arranged.milkdrop.position.y, JSON.stringify({ disk: disk?.windows?.milkdrop, store: arranged.milkdrop }));
    check("el tamaño queda guardado en disco", same(disk?.windows?.playlist?.size, [0, 3]) && same(disk?.windows?.milkdrop?.size, [0, 4]), JSON.stringify(disk?.windows));
    const movedPosition = arranged.milkdrop.position;
    check("Milkdrop se movió de verdad", movedPosition.x !== 562 || movedPosition.y !== 12, JSON.stringify(movedPosition));
    await shot("02-disposicion-del-usuario");
    const beforeScreens = await saved();

    // ---------------------------------------------------------- another screen
    for (const [w, h, label] of [[1366, 768, "laptop"], [960, 640, "mínima"], [1100, 700, "angosta"]]) {
      await viewport(w, h);
      await sleep(500);
      const now = await storeWindows();
      g = await geometry();
      check(`pantalla ${label}: Webamp no resetea tamaños`, same(now.playlist.size, [0, 3]) && same(now.milkdrop.size, [0, 4]), JSON.stringify(now));
      check(`pantalla ${label}: Milkdrop sigue abierto`, now.milkdrop.open === true && Boolean(g.windows.milkdrop));
      const stageFits = g.windows.milkdrop.width <= g.stage.width && g.windows.milkdrop.height <= g.stage.height;
      const off = allInside(g).filter((id) => g.windows[id].width <= g.stage.width && g.windows[id].height <= g.stage.height);
      check(`pantalla ${label}: ninguna ventana queda fuera del escenario (${Math.round(g.stage.width)}x${Math.round(g.stage.height)}, Milkdrop cabe: ${stageFits})`, off.length === 0, "fuera: " + off + " " + JSON.stringify(g));
      check(`pantalla ${label}: no se reescribe lo que el usuario decidió`, same(await saved(), beforeScreens), JSON.stringify(await saved()));
      await shot(`03-pantalla-${w}x${h}`);
    }
    await viewport(2560, 1400);
    await sleep(500);
    await shot("04-pantalla-grande");
    check("pantalla grande: nada se mueve", same((await storeWindows()).milkdrop.position, movedPosition), JSON.stringify((await storeWindows()).milkdrop));
    await viewport(1919, 1031);
    await sleep(500);
    const back = await storeWindows();
    check("al volver a la pantalla original, cada ventana vuelve a su lugar", same(back.milkdrop.position, movedPosition) && same(back.main.position, arranged.main.position) && same(back.playlist.position, arranged.playlist.position), JSON.stringify(back));

    // ---------------------------------------------------------- restart
    await load();
    const restarted = await storeWindows();
    check("reinicio: la posición de Milkdrop resiste", same(restarted.milkdrop.position, movedPosition), JSON.stringify(restarted.milkdrop));
    check("reinicio: los tamaños resisten", same(restarted.playlist.size, [0, 3]) && same(restarted.milkdrop.size, [0, 4]), JSON.stringify(restarted));
    check("reinicio: Milkdrop sigue abierto", restarted.milkdrop.open === true);
    check("reinicio: Webamp no las centra", same(restarted.main.position, arranged.main.position), JSON.stringify(restarted.main));
    await shot("05-tras-reinicio");

    // ---------------------------------------------------------- volume, both ways
    const rayaoVolume = () => cdp.ev(`Number(document.querySelector(".volume-range").value)`);
    const storeVolume = () => cdp.ev(`(async () => (${HOST}).volume())()`);
    check("el volumen guardado llega a Winamp", (await storeVolume()) === 60, String(await storeVolume()));
    await dispatch({ type: "SET_VOLUME", volume: 25 });
    await sleep(100);
    check("mover el volumen de Winamp mueve el de Rayao", (await rayaoVolume()) === 25, String(await rayaoVolume()));
    await cdp.ev(`(() => { const el = document.querySelector(".volume-range"); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(el, "80"); el.dispatchEvent(new Event("input", { bubbles: true })); })()`);
    await sleep(100);
    check("mover el volumen de Rayao mueve el de Winamp", (await storeVolume()) === 80, String(await storeVolume()));
    const muteButton = await center(`button[aria-label="Silencio"]`);
    await clickAt(muteButton.x, muteButton.y);
    await sleep(100);
    check("silenciar deja Winamp en 0 y Rayao en 0", (await storeVolume()) === 0 && (await rayaoVolume()) === 0);
    await dispatch({ type: "SET_VOLUME", volume: 40 });
    await sleep(100);
    check("mover Winamp quita el silencio de Rayao", (await rayaoVolume()) === 40 && (await cdp.ev(`document.querySelector('button[aria-label="Silencio"]') !== null`)));
    await sleep(600);
    check("el volumen que viene de Winamp también se guarda", (await cdp.ev(`JSON.parse(localStorage.getItem("settings") || "{}").volume`)) === 40);

    // ---------------------------------------------------------- equalizer, both ways
    await pickTool("Ecualizador");
    const band = (i) => cdp.ev(`Number(document.querySelectorAll(".eq-band input")[${i}].value)`);
    await dispatch({ type: "SET_BAND_VALUE", band: 1000, value: 100 });
    await sleep(100);
    check("banda de Winamp mueve la de Rayao", (await band(5)) === 12, String(await band(5)));
    await dispatch({ type: "SET_BAND_VALUE", band: "preamp", value: 0 });
    await sleep(100);
    check("preamp de Winamp mueve el de Rayao", (await band(0)) === -12, String(await band(0)));
    // Now with the mouse on the skin's own slider, as the user did it.
    await dispatch({ type: "TOGGLE_WINDOW_SHADE_MODE", windowId: "equalizer" });
    await sleep(200);
    const eqSlider = await cdp.ev(`(() => { const el = document.querySelector("#equalizer-window #band-60"); if (!el) return null; const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, h: r.height }; })()`);
    check("se encontró la banda de 60 Hz en la ventana de Winamp", eqSlider !== null, await cdp.ev(`document.querySelector("#equalizer-window")?.innerHTML.slice(0, 600) ?? "sin ventana"`));
    if (eqSlider) {
      await drag({ x: eqSlider.x, y: eqSlider.y }, { x: eqSlider.x, y: eqSlider.y - eqSlider.h / 2 + 2 });
      await sleep(200);
      const value = await band(1);
      check("arrastrar la banda de 60 Hz en Winamp mueve la de Rayao", value > 6, String(value));
    }
    await dispatch({ type: "TOGGLE_WINDOW_SHADE_MODE", windowId: "equalizer" });
    await sleep(200);
    await shot("06-ecualizador");
    await cdp.ev(`(() => { const el = document.querySelectorAll(".eq-band input")[3]; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(el, "6"); el.dispatchEvent(new Event("input", { bubbles: true })); })()`);
    await sleep(100);
    const sliders = await cdp.ev(`(async () => (${HOST}).getStore().getState().equalizer.sliders)()`);
    check("banda de Rayao mueve la de Winamp", sliders["310"] === 75, JSON.stringify(sliders));
    const stageWithPanel = await geometry();
    check("con el panel abierto Milkdrop sigue a la vista", allInside(stageWithPanel).filter((id) => stageWithPanel.windows[id].height <= stageWithPanel.stage.height).length === 0, JSON.stringify(stageWithPanel));
    await pickTool("Ecualizador");
    await sleep(300);
    check("al cerrar el panel las ventanas vuelven a su lugar", same((await storeWindows()).milkdrop.position, movedPosition), JSON.stringify((await storeWindows()).milkdrop));

    // ---------------------------------------------------------- the EQ's on button
    const eqStoreOn = () => cdp.ev(`(async () => (${HOST}).getStore().getState().equalizer.on)()`);
    await pickTool("Ecualizador");
    const eqPressed = () => cdp.ev(`document.querySelector(".eq-head button").getAttribute("aria-pressed")`);
    await dispatch({ type: "SET_EQ_ON" });
    await sleep(100);
    check("encender el EQ en Winamp se ve en Rayao", (await eqPressed()) === "true");
    await dispatch({ type: "SET_EQ_OFF" });
    await sleep(100);
    check("apagar el EQ en Winamp se ve en Rayao", (await eqPressed()) === "false");
    const eqPower = await center(".eq-head button");
    await clickAt(eqPower.x, eqPower.y);
    await sleep(100);
    check("encender el EQ en Rayao lo enciende en Winamp", (await eqStoreOn()) === true);
    await pickTool("Ecualizador");
    await sleep(200);

    // ---------------------------------------------------------- reachable when it does not fit
    await pickTool("Ecualizador");
    await sleep(200);
    const scroll = await cdp.ev(`(() => { const w = document.querySelector(".stage-wrap"); w.scrollTop = w.scrollHeight; const s = document.querySelector(".webamp-stage").getBoundingClientRect(); return { bottom: s.bottom, inner: window.innerHeight, overflow: getComputedStyle(w).overflowY }; })()`);
    check("con el panel abierto el escenario se alcanza desplazando la columna", scroll.overflow === "auto" && scroll.bottom <= scroll.inner + 1, JSON.stringify(scroll));
    await cdp.ev(`document.querySelector(".stage-wrap").scrollTop = 0`);
    await pickTool("Ecualizador");
    await sleep(200);

    // ---------------------------------------------------------- gear menu
    await openTools();
    const items = await cdp.ev(`[...document.querySelectorAll(".menu-item")].map((b) => b.textContent.trim())`);
    check("la tuerca tiene Skins, Visualizer, Ecualizador, Cola y Tamaño", same(items, ["Skins", "Visualizer", "Ecualizador", "Cola", "Tamaño: 2x"]), JSON.stringify(items));
    check("los botones sueltos ya no están", (await cdp.ev(`[...document.querySelectorAll(".transport-tools .btn")].length`)) === 1 && (await cdp.ev(`document.querySelector(".stage-bar") === null`)));
    check("la barra no dice Milkdrop en ninguna parte", !(await cdp.ev(`document.querySelector(".transport").textContent.includes("Milkdrop")`)));
    const menuEdge = await cdp.ev(`(() => { const m = document.querySelector(".menu").getBoundingClientRect(); const b = document.querySelector('button[aria-haspopup="menu"]').getBoundingClientRect(); return { menu: m.right, button: b.right }; })()`);
    check("el menú de la tuerca se alinea con su botón", Math.abs(menuEdge.menu - menuEdge.button) < 2, JSON.stringify(menuEdge));
    check("Ecualizador tiene un icono propio", await cdp.ev(`document.querySelectorAll(".menu-item")[2].querySelector(".icon-equalizer") !== null`));
    await shot("07-tuerca");
    await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await sleep(100);
    check("Escape cierra el menú", !(await cdp.ev(`document.querySelector(".menu") !== null`)));
    const gear = await center(`button[aria-haspopup="menu"]`);
    await clickAt(gear.x, gear.y);
    await sleep(100);
    check("la tuerca abre el menú", await cdp.ev(`document.querySelector(".menu") !== null`));
    await clickAt(gear.x, gear.y);
    await sleep(100);
    check("la tuerca también lo cierra", !(await cdp.ev(`document.querySelector(".menu") !== null`)));

    // Resizing past the edge of the stage must not leave the window clipped.
    await dispatch({ type: "WINDOW_SIZE_CHANGED", windowId: "milkdrop", size: [5, 4] });
    await sleep(50);
    await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: 5, y: 5, button: "left", clickCount: 1 });
    await sleep(100);
    g = await geometry();
    check("redimensionar más allá del borde no deja Milkdrop recortado", allInside(g).length === 0, JSON.stringify(g));
    await dispatch({ type: "WINDOW_SIZE_CHANGED", windowId: "milkdrop", size: [0, 4] });
    await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: 5, y: 5, button: "left", clickCount: 1 });
    await sleep(100);
    check("al volver al tamaño anterior regresa a su posición", same((await storeWindows()).milkdrop.position, movedPosition), JSON.stringify((await storeWindows()).milkdrop));

    await pickTool("Cola");
    check("la tuerca oculta la cola", await cdp.ev(`document.querySelector(".queue") === null`));
    await pickTool("Cola");
    check("y la vuelve a mostrar", await cdp.ev(`document.querySelector(".queue") !== null`));

    await pickTool("Visualizer");
    check("Visualizer cierra Milkdrop", (await storeWindows()).milkdrop.open === false);
    await sleep(500);
    await load();
    check("reinicio: Milkdrop cerrado sigue cerrado", (await storeWindows()).milkdrop.open === false);
    await pickTool("Visualizer");
    await sleep(500);
    const reopened = await storeWindows();
    g = await geometry();
    check("Visualizer lo abre donde estaba y con su tamaño", reopened.milkdrop.open && same(reopened.milkdrop.position, movedPosition) && same(reopened.milkdrop.size, [0, 4]), JSON.stringify(reopened.milkdrop));
    check("Milkdrop reabierto está a la vista", allInside(g).length === 0, JSON.stringify(g));

    // ---------------------------------------------------------- closing from the skin
    const closeMilkdrop = await center(".gen-window .gen-close");
    await clickAt(closeMilkdrop.x, closeMilkdrop.y);
    await sleep(200);
    await openTools();
    check("cerrar Milkdrop con su X actualiza el menú", (await cdp.ev(`document.querySelectorAll(".menu-item")[1].getAttribute("aria-checked")`)) === "false");
    await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await sleep(100);
    const closeMain = await center("#main-window #close");
    await clickAt(closeMain.x, closeMain.y);
    await sleep(300);
    check("la X de Winamp no hace desaparecer la ventana", await cdp.ev(`document.querySelector("#main-window") !== null`));

    // ---------------------------------------------------------- double size from the skin
    const settingScale = () => cdp.ev(`JSON.parse(localStorage.getItem("settings") || "{}").webampScale`);
    const scaleBefore = (await settingScale()) ?? 2;
    const scaleAfter = { 1: 1.5, 1.5: 2, 2: 1 };
    await dispatch({ type: "TOGGLE_DOUBLESIZE_MODE" });
    await sleep(600);
    check("el botón de tamaño de Winamp pasa al tamaño siguiente", (await settingScale()) === scaleAfter[scaleBefore], String(await settingScale()));
    check("y llega a la disposición guardada", (await saved()).scale === scaleAfter[scaleBefore]);
    while ((await settingScale()) !== 1.5) {
      await dispatch({ type: "TOGGLE_DOUBLESIZE_MODE" });
      await sleep(400);
    }

    // ---------------------------------------------------------- 1.5x: everything grows together
    const milkdropWasOpen = await cdp.ev(`(async () => { const h = ${HOST}; const was = h.isMilkdropOpen(); if (!was) h.toggleMilkdrop(); return was; })()`);
    await sleep(400);
    const rects = () => cdp.ev(`(() => { const r = (s) => { const e = document.querySelector(s); if (!e) return null; const b = e.getBoundingClientRect(); return { x: b.left, y: b.top, w: b.width, h: b.height }; }; return { main: r("#main-window"), playlist: r("#playlist-window"), milkdrop: r(".gen-window"), top: r(".gen-window .gen-top") }; })()`);
    const at15 = await rects();
    check("a 1.5x Winamp mide una vez y media", Math.abs(at15.main.w - 412.5) < 1, JSON.stringify(at15.main));
    check("y la lista crece igual", Math.abs(at15.playlist.w - 412.5) < 1, JSON.stringify(at15.playlist));
    check("y los títulos de Milkdrop también", Math.abs(at15.top.h - 30) < 1, JSON.stringify(at15.top));
    await shot("07b-escala-15");
    const grab = { x: at15.top.x + at15.top.w / 2, y: at15.top.y + at15.top.h / 2 };
    await drag(grab, { x: grab.x + 60, y: grab.y + 45 });
    await sleep(150);
    const dragged15 = await rects();
    check("al arrastrar, la ventana sigue al puntero también a 1.5x", Math.abs(dragged15.milkdrop.x - at15.milkdrop.x - 60) < 12 && Math.abs(dragged15.milkdrop.y - at15.milkdrop.y - 45) < 12, JSON.stringify([at15.milkdrop, dragged15.milkdrop]));
    const inScreen = await cdp.ev(`(() => { const s = document.querySelector(".webamp-stage").getBoundingClientRect(); const m = document.querySelector(".gen-window").getBoundingClientRect(); return m.right <= s.right + 1 && m.bottom <= s.bottom + 1; })()`);
    check("y sigue dentro del escenario", inScreen);
    await drag({ x: grab.x + 60, y: grab.y + 45 }, grab);
    await sleep(150);
    if (!milkdropWasOpen) await cdp.ev(`(async () => { (${HOST}).toggleMilkdrop(); return true; })()`);
    while ((await settingScale()) !== scaleBefore) {
      await dispatch({ type: "TOGGLE_DOUBLESIZE_MODE" });
      await sleep(400);
    }
    await sleep(300);

    // ---------------------------------------------------------- scrollbars
    const thumb = await cdp.ev(`(() => { const s = getComputedStyle(document.querySelector(".library-list"), "::-webkit-scrollbar-track"); const t = getComputedStyle(document.querySelector(".library-list"), "::-webkit-scrollbar-thumb"); const b = getComputedStyle(document.querySelector(".library-list"), "::-webkit-scrollbar-button"); return { track: s.backgroundColor, thumb: t.backgroundColor, button: b.display }; })()`);
    check("scrollbar sin riel ni flechas, solo el detalle", thumb.track === "rgba(0, 0, 0, 0)" && thumb.button === "none" && thumb.thumb !== "rgba(0, 0, 0, 0)", JSON.stringify(thumb));
    await shot("08-scrollbars");

    // ---------------------------------------------------------- nothing but the lyrics moves with the lyrics
    await viewport(1919, 1031);
    await sleep(300);
    const offenders = () => cdp.ev(`[document.documentElement, document.body, ...document.querySelectorAll("#root, .app, .main-player, .player-layout, .side, .lyrics, .library, .stage-wrap")].filter((e) => e.scrollTop > 0).map((e) => e.tagName + "." + e.className)`);
    const overflowing = () => cdp.ev(`(() => { const d = document.documentElement; const over = d.scrollHeight - d.clientHeight; if (over <= 0) return null; return { over, who: [...document.querySelectorAll("body *")].filter((e) => e.getBoundingClientRect().bottom > innerHeight + 1 && !e.closest(".webamp-stage, .library-list, .queue-list, .lyrics-lines")).slice(0, 6).map((e) => e.tagName + "." + e.className) }; })()`);
    const bars = () => cdp.ev(`["html", "body", "#root", ".app", ".main-player", ".stage-wrap"].filter((s) => { const e = document.querySelector(s); const o = getComputedStyle(e).overflowY; const scrolls = o === "auto" || o === "scroll" || s === "html"; return scrolls && e.scrollHeight > e.clientHeight; })`);
    check("el reproductor no tiene barras de desplazamiento propias", (await bars()).length === 0, JSON.stringify([await bars(), await overflowing()]));
    const firstPlay = await center(`.library-list button[aria-label^="Reproducir "]`);
    await clickAt(firstPlay.x, firstPlay.y);
    await until("la letra", () => cdp.ev(`document.querySelectorAll(".lyrics-lines button").length === 60`), 10000);
    const headerTop = () => cdp.ev(`document.querySelector(".app").firstElementChild.getBoundingClientRect().top`);
    const headerBefore = await headerTop();
    await cdp.ev(`(async () => { const h = ${HOST}; window.__timeElapsed = h.timeElapsed; h.timeElapsed = () => 150; return true; })()`);
    await sleep(1500);
    check("la letra avanza a la línea que suena", (await cdp.ev(`document.querySelector(".lyrics-lines li.active")?.textContent ?? ""`)) === "Verso número 30");
    check("la lista de la letra se desplaza hasta esa línea", (await cdp.ev(`(() => { const l = document.querySelector(".lyrics-lines").getBoundingClientRect(); const a = document.querySelector(".lyrics-lines li.active").getBoundingClientRect(); return a.top >= l.top && a.bottom <= l.bottom && document.querySelector(".lyrics-lines").scrollTop > 0; })()`)));
    check("avanzar la letra no desplaza nada más", (await offenders()).length === 0, JSON.stringify(await offenders()));
    check("avanzar la letra no corta el encabezado", (await headerTop()) === headerBefore && headerBefore === 0, String(await headerTop()));
    check("con la cola llena tampoco hay barras propias", (await bars()).length === 0, JSON.stringify(await bars()));
    // Whatever overflows one day, and whoever scrolls: the page stays put.
    await cdp.ev(`(() => { const tall = document.createElement("div"); tall.id = "__tall"; tall.style.cssText = "height:5000px;width:5000px"; document.querySelector(".side").append(tall); tall.scrollIntoView({ block: "end", inline: "end" }); })()`);
    await sleep(200);
    check("nada que se desborde puede correr la página", (await headerTop()) === 0 && (await cdp.ev(`document.querySelector(".app").firstElementChild.getBoundingClientRect().left`)) === 0, String(await headerTop()));
    await cdp.ev(`document.getElementById("__tall").remove()`);
    await sleep(100);

    // ---------------------------------------------------------- no title over the visuals
    const titleOff = await cdp.ev(`(async () => { const h = ${HOST}; return h.getStore().getState().milkdrop.butterchurn.createVisualizer.toString().includes("launchSongTitleAnim"); })()`);
    check("Rayao intercepta el visualizador que crea Webamp", titleOff === true);
    const milk = await cdp.ev(`(async () => { const h = ${HOST}; const s = () => h.getStore().getState(); const before = s().milkdrop.currentPresetIndex; const count = s().milkdrop.presets.length; const wasOpen = h.isMilkdropOpen(); if (!wasOpen) h.toggleMilkdrop(); h.getStore().dispatch({ type: "IS_PLAYING" }); for (let i = 0; i < 30; i++) h.director.tick(1); await new Promise((r) => setTimeout(r, 50)); const open = h.isMilkdropOpen(); if (!wasOpen) h.toggleMilkdrop(); return { cycling: s().milkdrop.cycling, before, after: s().milkdrop.currentPresetIndex, type: s().milkdrop.transitionType, count, open }; })()`);
    check("el temporizador de Webamp queda apagado", milk.cycling === false, JSON.stringify(milk));
    check("Milkdrop usa solo la selección de presets, y todos existen", milk.count === 21, JSON.stringify(milk));
    check("el director cambia el visual de Milkdrop", milk.count > 0 && milk.after !== null && milk.after !== milk.before && milk.type === 0, JSON.stringify(milk));

    // ---------------------------------------------------------- the queue plays what it shows
    const secondPlay = await cdp.ev(`(() => { const r = document.querySelectorAll('.library-list button[aria-label^="Reproducir "]')[1].getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    await clickAt(secondPlay.x, secondPlay.y);
    await sleep(300);
    const wanted = await cdp.ev(`(async () => { const h = ${HOST}; const p = h.playlist(); return { id: p[1].id, url: p[1].url, count: p.length }; })()`);
    // The test's audio cannot load, so Webamp skips ahead at once: what counts is what the row asked for.
    await cdp.ev(`(async () => { const h = ${HOST}; window.__played = []; h.playTrack = (id) => window.__played.push(id); return true; })()`);
    const row = await center(".queue-list li:nth-child(2) .queue-main");
    await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: row.x, y: row.y });
    for (const clickCount of [1, 2]) {
      await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: row.x, y: row.y, button: "left", clickCount });
      await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: row.x, y: row.y, button: "left", clickCount });
    }
    await sleep(200);
    check("doble clic en la cola pide esa pista por su id", same(await cdp.ev(`window.__played`), [wanted.id]), JSON.stringify([wanted, await cdp.ev(`window.__played`)]));
    const playingNow = await cdp.ev(`(async () => { const h = ${HOST}; delete h.playTrack; h.playTrack(${wanted.id}); const s = h.getStore().getState(); return { id: s.playlist.currentTrack, url: s.tracks[s.playlist.currentTrack]?.url }; })()`);
    check("Webamp pasa a esa pista y no a una de otro disco", playingNow.id === wanted.id && playingNow.url === wanted.url, JSON.stringify([wanted, playingNow]));
    await shot("06b-reproductor");
    // The test's audio cannot load and Webamp keeps skipping: with no tracks left, it settles.
    await cdp.ev(`(async () => { const h = ${HOST}; h.timeElapsed = window.__timeElapsed; h.clearPlaylist(); h.stop(); return true; })()`);
    await dispatch({ type: "STOP" });
    await sleep(500);

    // ---------------------------------------------------------- taskbar thumbnail buttons
    const spied = await cdp.ev(`(async () => { const h = ${HOST}; window.__calls = []; for (const m of ["previous", "next", "play", "pause"]) { h[m] = () => window.__calls.push(m); } return true; })()`);
    check("se pudo observar el transporte", spied === true);
    const taskbar = () => cdp.ev(`window.__taskbarPlaying ?? []`);
    check("al montar, el botón central parte en reproducir", (await taskbar()).at(-1) === false, JSON.stringify(await taskbar()));
    await dispatch({ type: "IS_PLAYING" });
    await sleep(100);
    check("al sonar, el botón central pasa a pausar", (await taskbar()).at(-1) === true, JSON.stringify(await taskbar()));
    const writesBefore = (await taskbar()).length;
    await dispatch({ type: "SET_VOLUME", volume: 41 });
    await sleep(100);
    check("otros cambios del reproductor no molestan a la barra", (await taskbar()).length === writesBefore, JSON.stringify(await taskbar()));
    await cdp.ev(`["previous", "toggle", "next"].forEach((action) => window.__emit("rayao://taskbar", { action }))`);
    await sleep(100);
    check("los botones controlan la reproducción: sonando, el central pausa", same(await cdp.ev(`window.__calls`), ["previous", "pause", "next"]), JSON.stringify(await cdp.ev(`window.__calls`)));
    await dispatch({ type: "STOP" });
    await sleep(100);
    check("al detenerse, el botón central vuelve a reproducir", (await taskbar()).at(-1) === false, JSON.stringify(await taskbar()));
    await cdp.ev(`window.__calls = []; window.__emit("rayao://taskbar", { action: "toggle" })`);
    await sleep(100);
    check("detenido, el botón central reproduce", same(await cdp.ev(`window.__calls`), ["play"]), JSON.stringify(await cdp.ev(`window.__calls`)));

    // ---------------------------------------------------------- the wheel on the sliders
    const wheelAt = async (selector, deltaY) => {
      const c = await center(selector);
      await cdp.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: c.x, y: c.y, deltaX: 0, deltaY });
      await sleep(150);
    };
    const shownVolume = () => cdp.ev(`Number(document.querySelector(".volume-range").value)`);
    const volumeBefore = await shownVolume();
    await wheelAt(".volume-range", -100);
    check("la rueda hacia arriba sube el volumen", (await shownVolume()) === Math.min(100, volumeBefore + 5), String(await shownVolume()));
    await wheelAt(".volume-range", 100);
    await wheelAt(".volume-range", 100);
    check("la rueda hacia abajo lo baja", (await shownVolume()) === Math.min(100, volumeBefore + 5) - 10, String(await shownVolume()));
    check("y Winamp lo sigue", (await cdp.ev(`(async () => (${HOST}).getStore().getState().media.volume)()`)) === (await shownVolume()));
    await cdp.ev(`(async () => { const h = ${HOST}; window.__seeks = []; window.__seekTo = h.seekTo; h.seekTo = (s) => window.__seeks.push(s); return true; })()`);

    // ---------------------------------------------------------- a click plays the disc
    const firstRow = await center(".album-row .album-main");
    await clickAt(firstRow.x, firstRow.y);
    await sleep(400);
    await wheelAt(".transport .seek", -100);
    const seeks = await cdp.ev(`(async () => { const h = ${HOST}; delete h.seekTo; return window.__seeks; })()`);
    check("la rueda sobre la barra adelanta 5 segundos", seeks.length === 1 && Math.abs(seeks[0] - 5) < 2, JSON.stringify(seeks));
    check("un clic en un disco lo reproduce", (await cdp.ev(`(async () => (${HOST}).playlist().length)()`)) > 0);
    check("y no abre ninguna lista de pistas", await cdp.ev(`document.querySelector(".album-tracks") === null`));
    check("el disco que suena queda marcado", await cdp.ev(`document.querySelector(".album-row.selected") !== null`));

    // ---------------------------------------------------------- what was playing comes back
    const before = await cdp.ev(`(async () => { const h = ${HOST}; h.setTrackOrder; const p = h.playlist(); const id = p[2].id; h.getStore().dispatch({ type: "BUFFER_TRACK", id }); return { urls: p.map((t) => t.url), url: p[2].url }; })()`);
    await sleep(800);
    await load();
    await until("la cola de la sesión", () => cdp.ev(`(async () => (${HOST}).playlist().length > 0)()`), 8000);
    const after = await cdp.ev(`(async () => { const h = ${HOST}; const s = h.getStore().getState(); return { urls: h.playlist().map((t) => t.url), status: s.media.status }; })()`);
    check("al reiniciar vuelve la misma cola", same(after.urls, before.urls), JSON.stringify([after.urls.length, before.urls.length]));
    check("y no empieza a sonar sola", after.status !== "PLAYING", after.status);
    await cdp.ev(`(async () => { const h = ${HOST}; h.clearPlaylist(); h.stop(); return true; })()`);
    await sleep(500);

    // ---------------------------------------------------------- right click on an album
    await cdp.ev(`document.querySelector(".library-list").scrollTop = 0`);
    const rowOf = (title) =>
      cdp.call((title) => {
        const row = [...document.querySelectorAll(".album-row")].find((r) => r.textContent.includes(title));
        row.scrollIntoView({ block: "center" });
        const r = row.getBoundingClientRect();
        return { x: r.left + r.width / 3, y: r.top + r.height / 2 };
      }, title);
    const rightClick = async (p) => {
      await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: p.x, y: p.y });
      await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: p.x, y: p.y, button: "right", clickCount: 1 });
      await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: p.x, y: p.y, button: "right", clickCount: 1 });
      await sleep(150);
    };
    const pickMenu = async (label) => {
      const pos = await cdp.call((label) => {
        const b = [...document.querySelectorAll(".menu-item")].find((x) => x.textContent.trim().startsWith(label));
        const r = b.getBoundingClientRect();
        return { x: r.left + 20, y: r.top + r.height / 2 };
      }, label);
      await clickAt(pos.x, pos.y);
      await sleep(250);
    };
    const clickButton = async (label) => {
      const pos = await cdp.call((label) => {
        const b = [...document.querySelectorAll(".ae-dialog button")].find((x) => x.textContent.trim().startsWith(label));
        if (!b) return null;
        b.scrollIntoView({ block: "center" });
        const r = b.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      }, label);
      if (!pos) throw new Error("No está el botón " + label);
      await clickAt(pos.x, pos.y);
      await sleep(250);
    };
    const dialogText = () => cdp.ev(`document.querySelector(".ae-dialog")?.textContent ?? ""`);

    await rightClick(await rowOf("First Impressions"));
    const albumMenu = await cdp.ev(`[...document.querySelectorAll(".menu-item")].map((b) => b.textContent.trim())`);
    check("clic derecho en un disco abre su menú", same(albumMenu, ["Reproducir", "Agregar a la cola", "Editar información", "Cambiar portada", "Buscar en internet", "Volver a leer del disco", "Abrir carpeta"]), JSON.stringify(albumMenu));
    await shot("09-menu-disco");
    await pickMenu("Editar información");
    await until("el editor", () => cdp.ev(`document.querySelector(".ae-dialog") !== null`));
    await until("el diagnóstico", async () => (await dialogText()).includes("Apartar imagen"));
    await shot("10-editor-strokes");
    const strokes = await dialogText();
    check("The Strokes: avisa que la imagen está truncada y ofrece apartarla", strokes.includes("Apartar imagen") && !strokes.includes("Separar en pistas"), strokes.slice(0, 600));
    check("The Strokes: lista las pistas que faltan", strokes.includes("Ize of the World") && strokes.includes("Evening Sun") && strokes.includes("Red Light") && strokes.includes("Agregar archivo FLAC"), strokes.slice(0, 900));
    check("The Strokes: Guardar parte deshabilitado sin cambios", await cdp.ev(`[...document.querySelectorAll(".ae-dialog button")].find((x) => x.textContent.trim().startsWith("Guardar")).disabled`));
    await clickButton("Completar desde el .cue");
    await shot("11-editor-strokes-propuesta");
    await clickButton("Guardar");
    // Saving a disc that is not sounding asks nothing else.
    await until("el guardado", () => cdp.ev(`window.__lastEdit !== undefined`));
    const edit = await cdp.ev(`window.__lastEdit`);
    const first = edit.tracks.find((x) => x.path.includes("01. You Only Live Once"));
    check("The Strokes: el .cue completa artista, álbum, año y título", first?.set?.ARTIST === "The Strokes" && first?.set?.ALBUM === "First Impressions of Earth" && first?.set?.DATE === "2005" && first?.set?.TITLE === "You Only Live Once" && first?.set?.TRACKNUMBER === "01", JSON.stringify(first));
    check("The Strokes: la imagen truncada queda marcada para que tampoco reciba portada", edit.locked?.length === 1 && edit.locked[0].includes("The Strokes - First"), JSON.stringify(edit.locked));
    check("The Strokes: se escriben las 11 pistas y no la imagen truncada", edit.tracks.length === 11 && !edit.tracks.some((x) => x.path.includes("The Strokes - First")), JSON.stringify(edit.tracks.map((x) => x.path)));
    await sleep(200);
    if (await cdp.ev(`document.querySelector(".ae-dialog") !== null`)) {
      await clickButton("Cerrar");
      await sleep(200);
    }

    await rightClick(await rowOf("Part Lies"));
    await pickMenu("Editar información");
    await until("el diagnóstico de R.E.M.", async () => (await dialogText()).includes("Separar en pistas"));
    await shot("12-editor-rem");
    await clickButton("Separar en pistas");
    await sleep(200);
    check("R.E.M.: pide confirmación y explica dónde queda el original", (await dialogText()).includes("original (imagen completa)"), (await dialogText()).slice(0, 700));
    await shot("13-editor-rem-confirmar");
    check("R.E.M.: nada se separa antes de confirmar", await cdp.ev(`window.__lastSplit === undefined`));
    await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await sleep(200);
    await clickButton("Cerrar").catch(() => {});
    await sleep(200);

    // ---------------------------------------------------------- a cover on its way
    const saveDisabled = () => cdp.ev(`[...document.querySelectorAll(".ae-dialog button")].find((x) => x.textContent.trim().startsWith("Guardar")).disabled`);
    await rightClick(await rowOf("Part Lies"));
    await pickMenu("Buscar en internet");
    await until("los candidatos", () => cdp.ev(`document.querySelector(".ae-candidates button") !== null`), 10000);
    await clickButton("Usar");
    await until("la descarga de la portada", () => cdp.ev(`typeof window.__releaseCover === "function"`), 10000);
    check("mientras baja la portada hay cambios que guardar", (await dialogText()).includes("Resumen") || (await cdp.ev(`document.querySelector(".ae-summary") !== null`)));
    check("mientras baja la portada no se puede guardar", await saveDisabled());
    await cdp.ev(`window.__releaseCover()`);
    await until("la portada lista", async () => !(await saveDisabled()), 10000);
    check("con la portada lista, va en lo que se guarda", (await dialogText()).includes("Portada nueva"), (await dialogText()).slice(-400));
    await clickButton("Cerrar");
    await sleep(200);
    await clickButton("Descartar");
    await sleep(200);

    // ---------------------------------------------------------- MusicBrainz on the rip screen
    const session = JSON.parse(await cdp.ev(`localStorage.getItem("settings") ?? "{}"`));
    await cdp.call((value) => localStorage.setItem("settings", value), JSON.stringify({ ...session, uiMode: "rip", outDir: "C:\\M" }));
    await cdp.send("Page.navigate", { url: `http://localhost:${VITE_PORT}/` });
    await until("la pantalla del disco", () => cdp.ev(`document.querySelector(".disc-lookup button") !== null`));
    check("ripeo: ya no se ofrece la imagen única", !(await cdp.ev(`document.body.textContent.includes("Imagen única")`)));
    await shot("14-ripeo-desconocido");
    const lookupButton = await center(".disc-lookup button");
    await clickAt(lookupButton.x, lookupButton.y);
    await until("el resultado de MusicBrainz", () => cdp.ev(`[...document.querySelectorAll("input")].some((i) => i.value.includes("Everything Is Possible"))`), 10000).catch(async (err) => {
      console.log("disc-lookup:", await cdp.ev(`document.querySelector(".disc-lookup").textContent`), "urls:", await cdp.ev(`JSON.stringify(window.__mbUrls ?? null)`));
      throw err;
    });
    await shot("15-ripeo-musicbrainz");
    const mbUrl = await cdp.ev(`window.__mbUrls[0]`);
    check("ripeo: consulta por la tabla de contenidos, con el pregap de 150 sectores", mbUrl.includes("toc=1+14+") && mbUrl.includes("+150+"), mbUrl);
    check("ripeo: el disco desconocido toma el artista y los títulos", await cdp.ev(`[...document.querySelectorAll("input")].some((i) => i.value === "Os Mutantes") && [...document.querySelectorAll("input")].some((i) => i.value === "Tema 1")`));
    await cdp.call((value) => localStorage.setItem("settings", value), JSON.stringify({ ...session, uiMode: "listen" }));

    // ---------------------------------------------------------- errors
    const errors = await cdp.ev(`[...(window.__errors || []), ...(window.__log || [])]`);
    check("sin errores en la sesión", errors.length === 0, errors.join("\n").slice(0, 1500));
    const writes = await cdp.ev(`window.__layoutWrites || 0`);
    check("las escrituras de disposición están acotadas", writes < 40, String(writes));
  } finally {
    await cleanup();
  }

  console.log(`\n${passed} comprobaciones ok, ${failed} fallidas`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(2);
});
