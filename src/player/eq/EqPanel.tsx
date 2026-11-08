import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { open, save } from "@tauri-apps/plugin-dialog";
import { Icon } from "../../components/Icon.tsx";
import { playerApi } from "../api.ts";
import type { Album, Track } from "../types.ts";
import {
  albumIdForTrack,
  clampProfile,
  describeApproximation,
  EMPTY_PROFILES,
  EQ_BANDS,
  flatProfile,
  fromApoConfig,
  isFlat,
  normalizeProfiles,
  sameProfile,
  toApoConfig,
  WINAMP_PRESETS,
  type ApproximationReport,
  type EqProfile,
  type EqProfiles,
} from "./model.ts";
import { applyProfile, isEqOn, readProfile, setEqOn, type EqStoreLike } from "./webampEq.ts";

interface Props {
  open: boolean;
  store: EqStoreLike | null;
  current: Track | null;
  albums: Album[];
  fallback: "global" | "leave";
  onFallback: (v: "global" | "leave") => void;
  onError: (msg: string | null) => void;
}

const BAND_LABEL: Record<number, string> = { 1000: "1k", 3000: "3k", 6000: "6k", 12000: "12k", 14000: "14k", 16000: "16k" };

function bandLabel(f: number): string {
  return BAND_LABEL[f] ?? String(f);
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * Winamp's ten bands plus preamp, mirrored from Webamp's store, with a
 * profile per album (ADR-0009, stage 1). Rayao equalizes its own playback
 * only; this is not Equalizer APO for the whole system.
 */
export function EqPanel({ open: isOpen, store, current, albums, fallback, onFallback, onError }: Props) {
  const [profiles, setProfiles] = useState<EqProfiles>(EMPTY_PROFILES);
  const [live, setLive] = useState<EqProfile>(flatProfile("Actual"));
  const [on, setOn] = useState(false);
  const [presetName, setPresetName] = useState("");
  const [importing, setImporting] = useState<{ profile: EqProfile; report: ApproximationReport; file: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const lastAlbum = useRef<string | null>(null);
  const suppressMirror = useRef(0);

  const albumId = useMemo(() => albumIdForTrack(albums, current?.path ?? null), [albums, current?.path]);
  const albumProfile = albumId ? profiles.byAlbum[albumId] ?? null : null;

  // Profiles from disk, once.
  useEffect(() => {
    let cancelled = false;
    playerApi
      .eqProfilesGet()
      .then((p) => {
        if (!cancelled) setProfiles(normalizeProfiles(p));
      })
      .catch((err) => onError("No se pudieron leer los perfiles de ecualización: " + errorText(err)));
    return () => {
      cancelled = true;
    };
  }, [onError]);

  // Mirror Webamp's sliders (the user may drag the skin's own equalizer).
  useEffect(() => {
    if (!store) return;
    const sync = () => {
      setOn(isEqOn(store));
      if (suppressMirror.current > 0) return;
      const p = readProfile(store, "Actual");
      setLive((prev) => (sameProfile(prev, p) ? prev : p));
    };
    sync();
    return store.subscribe(sync);
  }, [store]);

  const push = useCallback(
    (p: EqProfile) => {
      if (!store) return;
      suppressMirror.current++;
      try {
        applyProfile(store, p);
      } finally {
        suppressMirror.current--;
      }
      setLive({ ...p, name: "Actual" });
    },
    [store],
  );

  // Automatic profile when the current album changes.
  useEffect(() => {
    if (!store) return;
    if (albumId === lastAlbum.current) return;
    lastAlbum.current = albumId;
    if (albumProfile) push(albumProfile);
    else if (fallback === "global" && profiles.global) push(profiles.global);
  }, [albumId, albumProfile, fallback, profiles.global, push, store]);

  const persist = useCallback(
    async (next: EqProfiles) => {
      setSaving(true);
      try {
        await playerApi.eqProfilesSet(next);
        setProfiles(next);
      } catch (err) {
        onError("No se pudo guardar el perfil: " + errorText(err));
      } finally {
        setSaving(false);
      }
    },
    [onError],
  );

  function setBand(i: number, value: number) {
    const bands = live.bands.slice();
    bands[i] = value;
    push({ ...live, bands });
  }

  function setPreamp(value: number) {
    push({ ...live, preamp: value });
  }

  async function saveForAlbum() {
    if (!albumId || !current) return;
    const p = clampProfile({ ...live, name: current.album, source: "manual" }, current.album);
    await persist({ ...profiles, byAlbum: { ...profiles.byAlbum, [albumId]: p } });
  }

  async function removeForAlbum() {
    if (!albumId) return;
    const byAlbum = { ...profiles.byAlbum };
    delete byAlbum[albumId];
    await persist({ ...profiles, byAlbum });
  }

  async function saveGlobal() {
    await persist({ ...profiles, global: clampProfile({ ...live, name: "Global", source: "manual" }, "Global") });
  }

  async function savePreset() {
    const name = presetName.trim();
    if (!name) return;
    await persist({ ...profiles, presets: { ...profiles.presets, [name]: clampProfile({ ...live, name, source: "manual" }, name) } });
    setPresetName("");
  }

  function applyPreset(name: string) {
    const p = WINAMP_PRESETS.find((x) => x.name === name) ?? profiles.presets[name];
    if (p) push(p);
  }

  async function importFile() {
    try {
      const chosen = await open({ multiple: false, title: "Configuración de Equalizer APO o Peace", filters: [{ name: "Configuración APO", extensions: ["txt"] }] });
      if (typeof chosen !== "string" || !chosen) return;
      const text = await playerApi.eqImportFile(chosen);
      const name = chosen.split(/[\\/]/).pop() ?? "APO";
      setImporting({ ...fromApoConfig(text, name), file: chosen });
    } catch (err) {
      onError("No se pudo importar: " + errorText(err));
    }
  }

  async function exportFile() {
    try {
      const target = await save({ title: "Exportar a Equalizer APO", defaultPath: "config.txt", filters: [{ name: "Configuración APO", extensions: ["txt"] }] });
      if (!target) return;
      await playerApi.eqExportApo(target, toApoConfig({ ...live, name: current?.album ?? "Rayao" }));
    } catch (err) {
      onError("No se pudo exportar: " + errorText(err));
    }
  }

  const status = albumProfile
    ? `Perfil: ${current?.album ?? "álbum"}`
    : fallback === "global" && profiles.global
      ? "Perfil: global"
      : "Perfil: ninguno (EQ tal como está)";
  const dirtyForAlbum = albumProfile ? !sameProfile(albumProfile, live) : !isFlat(live);

  return (
    <section id="eq-panel" className="card eq-panel" hidden={!isOpen} aria-label="Ecualizador">
      <div className="eq-head">
        <strong>Ecualizador</strong>
        <button className="btn small" aria-pressed={on} disabled={!store} onClick={() => store && setEqOn(store, !on)} title="El mismo botón ON de la ventana de Winamp">
          {on ? "Encendido" : "Apagado"}
        </button>
        <span className="eq-status">
          {status}
          {dirtyForAlbum && albumId ? " (cambios sin guardar)" : ""}
        </span>
        <span className="grow" />
        <label className="small dim">
          Sin perfil de álbum:{" "}
          <select className="input" style={{ width: "auto" }} value={fallback} onChange={(e) => onFallback(e.target.value as "global" | "leave")}>
            <option value="leave">dejar el EQ como está</option>
            <option value="global">aplicar el perfil global</option>
          </select>
        </label>
      </div>

      <div className="eq-sliders">
        <div className="eq-band preamp">
          <span className="db">{live.preamp > 0 ? "+" : ""}{live.preamp} dB</span>
          <input
            type="range"
            min={-12}
            max={12}
            step={0.5}
            value={live.preamp}
            onChange={(e) => setPreamp(Number(e.target.value))}
            onDoubleClick={() => setPreamp(0)}
            aria-label="Preamp"
            disabled={!store}
          />
          <span>Preamp</span>
        </div>
        {EQ_BANDS.map((f, i) => (
          <div className="eq-band" key={f}>
            <span className="db">{live.bands[i] > 0 ? "+" : ""}{live.bands[i]} dB</span>
            <input
              type="range"
              min={-12}
              max={12}
              step={0.5}
              value={live.bands[i]}
              onChange={(e) => setBand(i, Number(e.target.value))}
              onDoubleClick={() => setBand(i, 0)}
              aria-label={"Banda de " + f + " Hz"}
              disabled={!store}
            />
            <span>{bandLabel(f)}</span>
          </div>
        ))}
      </div>

      <div className="eq-actions">
        <select className="input" style={{ width: "auto" }} value="" onChange={(e) => e.target.value && applyPreset(e.target.value)} aria-label="Presets" disabled={!store}>
          <option value="">Presets</option>
          <optgroup label="Winamp">
            {WINAMP_PRESETS.map((p) => (
              <option key={p.name} value={p.name}>
                {p.name}
              </option>
            ))}
          </optgroup>
          {Object.keys(profiles.presets).length > 0 ? (
            <optgroup label="Míos">
              {Object.keys(profiles.presets).map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </optgroup>
          ) : null}
        </select>
        <button className="btn" onClick={() => push(flatProfile())} disabled={!store}>
          Plano
        </button>
        <button className="btn primary" onClick={saveForAlbum} disabled={!store || !albumId || saving}>
          <Icon name="check" /> Guardar para este álbum
        </button>
        {albumProfile ? (
          <button className="btn" onClick={removeForAlbum} disabled={saving}>
            <Icon name="x" /> Quitar perfil del álbum
          </button>
        ) : null}
        <button className="btn" onClick={saveGlobal} disabled={!store || saving}>
          Guardar como global
        </button>
        <span className="row" style={{ gap: "0.3rem" }}>
          <input className="input" style={{ width: "10rem" }} placeholder="Nombre de preset" value={presetName} onChange={(e) => setPresetName(e.target.value)} aria-label="Nombre del preset" />
          <button className="btn" onClick={savePreset} disabled={!presetName.trim() || saving}>
            Guardar preset
          </button>
        </span>
        <span className="grow" />
        <button className="btn" onClick={importFile} disabled={!store}>
          <Icon name="folder" /> Importar Peace/APO
        </button>
        <button className="btn" onClick={exportFile}>
          <Icon name="log" /> Exportar a APO
        </button>
      </div>

      {importing ? (
        <div className="eq-import" role="dialog" aria-label="Importar configuración">
          <strong>{importing.file.split(/[\\/]/).pop()}</strong>
          <p className="eq-note">{describeApproximation(importing.report)}</p>
          <div className="row" style={{ gap: "0.4rem" }}>
            <button
              className="btn primary"
              onClick={() => {
                push(importing.profile);
                setImporting(null);
              }}
            >
              Aplicar
            </button>
            <button className="btn ghost" onClick={() => setImporting(null)}>
              Cancelar
            </button>
          </div>
        </div>
      ) : null}

      <p className="eq-note">Rayao ecualiza su propia reproducción; no cambia el audio del sistema como Equalizer APO.</p>
    </section>
  );
}
