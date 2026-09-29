// Keyboard shortcuts of the listening mode.
//
// `shortcutFor` is pure so the mapping is testable; the hook wires it to the
// window and skips events that belong to text fields or to Winamp's own
// windows (which have their own hotkeys).

import { useEffect } from "react";

export type ShortcutAction =
  | { type: "play-pause" }
  | { type: "seek"; seconds: number }
  | { type: "track"; delta: 1 | -1 }
  | { type: "volume"; delta: number }
  | { type: "mute" }
  | { type: "toggle-lyrics" }
  | { type: "toggle-queue" };

export interface KeyEventLike {
  key: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  /** Tag name of the focused element, upper case (`INPUT`, `DIV`...). */
  targetTag?: string;
  /** True when the event started inside Winamp's own windows. */
  insideWebamp?: boolean;
  /** True when the focused element is editable (contenteditable). */
  editable?: boolean;
}

const TEXT_TAGS = new Set(["INPUT", "TEXTAREA", "SELECT"]);

export function shortcutFor(ev: KeyEventLike): ShortcutAction | null {
  if (ev.insideWebamp || ev.editable) return null;
  if (ev.targetTag && TEXT_TAGS.has(ev.targetTag)) return null;
  if (ev.altKey || ev.metaKey) return null;
  const ctrl = Boolean(ev.ctrlKey);
  switch (ev.key) {
    case " ":
    case "Spacebar":
      return ctrl ? null : { type: "play-pause" };
    case "ArrowRight":
      return ctrl ? { type: "track", delta: 1 } : { type: "seek", seconds: 5 };
    case "ArrowLeft":
      return ctrl ? { type: "track", delta: -1 } : { type: "seek", seconds: -5 };
    case "ArrowUp":
      return ctrl ? null : { type: "volume", delta: 5 };
    case "ArrowDown":
      return ctrl ? null : { type: "volume", delta: -5 };
    case "m":
    case "M":
      return ctrl ? null : { type: "mute" };
    case "l":
    case "L":
      return ctrl ? null : { type: "toggle-lyrics" };
    case "q":
    case "Q":
      return ctrl ? null : { type: "toggle-queue" };
    default:
      return null;
  }
}

/** Translates a DOM event into the pure shape. */
export function describeKeyEvent(e: KeyboardEvent): KeyEventLike {
  const target = e.target as HTMLElement | null;
  return {
    key: e.key,
    ctrlKey: e.ctrlKey,
    metaKey: e.metaKey,
    altKey: e.altKey,
    shiftKey: e.shiftKey,
    targetTag: target?.tagName?.toUpperCase(),
    insideWebamp: Boolean(target?.closest?.("#webamp, .webamp-desktop")),
    editable: Boolean(target?.isContentEditable),
  };
}

export function useShortcuts(enabled: boolean, handler: (a: ShortcutAction) => void) {
  useEffect(() => {
    if (!enabled) return;
    const onKey = (e: KeyboardEvent) => {
      const action = shortcutFor(describeKeyEvent(e));
      if (!action) return;
      e.preventDefault();
      handler(action);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [enabled, handler]);
}

/** For the help text in settings. */
export const SHORTCUT_HELP: [string, string][] = [
  ["Espacio", "reproducir o pausar"],
  ["Flecha izquierda / derecha", "saltar 5 segundos"],
  ["Ctrl + flechas", "pista anterior o siguiente"],
  ["Flecha arriba / abajo", "volumen"],
  ["M", "silencio"],
  ["L", "mostrar u ocultar la letra"],
  ["Q", "mostrar u ocultar la cola"],
];
