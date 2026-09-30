// One Webamp instance for the whole session.
//
// Webamp's dispose() still leaks the instance (see the vetting report), so the
// host creates it once, renders it into a container and afterwards only shows
// or hides that container. The bundle is imported lazily: the ripping screens
// never pay for it.

import type Webamp from "webamp/butterchurn";
import type { WebampTrack } from "./library.ts";
import type { PlaylistTrackLike } from "./queue/queue.ts";

export type MediaStatus = "PLAYING" | "STOPPED" | "PAUSED";

export interface MountOptions {
  milkdrop: boolean;
  doubleSize: boolean;
}

export interface TrackChange {
  url: string | null;
}

type WebampCtor = typeof Webamp;

// Window geometry of Winamp 2 skins in base size.
const MAIN_W = 275;
const MAIN_H = 116;
const EQ_H = 116;
const STAGE_PAD = 12;

/** Webamp's windows sit below Rayao's sticky header (z-index 5) and drawer (20). */
const WEBAMP_Z_INDEX = 3;

export interface Rect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface WindowPoints {
  main: { x: number; y: number };
  equalizer: { x: number; y: number };
  playlist: { x: number; y: number };
  milkdrop?: { x: number; y: number };
}

/**
 * Absolute (document) coordinates for the Winamp windows so they sit inside the
 * stage rectangle: main at the top-left, equalizer under it, playlist to the
 * right, Milkdrop under the equalizer. Webamp renders its windows in a portal
 * on document.body, so the stage's own box is never a positioning context.
 */
export function layoutWindows(stage: Rect, scale: 1 | 2, milkdrop: boolean): WindowPoints {
  const x0 = Math.round(stage.left + STAGE_PAD);
  const y0 = Math.round(stage.top + STAGE_PAD);
  const w = MAIN_W * scale;
  const h = MAIN_H * scale;
  const eq = EQ_H * scale;
  const points: WindowPoints = {
    main: { x: x0, y: y0 },
    equalizer: { x: x0, y: y0 + h },
    playlist: { x: x0 + w, y: y0 },
  };
  if (milkdrop) points.milkdrop = { x: x0, y: y0 + h + eq };
  return points;
}

/** Volume is a percentage; anything else (NaN, strings from settings) becomes a safe default. */
export function clampVolume(value: unknown, fallback = 75): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(100, Math.max(0, Math.round(n)));
}

export class WebampHost {
  private webamp: Webamp | null = null;
  private mounting: Promise<void> | null = null;
  private trackListeners = new Set<(t: TrackChange) => void>();
  private skinObjectUrl: string | null = null;
  private milkdropOpen = false;

  get ready(): boolean {
    return this.webamp !== null;
  }

  /** Creates and renders the instance once; later calls resolve immediately. */
  mount(container: HTMLElement, opts: MountOptions): Promise<void> {
    if (this.webamp) return Promise.resolve();
    if (this.mounting) return this.mounting;
    this.mounting = (async () => {
      const mod = await import("webamp/butterchurn");
      const Ctor = mod.default as WebampCtor;
      const webamp = new Ctor({
        zIndex: WEBAMP_Z_INDEX,
        enableMediaSession: true,
        enableDoubleSizeMode: opts.doubleSize,
        windowLayout: {
          main: { position: { top: 0, left: 0 } },
          equalizer: { position: { top: MAIN_H, left: 0 } },
          playlist: { position: { top: 0, left: MAIN_W }, size: { extraHeight: 4, extraWidth: 0 } },
          ...(opts.milkdrop ? { milkdrop: { position: { top: MAIN_H * 2, left: 0 }, size: { extraHeight: 6, extraWidth: 11 } } } : {}),
        },
      });
      this.milkdropOpen = opts.milkdrop;
      webamp.onTrackDidChange((info) => {
        const change: TrackChange = { url: info ? info.url : null };
        for (const cb of this.trackListeners) cb(change);
      });
      // Webamp refuses a statically positioned node. The stylesheet gives the host
      // `position: absolute`, but a broken or late stylesheet must not take the player
      // down: enforce it on the node itself.
      if (getComputedStyle(container).position === "static") container.style.position = "relative";
      await webamp.renderInto(container);
      this.webamp = webamp;
      this.scale = opts.doubleSize ? 2 : 1;
      this.positionWindows(container);
    })();
    return this.mounting;
  }

