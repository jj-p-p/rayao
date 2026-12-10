// Tests for the reducer, the selectors and the template preview.
//
// No dependencies: own mini runner. Run from the repo root with
//   node src/state.test.ts
// (Node 24 strips the types on its own; on Node 22 use --experimental-strip-types).

import {
  reducer,
  initialState,
  readProgress,
  overallProgress,
  etaSeconds,
  trackStatuses,
  verdict,
  verifiedBy,
  formatDuration,
  dirname,
  type State,
} from "./state.ts";
import { renderTemplate, cleanseFileName } from "./template.ts";
import { mergeSettings, DEFAULT_SETTINGS } from "./settings.ts";
import type { LookupResult, ReleaseDto, RipDone } from "./engine.ts";

// No @types/node: we only need exit() for the exit code.
declare const process: { exit(code: number): never };

let passed = 0;
let failed = 0;

function test(name: string, fn: () => void) {
  try {
    fn();
    passed++;
    console.log("ok   " + name);
  } catch (err) {
    failed++;
    console.log("FAIL " + name);
    console.log("     " + (err instanceof Error ? err.message : String(err)));
  }
}

function assert(cond: unknown, msg = "assertion failed") {
  if (!cond) throw new Error(msg);
}

function eq<T>(actual: T, expected: T, msg?: string) {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  if (a !== b) throw new Error((msg ? msg + ": " : "") + `esperado ${b}, obtenido ${a}`);
}

function close(actual: number, expected: number, tol = 1e-6, msg?: string) {
  if (Math.abs(actual - expected) > tol) throw new Error((msg ? msg + ": " : "") + `esperado ${expected}, obtenido ${actual}`);
}

const lookupSample: LookupResult = {
  drive: {
    letter: "I",
    arName: "hp - HLDS DVDRW GUD1N",
    offset: 6,
    offsetKnown: true,
    hasDisc: true,
    hasAudio: true,
    toc: {
      tocId: "x",
      musicBrainzId: "y",
      arId: "z",
      cddbId: "w",
      trackCount: 3,
      audioTracks: 3,
      firstAudio: 1,
      totalSeconds: 600,
      tracks: [
        { number: 1, startMsf: "00:00:00", lengthMsf: "03:00:00", seconds: 180, isAudio: true, preEmphasis: false },
        { number: 2, startMsf: "03:00:00", lengthMsf: "03:00:00", seconds: 180, isAudio: true, preEmphasis: false },
        { number: 3, startMsf: "06:00:00", lengthMsf: "04:00:00", seconds: 240, isAudio: true, preEmphasis: false },
      ],
    },
  },
  accurateRip: { found: true, total: 40, status: "encontrado" },
  ctdb: { found: true, total: 12, status: "encontrado", entries: [] },
  releases: [
    {
      source: "musicbrainz",
      artist: "The Strokes",
      album: "First Impressions of Earth",
      year: "2006",
      genre: "",
      tracks: [
        { title: "You Only Live Once", artist: "The Strokes" },
        { title: "Juicebox", artist: "The Strokes" },
        { title: "Heart in a Cage", artist: "The Strokes" },
      ],
    },
    {
      source: "freedb",
      artist: "Various",
      album: "Comp",
      year: "",
      genre: "",
      tracks: [
        { title: "A", artist: "X" },
        { title: "B", artist: "Y" },
        { title: "C", artist: "Various" },
      ],
    },
  ],
};

function readyState(): State {
  let s = reducer(initialState, { type: "drives", drives: [lookupSample.drive] });
  s = reducer(s, { type: "scan-start" });
  s = reducer(s, { type: "lookup", lookup: lookupSample });
  return s;
}

// ---------------------------------------------------------------- reducer

test("drives elige la unidad con audio", () => {
  const s = reducer(initialState, {
    type: "drives",
    drives: [
      { letter: "D", offset: 0, offsetKnown: false, hasDisc: false, hasAudio: false },
      { letter: "I", offset: 0, offsetKnown: false, hasDisc: true, hasAudio: true },
    ],
  });
  eq(s.selectedDrive, "I");
});

test("lookup pasa a ready y clona la primera edición", () => {
  const s = readyState();
  eq(s.phase, "ready");
  assert(s.meta !== null);
  assert(s.meta !== lookupSample.releases[0], "debe ser una copia, no la misma referencia");
  eq(s.meta!.album, "First Impressions of Earth");
  eq(s.variousArtists, false);
});

