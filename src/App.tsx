import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import { api, isDeviceBlocked, onEngine, onEngineExit, type RipRequest } from "./engine.ts";
import { mergeSettings, type Settings } from "./settings.ts";
import { initialState, reducer } from "./state.ts";
import { Header } from "./components/Header.tsx";
import { EmptyState, type EmptyKind } from "./components/EmptyState.tsx";
import { DiscView } from "./components/DiscView.tsx";
import { OptionsPanel } from "./components/OptionsPanel.tsx";
import { RipView } from "./components/RipView.tsx";
import { ResultView } from "./components/ResultView.tsx";
import { SettingsDrawer } from "./components/SettingsDrawer.tsx";
import { Icon } from "./components/Icon.tsx";
import { PlayerView } from "./player/PlayerView.tsx";
import { ErrorBoundary } from "./components/ErrorBoundary.tsx";

/** Readable text color on top of the accent (black or white depending on luminance). */
function inkFor(hex: string): string {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return "#14100e";
  const n = parseInt(m[1], 16);
  const r = (n >> 16) & 255;
  const g = (n >> 8) & 255;
  const b = n & 255;
  const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return lum > 150 ? "#14100e" : "#ffffff";
}

function applyTheme(settings: Settings) {
  const root = document.documentElement;
  root.dataset.theme = settings.theme;
  root.style.setProperty("--accent", settings.accent);
  root.style.setProperty("--accent-ink", inkFor(settings.accent));
}

function errorMessage(err: unknown): string {
  if (typeof err === "string") return err;
  if (err instanceof Error) return err.message;
  return String(err);
}

