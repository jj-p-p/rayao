import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Icon } from "../components/Icon.tsx";
import { formatTime } from "./library.ts";
import { webampHost, type MediaStatus } from "./webampHost.ts";
import { WHEEL_SEEK_SECONDS, WHEEL_VOLUME_STEP, wheelStep } from "./webampSync.ts";
import type { Track } from "./types.ts";

interface Props {
  /** Polling only runs while the view is on screen. */
  active: boolean;
  current: Track | null;
  volume: number;
  muted: boolean;
  onVolume: (v: number) => void;
  onMute: () => void;
  /** The player's tools, at the end of the bar. */
  tools?: ReactNode;
}

const POLL_MS = 250;

/** Rayao's own transport bar, mirroring Webamp's state (the skin keeps its controls). */
export function Transport({ active, current, volume, muted, onVolume, onMute, tools }: Props) {
  const [status, setStatus] = useState<MediaStatus>("STOPPED");
  const [position, setPosition] = useState(0);
  const [shuffle, setShuffle] = useState(false);
  const [repeat, setRepeat] = useState(false);

  const refresh = useCallback(() => {
    if (!webampHost.ready) return;
    setStatus(webampHost.status());
    setPosition(webampHost.timeElapsed());
    setShuffle(webampHost.isShuffle());
    setRepeat(webampHost.isRepeat());
  }, []);

  useEffect(() => {
    if (!active) return;
    refresh();
    const id = window.setInterval(refresh, POLL_MS);
    return () => window.clearInterval(id);
  }, [active, refresh]);

  const duration = current?.durationSeconds ?? 0;

  // The wheel moves both sliders. Listeners of our own: React's are passive, and the
  // column behind them must not scroll while the value changes.
  const seekRef = useRef<HTMLDivElement>(null);
  const volumeRef = useRef<HTMLInputElement>(null);
  const latest = useRef({ volume, onVolume, duration, position });
  latest.current = { volume, onVolume, duration, position };
  useEffect(() => {
    const onVolumeWheel = (e: WheelEvent) => {
      e.preventDefault();
      const { volume: now, onVolume: set } = latest.current;
      set(wheelStep(now, e.deltaY, WHEEL_VOLUME_STEP, 100));
    };
    const onSeekWheel = (e: WheelEvent) => {
      e.preventDefault();
      const { duration: total, position: at } = latest.current;
      if (total <= 0) return;
      const target = wheelStep(at, e.deltaY, WHEEL_SEEK_SECONDS, total);
      webampHost.seekTo(target);
      setPosition(target);
    };
    const volumeEl = volumeRef.current;
    const seekEl = seekRef.current;
    volumeEl?.addEventListener("wheel", onVolumeWheel, { passive: false });
    seekEl?.addEventListener("wheel", onSeekWheel, { passive: false });
    return () => {
      volumeEl?.removeEventListener("wheel", onVolumeWheel);
      seekEl?.removeEventListener("wheel", onSeekWheel);
    };
  }, []);

  const progress = duration > 0 ? Math.min(1, position / duration) : 0;

  function seekFromEvent(e: React.MouseEvent<HTMLDivElement>) {
    if (duration <= 0) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const ratio = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
    webampHost.seekTo(ratio * duration);
    setPosition(ratio * duration);
  }

  const playing = status === "PLAYING";

  return (
    <div className="transport card" role="group" aria-label="Transporte">
      <div className="transport-group">
      <button className="btn icon ghost" onClick={() => { webampHost.previous(); refresh(); }} aria-label="Pista anterior" title="Pista anterior (Ctrl + izquierda)">
        <Icon name="prev" />
      </button>
      <button className="btn icon primary" onClick={() => { if (playing) webampHost.pause(); else webampHost.play(); refresh(); }} aria-label={playing ? "Pausar" : "Reproducir"} title="Reproducir o pausar (espacio)">
        <Icon name={playing ? "pause" : "play"} />
      </button>
      <button className="btn icon ghost" onClick={() => { webampHost.stop(); refresh(); }} aria-label="Detener" title="Detener">
        <Icon name="stop" />
      </button>
      <button className="btn icon ghost" onClick={() => { webampHost.next(); refresh(); }} aria-label="Pista siguiente" title="Pista siguiente (Ctrl + derecha)">
        <Icon name="next" />
      </button>
      </div>

      <div className="transport-now">
        <span className="transport-title small dim" aria-live="polite" title={current ? `${current.artist} · ${current.title}` : undefined}>
          {current ? `${current.artist} · ${current.title}` : "Nada sonando"}
        </span>
        <div className="transport-progress">
      <span className="small mono dim time">{formatTime(position)}</span>
      <div ref={seekRef} className="seek" role="slider" aria-label="Posición" aria-valuemin={0} aria-valuemax={Math.round(duration)} aria-valuenow={Math.round(position)} tabIndex={0} onClick={seekFromEvent}>
        <div className="seek-fill" style={{ width: `${progress * 100}%` }} />
      </div>
      <span className="small mono dim time">{formatTime(duration)}</span>
        </div>
      </div>

      <div className="transport-group">
      <button className="btn icon ghost" onClick={() => { webampHost.toggleShuffle(); refresh(); }} aria-pressed={shuffle} aria-label="Aleatorio" title="Aleatorio">
        <Icon name="shuffle" />
      </button>
      <button className="btn icon ghost" onClick={() => { webampHost.toggleRepeat(); refresh(); }} aria-pressed={repeat} aria-label="Repetir" title="Repetir">
        <Icon name="repeat" />
      </button>
      </div>

      <div className="transport-group">
      <button className="btn icon ghost" onClick={onMute} aria-pressed={muted} aria-label={muted ? "Quitar silencio" : "Silencio"} title="Silencio (M)">
        <Icon name={muted || volume === 0 ? "mute" : "volume"} />
      </button>
      <input ref={volumeRef} type="range" className="volume-range" min={0} max={100} step={1} value={muted ? 0 : volume} aria-label="Volumen" title="Volumen (rueda del mouse o flechas arriba y abajo)" onChange={(e) => onVolume(Number(e.target.value))} />
      <span className="small mono dim time">{muted ? 0 : volume}%</span>
      </div>

      {tools ? <div className="transport-group transport-tools">{tools}</div> : null}
    </div>
  );
}
