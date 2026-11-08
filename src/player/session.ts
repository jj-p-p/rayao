// What was playing when Rayao closed (ADR-0017): the queue, the current track and where it
// was. It comes back paused: opening an app must not start the music. Pure.

export interface PlayerSession {
  version: 1;
  paths: string[];
  /** Position in `paths`; -1 with nothing selected. */
  current: number;
  seconds: number;
}

/** Closer than this to the end, the track counts as heard and comes back from the start. */
const END_MARGIN_SECONDS = 3;

export function parseSession(raw: unknown): PlayerSession | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Partial<PlayerSession>;
  if (r.version !== 1 || !Array.isArray(r.paths) || !r.paths.every((p) => typeof p === "string")) return null;
  const current = typeof r.current === "number" && Number.isInteger(r.current) ? r.current : -1;
  const seconds = typeof r.seconds === "number" && Number.isFinite(r.seconds) && r.seconds > 0 ? r.seconds : 0;
  return { version: 1, paths: r.paths, current: current >= 0 && current < r.paths.length ? current : -1, seconds };
}

/** The session of a playlist. A track Rayao cannot name is left out, keeping the rest. */
export function captureSession(playlist: Array<{ id: number; url: string }>, currentId: number | null, seconds: number, pathOf: (url: string) => string | null): PlayerSession {
  const paths: string[] = [];
  let current = -1;
  for (const t of playlist) {
    const path = pathOf(t.url);
    if (path === null) continue;
    if (t.id === currentId) current = paths.length;
    paths.push(path);
  }
  return { version: 1, paths, current, seconds: current >= 0 && Number.isFinite(seconds) && seconds > 0 ? seconds : 0 };
}

export interface Restorable<T> {
  tracks: T[];
  /** Position in `tracks`, always valid. */
  current: number;
  seconds: number;
}

/**
 * What can come back: files that left the library are skipped. If the current one is
 * among them, the queue resumes at the track that followed it, from the start.
 */
export function restorable<T extends { durationSeconds: number }>(session: PlayerSession, find: (path: string) => T | undefined): Restorable<T> | null {
  const tracks: T[] = [];
  let current = -1;
  let seconds = 0;
  session.paths.forEach((path, i) => {
    const track = find(path);
    if (i >= session.current && current < 0 && session.current >= 0 && track) {
      current = tracks.length;
      if (i === session.current) seconds = session.seconds < track.durationSeconds - END_MARGIN_SECONDS ? session.seconds : 0;
    }
    if (track) tracks.push(track);
  });
  if (tracks.length === 0) return null;
  return { tracks, current: current < 0 ? 0 : current, seconds };
}
