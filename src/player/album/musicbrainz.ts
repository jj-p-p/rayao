// MusicBrainz and Cover Art Archive (ADR-0013). Only what the user asked to look
// up leaves the PC: artist, album or table of contents; never paths or names of
// files. The pure functions decide what is sent and what it means; the client at
// the bottom serializes the calls at one per second, as MusicBrainz requires.

import type { ReleaseDto, TocDto } from "../../engine.ts";
import type { AlbumInfo } from "./edit.ts";

export const MB_ROOT = "https://musicbrainz.org/ws/2";
export const CAA_ROOT = "https://coverartarchive.org";
export const MIN_GAP_MS = 1000;
export const SEARCH_LIMIT = 15;
/** Same limit as the shell's MAX_PICTURE_BYTES (ADR-0012). */
export const MAX_COVER_BYTES = 12 * 1024 * 1024;
const RETRIES = 2;
const RETRY_WAIT_MS = 2000;

export interface MbTrack {
  number: number;
  title: string;
  artist: string;
  seconds: number | null;
}

export interface MbMedium {
  position: number;
  format: string;
  title: string;
  trackCount: number;
  /** Empty in search results: those only announce the count. */
  tracks: MbTrack[];
}

export interface MbCandidate {
  id: string;
  title: string;
  artist: string;
  date: string;
  year: string;
  country: string;
  barcode: string;
  label: string;
  /** Null when the response does not say (search results). */
  hasFront: boolean | null;
  trackCount: number;
  searchScore: number;
  media: MbMedium[];
}

// ---------------------------------------------------------------- queries

/** Escapes every special character of Lucene's query syntax. */
export function escapeLucene(text: string): string {
  return text.replace(/[+\-!(){}[\]^"~*?:\\/&|]/g, "\\$&");
}

/** Exact phrases, or plain terms for the second, looser attempt. */
export function buildSearchUrl(artist: string, album: string, loose = false): string | null {
  const clause = (field: string, value: string) => {
    const v = escapeLucene(value.trim());
    return v ? (loose ? `${field}:(${v})` : `${field}:"${v}"`) : "";
  };
  const query = [clause("release", album), clause("artist", artist)].filter(Boolean).join(" AND ");
  if (!query) return null;
  return `${MB_ROOT}/release?query=${encodeURIComponent(query)}&limit=${SEARCH_LIMIT}&fmt=json`;
}

export function isMbid(s: unknown): s is string {
  return typeof s === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);
}

export function buildReleaseUrl(mbid: string): string {
  if (!isMbid(mbid)) throw new Error("Identificador de MusicBrainz inválido.");
  return `${MB_ROOT}/release/${mbid}?inc=recordings+artist-credits&fmt=json`;
}

function msfToSectors(msf: string): number | null {
  const m = /^(\d+):(\d{2}):(\d{2})$/.exec(msf);
  return m ? Number(m[1]) * 4500 + Number(m[2]) * 75 + Number(m[3]) : null;
}

/** Audio CDs start 150 sectors (two seconds) in; TocDto's MSF values do not count them. */
const PREGAP_SECTORS = 150;

/**
 * `first+last+leadout+offsets...` for the audio tracks of a disc. A data track
 * of an Enhanced CD stays out, as in MusicBrainz's own disc ID. Null if unusable.
 */
export function tocQuery(toc: Pick<TocDto, "tracks">): string | null {
  const audio = toc.tracks.filter((t) => t.isAudio);
  if (audio.length === 0) return null;
  const offsets: number[] = [];
  for (const t of audio) {
    const start = msfToSectors(t.startMsf);
    if (start === null) return null;
    offsets.push(start + PREGAP_SECTORS);
  }
  const last = audio[audio.length - 1];
  const length = msfToSectors(last.lengthMsf);
  if (length === null) return null;
  const leadout = offsets[offsets.length - 1] + length;
  return [audio[0].number, last.number, leadout, ...offsets].join("+");
}

export function buildTocUrl(query: string): string {
  return `${MB_ROOT}/discid/-?toc=${query}&inc=recordings+artist-credits&cdstubs=no&fmt=json`;
}

export type CoverSize = 250 | 500 | 1200;

export function coverUrl(mbid: string, size: CoverSize): string {
  return `${CAA_ROOT}/release/${mbid}/front-${size}`;
}

// ---------------------------------------------------------------- responses

type Raw = Record<string, unknown>;

function asObject(v: unknown): Raw {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Raw) : {};
}

