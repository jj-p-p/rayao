// Where the Winamp windows go (ADR-0011). Pure: no DOM and no Webamp import, so
// every rule here runs in the tests.
//
// Two layers of position exist. The *desired* layout is what the user decided
// and the only thing persisted. The *effective* positions are that layout fitted
// to the stage of this moment, so a smaller screen never rewrites the user's
// arrangement: when the stage grows back, the windows return to where they were.

export const WINDOW_IDS = ["main", "equalizer", "playlist", "milkdrop"] as const;
export type WindowId = (typeof WINDOW_IDS)[number];

/** Everything Webamp draws grows together: a zoom on its host, not its double mode. */
export type Scale = 1 | 1.5 | 2;

export function isScale(v: unknown): v is Scale {
  return v === 1 || v === 1.5 || v === 2;
}

export interface Position {
  x: number;
  y: number;
}

export interface SavedWindow extends Position {
  open: boolean;
  shade: boolean;
  /** Extra resize segments, as Webamp stores them: [width, height]. */
  size: [number, number];
}

export interface PlayerLayout {
  version: 2;
  /** Positions and sizes are in Webamp's units; this says how large they show. */
  scale: Scale;
  windows: Record<WindowId, SavedWindow>;
}

export type Positions = Record<WindowId, Position>;

export interface StageSize {
  width: number;
  height: number;
}

// Window geometry of Winamp 2 skins, the same constants Webamp computes sizes with.
const WINDOW_WIDTH = 275;
const WINDOW_HEIGHT = 116;
const SHADE_HEIGHT = 14;
const SEGMENT_WIDTH = 25;
const SEGMENT_HEIGHT = 29;
const STAGE_PAD = 12;
/** Largest resize a saved file may ask for; far beyond any real screen. */
const MAX_SEGMENTS = 400;
const MAX_COORDINATE = 100_000;

/** A window's size in Webamp's own units, the ones positions are stored in. */
function windowSize(w: Pick<SavedWindow, "shade" | "size">): StageSize {
  return {
    width: WINDOW_WIDTH + w.size[0] * SEGMENT_WIDTH,
    height: w.shade ? SHADE_HEIGHT : WINDOW_HEIGHT + w.size[1] * SEGMENT_HEIGHT,
  };
}

/** What a window measures on screen. */
export function windowPixelSize(_id: WindowId, w: Pick<SavedWindow, "shade" | "size">, scale: Scale): StageSize {
  const size = windowSize(w);
  return { width: size.width * scale, height: size.height * scale };
}

/** The stage in Webamp's units: at 2x, 1000 px of screen hold 500. */
function inUnits(stage: StageSize, scale: Scale): StageSize {
  return { width: stage.width / scale, height: stage.height / scale };
}

/** Segments that give a window this many pixels on screen, in Webamp's steps. */
function segmentsFor(pixels: number, scale: Scale, base: number, segment: number): number {
  return Math.max(0, Math.round((pixels / scale - base) / segment));
}

/**
 * The arrangement of a first run: Winamp, equalizer and playlist in a column and
 * Milkdrop beside them. The shortest stage is 560 px tall, so at 2x the equalizer starts
 * shaded and at 1.5x and 2x the playlist starts at its smallest.
 */
export function defaultLayout(scale: Scale, milkdropOpen: boolean): PlayerLayout {
  const eqShade = scale === 2;
  const eqH = eqShade ? SHADE_HEIGHT : WINDOW_HEIGHT;
  const pad = STAGE_PAD / scale;
  const playlistHeight = scale === 1 ? 4 : 0;
  return {
    version: 2,
    scale,
    windows: {
      main: { x: pad, y: pad, open: true, shade: false, size: [0, 0] },
      equalizer: { x: pad, y: pad + WINDOW_HEIGHT, open: true, shade: eqShade, size: [0, 0] },
      playlist: { x: pad, y: pad + WINDOW_HEIGHT + eqH, open: true, shade: false, size: [0, playlistHeight] },
      milkdrop: { x: pad + WINDOW_WIDTH, y: pad, open: milkdropOpen, shade: false, size: [segmentsFor(550, scale, WINDOW_WIDTH, SEGMENT_WIDTH), segmentsFor(290, scale, WINDOW_HEIGHT, SEGMENT_HEIGHT)] },
    },
  };
}

