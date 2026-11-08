// Diagnosis of an album folder against its .cue: a whole image that can be split,
// a truncated image (ADR-0014: the engine refuses those) and tracks that are not
// on disk. Pure, and honest about what cannot be told: audio that was never read
// is reported as missing, not guessed.

import type { Album } from "../types.ts";
import type { AlbumInspection, InspectedFlac } from "./api.ts";
import { parseCue, type CueSheet, type CueTrack } from "./cue.ts";
import { baseName, parseFileName } from "./edit.ts";

/** How far the last frame may fall from STREAMINFO before the file counts as cut. */
export const END_TOLERANCE_SECONDS = 1;

export interface PartialTrack {
  number: number;
  title: string;
  /** Audio of this track present in the image. */
  seconds: number;
  /** Length according to the cue; null when it is the last one and nothing bounds it. */
  totalSeconds: number | null;
}

export type ImageDiagnosis =
  | { kind: "separable"; path: string; fileName: string; trackCount: number; seconds: number }
  | {
      kind: "truncated";
      path: string;
      fileName: string;
      declaredSeconds: number;
      audioEndSeconds: number;
      md5Unset: boolean;
      /** Numbers of the tracks the image holds in full. */
      completeTracks: number[];
      partial: PartialTrack | null;
    }
  /** Whole image next to loose tracks: splitting it would collide with them. */
  | { kind: "redundant"; path: string; fileName: string; trackCount: number; seconds: number }
  /** No length to compare against and no MD5: nothing can be promised about it. */
  | { kind: "unverified"; path: string; fileName: string; trackCount: number };

export interface MissingTrack {
  number: number;
  title: string;
  artist: string;
}

export interface Assessment {
  sheet: CueSheet | null;
  cuePath: string | null;
  image: ImageDiagnosis | null;
  /** Files the editor shows but does not write. */
  lockedPaths: string[];
  missing: MissingTrack[];
}