export default function App() {
  const [state, dispatch] = useReducer(reducer, initialState);
  const [settingsOpen, setSettingsOpen] = useState(false);
  // The player mounts the first time it is shown and then stays mounted (one
  // Webamp instance per session); switching back to ripping only hides it.
  const [playerOpened, setPlayerOpened] = useState(false);
  const [pendingListenFolder, setPendingListenFolder] = useState<string | null>(null);
  const saveTimer = useRef<number | null>(null);
  const stateRef = useRef(state);
  stateRef.current = state;

  // ---------------------------------------------------------- arranque

  const scan = useCallback(async (letter: string) => {
    dispatch({ type: "scan-start" });
    try {
      const lookup = await api.lookup(letter);
      dispatch({ type: "lookup", lookup });
    } catch (err) {
      dispatch({ type: "error", text: errorMessage(err) });
    }
  }, []);

  const refresh = useCallback(async () => {
    try {
      const info = await api.info();
      dispatch({ type: "info", info });
      if (!info.engine_present) {
        dispatch({ type: "no-disc" });
        return;
      }
      const drives = await api.drives();
      dispatch({ type: "drives", drives });
      const current = stateRef.current.selectedDrive;
      const chosen = drives.find((d) => d.letter === current && d.hasAudio) ?? drives.find((d) => d.hasAudio);
      if (chosen) {
        if (current !== chosen.letter) dispatch({ type: "select-drive", letter: chosen.letter });
        await scan(chosen.letter);
      } else {
        dispatch({ type: "no-disc" });
      }
    } catch (err) {
      dispatch({ type: "error", text: errorMessage(err) });
    }
  }, [scan]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const info = await api.info();
        if (cancelled) return;
        dispatch({ type: "info", info });
        const raw = await api.loadSettings();
        if (cancelled) return;
        const settings = mergeSettings(raw, info.music_dir);
        dispatch({ type: "settings", settings, loaded: true });
        applyTheme(settings);
      } catch (err) {
        dispatch({ type: "error", text: errorMessage(err) });
        return;
      }
      await refresh();
    })();
    return () => {
      cancelled = true;
    };
    // Only on mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    // `listen()` resolves asynchronously: if the cleanup runs first (StrictMode
    // mounts, cleans up and remounts), it must unsubscribe as soon as the unlisten arrives.
    let cancelled = false;
    const unlisteners: Array<() => void> = [];
    const track = (p: Promise<() => void>) =>
      p.then((u) => {
        if (cancelled) u();
        else unlisteners.push(u);
      });
    track(onEngine((event) => dispatch({ type: "engine", event, at: Date.now() })));
    track(onEngineExit((code) => dispatch({ type: "engine-exit", code, at: Date.now() })));
    return () => {
      cancelled = true;
      for (const u of unlisteners) u();
    };
  }, []);

  // ---------------------------------------------------------- ajustes

  const updateSettings = useCallback((patch: Partial<Settings>) => {
    const next = { ...stateRef.current.settings, ...patch };
    dispatch({ type: "settings", settings: next });
    applyTheme(next);
    if (saveTimer.current) window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(() => {
      api.saveSettings(next).catch(() => {
        // Without persistence the app is not blocked; the setting stays alive in memory.
      });
    }, 400);
  }, []);

  const saveSettings = useCallback(
    async (settings: Settings) => {
      dispatch({ type: "settings", settings });
      applyTheme(settings);
      try {
        await api.saveSettings(settings);
      } catch (err) {
        dispatch({ type: "error", text: "No se pudieron guardar los ajustes: " + errorMessage(err) });
      }
      setSettingsOpen(false);
    },
    [],
  );

  // ---------------------------------------------------------- acciones

  async function startRip() {
    const s = stateRef.current;
    if (!s.meta || !s.selectedDrive) return;
    const request: RipRequest = {
      drive: s.selectedDrive,
      outDir: s.settings.outDir,
      mode: s.settings.mode,
      speed: s.settings.speed,
      testAndCopy: s.settings.testAndCopy,
      style: s.settings.style,
      autoRepair: s.settings.autoRepair,
      submitToCtdb: s.settings.submitToCtdb,
      eject: s.settings.eject,
      folderTemplate: s.settings.folderTemplate,
      trackTemplate: s.settings.trackTemplate,
      flacLevel: s.settings.flacLevel,
      embedCover: s.settings.embedCover,
      saveCoverFile: s.settings.saveCoverFile,
      embedLog: s.settings.embedLog,
      writeLog: s.settings.writeLog,
      meta: s.meta,
    };
    dispatch({ type: "rip-start", at: Date.now(), testAndCopy: s.settings.testAndCopy });
    try {
      await api.startRip(request);
    } catch (err) {
      dispatch({ type: "error", text: errorMessage(err) });
    }
  }

  async function startRepair() {
    const done = stateRef.current.done;
    if (!done?.cuePath) return;
    dispatch({ type: "repair-start", at: Date.now(), cuePath: done.cuePath });
    try {
      await api.startRepair(done.cuePath);
    } catch (err) {
      dispatch({ type: "error", text: errorMessage(err) });
    }
  }

  async function pause() {
    try {
      await api.control("pause");
      dispatch({ type: "pause-toggle" });
    } catch (err) {
      dispatch({ type: "error", text: errorMessage(err) });
    }
  }

  async function stop() {
    dispatch({ type: "stop-requested" });
    try {
      await api.control("stop");
    } catch (err) {
      dispatch({ type: "error", text: errorMessage(err) });
    }
  }

  function retryFromError() {
    const back = state.phaseBeforeError;
    if (back === "done" && state.done) {
      dispatch({ type: "engine", event: state.done, at: Date.now() });
    } else {
      refresh();
    }
  }

  // ---------------------------------------------------------- modo

  const mode = state.settingsLoaded ? state.settings.uiMode : "rip";
  const listening = mode === "listen";
  useEffect(() => {
    if (listening) setPlayerOpened(true);
  }, [listening]);

  const setMode = useCallback(
    (next: "rip" | "listen") => {
      if (next === stateRef.current.settings.uiMode) return;
      updateSettings({ uiMode: next });
    },
    [updateSettings],
  );

  const listenNow = useCallback(
    (folder: string) => {
      setPendingListenFolder(folder);
      setMode("listen");
    },
    [setMode],
  );

  // ---------------------------------------------------------- render

  const busy = state.phase === "scanning" || state.phase === "ripping" || state.phase === "repairing";
  const selected = state.drives.find((d) => d.letter === state.selectedDrive);

  let body: React.ReactNode;
  if (state.phase === "error") {
    const blocked = isDeviceBlocked(state.error ?? undefined);
    body = blocked ? (
      <EmptyState kind="blocked" enginePath={state.info?.engine_path} driveError={state.error ?? undefined} onRefresh={refresh} />
    ) : (
      <div className="empty">
        <div className="icon-wrap">
          <Icon name="alert" size={40} />
        </div>
        <h1>Algo salió mal</h1>
        <p>{state.error}</p>
        {state.errorDetail ? (
          <details className="adv guide">
            <summary>Detalle técnico</summary>
            <pre className="preview" style={{ whiteSpace: "pre-wrap", textAlign: "left" }}>
              {state.errorDetail}
            </pre>
          </details>
        ) : null}
        <button className="btn primary" onClick={retryFromError}>
          <Icon name="refresh" /> Reintentar
        </button>
      </div>
    );
  } else if (state.phase === "scanning") {
    body = <EmptyState kind="scanning" onRefresh={refresh} />;
  } else if (state.phase === "idle") {
    let kind: EmptyKind = "no-disc";
    if (state.info && !state.info.engine_present) kind = "no-engine";
    else if (state.drives.length === 0) kind = "no-drives";
    else if (selected && isDeviceBlocked(selected.error)) kind = "blocked";
    else if (selected && selected.hasDisc && !selected.hasAudio) kind = "no-audio";
    body = <EmptyState kind={kind} enginePath={state.info?.engine_path} driveError={selected?.error} onRefresh={refresh} />;
  } else if (state.phase === "ready" && state.lookup && state.meta) {
    body = (
      <div className="grid-2">
        <DiscView
          lookup={state.lookup}
          meta={state.meta}
          releaseIndex={state.releaseIndex}
          variousArtists={state.variousArtists}
          compact={state.settings.compactTracks}
          onSelectRelease={(index) => dispatch({ type: "select-release", index })}
          onEditMeta={(patch) => dispatch({ type: "edit-meta", patch })}
          onEditTrack={(index, patch) => dispatch({ type: "edit-track", index, patch })}
          onVariousArtists={(value) => dispatch({ type: "various-artists", value })}
          onAddReleases={(releases, tocId) => dispatch({ type: "add-releases", releases, tocId })}
        />
        <OptionsPanel
          settings={state.settings}
          lookup={state.lookup}
          canRip={Boolean(state.settings.outDir.trim()) && Boolean(state.selectedDrive)}
          onChange={updateSettings}
          onRip={startRip}
        />
      </div>
    );
  } else if (state.phase === "ripping" || state.phase === "repairing") {
    body = <RipView state={state} meta={state.meta} onPause={pause} onStop={stop} />;
  } else if (state.phase === "done" && state.done) {
    body = (
      <ResultView
        state={state}
        done={state.done}
        showAdvanced={state.settings.showAdvancedStats}
        onRepair={startRepair}
        onAnother={() => {
          dispatch({ type: "reset" });
          refresh();
        }}
        onListen={listenNow}
      />
    );
  } else {
    body = <EmptyState kind="no-disc" onRefresh={refresh} />;
  }

  return (
    <div className="app">
      <Header
        drives={state.drives}
        selectedDrive={state.selectedDrive}
        enginePresent={state.info ? state.info.engine_present : null}
        busy={busy}
        mode={mode}
        onMode={setMode}
        onSelectDrive={(letter) => {
          dispatch({ type: "select-drive", letter });
          const d = state.drives.find((x) => x.letter === letter);
          if (d?.hasAudio) scan(letter);
          else dispatch({ type: "no-disc" });
        }}
        onRefresh={refresh}
        onOpenSettings={() => setSettingsOpen(true)}
      />
      <main className={"main" + (listening ? " main-player" : "")}>
        {listening ? null : <ErrorBoundary area="ripeo">{body}</ErrorBoundary>}
        {playerOpened && state.settingsLoaded ? (
          <ErrorBoundary area="reproductor" onLeave={() => setMode("rip")} leaveLabel="Volver a Ripear">
            <PlayerView
              visible={listening}
              settings={state.settings}
              pendingFolder={pendingListenFolder}
              onPendingHandled={() => setPendingListenFolder(null)}
              onSettings={updateSettings}
            />
          </ErrorBoundary>
        ) : null}
      </main>
      <SettingsDrawer
        open={settingsOpen}
        settings={state.settings}
        musicDir={state.info?.music_dir ?? ""}
        meta={state.meta}
        onClose={() => setSettingsOpen(false)}
        onSave={saveSettings}
      />
    </div>
  );
}
