// Pure formatting helpers of the player (kept out of .tsx so Node can run the tests).

import type { Track } from "./types.ts";

/** Sample rate and depth as "44,1 kHz · 16 bit · estéreo" (stereo). */
export function formatFormat(t: Track): string {
  const khz = t.sampleRate > 0 ? (t.sampleRate / 1000).toLocaleString("es-CL", { maximumFractionDigits: 1 }) + " kHz" : null;
  const bits = t.bitsPerSample > 0 ? t.bitsPerSample + " bit" : null;
  const ch = t.channels === 1 ? "mono" : t.channels === 2 ? "estéreo" : t.channels > 2 ? t.channels + " canales" : null;
  return [khz, bits, ch].filter(Boolean).join(" · ");
}