function isCoordinate(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v) && Math.abs(v) <= MAX_COORDINATE;
}

function isSegments(v: unknown): v is number {
  return Number.isInteger(v) && (v as number) >= 0 && (v as number) <= MAX_SEGMENTS;
}

/**
 * Accepts a layout read from disk only if every window is well formed: a file
 * edited by hand or left by another version falls back to the default rather
 * than opening a window nobody can reach.
 */
export function parseLayout(raw: unknown): PlayerLayout | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as { version?: unknown; scale?: unknown; windows?: unknown };
  if ((r.version !== 1 && r.version !== 2) || !r.windows || typeof r.windows !== "object") return null;
  if (!isScale(r.scale)) return null;
  const source = r.windows as Record<string, Partial<SavedWindow> | undefined>;
  const windows = {} as Record<WindowId, SavedWindow>;
  for (const id of WINDOW_IDS) {
    const w = source[id];
    if (!w || !isCoordinate(w.x) || !isCoordinate(w.y)) return null;
    if (typeof w.open !== "boolean" || typeof w.shade !== "boolean") return null;
    if (!Array.isArray(w.size) || w.size.length !== 2 || !w.size.every(isSegments)) return null;
    windows[id] = { x: w.x, y: w.y, open: w.open, shade: w.shade, size: [w.size[0], w.size[1]] };
  }
  // Without a main window there is nothing to bring the others back from.
  if (!windows.main.open) windows.main = { ...windows.main, open: true };
  const layout: PlayerLayout = { version: 2, scale: r.scale, windows };
  return r.version === 1 ? fromVersion1(layout) : layout;
}

/**
 * The first version stored screen pixels, with Webamp's double mode: at 2x only the main
 * window and the equalizer grew. The same arrangement, as it looked, in Webamp's units.
 */
function fromVersion1(layout: PlayerLayout): PlayerLayout {
  const { scale } = layout;
  if (scale === 1) return layout;
  const windows = {} as Record<WindowId, SavedWindow>;
  for (const id of WINDOW_IDS) {
    const w = layout.windows[id];
    const grew = id === "main" || id === "equalizer";
    const size: [number, number] = grew
      ? w.size
      : [segmentsFor(WINDOW_WIDTH + w.size[0] * SEGMENT_WIDTH, scale, WINDOW_WIDTH, SEGMENT_WIDTH), segmentsFor(WINDOW_HEIGHT + w.size[1] * SEGMENT_HEIGHT, scale, WINDOW_HEIGHT, SEGMENT_HEIGHT)];
    windows[id] = { ...w, x: w.x / scale, y: w.y / scale, size };
  }
  return { ...layout, windows };
}

interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), Math.max(min, max));
}

function clampInto(position: Position, size: StageSize, stage: StageSize): Position {
  return {
    x: clamp(position.x, 0, stage.width - size.width),
    y: clamp(position.y, 0, stage.height - size.height),
  };
}

function positionsOf(layout: PlayerLayout): Positions {
  const out = {} as Positions;
  for (const id of WINDOW_IDS) out[id] = { x: layout.windows[id].x, y: layout.windows[id].y };
  return out;
}

/**
 * Effective positions for a stage. The whole group moves first, which keeps the
 * arrangement intact; only when the group is larger than the stage does each
 * window get clamped on its own. Sizes never change here.
 */
