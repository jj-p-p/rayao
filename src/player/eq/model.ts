// Equalizer profiles: the 10-band Winamp model that Webamp implements, plus
// conversion from and to Equalizer APO / Peace configuration files.
//
// Everything here is pure and unit-tested (src/player/eq/eq.test.ts). The APO
// import evaluates the real magnitude response of every filter (Audio EQ
// Cookbook biquads) at the ten Winamp band centres, so a parametric profile is
// approximated as honestly as ten fixed points allow, and the report says how
// far the approximation strays.

export const EQ_BANDS = [60, 170, 310, 600, 1000, 3000, 6000, 12000, 14000, 16000] as const;
export type EqBand = (typeof EQ_BANDS)[number];

export const EQ_MIN_DB = -12;
export const EQ_MAX_DB = 12;

export type EqSource = "manual" | "peace" | "apo";

export interface EqProfile {
  name: string;
  /** dB, -12..12 */
  preamp: number;
  /** dB per band in EQ_BANDS order, -12..12 */
  bands: number[];
  source?: EqSource;
}

export interface EqProfiles {
  /** albumId -> profile */
  byAlbum: Record<string, EqProfile>;
  /** user-saved presets by name */
  presets: Record<string, EqProfile>;
  /** profile used when an album has none and the fallback setting says "global" */
  global: EqProfile | null;
}

export const EMPTY_PROFILES: EqProfiles = { byAlbum: {}, presets: {}, global: null };

const round1 = (x: number) => Math.round(x * 10) / 10;

export function clampDb(x: unknown): number {
  const n = typeof x === "number" ? x : Number(x);
  if (!Number.isFinite(n)) return 0;
  return round1(Math.min(EQ_MAX_DB, Math.max(EQ_MIN_DB, n)));
}

/** Normalizes any shape into a valid profile: ten finite bands in range, finite preamp. */
export function clampProfile(p: Partial<EqProfile> | null | undefined, fallbackName = "Perfil"): EqProfile {
  const bands: number[] = [];
  for (let i = 0; i < EQ_BANDS.length; i++) bands.push(clampDb(p?.bands?.[i]));
  const name = typeof p?.name === "string" && p.name.trim() !== "" ? p.name.trim() : fallbackName;
  const out: EqProfile = { name, preamp: clampDb(p?.preamp), bands };
  if (p?.source === "manual" || p?.source === "peace" || p?.source === "apo") out.source = p.source;
  return out;
}

export function flatProfile(name = "Plano"): EqProfile {
  return { name, preamp: 0, bands: EQ_BANDS.map(() => 0), source: "manual" };
}

export function isFlat(p: EqProfile): boolean {
  return p.preamp === 0 && p.bands.every((b) => b === 0);
}

export function sameProfile(a: EqProfile, b: EqProfile): boolean {
  return a.preamp === b.preamp && a.bands.length === b.bands.length && a.bands.every((v, i) => v === b.bands[i]);
}

// ---------------------------------------------------------------- Winamp presets

/** Winamp EQF stores 1..64 per band; 33 is 0 dB, 64 is +12 dB, 1 is -12 dB. */
export function eqfToDb(v: number): number {
  return clampDb(((v - 1) / 63) * 24 - 12);
}

export function dbToEqf(dB: number): number {
  return Math.round(((clampDb(dB) + 12) / 24) * 63 + 1);
}

// The preset table Webamp ships (Winamp's own "Winamp EQ library file v1.1").
const PRESET_EQF: Array<[string, number[]]> = [
  ["Classical", [33, 33, 33, 33, 33, 33, 20, 20, 20, 16]],
  ["Club", [33, 33, 38, 42, 42, 42, 38, 33, 33, 33]],
  ["Dance", [48, 44, 36, 32, 32, 22, 20, 20, 32, 32]],
  ["Full Bass", [48, 48, 48, 42, 35, 25, 18, 15, 14, 14]],
  ["Full Treble", [16, 16, 16, 25, 37, 50, 58, 58, 58, 60]],
  ["Large hall", [49, 49, 42, 42, 33, 24, 24, 24, 33, 33]],
  ["Live", [24, 33, 39, 41, 42, 42, 39, 37, 37, 36]],
  ["Party", [44, 44, 33, 33, 33, 33, 33, 33, 44, 44]],
  ["Pop", [29, 40, 44, 45, 41, 30, 28, 28, 29, 29]],
  ["Reggae", [33, 33, 31, 22, 33, 43, 43, 33, 33, 33]],
  ["Rock", [45, 40, 23, 19, 26, 39, 47, 50, 50, 50]],
  ["Ska", [28, 24, 25, 31, 39, 42, 47, 48, 50, 48]],
  ["Soft", [40, 35, 30, 28, 30, 39, 46, 48, 50, 52]],
  ["Soft Rock", [39, 39, 36, 31, 25, 23, 26, 31, 37, 47]],
  ["Techno", [45, 42, 33, 23, 24, 33, 45, 48, 48, 47]],
];

