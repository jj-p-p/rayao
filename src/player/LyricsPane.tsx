import { useEffect, useRef, useState } from "react";
import { Icon } from "../components/Icon.tsx";
import { activeLineIndex, parseLrc, type LrcDocument, centeredScrollTop } from "./lrc.ts";
import type { LyricsResolver, LyricsResult, LyricsSource } from "./lyrics.ts";
import type { Track } from "./types.ts";

interface Props {
  track: Track | null;
  resolver: LyricsResolver;
  useLrclib: boolean;
  /** Reads the playback position in seconds; polled here so only this pane re-renders. */
  getPosition: () => number;
  /** Whether the pane is on screen; polling stops when hidden. */
  active: boolean;
  onSaveLrc: (track: Track, lrc: string) => Promise<void>;
  /** Jump playback to a time (clicking a synced line). */
  onSeek: (seconds: number) => void;
}

const POLL_MS = 200;

function formatTime(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

const SOURCE_LABEL: Record<LyricsSource, string> = {
  embedded: "letra incrustada en el archivo",
  cache: "letra guardada en caché",
  lrclib: "letra de LRCLIB",
  none: "sin letra",
  error: "no se pudo consultar LRCLIB",
};

export function LyricsPane({ track, resolver, useLrclib, getPosition, active: paneActive, onSaveLrc, onSeek }: Props) {
  const [result, setResult] = useState<LyricsResult | null>(null);
  const [doc, setDoc] = useState<LrcDocument | null>(null);
  const [position, setPosition] = useState(0);
  const [loading, setLoading] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const listRef = useRef<HTMLOListElement>(null);
  const requestId = useRef(0);

  async function load(force: boolean) {
    if (!track) return;
    const id = ++requestId.current;
    setLoading(true);
    setError(null);
    setSaved(false);
    try {
      const r = await resolver.resolve(track, force);
      if (id !== requestId.current) return;
      setResult(r);
      const text = r.synced ?? r.plain;
      setDoc(text ? parseLrc(text) : null);
    } catch (err) {
      if (id !== requestId.current) return;
      setError(err instanceof Error ? err.message : String(err));
      setResult(null);
      setDoc(null);
    } finally {
      if (id === requestId.current) setLoading(false);
    }
  }

  useEffect(() => {
    setResult(null);
    setDoc(null);
    if (track) load(false);
    // Solo cuando cambia la pista.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [track?.path]);

  // Poll the position only while a synced lyric is on screen: the parent (and the
  // library list) never re-render because of playback ticks.
  const synced = Boolean(doc && doc.synced);
  useEffect(() => {
    if (!synced || !paneActive) return;
    setPosition(getPosition());
    const id = window.setInterval(() => setPosition(getPosition()), POLL_MS);
    return () => window.clearInterval(id);
  }, [synced, paneActive, getPosition, track?.path]);

  const active = doc && doc.synced ? activeLineIndex(doc.lines, position) : -1;

  useEffect(() => {
    const list = listRef.current;
    const el = active < 0 || !list ? undefined : (list.children[active] as HTMLElement | undefined);
    if (!list || !el) return;
    const lineTop = el.getBoundingClientRect().top - list.getBoundingClientRect().top + list.scrollTop;
    list.scrollTo({
      top: centeredScrollTop(lineTop, el.offsetHeight, list.clientHeight, list.scrollHeight),
      behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth",
    });
  }, [active]);

  async function save() {
    if (!track || !result || !(result.synced ?? result.plain)) return;
    try {
      await onSaveLrc(track, result.synced ?? result.plain ?? "");
      setSaved(true);
    } catch (err) {
      setError("No se pudo guardar el .lrc: " + (err instanceof Error ? err.message : String(err)));
    }
  }

  return (
    <aside className="lyrics card">
      <div className="lyrics-head">
        <h3>Letra</h3>
        {track ? (
          <span className="small dim grow" title={track.path}>
            {track.artist} · {track.title}
          </span>
        ) : (
          <span className="small dim grow">Nada sonando</span>
        )}
        <button className="btn icon ghost" onClick={() => load(true)} disabled={!track || loading} aria-label="Buscar la letra de nuevo" title="Buscar de nuevo">
          <Icon name={loading ? "spinner" : "refresh"} className={loading ? "spin" : undefined} />
        </button>
      </div>

      {!track ? <p className="small dim">Reproduce una pista de la biblioteca para ver su letra.</p> : null}
      {error ? <p className="small" style={{ color: "var(--err)" }}>{error}</p> : null}

      {track && result && !doc ? (
        <p className="small dim">
          {result.source === "error"
            ? "No se pudo consultar LRCLIB" + (result.error ? ": " + result.error : "") + ". Se reintenta en unos minutos o con el botón de buscar."
            : result.notFound
              ? useLrclib
                ? "LRCLIB no tiene esta canción. Puedes intentar de nuevo más tarde."
                : "Sin letra incrustada. Activa LRCLIB en ajustes para buscarla en línea."
              : "Sin letra."}
        </p>
      ) : null}

      {doc ? (
        <ol ref={listRef} className={"lyrics-lines" + (doc.synced ? " synced" : "")} aria-live="off">
          {doc.lines.map((l, i) =>
            doc.synced ? (
              <li key={i} className={i === active ? "active" : i < active ? "past" : ""}>
                <button
                  type="button"
                  className="lyric-line"
                  onClick={() => {
                    onSeek(l.time);
                    setPosition(l.time);
                  }}
                  title={"Saltar a " + formatTime(l.time)}
                >
                  {l.text || " "}
                </button>
              </li>
            ) : (
              <li key={i}>{l.text || " "}</li>
            ),
          )}
        </ol>
      ) : null}

      {result && doc ? (
        <div className="lyrics-foot">
          <span className="small dim">{SOURCE_LABEL[result.source]}{doc.synced ? ", sincronizada" : ""}</span>
          {result.source !== "embedded" ? (
            <button className="btn small" onClick={save} disabled={saved} title="Guarda la letra en un archivo .lrc junto a la pista">
              <Icon name="log" size={14} /> {saved ? "Guardado" : "Guardar .lrc"}
            </button>
          ) : null}
        </div>
      ) : null}
    </aside>
  );
}
