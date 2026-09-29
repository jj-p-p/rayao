import { useEffect, useMemo, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import type { ReleaseDto } from "../engine.ts";
import { DEFAULT_SETTINGS, MODE_PRESETS, SPEED_PRESETS, TEMPLATE_VARS, type ReadMode, type Settings } from "../settings.ts";
import { cleanseFileName, exampleVars, renderTemplate, type TemplateVars } from "../template.ts";
import { Icon } from "./Icon.tsx";
import { Toggle } from "./Toggle.tsx";

interface Props {
  open: boolean;
  settings: Settings;
  musicDir: string;
  meta: ReleaseDto | null;
  onClose: () => void;
  onSave: (settings: Settings) => void;
}

const SWATCHES = ["#ff5c35", "#3ddc84", "#5aa9ff", "#c084fc", "#f5b942"];

function varsFrom(meta: ReleaseDto | null): TemplateVars {
  if (!meta) return exampleVars();
  const first = meta.tracks[0];
  return {
    artist: cleanseFileName(meta.artist),
    "album artist": cleanseFileName(meta.artist),
    album: cleanseFileName(meta.album),
    year: meta.year,
    genre: meta.genre,
    tracknumber: "01",
    title: first ? cleanseFileName(first.title) : "Pista 01",
    discnumber: meta.discNumber ?? "",
    totaldiscs: meta.totalDiscs ?? "",
    discnumberandname: meta.totalDiscs && meta.totalDiscs !== "1" ? `${meta.discNumber ?? "1"}` : "",
    label: meta.label ?? "",
    catalog: meta.barcode ?? "",
    releasedate: meta.releaseDate ?? "",
    country: meta.country ?? "",
    unique: "",
    filename: cleanseFileName(`${meta.artist} - ${meta.album}`),
  };
}

const FLAC_HINT = [
  "0: el más rápido, archivos algo más grandes.",
  "1: muy rápido.",
  "2: rápido.",
  "3: rápido, buen tamaño.",
  "4: equilibrado.",
  "5: el estándar de FLAC. Recomendado.",
  "6: algo más lento, gana poco.",
  "7: lento, gana muy poco.",
  "8: el más lento; ahorra unos pocos MB por disco.",
];

export function SettingsDrawer({ open: isOpen, settings, musicDir, meta, onClose, onSave }: Props) {
  const [draft, setDraft] = useState<Settings>(settings);

  useEffect(() => {
    if (isOpen) setDraft(settings);
  }, [isOpen, settings]);

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [isOpen, onClose]);

  const vars = useMemo(() => varsFrom(meta), [meta]);
  const folderPreview = useMemo(() => renderTemplate(draft.folderTemplate, vars), [draft.folderTemplate, vars]);
  const trackPreview = useMemo(() => renderTemplate(draft.trackTemplate, vars), [draft.trackTemplate, vars]);

  if (!isOpen) return null;

  const set = (patch: Partial<Settings>) => setDraft((d) => ({ ...d, ...patch }));

  async function pickFolder() {
    try {
      const chosen = await open({ directory: true, multiple: false, defaultPath: draft.outDir || undefined, title: "Carpeta por defecto" });
      if (typeof chosen === "string" && chosen) set({ outDir: chosen });
    } catch {
      // cancelado
    }
  }

  async function addLibraryRoot() {
    try {
      const chosen = await open({ directory: true, multiple: false, title: "Carpeta de música" });
      if (typeof chosen === "string" && chosen && !draft.libraryRoots.includes(chosen)) set({ libraryRoots: [...draft.libraryRoots, chosen] });
    } catch {
      // cancelado
    }
  }

  const base = draft.outDir || musicDir || "…";

  return (
    <>
      <div className="drawer-backdrop" onClick={onClose} />
      <aside className="drawer" role="dialog" aria-modal="true" aria-labelledby="settings-title">
        <header>
          <h2 id="settings-title">Ajustes</h2>
          <button className="btn icon ghost" onClick={onClose} aria-label="Cerrar ajustes">
            <Icon name="x" />
          </button>
        </header>

        <div className="body">
          <section>
            <h3>Destino</h3>
            <div className="field">
              <label htmlFor="s-outdir">Carpeta por defecto</label>
              <div className="dest">
                <input id="s-outdir" className="input" value={draft.outDir} placeholder={musicDir} onChange={(e) => set({ outDir: e.target.value })} />
                <button className="btn" onClick={pickFolder} aria-label="Elegir carpeta">
                  <Icon name="folder" />
                </button>
              </div>
            </div>
            <div className="field" style={{ marginTop: "0.75rem" }}>
              <label htmlFor="s-folder-template">Plantilla de carpeta y cue</label>
              <input id="s-folder-template" className="input mono" value={draft.folderTemplate} onChange={(e) => set({ folderTemplate: e.target.value })} />
              <p className="help">Relativa a la carpeta de destino. Los corchetes marcan partes opcionales que desaparecen si la variable está vacía; las comillas simples protegen texto literal.</p>
              <div className="preview" aria-live="polite">
                {base}\{folderPreview}.cue
              </div>
            </div>
            <div className="field" style={{ marginTop: "0.75rem" }}>
              <label htmlFor="s-track-template">Plantilla de nombre de pista</label>
              <input id="s-track-template" className="input mono" value={draft.trackTemplate} onChange={(e) => set({ trackTemplate: e.target.value })} />
              <div className="preview" aria-live="polite">
                {trackPreview}.flac
              </div>
            </div>
            <details className="adv" style={{ marginTop: "0.5rem" }}>
              <summary>Variables disponibles</summary>
              <table className="vars">
                <tbody>
                  {TEMPLATE_VARS.map(([k, v]) => (
                    <tr key={k}>
                      <td>{k}</td>
                      <td>{v}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </details>
          </section>

          <section>
            <h3>Lectura</h3>
            <div className="field">
              <span className="label">Modo por defecto</span>
              <div className="segmented" role="group" aria-label="Modo de lectura">
                {MODE_PRESETS.map((m) => (
                  <button key={m.value} type="button" aria-pressed={draft.mode === m.value} onClick={() => set({ mode: m.value as ReadMode })}>
                    {m.label}
                  </button>
                ))}
              </div>
              <p className="help">{MODE_PRESETS.find((m) => m.value === draft.mode)?.hint}</p>
            </div>
            <div className="field" style={{ marginTop: "0.75rem" }}>
              <span className="label">Velocidad por defecto</span>
              <div className="segmented" role="group" aria-label="Velocidad">
                {SPEED_PRESETS.map((s) => (
                  <button key={s.value} type="button" aria-pressed={draft.speed === s.value} onClick={() => set({ speed: s.value })}>
                    {s.label}
                  </button>
                ))}
              </div>
              <p className="help">{SPEED_PRESETS.find((s) => s.value === draft.speed)?.hint}</p>
            </div>
            <div style={{ marginTop: "0.5rem" }}>
              <Toggle checked={draft.testAndCopy} onChange={(v) => set({ testAndCopy: v })} label="Test & Copy" hint="Dos lecturas completas comparadas entre sí." />
              <Toggle checked={draft.autoRepair} onChange={(v) => set({ autoRepair: v })} label="Reparar automáticamente" hint="Usa la paridad de CUETools DB al terminar si hubo errores." />
              <Toggle
                checked={draft.submitToCtdb}
                onChange={(v) => set({ submitToCtdb: v })}
                label="Enviar resultado a CUETools DB"
                hint="Solo sumas de verificación y paridad, nunca el audio. Ayuda a otros usuarios."
              />
              <Toggle checked={draft.eject} onChange={(v) => set({ eject: v })} label="Expulsar el disco al terminar" />
            </div>
          </section>

          <section>
            <h3>Archivos</h3>
            <div className="field">
              <span className="label">Estilo de salida</span>
              <div className="segmented" role="group" aria-label="Estilo de salida">
                <button type="button" aria-pressed={draft.style === "tracks"} onClick={() => set({ style: "tracks" })}>
                  Una pista por archivo
                </button>
                <button type="button" aria-pressed={draft.style === "image"} onClick={() => set({ style: "image" })}>
                  Imagen única + cue
                </button>
              </div>
            </div>
            <div className="field" style={{ marginTop: "0.75rem" }}>
              <label htmlFor="s-flac">Compresión FLAC: nivel {draft.flacLevel}</label>
              <input id="s-flac" type="range" min={0} max={8} step={1} value={draft.flacLevel} onChange={(e) => set({ flacLevel: Number(e.target.value) })} />
              <p className="help">{FLAC_HINT[draft.flacLevel]} Todos los niveles son sin pérdida: solo cambian tamaño y tiempo de codificación.</p>
            </div>
            <div style={{ marginTop: "0.5rem" }}>
              <Toggle checked={draft.embedCover} onChange={(v) => set({ embedCover: v })} label="Incrustar carátula en los FLAC" />
              <Toggle checked={draft.saveCoverFile} onChange={(v) => set({ saveCoverFile: v })} label="Guardar folder.jpg en la carpeta" />
              <Toggle checked={draft.writeLog} onChange={(v) => set({ writeLog: v })} label="Escribir log del ripeo (.log)" hint="Registro estilo EAC con offset, sectores con error y verificación." />
              <Toggle checked={draft.embedLog} onChange={(v) => set({ embedLog: v })} label="Incrustar el log en los FLAC" />
            </div>
          </section>

          <section>
            <h3>Apariencia</h3>
            <div className="field">
              <span className="label">Color de acento</span>
              <div className="swatches">
                {SWATCHES.map((c) => (
                  <button
                    key={c}
                    type="button"
                    className="swatch"
                    style={{ background: c }}
                    aria-pressed={draft.accent.toLowerCase() === c}
                    aria-label={`Acento ${c}`}
                    onClick={() => set({ accent: c })}
                  />
                ))}
                <input type="color" value={draft.accent} aria-label="Acento personalizado" onChange={(e) => set({ accent: e.target.value })} />
                <span className="small dim mono">{draft.accent}</span>
              </div>
            </div>
            <div className="field" style={{ marginTop: "0.75rem" }}>
              <span className="label">Tema</span>
              <div className="segmented" role="group" aria-label="Tema">
                <button type="button" aria-pressed={draft.theme === "dark"} onClick={() => set({ theme: "dark" })}>
                  <Icon name="moon" size={14} /> Oscuro
                </button>
                <button type="button" aria-pressed={draft.theme === "light"} onClick={() => set({ theme: "light" })}>
                  <Icon name="sun" size={14} /> Claro
                </button>
              </div>
            </div>
            <div style={{ marginTop: "0.5rem" }}>
              <Toggle checked={draft.compactTracks} onChange={(v) => set({ compactTracks: v })} label="Lista de pistas compacta" />
              <Toggle checked={draft.showAdvancedStats} onChange={(v) => set({ showAdvancedStats: v })} label="Estadísticas avanzadas" hint="Muestra CRC por pista en el resultado." />
            </div>
          </section>

          <section>
            <h3>Reproductor</h3>
            <div className="field">
              <span className="label">Modo al abrir Rayao</span>
              <div className="segmented" role="group" aria-label="Modo al abrir">
                <button type="button" aria-pressed={draft.uiMode === "rip"} onClick={() => set({ uiMode: "rip" })}>
                  <Icon name="disc" size={14} /> Ripear
                </button>
                <button type="button" aria-pressed={draft.uiMode === "listen"} onClick={() => set({ uiMode: "listen" })}>
                  <Icon name="headphones" size={14} /> Escuchar
                </button>
              </div>
            </div>
            <div className="field" style={{ marginTop: "0.75rem" }}>
              <span className="label">Carpetas de la biblioteca</span>
              <div className="roots">
                {draft.libraryRoots.length === 0 ? <p className="help">Sin carpetas: se usará la carpeta de destino de los rips.</p> : null}
                <ul>
                  {draft.libraryRoots.map((r) => (
                    <li key={r}>
                      <span className="mono small grow" title={r}>
                        {r}
                      </span>
                      <button className="btn icon ghost" onClick={() => set({ libraryRoots: draft.libraryRoots.filter((x) => x !== r) })} aria-label={"Quitar " + r}>
                        <Icon name="x" size={14} />
                      </button>
                    </li>
                  ))}
                </ul>
                <button className="btn" onClick={addLibraryRoot}>
                  <Icon name="folder" /> Agregar carpeta
                </button>
              </div>
            </div>
            <div className="field" style={{ marginTop: "0.75rem" }}>
              <span className="label">Tamaño de la ventana de Winamp</span>
              <div className="segmented" role="group" aria-label="Tamaño de Winamp">
                <button type="button" aria-pressed={draft.webampScale === 1} onClick={() => set({ webampScale: 1 })}>
                  1x
                </button>
                <button type="button" aria-pressed={draft.webampScale === 2} onClick={() => set({ webampScale: 2 })}>
                  2x
                </button>
              </div>
              <p className="help">Se aplica la próxima vez que se abra el reproductor.</p>
            </div>
            <div style={{ marginTop: "0.5rem" }}>
              <Toggle checked={draft.milkdropOnStart} onChange={(v) => set({ milkdropOnStart: v })} label="Abrir Milkdrop al iniciar" hint="El visualizador se puede abrir y cerrar en cualquier momento desde el reproductor." />
              <Toggle
                checked={draft.useLrclib}
                onChange={(v) => set({ useLrclib: v })}
                label="Buscar letras en LRCLIB"
                hint="Servicio abierto y gratuito. Solo se envían artista, título, álbum y duración de la pista; nunca rutas ni identificadores. Las letras incrustadas en el archivo siempre tienen prioridad."
              />
              <Toggle checked={false} onChange={() => undefined} disabled label="Musixmatch" hint="Próximamente, requiere clave propia. Sus términos exigen atribución y un píxel de seguimiento por cada letra (ADR-0006)." />
            </div>
          </section>
        </div>

        <footer>
          <button className="btn ghost" onClick={() => setDraft({ ...DEFAULT_SETTINGS, outDir: musicDir })}>
            Restaurar por defecto
          </button>
          <button className="btn" onClick={onClose}>
            Cancelar
          </button>
          <button className="btn primary" onClick={() => onSave(draft)}>
            <Icon name="check" /> Guardar
          </button>
        </footer>
      </aside>
    </>
  );
}
