// User preferences. Everything the engine accepts is exposed here so the
// Settings drawer can drive it; the defaults are what we recommend for a
// scratched disc: secure mode, low speed, auto-repair on.

export type ReadMode = 0 | 1 | 2;

export interface Settings {
  version: 1;
  outDir: string;
  /** One FLAC per track. Older files may say "image": see VALIDATORS (ADR-0014). */
  style: "tracks";
  mode: ReadMode;
  speed: number; // 0 = max
  testAndCopy: boolean;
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
  accent: string;
  theme: "dark" | "light";
  compactTracks: boolean;
  showAdvancedStats: boolean;
  /** Reproductor (Fase 5). */
  uiMode: UiMode;
  /** Only decides a first run; afterwards the saved window layout says it (ADR-0011). */
  milkdropOnStart: boolean;
  useLrclib: boolean;
  webampScale: 1 | 1.5 | 2;
  /** The installed skin in use, applied again when the player mounts; null = Webamp's classic skin. */
  defaultSkin: string | null;
  /** Playback volume, 0..100. */
  volume: number;
  /** Album without EQ profile: apply the global profile or leave the EQ as it is. */
  eqFallback: "global" | "leave";
  /** Rayao's own queue, next to Winamp's playlist: off unless asked for. */
  showQueuePane: boolean;
  showNowPlaying: boolean;
  showLyrics: boolean;
}

export type UiMode = "rip" | "listen";

export const DEFAULT_SETTINGS: Settings = {
  version: 1,
  outDir: "",
  style: "tracks",
  mode: 1,
  speed: 8,
  testAndCopy: false,
  autoRepair: true,
  submitToCtdb: true,
  eject: false,
  folderTemplate: "%artist%\\[%year% - ]%album%[ '('disc %discnumberandname%')'][ '('%unique%')']\\%artist% - %album%",
  trackTemplate: "%tracknumber%. %title%",
  flacLevel: 5,
  embedCover: true,
  saveCoverFile: true,
  embedLog: true,
  writeLog: true,
  accent: "#ff5c35",
  theme: "dark",
  compactTracks: false,
  showAdvancedStats: false,
  uiMode: "rip",
  milkdropOnStart: false,
  useLrclib: false,
  webampScale: 1,
  defaultSkin: null,
  volume: 75,
  eqFallback: "leave",
  showQueuePane: false,
  showNowPlaying: true,
  showLyrics: true,
};

export const SPEED_PRESETS: { value: number; label: string; hint: string }[] = [
  { value: 4, label: "4x", hint: "Mínima. Para discos partidos o muy rayados." },
  { value: 8, label: "8x", hint: "Lenta y tranquila. Recomendada." },
  { value: 16, label: "16x", hint: "Normal." },
  { value: 24, label: "24x", hint: "Rápida." },
  { value: 0, label: "Máx", hint: "Lo que dé la lectora. Solo discos impecables." },
];

export const MODE_PRESETS: { value: ReadMode; label: string; hint: string }[] = [
  { value: 0, label: "Rápido", hint: "Una pasada, sin reintentos. Solo para verificar rápido." },
  { value: 1, label: "Seguro", hint: "Lee cada bloque dos veces y reintenta si difieren." },
  { value: 2, label: "Paranoico", hint: "Máximo nivel de reintentos. Lento pero implacable." },
];

export const TEMPLATE_VARS = [
  ["%artist%", "artista del álbum"],
  ["%album%", "título del álbum"],
  ["%year%", "año"],
  ["%genre%", "género"],
  ["%tracknumber%", "número de pista (01)"],
  ["%title%", "título de la pista"],
  ["%discnumber%", "número de disco"],
  ["%totaldiscs%", "total de discos"],
  ["%discnumberandname%", "disco N: nombre"],
  ["%label%", "sello"],
  ["%catalog%", "código de barras"],
  ["%releasedate%", "fecha de edición"],
  ["%country%", "país"],
  ["%unique%", "sufijo para no pisar carpetas"],
];

/**
 * Claves con dominio cerrado: un valor fuera de rango (archivo editado a mano,
 * versión vieja) vuelve al valor por defecto en vez de colarse en la UI.
 */
const VALIDATORS: Partial<Record<keyof Settings, (v: unknown) => boolean>> = {
  mode: (v) => v === 0 || v === 1 || v === 2,
  flacLevel: (v) => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 8,
  speed: (v) => Number.isInteger(v) && (v as number) >= 0,
  theme: (v) => v === "dark" || v === "light",
  style: (v) => v === "tracks",
  uiMode: (v) => v === "rip" || v === "listen",
  webampScale: (v) => v === 1 || v === 1.5 || v === 2,
  defaultSkin: (v) => v === null || (typeof v === "string" && v.trim() !== "" && !/[\\/]/.test(v)),
  volume: (v) => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 100,
  eqFallback: (v) => v === "global" || v === "leave",
};


export function mergeSettings(raw: unknown, musicDir: string): Settings {
  const base: Settings = { ...DEFAULT_SETTINGS, outDir: musicDir };
  if (!raw || typeof raw !== "object") return base;
  const r = raw as Partial<Settings>;
  const out: Settings = { ...base };
  for (const key of Object.keys(DEFAULT_SETTINGS) as (keyof Settings)[]) {
    const v = r[key];
    if (v === undefined) continue;
    const nullable = DEFAULT_SETTINGS[key] === null;
    if (v === null ? !nullable : nullable ? typeof v !== "string" : typeof v !== typeof DEFAULT_SETTINGS[key]) continue;
    const validate = VALIDATORS[key];
    if (validate && !validate(v)) continue;
    (out as unknown as Record<string, unknown>)[key] = v;
  }
  if (!out.outDir) out.outDir = musicDir;
  return out;
}
