# ADR-0017: Rayao comes back as it was left on closing

Status: accepted, 2026-11-08.

## Context

The user asked that the chosen skin, what was playing and the window size be remembered. Until
now only the layout of the Winamp windows came back (ADR-0011). The skin came back only if it
was marked "default" (por defecto), a separate step that nobody expects.

## Decision

1. **Skin:** applying it is choosing it. `settings.defaultSkin` stores the one in use and the
   "Por defecto" (Default) button disappears.
2. **What was playing:** `player-session.json` stores paths, current track and position, with
   the same atomic writing as the layout. It is saved when the queue or the track changes,
   every 5 seconds while playing and on close. It comes back **paused**: opening an app must
   not start music on its own.
   - It is restored when there is an index, because that is what turns paths into tracks with
     their data.
   - What is no longer in the library is skipped. If it was the current track, the next one
     continues from the start. A track less than 3 seconds from the end comes back from the
     start.
   - "Escuchar ahora" (Listen now) at the end of a rip, or a click while loading, take
     priority.
   - Nothing is saved before restoring, or what is about to come back would be overwritten.
3. **Window:** `window-state.json`, written on close, with `src-tauri/src/window_state.rs`,
   without a plugin (replicate before depending). The window starts hidden and is shown
   already in place.
   - Minimized or maximized does not overwrite the normal size: Windows reports other values
     there.
   - If that position is no longer on any screen, the size is kept and not the place. It is
     required that the title bar can be grabbed: 120 x 30 px inside a monitor.

Together with this, a click on a disc in the library plays it and no longer opens a track
list: to pick one there are Winamp's list and Rayao's Queue ("Cola"), hidden by default.

## Consequences

- The window depends on `setup` getting to show it. A failure before that point already
  prevented the app from starting, so it adds no new failure mode.
- The saved position is lost if the app crashes before closing: accepted, because it only
  costs arranging the window once. The music's is saved every 5 seconds.
- Returning to the exact position depends on when the file finishes loading, and that cannot
  be tested with simulated audio: it stays in manual verification.
