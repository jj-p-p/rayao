// Pure helpers for the play queue.
//
// Webamp's public API can only append or replace the playlist; removing and
// reordering go through its store with the same actions its own playlist
// window dispatches (REMOVE_TRACKS, SET_TRACK_ORDER). These helpers compute
// the new order without touching Webamp, so they are testable and the current
// track keeps playing whatever happens to the rest of the queue.

export interface QueueItem {
  /** Webamp's playlist track id (stable while the track stays in the list). */
  id: number;
  url: string;
  title: string;
  artist: string;
  /** Seconds, or null while Webamp has not measured it. */
  duration: number | null;
}

/** Shape of Webamp's PlaylistTrack that the queue needs. */
export interface PlaylistTrackLike {
  id: number;
  url: string;
  title?: string;
  artist?: string;
  defaultName: string | null;
  duration: number | null;
}

export function fromPlaylist(tracks: PlaylistTrackLike[]): QueueItem[] {
  return tracks.map((t) => ({
    id: t.id,
    url: t.url,
    title: t.title || t.defaultName || fileNameFromUrl(t.url),
    artist: t.artist || "",
    duration: t.duration,
  }));
}

/** Moves `id` by `delta` positions (negative = up); out-of-range moves clamp. */
export function moveId(order: number[], id: number, delta: number): number[] {
  const from = order.indexOf(id);
  if (from < 0 || delta === 0) return order.slice();
  const to = Math.min(order.length - 1, Math.max(0, from + delta));
  if (to === from) return order.slice();
  const out = order.slice();
  out.splice(from, 1);
  out.splice(to, 0, id);
  return out;
}

export function removeIds(order: number[], ids: number[]): number[] {
  const gone = new Set(ids);
  return order.filter((id) => !gone.has(id));
}

/** Total seconds of the measured tracks (unmeasured count as 0). */
export function totalDuration(items: QueueItem[]): number {
  return items.reduce((acc, t) => acc + (t.duration ?? 0), 0);
}

/**
 * Turns a Tauri asset URL back into the file path it came from
 * (`http://asset.localhost/C%3A%5CMusic%5Ca.flac` or `asset://localhost/...`).
 * Returns null for anything else (blob:, http music, ...).
 */
export function pathFromAssetUrl(url: string): string | null {
  const m = /^(?:https?:\/\/asset\.localhost|asset:\/\/localhost)\/(.+)$/i.exec(url);
  if (!m) return null;
  try {
    return decodeURIComponent(m[1]);
  } catch {
    return null;
  }
}

export function fileNameFromUrl(url: string): string {
  const path = pathFromAssetUrl(url) ?? url;
  const name = path.split(/[\\/]/).pop() ?? path;
  return name.replace(/\.[a-z0-9]{2,5}$/i, "");
}
