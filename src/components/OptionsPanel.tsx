import { open } from "@tauri-apps/plugin-dialog";
import type { LookupResult } from "../engine.ts";
import { MODE_PRESETS, SPEED_PRESETS, type ReadMode, type Settings } from "../settings.ts";
import { Icon } from "./Icon.tsx";
import { Toggle } from "./Toggle.tsx";

interface Props {
  settings: Settings;
  lookup: LookupResult;
  canRip: boolean;
  onChange: (patch: Partial<Settings>) => void;
  onRip: () => void;
}

export function OptionsPanel({ settings, lookup, canRip, onChange, onRip }: Props) {
  const mode = MODE_PRESETS.find((m) => m.value === settings.mode);
  const speed = SPEED_PRESETS.find((s) => s.value === settings.speed);
  const risky = settings.mode === 0 || settings.speed === 0;
  const noReference = !lookup.accurateRip.found && !lookup.ctdb.found;

  async function pickFolder() {
    try {
      const chosen = await open({ directory: true, multiple: false, defaultPath: settings.outDir || undefined, title: "Carpeta de destino" });
      if (typeof chosen === "string" && chosen) onChange({ outDir: chosen });
    } catch {
      // El diálogo se canceló o no está disponible; el campo editable sigue funcionando.
    }
  }

  return (
    <div className="card">
      <h2>Opciones de ripeo</h2>

      <div className="opt-block">
        <span className="label">Modo de lectura</span>
        <div className="segmented" role="group" aria-label="Modo de lectura">
          {MODE_PRESETS.map((m) => (
            <button key={m.value} type="button" aria-pressed={settings.mode === m.value} onClick={() => onChange({ mode: m.value as ReadMode })}>
              {m.label}
            </button>
          ))}
        </div>
        <div className="hint">{mode?.hint}</div>
      </div>

      <div className="opt-block">
        <span className="label">Velocidad</span>
        <div className="segmented" role="group" aria-label="Velocidad de lectura">
          {SPEED_PRESETS.map((s) => (
            <button key={s.value} type="button" aria-pressed={settings.speed === s.value} onClick={() => onChange({ speed: s.value })}>
              {s.label}
            </button>
          ))}
        </div>
        <div className="hint">{speed?.hint}</div>
      </div>

      <div className="opt-block">
        <span className="label">Salida</span>
        <div className="segmented" role="group" aria-label="Formato de salida">
          <button type="button" aria-pressed={settings.style === "tracks"} onClick={() => onChange({ style: "tracks" })}>
            Una pista por archivo
          </button>
          <button type="button" aria-pressed={settings.style === "image"} onClick={() => onChange({ style: "image" })}>
            Imagen única + cue
          </button>
        </div>
        <div className="hint">FLAC sin pérdida en ambos casos, con cue, log y carátula.</div>
      </div>

      <div className="opt-block">
        <Toggle
          checked={settings.testAndCopy}
          onChange={(v) => onChange({ testAndCopy: v })}
          label="Test & Copy"
          hint="Lee el disco dos veces y compara. Duplica el tiempo; máxima certeza."
        />
        <Toggle
          checked={settings.autoRepair}
          onChange={(v) => onChange({ autoRepair: v })}
          label="Reparar automáticamente"
          hint="Si quedan sectores ilegibles y CUETools DB tiene datos, reconstruye la copia."
        />
      </div>

      <div className="opt-block">
        <label className="label" htmlFor="out-dir">
          Carpeta de destino
        </label>
        <div className="dest">
          <input id="out-dir" className="input" value={settings.outDir} onChange={(e) => onChange({ outDir: e.target.value })} />
          <button className="btn" onClick={pickFolder} aria-label="Elegir carpeta">
            <Icon name="folder" />
          </button>
        </div>
        <div className="hint">Se crea una subcarpeta por artista y álbum según la plantilla de los ajustes.</div>
      </div>

      {risky ? (
        <div className="notice warn" style={{ marginTop: "0.75rem" }}>
          <Icon name="alert" />
          <div>
            {settings.mode === 0 ? "El modo rápido no reintenta lecturas dudosas. " : ""}
            {settings.speed === 0 ? "A velocidad máxima un disco partido puede romperse dentro de la lectora. " : ""}
            Para un disco dañado conviene modo Seguro o Paranoico y 4x u 8x.
          </div>
        </div>
      ) : null}

      {noReference ? (
        <div className="notice info" style={{ marginTop: "0.75rem" }}>
          <Icon name="info" />
          <div>
            Ninguna base tiene este disco. No se podrá verificar contra otros usuarios ni reparar; la garantía será la lectura
            segura. Tu resultado se enviará a CUETools DB para el siguiente que lo ripee.
          </div>
        </div>
      ) : null}

      <div style={{ marginTop: "1rem" }}>
        <button className="btn primary big" style={{ width: "100%" }} onClick={onRip} disabled={!canRip}>
          <Icon name="play" /> Ripear
        </button>
      </div>
    </div>
  );
}
