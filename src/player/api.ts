// Typed bridge to the player commands of the Rust shell.

import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type { EmbeddedLyrics, LibraryIndex, LibraryProgress } from "./types.ts";
import type { EqProfiles } from "./eq/model.ts";

export const playerApi = {
  rootsGet: () => invoke<string[]>("library_roots_get"),
  rootsSet: (roots: string[]) => invoke<void>("library_roots_set", { roots }),
  scan: () => invoke<LibraryIndex>("library_scan"),
  get: () => invoke<LibraryIndex | null>("library_get"),
  embeddedLyrics: (path: string) => invoke<EmbeddedLyrics | null>("track_lyrics_embedded", { path }),
  cacheGet: (key: string) => invoke<string | null>("lyrics_cache_get", { key }),
  cacheSet: (key: string, value: string) => invoke<void>("lyrics_cache_set", { key, value }),
  /** Binary transfer (tauri::ipc::Response on the Rust side): no JSON array of numbers. */
  readSkin: (path: string) => invoke<ArrayBuffer>("read_skin_file", { path }),
  saveLrc: (path: string, lrc: string) => invoke<void>("save_lrc_next_to_track", { path, lrc }),
  // Equalizer profiles (ADR-0009)
  eqProfilesGet: () => invoke<EqProfiles>("eq_profiles_get"),
  eqProfilesSet: (profiles: EqProfiles) => invoke<void>("eq_profiles_set", { profiles }),
  eqExportApo: (path: string, text: string) => invoke<void>("eq_export_apo", { path, text }),
  eqImportFile: (path: string) => invoke<string>("eq_import_file", { path }),
  /** `overwrite` is only sent true after the user confirmed replacing an existing list. */
  playlistWrite: (path: string, text: string, overwrite: boolean) => invoke<void>("playlist_write", { path, text, overwrite }),
  playlistRead: (path: string) => invoke<string>("playlist_read", { path }),
};

export function onLibraryProgress(handler: (p: LibraryProgress) => void): Promise<UnlistenFn> {
  return listen<LibraryProgress>("rayao://library-progress", (evt) => handler(evt.payload));
}
