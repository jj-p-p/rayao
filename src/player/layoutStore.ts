// Saves the Winamp arrangement while the user works: every change restarts a
// short timer, so a drag writes once when it ends. See ADR-0011.

import { invoke } from "@tauri-apps/api/core";
import { reportFrontendError } from "../diagnostics.ts";
import { parseLayout, type PlayerLayout } from "./webampLayout.ts";
import { latestOnly } from "./webampSync.ts";

const SAVE_DELAY_MS = 250;

let timer: number | null = null;
let pending: PlayerLayout | null = null;

const write = latestOnly<PlayerLayout>((layout) =>
  invoke<void>("player_layout_set", { layout }).catch((err) => {
    // Rayao keeps working with the layout in memory; the failure must stay readable.
    void reportFrontendError("player:layout", err);
  }),
);

/** The saved arrangement, or null on a first run or when the file is not usable. */
export async function loadLayout(): Promise<PlayerLayout | null> {
  try {
    return parseLayout(await invoke<unknown>("player_layout_get"));
  } catch (err) {
    void reportFrontendError("player:layout", err);
    return null;
  }
}

export function saveLayout(layout: PlayerLayout) {
  pending = layout;
  if (timer !== null) window.clearTimeout(timer);
  timer = window.setTimeout(flushLayout, SAVE_DELAY_MS);
}

/** Writes now whatever is waiting; closing the window must not lose the last drag. */
export function flushLayout() {
  if (timer !== null) window.clearTimeout(timer);
  timer = null;
  if (pending) write(pending);
  pending = null;
}
