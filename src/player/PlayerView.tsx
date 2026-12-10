import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import { Icon } from "../components/Icon.tsx";
import { reportFrontendError } from "../diagnostics.ts";
import type { Settings } from "../settings.ts";
import { onLibraryProgress, onTaskbarAction, playerApi, setTaskbarPlaying } from "./api.ts";
import { findAlbumByFolder, sortTracks, toWebampTracks, trackForUrl } from "./library.ts";
import { LibraryPane } from "./LibraryPane.tsx";
import { AlbumManager, type AlbumManagerHandle } from "./album/AlbumManager.tsx";
import { LyricsPane } from "./LyricsPane.tsx";
import { EqPanel } from "./eq/EqPanel.tsx";
import { browserHttp, LyricsResolver, realClock } from "./lyrics.ts";
import { clampVolume, webampHost } from "./webampHost.ts";
import { defaultLayout, rescaleLayout } from "./webampLayout.ts";
import { flushLayout, loadLayout, saveLayout } from "./layoutStore.ts";
import { flushSession, loadSession, saveSession, SESSION_SAVE_MS } from "./sessionStore.ts";
import { captureSession, restorable } from "./session.ts";
import { nextScale, reconcileVolume, type VolumeState } from "./webampSync.ts";
import { Menu } from "../components/Menu.tsx";
import { Transport } from "./Transport.tsx";
import { NowPlaying } from "./NowPlaying.tsx";
import { QueuePane } from "./queue/QueuePane.tsx";
import type { M3uEntry } from "./queue/m3u.ts";
import { useShortcuts, type ShortcutAction } from "./shortcuts.ts";
import type { WebampTrack } from "./library.ts";
import { SkinGallery } from "./skins/SkinGallery.tsx";
import { skinsApi } from "./skins/api.ts";
import type { Album, LibraryIndex, LibraryProgress, Track } from "./types.ts";

interface Props {
  visible: boolean;
  settings: Settings;
  /** Folder of an album to scan for and play as soon as the view is ready (from "Escuchar ahora"). */
  pendingFolder: string | null;
  onPendingHandled: () => void;
  onSettings: (patch: Partial<Settings>) => void;
}


