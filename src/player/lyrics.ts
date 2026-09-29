// Lyrics resolution chain: embedded tags, local cache, LRCLIB.
//
// The chain is written against small interfaces (Backend, Http, Clock) so the
// policy can be unit-tested without Tauri or network. See ADR-0006: only
// artist, title, album and duration ever leave the machine, and only when the
// LRCLIB provider is enabled. Musixmatch is not implemented in v1 (rejected as
// a default provider; it would require the user's own key, a linked credit and
// a third-party tracking pixel).

import type { EmbeddedLyrics, Track } from "./types.ts";

/** "error" means the provider could not be reached; it is not a real miss. */
export type LyricsSource = "embedded" | "cache" | "lrclib" | "none" | "error";

export interface LyricsResult {
  source: LyricsSource;
  /** LRC text when synced lyrics exist, otherwise null. */
  synced: string | null;
  plain: string | null;
  /** Set when the provider answered and really has nothing for this track. */
  notFound?: boolean;
  /** Human-readable reason when source is "error" (network, CORS, 5xx, rate limit). */
  error?: string;
}

export interface CacheEntry {
  at: number;
  source: LyricsSource;
  synced: string | null;
  plain: string | null;
  notFound: boolean;
  /** Validity in ms from `at`; absent means CACHE_TTL_MS. Transport failures use ERROR_TTL_MS. */
  ttl?: number;
  error?: string;
}

export const CACHE_TTL_MS = 7 * 24 * 3600 * 1000;
/** A transport failure is remembered only briefly so the next play retries on its own. */
export const ERROR_TTL_MS = 10 * 60 * 1000;
export const LRCLIB_BASE = "https://lrclib.net";
export const LRCLIB_CLIENT = "Rayao/0.1.0 (https://github.com/kakas/rayao)";
export const MIN_INTERVAL_MS = 300;

export function cacheKey(t: Pick<Track, "artist" | "title" | "album" | "durationSeconds">): string {
  const norm = (s: string) => s.trim().toLowerCase();
  return [norm(t.artist), norm(t.title), norm(t.album), String(Math.round(t.durationSeconds))].join("|");
}

export function parseCacheEntry(raw: string | null, now: number): CacheEntry | null {
  if (!raw) return null;
  try {
    const e = JSON.parse(raw) as Partial<CacheEntry>;
    if (typeof e.at !== "number" || typeof e.source !== "string") return null;
    const ttl = typeof e.ttl === "number" && e.ttl > 0 ? e.ttl : CACHE_TTL_MS;
    if (now - e.at > ttl) return null;
    return {
      at: e.at,
      source: e.source as LyricsSource,
      synced: typeof e.synced === "string" ? e.synced : null,
      plain: typeof e.plain === "string" ? e.plain : null,
      notFound: Boolean(e.notFound),
      ttl,
      error: typeof e.error === "string" ? e.error : undefined,
    };
  } catch {
    return null;
  }
}

/**
 * How long to wait before the next LRCLIB request, from the response we just got
 * and the time of the previous request. Honors `Retry-After` (seconds or HTTP
 * date) on 429 and keeps at least MIN_INTERVAL_MS between calls.
 */
export function nextDelayMs(input: { status: number; retryAfter: string | null; lastRequestAt: number | null; now: number }): number {
  let delay = 0;
  if (input.lastRequestAt !== null) {
    delay = Math.max(0, MIN_INTERVAL_MS - (input.now - input.lastRequestAt));
  }
  if (input.status === 429 || input.status === 503) {
    let wait = 5000;
    if (input.retryAfter) {
      const secs = Number(input.retryAfter);
      if (Number.isFinite(secs) && secs >= 0) wait = secs * 1000;
      else {
        const at = Date.parse(input.retryAfter);
        if (Number.isFinite(at)) wait = Math.max(0, at - input.now);
      }
    }
    delay = Math.max(delay, wait);
  }
  return delay;
}

export interface LrclibHit {
  id: number;
  trackName: string;
  artistName: string;
  albumName: string;
  duration: number;
  instrumental: boolean;
  plainLyrics: string | null;
  syncedLyrics: string | null;
}

/** Picks the best search hit for a track: same duration within 2 s, prefer synced. */
export function pickSearchHit(hits: LrclibHit[], t: Pick<Track, "durationSeconds">): LrclibHit | null {
  const close = hits.filter((h) => Math.abs(h.duration - t.durationSeconds) <= 2);
  const pool = close.length > 0 ? close : hits;
  if (pool.length === 0) return null;
  return pool.find((h) => h.syncedLyrics) ?? pool.find((h) => h.plainLyrics) ?? null;
}

export function lrclibGetUrl(t: Pick<Track, "artist" | "title" | "album" | "durationSeconds">): string {
  const q = new URLSearchParams({
    artist_name: t.artist,
    track_name: t.title,
    album_name: t.album,
    duration: String(Math.round(t.durationSeconds)),
  });
  return `${LRCLIB_BASE}/api/get?${q.toString()}`;
}

export function lrclibSearchUrl(t: Pick<Track, "artist" | "title">): string {
  const q = new URLSearchParams({ q: `${t.artist} ${t.title}`.trim() });
  return `${LRCLIB_BASE}/api/search?${q.toString()}`;
}

export interface Backend {
  embedded(path: string): Promise<EmbeddedLyrics | null>;
  cacheGet(key: string): Promise<string | null>;
  cacheSet(key: string, value: string): Promise<void>;
}

export interface HttpResponse {
  status: number;
  headers: { get(name: string): string | null };
  json(): Promise<unknown>;
}