  private scale: 1 | 2 = 1;

  /**
   * Moves the windows onto the stage element (absolute document coordinates).
   * Call it after mount and whenever the stage moves or resizes.
   */
  positionWindows(stage: HTMLElement) {
    if (!this.webamp) return;
    const r = stage.getBoundingClientRect();
    const rect: Rect = { left: r.left + window.scrollX, top: r.top + window.scrollY, width: r.width, height: r.height };
    const points = layoutWindows(rect, this.scale, this.milkdropOpen);
    (this.webamp.store as { dispatch: (a: unknown) => void }).dispatch({
      type: "UPDATE_WINDOW_POSITIONS",
      positions: points,
      absolute: true,
    });
  }

  /** Webamp's desktop lives on document.body; hide it while Rayao shows the rip screens. */
  setDesktopVisible(visible: boolean) {
    for (const el of document.querySelectorAll<HTMLElement>(".webamp-desktop")) {
      el.style.display = visible ? "" : "none";
    }
  }

  seekTo(seconds: number) {
    if (!this.webamp || !Number.isFinite(seconds)) return;
    this.webamp.seekToTime(Math.max(0, seconds));
  }

  /** 0..100 */
  setVolume(volume: number) {
    this.webamp?.setVolume(clampVolume(volume));
  }

  stop() {
    this.webamp?.stop();
  }

  seekBy(seconds: number) {
    if (!this.webamp) return;
    if (seconds >= 0) this.webamp.seekForward(seconds);
    else this.webamp.seekBackward(-seconds);
  }

  isShuffle(): boolean {
    return this.webamp?.isShuffleEnabled() ?? false;
  }

  toggleShuffle() {
    this.webamp?.toggleShuffle();
  }

  isRepeat(): boolean {
    return this.webamp?.isRepeatEnabled() ?? false;
  }

  toggleRepeat() {
    this.webamp?.toggleRepeat();
  }

  /** Zero-based index in the current playlist order. */
  setCurrentTrack(index: number) {
    this.webamp?.setCurrentTrack(index);
  }

  playlist(): PlaylistTrackLike[] {
    return this.webamp ? (this.webamp.getPlaylistTracks() as unknown as PlaylistTrackLike[]) : [];
  }

  /** Id of the track Webamp considers current, or null. */
  currentTrackId(): number | null {
    return this.state()?.playlist?.currentTrack ?? null;
  }

  /**
   * Queue edits. Webamp's public API only appends or replaces, so these use the
   * store actions its own playlist window dispatches; the playing track is not
   * interrupted by any of them.
   */
  removeTracks(ids: number[]) {
    if (ids.length) this.dispatch({ type: "REMOVE_TRACKS", ids });
  }

  setTrackOrder(ids: number[]) {
    this.dispatch({ type: "SET_TRACK_ORDER", trackOrder: ids });
  }

  clearPlaylist() {
    this.dispatch({ type: "REMOVE_ALL_TRACKS" });
  }

  /** Runs `cb` whenever Webamp's state changes; returns the unsubscribe. */
  subscribe(cb: () => void): () => void {
    const store = this.webamp?.store as { subscribe?: (cb: () => void) => () => void } | undefined;
    return store?.subscribe ? store.subscribe(cb) : () => {};
  }

  private dispatch(action: unknown) {
    (this.webamp?.store as { dispatch?: (a: unknown) => void } | undefined)?.dispatch?.(action);
  }

  private state(): { playlist?: { currentTrack: number | null } } | null {
    const store = this.webamp?.store as { getState?: () => unknown } | undefined;
    return store?.getState ? (store.getState() as { playlist?: { currentTrack: number | null } }) : null;
  }

