// Contract with the Rust shell for the player module (mirrors src-tauri).
// JSON fields are camelCase on both sides.

export interface Track {
  path: string;
  title: string;
  artist: string;
  album: string;
  albumArtist: string | null;
  year: string | null;
  trackNumber: number | null;
  discNumber: number | null;
  durationSeconds: number;
  sampleRate: number;
  bitsPerSample: number;
  channels: number;
  hasLyrics: boolean;
}

export interface Album {
  id: string;
  artist: string;
  title: string;
  year: string;
  folder: string;
  coverPath: string | null;
  /** Changes with the image: its cached file keeps its name. Absent in an older index. */
  coverVersion?: string | null;
  tracks: Track[];
}

export interface LibraryIndex {
  scannedAt: string;
  roots: string[];
  albums: Album[];
}

export interface LibraryProgress {
  scanned: number;
  total: number;
  current: string;
}

export interface EmbeddedLyrics {
  plain: string | null;
  synced: string | null;
}