test("edit-meta del artista propaga a las pistas si no es varios artistas", () => {
  let s = readyState();
  s = reducer(s, { type: "edit-meta", patch: { artist: "Strokes" } });
  eq(s.meta!.tracks.map((t) => t.artist), ["Strokes", "Strokes", "Strokes"]);
  // The original lookup data is not touched.
  eq(lookupSample.releases[0].tracks[0].artist, "The Strokes");
});

test("select-release detecta varios artistas y edit-track es puntual", () => {
  let s = readyState();
  s = reducer(s, { type: "select-release", index: 1 });
  eq(s.variousArtists, true);
  s = reducer(s, { type: "edit-track", index: 1, patch: { title: "B2" } });
  eq(s.meta!.tracks[1].title, "B2");
  eq(s.meta!.tracks[0].title, "A");
});

test("various-artists en falso iguala los artistas de pista al del álbum", () => {
  let s = readyState();
  s = reducer(s, { type: "select-release", index: 1 });
  s = reducer(s, { type: "various-artists", value: false });
  eq(s.meta!.tracks.map((t) => t.artist), ["Various", "Various", "Various"]);
});

const blankRelease = {
  source: "blank",
  artist: "Artista desconocido",
  album: "Álbum desconocido",
  year: "",
  genre: "",
  tracks: [
    { title: "Track 01", artist: "Artista desconocido" },
    { title: "Track 02", artist: "Artista desconocido" },
    { title: "Track 03", artist: "Artista desconocido" },
  ],
};

const mbRelease = {
  source: "musicbrainz",
  id: "8f4991ca-76e7-480e-ae01-13fc13974b40",
  artist: "Os Mutantes",
  album: "Everything Is Possible!",
  year: "1999",
  genre: "",
  coverUrl: "https://coverartarchive.org/release/8f4991ca-76e7-480e-ae01-13fc13974b40/front-1200",
  tracks: [
    { title: "Uno", artist: "Os Mutantes" },
    { title: "Dos", artist: "Os Mutantes" },
    { title: "Tres", artist: "Invitado" },
  ],
};

function blankState(): State {
  let s = reducer(initialState, { type: "scan-start" });
  s = reducer(s, { type: "lookup", lookup: { ...lookupSample, releases: [blankRelease] } });
  return s;
}

function addReleases(s: State, releases: ReleaseDto[]): State {
  return reducer(s, { type: "add-releases", releases, tocId: s.lookup?.drive.toc?.tocId });
}

test("add-releases descarta lo que se pidió para otro disco", () => {
  const before = blankState();
  const s = reducer(before, { type: "add-releases", releases: [mbRelease], tocId: "otro-disco" });
  eq(s.lookup!.releases.length, 1);
  eq(s.meta!.source, "blank");
});

test("add-releases agrega y selecciona si la edición actual es la en blanco", () => {
  const s = addReleases(blankState(), [mbRelease]);
  eq(s.lookup!.releases.length, 2);
  eq(s.releaseIndex, 1);
  eq(s.meta!.album, "Everything Is Possible!");
  eq(s.meta!.coverUrl, mbRelease.coverUrl);
  assert(s.meta !== mbRelease, "debe ser una copia");
  eq(s.variousArtists, true, "recalcula varios artistas");
  // The menu can still go back to the blank edition.
  eq(reducer(s, { type: "select-release", index: 0 }).meta!.source, "blank");
});

test("add-releases no reemplaza una edición real: solo la suma a la lista", () => {
  const before = readyState();
  const s = addReleases(before, [mbRelease]);
  eq(s.lookup!.releases.length, 3);
  eq(s.releaseIndex, 0);
  eq(s.meta!.album, "First Impressions of Earth");
  eq(before.lookup!.releases.length, 2, "no muta el estado anterior");
  eq(s.variousArtists, false);
});

test("add-releases respeta títulos escritos a mano en la edición en blanco", () => {
  let s = reducer(blankState(), { type: "edit-track", index: 0, patch: { title: "Mi título" } });
  s = addReleases(s, [mbRelease]);
  eq(s.lookup!.releases.length, 2);
  eq(s.releaseIndex, 0);
  eq(s.meta!.tracks[0].title, "Mi título");
  // Typing only artist or album does not block: that is what is searched for.
  let t = reducer(blankState(), { type: "edit-meta", patch: { artist: "Os Mutantes" } });
  t = addReleases(t, [mbRelease]);
  eq(t.releaseIndex, 1);
});