  onTrackChange(cb: (t: TrackChange) => void): () => void {
    this.trackListeners.add(cb);
    return () => this.trackListeners.delete(cb);
  }

  setTracksToPlay(tracks: WebampTrack[]) {
    this.webamp?.setTracksToPlay(tracks);
  }

  appendTracks(tracks: WebampTrack[]) {
    this.webamp?.appendTracks(tracks);
  }

  play() {
    this.webamp?.play();
  }

  pause() {
    this.webamp?.pause();
  }

  next() {
    this.webamp?.nextTrack();
  }

  previous() {
    this.webamp?.previousTrack();
  }

  status(): MediaStatus {
    return this.webamp ? this.webamp.getMediaStatus() : "STOPPED";
  }

  /** Current playback position in seconds; Webamp has no event for it, so we poll. */
  timeElapsed(): number {
    const w = this.webamp;
    if (!w) return 0;
    try {
      const t = w.media.timeElapsed();
      if (Number.isFinite(t)) return t;
    } catch {
      // fall through to the DOM element
    }
    const el = document.querySelector<HTMLAudioElement>("#webamp audio, audio");
    return el && Number.isFinite(el.currentTime) ? el.currentTime : 0;
  }

  currentUrl(): string | null {
    const w = this.webamp;
    if (!w) return null;
    // The playlist marks the current track only through the store; the last
    // onTrackDidChange url is what PlayerView keeps. Expose the DOM element as a
    // fallback for callers that need it after a remount.
    const el = document.querySelector<HTMLAudioElement>("#webamp audio, audio");
    return el?.src || null;
  }

  /**
   * Loads a classic .wsz skin from raw bytes. The shell returns them as a binary
   * IPC response (ArrayBuffer), so a 20 MB skin is never serialized as JSON.
   */
  setSkinFromBytes(bytes: ArrayBuffer | Uint8Array<ArrayBuffer>) {
    if (!this.webamp) return;
    const blob = skinBlob(bytes);
    if (this.skinObjectUrl) URL.revokeObjectURL(this.skinObjectUrl);
    this.skinObjectUrl = URL.createObjectURL(blob);
    this.webamp.setSkinFromUrl(this.skinObjectUrl);
  }

  /**
   * Back to the classic skin bundled with Webamp. There is no public method for
   * it; the store action is the one Webamp's own "default skin" menu entry uses.
   */
  setDefaultSkin() {
    if (!this.webamp) return;
    if (this.skinObjectUrl) URL.revokeObjectURL(this.skinObjectUrl);
    this.skinObjectUrl = null;
    (this.webamp.store as { dispatch: (a: { type: string }) => void }).dispatch({ type: "LOAD_DEFAULT_SKIN" });
  }

  skinIsLoaded(): Promise<void> {
    return this.webamp ? this.webamp.skinIsLoaded() : Promise.resolve();
  }

  /**
   * Shows or hides the Milkdrop window. Webamp has no public method for it; the
   * store action is the same one its own context menu dispatches.
   */
  toggleMilkdrop() {
    if (!this.webamp) return;
    (this.webamp.store as { dispatch: (a: { type: string; windowId: string }) => void }).dispatch({ type: "TOGGLE_WINDOW", windowId: "milkdrop" });
    this.milkdropOpen = !this.milkdropOpen;
  }

  isMilkdropOpen(): boolean {
    return this.milkdropOpen;
  }

  /** Webamp's Redux store (internal API, pinned version); null before mount. */
  getStore(): { getState(): unknown; dispatch(a: unknown): void; subscribe(l: () => void): () => void } | null {
    return this.webamp ? (this.webamp.store as unknown as { getState(): unknown; dispatch(a: unknown): void; subscribe(l: () => void): () => void }) : null;
  }
}

/** Wraps skin bytes in a Blob without copying; exported for the tests. */
export function skinBlob(bytes: ArrayBuffer | Uint8Array<ArrayBuffer>): Blob {
  const view: Uint8Array<ArrayBuffer> = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  return new Blob([view], { type: "application/zip" });
}

export const webampHost = new WebampHost();
