import { useState } from "react";
import type { LookupResult, ReleaseDto } from "../engine.ts";
import { DiscLookup } from "../player/album/DiscLookup.tsx";
import { formatDuration } from "../state.ts";
import { Icon } from "./Icon.tsx";

interface Props {
  lookup: LookupResult;
  meta: ReleaseDto;
  releaseIndex: number;
  variousArtists: boolean;
  compact: boolean;
  onSelectRelease: (index: number) => void;
  onEditMeta: (patch: Partial<ReleaseDto>) => void;
  onEditTrack: (index: number, patch: { title?: string; artist?: string }) => void;
  onVariousArtists: (value: boolean) => void;
  /** Sums MusicBrainz results to the disc's editions; without it the search is not offered. */
  onAddReleases?: (releases: ReleaseDto[], tocId: string | undefined) => void;
}

function releaseLabel(r: ReleaseDto, i: number): string {
  const bits = [r.source || "desconocido"];
  if (r.year) bits.push(r.year);
  if (r.country) bits.push(r.country);
  if (r.label) bits.push(r.label);
  if (r.id) bits.push(r.id.length > 12 ? r.id.slice(0, 12) + "…" : r.id);
  return `${i + 1}. ${r.artist} - ${r.album}  (${bits.join(" · ")})`;
}

export function DiscView({
  lookup,
  meta,
  releaseIndex,
  variousArtists,
  compact,
  onSelectRelease,
  onEditMeta,
  onEditTrack,
  onVariousArtists,
  onAddReleases,
}: Props) {
  // A cover that fails to load falls back to the placeholder; a new URL gets a new try.
  const [failedCover, setFailedCover] = useState<string | null>(null);
  const coverPreview = meta.coverThumb || meta.coverThumbUrl || null;
  const toc = lookup.drive.toc;
  const audioTracks = toc ? toc.tracks.filter((t) => t.isAudio) : [];
  const ar = lookup.accurateRip;
  const ctdb = lookup.ctdb;

  return (
    <div className="card">
      <div className="disc-head">
        <div className="cover">
          {coverPreview && coverPreview !== failedCover ? (
            <img src={coverPreview} alt={`Carátula de ${meta.album}`} onError={() => setFailedCover(coverPreview)} />
          ) : (
            <Icon name="music" size={44} title="Sin carátula" />
          )}
        </div>
        <div className="stack" style={{ gap: "0.4rem" }}>
          {lookup.releases.length > 1 ? (
            <div className="field">
              <label htmlFor="release-select">Edición encontrada</label>
              <select id="release-select" className="input" value={releaseIndex} onChange={(e) => onSelectRelease(Number(e.target.value))}>
                {lookup.releases.map((r, i) => (
                  <option key={i} value={i}>
                    {releaseLabel(r, i)}
                  </option>
                ))}
              </select>
            </div>
          ) : null}
          <input
            className="input inline title"
            value={meta.album}
            placeholder="Álbum"
            aria-label="Álbum"
            onChange={(e) => onEditMeta({ album: e.target.value })}
          />
          <input
            className="input inline subtitle"
            value={meta.artist}
            placeholder="Artista"
            aria-label="Artista"
            onChange={(e) => onEditMeta({ artist: e.target.value })}
          />
          <div className="meta-grid">
            <div className="field">
              <label htmlFor="meta-year">Año</label>
              <input id="meta-year" className="input" value={meta.year} onChange={(e) => onEditMeta({ year: e.target.value })} />
            </div>
            <div className="field">
              <label htmlFor="meta-genre">Género</label>
              <input id="meta-genre" className="input" value={meta.genre} onChange={(e) => onEditMeta({ genre: e.target.value })} />
            </div>
          </div>
          <div className="badges">
            <span className={"badge " + (ar.found ? "ok" : "neutral")} title={ar.found ? "Copias verificadas por otros usuarios" : ar.status}>
              <Icon name={ar.found ? "check" : "info"} size={14} />
              AccurateRip {ar.found ? `${ar.total}` : "sin datos"}
            </span>
            <span className={"badge " + (ctdb.found ? "ok" : "neutral")} title={ctdb.found ? "Entradas en CUETools DB; permiten reparar" : ctdb.status}>
              <Icon name={ctdb.found ? "repair" : "info"} size={14} />
              CTDB {ctdb.found ? `${ctdb.total}` : "sin datos"}
            </span>
            <span className={"badge " + (lookup.drive.offsetKnown ? "neutral" : "warn")} title="Corrección de offset de lectura de la unidad">
              offset {lookup.drive.offset >= 0 ? "+" : ""}
              {lookup.drive.offset}
            </span>
            {toc ? (
              <span className="badge neutral">
                {toc.audioTracks} pistas · {formatDuration(toc.totalSeconds)}
              </span>
            ) : null}
          </div>
          {!lookup.drive.offsetKnown ? (
            <div className="notice warn">
              <Icon name="alert" />
              <div>
                La unidad <strong>{lookup.drive.arName ?? lookup.drive.letter}</strong> no está en la base de offsets de AccurateRip. Se
                usará offset 0: la copia puede quedar desplazada unas muestras y no coincidir con las verificaciones.
              </div>
            </div>
          ) : null}
        </div>
      </div>

      {onAddReleases ? <DiscLookup toc={toc} artist={meta.artist} album={meta.album} onAddReleases={onAddReleases} /> : null}

      <div className="row between" style={{ marginTop: "0.9rem" }}>
        <h3 style={{ margin: 0 }}>Pistas</h3>
        <label className="row small muted" style={{ cursor: "pointer" }}>
          <input type="checkbox" checked={variousArtists} onChange={(e) => onVariousArtists(e.target.checked)} />
          Varios artistas
        </label>
      </div>
      <table className={"tracks" + (compact ? " compact" : "")}>
        <thead>
          <tr>
            <th className="num">N.º</th>
            <th>Título</th>
            {variousArtists ? <th>Artista</th> : null}
            <th className="dur">Dur.</th>
          </tr>
        </thead>
        <tbody>
          {meta.tracks.map((t, i) => (
            <tr key={i}>
              <td className="num">{String(i + 1).padStart(2, "0")}</td>
              <td>
                <input
                  className="input inline"
                  value={t.title}
                  aria-label={`Título de la pista ${i + 1}`}
                  onChange={(e) => onEditTrack(i, { title: e.target.value })}
                />
              </td>
              {variousArtists ? (
                <td>
                  <input
                    className="input inline"
                    value={t.artist}
                    aria-label={`Artista de la pista ${i + 1}`}
                    onChange={(e) => onEditTrack(i, { artist: e.target.value })}
                  />
                </td>
              ) : null}
              <td className="dur">{audioTracks[i] ? formatDuration(audioTracks[i].seconds) : ""}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