export const WINAMP_PRESETS: EqProfile[] = PRESET_EQF.map(([name, eqf]) => ({
  name,
  preamp: 0,
  bands: eqf.map(eqfToDb),
  source: "manual",
}));

// ---------------------------------------------------------------- Equalizer APO / Peace

export type ApoFilterType = "PK" | "LS" | "HS" | "LP" | "HP" | "BP" | "NO" | "AP";

export interface ApoFilter {
  index: number | null;
  on: boolean;
  type: ApoFilterType;
  fc: number;
  gain: number;
  /** null = APO default for the type */
  q: number | null;
  raw: string;
}

export interface ApoConfig {
  preamp: number;
  filters: ApoFilter[];
  /** [frequency, gain] pairs from a GraphicEQ: line, or null */
  graphicEq: Array<[number, number]> | null;
  /** lines the importer understood but cannot represent, or did not understand */
  ignored: string[];
}

const TYPE_ALIASES: Record<string, ApoFilterType> = {
  PK: "PK",
  PEQ: "PK",
  MODAL: "PK",
  LS: "LS",
  LSC: "LS",
  LSQ: "LS",
  HS: "HS",
  HSC: "HS",
  HSQ: "HS",
  LP: "LP",
  LPQ: "LP",
  HP: "HP",
  HPQ: "HP",
  BP: "BP",
  NO: "NO",
  AP: "AP",
};

const num = (s: string) => Number(s.replace(",", "."));

const PREAMP_RE = /^preamp\s*:\s*([-+]?\d+(?:[.,]\d+)?)\s*(?:db)?\s*$/i;
const FILTER_RE =
  /^filter\s*(\d*)\s*:\s*(on|off)\s+([a-z]+)(?:\s+fc\s+([-+]?\d+(?:[.,]\d+)?)\s*(k?)hz)?(?:\s+gain\s+([-+]?\d+(?:[.,]\d+)?)\s*db)?(?:\s+q\s+(\d+(?:[.,]\d+)?))?(?:\s+bw\s+oct\s+(\d+(?:[.,]\d+)?))?\s*$/i;
const GRAPHIC_RE = /^graphiceq\s*:\s*(.+)$/i;

/** Parses an Equalizer APO config.txt (also what Peace exports). Never throws. */
export function parseApoConfig(text: string): ApoConfig {
  const out: ApoConfig = { preamp: 0, filters: [], graphicEq: null, ignored: [] };
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line === "" || line.startsWith("#")) continue;
    let m = PREAMP_RE.exec(line);
    if (m) {
      out.preamp = num(m[1]);
      continue;
    }
    m = FILTER_RE.exec(line);
    if (m) {
      const type = TYPE_ALIASES[m[3].toUpperCase()];
      if (!type) {
        out.ignored.push(line);
        continue;
      }
      const fc = m[4] !== undefined ? num(m[4]) * (m[5] ? 1000 : 1) : NaN;
      if (!Number.isFinite(fc) || fc <= 0) {
        out.ignored.push(line);
        continue;
      }
      let q: number | null = m[7] !== undefined ? num(m[7]) : null;
      if (q === null && m[8] !== undefined) q = bandwidthToQ(num(m[8]));
      out.filters.push({
        index: m[1] ? Number(m[1]) : null,
        on: m[2].toUpperCase() === "ON",
        type,
        fc,
        gain: m[6] !== undefined ? num(m[6]) : 0,
        q,
        raw: line,
      });
      continue;
    }
    m = GRAPHIC_RE.exec(line);
    if (m) {
      const pairs: Array<[number, number]> = [];
      for (const part of m[1].split(";")) {
        const t = part.trim().split(/\s+/);
        if (t.length < 2) continue;
        const f = num(t[0]);
        const g = num(t[1]);
        if (Number.isFinite(f) && Number.isFinite(g) && f > 0) pairs.push([f, g]);
      }
      pairs.sort((a, b) => a[0] - b[0]);
      out.graphicEq = pairs.length > 0 ? pairs : null;
      continue;
    }
    out.ignored.push(line);
  }
  return out;
}

/** Octave bandwidth to Q, as APO does for `BW Oct`. */
export function bandwidthToQ(octaves: number): number {
  const p = Math.pow(2, octaves);
  return Math.sqrt(p) / (p - 1);
}

// ---- magnitude response (Audio EQ Cookbook, sample rate 48 kHz)

const FS = 48000;

interface Biquad {
  b0: number;
  b1: number;
  b2: number;
  a0: number;
  a1: number;
  a2: number;
}

