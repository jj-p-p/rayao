// One Webamp instance for the whole session.
//
// Webamp's dispose() still leaks the instance (see the vetting report), so the
// host creates it once, renders it into a container and afterwards only shows
// or hides that container. The bundle is imported lazily: the ripping screens
// never pay for it.
//
// The windows' arrangement belongs to the user (ADR-0011): this host keeps what
// they decided, fits it to the stage and reports changes so they can be saved.

import type Webamp from "webamp/butterchurn";
import { MilkdropDirector } from "./milkdropDirector.ts";
import { MILKDROP_PRESETS } from "./milkdropPresets.ts";
import type { WebampTrack } from "./library.ts";
import type { PlaylistTrackLike } from "./queue/queue.ts";
import {
  captureLayout,
  clampMoved,
  fitToStage,
  positionsOf,
  rescaleLayout,
  sameLayout,
  samePosition,
  toWebampWindowLayout,
  WINDOW_IDS,
  type PlayerLayout,
  type Positions,
  type Scale,
  type StageSize,
  type WebampWindowsState,
  type WindowId,
} from "./webampLayout.ts";

export type MediaStatus = "PLAYING" | "STOPPED" | "PAUSED";

export interface MountOptions {
  /** The arrangement to restore, already validated (see parseLayout). */
  layout: PlayerLayout;
}

export interface TrackChange {
  url: string | null;
}

type WebampCtor = typeof Webamp;

/** Webamp's windows sit below Rayao's sticky header (z-index 5) and drawer (20). */
const WEBAMP_Z_INDEX = 3;

/** What moves or resizes a window when dragged: title bars and the resize corners. */
const DRAG_TARGETS = ".draggable, #playlist-resize-target, #gen-resize-target";

/** Volume is a percentage; anything else (NaN, strings from settings) becomes a safe default. */
export function clampVolume(value: unknown, fallback = 75): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(100, Math.max(0, Math.round(n)));
}

export class WebampHost {
  private webamp: Webamp | null = null;
  readonly director = new MilkdropDirector({ allowedPresets: MILKDROP_PRESETS });
  private mounting: Promise<void> | null = null;
  private trackListeners = new Set<(t: TrackChange) => void>();
  private skinObjectUrl: string | null = null;
  /** What the user decided (persisted) and what Rayao last put on screen. */
  private desired: PlayerLayout | null = null;
  private applied: Positions | null = null;
  /** True while Rayao itself dispatches positions, so they are not taken for a drag. */
  private applying = false;
  private stage: HTMLElement | null = null;
  private movedSinceRelease = new Set<WindowId>();
  private changedSinceRelease = false;
  private layoutListeners = new Set<(layout: PlayerLayout) => void>();
  private scaleCycleListeners = new Set<() => void>();
  private host: HTMLElement | null = null;
  private draggingWindow = false;