test("add-releases no duplica: mismo identificador, misma edición", () => {
  let s = addReleases(blankState(), [mbRelease, mbRelease]);
  eq(s.lookup!.releases.length, 2);
  const again = addReleases(s, [mbRelease]);
  assert(again === s, "sin novedades no cambia nada");
  s = addReleases(s, [{ ...mbRelease, id: "otro" }]);
  eq(s.lookup!.releases.length, 3);
  eq(s.releaseIndex, 1, "ya no está en la en blanco: no salta");
  // Without an id they are told apart by artist and album.
  const noId = { ...mbRelease, id: undefined };
  const u = addReleases(blankState(), [noId, noId, { ...noId, album: "Otro" }]);
  eq(u.lookup!.releases.length, 3);
  eq(reducer(u, { type: "select-release", index: 0 }).meta!.source, "blank");
});

test("add-releases no hace nada sin disco ni durante un ripeo", () => {
  eq(addReleases(initialState, [mbRelease]).lookup, null);
  const ripping = reducer(blankState(), { type: "rip-start", at: 0, testAndCopy: false });
  const s = addReleases(ripping, [mbRelease]);
  assert(s === ripping);
  eq(s.meta!.source, "blank");
});

test("rip-start limpia el progreso y fija la fase", () => {
  let s = readyState();
  s = reducer(s, { type: "rip-start", at: 1000, testAndCopy: false });
  eq(s.phase, "ripping");
  eq(s.ripStartedAt, 1000);
  eq(s.log.length, 0);
});

test("eventos del motor: status, speed, read, done", () => {
  let s = readyState();
  s = reducer(s, { type: "rip-start", at: 0, testAndCopy: false });
  s = reducer(s, { type: "engine", at: 1, event: { ev: "status", text: "Abriendo unidad..." } });
  eq(s.log.length, 1);
  s = reducer(s, { type: "engine", at: 2, event: { ev: "speed", requested: 8, ok: true } });
  eq(s.speedInfo?.ok, true);
  s = reducer(s, {
    type: "engine",
    at: 3,
    event: { ev: "read", action: "Ripping", position: 500, passStart: 0, passEnd: 1000, pass: 0, errors: 2, speed: 7.5, total: 4000, quality: 1, track: 1 },
  });
  eq(s.read?.track, 1);
  const done: RipDone = {
    ev: "done",
    status: "AR: rip accurate (40/40)",
    cuePath: "C:\\M\\a.cue",
    outDir: "C:\\M",
    failedSectors: 0,
    accurate: true,
    ctdbAccurate: false,
    canRepair: false,
    repaired: false,
    elapsedSeconds: 300,
    tracks: [],
  };
  s = reducer(s, { type: "engine", at: 4, event: done });
  eq(s.phase, "done");
  eq(s.done?.accurate, true);
});

const doneWithErrors: RipDone = {
  ev: "done",
  status: "errores",
  cuePath: "C:\\M\\a.cue",
  outDir: "C:\\M",
  failedSectors: 12,
  accurate: false,
  ctdbAccurate: false,
  canRepair: true,
  repaired: false,
  elapsedSeconds: 300,
  tracks: [{ number: 1, title: "t", arConfidence: 0, arTotal: 40, arCrc: "AA", ctdbConfidence: 0, ctdbTotal: 12, failedSectors: 12 }],
};

test("repair-done exitoso se fusiona con el resultado previo", () => {
  let s = readyState();
  s = reducer(s, { type: "rip-start", at: 0, testAndCopy: false });
  s = reducer(s, { type: "engine", at: 1, event: doneWithErrors });
  s = reducer(s, { type: "repair-start", at: 2, cuePath: doneWithErrors.cuePath });
  eq(s.phase, "repairing");
  s = reducer(s, {
    type: "engine",
    at: 3,
    event: { ev: "repair-done", repaired: true, status: "AR: rip accurate (40/40)", verification: "repaired-accuraterip", cuePath: "C:\\M\\a.cue", canRepair: false, tracks: [] },
  });
  eq(s.phase, "done");
  eq(s.done?.repaired, true);
  eq(s.done?.status, "AR: rip accurate (40/40)");
  eq(s.done?.failedSectors, 0);
  eq(s.done?.canRepair, false);
  eq(s.done?.tracks.length, 1, "conserva las pistas previas si la reparación no trae");
  eq(s.done?.tracks[0].failedSectors, 0);
  eq(s.done?.outDir, "C:\\M");
});

