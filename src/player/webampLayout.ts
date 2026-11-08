// Where the Winamp windows go (ADR-0011). Pure: no DOM and no Webamp import, so
// every rule here runs in the tests.
//
// Two layers of position exist. The *desired* layout is what the user decided
// and the only thing persisted. The *effective* positions are that layout fitted
// to the stage of this moment, so a smaller screen never rewrites the user's
// arrangement: when the stage grows back, the windows return to where they were.

export const WINDOW_IDS = ["main", "equalizer", "playlist", "milkdrop"] as const;
export type WindowId = (typeof WINDOW_IDS)[number];

export type Scale = 1 | 2;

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
  version: 1;
  /** Scale the positions were decided at: the main window and equalizer double with it. */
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

/** Webamp doubles only these two; the playlist and Milkdrop keep their size. */
function canDouble(id: WindowId): boolean {
  return id === "main" || id === "equalizer";
}

export function windowPixelSize(id: WindowId, w: Pick<SavedWindow, "shade" | "size">, scale: Scale): StageSize {
  const factor = canDouble(id) ? scale : 1;
  return {
    width: (WINDOW_WIDTH + w.size[0] * SEGMENT_WIDTH) * factor,
    height: (w.shade ? SHADE_HEIGHT : WINDOW_HEIGHT + w.size[1] * SEGMENT_HEIGHT) * factor,
  };
}

/**
 * The arrangement of a first run: Winamp, equalizer and playlist in a column and
 * Milkdrop beside them. At 2x the equalizer starts shaded so the column fits the
 * shortest stage, which is 560 px tall.
 */
export function defaultLayout(scale: Scale, milkdropOpen: boolean): PlayerLayout {
  const column = WINDOW_WIDTH * scale;
  const eqShade = scale === 2;
  const mainH = WINDOW_HEIGHT * scale;
  const eqH = (eqShade ? SHADE_HEIGHT : WINDOW_HEIGHT) * scale;
  // Segments that make the playlist as wide as the doubled column.
  const playlistExtra = (column - WINDOW_WIDTH) / SEGMENT_WIDTH;
  return {
    version: 1,
    scale,
    windows: {
      main: { x: STAGE_PAD, y: STAGE_PAD, open: true, shade: false, size: [0, 0] },
      equalizer: { x: STAGE_PAD, y: STAGE_PAD + mainH, open: true, shade: eqShade, size: [0, 0] },
      playlist: { x: STAGE_PAD, y: STAGE_PAD + mainH + eqH, open: true, shade: false, size: [playlistExtra, 4] },
      milkdrop: { x: STAGE_PAD + column, y: STAGE_PAD, open: milkdropOpen, shade: false, size: [11, 6] },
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
  if (r.version !== 1 || !r.windows || typeof r.windows !== "object") return null;
  if (r.scale !== 1 && r.scale !== 2) return null;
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
  return { version: 1, scale: r.scale, windows };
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
export function fitToStage(layout: PlayerLayout, stage: StageSize): Positions {
  const { scale } = layout;
  const out = positionsOf(layout);
  let box: Box | null = null;
  for (const id of WINDOW_IDS) {
    const w = layout.windows[id];
    if (!w.open) continue;
    const size = windowPixelSize(id, w, scale);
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
    if (w.open) out[id] = clampInto(out[id], windowPixelSize(id, w, scale), stage);
  }
  return out;
}

/** Brings the windows the user just dropped back inside the stage, one by one. */
export function clampMoved(layout: PlayerLayout, moved: Iterable<WindowId>, stage: StageSize): PlayerLayout {
  const windows = { ...layout.windows };
  for (const id of moved) {
    const w = windows[id];
    windows[id] = { ...w, ...clampInto(w, windowPixelSize(id, w, layout.scale), stage) };
  }
  return { version: 1, scale: layout.scale, windows };
}

/**
 * The same arrangement at another scale. Only the main window and the equalizer
 * change size, so whatever sat to their right or below them moves by the
 * difference: windows that touched keep touching instead of overlapping.
 */
export function rescaleLayout(layout: PlayerLayout, scale: Scale): PlayerLayout {
  if (layout.scale === scale) return layout;
  const windows = { ...layout.windows };
  for (const growing of ["main", "equalizer"] as const) {
    const g = layout.windows[growing];
    if (!g.open) continue;
    const before = windowPixelSize(growing, g, layout.scale);
    const after = windowPixelSize(growing, g, scale);
    const dx = after.width - before.width;
    const dy = after.height - before.height;
    for (const id of WINDOW_IDS) {
      if (id === growing) continue;
      const w = layout.windows[id];
      const beside = w.y < g.y + before.height && w.y + 1 > g.y;
      windows[id] = {
        ...windows[id],
        x: windows[id].x + (w.x >= g.x + before.width && beside ? dx : 0),
        y: windows[id].y + (w.y >= g.y + before.height ? dy : 0),
      };
    }
  }
  return { version: 1, scale, windows };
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
  return { layout: { version: 1, scale: desired.scale, windows }, moved };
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
