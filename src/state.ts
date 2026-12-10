// Global UI state: a pure reducer (no React, no Tauri) plus the
// selectors the views need. It is tested with src/state.test.ts.

import type {
  DbStatusDto,
  DriveDto,
  EngineEvent,
  EngineInfo,
  LookupResult,
  MetaTrackDto,
  ReleaseDto,
  RepairDone,
  RipDone,
  TrackResultDto,
  Verification,
} from "./engine.ts";
import { DEFAULT_SETTINGS, type Settings } from "./settings.ts";

export type Phase = "idle" | "scanning" | "ready" | "ripping" | "repairing" | "done" | "error";

export type ReadEvent = Extract<EngineEvent, { ev: "read" }>;
export type ProgressEvent = Extract<EngineEvent, { ev: "progress" }>;

export interface LogLine {
  at: number;
  text: string;
  kind: "status" | "stderr" | "raw" | "event";
}

export interface State {
  phase: Phase;
  /** Phase we were in when an error appeared, to go back to it. */
  phaseBeforeError: Phase;
  info: EngineInfo | null;
  settings: Settings;
  settingsLoaded: boolean;
  drives: DriveDto[];
  selectedDrive: string | null;
  lookup: LookupResult | null;
  releaseIndex: number;
  /** Editable copy of the chosen edition; this is what is sent to the engine. */
  meta: ReleaseDto | null;
  variousArtists: boolean;
  /** Rip in progress. */
  read: ReadEvent | null;
  progress: ProgressEvent | null;
  log: LogLine[];
  ripStartedAt: number | null;
  ripTestAndCopy: boolean;
  /** Current read lap: with Test & Copy the disc is read twice. */
  lap: number;
  maxPositionSeen: number;
  paused: boolean;
  stopRequested: boolean;
  speedInfo: { requested: number; ok: boolean; problem?: string } | null;
  databases: { accurateRip: DbStatusDto; ctdb: DbStatusDto; offset: number; offsetKnown: boolean } | null;
  outputCue: string | null;
  repairEntry: { confidence: number; choices: number } | null;
  done: RipDone | null;
  error: string | null;
  errorDetail: string | null;
}

export const MAX_LOG_LINES = 400;

export const initialState: State = {
  phase: "idle",
  phaseBeforeError: "idle",
  info: null,
  settings: DEFAULT_SETTINGS,
  settingsLoaded: false,
  drives: [],
  selectedDrive: null,
  lookup: null,
  releaseIndex: 0,
  meta: null,
  variousArtists: false,
  read: null,
  progress: null,
  log: [],
  ripStartedAt: null,
  ripTestAndCopy: false,
  lap: 0,
  maxPositionSeen: 0,
  paused: false,
  stopRequested: false,
  speedInfo: null,
  databases: null,
  outputCue: null,
  repairEntry: null,
  done: null,
  error: null,
  errorDetail: null,
};

export type Action =
  | { type: "info"; info: EngineInfo }
  | { type: "settings"; settings: Settings; loaded?: boolean }
  | { type: "drives"; drives: DriveDto[] }
  | { type: "select-drive"; letter: string }
  | { type: "scan-start" }
  | { type: "lookup"; lookup: LookupResult }
  | { type: "no-disc" }
  | { type: "select-release"; index: number }
  | { type: "add-releases"; releases: ReleaseDto[]; tocId: string | undefined }
  | { type: "edit-meta"; patch: Partial<ReleaseDto> }
  | { type: "edit-track"; index: number; patch: Partial<MetaTrackDto> }
  | { type: "various-artists"; value: boolean }
  | { type: "rip-start"; at: number; testAndCopy: boolean }
  | { type: "repair-start"; at: number; cuePath: string }
  | { type: "engine"; event: EngineEvent; at: number }
  | { type: "engine-exit"; code: number | null; at: number }
  | { type: "pause-toggle" }
  | { type: "stop-requested" }
  | { type: "error"; text: string; detail?: string }
  | { type: "reset" };

function cloneRelease(r: ReleaseDto): ReleaseDto {
  return { ...r, tracks: r.tracks.map((t) => ({ ...t })) };
}

function releaseKey(r: ReleaseDto): string {
  return r.source + "|" + (r.id ?? `${r.artist}|${r.album}`);
}

