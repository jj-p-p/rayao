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
  const index = { scannedAt: "2026-11-08T00:00:00Z", roots: ["C:\\\\M"], albums };
  const defaults = { uiMode: "listen", milkdropOnStart: true, webampScale: 2, volume: 60, showQueue: true, showNowPlaying: true, showLyrics: true, outDir: "C:\\\\M" };
  const read = (k, d) => { try { const v = localStorage.getItem(k); return v === null ? d : JSON.parse(v); } catch { return d; } };
  const handlers = {
    engine_info: () => ({ engine_path: "x", engine_present: false, music_dir: "C:\\\\M", settings_path: "x" }),
    load_settings: () => read("settings", defaults),
    save_settings: (a) => { localStorage.setItem("settings", JSON.stringify(a.settings)); return null; },
    library_get: () => index,
    library_roots_get: () => ["C:\\\\M"],
    eq_profiles_get: () => ({ byAlbum: {}, presets: {}, global: null }),
    player_layout_get: () => read("layout", null),
    player_layout_set: (a) => { localStorage.setItem("layout", JSON.stringify(a.layout)); window.__layoutWrites = (window.__layoutWrites || 0) + 1; return null; },
    frontend_log: (a) => { (window.__log = window.__log || []).push(a.entry); return null; },
    skins_list: () => [], skins_trash_list: () => [],
  };
  let nextId = 1;
  window.__TAURI_INTERNALS__ = {
    invoke: async (cmd, args) => (handlers[cmd] ? handlers[cmd](args || {}) : null),
    transformCallback: () => nextId++,
    unregisterCallback: () => {},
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
  }
  send(method, params = {}) {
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
    const dispatch = (action) => cdp.ev(`(async () => { (${HOST}).getStore().dispatch(${JSON.stringify(action)}); })()`);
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
    const center = (selector) => cdp.ev(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    const openTools = async () => {
      const c = await center(`button[aria-haspopup="menu"]`);
      await clickAt(c.x, c.y);
      await until("el menú", () => cdp.ev(`document.querySelector(".menu") !== null`));
    };
    const pickTool = async (label) => {
      await openTools();
      const pos = await cdp.ev(`(() => { const b = [...document.querySelectorAll(".menu-item")].find((x) => x.textContent.trim().startsWith(${JSON.stringify(label)})); const r = b.getBoundingClientRect(); return { x: r.left + 20, y: r.top + r.height / 2 }; })()`);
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
    await dispatch({ type: "WINDOW_SIZE_CHANGED", windowId: "playlist", size: [11, 6] });
    await dispatch({ type: "WINDOW_SIZE_CHANGED", windowId: "milkdrop", size: [12, 9] });
    await sleep(600);
    const arranged = await storeWindows();
    let disk = await saved();
    check("mover con el ratón cambia la posición de Milkdrop", disk?.windows?.milkdrop?.x === arranged.milkdrop.position.x && disk?.windows?.milkdrop?.y === arranged.milkdrop.position.y, JSON.stringify({ disk: disk?.windows?.milkdrop, store: arranged.milkdrop }));
    check("el tamaño queda guardado en disco", same(disk?.windows?.playlist?.size, [11, 6]) && same(disk?.windows?.milkdrop?.size, [12, 9]), JSON.stringify(disk?.windows));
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
      check(`pantalla ${label}: Webamp no resetea tamaños`, same(now.playlist.size, [11, 6]) && same(now.milkdrop.size, [12, 9]), JSON.stringify(now));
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
    check("reinicio: los tamaños resisten", same(restarted.playlist.size, [11, 6]) && same(restarted.milkdrop.size, [12, 9]), JSON.stringify(restarted));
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
    check("la tuerca tiene Skins, Visualizer y Ecualizador", same(items, ["Skins", "Visualizer", "Ecualizador"]), JSON.stringify(items));
    check("los botones sueltos ya no están", (await cdp.ev(`[...document.querySelectorAll(".stage-bar .btn")].length`)) === 1);
    check("la barra no dice Milkdrop en ninguna parte", !(await cdp.ev(`document.querySelector(".stage-bar").textContent.includes("Milkdrop")`)));
    check("Ecualizador tiene un icono propio", await cdp.ev(`document.querySelectorAll(".menu-item")[2].querySelector(".icon-equalizer") !== null`));
    await shot("07-tuerca");
    await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await sleep(100);
    check("Escape cierra el menú", !(await cdp.ev(`document.querySelector(".menu") !== null`)));

    // Resizing past the edge of the stage must not leave the window clipped.
    await dispatch({ type: "WINDOW_SIZE_CHANGED", windowId: "milkdrop", size: [16, 9] });
    await sleep(50);
    await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: 5, y: 5, button: "left", clickCount: 1 });
    await sleep(100);
    g = await geometry();
    check("redimensionar más allá del borde no deja Milkdrop recortado", allInside(g).length === 0, JSON.stringify(g));
    await dispatch({ type: "WINDOW_SIZE_CHANGED", windowId: "milkdrop", size: [12, 9] });
    await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: 5, y: 5, button: "left", clickCount: 1 });
    await sleep(100);
    check("al volver al tamaño anterior regresa a su posición", same((await storeWindows()).milkdrop.position, movedPosition), JSON.stringify((await storeWindows()).milkdrop));

    await pickTool("Visualizer");
    check("Visualizer cierra Milkdrop", (await storeWindows()).milkdrop.open === false);
    await sleep(500);
    await load();
    check("reinicio: Milkdrop cerrado sigue cerrado", (await storeWindows()).milkdrop.open === false);
    await pickTool("Visualizer");
    await sleep(500);
    const reopened = await storeWindows();
    g = await geometry();
    check("Visualizer lo abre donde estaba y con su tamaño", reopened.milkdrop.open && same(reopened.milkdrop.position, movedPosition) && same(reopened.milkdrop.size, [12, 9]), JSON.stringify(reopened.milkdrop));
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
    const scaleBefore = await cdp.ev(`(async () => (${HOST}).isDoubled())()`);
    await dispatch({ type: "TOGGLE_DOUBLESIZE_MODE" });
    await sleep(600);
    check("el tamaño cambiado en Winamp llega a los ajustes", (await cdp.ev(`JSON.parse(localStorage.getItem("settings") || "{}").webampScale`)) === (scaleBefore ? 1 : 2));
    check("y a la disposición guardada", (await saved()).scale === (scaleBefore ? 1 : 2));
    await dispatch({ type: "TOGGLE_DOUBLESIZE_MODE" });
    await sleep(400);

    // ---------------------------------------------------------- scrollbars
    const thumb = await cdp.ev(`(() => { const s = getComputedStyle(document.querySelector(".library-list"), "::-webkit-scrollbar-track"); const t = getComputedStyle(document.querySelector(".library-list"), "::-webkit-scrollbar-thumb"); const b = getComputedStyle(document.querySelector(".library-list"), "::-webkit-scrollbar-button"); return { track: s.backgroundColor, thumb: t.backgroundColor, button: b.display }; })()`);
    check("scrollbar sin riel ni flechas, solo el detalle", thumb.track === "rgba(0, 0, 0, 0)" && thumb.button === "none" && thumb.thumb !== "rgba(0, 0, 0, 0)", JSON.stringify(thumb));
    await shot("08-scrollbars");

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
