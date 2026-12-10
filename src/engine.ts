// Typed bridge to the Rust shell and, through it, to RayaoEngine.exe.
// Types mirror engine/Protocol.cs.

import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

export interface TrackDto {
  number: number;
  startMsf: string;
  lengthMsf: string;
  seconds: number;
  isAudio: boolean;
  preEmphasis: boolean;
  isrc?: string;
}

export interface TocDto {
  tocId: string;
  musicBrainzId: string;
  arId: string;
  cddbId: string;
  trackCount: number;
  audioTracks: number;
  firstAudio: number;
  totalSeconds: number;
  barcode?: string;
  tracks: TrackDto[];
}

export interface DriveDto {
  letter: string;
  arName?: string;
  eacName?: string;
  offset: number;
  offsetKnown: boolean;
  hasDisc: boolean;
  hasAudio: boolean;
  error?: string;
  toc?: TocDto;
}

export interface MetaTrackDto {
  title: string;
  artist: string;
}

export interface ReleaseDto {
  source: string;
  id?: string;
  artist: string;
  album: string;
  year: string;
  genre: string;
  barcode?: string;
  discNumber?: string;
  totalDiscs?: string;
  label?: string;
  country?: string;
  releaseDate?: string;
  coverUrl?: string;
  coverThumbUrl?: string;
  coverThumb?: string;
  tracks: MetaTrackDto[];
}

export interface DbEntryDto {
  confidence: number;
  hasParity: boolean;
  crc: string;
  hasErrors: boolean;
  canRecover: boolean;
  status: string;
}

export interface DbStatusDto {
  found: boolean;
  total: number;
  status: string;
  entries?: DbEntryDto[];
}

export interface LookupResult {
  drive: DriveDto;
  accurateRip: DbStatusDto;
  ctdb: DbStatusDto;
  releases: ReleaseDto[];
}

export interface TrackResultDto {
  number: number;
  title: string;
  file?: string;
  arConfidence: number;
  arTotal: number;
  arCrc: string;
  ctdbConfidence: number;
  ctdbTotal: number;
  failedSectors: number;
}

/**
 * Which source vouches for a copy (docs/01-arquitectura.md, "Verification state"). CUETools DB
 * answers over plain http, so a value that rests on it alone is never shown as verified.
 */
export type Verification =
  | "accuraterip"
  | "ctdb-only"
  | "unverified"
  | "failed-sectors"
  | "repaired-accuraterip"
  | "repaired-ctdb-only"
  | "repaired-unconfirmed"
  | "not-repaired";

export interface RipDone {
  ev: "done";
  status: string;
  cuePath: string;
  outDir: string;
  logPath?: string;
  logText?: string;
  failedSectors: number;
  /** Absent from an older engine: readers fall back to `accurate`, conservatively. */
  verification?: Verification;
  /** AccurateRip found the disc and every track matched. */
  accurate: boolean;
  /** CUETools DB found the disc and every track matched (independent of AccurateRip). */
  ctdbAccurate: boolean;
  canRepair: boolean;
  repaired: boolean;
  repairStatus?: string;
  elapsedSeconds: number;
  /** Files whose tags could not be written because another process kept them open; audio is intact. */
  untaggedFiles?: string[];
  tracks: TrackResultDto[];
}

export interface RipRequest {
  drive: string;
  outDir: string;
  mode: 0 | 1 | 2;
  speed: number;
  testAndCopy: boolean;
  style: "tracks" | "image";
  autoRepair: boolean;
  submitToCtdb: boolean;
  eject: boolean;
  folderTemplate: string;
  trackTemplate: string;
  flacLevel: number;
  embedCover: boolean;
  saveCoverFile: boolean;
  embedLog: boolean;
  writeLog: boolean;
  meta: ReleaseDto;
}

/**
 * Final event of the standalone `repair` command (engine/Protocol.cs RepairDone).
 * Deliberately a different `ev` from RipDone so the reducer never has to guess.
 */
export interface RepairDone {
  ev: "repair-done";
  repaired: boolean;
  /** CUETools verification status after the attempt. */
  status: string;
  /** Which source vouches for the result; absent from an older engine. */
  verification?: Verification;
  /** Reason when nothing was repaired. */
  repairStatus?: string;
  cuePath: string;
  /** Always false after an attempt: the parity either fixed it or it cannot. */
  canRepair: false;
  tracks: TrackResultDto[];
}

/**
 * Everything the engine prints, plus two events only the Rust shell produces:
 * `stderr` (a line the engine wrote to its stderr) and `raw` (a stdout line
 * that was not JSON). A rip ends with `done` (RipDone, auto-repair included);
 * a standalone repair ends with `repair-done` (RepairDone).
 */
export type EngineEvent =
  | { ev: "status"; text: string }
  | { ev: "speed"; requested: number; ok: boolean; problem?: string }
  | { ev: "databases"; accurateRip: DbStatusDto; ctdb: DbStatusDto; offset: number; offsetKnown: boolean }
  | { ev: "output"; cuePath: string; outDir: string }
  | {
      ev: "read";
      action: string;
      position: number;
      passStart: number;
      passEnd: number;
      pass: number;
      errors: number;
      speed: number;
      total: number;
      quality: number;
      track: number;
    }
  | { ev: "progress"; text: string; percent: number; input?: string; output?: string; phase?: string }
  | { ev: "repair-start"; cuePath: string }
  | { ev: "repair-entry"; confidence: number; choices: number }
  | RipDone
  | RepairDone
  | { ev: "stopped" }
  | { ev: "error"; text: string; detail?: string }
  | { ev: "stderr"; text: string }
  | { ev: "raw"; text: string };

export interface EngineInfo {
  engine_path: string;
  engine_present: boolean;
  music_dir: string;
  settings_path: string;
}

export const api = {
  info: () => invoke<EngineInfo>("engine_info"),
  loadSettings: () => invoke<unknown>("load_settings"),
  saveSettings: (settings: unknown) => invoke<void>("save_settings", { settings }),
  drives: async () => {
    const r = await invoke<{ drives: DriveDto[] }>("engine_drives");
    return r.drives;
  },
  lookup: (drive: string) => invoke<LookupResult>("engine_lookup", { drive }),
  startRip: (request: RipRequest) => invoke<void>("start_rip", { request }),
  startRepair: (cuePath: string) => invoke<void>("start_repair", { cuePath }),
  /** The shell opens the folder dialog; null when cancelled. */
  pickOutputFolder: (title: string, current: string) => invoke<string | null>("pick_output_folder", { title, current }),
  /** Shows a file or folder of the library or output folder in the file manager. */
  reveal: (path: string) => invoke<void>("reveal_path", { path }),
  control: (command: "stop" | "pause" | "kill") => invoke<void>("rip_control", { command }),
};

export function onEngine(handler: (e: EngineEvent) => void): Promise<UnlistenFn> {
  return listen<EngineEvent>("rayao://engine", (evt) => handler(evt.payload));
}

export function onEngineExit(handler: (code: number | null) => void): Promise<UnlistenFn> {
  return listen<{ code: number | null }>("rayao://engine-exit", (evt) => handler(evt.payload.code));
}

/** Detects the Defender "controlled folder access" symptom so the UI can guide the user. */
export function isDeviceBlocked(error: string | undefined): boolean {
  if (!error) return false;
  return /IoctlFailed|Error querying drive/i.test(error);
}