export interface Http {
  get(url: string): Promise<HttpResponse>;
}

export interface Clock {
  now(): number;
  sleep(ms: number): Promise<void>;
}

export class LyricsResolver {
  private lastRequestAt: number | null = null;
  private backend: Backend;
  private http: Http;
  private clock: Clock;
  private options: { useLrclib: boolean };

  // No parameter properties: Node runs the tests in strip-only mode.
  constructor(backend: Backend, http: Http, clock: Clock, options: { useLrclib: boolean }) {
    this.backend = backend;
    this.http = http;
    this.clock = clock;
    this.options = options;
  }

  setUseLrclib(value: boolean) {
    this.options.useLrclib = value;
  }

  /** Resolves lyrics for a track. `force` skips the cache (the "search again" button). */
  async resolve(track: Track, force = false): Promise<LyricsResult> {
    const embedded = await this.backend.embedded(track.path).catch(() => null);
    if (embedded && (embedded.synced || embedded.plain)) {
      return { source: "embedded", synced: embedded.synced, plain: embedded.plain };
    }
    const key = cacheKey(track);
    if (!force) {
      const cached = parseCacheEntry(await this.backend.cacheGet(key).catch(() => null), this.clock.now());
      if (cached) {
        if (cached.source === "error") return { source: "error", synced: null, plain: null, error: cached.error ?? "" };
        if (cached.notFound) return { source: "none", synced: null, plain: null, notFound: true };
        return { source: "cache", synced: cached.synced, plain: cached.plain };
      }
    }
    if (!this.options.useLrclib) return { source: "none", synced: null, plain: null };
    const outcome = await this.fetchLrclib(track);
    if (outcome.kind === "transport") {
      // Not a miss: remember it only briefly so the next play retries by itself.
      const entry: CacheEntry = {
        at: this.clock.now(),
        source: "error",
        synced: null,
        plain: null,
        notFound: false,
        ttl: ERROR_TTL_MS,
        error: outcome.error,
      };
      await this.backend.cacheSet(key, JSON.stringify(entry)).catch(() => undefined);
      return { source: "error", synced: null, plain: null, error: outcome.error };
    }
    const hit = outcome.hit;
    const entry: CacheEntry = {
      at: this.clock.now(),
      source: "lrclib",
      synced: hit?.syncedLyrics ?? null,
      plain: hit?.plainLyrics ?? null,
      notFound: !hit,
    };
    await this.backend.cacheSet(key, JSON.stringify(entry)).catch(() => undefined);
    if (!hit) return { source: "none", synced: null, plain: null, notFound: true };
    return { source: "lrclib", synced: entry.synced, plain: entry.plain };
  }

  private async throttle(status: number, retryAfter: string | null) {
    const delay = nextDelayMs({ status, retryAfter, lastRequestAt: this.lastRequestAt, now: this.clock.now() });
    if (delay > 0) await this.clock.sleep(delay);
  }

  /**
   * One LRCLIB request with the throttling policy. A thrown fetch (offline, DNS,
   * CORS), a 5xx or a rate limit that persists after one wait are transport
   * failures; any other status (200, 404...) is a real answer.
   */
  private async request(url: string): Promise<RequestOutcome> {
    await this.throttle(0, null);
    this.lastRequestAt = this.clock.now();
    let res: HttpResponse;
    try {
      res = await this.http.get(url);
    } catch (err) {
      return { kind: "transport", error: "No se pudo conectar con LRCLIB: " + describe(err) };
    }
    if (res.status === 429 || res.status === 503) {
      await this.throttle(res.status, res.headers.get("Retry-After"));
      this.lastRequestAt = this.clock.now();
      try {
        res = await this.http.get(url);
      } catch (err) {
        return { kind: "transport", error: "No se pudo conectar con LRCLIB: " + describe(err) };
      }
      if (res.status === 429) return { kind: "transport", error: "LRCLIB pidió esperar (límite de peticiones)." };
    }
    if (res.status >= 500) return { kind: "transport", error: "LRCLIB respondió con error " + res.status + "." };
    return { kind: "ok", res };
  }

  private async fetchLrclib(track: Track): Promise<LookupOutcome> {
    const exact = await this.request(lrclibGetUrl(track));
    if (exact.kind === "transport") return exact;
    if (exact.res.status === 200) {
      const hit = (await exact.res.json().catch(() => null)) as LrclibHit | null;
      if (hit && (hit.syncedLyrics || hit.plainLyrics)) return { kind: "ok", hit };
    }
    const search = await this.request(lrclibSearchUrl(track));
    if (search.kind === "transport") return search;
    if (search.res.status !== 200) return { kind: "ok", hit: null };
    const hits = (await search.res.json().catch(() => [])) as LrclibHit[];
    return { kind: "ok", hit: Array.isArray(hits) ? pickSearchHit(hits, track) : null };
  }
}

type RequestOutcome = { kind: "ok"; res: HttpResponse } | { kind: "transport"; error: string };
type LookupOutcome = { kind: "ok"; hit: LrclibHit | null } | { kind: "transport"; error: string };

function describe(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}


/** Browser fetch wrapper with the client header LRCLIB asks for. */
export const browserHttp: Http = {
  async get(url: string) {
    const res = await fetch(url, { headers: { "Lrclib-Client": LRCLIB_CLIENT, Accept: "application/json" } });
    return { status: res.status, headers: res.headers, json: () => res.json() };
  },
};

export const realClock: Clock = {
  now: () => Date.now(),
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
};
