// Saves what is playing, the way layoutStore saves the windows: a burst of changes writes
// once, one write at a time. See ADR-0017.

import { invoke } from "@tauri-apps/api/core";
import { reportFrontendError } from "../diagnostics.ts";
import { parseSession, type PlayerSession } from "./session.ts";
import { latestOnly } from "./webampSync.ts";

/** While music plays the position is saved this often; a crash loses at most this much. */
export const SESSION_SAVE_MS = 5000;
const SAVE_DELAY_MS = 300;

let timer: number | null = null;
let pending: PlayerSession | null = null;

const write = latestOnly<PlayerSession>((session) =>
  invoke<void>("player_session_set", { session }).catch((err) => {
    void reportFrontendError("player:session", err);
  }),
);

export async function loadSession(): Promise<PlayerSession | null> {
  try {
    return parseSession(await invoke<unknown>("player_session_get"));
  } catch (err) {
    void reportFrontendError("player:session", err);
    return null;
  }
}

export function saveSession(session: PlayerSession) {
  pending = session;
  if (timer !== null) window.clearTimeout(timer);
  timer = window.setTimeout(flushSession, SAVE_DELAY_MS);
}

export function flushSession() {
  if (timer !== null) window.clearTimeout(timer);
  timer = null;
  if (pending) write(pending);
  pending = null;
}
