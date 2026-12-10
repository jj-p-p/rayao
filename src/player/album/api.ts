// Typed bridge to the album commands of the Rust shell (docs/05-edicion-y-ventanas.md).
// Paths are validated by the shell; errors arrive as Spanish text.

import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type { LibraryIndex } from "../types.ts";

export interface InspectedFlac {
  path: string;
  sizeBytes: number;
  /** Duration announced by STREAMINFO. */
  declaredSeconds: number;
  /** End of the last valid frame; null when it could not be measured. */
  audioEndSeconds: number | null;
  /** STREAMINFO carries an all-zero MD5: the encoder never finished. */
  md5Unset: boolean;
}

export interface AlbumInspection {
  folder: string;
  cue: { fileName: string; text: string } | null;
  flacs: InspectedFlac[];
}

export interface TrackEdit {
  path: string;
  set: Record<string, string>;
  remove: string[];
}

export type CoverEdit = { kind: "staged" } | null;

export interface AlbumEdit {
  folder: string;
  tracks: TrackEdit[];
  cover: CoverEdit;
  /** Files shown as not modifiable: the cover, which goes to the whole folder, skips them. */
  locked: string[];
  /** Creates folder.jpg/png only when none exists. */
  writeFolderImage: boolean;
}

export interface AlbumApplyResult {
  index: LibraryIndex;
  written: number;
  failed: Array<{ path: string; error: string }>;
}

export interface SplitProgress {
  percent: number;
  text: string;
}

/** Commands reject with plain text; everything else is an Error. */
export function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export const albumApi = {
  inspect: (folder: string) => invoke<AlbumInspection>("album_inspect", { folder }),
  /** Binary body: the shell validates the signature and keeps the last staged image. */
  coverStage: (bytes: ArrayBuffer) => invoke<{ mime: string; bytes: number }>("album_cover_stage", new Uint8Array(bytes)),
  /** The shell opens the image dialog and stages the pick; null when cancelled. */
  coverPick: () => invoke<{ mime: string; bytes: number } | null>("album_cover_pick"),
  /** The staged image, for the preview. */
  coverStaged: () => invoke<ArrayBuffer>("album_cover_staged"),
  applyEdit: (edit: AlbumEdit) => invoke<AlbumApplyResult>("album_apply_edit", { edit }),
  rescan: (folder: string) => invoke<LibraryIndex>("album_rescan", { folder }),
  setAside: (folder: string, path: string) => invoke<LibraryIndex>("album_set_aside", { folder, path }),
  /** The shell opens the FLAC dialog; null when cancelled. */
  addTrack: (folder: string, trackNumber: number, set: Record<string, string>) => invoke<LibraryIndex | null>("album_add_track", { folder, trackNumber, set }),
  split: (cuePath: string, trackTemplate: string, embedCover: boolean) => invoke<LibraryIndex>("album_split", { cuePath, trackTemplate, embedCover }),
  splitCancel: () => invoke<void>("album_split_cancel"),
};

export function onSplitProgress(handler: (p: SplitProgress) => void): Promise<UnlistenFn> {
  return listen<SplitProgress>("rayao://split", (evt) => handler(evt.payload));
}
