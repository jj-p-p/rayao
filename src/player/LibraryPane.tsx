import { useMemo, useState } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { Icon } from "../components/Icon.tsx";
import { albumDuration, contextMenuPoint, coverSrc, filterAlbums, formatTime, groupByArtist, sortTracks } from "./library.ts";
import type { Album, LibraryIndex, LibraryProgress, Track } from "./types.ts";

interface Props {
  index: LibraryIndex | null;
  scanning: boolean;
  progress: LibraryProgress | null;
  roots: string[];
  selectedAlbumId: string | null;
  currentTrackPath: string | null;
  onScan: () => void;
  onRootsChange: (roots: string[]) => void;
  onPlayAlbum: (album: Album) => void;
  onQueueAlbum: (album: Album) => void;
  onPlayTrack: (album: Album, track: Track) => void;
  onSelectAlbum: (album: Album | null) => void;
  /** Right click, menu key or Shift+F10 on an album row. */
  onAlbumContextMenu?: (album: Album, at: { x: number; y: number }) => void;
}

export function LibraryPane(props: Props) {
  const { index, scanning, progress, roots, selectedAlbumId, currentTrackPath } = props;
  const [query, setQuery] = useState("");
  const [showRoots, setShowRoots] = useState(false);

  const albums = useMemo(() => filterAlbums(index?.albums ?? [], query), [index, query]);
  const groups = useMemo(() => groupByArtist(albums), [albums]);
  const selected = index?.albums.find((a) => a.id === selectedAlbumId) ?? null;

  async function addRoot() {
    try {
      const chosen = await open({ directory: true, multiple: false, title: "Carpeta de música" });
      if (typeof chosen === "string" && chosen && !roots.includes(chosen)) props.onRootsChange([...roots, chosen]);
    } catch {
      // cancelado
    }
  }

  return (
    <aside className="library card">
      <div className="library-head">
        <h3>Biblioteca</h3>
        <button className="btn icon" onClick={props.onScan} disabled={scanning} aria-label="Escanear carpetas" title="Escanear">
          <Icon name={scanning ? "spinner" : "refresh"} className={scanning ? "spin" : undefined} />
        </button>
        <button className="btn icon" onClick={() => setShowRoots((s) => !s)} aria-pressed={showRoots} aria-label="Carpetas de la biblioteca" title="Carpetas">
          <Icon name="folder" />
        </button>
      </div>

      {showRoots ? (
        <div className="roots">
          {roots.length === 0 ? <p className="small dim">Sin carpetas. Agrega la carpeta donde Rayao guarda tus rips.</p> : null}
          <ul>
            {roots.map((r) => (
              <li key={r}>
                <span className="mono small grow" title={r}>
                  {r}
                </span>
                <button className="btn icon ghost" onClick={() => props.onRootsChange(roots.filter((x) => x !== r))} aria-label={"Quitar " + r}>
                  <Icon name="x" size={14} />
                </button>
              </li>
            ))}
          </ul>
          <button className="btn" onClick={addRoot}>
            <Icon name="folder" /> Agregar carpeta
          </button>
        </div>
      ) : null}

      <input className="input" placeholder="Buscar artista, álbum o pista" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Buscar en la biblioteca" />

      {scanning && progress ? (
        <p className="small dim" aria-live="polite">
          Escaneando {progress.scanned}/{progress.total}: {progress.current.split(/[\\/]/).pop()}
        </p>
      ) : null}

      {!index && !scanning ? <p className="small dim">Pulsa escanear para leer tus carpetas.</p> : null}
      {index && albums.length === 0 && !scanning ? <p className="small dim">Nada coincide.</p> : null}

      <div className="library-list">
        {groups.map((g) => (
          <section key={g.artist}>
            <h4>{g.artist}</h4>
            {g.albums.map((a) => (
              <div
                key={a.id}
                className={"album-row" + (a.id === selectedAlbumId ? " selected" : "")}
                onContextMenu={(e) => {
                  if (!props.onAlbumContextMenu) return;
                  e.preventDefault();
                  props.onAlbumContextMenu(a, contextMenuPoint(e.clientX, e.clientY, e.currentTarget.getBoundingClientRect()));
                }}
              >
                <button className="album-main" onClick={() => props.onSelectAlbum(a.id === selectedAlbumId ? null : a)} aria-expanded={a.id === selectedAlbumId}>
                  {a.coverPath ? <img className="thumb" src={coverSrc(a, convertFileSrc) ?? undefined} alt="" /> : <span className="thumb placeholder"><Icon name="disc" size={16} /></span>}
                  <span className="grow">
                    <span className="title">{a.title}</span>
                    <span className="small dim">
                      {a.year ? a.year + " · " : ""}
                      {a.tracks.length} {a.tracks.length === 1 ? "pista" : "pistas"}
                      <br />
                      {formatTime(albumDuration(a))}
                    </span>
                  </span>
                </button>
                <button className="btn icon ghost" onClick={() => props.onPlayAlbum(a)} aria-label={"Reproducir " + a.title} title="Reproducir">
                  <Icon name="play" size={16} />
                </button>
                <button className="btn icon ghost" onClick={() => props.onQueueAlbum(a)} aria-label={"Agregar a la cola " + a.title} title="Agregar a la cola">
                  <Icon name="plus" size={16} />
                </button>
              </div>
            ))}
          </section>
        ))}
      </div>

      {selected ? (
        <div className="album-tracks">
          <h4>
            {selected.artist} · {selected.title}
          </h4>
          <ol>
            {sortTracks(selected.tracks).map((t) => (
              <li key={t.path} className={t.path === currentTrackPath ? "playing" : ""}>
                <button onClick={() => props.onPlayTrack(selected, t)}>
                  <span className="num mono">{t.trackNumber ?? "-"}</span>
                  <span className="grow">{t.title}</span>
                  {t.hasLyrics ? <Icon name="log" size={12} title="Con letra incrustada" /> : null}
                  <span className="mono small dim">{formatTime(t.durationSeconds)}</span>
                </button>
              </li>
            ))}
          </ol>
        </div>
      ) : null}
    </aside>
  );
}
