# Winamp windows and synced controls (ADR-0011). Sourced by scripts/mutation-check.sh.
# Quick re-check: MUTATION_FILTER='^A' bash scripts/mutation-check.sh

PLAYER="node src/player/player.test.ts >/dev/null 2>&1"
STATE="node src/state.test.ts >/dev/null 2>&1"
E2E="node scripts/e2e/player-e2e.mjs >/dev/null 2>&1"

echo "== Pista A: lógica pura de ventanas y controles"
run_mutation "A: doubled size applies to every window" src/player/webampLayout.ts \
  'const factor = canDouble(id) ? scale : 1;' 'const factor = scale;' "$PLAYER"
run_mutation "A: shaded windows keep their full height" src/player/webampLayout.ts \
  '(w.shade ? SHADE_HEIGHT : WINDOW_HEIGHT + w.size[1] * SEGMENT_HEIGHT)' '(WINDOW_HEIGHT + w.size[1] * SEGMENT_HEIGHT)' "$PLAYER"
run_mutation "A: closed windows push the group" src/player/webampLayout.ts \
  '    if (!w.open) continue;
    const size = windowPixelSize(id, w, scale);
    box = box' '    const size = windowPixelSize(id, w, scale);
    box = box' "$PLAYER"
run_mutation "A: fitting never moves the group as one" src/player/webampLayout.ts \
  'const groupFits = box.right - box.left <= stage.width && box.bottom - box.top <= stage.height;' 'const groupFits = false;' "$PLAYER"
run_mutation "A: group shift ignores the bottom edge" src/player/webampLayout.ts \
  'box.bottom > stage.height ? stage.height - box.bottom : 0' '0' "$PLAYER"
run_mutation "A: group shift ignores negative coordinates" src/player/webampLayout.ts \
  'const dx = box.left < 0 ? -box.left : box.right > stage.width' 'const dx = box.right > stage.width' "$PLAYER"
run_mutation "A: clamp lets a window fall off the right edge" src/player/webampLayout.ts \
  'x: clamp(position.x, 0, stage.width - size.width),' 'x: Math.max(position.x, 0),' "$PLAYER"
run_mutation "A: clamp lets a window fall off the bottom edge" src/player/webampLayout.ts \
  'y: clamp(position.y, 0, stage.height - size.height),' 'y: Math.max(position.y, 0),' "$PLAYER"
run_mutation "A: a window larger than the stage gets a negative position" src/player/webampLayout.ts \
  'return Math.min(Math.max(value, min), Math.max(min, max));' 'return Math.min(Math.max(value, min), max);' "$PLAYER"
run_mutation "A: moved windows are not brought back" src/player/webampLayout.ts \
  'windows[id] = { ...w, ...clampInto(w, windowPixelSize(id, w, layout.scale), stage) };' 'windows[id] = { ...w };' "$PLAYER"
run_mutation "A: rescale does not push what is below" src/player/webampLayout.ts \
  'y: windows[id].y + (w.y >= g.y + before.height ? dy : 0),' 'y: windows[id].y,' "$PLAYER"
run_mutation "A: rescale pushes windows that are not beside" src/player/webampLayout.ts \
  'x: windows[id].x + (w.x >= g.x + before.width && beside ? dx : 0),' 'x: windows[id].x + dx,' "$PLAYER"
run_mutation "A: layout accepts any scale" src/player/webampLayout.ts \
  'if (r.scale !== 1 && r.scale !== 2) return null;' '' "$PLAYER"
run_mutation "A: layout accepts missing windows" src/player/webampLayout.ts \
  'if (!w || !isCoordinate(w.x) || !isCoordinate(w.y)) return null;' 'if (!w) continue;' "$PLAYER"
run_mutation "A: layout accepts absurd coordinates" src/player/webampLayout.ts \
  'Math.abs(v) <= MAX_COORDINATE' 'true' "$PLAYER"
run_mutation "A: layout accepts absurd sizes" src/player/webampLayout.ts \
  '(v as number) <= MAX_SEGMENTS' 'true' "$PLAYER"
