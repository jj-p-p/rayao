// Bridge between EqProfile (dB) and Webamp's equalizer store (0..100 sliders).
//
// Webamp maps a slider value v to gain = v / 100 * 24 - 12 dB (see its media
// class), so 50 is flat, 100 is +12 dB and 0 is -12 dB. The preamp is the same
// scale under the slider key "preamp". The store is Webamp's internal Redux
// store; the action names are the ones its own equalizer window dispatches.

import { clampDb, EQ_BANDS, isFlat, type EqProfile } from "./model.ts";

export interface EqStoreLike {
  getState(): unknown;
  dispatch(action: { type: string; band?: number | "preamp"; value?: number }): void;
  subscribe(listener: () => void): () => void;
}

interface EqState {
  equalizer?: { on: boolean; auto: boolean; sliders: Record<string, number> };
}

function eqState(store: EqStoreLike): EqState {
  const s = store.getState();
  return s && typeof s === "object" ? (s as EqState) : {};
}

export function dbToSlider(dB: number): number {
  return Math.round(((clampDb(dB) + 12) / 24) * 100);
}

export function sliderToDb(value: number): number {
  const v = Number.isFinite(value) ? Math.min(100, Math.max(0, value)) : 50;
  return clampDb((v / 100) * 24 - 12);
}

/** Pushes a profile into Webamp and turns the EQ on when the profile is not flat. */
export function applyProfile(store: EqStoreLike, profile: EqProfile): void {
  EQ_BANDS.forEach((band, i) => store.dispatch({ type: "SET_BAND_VALUE", band, value: dbToSlider(profile.bands[i]) }));
  store.dispatch({ type: "SET_BAND_VALUE", band: "preamp", value: dbToSlider(profile.preamp) });
  if (!isFlat(profile)) store.dispatch({ type: "SET_EQ_ON" });
}

/** Reads Webamp's current sliders as a profile. */
export function readProfile(store: EqStoreLike, name = "Actual"): EqProfile {
  const sliders = eqState(store).equalizer?.sliders ?? {};
  return {
    name,
    preamp: sliderToDb(sliders["preamp"] ?? 50),
    bands: EQ_BANDS.map((b) => sliderToDb(sliders[String(b)] ?? 50)),
    source: "manual",
  };
}

export function isEqOn(store: EqStoreLike): boolean {
  return Boolean(eqState(store).equalizer?.on);
}

export function setEqOn(store: EqStoreLike, on: boolean): void {
  store.dispatch({ type: on ? "SET_EQ_ON" : "SET_EQ_OFF" });
}
