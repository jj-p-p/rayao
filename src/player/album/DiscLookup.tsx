import { useMemo, useState } from "react";
import { Icon } from "../../components/Icon.tsx";
import type { ReleaseDto, TocDto } from "../../engine.ts";
import { errorText } from "./api.ts";
import { rankCandidates, sharedMusicBrainzClient, tocQuery, toReleaseDto, type MbCandidate, type MusicBrainzClient } from "./musicbrainz.ts";
import "./album.css";

/** Text search returns no tracks, so each hit costs one more paced request: keep it short. */
const MAX_DETAILS = 5;

interface Props {
  toc: TocDto | undefined;
  artist: string;
  album: string;
  /** `tocId` is the disc the search was asked about, which may no longer be in the drive. */
  onAddReleases: (releases: ReleaseDto[], tocId: string | undefined) => void;
  client?: MusicBrainzClient;
}

function knownOrEmpty(value: string): string {
  return value === "Artista desconocido" || value === "Álbum desconocido" ? "" : value;
}

/** Rip screen: looks the disc up by its table of contents, then by text. Only on request. */
export function DiscLookup({ toc, artist, album, onAddReleases, client }: Props) {
  const mb = useMemo(() => client ?? sharedMusicBrainzClient(), [client]);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showText, setShowText] = useState(false);
  const [textArtist, setTextArtist] = useState("");
  const [textAlbum, setTextAlbum] = useState("");

  const audioTracks = toc ? toc.tracks.filter((t) => t.isAudio) : [];
  const count = audioTracks.length;
  const durations = audioTracks.map((t) => t.seconds);

  function add(candidates: MbCandidate[]): number {
    const releases = rankCandidates(candidates, count, durations)
      .map((c) => toReleaseDto(c, count, durations))
      .filter((r): r is ReleaseDto => r !== null);
    if (releases.length > 0) onAddReleases(releases, toc?.tocId);
    return releases.length;
  }

  function askForText() {
    setTextArtist((v) => v || knownOrEmpty(artist));
    setTextAlbum((v) => v || knownOrEmpty(album));
    setShowText(true);
  }

  async function searchToc() {
    setError(null);
    setMessage(null);
    const query = toc ? tocQuery(toc) : null;
    if (!query) {
      askForText();
      return;
    }
    setBusy("Consultando por tabla de contenidos");
    try {
      const added = add(await mb.byToc(query));
      if (added > 0) {
        setMessage(added === 1 ? "Se agregó 1 edición de MusicBrainz." : `Se agregaron ${added} ediciones de MusicBrainz.`);
        setShowText(false);
      } else {
        setMessage("MusicBrainz no reconoce esta tabla de contenidos. Prueba por artista y álbum.");
        askForText();
      }
    } catch (err) {
      setError("No se pudo consultar MusicBrainz: " + errorText(err));
      askForText();
    } finally {
      setBusy(null);
    }
  }

  async function searchText() {
    setError(null);
    setMessage(null);
    setBusy("Buscando");
    try {
      const hits = await mb.search(textArtist, textAlbum);
      // Only a disc with this CD's track count can tag this CD.
      const fitting = hits.filter((c) => c.media.some((m) => m.trackCount === count)).slice(0, MAX_DETAILS);
      const full: MbCandidate[] = [];
      for (let i = 0; i < fitting.length; i++) {
        setBusy(`Leyendo la edición ${i + 1} de ${fitting.length}`);
        full.push(await mb.release(fitting[i].id));
      }
      const added = add(full);
      if (added > 0) setMessage(added === 1 ? "Se agregó 1 edición de MusicBrainz." : `Se agregaron ${added} ediciones de MusicBrainz.`);
      else setMessage(hits.length > 0 ? `Hay ${hits.length} resultados, pero ninguno con ${count} pistas como este disco.` : "Sin resultados. Prueba con menos palabras.");
    } catch (err) {
      setError("No se pudo consultar MusicBrainz: " + errorText(err));
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="disc-lookup">
      <div className="row wrap">
        <button className="btn small" onClick={searchToc} disabled={busy !== null}>
          <Icon name={busy ? "spinner" : "search"} size={14} className={busy ? "spin" : undefined} /> Buscar en MusicBrainz
        </button>
        {busy ? (
          <span className="small dim" aria-live="polite">
            {busy}
          </span>
        ) : null}
        {!busy && message ? (
          <span className="small dim" aria-live="polite">
            {message}
          </span>
        ) : null}
      </div>
      {error ? (
        <p className="small" style={{ color: "var(--err)", margin: 0 }} role="alert">
          {error}
        </p>
      ) : null}
      {showText ? (
        <form
          className="ae-search-form"
          onSubmit={(e) => {
            e.preventDefault();
            void searchText();
          }}
        >
          <div className="field">
            <label htmlFor="disc-lookup-artist">Artista</label>
            <input id="disc-lookup-artist" className="input" value={textArtist} onChange={(e) => setTextArtist(e.target.value)} />
          </div>
          <div className="field">
            <label htmlFor="disc-lookup-album">Álbum</label>
            <input id="disc-lookup-album" className="input" value={textAlbum} onChange={(e) => setTextAlbum(e.target.value)} />
          </div>
          <button type="submit" className="btn" disabled={busy !== null || (!textArtist.trim() && !textAlbum.trim())}>
            <Icon name="search" size={14} /> Buscar
          </button>
        </form>
      ) : null}
    </div>
  );
}