/** "Track 01" titles as the engine leaves them: nobody wrote anything in them. */
function titlesUntouched(meta: ReleaseDto, release: ReleaseDto): boolean {
  return meta.tracks.every((t, i) => t.title === release.tracks[i]?.title);
}

function pushLog(log: LogLine[], line: LogLine): LogLine[] {
  const next = log.length >= MAX_LOG_LINES ? log.slice(log.length - MAX_LOG_LINES + 1) : log.slice();
  next.push(line);
  return next;
}

function pickDrive(drives: DriveDto[], current: string | null): string | null {
  if (current && drives.some((d) => d.letter === current)) return current;
  const withAudio = drives.find((d) => d.hasAudio);
  if (withAudio) return withAudio.letter;
  return drives.length > 0 ? drives[0].letter : null;
}

/**
 * Applies the result of a standalone repair on top of the previous result.
 * If there is no previous one (repair launched on a rip from another session) a
 * minimal, coherent RipDone is built from what the event carries.
 */
function applyRepairDone(previous: RipDone | null, e: RepairDone): RipDone {
  const base: RipDone = previous ?? {
    ev: "done",
    status: "",
    cuePath: e.cuePath,
    outDir: dirname(e.cuePath),
    failedSectors: 0,
    accurate: false,
    ctdbAccurate: false,
    canRepair: false,
    repaired: false,
    elapsedSeconds: 0,
    tracks: [],
  };
  const merged: RipDone = {
    ...base,
    repaired: e.repaired,
    // The repair's own verification replaces the rip's: it is about the files now on disk.
    verification: e.verification,
    accurate: e.verification ? e.verification === "repaired-accuraterip" : base.accurate,
    status: e.status,
    repairStatus: e.repairStatus,
    cuePath: e.cuePath || base.cuePath,
    canRepair: false,
  };
  if (e.repaired) {
    merged.failedSectors = 0;
    merged.tracks = (e.tracks.length > 0 ? e.tracks : base.tracks).map((t: TrackResultDto) => ({ ...t, failedSectors: 0 }));
    merged.outDir = dirname(merged.cuePath) || base.outDir;
  }
  return merged;
}

export function dirname(path: string): string {
  const i = Math.max(path.lastIndexOf("\\"), path.lastIndexOf("/"));
  return i > 0 ? path.slice(0, i) : "";
}

