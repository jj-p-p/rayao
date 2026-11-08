// Editable model of an album and its diff to AlbumEdit (ADR-0012, rule 4: only
// what changed is rewritten). Pure: no React, no Tauri.
//
// The library index fills gaps with fallbacks (title = file stem, album = folder
// name, artist = "Artista desconocido", year = first four characters of DATE).
// So a value is compared against what the index reported for that file, and
// album-wide fields are only written after the user touched them: a
// DATE=2011-03-14 stays as it is unless somebody edits the year.

import { sortTracks } from "../library.ts";
import type { Album, Track } from "../types.ts";
import type { AlbumEdit, CoverEdit, TrackEdit } from "./api.ts";

export const UNKNOWN_ARTIST = "Artista desconocido";

export type AlbumField = "albumArtist" | "album" | "year";
export type TrackField = "number" | "title" | "artist";

interface TrackOriginal {
  number: string;
  title: string;
  artist: string;
  album: string;
  albumArtist: string;
  year: string;
}

export interface DraftTrack {
  path: string;
  fileName: string;
  seconds: number;
  /** Damaged or redundant disc image: shown, never written. */
  locked: boolean;
  original: TrackOriginal;
  number: string;
  title: string;
  artist: string;
}

export interface AlbumDraft {
  folder: string;
  albumArtist: string;
  album: string;
  year: string;
  original: Record<AlbumField, string>;
  touched: Record<AlbumField, boolean>;
  tracks: DraftTrack[];
}

/** Information proposed by a .cue or by MusicBrainz; nothing is saved until the user does. */
export interface AlbumInfo {
  albumArtist?: string;
  album?: string;
  year?: string;
  tracks: InfoTrack[];
}

export interface InfoTrack {
  number: number;
  title: string;
  artist: string;
  /** Only when the file holds this track alone. */
  fileName?: string;
}

export function baseName(path: string): string {
  return path.split(/[\\/]/).pop() ?? path;
}

function stem(fileName: string): string {
  return fileName.replace(/\.[a-z0-9]{2,5}$/i, "");
}

function comparable(s: string): string {
  return s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/** Two digits for the disc's usual range; returns null for anything but a positive integer. */
export function normalizeTrackNumber(value: string): string | null {
  const m = /^\s*0*(\d+)\s*(?:\/\s*\d+\s*)?$/.exec(value);
  if (!m || Number(m[1]) < 1) return null;
  return m[1].padStart(2, "0");
}

export interface ParsedFileName {
  number: number;
  title: string;
  /** Only a space between number and title: "99 Luftballons" may not be a track number. */
  loose: boolean;
}

/** `01. Título.flac`, `01 - Título.flac`, `01 Título.flac` to number and title. */
export function parseFileName(path: string): ParsedFileName | null {
  const m = /^(\d{1,3})(\s*[.\-–—_)]\s*|\s+)(\S.*)$/.exec(stem(baseName(path)).trim());
  if (!m) return null;
  const number = Number(m[1]);
  if (number < 1) return null;
  return { number, title: m[3].trim(), loose: m[2].trim() === "" };
}

function originalOf(t: Track): TrackOriginal {
  return {
    number: t.trackNumber !== null && t.trackNumber > 0 ? String(t.trackNumber).padStart(2, "0") : "",
    title: t.title,
    artist: t.artist,
    album: t.album,
    albumArtist: t.albumArtist ?? "",
    year: t.year ?? "",
  };
}

export function draftFromAlbum(album: Album): AlbumDraft {
  const fields = { albumArtist: album.artist, album: album.title, year: album.year };
  return {
    folder: album.folder,
    ...fields,
    original: { ...fields },
    touched: { albumArtist: false, album: false, year: false },
    tracks: sortTracks(album.tracks).map((t) => {
      const original = originalOf(t);
      return { path: t.path, fileName: baseName(t.path), seconds: t.durationSeconds, locked: false, original, number: original.number, title: original.title, artist: original.artist };
    }),
  };
}

