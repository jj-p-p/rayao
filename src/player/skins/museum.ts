// Winamp Skin Museum client (skins.webamp.org), used only from the "Museo" tab.
//
// Everything that decides what is sent and what is shown is a pure function so
// it can be tested; the tiny client at the bottom just wires fetch and a clock
// to those functions. Conditions from the vetting (ADR-0008): at most 50
// results per query, one request in flight, 400 ms between requests, network
// errors shown and never cached, nsfw hidden unless the user asks for it.

export const MUSEUM_GRAPHQL = "https://api.webamp.org/graphql";
export const MUSEUM_CDN = "https://r2.webampskins.org";
export const MUSEUM_SITE = "https://skins.webamp.org";
export const PAGE_SIZE = 30;
export const MAX_PAGE = 50;
export const MIN_GAP_MS = 400;
export const MAX_SKIN_BYTES = 20 * 1024 * 1024;

export interface MuseumSkin {
  md5: string;
  filename: string;
  /** Name without the .wsz extension, for display. */
  name: string;
  screenshotUrl: string;
  downloadUrl: string;
  museumUrl: string;
  nsfw: boolean;
}

export interface GraphqlRequest {
  query: string;
  variables: Record<string, unknown>;
}

const SKIN_FIELDS = "md5 filename(normalize_extension: true) nsfw";

/** `search_skins`: Algolia-backed search; `first` is clamped to the vetted maximum. */
export function buildSearchQuery(text: string, first = PAGE_SIZE, offset = 0): GraphqlRequest {
  return {
    query: `query Search($query: String!, $first: Int!, $offset: Int!) { search_skins(query: $query, first: $first, offset: $offset) { ${SKIN_FIELDS} } }`,
    variables: { query: text.trim(), first: clampFirst(first), offset: Math.max(0, Math.floor(offset)) },
  };
}

/** `skins(sort: MUSEUM)`: the museum's own order (best first), for the initial browse. */
export function buildBrowseQuery(first = PAGE_SIZE, offset = 0): GraphqlRequest {
  return {
    query: `query Browse($first: Int!, $offset: Int!) { skins(first: $first, offset: $offset, sort: MUSEUM) { count nodes { ${SKIN_FIELDS} } } }`,
    variables: { first: clampFirst(first), offset: Math.max(0, Math.floor(offset)) },
  };
}

export function clampFirst(first: number): number {
  if (!Number.isFinite(first) || first < 1) return 1;
  return Math.min(MAX_PAGE, Math.floor(first));
}

export function screenshotUrl(md5: string): string {
  return `${MUSEUM_CDN}/screenshots/${md5}.png`;
}

export function downloadUrl(md5: string): string {
  return `${MUSEUM_CDN}/skins/${md5}.wsz`;
}

export function museumUrl(md5: string): string {
  return `${MUSEUM_SITE}/skin/${md5}`;
}

export function isMd5(s: unknown): s is string {
  return typeof s === "string" && /^[0-9a-f]{32}$/i.test(s);
}

interface RawSkin {
  md5?: unknown;
  filename?: unknown;
  nsfw?: unknown;
}

/** Turns one GraphQL node into a MuseumSkin; null when the node is unusable. */
export function mapSkin(raw: unknown): MuseumSkin | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as RawSkin;
  if (!isMd5(r.md5)) return null;
  const md5 = r.md5.toLowerCase();
  const filename = typeof r.filename === "string" && r.filename.trim() ? r.filename.trim() : `${md5}.wsz`;
  return {
    md5,
    filename,
    name: filename.replace(/\.(wsz|zip)$/i, ""),
    screenshotUrl: screenshotUrl(md5),
    downloadUrl: downloadUrl(md5),
    museumUrl: museumUrl(md5),
    nsfw: r.nsfw === true,
  };
}

