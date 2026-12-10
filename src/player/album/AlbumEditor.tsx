import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { convertFileSrc } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { Icon } from "../../components/Icon.tsx";
import { coverSrc, findAlbumByFolder } from "../library.ts";
import type { Album, LibraryIndex } from "../types.ts";
import { albumApi, errorText, onSplitProgress, type AlbumInspection, type CoverEdit, type SplitProgress } from "./api.ts";
import { assess, clock, describeTruncated, type MissingTrack } from "./assess.ts";
import { cueToInfo } from "./cue.ts";
import { addTrackTags, applyInfo, buildEdit, draftFromAlbum, durationsByNumber, editHasChanges, proposeFromFileNames, rebaseDraft, searchDefaults, setAlbumField, setLockedPaths, setTrackField, summarizeEdit, validateDraft, type AlbumDraft, type AlbumField, type ApplyInfoResult, type TrackField } from "./edit.ts";
import { coverUrl, mediumToInfo, pickMedium, rankCandidates, sharedMusicBrainzClient, type MbCandidate, type MusicBrainzClient } from "./musicbrainz.ts";
import "./album.css";

export type EditorStart = "edit" | "cover" | "search";

interface Props {
  album: Album;
  start: EditorStart;
  /** Path of the track that is sounding, if any. */
  currentPath: string | null;
  /** Stops playback (ADR-0012): the range reads would drift from the rewritten file. */
  onBeforeSave: () => void | Promise<void>;
  onIndex: (index: LibraryIndex) => void;
  onClose: () => void;
  trackTemplate: string;
  embedCover: boolean;
  saveCoverFile: boolean;
  /** Injectable; the app shares one client so the pace holds everywhere. */
  client?: MusicBrainzClient;
}

type CoverChoice = { kind: "file"; path: string; preview: string; label: string } | { kind: "staged"; preview: string; label: string };

interface Confirm {
  title: string;
  body: ReactNode;
  action: string;
  danger?: boolean;
  run: () => void;
}

type Busy = "save" | "split" | "aside" | "add" | null;

