import { useCallback, useEffect, useState } from "react";
import { open, save } from "@tauri-apps/plugin-dialog";
import { Icon } from "../../components/Icon.tsx";
import { formatTime } from "../library.ts";
import { webampHost } from "../webampHost.ts";
import { fromPlaylist, moveId, pathFromAssetUrl, totalDuration, type QueueItem } from "./queue.ts";
import { dirOf, parseM3u, serializeM3u, type M3uEntry } from "./m3u.ts";
import { playerApi } from "../api.ts";

interface Props {
  active: boolean;
  /** Resolves a file path to the track Webamp should play (URL + metadata). */
  onLoadPaths: (entries: M3uEntry[]) => void;
}

/**
 * The play queue: Webamp's playlist, mirrored and edited through its store.
 * Removing or reordering never interrupts the playing track (Webamp keeps
 * playing by track id, not by position).
 */
export function QueuePane({ active, onLoadPaths }: Props) {
  const [items, setItems] = useState<QueueItem[]>([]);
  const [currentId, setCurrentId] = useState<number | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [pendingOverwrite, setPendingOverwrite] = useState<{ path: string; text: string } | null>(null);

  const refresh = useCallback(() => {
    if (!webampHost.ready) return;
    setItems(fromPlaylist(webampHost.playlist()));
    setCurrentId(webampHost.currentTrackId());
  }, []);

  useEffect(() => {
    if (!active) return;
    refresh();
    const unsubscribe = webampHost.subscribe(refresh);
    const unlistenTrack = webampHost.onTrackChange(refresh);
    return () => {
      unsubscribe();
      unlistenTrack();
    };
  }, [active, refresh]);

  const order = items.map((i) => i.id);

  function move(id: number, delta: number) {
    webampHost.setTrackOrder(moveId(order, id, delta));
    refresh();
  }

  function remove(id: number) {
    webampHost.removeTracks([id]);
    refresh();
  }

  function clear() {
    webampHost.clearPlaylist();
    refresh();
  }

  function jump(index: number) {
    webampHost.setCurrentTrack(index);
    webampHost.play();
    refresh();
  }

  async function saveList() {
    const entries: M3uEntry[] = [];
    for (const it of items) {
      const path = pathFromAssetUrl(it.url);
      if (!path) continue; // blob: or remote tracks cannot be saved as paths
      entries.push({ path, title: it.title, artist: it.artist, duration: it.duration ?? undefined });
    }
    if (entries.length === 0) {
      setNotice("La cola no tiene pistas de archivo que guardar.");
      return;
    }
    try {
      const chosen = await save({ title: "Guardar lista", defaultPath: "lista.m3u8", filters: [{ name: "Lista M3U", extensions: ["m3u8", "m3u"] }] });
      if (!chosen) return;
      const text = serializeM3u(entries);
      try {
        await playerApi.playlistWrite(chosen, text, false);
        setNotice(`Lista guardada (${entries.length} pistas).`);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (/no se sobrescribe/i.test(msg)) setPendingOverwrite({ path: chosen, text });
        else setNotice(msg);
      }
    } catch {
      // cancelado
    }
  }

  async function confirmOverwrite() {
    if (!pendingOverwrite) return;
    try {
      await playerApi.playlistWrite(pendingOverwrite.path, pendingOverwrite.text, true);
      setNotice("Lista reemplazada.");
    } catch (err) {
      setNotice(err instanceof Error ? err.message : String(err));
    } finally {
      setPendingOverwrite(null);
    }
  }

  async function loadList() {
    try {
      const chosen = await open({ multiple: false, title: "Cargar lista", filters: [{ name: "Lista M3U", extensions: ["m3u8", "m3u"] }] });
      if (typeof chosen !== "string" || !chosen) return;
      const text = await playerApi.playlistRead(chosen);
      const entries = parseM3u(text, dirOf(chosen));
      if (entries.length === 0) {
        setNotice("La lista está vacía.");
        return;
      }
      onLoadPaths(entries);
      setNotice(`Lista cargada (${entries.length} pistas).`);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : String(err));
    }
  }

  return (
    <aside className="queue card">
      <div className="queue-head">
        <h3>Cola</h3>
        <span className="small dim grow">
          {items.length} {items.length === 1 ? "pista" : "pistas"} · {formatTime(totalDuration(items))}
        </span>
        <button className="btn icon ghost" onClick={loadList} aria-label="Cargar lista M3U" title="Cargar lista">
          <Icon name="folder" />
        </button>
        <button className="btn icon ghost" onClick={saveList} disabled={items.length === 0} aria-label="Guardar lista M3U" title="Guardar lista">
          <Icon name="save" />
        </button>
        <button className="btn icon ghost" onClick={clear} disabled={items.length === 0} aria-label="Vaciar cola" title="Vaciar cola">
          <Icon name="x" />
        </button>
      </div>

      {pendingOverwrite ? (
        <div className="notice warn small">
          Ya existe esa lista. <button className="btn small" onClick={confirmOverwrite}>Reemplazar</button>{" "}
          <button className="btn small ghost" onClick={() => setPendingOverwrite(null)}>Cancelar</button>
        </div>
      ) : null}
      {notice ? (
        <p className="small dim" role="status">
          {notice}
        </p>
      ) : null}

      {items.length === 0 ? (
        <p className="small dim">Reproduce o encola un álbum desde la biblioteca.</p>
      ) : (
        <ol className="queue-list">
          {items.map((it, i) => (
            <li key={it.id} className={it.id === currentId ? "current" : ""}>
              <button className="queue-main" onDoubleClick={() => jump(i)} title="Doble clic para reproducir">
                <span className="n mono small dim">{i + 1}</span>
                <span className="grow">
                  <span className="t">{it.title}</span>
                  {it.artist ? <span className="small dim"> · {it.artist}</span> : null}
                </span>
                <span className="mono small dim">{it.duration !== null ? formatTime(it.duration) : "--:--"}</span>
              </button>
              <span className="queue-actions">
                <button className="btn icon ghost" onClick={() => move(it.id, -1)} disabled={i === 0} aria-label="Subir" title="Subir">
                  <Icon name="chevron-up" size={14} />
                </button>
                <button className="btn icon ghost" onClick={() => move(it.id, 1)} disabled={i === items.length - 1} aria-label="Bajar" title="Bajar">
                  <Icon name="chevron-down" size={14} />
                </button>
                <button className="btn icon ghost" onClick={() => remove(it.id)} aria-label="Quitar" title="Quitar de la cola">
                  <Icon name="x" size={14} />
                </button>
              </span>
            </li>
          ))}
        </ol>
      )}
    </aside>
  );
}