/** Editing the album artist carries along every track that was credited to the previous one. */
export function setAlbumField(draft: AlbumDraft, field: AlbumField, value: string): AlbumDraft {
  const next: AlbumDraft = { ...draft, [field]: value, touched: { ...draft.touched, [field]: true } };
  if (field === "albumArtist") {
    const previous = draft.albumArtist.trim();
    next.tracks = draft.tracks.map((t) => (!t.locked && (t.artist.trim() === previous || t.artist.trim() === "") ? { ...t, artist: value } : t));
  }
  return next;
}

export function setTrackField(draft: AlbumDraft, path: string, field: TrackField, value: string): AlbumDraft {
  return { ...draft, tracks: draft.tracks.map((t) => (t.path === path && !t.locked ? { ...t, [field]: value } : t)) };
}

export function setLockedPaths(draft: AlbumDraft, paths: string[]): AlbumDraft {
  const locked = new Set(paths);
  if (draft.tracks.every((t) => t.locked === locked.has(t.path))) return draft;
  return { ...draft, tracks: draft.tracks.map((t) => (t.locked === locked.has(t.path) ? t : { ...t, locked: locked.has(t.path) })) };
}

export interface ApplyInfoResult {
  draft: AlbumDraft;
  /** Files that received data from the proposal. */
  matched: number;
  /** Proposed tracks with no file: they are reported, not invented. */
  unmatched: InfoTrack[];
}

/**
 * Applies a proposal. Tracks are paired by tagged number; when that is missing,
 * by the file a cue names, the number in the file name, or the title.
 */
export function applyInfo(draft: AlbumDraft, info: AlbumInfo): ApplyInfoResult {
  let next = draft;
  if (info.albumArtist?.trim()) next = setAlbumField(next, "albumArtist", info.albumArtist.trim());
  if (info.album?.trim()) next = setAlbumField(next, "album", info.album.trim());
  if (info.year?.trim()) next = setAlbumField(next, "year", info.year.trim());

  const pending = new Map(info.tracks.map((t) => [t.number, t]));
  const assignment = new Map<string, InfoTrack>();
  const assign = (t: DraftTrack, hit: InfoTrack | undefined) => {
    if (!hit || assignment.has(t.path) || !pending.has(hit.number)) return;
    assignment.set(t.path, hit);
    pending.delete(hit.number);
  };
  const open = next.tracks.filter((t) => !t.locked);
  for (const t of open) {
    const tagged = normalizeTrackNumber(t.number);
    if (tagged) assign(t, pending.get(Number(tagged)));
  }
  for (const t of open) {
    const name = t.fileName.toLowerCase();
    assign(t, [...pending.values()].find((p) => p.fileName?.toLowerCase() === name));
  }
  for (const t of open) {
    const parsed = parseFileName(t.fileName);
    if (parsed && !normalizeTrackNumber(t.number)) assign(t, pending.get(parsed.number));
  }
  for (const t of open) {
    const title = comparable(parseFileName(t.fileName)?.title ?? stem(t.fileName));
    if (title) assign(t, [...pending.values()].find((p) => comparable(p.title) === title));
  }

  const tracks = next.tracks.map((t) => {
    const hit = assignment.get(t.path);
    if (!hit) return t;
    return {
      ...t,
      number: String(hit.number).padStart(2, "0"),
      title: hit.title.trim() || t.title,
      artist: hit.artist.trim() || t.artist,
    };
  });
  return { draft: { ...next, tracks }, matched: assignment.size, unmatched: [...pending.values()] };
}

/** Fills number and title from the file names; returns how many files got something. */
export function proposeFromFileNames(draft: AlbumDraft): { draft: AlbumDraft; matched: number } {
  const count = draft.tracks.filter((t) => !t.locked).length;
  let matched = 0;
  const tracks = draft.tracks.map((t) => {
    if (t.locked) return t;
    const parsed = parseFileName(t.fileName);
    if (!parsed || (parsed.loose && parsed.number > count)) return t;
    matched++;
    return { ...t, number: String(parsed.number).padStart(2, "0"), title: parsed.title };
  });
  return { draft: { ...draft, tracks }, matched };
}

