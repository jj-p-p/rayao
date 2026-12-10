// Typed bridge to the player commands of the Rust shell.

import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type { EmbeddedLyrics, LibraryIndex, LibraryProgress } from "./types.ts";
import type { EqProfiles } from "./eq/model.ts";

/** A file the user picked in a native dialog opened by the shell, with its text. */
export interface PickedText {
  path: string;
  text: string;
}

export const playerApi = {
  rootsGet: () => invoke<string[]>("library_roots_get"),
  /** Only keeps or drops existing roots; adding goes through `rootAdd`. */
  rootsSet: (roots: string[]) => invoke<void>("library_roots_set", { roots }),
  /** The shell opens the folder picker; resolves to the new list, or null when cancelled. */
  rootAdd: () => invoke<string[] | null>("library_root_add"),
  /** Opens a library folder in the file manager (the shell checks it is inside the library). */
  openFolder: (folder: string) => invoke<void>("open_album_folder", { folder }),
  scan: () => invoke<LibraryIndex>("library_scan"),
  get: () => invoke<LibraryIndex | null>("library_get"),
  embeddedLyrics: (path: string) => invoke<EmbeddedLyrics | null>("track_lyrics_embedded", { path }),
  cacheGet: (key: string) => invoke<string | null>("lyrics_cache_get", { key }),
  cacheSet: (key: string, value: string) => invoke<void>("lyrics_cache_set", { key, value }),
  saveLrc: (path: string, lrc: string) => invoke<void>("save_lrc_next_to_track", { path, lrc }),
  // Equalizer profiles (ADR-0009)
  eqProfilesGet: () => invoke<EqProfiles>("eq_profiles_get"),
  eqProfilesSet: (profiles: EqProfiles) => invoke<void>("eq_profiles_set", { profiles }),
  /** The shell opens the save dialog (which asks before replacing); false when cancelled. */
  eqExportApo: (text: string) => invoke<boolean>("eq_export_apo", { text }),
  /** The shell opens the file dialog; null when cancelled. */
  eqImportFile: () => invoke<PickedText | null>("eq_import_file"),
  /** The shell opens the save dialog (which asks before replacing); false when cancelled. */
  playlistWrite: (text: string) => invoke<boolean>("playlist_write", { text }),
  playlistRead: () => invoke<PickedText | null>("playlist_read"),
};

export type TaskbarAction = "previous" | "toggle" | "next";

/** Clicks on the buttons of the taskbar thumbnail (ADR-0015). */
export function onTaskbarAction(handler: (action: TaskbarAction) => void): Promise<UnlistenFn> {
  return listen<{ action: TaskbarAction }>("rayao://taskbar", (evt) => handler(evt.payload.action));
}

/** The middle button shows pause while music plays and play otherwise. */
export function setTaskbarPlaying(playing: boolean): Promise<void> {
  return invoke<void>("taskbar_set_playing", { playing });
}

export function onLibraryProgress(handler: (p: LibraryProgress) => void): Promise<UnlistenFn> {
  return listen<LibraryProgress>("rayao://library-progress", (evt) => handler(evt.payload));
}