test("repair-done fallido conserva errores, apaga canRepair y guarda el motivo", () => {
  let s = readyState();
  s = reducer(s, { type: "rip-start", at: 0, testAndCopy: false });
  s = reducer(s, { type: "engine", at: 1, event: doneWithErrors });
  s = reducer(s, { type: "repair-start", at: 2, cuePath: doneWithErrors.cuePath });
  s = reducer(s, {
    type: "engine",
    at: 3,
    event: { ev: "repair-done", repaired: false, status: "CTDB: no match", repairStatus: "sin paridad suficiente", cuePath: "C:\\M\\a.cue", canRepair: false, tracks: [] },
  });
  eq(s.phase, "done");
  eq(s.done?.repaired, false);
  eq(s.done?.canRepair, false, "no volver a ofrecer Reparar ahora");
  eq(s.done?.repairStatus, "sin paridad suficiente");
  eq(s.done?.failedSectors, 12, "los sectores con error siguen ahí");
  eq(s.done?.tracks[0].failedSectors, 12);
  eq(verdict(s.done!, s.databases), "errors", "sin `verification` (motor antiguo) los sectores con error siguen mandando");
  assert(s.log.some((l) => l.text.includes("sin paridad suficiente")), "el motivo va al log");
});

test("repair-done sin resultado previo construye un RipDone coherente", () => {
  let s = readyState();
  s = reducer(s, { type: "repair-start", at: 0, cuePath: "D:\\rips\\x\\x.cue" });
  s = reducer(s, {
    type: "engine",
    at: 1,
    event: {
      ev: "repair-done",
      repaired: true,
      status: "AR: rip accurate (5/5)",
      verification: "repaired-accuraterip",
      cuePath: "D:\\rips\\x\\x.cue",
      canRepair: false,
      tracks: [{ number: 1, title: "t", arConfidence: 5, arTotal: 5, arCrc: "AA", ctdbConfidence: 0, ctdbTotal: 0, failedSectors: 0 }],
    },
  });
  eq(s.phase, "done");
  eq(s.done?.outDir, "D:\\rips\\x");
  eq(s.done?.cuePath, "D:\\rips\\x\\x.cue");
  eq(s.done?.tracks.length, 1);
  eq(verdict(s.done!, s.databases), "repaired");
});

test("stopped vuelve a ready; error fija la fase error; engine-exit distinto de 0 es error", () => {
  let s = readyState();
  s = reducer(s, { type: "rip-start", at: 0, testAndCopy: false });
  const stopped = reducer(s, { type: "engine", at: 1, event: { ev: "stopped" } });
  eq(stopped.phase, "ready");
  const err = reducer(s, { type: "engine", at: 1, event: { ev: "error", text: "boom" } });
  eq(err.phase, "error");
  eq(err.error, "boom");
  const crash = reducer(s, { type: "engine-exit", code: 1, at: 2 });
  eq(crash.phase, "error");
  const clean = reducer(s, { type: "engine-exit", code: 0, at: 2 });
  eq(clean.phase, "ready");
});

test("engine-exit fuera de un ripeo no cambia nada", () => {
  const s = readyState();
  const after = reducer(s, { type: "engine-exit", code: 1, at: 1 });
  eq(after.phase, "ready");
});

test("pause-toggle solo durante ripeo", () => {
  let s = readyState();
  eq(reducer(s, { type: "pause-toggle" }).paused, false);
  s = reducer(s, { type: "rip-start", at: 0, testAndCopy: false });
  s = reducer(s, { type: "pause-toggle" });
  eq(s.paused, true);
});