/** Everything that blocks saving, in words the user can act on. */
export function validateDraft(draft: AlbumDraft): string[] {
  const errors: string[] = [];
  if (draft.year.trim() && !/^\d{4}(-\d{2}(-\d{2})?)?$/.test(draft.year.trim())) errors.push("El año debe tener la forma 2011 o 2011-03-14.");
  for (const t of draft.tracks) {
    if (!t.locked && t.number.trim() && !normalizeTrackNumber(t.number)) errors.push(`"${t.number}" no es un número de pista válido (${t.fileName}).`);
  }
  return errors;
}

function setOrRemove(edit: TrackEdit, tag: string, value: string, alsoRemove: string[] = []) {
  if (value) edit.set[tag] = value;
  else edit.remove.push(tag);
  edit.remove.push(...alsoRemove);
}

/** Diff of the draft against what the index reported. Files without changes stay out. */
export function buildEdit(draft: AlbumDraft, cover: CoverEdit, writeFolderImage: boolean): AlbumEdit {
  const tracks: TrackEdit[] = [];
  const albumArtist = draft.albumArtist.trim();
  const album = draft.album.trim();
  const year = draft.year.trim();
  for (const t of draft.tracks) {
    if (t.locked) continue;
    const edit: TrackEdit = { path: t.path, set: {}, remove: [] };
    const number = t.number.trim() ? normalizeTrackNumber(t.number) : "";
    // An invalid number is reported by validateDraft and never written.
    if (number !== null && number !== t.original.number) setOrRemove(edit, "TRACKNUMBER", number);
    if (t.title.trim() !== t.original.title.trim()) setOrRemove(edit, "TITLE", t.title.trim());
    if (t.artist.trim() !== t.original.artist.trim()) setOrRemove(edit, "ARTIST", t.artist.trim());
    if (draft.touched.albumArtist && albumArtist !== t.original.albumArtist) setOrRemove(edit, "ALBUMARTIST", albumArtist, albumArtist ? [] : ["ALBUM ARTIST"]);
    if (draft.touched.album && album !== t.original.album) setOrRemove(edit, "ALBUM", album);
    if (draft.touched.year && year !== t.original.year) setOrRemove(edit, "DATE", year, ["YEAR"]);
    // A new cover reaches every file of the album even when its tags stay the same.
    if (cover || Object.keys(edit.set).length > 0 || edit.remove.length > 0) tracks.push(edit);
  }
  const locked = draft.tracks.filter((t) => t.locked).map((t) => t.path);
  return { folder: draft.folder, tracks, cover, locked, writeFolderImage: cover !== null && writeFolderImage };
}

export function editHasChanges(edit: AlbumEdit): boolean {
  return edit.cover !== null || edit.tracks.some((t) => Object.keys(t.set).length > 0 || t.remove.length > 0);
}

const TAG_LABELS: Array<[string, string]> = [
  ["ALBUMARTIST", "artista del álbum"],
  ["ALBUM", "álbum"],
  ["DATE", "año"],
  ["TRACKNUMBER", "número de pista"],
  ["TITLE", "título"],
  ["ARTIST", "artista de la pista"],
];

function files(n: number): string {
  return n === 1 ? "1 archivo" : `${n} archivos`;
}

