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