export function reducer(state: State, action: Action): State {
  switch (action.type) {
    case "info":
      return { ...state, info: action.info };

    case "settings":
      return { ...state, settings: action.settings, settingsLoaded: action.loaded ?? state.settingsLoaded };

    case "drives": {
      const selectedDrive = pickDrive(action.drives, state.selectedDrive);
      return { ...state, drives: action.drives, selectedDrive };
    }

    case "select-drive":
      if (state.phase === "ripping" || state.phase === "repairing") return state;
      return { ...state, selectedDrive: action.letter };

    case "scan-start":
      return {
        ...state,
        phase: "scanning",
        lookup: null,
        meta: null,
        releaseIndex: 0,
        done: null,
        error: null,
        errorDetail: null,
        read: null,
        progress: null,
        log: [],
        repairEntry: null,
        databases: null,
        speedInfo: null,
        outputCue: null,
      };

    case "lookup": {
      const releases = action.lookup.releases;
      const first = releases.length > 0 ? cloneRelease(releases[0]) : null;
      const various = first ? first.tracks.some((t) => t.artist && t.artist !== first.artist) : false;
      return {
        ...state,
        phase: "ready",
        lookup: action.lookup,
        releaseIndex: 0,
        meta: first,
        variousArtists: various,
        error: null,
        errorDetail: null,
      };
    }

    case "no-disc":
      return { ...state, phase: "idle", lookup: null, meta: null };

    case "select-release": {
      if (!state.lookup) return state;
      const r = state.lookup.releases[action.index];
      if (!r) return state;
      const meta = cloneRelease(r);
      return {
        ...state,
        releaseIndex: action.index,
        meta,
        variousArtists: meta.tracks.some((t) => t.artist && t.artist !== meta.artist),
      };
    }

    case "add-releases": {
      // During the rip the edition was already sent to the engine: nothing is changed.
      if (!state.lookup || state.phase !== "ready") return state;
      // A search outlives a change of disc: its results belong to the disc it asked about.
      if (action.tocId !== state.lookup.drive.toc?.tocId) return state;
      const seen = new Set(state.lookup.releases.map(releaseKey));
      const fresh = action.releases.filter((r) => {
        const k = releaseKey(r);
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      });
      if (fresh.length === 0) return state;
      const lookup = { ...state.lookup, releases: [...state.lookup.releases, ...fresh] };
      const current = state.lookup.releases[state.releaseIndex];
      // It only replaces the blank edition, and without losing hand-written titles.
      if (current?.source !== "blank" || !state.meta || !titlesUntouched(state.meta, current)) return { ...state, lookup };
      const meta = cloneRelease(fresh[0]);
      return {
        ...state,
        lookup,
        releaseIndex: state.lookup.releases.length,
        meta,
        variousArtists: meta.tracks.some((t) => t.artist && t.artist !== meta.artist),
      };
    }

    case "edit-meta": {
      if (!state.meta) return state;
      const meta = { ...state.meta, ...action.patch, tracks: state.meta.tracks };
      // If the album artist changes and it is not "various", the tracks follow it.
      if (action.patch.artist !== undefined && !state.variousArtists) {
        meta.tracks = meta.tracks.map((t) => ({ ...t, artist: action.patch.artist ?? "" }));
      }
      return { ...state, meta };
    }

    case "edit-track": {
      if (!state.meta) return state;
      const tracks = state.meta.tracks.map((t, i) => (i === action.index ? { ...t, ...action.patch } : t));
      return { ...state, meta: { ...state.meta, tracks } };
    }

    case "various-artists": {
      if (!state.meta) return state;
      let tracks = state.meta.tracks;
      if (!action.value) tracks = tracks.map((t) => ({ ...t, artist: state.meta!.artist }));
      return { ...state, variousArtists: action.value, meta: { ...state.meta, tracks } };
    }

    case "rip-start":
      return {
        ...state,
        phase: "ripping",
        ripStartedAt: action.at,
        ripTestAndCopy: action.testAndCopy,
        lap: 0,
        maxPositionSeen: 0,
        read: null,
        progress: null,
        log: [],
        paused: false,
        stopRequested: false,
        speedInfo: null,
        databases: null,
        outputCue: null,
        repairEntry: null,
        done: null,
        error: null,
        errorDetail: null,
      };

    case "repair-start":
      return {
        ...state,
        phase: "repairing",
        ripStartedAt: action.at,
        progress: null,
        read: null,
        paused: false,
        stopRequested: false,
        repairEntry: null,
        error: null,
        errorDetail: null,
        log: pushLog(state.log, { at: action.at, text: "Reparando " + action.cuePath, kind: "event" }),
      };

    case "engine":
      return applyEngineEvent(state, action.event, action.at);

    case "engine-exit": {
      if (state.phase !== "ripping" && state.phase !== "repairing") return state;
      if (action.code === 0) {
        // Clean exit without "done": we treat it as stopped by the user.
        return {
          ...state,
          phase: state.done ? "done" : "ready",
          paused: false,
          log: pushLog(state.log, { at: action.at, text: "El motor terminó.", kind: "event" }),
        };
      }
      return {
        ...state,
        phase: "error",
        phaseBeforeError: state.done ? "done" : "ready",
        paused: false,
        error: `El motor se cerró con código ${action.code ?? "desconocido"} antes de terminar.`,
        errorDetail: state.log
          .filter((l) => l.kind === "stderr")
          .slice(-10)
          .map((l) => l.text)
          .join("\n") || null,
      };
    }

    case "pause-toggle":
      if (state.phase !== "ripping" && state.phase !== "repairing") return state;
      return { ...state, paused: !state.paused };

    case "stop-requested":
      return { ...state, stopRequested: true, paused: false };

    case "error":
      return {
        ...state,
        phase: "error",
        phaseBeforeError: state.phase === "error" ? state.phaseBeforeError : state.phase,
        error: action.text,
        errorDetail: action.detail ?? null,
      };

    case "reset":
      return {
        ...state,
        phase: "scanning",
        lookup: null,
        meta: null,
        releaseIndex: 0,
        read: null,
        progress: null,
        log: [],
        done: null,
        error: null,
        errorDetail: null,
        repairEntry: null,
        databases: null,
        speedInfo: null,
        outputCue: null,
        paused: false,
        stopRequested: false,
      };

    default:
      return state;
  }
}

