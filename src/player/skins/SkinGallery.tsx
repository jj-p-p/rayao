import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { openUrl } from "@tauri-apps/plugin-opener";
import { Icon } from "../../components/Icon.tsx";
import { skinsApi, type SkinInfo } from "./api.ts";
import { createMuseumClient, filterNsfw, formatSize, MUSEUM_SITE, PAGE_SIZE, type MuseumClient, type MuseumSkin } from "./museum.ts";

interface Props {
  open: boolean;
  onClose: () => void;
  /** Applies raw .wsz bytes to Webamp. */
  onApply: (bytes: ArrayBuffer, label: string) => Promise<void>;
  /** Restores Webamp's built-in skin. */
  onApplyDefault: () => Promise<void>;
  defaultSkin: string | null;
  onDefaultSkin: (file: string | null) => void;
  /** Injectable for tests; the real one uses window.fetch. */
  client?: MuseumClient;
}

type Tab = "installed" | "museum";

interface CardState {
  status: "idle" | "downloading" | "saving" | "done" | "error";
  progress: number | null;
  message?: string;
}

const SEARCH_DEBOUNCE_MS = 400;

export function SkinGallery({ open: isOpen, onClose, onApply, onApplyDefault, defaultSkin, onDefaultSkin, client }: Props) {
  const [tab, setTab] = useState<Tab>("installed");
  const [installed, setInstalled] = useState<SkinInfo[]>([]);
  const [trash, setTrash] = useState<SkinInfo[]>([]);
  const [showTrash, setShowTrash] = useState(false);
  const [confirmTrash, setConfirmTrash] = useState<string | null>(null);
  const [confirmEmpty, setConfirmEmpty] = useState(false);
  const [busyFile, setBusyFile] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [query, setQuery] = useState("");
  const [results, setResults] = useState<MuseumSkin[]>([]);
  const [count, setCount] = useState<number | null>(null);
  const [offset, setOffset] = useState(0);
  const [loading, setLoading] = useState(false);
  const [museumError, setMuseumError] = useState<string | null>(null);
  const [showNsfw, setShowNsfw] = useState(false);
  const [cards, setCards] = useState<Record<string, CardState>>({});
  const [museumOpened, setMuseumOpened] = useState(false);
  const requestId = useRef(0);

  const museum = useMemo(() => client ?? createMuseumClient((input, init) => fetch(input, init)), [client]);

  const refreshInstalled = useCallback(async () => {
    try {
      const [list, bin] = await Promise.all([skinsApi.list(), skinsApi.trashList()]);
      setInstalled(list);
      setTrash(bin);
    } catch (err) {
      setError(errorText(err));
    }
  }, []);

  useEffect(() => {
    if (isOpen) void refreshInstalled();
  }, [isOpen, refreshInstalled]);

  // ------------------------------------------------------------ museo

  const runQuery = useCallback(
    async (text: string, from: number, append: boolean) => {
      const id = ++requestId.current;
      setLoading(true);
      setMuseumError(null);
      try {
        const r = text.trim() ? await museum.search(text, from) : await museum.browse(from);
        if (id !== requestId.current) return;
        setResults((prev) => (append ? [...prev, ...r.skins.filter((s) => !prev.some((p) => p.md5 === s.md5))] : r.skins));
        setCount(r.count);
        setOffset(from + PAGE_SIZE);
      } catch (err) {
        if (id !== requestId.current) return;
        setMuseumError("No se pudo consultar el museo: " + errorText(err));
      } finally {
        if (id === requestId.current) setLoading(false);
      }
    },
    [museum],
  );

  // Nothing leaves the PC until the tab is opened; then the museum order loads once.
  useEffect(() => {
    if (tab !== "museum" || !isOpen || museumOpened) return;
    setMuseumOpened(true);
    void runQuery("", 0, false);
  }, [tab, isOpen, museumOpened, runQuery]);

  useEffect(() => {
    if (!museumOpened) return;
    const handle = window.setTimeout(() => void runQuery(query, 0, false), SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(handle);
    // Solo cuando cambia el texto.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query]);

  const visible = useMemo(() => filterNsfw(results, showNsfw), [results, showNsfw]);

  function setCard(md5: string, patch: Partial<CardState>) {
    setCards((c) => {
      const base: CardState = c[md5] ?? { status: "idle", progress: null };
      return { ...c, [md5]: { ...base, ...patch } };
    });
  }

  async function install(skin: MuseumSkin, apply: boolean) {
    setCard(skin.md5, { status: "downloading", progress: 0, message: undefined });
    try {
      const bytes = await museum.download(skin, (received, total) => setCard(skin.md5, { progress: total ? received / total : null }));
      setCard(skin.md5, { status: "saving", progress: 1 });
      const info = await skinsApi.save(skin.name, skin.md5, bytes);
      setCard(skin.md5, { status: "done", message: "Instalada" });
      await refreshInstalled();
      if (apply) await onApply(bytes, info.name);
    } catch (err) {
      setCard(skin.md5, { status: "error", message: errorText(err) });
    }
  }

  // ------------------------------------------------------------ instaladas

  async function apply(skin: SkinInfo) {
    setBusyFile(skin.file);
    setError(null);
    try {
      const bytes = await skinsApi.read(skin.file);
      await onApply(bytes, skin.name);
    } catch (err) {
      setError("No se pudo aplicar la skin: " + errorText(err));
    } finally {
      setBusyFile(null);
    }
  }

  async function importFile() {
    try {
      const chosen = await open({ multiple: false, title: "Importar skin de Winamp", filters: [{ name: "Skin de Winamp", extensions: ["wsz", "zip"] }] });
      if (typeof chosen !== "string" || !chosen) return;
      const info = await skinsApi.import(chosen);
      await refreshInstalled();
      await apply(info);
    } catch (err) {
      setError("No se pudo importar: " + errorText(err));
    }
  }

  async function trashSkin(skin: SkinInfo) {
    if (confirmTrash !== skin.file) {
      setConfirmTrash(skin.file);
      return;
    }
    setConfirmTrash(null);
    try {
      await skinsApi.trash(skin.file);
      if (defaultSkin === skin.file) onDefaultSkin(null);
      await refreshInstalled();
    } catch (err) {
      setError("No se pudo quitar: " + errorText(err));
    }
  }

  async function restoreSkin(skin: SkinInfo) {
    try {
      await skinsApi.restore(skin.file);
      await refreshInstalled();
    } catch (err) {
      setError("No se pudo restaurar: " + errorText(err));
    }
  }

  async function emptyTrash() {
    if (!confirmEmpty) {
      setConfirmEmpty(true);
      return;
    }
    setConfirmEmpty(false);
    try {
      await skinsApi.emptyTrash();
      await refreshInstalled();
    } catch (err) {
      setError("No se pudo vaciar la papelera: " + errorText(err));
    }
  }

  if (!isOpen) return null;

  return (
    <>
      <div className="drawer-backdrop" onClick={onClose} />
      <aside className="drawer skin-gallery" role="dialog" aria-modal="true" aria-labelledby="skins-title">
        <header>
          <h2 id="skins-title">Skins</h2>
          <div className="tabs" role="tablist">
            <button role="tab" aria-selected={tab === "installed"} className={tab === "installed" ? "active" : ""} onClick={() => setTab("installed")}>
              Mis skins {installed.length > 0 ? `(${installed.length})` : ""}
            </button>
            <button role="tab" aria-selected={tab === "museum"} className={tab === "museum" ? "active" : ""} onClick={() => setTab("museum")}>
              Museo
            </button>
          </div>
          <button className="btn icon ghost" onClick={onClose} aria-label="Cerrar skins">
            <Icon name="x" />
          </button>
        </header>

        <div className="body">
          {error ? (
            <p className="small" style={{ color: "var(--err)" }} role="alert">
              {error}
            </p>
          ) : null}

          {tab === "installed" ? (
            <section className="stack">
              <div className="row wrap">
                <button className="btn" onClick={importFile}>
                  <Icon name="folder" /> Importar .wsz
                </button>
                <button
                  className="btn"
                  onClick={async () => {
                    await onApplyDefault();
                    onDefaultSkin(null);
                  }}
                >
                  <Icon name="refresh" /> Skin clásica de Winamp
                </button>
                <span className="grow" />
                <button className="btn ghost" onClick={() => setTab("museum")}>
                  <Icon name="plus" /> Buscar en el museo
                </button>
              </div>

              {installed.length === 0 ? (
                <p className="small dim">Todavía no tienes skins instaladas. Explora el museo o importa un archivo .wsz.</p>
              ) : (
                <ul className="skin-list">
                  {installed.map((s) => (
                    <li key={s.file} className={defaultSkin === s.file ? "is-default" : ""}>
                      <div className="skin-thumb">
                        {s.md5 ? <img src={`https://r2.webampskins.org/screenshots/${s.md5}.png`} alt="" loading="lazy" width={275} height={116} /> : <span className="small dim">Sin vista previa</span>}
                      </div>
                      <div className="grow">
                        <div className="skin-name" title={s.file}>
                          {s.name}
                        </div>
                        <div className="small dim">
                          {s.source === "museum" ? "Museo" : "Importada"} · {formatSize(s.sizeBytes)}
                          {defaultSkin === s.file ? " · por defecto" : ""}
                        </div>
                      </div>
                      <div className="row">
                        <button className="btn primary small" onClick={() => apply(s)} disabled={busyFile === s.file}>
                          <Icon name={busyFile === s.file ? "spinner" : "check"} size={14} className={busyFile === s.file ? "spin" : undefined} /> Aplicar
                        </button>
                        <button className="btn small ghost" onClick={() => onDefaultSkin(defaultSkin === s.file ? null : s.file)} aria-pressed={defaultSkin === s.file} title="Usar al abrir el reproductor">
                          <Icon name="headphones" size={14} /> {defaultSkin === s.file ? "Predeterminada" : "Por defecto"}
                        </button>
                        <button className={"btn small " + (confirmTrash === s.file ? "danger" : "ghost")} onClick={() => trashSkin(s)} onBlur={() => setConfirmTrash(null)}>
                          <Icon name="x" size={14} /> {confirmTrash === s.file ? "Confirmar" : "Quitar"}
                        </button>
                      </div>
                    </li>
                  ))}
                </ul>
              )}

              {trash.length > 0 ? (
                <div className="skin-trash">
                  <button className="btn ghost small" onClick={() => setShowTrash((v) => !v)} aria-expanded={showTrash}>
                    <Icon name={showTrash ? "chevron-up" : "chevron-down"} size={14} /> Papelera ({trash.length})
                  </button>
                  {showTrash ? (
                    <ul className="skin-list compact">
                      {trash.map((s) => (
                        <li key={s.file}>
                          <span className="grow skin-name">{s.name}</span>
                          <button className="btn small" onClick={() => restoreSkin(s)}>
                            <Icon name="refresh" size={14} /> Restaurar
                          </button>
                        </li>
                      ))}
                      <li>
                        <span className="grow small dim">Vaciar la papelera borra estos archivos de verdad.</span>
                        <button className={"btn small " + (confirmEmpty ? "danger" : "ghost")} onClick={emptyTrash} onBlur={() => setConfirmEmpty(false)}>
                          {confirmEmpty ? "Confirmar vaciado" : "Vaciar papelera"}
                        </button>
                      </li>
                    </ul>
                  ) : null}
                </div>
              ) : null}
            </section>
          ) : (
            <section className="stack">
              <p className="small dim">
                Capturas y descargas vienen del Winamp Skin Museum (webampskins.org) y solo se consultan mientras esta pestaña está abierta. Las skins son obras de sus autores.
                <button className="link" onClick={() => void openUrl(MUSEUM_SITE)}>
                  Abrir el museo <Icon name="external" size={12} />
                </button>
              </p>
              <div className="row">
                <input className="input grow" type="search" placeholder="Buscar skins (por ejemplo: matrix, metallica, zelda)" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Buscar en el museo" />
                <label className="small">
                  <input type="checkbox" checked={showNsfw} onChange={(e) => setShowNsfw(e.target.checked)} /> Mostrar marcadas como no aptas
                </label>
              </div>
              {museumError ? (
                <p className="small" style={{ color: "var(--err)" }} role="alert">
                  {museumError}{" "}
                  <button className="link" onClick={() => void runQuery(query, 0, false)}>
                    Reintentar
                  </button>
                </p>
              ) : null}
              <div className="skin-grid">
                {visible.map((s) => {
                  const st = cards[s.md5];
                  const already = installed.some((i) => i.md5 === s.md5);
                  return (
                    <figure key={s.md5} className="skin-card">
                      <img src={s.screenshotUrl} alt={"Vista previa de " + s.name} loading="lazy" width={275} height={116} />
                      <figcaption>
                        <span className="skin-name" title={s.filename}>
                          {s.name}
                        </span>
                        {s.nsfw ? <span className="badge warn">no apta</span> : null}
                        <div className="row">
                          {already || st?.status === "done" ? (
                            <span className="small dim">Instalada</span>
                          ) : st?.status === "downloading" || st?.status === "saving" ? (
                            <span className="small dim">
                              <Icon name="spinner" size={12} className="spin" /> {st.status === "saving" ? "Guardando" : st.progress !== null ? `${Math.round(st.progress * 100)}%` : "Descargando"}
                            </span>
                          ) : (
                            <button className="btn primary small" onClick={() => install(s, true)}>
                              <Icon name="check" size={14} /> Instalar y aplicar
                            </button>
                          )}
                          <button className="btn icon ghost small" onClick={() => void openUrl(s.museumUrl)} aria-label="Ver en el museo" title="Ver en el museo">
                            <Icon name="external" size={14} />
                          </button>
                        </div>
                        {st?.status === "error" ? (
                          <span className="small" style={{ color: "var(--err)" }}>
                            {st.message}
                          </span>
                        ) : null}
                      </figcaption>
                    </figure>
                  );
                })}
              </div>
              <div className="row">
                {loading ? (
                  <span className="small dim">
                    <Icon name="spinner" size={12} className="spin" /> Consultando el museo
                  </span>
                ) : visible.length === 0 && museumOpened && !museumError ? (
                  <span className="small dim">Sin resultados.</span>
                ) : null}
                <span className="grow" />
                {!loading && results.length > 0 && (count === null || offset < count) ? (
                  <button className="btn" onClick={() => void runQuery(query, offset, true)}>
                    Cargar más{count !== null ? ` (${results.length} de ${count})` : ""}
                  </button>
                ) : null}
              </div>
            </section>
          )}
        </div>
      </aside>
    </>
  );
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
