// LRC parser and cursor. Pure functions; no DOM.
//
// Supports the common dialect: several time tags per line ("[00:12.34][01:02.00]
// text"), metadata tags ("[ar:...]", "[ti:...]", "[offset:+300]") and either
// centiseconds or milliseconds after the dot.

export interface LrcLine {
  /** Seconds from the start of the track, offset already applied. */
  time: number;
  text: string;
}

export interface LrcDocument {
  lines: LrcLine[];
  meta: Record<string, string>;
  /** True when at least one line carries a time tag. */
  synced: boolean;
}

const TIME_TAG = /\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g;
const META_TAG = /^\[([a-zA-Z_]+):(.*)\]$/;

export function parseLrc(source: string): LrcDocument {
  const meta: Record<string, string> = {};
  const lines: LrcLine[] = [];
  let offsetMs = 0;
  for (const raw of source.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const m = META_TAG.exec(line);
    if (m && !/^\d/.test(m[1])) {
      const key = m[1].toLowerCase();
      const value = m[2].trim();
      meta[key] = value;
      if (key === "offset") {
        const n = Number(value);
        if (Number.isFinite(n)) offsetMs = n;
      }
      continue;
    }
    const times: number[] = [];
    let text = line;
    let match: RegExpExecArray | null;
    TIME_TAG.lastIndex = 0;
    while ((match = TIME_TAG.exec(line)) !== null) {
      const minutes = Number(match[1]);
      const seconds = Number(match[2]);
      const fracRaw = match[3] ?? "0";
      const frac = Number(fracRaw) / Math.pow(10, fracRaw.length);
      times.push(minutes * 60 + seconds + frac);
    }
    if (times.length > 0) {
      text = line.replace(TIME_TAG, "").trim();
      for (const t of times) lines.push({ time: t, text });
    } else {
      lines.push({ time: -1, text });
    }
  }
  const synced = lines.some((l) => l.time >= 0);
  // [offset:] convention (LRCLIB, MiniLyrics, Lyrics Show, lrc-kit): a positive
  // offset makes the lyrics appear earlier, so the effective time is tag - offset.
  const out = synced
    ? lines
        .filter((l) => l.time >= 0)
        .map((l) => ({ time: Math.max(0, l.time - offsetMs / 1000), text: l.text }))
        .sort((a, b) => a.time - b.time)
    : lines;
  return { lines: out, meta, synced };
}

/**
 * Index of the line that should be highlighted at `seconds`: the last line whose
 * time is at or before the position. -1 before the first line or for unsynced text.
 */
/**
 * The scrollTop that centers a line in its list. Computed by hand because
 * scrollIntoView also moves every ancestor that can scroll, the page included.
 */
export function centeredScrollTop(lineTop: number, lineHeight: number, viewHeight: number, contentHeight: number): number {
  const top = lineTop + lineHeight / 2 - viewHeight / 2;
  return Math.max(0, Math.min(top, Math.max(0, contentHeight - viewHeight)));
}

export function activeLineIndex(lines: LrcLine[], seconds: number): number {
  // NaN compares false against every time, so it falls out as -1 without a guard.
  let lo = 0;
  let hi = lines.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const t = lines[mid].time;
    if (t < 0) return -1;
    if (t <= seconds) {
      found = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return found;
}

/** Serializes back to LRC (used when saving a downloaded lyric next to the track). */
export function formatLrc(doc: LrcDocument): string {
  const head = Object.entries(doc.meta)
    .filter(([k]) => k !== "offset")
    .map(([k, v]) => `[${k}:${v}]`);
  const body = doc.lines.map((l) => {
    if (l.time < 0) return l.text;
    const m = Math.floor(l.time / 60);
    const s = l.time - m * 60;
    const ss = s.toFixed(2).padStart(5, "0");
    return `[${String(m).padStart(2, "0")}:${ss}]${l.text}`;
  });
  return [...head, ...body].join("\n");
}