function applyEngineEvent(state: State, e: EngineEvent, at: number): State {
  switch (e.ev) {
    case "status":
      return { ...state, log: pushLog(state.log, { at, text: e.text, kind: "status" }) };

    case "stderr":
      return { ...state, log: pushLog(state.log, { at, text: e.text, kind: "stderr" }) };

    case "raw":
      return { ...state, log: pushLog(state.log, { at, text: e.text, kind: "raw" }) };

    case "speed":
      return {
        ...state,
        speedInfo: { requested: e.requested, ok: e.ok, problem: e.problem },
        log: pushLog(state.log, {
          at,
          text: e.ok
            ? `Velocidad fijada en ${e.requested === 0 ? "máxima" : e.requested + "x"}.`
            : `No se pudo fijar la velocidad: ${e.problem ?? "sin detalle"}.`,
          kind: "event",
        }),
      };

    case "databases":
      return {
        ...state,
        databases: { accurateRip: e.accurateRip, ctdb: e.ctdb, offset: e.offset, offsetKnown: e.offsetKnown },
      };

    case "output":
      return { ...state, outputCue: e.cuePath, log: pushLog(state.log, { at, text: "Destino: " + e.outDir, kind: "event" }) };

    case "read": {
      let lap = state.lap;
      // With Test & Copy, when the position returns to the start after having covered
      // almost the whole disc, the second lap has begun.
      if (state.ripTestAndCopy && e.position < state.maxPositionSeen * 0.5 && state.maxPositionSeen > e.total * 0.9 && lap === 0) {
        lap = 1;
      }
      const maxPositionSeen = lap !== state.lap ? e.position : Math.max(state.maxPositionSeen, e.position);
      return { ...state, read: e, lap, maxPositionSeen };
    }

    case "progress":
      return { ...state, progress: e };

    case "repair-start":
      return {
        ...state,
        phase: "repairing",
        log: pushLog(state.log, { at, text: "Reparando con CUETools DB: " + e.cuePath, kind: "event" }),
      };

    case "repair-entry":
      return {
        ...state,
        repairEntry: { confidence: e.confidence, choices: e.choices },
        log: pushLog(state.log, {
          at,
          text: `Entrada CTDB elegida con confianza ${e.confidence} (de ${e.choices} candidatas).`,
          kind: "event",
        }),
      };

    case "done":
      return { ...state, phase: "done", done: e, paused: false, stopRequested: false };

    case "repair-done": {
      const done = applyRepairDone(state.done, e);
      return {
        ...state,
        phase: "done",
        done,
        paused: false,
        stopRequested: false,
        log: pushLog(state.log, {
          at,
          text: e.repaired ? "Reparación completada." : "No se pudo reparar." + (e.repairStatus ? " " + e.repairStatus : ""),
          kind: "event",
        }),
      };
    }

    case "stopped":
      return {
        ...state,
        phase: state.done ? "done" : "ready",
        paused: false,
        stopRequested: false,
        log: pushLog(state.log, { at, text: "Detenido por el usuario.", kind: "event" }),
      };

    case "error":
      return {
        ...state,
        phase: "error",
        phaseBeforeError: state.done ? "done" : "ready",
        paused: false,
        error: e.text,
        errorDetail: e.detail ?? null,
        log: pushLog(state.log, { at, text: "Error: " + e.text, kind: "event" }),
      };

    default:
      return state;
  }
}

// ---------------------------------------------------------------- selectores

/** Progress 0..1 of the disc read from the last `read` event. */
export function readProgress(read: ReadEvent | null): number {
  if (!read || read.total <= 0) return 0;
  const quality = Math.max(0, read.quality);
  const range = Math.max(1, read.passEnd - read.passStart);
  const within = Math.min(1, Math.max(0, (read.position - read.passStart) / range));
  const pass = Math.min(read.pass, quality);
  const value = read.passStart + range * ((pass + within) / (quality + 1));
  return Math.min(1, Math.max(0, value / read.total));
}