function defaultQ(type: ApoFilterType): number {
  return type === "PK" || type === "BP" || type === "NO" || type === "AP" ? 1.41 : 0.7071;
}

export function biquadFor(f: ApoFilter): Biquad {
  const A = Math.pow(10, f.gain / 40);
  const w0 = (2 * Math.PI * Math.min(f.fc, FS / 2 - 1)) / FS;
  const cos = Math.cos(w0);
  const sin = Math.sin(w0);
  const q = f.q ?? defaultQ(f.type);
  const alpha = sin / (2 * q);
  switch (f.type) {
    case "PK":
      return { b0: 1 + alpha * A, b1: -2 * cos, b2: 1 - alpha * A, a0: 1 + alpha / A, a1: -2 * cos, a2: 1 - alpha / A };
    case "LS": {
      const s = 2 * Math.sqrt(A) * alpha;
      return {
        b0: A * (A + 1 - (A - 1) * cos + s),
        b1: 2 * A * (A - 1 - (A + 1) * cos),
        b2: A * (A + 1 - (A - 1) * cos - s),
        a0: A + 1 + (A - 1) * cos + s,
        a1: -2 * (A - 1 + (A + 1) * cos),
        a2: A + 1 + (A - 1) * cos - s,
      };
    }
    case "HS": {
      const s = 2 * Math.sqrt(A) * alpha;
      return {
        b0: A * (A + 1 + (A - 1) * cos + s),
        b1: -2 * A * (A - 1 + (A + 1) * cos),
        b2: A * (A + 1 + (A - 1) * cos - s),
        a0: A + 1 - (A - 1) * cos + s,
        a1: 2 * (A - 1 - (A + 1) * cos),
        a2: A + 1 - (A - 1) * cos - s,
      };
    }
    case "LP":
      return { b0: (1 - cos) / 2, b1: 1 - cos, b2: (1 - cos) / 2, a0: 1 + alpha, a1: -2 * cos, a2: 1 - alpha };
    case "HP":
      return { b0: (1 + cos) / 2, b1: -(1 + cos), b2: (1 + cos) / 2, a0: 1 + alpha, a1: -2 * cos, a2: 1 - alpha };
    case "BP":
      return { b0: alpha, b1: 0, b2: -alpha, a0: 1 + alpha, a1: -2 * cos, a2: 1 - alpha };
    case "NO":
      return { b0: 1, b1: -2 * cos, b2: 1, a0: 1 + alpha, a1: -2 * cos, a2: 1 - alpha };
    case "AP":
      return { b0: 1 - alpha, b1: -2 * cos, b2: 1 + alpha, a0: 1 + alpha, a1: -2 * cos, a2: 1 - alpha };
  }
}

/** |H(e^jw)| in dB of one biquad at frequency f. */
export function biquadMagnitudeDb(bq: Biquad, f: number): number {
  const w = (2 * Math.PI * f) / FS;
  const c1 = Math.cos(w);
  const s1 = Math.sin(w);
  const c2 = Math.cos(2 * w);
  const s2 = Math.sin(2 * w);
  // numerator and denominator evaluated at z^-1 = e^{-jw}
  const nr = bq.b0 + bq.b1 * c1 + bq.b2 * c2;
  const ni = -(bq.b1 * s1 + bq.b2 * s2);
  const dr = bq.a0 + bq.a1 * c1 + bq.a2 * c2;
  const di = -(bq.a1 * s1 + bq.a2 * s2);
  const mag = Math.sqrt((nr * nr + ni * ni) / (dr * dr + di * di));
  return 20 * Math.log10(Math.max(mag, 1e-9));
}

/** Log-frequency linear interpolation of a GraphicEQ point list, flat beyond the ends. */
export function graphicEqDb(points: Array<[number, number]>, f: number): number {
  if (points.length === 0) return 0;
  if (f <= points[0][0]) return points[0][1];
  const last = points[points.length - 1];
  if (f >= last[0]) return last[1];
  for (let i = 1; i < points.length; i++) {
    const [f0, g0] = points[i - 1];
    const [f1, g1] = points[i];
    if (f <= f1) {
      const t = (Math.log(f) - Math.log(f0)) / (Math.log(f1) - Math.log(f0));
      return g0 + (g1 - g0) * t;
    }
  }
  return last[1];
}

/** Total response of the config (without preamp) at frequency f, in dB. */
export function responseDb(config: ApoConfig, f: number): number {
  let db = 0;
  for (const flt of config.filters) if (flt.on) db += biquadMagnitudeDb(biquadFor(flt), f);
  if (config.graphicEq) db += graphicEqDb(config.graphicEq, f);
  return db;
}

export interface ApproximationReport {
  filters: number;
  ignored: string[];
  /** largest |full response - 10-band curve| over 20 Hz..20 kHz, in dB */
  maxDeviationDb: number;
  worstFrequency: number;
  /** bands that had to be cut to the -12..12 range */
  clippedBands: number[];
}