run_mutation "A: main window may stay closed" src/player/webampLayout.ts \
  'if (!windows.main.open) windows.main = { ...windows.main, open: true };' '' "$PLAYER"
run_mutation "A: Rayao fitting is taken for a user drag" src/player/webampLayout.ts \
  'const from = wasMoved ? g.position : desired.windows[id];' 'const from = g.position;' "$PLAYER"
run_mutation "A: a drag is never detected" src/player/webampLayout.ts \
  'const wasMoved = !samePosition(g.position, applied[id]);' 'const wasMoved = false;' "$PLAYER"
run_mutation "A: closed windows are saved as open" src/player/webampLayout.ts \
  'open: g.open, shade: Boolean(g.shade)' 'open: true, shade: Boolean(g.shade)' "$PLAYER"
run_mutation "A: closed windows reopen at start" src/player/webampLayout.ts \
  'closed: !w.open,' 'closed: false,' "$PLAYER"
run_mutation "A: muted 0 clears the saved volume" src/player/webampSync.ts \
  'if (state.muted) return storeVolume === 0 ? null : { volume: storeVolume, muted: false };' '' "$PLAYER"
run_mutation "A: moving the skin keeps the mute" src/player/webampSync.ts \
  'return storeVolume === 0 ? null : { volume: storeVolume, muted: false };' 'return storeVolume === 0 ? null : { volume: storeVolume, muted: true };' "$PLAYER"
run_mutation "A: menu does not flip at the right edge" src/components/menuLogic.ts \
  'if (x + menu.width + EDGE_GAP > viewport.width) x = anchor.x - menu.width;' '' "$PLAYER"
run_mutation "A: menu does not flip at the bottom edge" src/components/menuLogic.ts \
  'if (y + menu.height + EDGE_GAP > viewport.height) y = anchor.y - menu.height;' '' "$PLAYER"
run_mutation "A: menu focus lands on disabled items" src/components/menuLogic.ts \
  'if (!disabled[i]) return i;' 'return i;' "$PLAYER"
run_mutation "A: saved single-file rip style survives" src/settings.ts \
  'style: (v) => v === "tracks",' 'style: (v) => v === "tracks" || v === "image",' "$STATE"

echo "== Pista A: integración real con Webamp (Edge sin ventana)"
run_mutation "A e2e: host as small as the stage lets Webamp reset sizes" src/App.css \
  'width: 8192px;
  height: 8192px;' 'width: 100%;
  height: 100%;' "$E2E"
run_mutation "A e2e: positions not marked absolute before render" src/player/webampHost.ts \
  'storeOf(webamp).dispatch({ type: "UPDATE_WINDOW_POSITIONS", positions: this.applied, absolute: true });
      await webamp.renderInto(container);' 'await webamp.renderInto(container);' "$E2E"
run_mutation "A e2e: stage changes do not refit the windows" src/player/PlayerView.tsx \
  'const ro = new ResizeObserver(() => webampHost.refit());' 'const ro = new ResizeObserver(() => {});' "$E2E"
run_mutation "A e2e: the arrangement is not saved" src/player/PlayerView.tsx \
  'const off = webampHost.onLayoutChange(saveLayout);' 'const off = webampHost.onLayoutChange(() => {});' "$E2E"
run_mutation "A e2e: volume in Winamp does not reach Rayao" src/player/PlayerView.tsx \
  'const next = reconcileVolume(webampHost.volume(), volumeRef.current);' 'const next = null as VolumeState | null;' "$E2E"
run_mutation "A e2e: volume in Rayao does not reach Winamp" src/player/PlayerView.tsx \
  '      webampHost.setVolume(volume);
      onSettings({ volume });' '      onSettings({ volume });' "$E2E"
run_mutation "A e2e: the X of Winamp makes it disappear" src/player/webampHost.ts \
  'webamp.onClose(() => queueMicrotask(() => webamp.reopen()));' '' "$E2E"
run_mutation "A e2e: a resize past the edge stays clipped" src/player/webampHost.ts \
  '    this.refit();
  };' '  };' "$E2E"
