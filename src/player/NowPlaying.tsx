import { convertFileSrc } from "@tauri-apps/api/core";
import { Icon } from "../components/Icon.tsx";
import { formatFormat } from "./format.ts";
import { coverSrc } from "./library.ts";
import type { Album, Track } from "./types.ts";

interface Props {
  track: Track | null;
  album: Album | null;
  onGoToAlbum: (album: Album) => void;
  /** Index timestamp: lets a replaced cover show up despite the webview's cache. */
  coverVersion?: string;
}

export function NowPlaying({ track, album, onGoToAlbum, coverVersion }: Props) {
  if (!track) {
    return (
      <div className="now-playing card empty">
        <Icon name="music" size={28} />
        <span className="small dim">Nada sonando</span>
      </div>
    );
  }
  const cover = album ? coverSrc(album, convertFileSrc, coverVersion) : null;
  return (
    <div className="now-playing card">
      {cover ? <img className="cover" src={cover} alt="" /> : <div className="cover placeholder"><Icon name="disc" size={36} /></div>}
      <div className="meta">
        <h3 title={track.title}>{track.title}</h3>
        <p className="artist">{track.artist}</p>
        <p className="small dim">
          {track.album}
          {track.year ? ` · ${track.year}` : ""}
        </p>
        <p className="small dim mono">{formatFormat(track)}</p>
        {album ? (
          <button className="btn small ghost" onClick={() => onGoToAlbum(album)}>
            <Icon name="disc" size={14} /> Ir al álbum
          </button>
        ) : null}
      </div>
    </div>
  );
}