function asArray(v: unknown): unknown[] {
  return Array.isArray(v) ? v : [];
}

function str(v: unknown): string {
  return typeof v === "string" ? v : "";
}

/** "Artist A feat. Artist B": credited names with their join phrases. */
export function creditName(credit: unknown): string {
  return asArray(credit)
    .map((c) => {
      const o = asObject(c);
      return (str(o.name) || str(asObject(o.artist).name)) + str(o.joinphrase);
    })
    .join("")
    .trim();
}

function mapTrack(raw: unknown, index: number, fallbackArtist: string): MbTrack {
  const t = asObject(raw);
  const recording = asObject(t.recording);
  const position = typeof t.position === "number" && t.position > 0 ? t.position : Number.parseInt(str(t.number), 10) || index + 1;
  const ms = typeof t.length === "number" ? t.length : typeof recording.length === "number" ? recording.length : null;
  return {
    number: position,
    title: str(t.title) || str(recording.title),
    artist: creditName(t["artist-credit"]) || creditName(recording["artist-credit"]) || fallbackArtist,
    seconds: ms !== null && ms > 0 ? ms / 1000 : null,
  };
}

/** One release of any response; null when it has no usable id. */
export function mapRelease(raw: unknown): MbCandidate | null {
  const r = asObject(raw);
  if (!isMbid(r.id)) return null;
  const artist = creditName(r["artist-credit"]);
  const event = asObject(asArray(r["release-events"])[0]);
  const date = str(r.date) || str(event.date);
  const area = asObject(event.area);
  const media = asArray(r.media).map((m, i): MbMedium => {
    const o = asObject(m);
    const tracks = asArray(o.tracks).map((t, k) => mapTrack(t, k, artist));
    return {
      position: typeof o.position === "number" ? o.position : i + 1,
      format: str(o.format),
      title: str(o.title),
      trackCount: typeof o["track-count"] === "number" ? o["track-count"] : tracks.length,
      tracks,
    };
  });
  const front = asObject(r["cover-art-archive"]).front;
  return {
    id: r.id.toLowerCase(),
    title: str(r.title),
    artist,
    date,
    year: /^\d{4}/.exec(date)?.[0] ?? "",
    country: str(r.country) || str(asArray(area["iso-3166-1-codes"])[0]),
    barcode: str(r.barcode),
    label: str(asObject(asObject(asArray(r["label-info"])[0]).label).name),
    hasFront: typeof front === "boolean" ? front : null,
    trackCount: typeof r["track-count"] === "number" ? r["track-count"] : media.reduce((n, m) => n + m.trackCount, 0),
    searchScore: typeof r.score === "number" ? r.score : 0,
    media,
  };
}

/** The list of a search or a TOC lookup, without duplicates. */
export function mapReleaseList(json: unknown): MbCandidate[] {
  const seen = new Set<string>();
  const out: MbCandidate[] = [];
  for (const raw of asArray(asObject(json).releases)) {
    const c = mapRelease(raw);
    if (c && !seen.has(c.id)) {
      seen.add(c.id);
      out.push(c);
    }
  }
  return out;
}

// ---------------------------------------------------------------- matching

/** 1 up to 2 s away, 0 from 30 s on: track lengths on different pressings vary a little. */
function closeness(a: number, b: number): number {
  const d = Math.abs(a - b);
  if (d <= 2) return 1;
  if (d >= 30) return 0;
  return 1 - (d - 2) / 28;
}

/**
 * 0..1. Half for the track count; half for the lengths, compared by track
 * position (`durations[0]` is track 1, null where the track is not on disk).
 * Search results have no lengths, so they cannot outrank a verified match.
 */
export function scoreMedium(medium: MbMedium, expectedCount: number, durations: Array<number | null>): number {
  const count = medium.trackCount;
  const countScore = count > 0 && expectedCount > 0 ? Math.min(count, expectedCount) / Math.max(count, expectedCount) : 0;
  let sum = 0;
  let compared = 0;
  for (const t of medium.tracks) {
    const d = durations[t.number - 1];
    if (typeof d === "number" && t.seconds !== null) {
      sum += closeness(d, t.seconds);
      compared++;
    }
  }
  return countScore * 0.5 + (compared > 0 ? (sum / compared) * 0.5 : 0);
}