test("el log se recorta a MAX_LOG_LINES", () => {
  let s = readyState();
  s = reducer(s, { type: "rip-start", at: 0, testAndCopy: false });
  for (let i = 0; i < 400; i++) s = reducer(s, { type: "engine", at: i, event: { ev: "status", text: "l" + i } });
  eq(s.log.length, 400);
  eq(s.log[0].text, "l0");
  // Exactly at the edge: line 401 evicts the first one; the maximum is never exceeded.
  s = reducer(s, { type: "engine", at: 400, event: { ev: "status", text: "l400" } });
  eq(s.log.length, 400);
  eq(s.log[0].text, "l1");
  for (let i = 401; i < 450; i++) s = reducer(s, { type: "engine", at: i, event: { ev: "status", text: "l" + i } });
  eq(s.log.length, 400);
  eq(s.log[0].text, "l50");
});

// ---------------------------------------------------------------- selectores

test("readProgress: mitad de la primera pasada en modo seguro", () => {
  // quality 1 => two passes; pass 0 halfway => 25% of the range.
  close(readProgress({ ev: "read", action: "", position: 500, passStart: 0, passEnd: 1000, pass: 0, errors: 0, speed: 0, total: 1000, quality: 1, track: 1 }), 0.25);
  // pass 1 completa => 100%.
  close(readProgress({ ev: "read", action: "", position: 1000, passStart: 0, passEnd: 1000, pass: 1, errors: 0, speed: 0, total: 1000, quality: 1, track: 1 }), 1);
  // retries above quality do not move progress backwards.
  close(readProgress({ ev: "read", action: "", position: 0, passStart: 0, passEnd: 1000, pass: 5, errors: 0, speed: 0, total: 1000, quality: 1, track: 1 }), 0.5);
});

test("readProgress: pista intermedia en modo rápido", () => {
  close(readProgress({ ev: "read", action: "", position: 3000, passStart: 2000, passEnd: 4000, pass: 0, errors: 0, speed: 0, total: 4000, quality: 0, track: 2 }), 0.75);
});

test("overallProgress con Test & Copy cuenta dos vueltas", () => {
  let s = readyState();
  s = reducer(s, { type: "rip-start", at: 0, testAndCopy: true });
  const ev = (position: number, passStart: number, passEnd: number) =>
    ({ ev: "read", action: "", position, passStart, passEnd, pass: 0, errors: 0, speed: 0, total: 4000, quality: 0, track: 1 }) as const;
  s = reducer(s, { type: "engine", at: 1, event: ev(4000, 3000, 4000) });
  close(overallProgress(s), 0.5, 1e-6, "fin de la primera vuelta");
  s = reducer(s, { type: "engine", at: 2, event: ev(0, 0, 1000) });
  eq(s.lap, 1);
  s = reducer(s, { type: "engine", at: 3, event: ev(2000, 1000, 3000) });
  close(overallProgress(s), 0.75, 1e-6, "mitad de la segunda vuelta");
});

test("etaSeconds proyecta a partir del ritmo", () => {
  let s = readyState();
  s = reducer(s, { type: "rip-start", at: 0, testAndCopy: false });
  eq(etaSeconds(s, 10_000), null);
  s = reducer(s, {
    type: "engine",
    at: 1,
    event: { ev: "read", action: "", position: 1000, passStart: 0, passEnd: 4000, pass: 0, errors: 0, speed: 0, total: 4000, quality: 0, track: 1 },
  });
  // 25% in 10 s => 30 s remaining.
  close(etaSeconds(s, 10_000)!, 30, 1e-6);
});

test("trackStatuses marca hecha, leyendo y pendiente", () => {
  let s = readyState();
  s = reducer(s, { type: "rip-start", at: 0, testAndCopy: false });
  eq(trackStatuses(s, 3), ["pending", "pending", "pending"]);
  s = reducer(s, {
    type: "engine",
    at: 1,
    event: { ev: "read", action: "", position: 100, passStart: 0, passEnd: 500, pass: 0, errors: 0, speed: 0, total: 4000, quality: 0, track: 2 },
  });
  eq(trackStatuses(s, 3), ["done", "reading", "pending"]);
});

