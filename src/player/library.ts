// Pure helpers over the library index: grouping, search, ordering and the
// conversion to Webamp tracks.

import type { Album, LibraryIndex, Track } from "./types.ts";

export interface ArtistGroup {
  artist: string;
  albums: Album[];
}

function key(s: string): string {
  return s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .trim();
}

/** Sort key that ignores a leading article ("The Smiths" sorts under S). */
export function sortName(s: string): string {
  return key(s).replace(/^(the|los|las|el|la|le|les)\s+/, "");
}

export function groupByArtist(albums: Album[]): ArtistGroup[] {
  const groups = new Map<string, ArtistGroup>();
  for (const a of albums) {
    const k = key(a.artist) || "?";
    let g = groups.get(k);
    if (!g) {
      g = { artist: a.artist || "Artista desconocido", albums: [] };
      groups.set(k, g);
    }
    g.albums.push(a);
  }
  const out = Array.from(groups.values());
  for (const g of out) g.albums.sort((x, y) => (x.year || "9999").localeCompare(y.year || "9999") || sortName(x.title).localeCompare(sortName(y.title)));
  out.sort((x, y) => sortName(x.artist).localeCompare(sortName(y.artist)));
  return out;
}

/** Case- and accent-insensitive search over artist, album and track titles. */
export function filterAlbums(albums: Album[], query: string): Album[] {
  const q = key(query);
  if (!q) return albums;
  const terms = q.split(/\s+/).filter(Boolean);
  return albums.filter((a) => {
    const hay = [a.artist, a.title, a.year, ...a.tracks.map((t) => t.title)].map(key).join(" ");
    return terms.every((t) => hay.includes(t));
  });
}

export function sortTracks(tracks: Track[]): Track[] {
  return [...tracks].sort(
    (a, b) => (a.discNumber ?? 1) - (b.discNumber ?? 1) || (a.trackNumber ?? 0) - (b.trackNumber ?? 0) || a.path.localeCompare(b.path),
  );
}

export function findAlbumByFolder(index: LibraryIndex | null, folder: string): Album | null {
  if (!index) return null;
  const norm = (p: string) => p.replace(/[\\/]+$/, "").replace(/\//g, "\\").toLowerCase();
  const target = norm(folder);
  return index.albums.find((a) => norm(a.folder) === target) ?? null;
}

export interface WebampTrack {
  url: string;
  duration: number;
  metaData: { artist: string; title: string; album?: string; albumArtUrl?: string };
}

/** Converts library tracks to Webamp tracks; `toUrl` is convertFileSrc in the app. */
export function toWebampTracks(tracks: Track[], toUrl: (path: string) => string, coverPath: string | null = null, coverVersion?: string | null): WebampTrack[] {
  const cover = coverSrc({ coverPath, coverVersion }, toUrl) ?? undefined;
  return tracks.map((t) => ({
    url: toUrl(t.path),
    duration: t.durationSeconds,
    metaData: {
      artist: t.artist || t.albumArtist || "",
      title: t.title || t.path.split(/[\\/]/).pop() || "",
      album: t.album || undefined,
      albumArtUrl: cover,
    },
  }));
}

/**
 * URL of an album cover. The path does not change when the cover is replaced and
 * the webview caches by URL, so the index timestamp goes in as a version.
 */
export function coverSrc(album: Pick<Album, "coverPath" | "coverVersion">, toUrl: (path: string) => string): string | null {
  if (!album.coverPath) return null;
  const url = toUrl(album.coverPath);
  return album.coverVersion ? `${url}?v=${encodeURIComponent(album.coverVersion)}` : url;
}

/**
 * Where a context menu opens. The menu key and Shift+F10 fire the same event
 * with no pointer position, so the menu then opens over the element itself.
 */
export function contextMenuPoint(clientX: number, clientY: number, rect: { left: number; top: number; width: number; height: number }): { x: number; y: number } {
  if (clientX !== 0) return { x: clientX, y: clientY };
  return { x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top + rect.height / 2) };
}

/** Finds the library track that a Webamp track URL came from. */
export function trackForUrl(index: LibraryIndex | null, url: string, toUrl: (path: string) => string): Track | null {
  if (!index) return null;
  for (const a of index.albums) for (const t of a.tracks) if (toUrl(t.path) === url) return t;
  return null;
}

export function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `${m}:${String(s).padStart(2, "0")}`;
}

export function albumDuration(a: Album): number {
  return a.tracks.reduce((acc, t) => acc + (t.durationSeconds || 0), 0);
}
