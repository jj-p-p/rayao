// Keeps Rayao's controls and Webamp's skin in agreement. Webamp's store is the
// truth about what is playing; these rules decide what to mirror back.

export interface VolumeState {
  volume: number;
  muted: boolean;
}

/**
 * What the store's volume means for Rayao's own control, or null if nothing
 * changes. Muting is Rayao's own state and sits at 0 in the store, so a 0 while
 * muted is not news; moving the skin's slider off 0 clears the mute.
 */
export function reconcileVolume(storeVolume: number, state: VolumeState): VolumeState | null {
  if (state.muted) return storeVolume === 0 ? null : { volume: storeVolume, muted: false };
  return storeVolume === state.volume ? null : { volume: storeVolume, muted: false };
}

/** Double size as a scale, from Webamp's `display.doubled`. */
export function scaleFromDoubled(doubled: boolean): 1 | 2 {
  return doubled ? 2 : 1;
}

/**
 * One write at a time, and only the newest of those that piled up meanwhile: the
 * shell runs each on its own thread, so two at once could finish in either order
 * and leave the older value on disk. `write` must not reject.
 */
export function latestOnly<T>(write: (value: T) => Promise<unknown>): (value: T) => void {
  let writing = false;
  let waiting: { value: T } | null = null;
  const run = (value: T) => {
    writing = true;
    void write(value).then(() => {
      writing = false;
      if (waiting) {
        const next = waiting.value;
        waiting = null;
        run(next);
      }
    });
  };
  return (value) => {
    if (writing) waiting = { value };
    else run(value);
  };
}

type Next = (action: unknown) => unknown;

/**
 * Redux middleware for Webamp: the visualizer it creates never draws the song's title
 * over the visuals. Webamp has no option for that, and the title's font suits very few
 * records. Webamp only ever calls createVisualizer on what this hands over.
 */
export function withoutSongTitle() {
  return (next: Next) => (action: unknown) => {
    const a = action as { type?: string; butterchurn?: { createVisualizer: (...args: unknown[]) => { launchSongTitleAnim: (title: string) => void } } };
    if (a?.type !== "GOT_BUTTERCHURN" || !a.butterchurn) return next(action);
    const original = a.butterchurn;
    const butterchurn = {
      createVisualizer: (...args: unknown[]) => {
        const visualizer = original.createVisualizer(...args);
        visualizer.launchSongTitleAnim = () => {};
        return visualizer;
      },
    };
    return next({ ...a, butterchurn });
  };
}

export const WHEEL_VOLUME_STEP = 5;
export const WHEEL_SEEK_SECONDS = 5;

/** The value after one notch of the wheel: up raises it, and it stays within 0..max. */
export function wheelStep(value: number, deltaY: number, step: number, max: number): number {
  if (deltaY === 0) return value;
  return Math.min(max, Math.max(0, value + (deltaY < 0 ? step : -step)));
}