export function PlayerView({ visible, settings, pendingFolder, onPendingHandled, onSettings }: Props) {
  const stageRef = useRef<HTMLDivElement>(null);
  // Webamp gets a node of its own: React never renders children into it, so the two
  // React trees (ours and Webamp's) never fight over the same DOM parent.
  const hostRef = useRef<HTMLDivElement>(null);
  const [index, setIndex] = useState<LibraryIndex | null>(null);
  const [scanning, setScanning] = useState(false);
  const [progress, setProgress] = useState<LibraryProgress | null>(null);
  // The backend owns the library roots (library.json); this is only a mirror for the pane.
  const [roots, setRoots] = useState<string[]>([]);
  const [selectedAlbumId, setSelectedAlbumId] = useState<string | null>(null);
  const [sessionReady, setSessionReady] = useState(false);
  const [current, setCurrent] = useState<Track | null>(null);
  const [mounted, setMounted] = useState(webampHost.ready);
  const [milkdrop, setMilkdrop] = useState(webampHost.isMilkdropOpen());
  const [eqOpen, setEqOpen] = useState(false);
  const [muted, setMuted] = useState(false);
  const [error, setErrorState] = useState<string | null>(null);
  // Every message shown here also goes to the diagnostics log: a failure the user
  // sees must be readable afterwards (frontend.log), not only on screen.
  const setError = useCallback((message: string | null) => {
    setErrorState(message);
    if (message) void reportFrontendError("player", message);
  }, []);
  const indexRef = useRef(index);
  indexRef.current = index;

  const resolver = useMemo(
    () =>
      new LyricsResolver(
        { embedded: playerApi.embeddedLyrics, cacheGet: playerApi.cacheGet, cacheSet: playerApi.cacheSet },
        browserHttp,
        realClock,
        { useLrclib: settings.useLrclib },
      ),
    // A single instance; the flag is updated below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );
  useEffect(() => resolver.setUseLrclib(settings.useLrclib), [resolver, settings.useLrclib]);

  // ------------------------------------------------------------ biblioteca

  const scan = useCallback(async () => {
    setScanning(true);
    setError(null);
    try {
      const idx = await playerApi.scan();
      setIndex(idx);
      return idx;
    } catch (err) {
      setError("No se pudo escanear: " + (err instanceof Error ? err.message : String(err)));
      return null;
    } finally {
      setScanning(false);
      setProgress(null);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [idx, r] = await Promise.all([playerApi.get(), playerApi.rootsGet()]);
        if (cancelled) return;
        if (idx) setIndex(idx);
        // On first run the backend answers with its defaults (the user's Music folder and
        // the rip destination); afterwards it returns exactly what the user chose, even [].
        setRoots(r);
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
      }
    })();
    return () => {
      cancelled = true;
    };
    // Only on mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    let cancelled = false;
    let unlisten: (() => void) | null = null;
    onLibraryProgress((p) => setProgress(p)).then((u) => {
      if (cancelled) u();
      else unlisten = u;
    });
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, []);

  async function changeRoots(next: string[]) {
    const previous = roots;
    setRoots(next);
    try {
      await playerApi.rootsSet(next);
    } catch (err) {
      setRoots(previous);
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function addRoot() {
    try {
      const next = await playerApi.rootAdd();
      if (next) setRoots(next);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  // ------------------------------------------------------------ webamp

  useEffect(() => {
    if (!visible || !hostRef.current) return;
    const host = hostRef.current;
    let cancelled = false;
    (async () => {
      try {
        // The saved arrangement goes in at construction, so Milkdrop is born with its
        // final size. `milkdropOnStart` only decides a first run (ADR-0011).
        const scale = settings.webampScale;
        const saved = await loadLayout();
        if (cancelled) return;
        const layout = saved ? rescaleLayout(saved, scale) : defaultLayout(scale, settings.milkdropOnStart);
        await webampHost.mount(host, { layout });
        if (cancelled) return;
        setMounted(true);
        setMilkdrop(webampHost.isMilkdropOpen());
      } catch (err) {
        // Keep the stack: the on-screen message alone does not say where Webamp failed.
        void reportFrontendError("player:mount", err);
        setError("No se pudo iniciar el reproductor: " + (err instanceof Error ? err.message : String(err)));
      }
    })();
    return () => {
      cancelled = true;
    };
    // Mounted only once, when the view is shown for the first time.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible]);

  useEffect(() => {
    if (!mounted) return;
    return webampHost.onTrackChange(({ url }) => {
      setCurrent(url ? trackForUrl(indexRef.current, url, convertFileSrc) : null);
    });
  }, [mounted]);

  // Stable reader for the lyrics pane; it polls on its own so this view never
  // re-renders on playback ticks.
  const getPosition = useCallback(() => (webampHost.ready ? webampHost.timeElapsed() : 0), []);
  const seekTo = useCallback((s: number) => webampHost.seekTo(s), []);

  // The windows stay inside the stage whatever happens to it: another screen, a
  // resized window, the equalizer panel opening. The user's arrangement is kept and
  // comes back when there is room again (ADR-0011).
  useEffect(() => {
    if (!mounted || !stageRef.current) return;
    const stage = stageRef.current;
    webampHost.attachStage(stage);
    const ro = new ResizeObserver(() => webampHost.refit());
    ro.observe(stage);
    return () => ro.disconnect();
  }, [mounted]);

  // Whatever the user arranges survives a restart.
  useEffect(() => {
    if (!mounted) return;
    const off = webampHost.onLayoutChange(saveLayout);
    window.addEventListener("beforeunload", flushLayout);
    return () => {
      off();
      window.removeEventListener("beforeunload", flushLayout);
      flushLayout();
    };
  }, [mounted]);

  useEffect(() => {
    if (!mounted) return;
    webampHost.setDesktopVisible(visible);
  }, [mounted, visible]);

  // Volume has one value with two controls: the skin's slider and Rayao's. Webamp's
  // store is the truth; Rayao's control writes to it and mirrors it back. The ref holds
  // the value that is current between renders, so a fast drag never bounces.
  const volumeRef = useRef<VolumeState>({ volume: settings.volume, muted });

  const changeVolume = useCallback(
    (volume: number) => {
      volumeRef.current = { volume, muted: false };
      setMuted(false);
      webampHost.setVolume(volume);
      onSettings({ volume });
    },
    [onSettings],
  );

  const toggleMute = useCallback(() => {
    const next = !volumeRef.current.muted;
    volumeRef.current = { ...volumeRef.current, muted: next };
    setMuted(next);
    webampHost.setVolume(next ? 0 : volumeRef.current.volume);
  }, []);

  useEffect(() => {
    if (!mounted) return;
    webampHost.setVolume(volumeRef.current.volume);
    return webampHost.subscribe(() => {
      const next = reconcileVolume(webampHost.volume(), volumeRef.current);
      if (!next) return;
      volumeRef.current = next;
      setMuted(next.muted);
      onSettings({ volume: next.volume });
    });
  }, [mounted, onSettings]);

  // Window state that can change from either side: the skin's own buttons or Rayao's.
  const scaleRef = useRef(settings.webampScale);
  useEffect(() => {
    if (!mounted) return;
    return webampHost.subscribe(() => {
      setMilkdrop(webampHost.isMilkdropOpen());
    });
  }, [mounted]);

  useEffect(() => {
    if (!mounted) return;
    return webampHost.onScaleCycle(() => onSettings({ webampScale: nextScale(scaleRef.current) }));
  }, [mounted, onSettings]);

  useEffect(() => {
    if (!mounted || settings.webampScale === scaleRef.current) return;
    scaleRef.current = settings.webampScale;
    webampHost.setScale(settings.webampScale);
  }, [mounted, settings.webampScale]);

  const currentAlbum = useMemo(() => {
    if (!current || !index) return null;
    return index.albums.find((a) => a.tracks.some((t) => t.path === current.path)) ?? null;
  }, [current, index]);

  // A playlist file names paths; known ones keep their library metadata.
  const loadEntries = useCallback((entries: M3uEntry[]) => {
    const byPath = new Map<string, Track>();
    for (const a of indexRef.current?.albums ?? []) for (const t of a.tracks) byPath.set(t.path.toLowerCase(), t);
    const tracks: WebampTrack[] = entries.map((e) => {
      const known = byPath.get(e.path.toLowerCase());
      if (known) return toWebampTracks([known], convertFileSrc)[0];
      return { url: convertFileSrc(e.path), duration: e.duration ?? 0, metaData: { artist: e.artist ?? "", title: e.title ?? e.path.split(/[\\/]/).pop() ?? e.path } };
    });
    webampHost.setTracksToPlay(tracks);
  }, []);

  const playPause = useCallback(() => {
    if (webampHost.status() === "PLAYING") webampHost.pause();
    else webampHost.play();
  }, []);

  // The buttons on the taskbar thumbnail: they act on Webamp and show its state.
  useEffect(() => {
    if (!mounted) return;
    let cancelled = false;
    let unlisten: (() => void) | null = null;
    onTaskbarAction((action) => {
      if (action === "previous") webampHost.previous();
      else if (action === "next") webampHost.next();
      else playPause();
    }).then((u) => {
      if (cancelled) u();
      else unlisten = u;
    });
    let shown: boolean | null = null;
    const show = () => {
      const playing = webampHost.status() === "PLAYING";
      if (playing === shown) return;
      shown = playing;
      setTaskbarPlaying(playing).catch((err) => void reportFrontendError("player:taskbar", err));
    };
    show();
    const off = webampHost.subscribe(show);
    return () => {
      cancelled = true;
      unlisten?.();
      off();
    };
  }, [mounted, playPause]);

  const onShortcut = useCallback(
    (a: ShortcutAction) => {
      switch (a.type) {
        case "play-pause":
          playPause();
          break;
        case "seek":
          webampHost.seekBy(a.seconds);
          break;
        case "track":
          if (a.delta > 0) webampHost.next();
          else webampHost.previous();
          break;
        case "volume":
          changeVolume(clampVolume(volumeRef.current.volume + a.delta));
          break;
        case "mute":
          toggleMute();
          break;
        case "toggle-lyrics":
          onSettings({ showLyrics: !settings.showLyrics });
          break;
        case "toggle-queue":
          onSettings({ showQueuePane: !settings.showQueuePane });
          break;
      }
    },
    [onSettings, playPause, changeVolume, toggleMute, settings.showLyrics, settings.showQueuePane],
  );
  useShortcuts(visible && mounted, onShortcut);

  const playAlbum = useCallback((album: Album) => {
    webampHost.setTracksToPlay(toWebampTracks(sortTracks(album.tracks), convertFileSrc, album.coverPath, album.coverVersion));
    setSelectedAlbumId(album.id);
  }, []);

  const queueAlbum = useCallback((album: Album) => {
    webampHost.appendTracks(toWebampTracks(sortTracks(album.tracks), convertFileSrc, album.coverPath, album.coverVersion));
  }, []);

  // "Escuchar ahora" (Listen now) from the rip result.
  useEffect(() => {
    if (!pendingFolder || !mounted) return;
    let cancelled = false;
    (async () => {
      const idx = (await scan()) ?? indexRef.current;
      if (cancelled) return;
      const album = findAlbumByFolder(idx, pendingFolder);
      if (album) playAlbum(album);
      else setError("El álbum recién ripeado no aparece en la biblioteca. Revisa las carpetas de la biblioteca.");
      onPendingHandled();
    })();
    return () => {
      cancelled = true;
    };
  }, [pendingFolder, mounted, scan, playAlbum, onPendingHandled]);

  // ------------------------------------------------------------ skins

  const [skinsOpen, setSkinsOpen] = useState(false);
  const [skinLabel, setSkinLabel] = useState<string | null>(null);

  const applySkinBytes = useCallback(async (bytes: ArrayBuffer, label: string) => {
    webampHost.setSkinFromBytes(bytes);
    await webampHost.skinIsLoaded();
    setSkinLabel(label);
  }, []);

  const applyDefaultSkin = useCallback(async () => {
    webampHost.setDefaultSkin();
    await webampHost.skinIsLoaded();
    setSkinLabel(null);
  }, []);

  // What was playing comes back once, paused, as soon as the library can name its files.
  const sessionRestored = useRef(false);
  useEffect(() => {
    if (!mounted || !index || sessionRestored.current) return;
    sessionRestored.current = true;
    (async () => {
      const saved = await loadSession();
      // "Escuchar ahora" from a rip, or a click while this was loading, goes first.
      if (saved && !pendingFolder && webampHost.playlist().length === 0) {
        const albumOf = new Map<string, Album>();
        const byPath = new Map<string, Track>();
        for (const a of index.albums) for (const t of a.tracks) {
          byPath.set(t.path, t);
          albumOf.set(t.path, a);
        }
        const back = restorable(saved, (path) => byPath.get(path));
        if (back) {
          const tracks = back.tracks.flatMap((t) => {
            const album = albumOf.get(t.path);
            return toWebampTracks([t], convertFileSrc, album?.coverPath ?? null, album?.coverVersion);
          });
          webampHost.restoreQueue(tracks, back.current, back.seconds);
          setCurrent(back.tracks[back.current]);
          const album = albumOf.get(back.tracks[back.current].path);
          if (album) setSelectedAlbumId(album.id);
        }
      }
      // Only now: saving earlier would overwrite what was just about to come back.
      setSessionReady(true);
    })();
    // Only once per mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mounted, index]);

  useEffect(() => {
    if (!mounted || !sessionReady) return;
    const pathOf = (url: string) => trackForUrl(indexRef.current, url, convertFileSrc)?.path ?? null;
    const capture = () => captureSession(webampHost.playlist(), webampHost.currentTrackId(), webampHost.timeElapsed(), pathOf);
    let lastShape = "";
    const onChange = () => {
      const ids = webampHost.playlist().map((t) => t.id);
      const shape = ids.join(",") + "|" + webampHost.currentTrackId();
      if (shape === lastShape) return;
      lastShape = shape;
      saveSession(capture());
    };
    onChange();
    const off = webampHost.subscribe(onChange);
    const timer = window.setInterval(() => {
      if (webampHost.status() === "PLAYING") saveSession(capture());
    }, SESSION_SAVE_MS);
    const flush = () => {
      saveSession(capture());
      flushSession();
    };
    window.addEventListener("beforeunload", flush);
    return () => {
      off();
      window.clearInterval(timer);
      window.removeEventListener("beforeunload", flush);
    };
  }, [mounted, sessionReady]);

  // The skin in use comes back once, when Webamp is ready.
  const defaultApplied = useRef(false);
  useEffect(() => {
    if (!mounted || defaultApplied.current) return;
    defaultApplied.current = true;
    const file = settings.defaultSkin;
    if (!file) return;
    (async () => {
      try {
        const bytes = await skinsApi.read(file);
        await applySkinBytes(bytes, file.replace(/\.wsz$/i, ""));
      } catch (err) {
        setError("No se pudo volver a aplicar la skin: " + (err instanceof Error ? err.message : String(err)));
      }
    })();
  }, [mounted, settings.defaultSkin, applySkinBytes]);

  const albumManager = useRef<AlbumManagerHandle>(null);
  const [toolsAt, setToolsAt] = useState<{ x: number; y: number } | null>(null);
  const closeTools = useCallback(() => setToolsAt(null), []);
  const toolsButton = useRef<HTMLButtonElement>(null);

  return (
    <div className="player-layout" hidden={!visible}>
      <LibraryPane
        index={index}
        scanning={scanning}
        progress={progress}
        roots={roots}
        selectedAlbumId={selectedAlbumId}
        onScan={() => scan()}
        onRootsChange={changeRoots}
        onAddRoot={() => void addRoot()}
        onPlayAlbum={(a) => playAlbum(a)}
        onQueueAlbum={queueAlbum}
        onAlbumContextMenu={(album, at) => albumManager.current?.openMenu(album, at)}
      />
      <AlbumManager
        ref={albumManager}
        index={index}
        onIndex={setIndex}
        currentPath={current?.path ?? null}
        onBeforeSave={() => webampHost.stop()}
        onPlay={(a) => playAlbum(a)}
        onQueue={queueAlbum}
        trackTemplate={settings.trackTemplate}
        embedCover={settings.embedCover}
        saveCoverFile={settings.saveCoverFile}
      />

      <section className="stage-wrap">
        <Transport
          active={visible && mounted}
          current={current}
          volume={settings.volume}
          muted={muted}
          onVolume={changeVolume}
          onMute={toggleMute}
          tools={
            <>
              <button
                ref={toolsButton}
                className="btn icon"
                disabled={!mounted}
                aria-haspopup="menu"
                aria-expanded={toolsAt !== null}
                aria-label="Skins, Visualizer y Ecualizador"
                title="Skins, Visualizer y Ecualizador"
                onClick={(e) => {
                  const r = e.currentTarget.getBoundingClientRect();
                  setToolsAt(toolsAt ? null : { x: r.right, y: r.bottom + 4 });
                }}
              >
                <Icon name="settings" />
              </button>
              {toolsAt ? (
                <Menu
                  at={toolsAt}
                  anchor={toolsButton}
                  align="end"
                  label="Herramientas del reproductor"
                  onClose={closeTools}
                  items={[
                    { id: "skins", label: skinLabel ? "Skins: " + skinLabel : "Skins", icon: "skins", onSelect: () => setSkinsOpen(true) },
                    { id: "visualizer", label: "Visualizer", icon: "visualizer", checked: milkdrop, onSelect: () => webampHost.toggleMilkdrop() },
                    { id: "equalizer", label: "Ecualizador", icon: "equalizer", checked: eqOpen, onSelect: () => setEqOpen((o) => !o) },
                    { id: "queue", label: "Cola", icon: "queue", checked: settings.showQueuePane, separated: true, onSelect: () => onSettings({ showQueuePane: !settings.showQueuePane }) },
                { id: "size", label: `Tamaño: ${settings.webampScale}x`, icon: "skins", onSelect: () => onSettings({ webampScale: nextScale(settings.webampScale) }) },
                  ]}
                />
              ) : null}
            </>
          }
        />
        {mounted ? (
          <EqPanel
            open={eqOpen}
            store={webampHost.getStore()}
            current={current}
            albums={index?.albums ?? []}
            fallback={settings.eqFallback}
            onFallback={(eqFallback) => onSettings({ eqFallback })}
            onError={setError}
          />
        ) : null}
        <div ref={stageRef} className="webamp-stage">
          <div ref={hostRef} className="webamp-host" />
          {!mounted ? (
            <div className="stage-loading">
              <Icon name="spinner" className="spin" size={28} />
              <span className="small dim">Cargando Winamp...</span>
            </div>
          ) : null}
        </div>
        {error ? (
          <p className="small" style={{ color: "var(--err)" }} role="alert">
            {error}
          </p>
        ) : null}
        {settings.showQueuePane ? <QueuePane active={visible && mounted} onLoadPaths={loadEntries} /> : null}
      </section>

      <SkinGallery
        open={skinsOpen}
        onClose={() => setSkinsOpen(false)}
        onApply={applySkinBytes}
        onApplyDefault={applyDefaultSkin}
        defaultSkin={settings.defaultSkin}
        onDefaultSkin={(file) => onSettings({ defaultSkin: file })}
      />

      <div className="side">
        {settings.showNowPlaying ? <NowPlaying track={current} album={currentAlbum} onGoToAlbum={(a) => setSelectedAlbumId(a.id)} /> : null}
        {settings.showLyrics ? (
      <LyricsPane
        track={current}
        resolver={resolver}
        useLrclib={settings.useLrclib}
        getPosition={getPosition}
        active={visible && mounted}
        onSaveLrc={(t, lrc) => playerApi.saveLrc(t.path, lrc)}
        onSeek={seekTo}
      />
        ) : null}
      </div>
    </div>
  );
}