export function fitToStage(layout: PlayerLayout, screen: StageSize): Positions {
  const stage = inUnits(screen, layout.scale);
  const out = positionsOf(layout);
  let box: Box | null = null;
  for (const id of WINDOW_IDS) {
    const w = layout.windows[id];
    if (!w.open) continue;
    const size = windowSize(w);
    box = box
      ? {
          left: Math.min(box.left, w.x),
          top: Math.min(box.top, w.y),
          right: Math.max(box.right, w.x + size.width),
          bottom: Math.max(box.bottom, w.y + size.height),
        }
      : { left: w.x, top: w.y, right: w.x + size.width, bottom: w.y + size.height };
  }
  if (!box) return out;

  const groupFits = box.right - box.left <= stage.width && box.bottom - box.top <= stage.height;
  if (groupFits) {
    const dx = box.left < 0 ? -box.left : box.right > stage.width ? stage.width - box.right : 0;
    const dy = box.top < 0 ? -box.top : box.bottom > stage.height ? stage.height - box.bottom : 0;
    for (const id of WINDOW_IDS) out[id] = { x: out[id].x + dx, y: out[id].y + dy };
    return out;
  }
  for (const id of WINDOW_IDS) {
    const w = layout.windows[id];
    if (w.open) out[id] = clampInto(out[id], windowSize(w), stage);
  }
  return out;
}

/** Brings the windows the user just dropped back inside the stage, one by one. */
export function clampMoved(layout: PlayerLayout, moved: Iterable<WindowId>, screen: StageSize): PlayerLayout {
  const stage = inUnits(screen, layout.scale);
  const windows = { ...layout.windows };
  for (const id of moved) {
    const w = windows[id];
    windows[id] = { ...w, ...clampInto(w, windowSize(w), stage) };
  }
  return { version: 2, scale: layout.scale, windows };
}

/** The same arrangement at another scale: it all grows together, so nothing moves in its units. */
export function rescaleLayout(layout: PlayerLayout, scale: Scale): PlayerLayout {
  return { ...layout, scale };
}

export function samePosition(a: Position, b: Position): boolean {
  return a.x === b.x && a.y === b.y;
}

export function sameLayout(a: PlayerLayout, b: PlayerLayout): boolean {
  return a.scale === b.scale && WINDOW_IDS.every((id) => {
    const x = a.windows[id];
    const y = b.windows[id];
    return samePosition(x, y) && x.open === y.open && x.shade === y.shade && x.size[0] === y.size[0] && x.size[1] === y.size[1];
  });
}

/** The part of Webamp's state this module reads. */
export interface WebampWindowsState {
  windows: {
    genWindows: Record<WindowId, { open: boolean; shade?: boolean; size: [number, number]; position: Position }>;
  };
}

export interface CaptureResult {
  layout: PlayerLayout;
  /** Windows whose position differs from what Rayao last applied: the user moved them. */
  moved: WindowId[];
}

/**
 * Folds Webamp's state into the desired layout. A window keeps its desired
 * position unless it left the position Rayao applied, which is how a user's drag
 * is told apart from the fitting Rayao did itself.
 */
export function captureLayout(state: WebampWindowsState, desired: PlayerLayout, applied: Positions): CaptureResult {
  const moved: WindowId[] = [];
  const windows = {} as Record<WindowId, SavedWindow>;
  for (const id of WINDOW_IDS) {
    const g = state.windows.genWindows[id];
    const wasMoved = !samePosition(g.position, applied[id]);
    if (wasMoved) moved.push(id);
    const from = wasMoved ? g.position : desired.windows[id];
    windows[id] = { x: from.x, y: from.y, open: g.open, shade: Boolean(g.shade), size: [g.size[0], g.size[1]] };
  }
  return { layout: { version: 2, scale: desired.scale, windows }, moved };
}

/** The constructor's `windowLayout` option for a layout. */
export function toWebampWindowLayout(layout: PlayerLayout) {
  const entry = (id: WindowId) => {
    const w = layout.windows[id];
    return {
      position: { left: w.x, top: w.y },
      closed: !w.open,
      shadeMode: w.shade,
      size: { extraWidth: w.size[0], extraHeight: w.size[1] },
    };
  };
  const { size: _main, ...main } = entry("main");
  const { size: _eq, ...equalizer } = entry("equalizer");
  const { shadeMode: _milkdropShade, ...milkdrop } = entry("milkdrop");
  return { main, equalizer, playlist: entry("playlist"), milkdrop };
}

/** Positions of a layout, ready for UPDATE_WINDOW_POSITIONS. */
export { positionsOf };
