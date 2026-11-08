import { useCallback, useImperativeHandle, useState, type Ref } from "react";
import { openPath, revealItemInDir } from "@tauri-apps/plugin-opener";
import { Icon } from "../../components/Icon.tsx";
import { Menu, type MenuEntry } from "../../components/Menu.tsx";
import type { Point } from "../../components/menuLogic.ts";
import { findAlbumByFolder } from "../library.ts";
import type { Album, LibraryIndex } from "../types.ts";
import { AlbumEditor, type EditorStart } from "./AlbumEditor.tsx";
import { albumApi, errorText } from "./api.ts";
import "./album.css";

export interface AlbumManagerHandle {
  openMenu: (album: Album, at: Point) => void;
}

interface Props {
  ref?: Ref<AlbumManagerHandle>;
  index: LibraryIndex | null;
  onIndex: (index: LibraryIndex) => void;
  /** Path of the track that is sounding, if any. */
  currentPath: string | null;
  /** Stops playback before the album's files are rewritten or moved. */
  onBeforeSave: () => void | Promise<void>;
  onPlay: (album: Album) => void;
  onQueue: (album: Album) => void;
  trackTemplate: string;
  embedCover: boolean;
  saveCoverFile: boolean;
}

/** Context menu of the library's albums and the editor it opens. Renders nothing until used. */
export function AlbumManager({ ref, index, onIndex, currentPath, onBeforeSave, onPlay, onQueue, trackTemplate, embedCover, saveCoverFile }: Props) {
  const [menu, setMenu] = useState<{ album: Album; at: Point } | null>(null);
  const [editor, setEditor] = useState<{ album: Album; start: EditorStart } | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  useImperativeHandle(ref, () => ({ openMenu: (album, at) => setMenu({ album, at }) }), []);

  const closeMenu = useCallback(() => setMenu(null), []);
  const closeEditor = useCallback(() => setEditor(null), []);

  async function rescan(album: Album) {
    setMessage(null);
    try {
      onIndex(await albumApi.rescan(album.folder));
    } catch (err) {
      setMessage("No se pudo volver a leer el disco: " + errorText(err));
    }
  }

  async function openFolder(album: Album) {
    setMessage(null);
    try {
      await openPath(album.folder);
    } catch {
      try {
        await revealItemInDir(album.folder);
      } catch (err) {
        setMessage("No se pudo abrir la carpeta: " + errorText(err));
      }
    }
  }

  function items(album: Album): MenuEntry[] {
    // The menu may outlive a rescan: edit what the index holds now.
    const latest = () => findAlbumByFolder(index, album.folder) ?? album;
    return [
      { id: "play", label: "Reproducir", icon: "play", onSelect: () => onPlay(latest()) },
      { id: "queue", label: "Agregar a la cola", icon: "queue", onSelect: () => onQueue(latest()) },
      { id: "edit", label: "Editar información", icon: "edit", separated: true, onSelect: () => setEditor({ album: latest(), start: "edit" }) },
      { id: "cover", label: "Cambiar portada", icon: "image", onSelect: () => setEditor({ album: latest(), start: "cover" }) },
      { id: "search", label: "Buscar en internet", icon: "search", onSelect: () => setEditor({ album: latest(), start: "search" }) },
      { id: "rescan", label: "Volver a leer del disco", icon: "refresh", onSelect: () => void rescan(album) },
      { id: "folder", label: "Abrir carpeta", icon: "folder", separated: true, onSelect: () => void openFolder(album) },
    ];
  }

  return (
    <>
      {menu ? <Menu at={menu.at} label={`Acciones de ${menu.album.title}`} items={items(menu.album)} onClose={closeMenu} /> : null}
      {editor ? (
        <AlbumEditor
          key={editor.album.folder}
          album={editor.album}
          start={editor.start}
          coverVersion={index?.scannedAt}
          currentPath={currentPath}
          onBeforeSave={onBeforeSave}
          onIndex={onIndex}
          onClose={closeEditor}
          trackTemplate={trackTemplate}
          embedCover={embedCover}
          saveCoverFile={saveCoverFile}
        />
      ) : null}
      {message ? (
        <div className="notice err ae-toast" role="alert">
          <Icon name="alert" />
          <div className="grow">{message}</div>
          <button className="btn icon ghost" onClick={() => setMessage(null)} aria-label="Cerrar el aviso">
            <Icon name="x" size={14} />
          </button>
        </div>
      ) : null}
    </>
  );
}