function samePath(a: string, b: string): boolean {
  return a.replace(/\//g, "\\").toLowerCase() === b.replace(/\//g, "\\").toLowerCase();
}

const FOCUSABLE = 'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])';

export function AlbumEditor({ album: initialAlbum, start, currentPath, onBeforeSave, onIndex, onClose, trackTemplate, embedCover, saveCoverFile, client }: Props) {
  const mb = useMemo(() => client ?? sharedMusicBrainzClient(), [client]);
  const folder = initialAlbum.folder;
  const [album, setAlbum] = useState(initialAlbum);
  const [draft, setDraft] = useState<AlbumDraft>(() => draftFromAlbum(initialAlbum));
  const [inspection, setInspection] = useState<AlbumInspection | null>(null);
  const [inspectError, setInspectError] = useState<string | null>(null);
  const [cover, setCover] = useState<CoverChoice | null>(null);
  const [previewFailed, setPreviewFailed] = useState(false);
  const [busy, setBusy] = useState<Busy>(null);
  const [split, setSplit] = useState<SplitProgress | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [failures, setFailures] = useState<Array<{ path: string; error: string }>>([]);
  const [proposal, setProposal] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<Confirm | null>(null);

  const [searchOpen, setSearchOpen] = useState(start === "search");
  const [searchArtist, setSearchArtist] = useState("");
  const [searchAlbum, setSearchAlbum] = useState("");
  const [searching, setSearching] = useState(false);
  const [searched, setSearched] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [candidates, setCandidates] = useState<MbCandidate[]>([]);
  const [using, setUsing] = useState<string | null>(null);
  const [hiddenThumbs, setHiddenThumbs] = useState<Set<string>>(() => new Set());
  const searchId = useRef(0);
  const autoSearched = useRef(false);

  const dialogRef = useRef<HTMLDivElement>(null);
  const confirmRef = useRef<HTMLDivElement>(null);
  const coverButtonRef = useRef<HTMLButtonElement>(null);
  const previewUrl = useRef<string | null>(null);

  const assessment = useMemo(() => (inspection ? assess(album, inspection) : null), [album, inspection]);
  const sheet = assessment?.sheet ?? null;
  const lockedPaths = assessment?.lockedPaths;

  useEffect(() => {
    if (lockedPaths) setDraft((d) => setLockedPaths(d, lockedPaths));
  }, [lockedPaths]);

  const inspect = useCallback(async () => {
    try {
      setInspection(await albumApi.inspect(folder));
      setInspectError(null);
    } catch (err) {
      setInspectError(errorText(err));
    }
  }, [folder]);

  useEffect(() => {
    void inspect();
  }, [inspect]);

  // Focus moves into the dialog on open and back to where it was on close.
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    if (start === "cover") coverButtonRef.current?.focus();
    else dialogRef.current?.querySelector<HTMLElement>("input")?.focus();
    return () => previous?.focus?.();
    // Only on open.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (confirm) confirmRef.current?.querySelector<HTMLElement>("button")?.focus();
  }, [confirm]);

  useEffect(
    () => () => {
      if (previewUrl.current) URL.revokeObjectURL(previewUrl.current);
    },
    [],
  );

  const coverEdit: CoverEdit = cover ? (cover.kind === "file" ? { kind: "file", path: cover.path } : { kind: "staged" }) : null;
  const edit = useMemo(() => buildEdit(draft, coverEdit, saveCoverFile), [draft, cover, saveCoverFile]); // eslint-disable-line react-hooks/exhaustive-deps
  const changed = editHasChanges(edit);
  const summary = useMemo(() => summarizeEdit(edit), [edit]);
  const problems = useMemo(() => validateDraft(draft), [draft]);
  const playing = currentPath !== null && album.tracks.some((t) => samePath(t.path, currentPath));

  const expectedCount = sheet && sheet.tracks.length > 0 ? sheet.tracks.length : draft.tracks.filter((t) => !t.locked).length;

  const requestClose = useCallback(() => {
    if (busy) return;
    if (confirm) {
      setConfirm(null);
      return;
    }
    if (!changed) {
      onClose();
      return;
    }
    setConfirm({
      title: "Descartar los cambios",
      body: "Hay cambios sin guardar. Si cierras ahora, los archivos quedan como estaban.",
      action: "Descartar",
      danger: true,
      run: onClose,
    });
  }, [busy, confirm, changed, onClose]);

  // A focused button that gets disabled drops the focus to the body: the keyboard
  // must still belong to the dialog, not to the player behind it.
  useEffect(() => {
    const guard = (e: KeyboardEvent) => {
      if (dialogRef.current?.contains(e.target as Node)) return;
      e.stopPropagation();
      if (e.key === "Escape") requestClose();
      if (e.key === "Tab") {
        e.preventDefault();
        (confirmRef.current ?? dialogRef.current)?.querySelector<HTMLElement>(FOCUSABLE)?.focus();
      }
    };
    window.addEventListener("keydown", guard, true);
    return () => window.removeEventListener("keydown", guard, true);
  }, [requestClose]);

  function onKeyDown(e: ReactKeyboardEvent<HTMLDivElement>) {
    // Nothing typed here may reach the player's shortcuts (space, arrows, M).
    e.stopPropagation();
    if (e.key === "Escape") {
      e.preventDefault();
      requestClose();
      return;
    }
    if (e.key !== "Tab") return;
    const scope = confirm ? confirmRef.current : dialogRef.current;
    const nodes = Array.from(scope?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? []);
    if (nodes.length === 0) return;
    const first = nodes[0];
    const last = nodes[nodes.length - 1];
    const active = document.activeElement as HTMLElement | null;
    if (!active || !nodes.includes(active)) {
      e.preventDefault();
      first.focus();
    } else if (e.shiftKey && active === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && active === last) {
      e.preventDefault();
      first.focus();
    }
  }

  /** Files changed on disk: adopt the fresh index and look at the folder again. */
  async function adoptIndex(index: LibraryIndex) {
    onIndex(index);
    const fresh = findAlbumByFolder(index, folder);
    if (!fresh) {
      onClose();
      return null;
    }
    setAlbum(fresh);
    setDraft((d) => rebaseDraft(d, fresh));
    await inspect();
    return fresh;
  }

  // ------------------------------------------------------------ portada

  function setPreviewBlob(bytes: ArrayBuffer, mime: string): string {
    if (previewUrl.current) URL.revokeObjectURL(previewUrl.current);
    previewUrl.current = URL.createObjectURL(new Blob([bytes], { type: mime }));
    return previewUrl.current;
  }

  async function chooseCoverFile() {
    setError(null);
    try {
      const chosen = await open({ multiple: false, title: "Elegir portada", filters: [{ name: "Imagen JPEG o PNG", extensions: ["jpg", "jpeg", "png"] }] });
      if (typeof chosen !== "string" || !chosen) return;
      setPreviewFailed(false);
      setCover({ kind: "file", path: chosen, preview: convertFileSrc(chosen), label: chosen.split(/[\\/]/).pop() ?? chosen });
    } catch (err) {
      setError("No se pudo elegir la imagen: " + errorText(err));
    }
  }

  async function downloadCover(mbid: string) {
    const found = await mb.cover(mbid);
    await albumApi.coverStage(found.bytes);
    setPreviewFailed(false);
    setCover({ kind: "staged", preview: setPreviewBlob(found.bytes, found.mime), label: "Portada de Cover Art Archive" });
  }

  // ------------------------------------------------------------ propuestas

  function describe(source: string, r: Pick<ApplyInfoResult, "matched"> & { unmatched?: unknown[] }): string {
    const missing = r.unmatched?.length ?? 0;
    const files = r.matched === 1 ? "1 archivo" : `${r.matched} archivos`;
    return `Propuesta desde ${source}: ${files} con datos${missing > 0 ? `; ${missing} ${missing === 1 ? "pista" : "pistas"} sin archivo` : ""}. Revísala y pulsa Guardar.`;
  }

  function fromCue() {
    if (!sheet) return;
    const r = applyInfo(draft, cueToInfo(sheet));
    setDraft(r.draft);
    setProposal(describe("el .cue", r));
  }

  function fromFileNames() {
    const r = proposeFromFileNames(draft);
    setDraft(r.draft);
    setProposal(describe("los nombres de archivo", r));
  }

  // ------------------------------------------------------------ MusicBrainz

  const runSearch = useCallback(
    async (artist: string, title: string) => {
      const id = ++searchId.current;
      setSearching(true);
      setSearchError(null);
      try {
        const found = await mb.search(artist, title);
        if (id !== searchId.current) return;
        setCandidates(found);
        setSearched(true);
      } catch (err) {
        if (id === searchId.current) setSearchError("No se pudo consultar MusicBrainz: " + errorText(err));
      } finally {
        if (id === searchId.current) setSearching(false);
      }
    },
    [mb],
  );

  function openSearch() {
    setSearchOpen(true);
    if (searchArtist || searchAlbum) return;
    const d = searchDefaults(draft, sheet);
    setSearchArtist(d.artist);
    setSearchAlbum(d.album);
  }

  // "Buscar en internet" (Search the internet) from the menu is the user's explicit request to search.
  useEffect(() => {
    if (start !== "search" || autoSearched.current || !inspection) return;
    autoSearched.current = true;
    const d = searchDefaults(draft, sheet);
    setSearchArtist(d.artist);
    setSearchAlbum(d.album);
    if (d.artist || d.album) void runSearch(d.artist, d.album);
    // Only the first time there is a diagnosis.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [start, inspection]);

  const ranked = useMemo(() => rankCandidates(candidates, expectedCount, durationsByNumber(draft)), [candidates, expectedCount]); // eslint-disable-line react-hooks/exhaustive-deps

  async function applyCandidate(c: MbCandidate, onlyCover: boolean) {
    setUsing(c.id);
    setSearchError(null);
    try {
      if (!onlyCover) {
        const full = c.media.some((m) => m.tracks.length > 0) ? c : await mb.release(c.id);
        const medium = pickMedium(full, expectedCount, durationsByNumber(draft));
        if (!medium) throw new Error("El lanzamiento no trae pistas.");
        const info = mediumToInfo(full, medium);
        // The user may have kept typing during the request.
        setDraft((d) => applyInfo(d, info).draft);
        const r = applyInfo(draft, info);
        const disc = full.media.length > 1 ? ` (disco ${medium.position} de ${full.media.length})` : "";
        setProposal(describe("MusicBrainz" + disc, r));
        if (full.hasFront === false) return;
      }
      try {
        await downloadCover(c.id);
      } catch (err) {
        setSearchError((onlyCover ? "" : "La información se aplicó, pero no la portada. ") + errorText(err));
      }
    } catch (err) {
      setSearchError("No se pudo usar este lanzamiento: " + errorText(err));
    } finally {
      setUsing(null);
    }
  }

  // ------------------------------------------------------------ guardar

  async function save() {
    setBusy("save");
    setError(null);
    setFailures([]);
    try {
      if (playing) await onBeforeSave();
      const result = await albumApi.applyEdit(edit);
      if (result.failed.length === 0) {
        onIndex(result.index);
        onClose();
        return;
      }
      setFailures(result.failed);
      await adoptIndex(result.index);
    } catch (err) {
      setError("No se pudo guardar: " + errorText(err));
    } finally {
      setBusy(null);
    }
  }

  function requestSave() {
    if (!playing) {
      void save();
      return;
    }
    setConfirm({
      title: "Este disco está sonando",
      body: "Guardar detiene la reproducción, porque los archivos se reescriben. Podrás volver a reproducirlo enseguida.",
      action: "Detener y guardar",
      run: () => void save(),
    });
  }

  // ------------------------------------------------------------ file actions

  function requestSplit(cuePath: string) {
    setConfirm({
      title: "Separar en pistas",
      body: (
        <>
          Se crea un FLAC por pista a partir de la imagen y se compara el audio antes de reemplazar nada. El original no se borra: la imagen y su .cue se mueven a la carpeta <span className="mono">original (imagen completa)</span>, que ocupa espacio hasta que la elimines.
          {playing ? " La reproducción se detendrá." : ""}
        </>
      ),
      action: "Separar",
      run: () => void runSplit(cuePath),
    });
  }

  async function runSplit(cuePath: string) {
    setBusy("split");
    setError(null);
    setCancelling(false);
    setSplit({ percent: 0, text: "Preparando" });
    let unlisten: (() => void) | null = null;
    try {
      unlisten = await onSplitProgress(setSplit);
      if (playing) await onBeforeSave();
      await adoptIndex(await albumApi.split(cuePath, trackTemplate, embedCover));
    } catch (err) {
      setError("No se separó la imagen: " + errorText(err));
    } finally {
      unlisten?.();
      setSplit(null);
      setBusy(null);
    }
  }

  async function cancelSplit() {
    setCancelling(true);
    try {
      await albumApi.splitCancel();
    } catch (err) {
      setError("No se pudo cancelar: " + errorText(err));
    }
  }

  function requestSetAside(path: string, body: string) {
    setConfirm({
      title: "Apartar imagen",
      body: (
        <>
          {body} El archivo no se borra: se mueve a la carpeta <span className="mono">original (con errores)</span>, que la biblioteca ignora.
          {playing ? " La reproducción se detendrá." : ""}
        </>
      ),
      action: "Apartar",
      run: () => void runSetAside(path),
    });
  }

  async function runSetAside(path: string) {
    setBusy("aside");
    setError(null);
    try {
      if (playing) await onBeforeSave();
      await adoptIndex(await albumApi.setAside(folder, path));
    } catch (err) {
      setError("No se pudo apartar la imagen: " + errorText(err));
    } finally {
      setBusy(null);
    }
  }

  async function addMissing(track: MissingTrack) {
    setError(null);
    try {
      const chosen = await open({ multiple: false, title: `Archivo FLAC para la pista ${track.number}`, filters: [{ name: "FLAC", extensions: ["flac"] }] });
      if (typeof chosen !== "string" || !chosen) return;
      setBusy("add");
      await adoptIndex(await albumApi.addTrack(folder, chosen, addTrackTags(draft, track, sheet)));
    } catch (err) {
      setError(`No se pudo agregar la pista ${track.number}: ` + errorText(err));
    } finally {
      setBusy(null);
    }
  }

  // ------------------------------------------------------------ vista

  const image = assessment?.image ?? null;
  const shownCover = cover ? cover.preview : coverSrc(album, convertFileSrc);
  const field = (name: AlbumField, value: string) => setDraft((d) => setAlbumField(d, name, value));
  const trackField = (path: string, name: TrackField, value: string) => setDraft((d) => setTrackField(d, path, name, value));
  const disabled = busy !== null;
  // Until the diagnosis arrives it is not known which files are locked, and a cover
  // being downloaded would be lost: the editor closes on success and the image comes later.
  const notReady = using !== null || (inspection === null && inspectError === null);

  return createPortal(
    <>
      <div className="ae-backdrop" onClick={requestClose} />
      <div ref={dialogRef} className="ae-dialog" role="dialog" aria-modal="true" aria-labelledby="ae-title" onKeyDown={onKeyDown}>
        <header>
          <h2 id="ae-title" title={folder}>
            Editar: {album.artist} · {album.title}
          </h2>
          <button className="btn icon ghost" onClick={requestClose} disabled={disabled} aria-label="Cerrar el editor">
            <Icon name="x" />
          </button>
        </header>

        <div className="ae-body">
          {inspectError ? (
            <div className="notice warn" role="alert">
              <Icon name="alert" />
              <div>No se pudo revisar la carpeta: {inspectError}</div>
            </div>
          ) : null}

          {image?.kind === "separable" && assessment?.cuePath ? (
            <div className="notice info">
              <Icon name="split" />
              <div className="ae-notice-body">
                <p>
                  Este disco está en un solo archivo de {clock(image.seconds)} con {image.trackCount} pistas según su .cue, y está completo. Se puede separar sin pérdida.
                </p>
                {split ? (
                  <>
                    <progress className="ae-progress" max={100} value={split.percent} aria-label="Progreso de la separación" />
                    <div className="row between">
                      <span className="small dim" aria-live="polite">
                        {Math.round(split.percent)}% {split.text}
                      </span>
                      <button className="btn small" onClick={cancelSplit} disabled={cancelling}>
                        {cancelling ? "Cancelando" : "Cancelar"}
                      </button>
                    </div>
                  </>
                ) : (
                  <div className="row">
                    <button className="btn small" onClick={() => requestSplit(assessment.cuePath!)} disabled={disabled}>
                      <Icon name="split" size={14} /> Separar en pistas
                    </button>
                  </div>
                )}
              </div>
            </div>
          ) : null}

          {image?.kind === "truncated" ? (
            <div className="notice warn">
              <Icon name="alert" />
              <div className="ae-notice-body">
                <p>
                  <span className="mono small">{image.fileName}</span>
                </p>
                <p>{describeTruncated(image)}</p>
                <div className="row">
                  <button className="btn small" onClick={() => requestSetAside(image.path, "La imagen está incompleta y la biblioteca la cuenta como una pista más.")} disabled={disabled}>
                    <Icon name="folder" size={14} /> Apartar imagen
                  </button>
                </div>
              </div>
            </div>
          ) : null}

          {image?.kind === "redundant" ? (
            <div className="notice info">
              <Icon name="info" />
              <div className="ae-notice-body">
                <p>
                  Además de las pistas sueltas hay una imagen completa de {clock(image.seconds)} (<span className="mono small">{image.fileName}</span>). La biblioteca la cuenta como una pista más.
                </p>
                <div className="row">
                  <button className="btn small" onClick={() => requestSetAside(image.path, "Las pistas sueltas siguen en su lugar.")} disabled={disabled}>
                    <Icon name="folder" size={14} /> Apartar imagen
                  </button>
                </div>
              </div>
            </div>
          ) : null}

          {image?.kind === "unverified" ? (
            <div className="notice warn">
              <Icon name="alert" />
              <div>
                No se pudo comprobar que la imagen <span className="mono small">{image.fileName}</span> esté completa: su largo no está declarado o medido, y no tiene suma MD5. No se ofrece separarla.
              </div>
            </div>
          ) : null}

          {assessment && assessment.missing.length > 0 ? (
            <div className="notice warn">
              <Icon name="alert" />
              <div className="ae-notice-body">
                <p>{assessment.missing.length === 1 ? "Falta 1 pista" : `Faltan ${assessment.missing.length} pistas`} respecto del .cue. Ese audio no está en la carpeta; si tienes el archivo, puedes agregarlo.</p>
                <ul className="ae-missing">
                  {assessment.missing.map((t) => (
                    <li key={t.number}>
                      <span className="mono small">{String(t.number).padStart(2, "0")}</span>
                      <span className="grow">{t.title || "Sin título"}</span>
                      <button className="btn small" onClick={() => addMissing(t)} disabled={disabled}>
                        <Icon name="plus" size={14} /> Agregar archivo FLAC
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          ) : null}

          <div className="ae-head">
            <div className="ae-cover">
              <div className="cover">
                {shownCover && !previewFailed ? <img src={shownCover} alt="Portada" onError={() => setPreviewFailed(true)} /> : <Icon name={cover ? "image" : "music"} size={44} title={cover ? "Sin vista previa" : "Sin portada"} />}
              </div>
              {cover ? (
                <span className="small dim" title={cover.label}>
                  Nueva: {cover.label}
                </span>
              ) : null}
              <button ref={coverButtonRef} className="btn small" onClick={chooseCoverFile} disabled={disabled}>
                <Icon name="image" size={14} /> Elegir imagen
              </button>
              <button className="btn small" onClick={openSearch} disabled={disabled}>
                <Icon name="search" size={14} /> Buscar en internet
              </button>
              {cover ? (
                <button
                  className="btn small ghost"
                  onClick={() => {
                    setCover(null);
                    setPreviewFailed(false);
                  }}
                  disabled={disabled}
                >
                  <Icon name="x" size={14} /> Quitar la nueva
                </button>
              ) : null}
            </div>

            <div>
              <div className="ae-fields">
                <div className="field">
                  <label htmlFor="ae-artist">Artista del álbum</label>
                  <input id="ae-artist" className="input" value={draft.albumArtist} onChange={(e) => field("albumArtist", e.target.value)} disabled={disabled} />
                </div>
                <div className="field">
                  <label htmlFor="ae-album">Álbum</label>
                  <input id="ae-album" className="input" value={draft.album} onChange={(e) => field("album", e.target.value)} disabled={disabled} />
                </div>
                <div className="field">
                  <label htmlFor="ae-year">Año</label>
                  <input id="ae-year" className="input" value={draft.year} onChange={(e) => field("year", e.target.value)} disabled={disabled} />
                </div>
              </div>
              <div className="row wrap ae-actions">
                {sheet ? (
                  <button className="btn small" onClick={fromCue} disabled={disabled}>
                    <Icon name="log" size={14} /> Completar desde el .cue
                  </button>
                ) : null}
                <button className="btn small" onClick={fromFileNames} disabled={disabled}>
                  <Icon name="edit" size={14} /> Completar desde los nombres de archivo
                </button>
              </div>
              {proposal ? (
                <p className="small dim" aria-live="polite">
                  {proposal}
                </p>
              ) : null}
            </div>
          </div>

          {searchOpen ? (
            <section className="ae-search" aria-label="Buscar en MusicBrainz">
              <form
                className="ae-search-form"
                onSubmit={(e) => {
                  e.preventDefault();
                  void runSearch(searchArtist, searchAlbum);
                }}
              >
                <div className="field">
                  <label htmlFor="ae-search-artist">Artista</label>
                  <input id="ae-search-artist" className="input" value={searchArtist} onChange={(e) => setSearchArtist(e.target.value)} />
                </div>
                <div className="field">
                  <label htmlFor="ae-search-album">Álbum</label>
                  <input id="ae-search-album" className="input" value={searchAlbum} onChange={(e) => setSearchAlbum(e.target.value)} />
                </div>
                <button type="submit" className="btn primary" disabled={searching || (!searchArtist.trim() && !searchAlbum.trim())}>
                  <Icon name={searching ? "spinner" : "search"} className={searching ? "spin" : undefined} /> Buscar
                </button>
              </form>
              <p className="small dim">Solo se envían a MusicBrainz el artista y el álbum de estos campos.</p>
              {searchError ? (
                <p className="small" style={{ color: "var(--err)" }} role="alert">
                  {searchError}
                </p>
              ) : null}
              {searched && !searching && ranked.length === 0 && !searchError ? <p className="small dim">Sin resultados. Prueba con menos palabras.</p> : null}
              {ranked.length > 0 ? (
                <ul className="ae-candidates">
                  {ranked.map((c) => (
                    <li key={c.id}>
                      <span className="ae-thumb">
                        {hiddenThumbs.has(c.id) ? <Icon name="disc" size={20} /> : <img src={coverUrl(c.id, 250)} alt="" loading="lazy" onError={() => setHiddenThumbs((s) => new Set(s).add(c.id))} />}
                      </span>
                      <span className="grow">
                        <span className="ae-candidate-title" title={c.title}>
                          {c.title}
                        </span>
                        <span className="small dim">{[c.artist, c.year, c.country, c.trackCount > 0 ? `${c.trackCount} pistas` : "", c.media.length > 1 ? `${c.media.length} discos` : ""].filter(Boolean).join(" · ")}</span>
                      </span>
                      <button className="btn small ghost" onClick={() => applyCandidate(c, true)} disabled={using !== null || disabled || hiddenThumbs.has(c.id)} title="Usa la portada y deja la información como está">
                        Solo portada
                      </button>
                      <button className="btn small primary" onClick={() => applyCandidate(c, false)} disabled={using !== null || disabled}>
                        <Icon name={using === c.id ? "spinner" : "check"} size={14} className={using === c.id ? "spin" : undefined} /> Usar
                      </button>
                    </li>
                  ))}
                </ul>
              ) : null}
            </section>
          ) : null}

          <table className="tracks compact ae-table">
            <thead>
              <tr>
                <th className="num">N.º</th>
                <th>Título</th>
                <th>Artista</th>
                <th className="dur">Dur.</th>
              </tr>
            </thead>
            <tbody>
              {draft.tracks.map((t) => (
                <tr key={t.path} className={t.locked ? "ae-locked" : ""}>
                  <td className="num">
                    <input className="input inline ae-number" value={t.number} onChange={(e) => trackField(t.path, "number", e.target.value)} disabled={t.locked || disabled} aria-label={`Número de ${t.fileName}`} />
                  </td>
                  <td>
                    <input className="input inline" value={t.title} onChange={(e) => trackField(t.path, "title", e.target.value)} disabled={t.locked || disabled} aria-label={`Título de ${t.fileName}`} />
                    <span className="small dim mono ae-file" title={t.path}>
                      {t.fileName}
                      {t.locked ? " (no se modifica)" : ""}
                    </span>
                  </td>
                  <td>
                    <input className="input inline" value={t.artist} onChange={(e) => trackField(t.path, "artist", e.target.value)} disabled={t.locked || disabled} aria-label={`Artista de ${t.fileName}`} />
                  </td>
                  <td className="dur">{clock(t.seconds)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <footer>
          {error ? (
            <p className="small" style={{ color: "var(--err)", margin: 0 }} role="alert">
              {error}
            </p>
          ) : null}
          {failures.length > 0 ? (
            <div className="notice err" role="alert">
              <Icon name="alert" />
              <div className="ae-notice-body">
                <p>Estos archivos no se pudieron escribir y quedaron como estaban. El resto del disco sí se guardó.</p>
                <ul className="ae-summary small">
                  {failures.map((f) => (
                    <li key={f.path}>
                      <span className="mono">{f.path.split(/[\\/]/).pop()}</span>: {f.error}
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          ) : null}
          {problems.length > 0 ? (
            <ul className="ae-summary small" style={{ color: "var(--err)" }}>
              {problems.map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ul>
          ) : null}
          {summary.length > 0 ? (
            <ul className="ae-summary small" aria-label="Resumen de cambios">
              {summary.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          ) : (
            <p className="small dim" style={{ margin: 0 }}>
              Sin cambios por guardar.
            </p>
          )}
          {playing && changed ? (
            <p className="small" style={{ color: "var(--warn)", margin: 0 }}>
              Este disco está sonando: al guardar se detiene la reproducción.
            </p>
          ) : null}
          <div className="row between">
            <button className="btn ghost" onClick={requestClose} disabled={disabled}>
              Cerrar
            </button>
            <button className="btn primary" onClick={requestSave} disabled={!changed || problems.length > 0 || disabled || notReady}>
              <Icon name={busy === "save" ? "spinner" : "save"} className={busy === "save" ? "spin" : undefined} /> Guardar
            </button>
          </div>
        </footer>

        {confirm ? (
          <div ref={confirmRef} className="ae-confirm" role="alertdialog" aria-modal="true" aria-labelledby="ae-confirm-title">
            <div>
              <h3 id="ae-confirm-title">{confirm.title}</h3>
              <p className="small">{confirm.body}</p>
              <div className="row between">
                <button className="btn" onClick={() => setConfirm(null)}>
                  Volver
                </button>
                <button
                  className={"btn " + (confirm.danger ? "danger" : "primary")}
                  onClick={() => {
                    const run = confirm.run;
                    setConfirm(null);
                    run();
                  }}
                >
                  {confirm.action}
                </button>
              </div>
            </div>
          </div>
        ) : null}
      </div>
    </>,
    document.body,
  );
}