test("verdict sale de `verification`: cada valor tiene su estado", () => {
  const base: RipDone = {
    ev: "done", status: "", cuePath: "", outDir: "", failedSectors: 0, accurate: false, ctdbAccurate: false, canRepair: false, repaired: false, elapsedSeconds: 0, tracks: [],
  };
  const known = { accurateRip: { found: true, total: 1, status: "" }, ctdb: { found: true, total: 1, status: "" }, offset: 0, offsetKnown: true };
  const none = { ...known, accurateRip: { found: false, total: 0, status: "" }, ctdb: { found: false, total: 0, status: "" } };
  const v = (verification: RipDone["verification"], extra: Partial<RipDone> = {}, dbs: typeof known | null = known) => verdict({ ...base, verification, ...extra }, dbs);
  eq(v("accuraterip", { accurate: true }), "verified");
  eq(v("ctdb-only", { ctdbAccurate: true }), "ctdb-only");
  eq(v("unverified", {}, none), "unverified");
  eq(v("unverified"), "mismatch", "una base conoce el disco y no coincide");
  eq(v("failed-sectors", { failedSectors: 3 }), "errors");
  eq(v("repaired-accuraterip", { repaired: true, accurate: true }), "repaired");
  eq(v("repaired-ctdb-only", { repaired: true }), "repaired-ctdb-only");
  eq(v("repaired-unconfirmed", { repaired: true }), "repaired-unconfirmed");
  eq(v("not-repaired", { failedSectors: 4 }), "not-repaired");
  // CTDB alone never reads as verified, whatever the flags say.
  eq(v("ctdb-only", { ctdbAccurate: true, accurate: false }, none) === "verified", false);
  eq(v("repaired-ctdb-only", { repaired: true, ctdbAccurate: true }) === "repaired", false);
  eq(v("repaired-unconfirmed", { repaired: true, ctdbAccurate: true }) === "repaired", false);
  // The verification wins over loose flags: failed-sectors is never exact.
  eq(v("failed-sectors", { failedSectors: 1, accurate: true }), "errors");
  eq(verifiedBy({ ...base, verification: "accuraterip", accurate: true }), "ar");
  eq(verifiedBy({ ...base, verification: "ctdb-only", ctdbAccurate: true }), "none", "CTDB solo no verifica");
  eq(verifiedBy({ ...base, verification: "repaired-ctdb-only", ctdbAccurate: true }), "none");
  eq(verifiedBy({ ...base, verification: "repaired-accuraterip", accurate: true }), "ar");
});

test("verdict sin `verification` (motor antiguo) es conservador: CTDB solo no cuenta", () => {
  const base: RipDone = {
    ev: "done", status: "", cuePath: "", outDir: "", failedSectors: 0, accurate: false, ctdbAccurate: false, canRepair: false, repaired: false, elapsedSeconds: 0, tracks: [],
  };
  const known = { accurateRip: { found: true, total: 1, status: "" }, ctdb: { found: true, total: 1, status: "" }, offset: 0, offsetKnown: true };
  const none = { ...known, accurateRip: { found: false, total: 0, status: "" }, ctdb: { found: false, total: 0, status: "" } };
  eq(verdict({ ...base, accurate: true }, known), "verified");
  eq(verdict({ ...base, accurate: false, ctdbAccurate: true }, known), "mismatch", "solo CTDB: no es verificado");
  eq(verdict({ ...base, ctdbAccurate: true }, none), "unverified");
  eq(verdict({ ...base, failedSectors: 2, accurate: true }, known), "errors");
  eq(verdict({ ...base, repaired: true, accurate: true }, known), "repaired");
  eq(verdict({ ...base, repaired: true, ctdbAccurate: true }, known), "repaired-unconfirmed");
  eq(verdict({ ...base }, null), "unverified");
  eq(verdict({ ...base, tracks: [{ number: 1, title: "t", arConfidence: 0, arTotal: 3, arCrc: "AA", ctdbConfidence: 0, ctdbTotal: 0, failedSectors: 0 }] }, null), "mismatch");
  eq(verifiedBy({ ...base, ctdbAccurate: true }), "none");
  eq(verdict({ ...base, verification: "something-new" as RipDone["verification"], ctdbAccurate: true }, none), "unverified", "valor desconocido: conservador");
});

test("repair-done toma `verification` del motor y no hereda el del rip", () => {
  let s = readyState();
  s = reducer(s, { type: "rip-start", at: 0, testAndCopy: false });
  s = reducer(s, { type: "engine", at: 1, event: { ...doneWithErrors, verification: "failed-sectors" } });
  s = reducer(s, { type: "repair-start", at: 2, cuePath: doneWithErrors.cuePath });
  s = reducer(s, {
    type: "engine",
    at: 3,
    event: { ev: "repair-done", repaired: true, status: "CTDB: ok", verification: "repaired-ctdb-only", cuePath: "C:\\M\\a.cue", canRepair: false, tracks: [] },
  });
  eq(s.done?.verification, "repaired-ctdb-only");
  eq(s.done?.accurate, false);
  eq(verdict(s.done!, s.databases), "repaired-ctdb-only");
});