/** Extracts the skin list from either query's response shape. */
export function mapResponse(json: unknown): { skins: MuseumSkin[]; count: number | null } {
  const data = (json as { data?: Record<string, unknown> } | null)?.data;
  if (!data) return { skins: [], count: null };
  const errors = (json as { errors?: { message?: string }[] }).errors;
  if (errors && errors.length > 0) throw new Error(errors.map((e) => e.message ?? "error").join("; "));
  let nodes: unknown[] = [];
  let count: number | null = null;
  if (Array.isArray(data.search_skins)) nodes = data.search_skins;
  else if (data.skins && typeof data.skins === "object") {
    const s = data.skins as { nodes?: unknown[]; count?: unknown };
    nodes = Array.isArray(s.nodes) ? s.nodes : [];
    count = typeof s.count === "number" ? s.count : null;
  }
  const seen = new Set<string>();
  const skins: MuseumSkin[] = [];
  for (const n of nodes) {
    const m = mapSkin(n);
    if (m && !seen.has(m.md5)) {
      seen.add(m.md5);
      skins.push(m);
    }
  }
  return { skins, count };
}

export function filterNsfw(skins: MuseumSkin[], showNsfw: boolean): MuseumSkin[] {
  return showNsfw ? skins : skins.filter((s) => !s.nsfw);
}

/** When the next request may start: at least MIN_GAP_MS after the previous one. */
export function nextAllowedAt(lastStartedAt: number | null, now: number): number {
  if (lastStartedAt === null) return now;
  return Math.max(now, lastStartedAt + MIN_GAP_MS);
}

/** A download is refused before it is stored if the CDN announces more than the limit. */
export function acceptableSize(contentLength: string | null): boolean {
  if (contentLength === null || contentLength === "") return true; // unknown: checked after download
  const n = Number(contentLength);
  return Number.isFinite(n) && n > 0 && n <= MAX_SKIN_BYTES;
}

/** Header values must be ASCII; names are percent-encoded and decoded by the shell. */
export function encodeHeaderValue(value: string): string {
  return encodeURIComponent(value);
}

/** Human-readable size for the installed list. */
export function formatSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "0 KB";
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface MuseumClient {
  search(text: string, offset?: number): Promise<{ skins: MuseumSkin[]; count: number | null }>;
  browse(offset?: number): Promise<{ skins: MuseumSkin[]; count: number | null }>;
  download(skin: MuseumSkin, onProgress?: (received: number, total: number | null) => void): Promise<ArrayBuffer>;
}

/**
 * Serializes requests: one in flight, MIN_GAP_MS between starts. A call made
 * while another is running waits for it (it does not cancel it).
 */
export function createMuseumClient(fetchImpl: FetchLike, now: () => number = () => Date.now(), sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms))): MuseumClient {
  let lastStartedAt: number | null = null;
  let chain: Promise<unknown> = Promise.resolve();

  function gated<T>(run: () => Promise<T>): Promise<T> {
    const next = chain.then(async () => {
      const at = nextAllowedAt(lastStartedAt, now());
      const wait = at - now();
      if (wait > 0) await sleep(wait);
      lastStartedAt = now();
      return run();
    });
    chain = next.catch(() => undefined);
    return next;
  }

  async function graphql(req: GraphqlRequest) {
    const res = await fetchImpl(MUSEUM_GRAPHQL, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(req),
    });
    if (!res.ok) throw new Error(`El museo respondió ${res.status}`);
    return mapResponse(await res.json());
  }

  return {
    search: (text, offset = 0) => gated(() => graphql(buildSearchQuery(text, PAGE_SIZE, offset))),
    browse: (offset = 0) => gated(() => graphql(buildBrowseQuery(PAGE_SIZE, offset))),
    download: (skin, onProgress) =>
      gated(async () => {
        const res = await fetchImpl(skin.downloadUrl);
        if (!res.ok) throw new Error(`Descarga rechazada (${res.status})`);
        const length = res.headers.get("content-length");
        if (!acceptableSize(length)) throw new Error("La skin supera el máximo de 20 MB.");
        const total = length ? Number(length) : null;
        if (!res.body) {
          const buf = await res.arrayBuffer();
          if (buf.byteLength > MAX_SKIN_BYTES) throw new Error("La skin supera el máximo de 20 MB.");
          return buf;
        }
        const reader = res.body.getReader();
        const chunks: Uint8Array[] = [];
        let received = 0;
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value) {
            received += value.byteLength;
            if (received > MAX_SKIN_BYTES) {
              await reader.cancel();
              throw new Error("La skin supera el máximo de 20 MB.");
            }
            chunks.push(value);
            onProgress?.(received, total);
          }
        }
        const out = new Uint8Array(received);
        let o = 0;
        for (const c of chunks) {
          out.set(c, o);
          o += c.byteLength;
        }
        return out.buffer;
      }),
  };
}