/** The disc of a release that fits the folder or the CD best; multi-disc sets need this. */
export function pickMedium(candidate: MbCandidate, expectedCount: number, durations: Array<number | null>): MbMedium | null {
  let best: MbMedium | null = null;
  let bestScore = -1;
  for (const m of candidate.media) {
    const s = scoreMedium(m, expectedCount, durations);
    if (s > bestScore) {
      best = m;
      bestScore = s;
    }
  }
  return best;
}

export function candidateScore(candidate: MbCandidate, expectedCount: number, durations: Array<number | null>): number {
  const m = pickMedium(candidate, expectedCount, durations);
  return m ? scoreMedium(m, expectedCount, durations) : 0;
}

/** Best match first; ties go to the search relevance, then to releases with a known cover. */
export function rankCandidates(candidates: MbCandidate[], expectedCount: number, durations: Array<number | null>): MbCandidate[] {
  return candidates
    .map((c) => ({ c, score: candidateScore(c, expectedCount, durations) }))
    .sort((a, b) => b.score - a.score || b.c.searchScore - a.c.searchScore || Number(b.c.hasFront === true) - Number(a.c.hasFront === true))
    .map((x) => x.c);
}

export function mediumToInfo(candidate: MbCandidate, medium: MbMedium): AlbumInfo {
  return {
    albumArtist: candidate.artist,
    album: candidate.title,
    year: candidate.year,
    tracks: medium.tracks.map((t) => ({ number: t.number, title: t.title, artist: t.artist })),
  };
}

/** A candidate as a release of the rip screen; null unless a disc has exactly the CD's tracks. */
export function toReleaseDto(candidate: MbCandidate, audioTracks: number, durations: Array<number | null>): ReleaseDto | null {
  const exact = candidate.media.filter((m) => m.tracks.length === audioTracks);
  if (exact.length === 0) return null;
  const medium = pickMedium({ ...candidate, media: exact }, audioTracks, durations) ?? exact[0];
  const dto: ReleaseDto = {
    source: "musicbrainz",
    id: candidate.id,
    artist: candidate.artist,
    album: candidate.title,
    year: candidate.year,
    genre: "",
    barcode: candidate.barcode,
    label: candidate.label,
    country: candidate.country,
    releaseDate: candidate.date,
    tracks: medium.tracks.map((t) => ({ title: t.title, artist: t.artist || candidate.artist })),
  };
  if (candidate.media.length > 1) {
    dto.discNumber = String(medium.position);
    dto.totalDiscs = String(candidate.media.length);
  }
  if (candidate.hasFront !== false) {
    dto.coverUrl = coverUrl(candidate.id, 1200);
    dto.coverThumbUrl = coverUrl(candidate.id, 250);
  }
  return dto;
}

// ---------------------------------------------------------------- images

export type ImageMime = "image/jpeg" | "image/png";

/** By signature, never by what the server claims. */
export function sniffImage(bytes: ArrayBuffer): ImageMime | null {
  const b = new Uint8Array(bytes);
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  const png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (b.length >= png.length && png.every((v, i) => b[i] === v)) return "image/png";
  return null;
}

// ---------------------------------------------------------------- client

export interface MbResponse {
  status: number;
  headers: { get(name: string): string | null };
  json(): Promise<unknown>;
  arrayBuffer(): Promise<ArrayBuffer>;
}

export interface MbHttp {
  get(url: string): Promise<MbResponse>;
}

export interface MbClock {
  now(): number;
  sleep(ms: number): Promise<void>;
}

export interface CoverDownload {
  bytes: ArrayBuffer;
  mime: ImageMime;
}

export interface MusicBrainzClient {
  search(artist: string, album: string): Promise<MbCandidate[]>;
  release(mbid: string): Promise<MbCandidate>;
  byToc(query: string): Promise<MbCandidate[]>;
  cover(mbid: string): Promise<CoverDownload>;
}

/** When the next request may start: at least MIN_GAP_MS after the previous one. */
export function nextAllowedAt(lastStartedAt: number | null, now: number): number {
  return lastStartedAt === null ? now : Math.max(now, lastStartedAt + MIN_GAP_MS);
}

