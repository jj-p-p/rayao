// When Milkdrop changes visual (ADR-0016). Webamp changes every 15 seconds sharp, deaf to
// the music. MilkDrop itself blended at irregular intervals and also cut on the spot when
// the music hit hard: that is what these rules bring back. Pure: no timers, no Web Audio.

export const RHYTHM = {
  /** A blend comes this long after the last change, plus up to `extraSeconds`. */
  minSeconds: 16,
  extraSeconds: 10,
  /**
   * How many times louder than its recent average the music must be to cut. Measured on
   * real records (ADR-0016): the top 1% of moments reach 5 to 9, so this is a real hit.
   */
  hardCutRatio: 4.5,
  /** A band counts this much at most: one cymbal after a quiet bar reads as 100 or more. */
  bandRatioCap: 12,
  /** A cut raises the bar to what caused it; the bar falls back with this half-life. */
  barHalflifeSeconds: 60,
  /** Nothing cuts this soon after a change: more often looks nervous. */
  minHardCutGapSeconds: 12,
  /**
   * Reach of the recent average, and how long it needs to mean something. A song's quiet
   * intro makes anything look huge, which is why this is longer than the average itself.
   */
  averageSeconds: 10,
  warmupSeconds: 15,
} as const;

export interface Bands {
  bass: number;
  mid: number;
  treble: number;
}

/** Top frequency of each band, in Hz. */
const BASS_TOP = 250;
const MID_TOP = 2000;
const TREBLE_TOP = 8000;
/** Average below this is silence (about -60 dB), where a ratio means nothing. */
const SILENCE = 1e-6;

/** Energy per band from an analyser's spectrum in dB. */
export function bandEnergies(db: ArrayLike<number>, sampleRate: number, fftSize: number): Bands {
  const out: Bands = { bass: 0, mid: 0, treble: 0 };
  const hzPerBin = sampleRate / fftSize;
  for (let i = 1; i < db.length; i++) {
    const hz = i * hzPerBin;
    if (hz > TREBLE_TOP) break;
    const value = db[i];
    if (!Number.isFinite(value)) continue;
    const energy = Math.pow(10, value / 10);
    if (hz <= BASS_TOP) out.bass += energy;
    else if (hz <= MID_TOP) out.mid += energy;
    else out.treble += energy;
  }
  return out;
}

export interface RhythmState {
  /** Seconds of music heard so far: a pause stops this clock. */
  clock: number;
  nextBlendAt: number;
  lastChangeAt: number;
  bar: number;
  average: Bands | null;
  averageAge: number;
}

export type RhythmChange = "blend" | "cut" | null;

function nextBlend(clock: number, random: () => number): number {
  return clock + RHYTHM.minSeconds + random() * RHYTHM.extraSeconds;
}

export function createRhythm(random: () => number): RhythmState {
  return { clock: 0, nextBlendAt: nextBlend(0, random), lastChangeAt: 0, bar: RHYTHM.hardCutRatio, average: null, averageAge: 0 };
}

/** How the moment compares with the recent average: 1 is usual, 3 is three times as loud. */
export function relativeLoudness(bands: Bands, average: Bands): number {
  const ratio = (now: number, usual: number) => (usual > SILENCE ? Math.min(RHYTHM.bandRatioCap, now / usual) : 0);
  return (ratio(bands.bass, average.bass) + ratio(bands.mid, average.mid) + ratio(bands.treble, average.treble)) / 3;
}

/** A change made by anyone: the next one counts from here. */
export function noteChange(state: RhythmState, random: () => number): RhythmState {
  return { ...state, lastChangeAt: state.clock, nextBlendAt: nextBlend(state.clock, random) };
}

/** Another song begins: what was loud in the last one says nothing about this one. */
export function forgetAverage(state: RhythmState): RhythmState {
  return { ...state, average: null, averageAge: 0 };
}

/** Advances `dt` seconds of music and says whether to change the visual now. */
export function stepRhythm(state: RhythmState, dt: number, bands: Bands, random: () => number): { state: RhythmState; change: RhythmChange } {
  const clock = state.clock + dt;
  const k = Math.min(1, dt / RHYTHM.averageSeconds);
  const average: Bands = state.average
    ? {
        bass: state.average.bass + (bands.bass - state.average.bass) * k,
        mid: state.average.mid + (bands.mid - state.average.mid) * k,
        treble: state.average.treble + (bands.treble - state.average.treble) * k,
      }
    : { ...bands };
  const averageAge = state.average ? state.averageAge + dt : 0;
  const floor: number = RHYTHM.hardCutRatio;
  const bar = floor + (state.bar - floor) * Math.pow(0.5, dt / RHYTHM.barHalflifeSeconds);
  const next: RhythmState = { ...state, clock, average, averageAge, bar };

  // Compared with what came before this moment, or a hit would dilute itself.
  const loudness = state.average ? relativeLoudness(bands, state.average) : 0;
  const canCut = averageAge >= RHYTHM.warmupSeconds && clock - state.lastChangeAt >= RHYTHM.minHardCutGapSeconds;
  if (canCut && loudness > bar) {
    return { state: { ...noteChange(next, random), bar: loudness }, change: "cut" };
  }
  if (clock >= state.nextBlendAt) return { state: noteChange(next, random), change: "blend" };
  return { state: next, change: null };
}

/** How many of the last visuals are not repeated: up to half of them, or none could come back. */
const RECENT = 24;

/**
 * The next preset. With `shuffle`, at random among those not seen lately (Webamp's own
 * draw can repeat the current one). Without it, the following one, wrapping around.
 */
export function pickPreset(count: number, current: number | null, history: readonly number[], shuffle: boolean, random: () => number): number | null {
  if (count <= 0) return null;
  if (!shuffle) return current === null ? 0 : (current + 1) % count;
  const recent = new Set(history.slice(-Math.min(RECENT, Math.floor(count / 2))));
  if (current !== null) recent.add(current);
  let open: number[] = [];
  for (let i = 0; i < count; i++) if (!recent.has(i)) open.push(i);
  if (open.length === 0) {
    for (let i = 0; i < count; i++) if (i !== current) open.push(i);
  }
  if (open.length === 0) open = [0];
  return open[Math.min(open.length - 1, Math.floor(random() * open.length))];
}