/** Total progress 0..1 of the work in progress (read, two laps with Test & Copy, or repair). */
export function overallProgress(state: State): number {
  if (state.phase === "repairing") return Math.min(1, Math.max(0, (state.progress?.percent ?? 0) / 100));
  if (state.phase === "done") return 1;
  const p = readProgress(state.read);
  if (state.ripTestAndCopy) return Math.min(1, (state.lap + p) / 2);
  return p;
}

export function currentTrack(state: State): number {
  return state.read?.track ?? 0;
}

export function currentSpeed(state: State): number {
  return state.read?.speed ?? 0;
}

export function errorCount(state: State): number {
  return state.read?.errors ?? 0;
}

export function elapsedSeconds(state: State, now: number): number {
  if (state.ripStartedAt === null) return 0;
  return Math.max(0, (now - state.ripStartedAt) / 1000);
}

/** Estimate of remaining seconds from the observed pace; null if there is no data yet. */
export function etaSeconds(state: State, now: number): number | null {
  const p = overallProgress(state);
  const elapsed = elapsedSeconds(state, now);
  if (p <= 0.01 || elapsed < 3) return null;
  return Math.max(0, elapsed / p - elapsed);
}

export type TrackStatus = "pending" | "reading" | "done";

export function trackStatuses(state: State, trackCount: number): TrackStatus[] {
  const out: TrackStatus[] = [];
  const current = currentTrack(state);
  const finished = state.phase === "done" || overallProgress(state) >= 1;
  for (let n = 1; n <= trackCount; n++) {
    if (finished) out.push("done");
    else if (current === 0) out.push("pending");
    else if (n < current) out.push("done");
    else if (n === current) out.push("reading");
    else out.push("pending");
  }
  return out;
}

export function passLabel(read: ReadEvent | null): string {
  if (!read) return "Preparando";
  if (read.pass > 0) return `Reintento ${read.pass}`;
  return "Lectura";
}

export type Verdict =
  | "verified"
  | "ctdb-only"
  | "unverified"
  | "mismatch"
  | "errors"
  | "repaired"
  | "repaired-ctdb-only"
  | "repaired-unconfirmed"
  | "not-repaired";

const VERIFICATIONS: readonly Verification[] = [
  "accuraterip",
  "ctdb-only",
  "unverified",
  "failed-sectors",
  "repaired-accuraterip",
  "repaired-ctdb-only",
  "repaired-unconfirmed",
  "not-repaired",
];

/**
 * The engine's `verification`, or, for an engine that does not send it, the most
 * conservative reading of the old flags: only `accurate` (AccurateRip) counts as proof;
 * `ctdbAccurate` never does.
 */
export function verificationOf(done: RipDone): Verification {
  if (done.verification && VERIFICATIONS.includes(done.verification)) return done.verification;
  if (done.repaired) return done.accurate ? "repaired-accuraterip" : "repaired-unconfirmed";
  if (done.failedSectors > 0) return "failed-sectors";
  return done.accurate ? "accuraterip" : "unverified";
}

/** Honest verdict of the result: what the copy rests on, never CTDB alone as "verified". */
export function verdict(done: RipDone, databases: State["databases"]): Verdict {
  switch (verificationOf(done)) {
    case "accuraterip":
      return "verified";
    case "ctdb-only":
      return "ctdb-only";
    case "failed-sectors":
      return "errors";
    case "repaired-accuraterip":
      return "repaired";
    case "repaired-ctdb-only":
      return "repaired-ctdb-only";
    case "repaired-unconfirmed":
      return "repaired-unconfirmed";
    case "not-repaired":
      return "not-repaired";
    case "unverified": {
      const arFound = databases?.accurateRip.found ?? done.tracks.some((t) => t.arTotal > 0);
      const ctdbFound = databases?.ctdb.found ?? done.tracks.some((t) => t.ctdbTotal > 0);
      return arFound || ctdbFound ? "mismatch" : "unverified";
    }
  }
}

export type VerifiedBy = "ar" | "none";

/** The only source that proves a copy is AccurateRip (https); CTDB alone proves nothing. */
export function verifiedBy(done: RipDone): VerifiedBy {
  const v = verificationOf(done);
  return v === "accuraterip" || v === "repaired-accuraterip" ? "ar" : "none";
}

export function formatDuration(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  const mm = h > 0 ? String(m).padStart(2, "0") : String(m);
  return (h > 0 ? h + ":" : "") + mm + ":" + String(r).padStart(2, "0");
}