test("formatDuration y dirname", () => {
  eq(formatDuration(59), "0:59");
  eq(formatDuration(600), "10:00");
  eq(formatDuration(3661), "1:01:01");
  eq(dirname("C:\\Music\\a\\b.cue"), "C:\\Music\\a");
  eq(dirname("b.cue"), "");
});

// ---------------------------------------------------------------- plantillas

test("renderTemplate sustituye variables y grupos opcionales", () => {
  const vars = { artist: "A", album: "B", year: "2006" };
  eq(renderTemplate("%artist%\\[%year% - ]%album%", vars), "A\\2006 - B");
  eq(renderTemplate("%artist%\\[%year% - ]%album%", { ...vars, year: "" }), "A\\B");
  eq(renderTemplate("%album%[ '('disc %discnumberandname%')']", { album: "B", discnumberandname: "" }), "B");
  eq(renderTemplate("%album%[ '('disc %discnumberandname%')']", { album: "B", discnumberandname: "1: Live" }), "B (disc 1: Live)");
  eq(renderTemplate("it''s %title%", { title: "T" }), "it's T");
  eq(renderTemplate("%unknown%-%title%", { title: "T" }), "-T");
});

test("cleanseFileName quita caracteres inválidos", () => {
  eq(cleanseFileName('a:b/c*d?"e'), "a_b_c_d__e");
});

// ---------------------------------------------------------------- settings

test("mergeSettings ignora claves con tipo incorrecto y rellena la carpeta", () => {
  const s = mergeSettings({ speed: "rápido", flacLevel: 8, accent: 5 }, "C:\\Music");
  eq(s.speed, DEFAULT_SETTINGS.speed);
  eq(s.flacLevel, 8);
  eq(s.accent, DEFAULT_SETTINGS.accent);
  eq(s.outDir, "C:\\Music");
  eq(mergeSettings(null, "D:\\M").outDir, "D:\\M");
});

test("mergeSettings rechaza valores fuera de dominio y acepta los válidos", () => {
  const bad = mergeSettings({ mode: 7, flacLevel: 12, speed: -4, theme: "x", style: "zip" }, "C:\\Music");
  eq(bad.mode, DEFAULT_SETTINGS.mode);
  eq(bad.flacLevel, DEFAULT_SETTINGS.flacLevel);
  eq(bad.speed, DEFAULT_SETTINGS.speed);
  eq(bad.theme, DEFAULT_SETTINGS.theme);
  eq(bad.style, DEFAULT_SETTINGS.style);
  const frac = mergeSettings({ flacLevel: 4.5, speed: 2.5 }, "C:\\Music");
  eq(frac.flacLevel, DEFAULT_SETTINGS.flacLevel, "solo enteros");
  eq(frac.speed, DEFAULT_SETTINGS.speed, "solo enteros");
  const good = mergeSettings({ mode: 2, flacLevel: 0, speed: 0, theme: "light", style: "tracks" }, "C:\\Music");
  eq(good.mode, 2);
  eq(good.flacLevel, 0);
  eq(good.speed, 0, "0 = máxima es válido");
  eq(good.theme, "light");
  eq(good.style, "tracks");
  // The single-file rip is gone: a value saved by an older version falls back.
  eq(mergeSettings({ style: "image" }, "C:\\Music").style, "tracks");
});

test("la plantilla por defecto usa %unique% y la vista previa lo omite cuando está vacío", () => {
  assert(DEFAULT_SETTINGS.folderTemplate.includes("%unique%"), "la plantilla por defecto no pisa carpetas");
  const vars = { artist: "A", album: "B", year: "1999", discnumberandname: null, unique: "" };
  eq(renderTemplate(DEFAULT_SETTINGS.folderTemplate, vars), "A\\1999 - B\\A - B");
  eq(renderTemplate(DEFAULT_SETTINGS.folderTemplate, { ...vars, unique: "1" }), "A\\1999 - B (1)\\A - B");
});

console.log(`\n${passed} pruebas ok, ${failed} fallidas`);
if (failed > 0) process.exit(1);
