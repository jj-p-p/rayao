// Pure parts of the Menu component: where it opens and how the keyboard moves
// through it. Tested in src/player/player.test.ts.

export interface Point {
  x: number;
  y: number;
}

export interface Box {
  width: number;
  height: number;
}

const EDGE_GAP = 8;

/**
 * Keeps a menu inside the viewport: it flips to the other side of the pointer
 * when it would overflow, and sticks to the edge when neither side has room.
 */
export function clampMenuPosition(anchor: Point, menu: Box, viewport: Box): Point {
  let x = anchor.x;
  if (x + menu.width + EDGE_GAP > viewport.width) x = anchor.x - menu.width;
  if (x < EDGE_GAP) x = Math.max(EDGE_GAP, viewport.width - menu.width - EDGE_GAP);
  let y = anchor.y;
  if (y + menu.height + EDGE_GAP > viewport.height) y = anchor.y - menu.height;
  if (y < EDGE_GAP) y = Math.max(EDGE_GAP, viewport.height - menu.height - EDGE_GAP);
  return { x: Math.round(x), y: Math.round(y) };
}

/**
 * Next enabled index from `from` going in `step` (+1 or -1), wrapping around.
 * Returns -1 when no item can take the focus.
 */
export function nextEnabledIndex(disabled: boolean[], from: number, step: 1 | -1): number {
  const n = disabled.length;
  if (n === 0) return -1;
  let i = from;
  for (let k = 0; k < n; k++) {
    i = (i + step + n) % n;
    if (!disabled[i]) return i;
  }
  return -1;
}
