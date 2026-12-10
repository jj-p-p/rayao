// Runs Milkdrop's changes in place of Webamp's 15-second timer (ADR-0016): hears the music,
// asks the rhythm what to do and sets the preset through the same store actions Webamp
// uses. It lives between Webamp's actions as a middleware, its only extension point.

import { bandEnergies, createRhythm, forgetAverage, noteChange, pickPreset, stepRhythm, type Bands, type RhythmState } from "./milkdropRhythm.ts";

type Next = (action: unknown) => unknown;

/** Webamp's TransitionType: 2.7 seconds of blending, or none. */
const TRANSITION_BLEND = 0;
const TRANSITION_CUT = 1;

/** Classic MilkDrop's default mesh; Webamp uses 32x24, which shows in the curves of the warp. */
const MESH = { meshWidth: 48, meshHeight: 36 };

const FFT_SIZE = 2048;
const TICK_MS = 50;
/** A throttled timer (window in the background) must not read as a long stretch of music. */
const MAX_TICK_SECONDS = 1;

interface PresetEntry {
  name: string;
  type: "RESOLVED" | "UNRESOLVED";
  getPreset?: () => Promise<unknown>;
}

interface WebampState {
  media: { status: string };
  windows: { genWindows: { milkdrop: { open: boolean } } };
  milkdrop: { presets: PresetEntry[]; currentPresetIndex: number | null; presetHistory: number[]; randomize: boolean; butterchurn: unknown };
}

interface StoreLike {
  getState(): unknown;
  dispatch(action: unknown): unknown;
}

interface AudioNodeLike {
  context: BaseAudioContext;
  connect(target: AudioNode): unknown;
}

interface Visualizer {
  launchSongTitleAnim: (title: string) => void;
  connectAudio: (node: AudioNodeLike) => void;
}

/**
 * What Webamp's visualizer is changed for: no song title drawn over the visuals (Webamp has
 * no option, and that font suits very few records), the classic mesh, and a copy of the
 * audio for the director. Webamp only ever calls createVisualizer on what this hands over.
 */
export function tuneButterchurn(original: { createVisualizer: (...args: unknown[]) => Visualizer }, onAudio: (node: AudioNodeLike) => void) {
  return {
    createVisualizer: (context: unknown, canvas: unknown, options?: object) => {
      const visualizer = original.createVisualizer(context, canvas, { ...options, ...MESH });
      visualizer.launchSongTitleAnim = () => {};
      const connect = visualizer.connectAudio.bind(visualizer);
      visualizer.connectAudio = (node) => {
        connect(node);
        onAudio(node);
      };
      return visualizer;
    },
  };
}

export class MilkdropDirector {
  private store: StoreLike | null = null;
  private analyser: AnalyserNode | null = null;
  private spectrum: Float32Array<ArrayBuffer> | null = null;
  private rhythm: RhythmState;
  /** The user asked for this visual to stay (Scroll Lock in Milkdrop's window). */
  private locked = false;
  private ownChange = false;
  private timer: number | null = null;
  private readonly random: () => number;
  private readonly allowedPresets: ReadonlySet<string> | null;
  /** The initial list was delivered; anything later came from the user dropping files. */
  private presetsDelivered = false;

  constructor(options: { random?: () => number; allowedPresets?: readonly string[] } = {}) {
    this.random = options.random ?? Math.random;
    this.allowedPresets = options.allowedPresets ? new Set(options.allowedPresets) : null;
    this.rhythm = createRhythm(this.random);
  }

  /** Webamp's `__customMiddlewares` entry. */
  readonly middleware = (store: StoreLike) => {
    this.store = store;
    return (next: Next) => (action: unknown) => {
      const a = action as { type?: string; butterchurn?: Parameters<typeof tuneButterchurn>[0]; presets?: PresetEntry[] };
      switch (a?.type) {
        case "GOT_BUTTERCHURN":
          if (!a.butterchurn) break;
          return next({ ...a, butterchurn: tuneButterchurn(a.butterchurn, (node) => this.listen(node)) });
        case "GOT_BUTTERCHURN_PRESETS": {
          // Webamp raises this action again for preset files dropped on the Milkdrop window;
          // only the list it starts with (the one the allowlist is about) is accepted.
          if (this.allowedPresets && this.presetsDelivered) return undefined;
          this.presetsDelivered = true;
          const kept = this.allowedPresets ? a.presets?.filter((p) => this.allowedPresets?.has(p.name)) : a.presets;
          // A list that matches nothing must not leave Milkdrop without visuals.
          return next(kept?.length ? { ...a, presets: kept } : a);
        }
        case "TOGGLE_PRESET_CYCLING":
          // Webamp's cycling stays off for good: its timer is what this replaces.
          this.locked = !this.locked;
          return undefined;
        case "SELECT_PRESET_AT_INDEX":
          // Space, H, Backspace or a preset dropped on the window: the next one counts from here.
          if (!this.ownChange) this.rhythm = noteChange(this.rhythm, this.random);
          break;
        case "PLAY_TRACK":
        case "BUFFER_TRACK":
          // Another song: what was loud in the last one says nothing about this one.
          this.rhythm = forgetAverage(this.rhythm);
          break;
      }
      return next(action);
    };
  };

  get isLocked(): boolean {
    return this.locked;
  }

  start() {
    if (this.timer !== null) return;
    let last = performance.now();
    this.timer = window.setInterval(() => {
      const now = performance.now();
      this.tick((now - last) / 1000);
      last = now;
    }, TICK_MS);
  }

  /** Advances the music heard; only while Milkdrop is on screen and something plays. */
  tick(seconds: number) {
    const state = this.store?.getState() as WebampState | undefined;
    if (!state || this.locked) return;
    if (state.media.status !== "PLAYING" || !state.windows.genWindows.milkdrop.open) return;
    if (state.milkdrop.presets.length === 0 || !state.milkdrop.butterchurn) return;
    const step = stepRhythm(this.rhythm, Math.min(MAX_TICK_SECONDS, Math.max(0, seconds)), this.hear(), this.random);
    this.rhythm = step.state;
    if (step.change) void this.change(step.change === "cut" ? TRANSITION_CUT : TRANSITION_BLEND, state);
  }

  private listen(node: AudioNodeLike) {
    const analyser = node.context.createAnalyser();
    analyser.fftSize = FFT_SIZE;
    analyser.smoothingTimeConstant = 0;
    node.connect(analyser);
    this.analyser = analyser;
    this.spectrum = new Float32Array(analyser.frequencyBinCount);
  }

  private hear(): Bands {
    if (!this.analyser || !this.spectrum) return { bass: 0, mid: 0, treble: 0 };
    this.analyser.getFloatFrequencyData(this.spectrum);
    return bandEnergies(this.spectrum, this.analyser.context.sampleRate, this.analyser.fftSize);
  }

  private async change(transitionType: number, state: WebampState) {
    const { presets, currentPresetIndex, presetHistory, randomize } = state.milkdrop;
    const index = pickPreset(presets.length, currentPresetIndex, presetHistory, randomize, this.random);
    const preset = index === null ? null : presets[index];
    if (index === null || !preset || !this.store) return;
    this.store.dispatch({ type: "PRESET_REQUESTED", index, addToHistory: true });
    if (preset.type === "UNRESOLVED" && preset.getPreset) {
      this.store.dispatch({ type: "RESOLVE_PRESET_AT_INDEX", index, json: await preset.getPreset() });
    }
    this.ownChange = true;
    try {
      this.store.dispatch({ type: "SELECT_PRESET_AT_INDEX", index, transitionType });
    } finally {
      this.ownChange = false;
    }
  }
}