function samePath(a: string, b: string): boolean {
  const norm = (p: string) => p.replace(/\//g, "\\").toLowerCase();
  return norm(a) === norm(b);
}

function joinPath(folder: string, name: string): string {
  const sep = folder.includes("\\") || !folder.includes("/") ? "\\" : "/";
  return folder.replace(/[\\/]+$/, "") + sep + name;
}

function stemKey(name: string): string {
  return name
    .replace(/\.[a-z0-9]{2,5}$/i, "")
    .normalize("NFC")
    .toLowerCase();
}

function trackStart(t: CueTrack): number {
  return t.index01 ?? t.index00 ?? 0;
}

function titleKey(s: string): string {
  return s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/**
 * The FLAC named by a FILE line that holds several tracks (a .wav in the cue still
 * matches its .flac). As for the engine, only a cue with a single FILE describes an
 * image: with more, the disc is already in pieces and none of them may be set aside.
 */
function findImage(sheet: CueSheet, flacs: InspectedFlac[]): { flac: InspectedFlac; tracks: CueTrack[] } | null {
  if (sheet.files.length !== 1) return null;
  for (const file of sheet.files) {
    const tracks = sheet.tracks.filter((t) => t.file === file).sort((a, b) => trackStart(a) - trackStart(b));
    if (tracks.length < 2) continue;
    const flac = flacs.find((f) => baseName(f.path).normalize("NFC").toLowerCase() === file.normalize("NFC").toLowerCase()) ?? flacs.find((f) => stemKey(baseName(f.path)) === stemKey(file));
    if (flac) return { flac, tracks };
  }
  return null;
}

function diagnoseImage(flac: InspectedFlac, tracks: CueTrack[], looseCount: number): ImageDiagnosis {
  const fileName = baseName(flac.path);
  const path = flac.path;
  const declared = flac.declaredSeconds;
  const lastStart = trackStart(tracks[tracks.length - 1]);
  const measured = flac.audioEndSeconds;
  if (measured === null && flac.md5Unset) return { kind: "unverified", path, fileName, trackCount: tracks.length };
  const end = measured ?? declared;
  if (end <= lastStart || (declared > 0 && end < declared - END_TOLERANCE_SECONDS)) {
    const completeTracks: number[] = [];
    let partial: PartialTrack | null = null;
    tracks.forEach((t, i) => {
      const start = trackStart(t);
      const nextStart = i + 1 < tracks.length ? trackStart(tracks[i + 1]) : null;
      if (nextStart !== null && nextStart <= end) completeTracks.push(t.number);
      else if (!partial && start < end) partial = { number: t.number, title: t.title, seconds: end - start, totalSeconds: nextStart !== null ? nextStart - start : declared > start ? declared - start : null };
    });
    return { kind: "truncated", path, fileName, declaredSeconds: declared, audioEndSeconds: end, md5Unset: flac.md5Unset, completeTracks, partial };
  }
  // STREAMINFO never finalized: audio past the last index says nothing of where that track ended.
  if (declared <= 0 && flac.md5Unset) return { kind: "unverified", path, fileName, trackCount: tracks.length };
  const seconds = end;
  if (looseCount > 0) return { kind: "redundant", path, fileName, trackCount: tracks.length, seconds };
  return { kind: "separable", path, fileName, trackCount: tracks.length, seconds };
}

export function assess(album: Album, inspection: AlbumInspection): Assessment {
  if (!inspection.cue) return { sheet: null, cuePath: null, image: null, lockedPaths: [], missing: [] };
  const sheet = parseCue(inspection.cue.text);
  const cuePath = joinPath(inspection.folder, inspection.cue.fileName);
  const found = findImage(sheet, inspection.flacs);
  const loose = inspection.flacs.filter((f) => f !== found?.flac);
  const image = found ? diagnoseImage(found.flac, found.tracks, loose.length) : null;

  // A whole image holds every track, so nothing is missing until it is split.
  const coveredByImage = image?.kind === "separable" || (image?.kind === "unverified" && loose.length === 0);
  const present = new Set<number>();
  const looseTitles = new Set<string>();
  const looseNames = new Set<string>();
  for (const f of loose) {
    const name = baseName(f.path);
    const parsed = parseFileName(name);
    looseNames.add(name.toLowerCase());
    looseTitles.add(titleKey(parsed?.title ?? name.replace(/\.[a-z0-9]{2,5}$/i, "")));
    const tagged = album.tracks.find((t) => samePath(t.path, f.path));
    if (tagged?.trackNumber) present.add(tagged.trackNumber);
    else if (parsed) present.add(parsed.number);
    if (tagged?.title) looseTitles.add(titleKey(tagged.title));
  }
  const missing = coveredByImage
    ? []
    : sheet.tracks
        .filter((t) => !present.has(t.number) && !(t.title && looseTitles.has(titleKey(t.title))) && !(t.file && looseNames.has(t.file.toLowerCase())))
        .map((t) => ({ number: t.number, title: t.title, artist: t.performer }));

  const lockedPaths = image && image.kind !== "separable" ? [image.path] : [];
  return { sheet, cuePath, image, lockedPaths, missing };
}

/** mm:ss rounded to the nearest second, the way a disc's length is usually quoted. */
export function clock(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}


/** The plain explanation of a truncated image shown in the editor. */
export function describeTruncated(d: Extract<ImageDiagnosis, { kind: "truncated" }>): string {
  const head = d.declaredSeconds > d.audioEndSeconds + END_TOLERANCE_SECONDS ? `La imagen declara ${clock(d.declaredSeconds)}, pero su audio termina en ${clock(d.audioEndSeconds)}` : `El audio de la imagen termina en ${clock(d.audioEndSeconds)}, antes de la última pista del .cue`;
  const md5 = d.md5Unset ? " y no tiene suma MD5" : "";
  const n = d.completeTracks;
  const complete = n.length === 0 ? "No contiene ninguna pista completa" : n.length === 1 ? `Contiene completa la pista ${n[0]}` : `Contiene completas las pistas ${n[0]} a ${n[n.length - 1]}`;
  const partial = d.partial ? ` y ${clock(d.partial.seconds)}${d.partial.totalSeconds !== null ? ` de los ${clock(d.partial.totalSeconds)}` : ""} de la pista ${d.partial.number}` : "";
  return `${head}${md5}: es un ripeo interrumpido. ${complete}${partial}. No se puede separar sin perder audio.`;
}