  /** Webamp's double mode would grow two windows only: the button asks Rayao instead. */
  private scaleButton = () => (next: (action: unknown) => unknown) => (action: unknown) => {
    if ((action as { type?: string })?.type !== "TOGGLE_DOUBLESIZE_MODE") return next(action);
    for (const cb of this.scaleCycleListeners) cb();
    return undefined;
  };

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
        windowLayout: toWebampWindowLayout(opts.layout),
        __customMiddlewares: [this.director.middleware, this.scaleButton],
        // Webamp's 15-second timer stays off: the director decides (ADR-0016).
        __initialState: { milkdrop: { cycling: false } },
      });
      webamp.onTrackDidChange((info) => {
        const change: TrackChange = { url: info ? info.url : null };
        for (const cb of this.trackListeners) cb(change);
      });
      // The X of the main window means "stop": there is no other way back to it in Rayao.
      webamp.onClose(() => queueMicrotask(() => webamp.reopen()));
      // Webamp refuses a statically positioned node. The stylesheet gives the host
      // `position: absolute`, but a broken or late stylesheet must not take the player
      // down: enforce it on the node itself.
      if (getComputedStyle(container).position === "static") container.style.position = "relative";
      this.host = container;
      this.desired = opts.layout;
      this.applied = positionsOf(opts.layout);
      this.applyZoom();
      // Marks the positions as absolute before rendering: otherwise Webamp centers
      // them in the (very large) host and the saved arrangement is lost.
      storeOf(webamp).dispatch({ type: "UPDATE_WINDOW_POSITIONS", positions: this.applied, absolute: true });
      await webamp.renderInto(container);
      this.webamp = webamp;
      this.director.start();
      storeOf(webamp).subscribe(() => this.onStoreChange());
      window.addEventListener("mousedown", this.onDragPointer, true);
      window.addEventListener("mousemove", this.onDragPointer, true);
      window.addEventListener("mouseup", this.onDragPointer, true);
      window.addEventListener("mouseup", this.onPointerRelease);
      window.addEventListener("touchend", this.onPointerRelease);
    })();
    return this.mounting;
  }

  /** Runs on every store change; a user's drag or resize shows up here. */
  private onStoreChange() {
    if (this.applying || !this.desired || !this.applied) return;
    const state = this.windowsState();
    if (!state) return;
    const { layout, moved } = captureLayout(state, this.desired, this.applied);
    for (const id of moved) {
      this.movedSinceRelease.add(id);
      this.applied[id] = { x: layout.windows[id].x, y: layout.windows[id].y };
    }
    if (sameLayout(layout, this.desired)) return;
    const opened = WINDOW_IDS.some((id) => layout.windows[id].open && !this.desired!.windows[id].open);
    this.desired = layout;
    this.changedSinceRelease = true;
    this.notifyLayout();
    // A window that opens may land outside the stage of this moment.
    if (opened) queueMicrotask(() => this.refit());
  }

  /**
   * A window dropped, or resized, past the edge of the stage would be clipped out
   * of reach. Moved windows come back for good; a resize only fits what is on screen.
   */
  private onPointerRelease = () => {
    if (!this.changedSinceRelease || !this.desired) return;
    const moved = [...this.movedSinceRelease];
    this.movedSinceRelease.clear();
    this.changedSinceRelease = false;
    const stage = this.stageSize();
    if (!stage) return;
    const next = clampMoved(this.desired, moved, stage);
    if (!sameLayout(next, this.desired)) {
      this.desired = next;
      this.notifyLayout();
    }
    this.refit();
  };

  private notifyLayout() {
    if (!this.desired) return;
    for (const cb of this.layoutListeners) cb(this.desired);
  }

  private windowsState(): WebampWindowsState | null {
    return this.webamp ? (storeOf(this.webamp).getState() as WebampWindowsState) : null;
  }

  /** Measured with clientWidth/Height; null while the view is hidden (0 x 0). */
  private stageSize(): StageSize | null {
    const el = this.stage;
    if (!el || el.clientWidth === 0 || el.clientHeight === 0) return null;
    return { width: el.clientWidth, height: el.clientHeight };
  }

  /** Tells the host which element the windows must stay inside, and fits them now. */
  attachStage(stage: HTMLElement) {
    this.stage = stage;
    this.refit();
  }

  /**
   * Puts the desired layout on screen, fitted to the stage. Call it whenever the
   * stage changes size; the desired layout itself is not touched.
   */
  refit() {
    if (!this.webamp || !this.desired || !this.applied) return;
    const stage = this.stageSize();
    if (!stage) return;
    const next = fitToStage(this.desired, stage);
    if (WINDOW_IDS.every((id) => samePosition(next[id], this.applied![id]))) return;
    this.applied = next;
    this.applying = true;
    try {
      storeOf(this.webamp).dispatch({ type: "UPDATE_WINDOW_POSITIONS", positions: next, absolute: true });
    } finally {
      this.applying = false;
    }
  }

  /** Runs whenever the user changes the arrangement; returns the unsubscribe. */
  onLayoutChange(cb: (layout: PlayerLayout) => void): () => void {
    this.layoutListeners.add(cb);
    return () => this.layoutListeners.delete(cb);
  }

  /** Current volume in Webamp's store, 0..100. */
  volume(): number {
    const state = this.state() as { media?: { volume?: number } } | null;
    return state?.media?.volume ?? 0;
  }

  /** Applies a size chosen in Rayao: the zoom on Webamp's host, then the fit to the stage. */
  setScale(scale: Scale) {
    if (!this.webamp || !this.desired) return;
    this.desired = rescaleLayout(this.desired, scale);
    this.applyZoom();
    this.notifyLayout();
    this.refit();
  }

  /** Webamp's own double-size button and Ctrl+D ask for the next size through this. */
  onScaleCycle(cb: () => void): () => void {
    this.scaleCycleListeners.add(cb);
    return () => this.scaleCycleListeners.delete(cb);
  }

  private applyZoom() {
    if (this.host && this.desired) this.host.style.zoom = String(this.desired.scale);
  }

  /**
   * Webamp moves and resizes its windows by how far the mouse went, in screen pixels,
   * and adds that to positions in its own units: under a zoom the window would outrun the
   * pointer, and snapping would miss. So it gets to read that distance in its units.
   * Sliders are left out: those compare the mouse with where they are on screen.
   */
  private onDragPointer = (e: MouseEvent) => {
    if (e.type === "mousedown") {
      const target = e.target instanceof Element ? e.target : null;
      this.draggingWindow = Boolean(target?.closest(DRAG_TARGETS) && this.host?.contains(target));
    }
    if (!this.draggingWindow) return;
    const scale = this.desired?.scale ?? 1;
    Object.defineProperty(e, "clientX", { value: e.clientX / scale });
    Object.defineProperty(e, "clientY", { value: e.clientY / scale });
    if (e.type === "mouseup") this.draggingWindow = false;
  };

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

  /**
   * Starts a track by its id. Not through Webamp's setCurrentTrack: 2.3.1 documents
   * an index but uses it as an id, and a track that left the playlist keeps its id,
   * so position 3 could start a track of the album heard before.
   */
  playTrack(id: number) {
    this.dispatch({ type: "PLAY_TRACK", id });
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

  /** The queue of the last session, on `current` and paused at `seconds`. */
  restoreQueue(tracks: WebampTrack[], current: number, seconds: number) {
    this.appendTracks(tracks);
    const id = this.playlist()[current]?.id;
    if (id === undefined) return;
    this.dispatch({ type: "BUFFER_TRACK", id });
    if (seconds <= 0) return;
    // The position only means something once the file is loaded and its length known.
    const off = this.subscribe(() => {
      if (this.currentTrackId() !== id) {
        off();
        return;
      }
      if (this.loadedLength() > 0) {
        off();
        this.seekTo(seconds);
      }
    });
  }

  private loadedLength(): number {
    const state = this.state() as { media?: { length?: number | null } } | null;
    return state?.media?.length ?? 0;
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
    this.dispatch({ type: "TOGGLE_WINDOW", windowId: "milkdrop" });
  }

  /** Read from the store: the window's own X closes it too. */
  isMilkdropOpen(): boolean {
    return this.windowsState()?.windows.genWindows.milkdrop.open ?? false;
  }

  /** Webamp's Redux store (internal API, pinned version); null before mount. */
  getStore(): { getState(): unknown; dispatch(a: unknown): void; subscribe(l: () => void): () => void } | null {
    return this.webamp ? storeOf(this.webamp) : null;
  }
}

interface WebampStore {
  getState(): unknown;
  dispatch(a: unknown): void;
  subscribe(l: () => void): () => void;
}

function storeOf(webamp: Webamp): WebampStore {
  return webamp.store as unknown as WebampStore;
}

/** Wraps skin bytes in a Blob without copying; exported for the tests. */
export function skinBlob(bytes: ArrayBuffer | Uint8Array<ArrayBuffer>): Blob {
  const view: Uint8Array<ArrayBuffer> = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  return new Blob([view], { type: "application/zip" });
}

export const webampHost = new WebampHost();
