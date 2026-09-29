import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { Icon } from "../components/Icon.tsx";
import type { Settings } from "../settings.ts";
import { onLibraryProgress, playerApi } from "./api.ts";
import { findAlbumByFolder, sortTracks, toWebampTracks, trackForUrl } from "./library.ts";
import { LibraryPane } from "./LibraryPane.tsx";
import { LyricsPane } from "./LyricsPane.tsx";
import { EqPanel } from "./eq/EqPanel.tsx";
import { browserHttp, LyricsResolver, realClock } from "./lyrics.ts";
import { webampHost } from "./webampHost.ts";
import type { Album, LibraryIndex, LibraryProgress, Track } from "./types.ts";

interface Props {
  visible: boolean;
  settings: Settings;
  /** Folder of an album to scan for and play as soon as the view is ready (from "Escuchar ahora"). */
  pendingFolder: string | null;
  onPendingHandled: () => void;
  onSettings: (patch: Partial<Settings>) => void;
}

const MAX_RECENT_SKINS = 8;

export function PlayerView({ visible, settings, pendingFolder, onPendingHandled, onSettings }: Props) {
  const stageRef = useRef<HTMLDivElement>(null);
  const [index, setIndex] = useState<LibraryIndex | null>(null);
  const [scanning, setScanning] = useState(false);
  const [progress, setProgress] = useState<LibraryProgress | null>(null);
  // The backend owns the library roots (library.json); this is only a mirror for the pane.
  const [roots, setRoots] = useState<string[]>([]);
  const [selectedAlbumId, setSelectedAlbumId] = useState<string | null>(null);
  const [current, setCurrent] = useState<Track | null>(null);
  const [mounted, setMounted] = useState(webampHost.ready);
  const [milkdrop, setMilkdrop] = useState(webampHost.isMilkdropOpen());
  const [eqOpen, setEqOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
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
    // Una sola instancia; el flag se actualiza abajo.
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
    // Solo al montar.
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

  // ------------------------------------------------------------ webamp

  useEffect(() => {
    if (!visible || !stageRef.current) return;
    let cancelled = false;
    webampHost
      .mount(stageRef.current, { milkdrop: settings.milkdropOnStart, doubleSize: settings.webampScale === 2 })
      .then(() => {
        if (cancelled) return;
        setMounted(true);
        setMilkdrop(webampHost.isMilkdropOpen());
      })
      .catch((err) => setError("No se pudo iniciar el reproductor: " + (err instanceof Error ? err.message : String(err))));
    return () => {
      cancelled = true;
    };
    // Se monta una sola vez, cuando la vista se muestra por primera vez.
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

  // Webamp draws its windows on a desktop element attached to document.body, in
  // page coordinates: keep them glued to the stage and hide them with the view.
  useEffect(() => {
    if (!mounted || !stageRef.current) return;
    const stage = stageRef.current;
    const place = () => webampHost.positionWindows(stage);
    place();
    const ro = new ResizeObserver(place);
    ro.observe(stage);
    window.addEventListener("resize", place);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", place);
    };
  }, [mounted, milkdrop]);

  useEffect(() => {
    if (!mounted) return;
    webampHost.setDesktopVisible(visible);
  }, [mounted, visible]);

  // Volume: applied on mount and persisted in settings.
  useEffect(() => {
    if (mounted) webampHost.setVolume(settings.volume);
  }, [mounted, settings.volume]);

  const playAlbum = useCallback((album: Album, from?: Track) => {
    const tracks = sortTracks(album.tracks);
    const start = from ? Math.max(0, tracks.findIndex((t) => t.path === from.path)) : 0;
    const ordered = [...tracks.slice(start), ...tracks.slice(0, start)];
    webampHost.setTracksToPlay(toWebampTracks(ordered, convertFileSrc, album.coverPath));
    setSelectedAlbumId(album.id);
  }, []);

  const queueAlbum = useCallback((album: Album) => {
    webampHost.appendTracks(toWebampTracks(sortTracks(album.tracks), convertFileSrc, album.coverPath));
  }, []);

  // "Escuchar ahora" desde el resultado del ripeo.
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

  async function loadSkinFromPath(path: string) {
    try {
      const bytes = await playerApi.readSkin(path);
      webampHost.setSkinFromBytes(bytes);
      await webampHost.skinIsLoaded();
      const recent = [path, ...settings.recentSkins.filter((p) => p !== path)].slice(0, MAX_RECENT_SKINS);
      onSettings({ recentSkins: recent });
    } catch (err) {
      setError("No se pudo cargar la skin: " + (err instanceof Error ? err.message : String(err)));
    }
  }

  async function pickSkin() {
    try {
      const chosen = await open({ multiple: false, title: "Skin de Winamp", filters: [{ name: "Skin de Winamp", extensions: ["wsz", "zip"] }] });
      if (typeof chosen === "string" && chosen) await loadSkinFromPath(chosen);
    } catch {
      // cancelado
    }
  }

  function toggleMilkdrop() {
    webampHost.toggleMilkdrop();
    setMilkdrop(webampHost.isMilkdropOpen());
  }

  const skinName = (p: string) => p.split(/[\\/]/).pop() ?? p;

  return (
    <div className="player-layout" hidden={!visible}>
      <LibraryPane
        index={index}
        scanning={scanning}
        progress={progress}
        roots={roots}
        selectedAlbumId={selectedAlbumId}
        currentTrackPath={current?.path ?? null}
        onScan={() => scan()}
        onRootsChange={changeRoots}
        onPlayAlbum={(a) => playAlbum(a)}
        onQueueAlbum={queueAlbum}
        onPlayTrack={(a, t) => playAlbum(a, t)}
        onSelectAlbum={(a) => setSelectedAlbumId(a?.id ?? null)}
      />

      <section className="stage-wrap">
        <div className="stage-bar">
          <button className="btn" onClick={pickSkin} disabled={!mounted}>
            <Icon name="folder" /> Cargar skin
          </button>
          {settings.recentSkins.length > 0 ? (
            <select className="input" style={{ width: "auto" }} value="" onChange={(e) => e.target.value && loadSkinFromPath(e.target.value)} aria-label="Skins recientes" disabled={!mounted}>
              <option value="">Skins recientes</option>
              {settings.recentSkins.map((p) => (
                <option key={p} value={p}>
                  {skinName(p)}
                </option>
              ))}
            </select>
          ) : null}
          <button className="btn" onClick={toggleMilkdrop} disabled={!mounted} aria-pressed={milkdrop}>
            <Icon name="music" /> {milkdrop ? "Ocultar Milkdrop" : "Milkdrop"}
          </button>
          <button className="btn" onClick={() => setEqOpen((o) => !o)} disabled={!mounted} aria-pressed={eqOpen} aria-controls="eq-panel">
            <Icon name="settings" /> Ecualizador
          </button>
          <label className="volume">
            <Icon name="music" size={14} />
            <input
              type="range"
              min={0}
              max={100}
              step={1}
              value={settings.volume}
              disabled={!mounted}
              aria-label="Volumen"
              onChange={(e) => onSettings({ volume: Number(e.target.value) })}
            />
            <span className="small dim mono">{settings.volume}%</span>
          </label>
          <span className="grow" />
          {current ? (
            <span className="small dim" aria-live="polite">
              {current.artist} · {current.title}
            </span>
          ) : null}
        </div>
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
      </section>

      <LyricsPane
        track={current}
        resolver={resolver}
        useLrclib={settings.useLrclib}
        getPosition={getPosition}
        active={visible && mounted}
        onSaveLrc={(t, lrc) => playerApi.saveLrc(t.path, lrc)}
        onSeek={seekTo}
      />
    </div>
  );
}