/** 10-band curve as a graphic EQ would render it: log-linear between band centres. */
function tenBandDb(bands: number[], f: number): number {
  return graphicEqDb(
    EQ_BANDS.map((b, i) => [b, bands[i]] as [number, number]),
    f,
  );
}

export function fromApoConfig(text: string, name = "Importado de APO"): { profile: EqProfile; report: ApproximationReport } {
  const config = parseApoConfig(text);
  const rawBands = EQ_BANDS.map((f) => responseDb(config, f));
  const clippedBands: number[] = [];
  const bands = rawBands.map((v, i) => {
    const c = clampDb(v);
    if (Math.abs(c - v) > 0.05) clippedBands.push(EQ_BANDS[i]);
    return c;
  });
  let maxDeviationDb = 0;
  let worstFrequency = 20;
  for (let i = 0; i <= 120; i++) {
    const f = 20 * Math.pow(1000, i / 120); // 20 Hz .. 20 kHz
    const d = Math.abs(responseDb(config, f) - tenBandDb(bands, f));
    if (d > maxDeviationDb) {
      maxDeviationDb = d;
      worstFrequency = f;
    }
  }
  const source: EqSource = /peace/i.test(text) ? "peace" : "apo";
  return {
    profile: { name, preamp: clampDb(config.preamp), bands, source },
    report: {
      filters: config.filters.filter((f) => f.on).length,
      ignored: config.ignored,
      maxDeviationDb: round1(maxDeviationDb),
      worstFrequency: Math.round(worstFrequency),
      clippedBands,
    },
  };
}

export function describeApproximation(r: ApproximationReport): string {
  const parts: string[] = [];
  parts.push(
    r.filters === 0
      ? "El archivo no tiene filtros activos; solo se toma el preamp."
      : `${r.filters} filtro(s) evaluado(s) en las 10 bandas de Winamp.`,
  );
  if (r.maxDeviationDb <= 1) parts.push("La aproximación es casi exacta (desviación máxima de " + r.maxDeviationDb + " dB).");
  else if (r.maxDeviationDb <= 3)
    parts.push(`Desviación máxima de ${r.maxDeviationDb} dB cerca de ${r.worstFrequency} Hz: aceptable, pero no idéntica.`);
  else
    parts.push(
      `Desviación máxima de ${r.maxDeviationDb} dB cerca de ${r.worstFrequency} Hz: hay filtros estrechos o pendientes que 10 bandas no reproducen.`,
    );
  if (r.clippedBands.length > 0) parts.push("Recortado al rango de -12 a +12 dB en: " + r.clippedBands.join(", ") + " Hz.");
  if (r.ignored.length > 0) parts.push("Líneas ignoradas: " + r.ignored.length + " (" + r.ignored.slice(0, 3).join(" | ") + (r.ignored.length > 3 ? " ..." : "") + ").");
  return parts.join(" ");
}

/**
 * Exports the ten bands as an APO `GraphicEQ:` line, which APO interpolates on
 * a log scale exactly like `graphicEqDb`, so importing it back reproduces the
 * profile. (Ten overlapping PK filters would sum into a different curve.)
 */
export function toApoConfig(p: EqProfile): string {
  const points = EQ_BANDS.map((f, i) => `${f} ${fmt(p.bands[i])}`).join("; ");
  return [`# Rayao: perfil "${p.name}"`, `Preamp: ${fmt(p.preamp)} dB`, `GraphicEQ: ${points}`, ""].join("\n");
}

function fmt(x: number): string {
  return (Math.round(x * 10) / 10).toString();
}

// ---------------------------------------------------------------- profiles store helpers

export function normalizeProfiles(raw: unknown): EqProfiles {
  const out: EqProfiles = { byAlbum: {}, presets: {}, global: null };
  if (!raw || typeof raw !== "object") return out;
  const r = raw as Partial<EqProfiles>;
  if (r.byAlbum && typeof r.byAlbum === "object")
    for (const [k, v] of Object.entries(r.byAlbum)) if (k) out.byAlbum[k] = clampProfile(v, "Álbum");
  if (r.presets && typeof r.presets === "object")
    for (const [k, v] of Object.entries(r.presets)) if (k) out.presets[k] = clampProfile({ ...v, name: k }, k);
  if (r.global) out.global = clampProfile(r.global, "Global");
  return out;
}

/** Album id for a track: the album whose track list contains its path. */
export function albumIdForTrack(albums: Array<{ id: string; tracks: Array<{ path: string }> }>, path: string | null): string | null {
  if (!path) return null;
  for (const a of albums) if (a.tracks.some((t) => t.path === path)) return a.id;
  return null;
}