run_mutation "A e2e: EQ on button is not mirrored" src/player/eq/EqPanel.tsx \
  'setOn(isEqOn(store));' '' "$E2E"
run_mutation "A e2e: taskbar buttons do nothing" src/player/PlayerView.tsx \
  'else if (action === "next") webampHost.next();' 'else if (action === "next") {}' "$E2E"
run_mutation "A e2e: taskbar middle button does not follow playback" src/player/PlayerView.tsx \
  'const off = webampHost.subscribe(show);' 'const off = () => {};' "$E2E"
run_mutation "A: layout writes overlap" src/player/webampSync.ts \
  'if (writing) waiting = { value };
    else run(value);' 'run(value);' "$PLAYER"
run_mutation "A: a piled-up layout write is lost" src/player/webampSync.ts \
  'if (waiting) {
        const next' 'if (false) {
        const next' "$PLAYER"
run_mutation "A: a lyric line is centered past the end of the list" src/player/lrc.ts \
  'Math.max(0, Math.min(top, Math.max(0, contentHeight - viewHeight)))' 'Math.max(0, top)' "$PLAYER"
run_mutation "A: the visualizer still draws the song title" src/player/webampSync.ts \
  'visualizer.launchSongTitleAnim = () => {};' '' "$PLAYER"
run_mutation "A: Webamp is created without the title filter" src/player/webampHost.ts \
  '__customMiddlewares: [() => withoutSongTitle()],' '' "$E2E"
run_mutation "session: the current track is not kept" src/player/session.ts \
  'if (t.id === currentId) current = paths.length;' '' "$PLAYER"
run_mutation "session: a track without a name shifts the current one" src/player/session.ts \
  'if (path === null) continue;' '' "$PLAYER"
run_mutation "session: a bad file is taken for a session" src/player/session.ts \
  'if (r.version !== 1 || !Array.isArray(r.paths) || !r.paths.every((p) => typeof p === "string")) return null;' '' "$PLAYER"
run_mutation "session: a current index out of range is kept" src/player/session.ts \
  'current >= 0 && current < r.paths.length ? current : -1' 'current' "$PLAYER"
run_mutation "session: a track that almost ended resumes at the end" src/player/session.ts \
  'session.seconds < track.durationSeconds - END_MARGIN_SECONDS ? session.seconds : 0' 'session.seconds' "$PLAYER"
run_mutation "session: a missing current track keeps the position" src/player/session.ts \
  'if (i === session.current) seconds =' 'seconds =' "$PLAYER"
run_mutation "session: it does not come back" src/player/PlayerView.tsx \
  'webampHost.restoreQueue(tracks, back.current, back.seconds);' '' "$E2E"
run_mutation "session: it starts playing by itself" src/player/webampHost.ts \
  'this.dispatch({ type: "BUFFER_TRACK", id });' 'this.dispatch({ type: "PLAY_TRACK", id });' "$E2E"
run_mutation "library: a click does not play the disc" src/player/LibraryPane.tsx \
  'onClick={() => props.onPlayAlbum(a)} aria-label={"Reproducir " + a.title}' 'aria-label={"Reproducir " + a.title}' "$E2E"
run_mutation "wheel: the direction is inverted" src/player/webampSync.ts \
  'value + (deltaY < 0 ? step : -step)' 'value + (deltaY < 0 ? -step : step)' "$PLAYER"
run_mutation "wheel: a horizontal gesture moves the value" src/player/webampSync.ts \
  'if (deltaY === 0) return value;' '' "$PLAYER"
run_mutation "wheel: the value can leave its range" src/player/webampSync.ts \
  'Math.min(max, Math.max(0, value + (deltaY < 0 ? step : -step)))' 'value + (deltaY < 0 ? step : -step)' "$PLAYER"
run_mutation "wheel: the volume slider ignores it" src/player/Transport.tsx \
  'volumeEl?.addEventListener("wheel", onVolumeWheel, { passive: false });' '' "$E2E"
run_mutation "wheel: the progress bar ignores it" src/player/Transport.tsx \
  'seekEl?.addEventListener("wheel", onSeekWheel, { passive: false });' '' "$E2E"