/** The lines shown above Guardar: what is about to change and in how many files. */
export function summarizeEdit(edit: AlbumEdit): string[] {
  const lines: string[] = [];
  for (const [tag, label] of TAG_LABELS) {
    const setting = edit.tracks.filter((t) => tag in t.set);
    const removing = edit.tracks.filter((t) => t.remove.includes(tag));
    if (setting.length > 0) {
      const values = new Set(setting.map((t) => t.set[tag]));
      lines.push(values.size === 1 && tag !== "TRACKNUMBER" && tag !== "TITLE" ? `${cap(label)}: "${setting[0].set[tag]}" en ${files(setting.length)}` : `${cap(label)}: cambia en ${files(setting.length)}`);
    }
    if (removing.length > 0) lines.push(`${cap(label)}: se quita de ${files(removing.length)}`);
  }
  if (edit.cover) lines.push(`Portada nueva en ${files(edit.tracks.length)}`);
  if (edit.writeFolderImage) lines.push("Crea la imagen de carpeta si no existe ninguna");
  if (edit.tracks.length > 0) lines.push(`En total se reescriben ${files(edit.tracks.length)}; el audio no se toca.`);
  return lines;
}

function cap(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/**
 * New draft after the files changed on disk (save, split, set aside, add): the
 * originals come from the fresh index and what the user typed and did not reach
 * the disk survives.
 */
export function rebaseDraft(draft: AlbumDraft, album: Album): AlbumDraft {
  const fresh = draftFromAlbum(album);
  const previous = new Map(draft.tracks.map((t) => [t.path, t]));
  const out: AlbumDraft = {
    ...fresh,
    albumArtist: draft.touched.albumArtist ? draft.albumArtist : fresh.albumArtist,
    album: draft.touched.album ? draft.album : fresh.album,
    year: draft.touched.year ? draft.year : fresh.year,
    touched: draft.touched,
    tracks: fresh.tracks.map((t) => {
      const old = previous.get(t.path);
      if (!old) return t;
      return {
        ...t,
        locked: old.locked,
        number: old.number !== old.original.number ? old.number : t.number,
        title: old.title !== old.original.title ? old.title : t.title,
        artist: old.artist !== old.original.artist ? old.artist : t.artist,
      };
    }),
  };
  return out;
}

export interface AddTrackInfo {
  number: number;
  title: string;
  artist: string;
}

/**
 * Tags for a FLAC the user brings for a missing track. The album fields come
 * from what the user decided, then from the cue; with a cue, index fallbacks
 * such as the folder name are not written, and "Artista desconocido" never is.
 */
export function addTrackTags(draft: AlbumDraft, track: AddTrackInfo, cue: { performer: string; title: string; date: string } | null): Record<string, string> {
  const pick = (field: AlbumField, fromCue: string) => (draft.touched[field] ? draft[field].trim() : fromCue.trim() || (cue ? "" : draft[field].trim()));
  const set: Record<string, string> = { TRACKNUMBER: String(track.number).padStart(2, "0") };
  const put = (tag: string, value: string) => {
    if (value && value !== UNKNOWN_ARTIST) set[tag] = value;
  };
  const albumArtist = pick("albumArtist", cue?.performer ?? "");
  put("TITLE", track.title.trim());
  put("ARTIST", track.artist.trim() || albumArtist);
  put("ALBUMARTIST", albumArtist);
  put("ALBUM", pick("album", cue?.title ?? ""));
  put("DATE", pick("year", cue?.date ?? ""));
  return set;
}

/** Duration by track position (index 0 = track 1), for scoring online candidates. */
export function durationsByNumber(draft: AlbumDraft): Array<number | null> {
  const out: Array<number | null> = [];
  for (const t of draft.tracks) {
    if (t.locked) continue;
    const n = Number(normalizeTrackNumber(t.number) ?? parseFileName(t.fileName)?.number ?? 0);
    if (n < 1 || n > 999) continue;
    while (out.length < n) out.push(null);
    out[n - 1] = t.seconds;
  }
  return out;
}

/** What the search box starts with: index fallbacks make poor queries. */
export function searchDefaults(draft: AlbumDraft, cue: { performer: string; title: string } | null): { artist: string; album: string } {
  const artist = cue?.performer.trim() || (draft.albumArtist.trim() === UNKNOWN_ARTIST ? "" : draft.albumArtist.trim());
  const album = cue?.title.trim() || draft.album.trim().replace(/^\d{4}\s*-\s*/, "");
  return { artist, album };
}