function retryDelay(res: MbResponse): number {
  const secs = Number(res.headers.get("retry-after"));
  return Number.isFinite(secs) && secs > 0 ? Math.min(secs * 1000, 30_000) : RETRY_WAIT_MS;
}

export function createMusicBrainzClient(http: MbHttp, clock: MbClock): MusicBrainzClient {
  let lastStartedAt: number | null = null;
  let chain: Promise<unknown> = Promise.resolve();

  function gated<T>(run: () => Promise<T>): Promise<T> {
    const next = chain.then(run);
    chain = next.catch(() => undefined);
    return next;
  }

  /** One paced GET; a busy server (503, 429) gets a couple of patient retries. */
  async function paced(url: string): Promise<MbResponse> {
    for (let attempt = 0; ; attempt++) {
      const at = nextAllowedAt(lastStartedAt, clock.now());
      const wait = at - clock.now();
      if (wait > 0) await clock.sleep(wait);
      lastStartedAt = clock.now();
      const res = await http.get(url);
      if ((res.status !== 503 && res.status !== 429) || attempt >= RETRIES) return res;
      await clock.sleep(retryDelay(res));
    }
  }

  async function getJson(url: string, emptyOn: number[] = []): Promise<unknown> {
    const res = await paced(url);
    if (emptyOn.includes(res.status)) return {};
    if (res.status === 503 || res.status === 429) throw new Error("MusicBrainz está ocupado. Inténtalo de nuevo en unos segundos.");
    if (res.status < 200 || res.status >= 300) throw new Error(`MusicBrainz respondió ${res.status}.`);
    return res.json();
  }

  async function coverAt(mbid: string, size: CoverSize): Promise<CoverDownload | null> {
    const res = await paced(coverUrl(mbid, size));
    if (res.status === 404) return null;
    if (res.status < 200 || res.status >= 300) throw new Error(`Cover Art Archive respondió ${res.status}.`);
    const length = Number(res.headers.get("content-length"));
    if (Number.isFinite(length) && length > MAX_COVER_BYTES) throw new Error("La portada supera el máximo de 12 MB.");
    const bytes = await res.arrayBuffer();
    if (bytes.byteLength > MAX_COVER_BYTES) throw new Error("La portada supera el máximo de 12 MB.");
    const mime = sniffImage(bytes);
    if (!mime) throw new Error("Lo descargado no es una imagen JPEG ni PNG.");
    return { bytes, mime };
  }

  return {
    search: (artist, album) =>
      gated(async () => {
        const strict = buildSearchUrl(artist, album);
        if (!strict) return [];
        const found = mapReleaseList(await getJson(strict));
        if (found.length > 0) return found;
        const loose = buildSearchUrl(artist, album, true);
        return loose ? mapReleaseList(await getJson(loose)) : [];
      }),
    release: (mbid) =>
      gated(async () => {
        const mapped = mapRelease(await getJson(buildReleaseUrl(mbid)));
        if (!mapped) throw new Error("MusicBrainz devolvió una respuesta sin datos del lanzamiento.");
        return mapped;
      }),
    // A rejected TOC or no match means "nothing found", not an outage: the screen moves on to text search.
    byToc: (query) => gated(async () => mapReleaseList(await getJson(buildTocUrl(query), [400, 404]))),
    cover: (mbid) =>
      gated(async () => {
        if (!isMbid(mbid)) throw new Error("Identificador de MusicBrainz inválido.");
        const found = (await coverAt(mbid, 1200)) ?? (await coverAt(mbid, 500));
        if (!found) throw new Error("Este lanzamiento no tiene portada en Cover Art Archive.");
        return found;
      }),
  };
}

/** The real pieces for the app; tests inject their own. */
export const browserHttp: MbHttp = { get: (url) => fetch(url) };
export const browserClock: MbClock = { now: () => Date.now(), sleep: (ms) => new Promise((r) => setTimeout(r, ms)) };

let shared: MusicBrainzClient | null = null;

/** One client for the whole app, so the pace holds across the rip screen and the editor. */
export function sharedMusicBrainzClient(): MusicBrainzClient {
  shared ??= createMusicBrainzClient(browserHttp, browserClock);
  return shared;
}
