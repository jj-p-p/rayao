import { useState } from "react";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import type { RipDone } from "../engine.ts";
import { formatDuration, verdict, verifiedBy, type State, type Verdict } from "../state.ts";
import { Icon, type IconName } from "./Icon.tsx";
import { Console } from "./Console.tsx";

interface Props {
  state: State;
  done: RipDone;
  showAdvanced: boolean;
  onRepair: () => void;
  onAnother: () => void;
  /** Switches to the player and queues the album that was just ripped. */
  onListen?: (folder: string) => void;
}

const copy: Record<Verdict, { icon: IconName; title: string; text: (d: RipDone) => string }> = {
  exact: {
    icon: "check",
    title: "Copia exacta verificada",
    text: (d) => {
      const by = verifiedBy(d);
      const source =
        by === "both" ? "AccurateRip y CUETools DB" : by === "ctdb" ? "CUETools DB" : "AccurateRip";
      return `Cada pista coincide bit a bit con las copias de otros usuarios en ${source}. No hay nada que reparar.`;
    },
  },
  repaired: {
    icon: "repair",
    title: "Reparada con CUETools DB",
    text: (d) =>
      "El disco tenía sectores ilegibles; se reconstruyeron con los datos de paridad de la comunidad y la copia final verifica. Los archivos originales con errores quedaron en la subcarpeta \"original (con errores)\"." +
      (d.repairStatus ? " " + d.repairStatus : ""),
  },
  errors: {
    icon: "alert",
    title: "",
    text: (d) =>
      d.canRepair
        ? "Hay sectores que la lectora no pudo leer, pero CUETools DB tiene una referencia que puede reconstruirlos."
        : "Hay sectores que la lectora no pudo leer y ninguna referencia en CUETools DB permite reconstruirlos. Puedes reintentar con modo Paranoico, limpiando el disco o con otra lectora." +
          (d.repairStatus ? " " + d.repairStatus : ""),
  },
  unverified: {
    icon: "info",
    title: "Sin referencia en las bases",
    text: () =>
      "Ni AccurateRip ni CUETools DB conocían este disco. La copia se leyó en modo seguro con reintentos y sin sectores con error, y tus sumas se enviaron a CUETools DB para que el siguiente usuario sí tenga contra qué comparar.",
  },
  mismatch: {
    icon: "alert",
    title: "No coincide con las referencias",
    text: () =>
      "La lectura no tuvo errores, pero las sumas no coinciden con las de otros usuarios. Suele ser una edición distinta del disco o un offset de lectora incorrecto. Revisa el log.",
  },
};

export function ResultView({ state, done, showAdvanced, onRepair, onAnother, onListen }: Props) {
  const [showLog, setShowLog] = useState(false);
  const v = verdict(done, state.databases);
  const c = copy[v];
  const title = v === "errors" ? `Con errores en ${done.failedSectors} ${done.failedSectors === 1 ? "sector" : "sectores"}` : c.title;
  const arKnown = done.tracks.some((t) => t.arTotal > 0);
  const ctdbKnown = done.tracks.some((t) => t.ctdbTotal > 0);

  async function openFolder() {
    const target = done.cuePath || done.outDir;
    try {
      await revealItemInDir(target);
    } catch {
      try {
        await revealItemInDir(done.outDir);
      } catch {
        // Sin explorador disponible; la ruta se muestra en pantalla igual.
      }
    }
  }

  return (
    <div className="stack">
      <div className={"verdict " + v}>
        <div className="mark">
          <Icon name={c.icon} size={30} />
        </div>
        <div className="grow">
          <h1>{title}</h1>
          <p>{c.text(done)}</p>
          <p className="small dim mono" style={{ marginTop: "0.4rem" }}>
            {done.status}
            {done.elapsedSeconds > 0 ? ` · ${formatDuration(done.elapsedSeconds)}` : ""}
          </p>
        </div>
      </div>

      {done.untaggedFiles && done.untaggedFiles.length > 0 ? (
        <div className="card warn" role="status">
          <strong>Audio intacto, etiquetas pendientes.</strong> Otro programa mantuvo abiertos estos archivos
          y no se pudieron etiquetar: {done.untaggedFiles.map((f) => f.split(/[\\/]/).pop()).join(", ")}. Puedes
          cerrar ese programa y usar "Verificar carpeta" para completar las etiquetas.
        </div>
      ) : null}

      <div className="row wrap">
        {v === "errors" && done.canRepair ? (
          <button className="btn primary" onClick={onRepair}>
            <Icon name="repair" /> Reparar ahora
          </button>
        ) : null}
        {onListen && done.outDir ? (
          <button className={"btn" + (v === "errors" ? "" : " primary")} onClick={() => onListen(done.outDir)}>
            <Icon name="headphones" /> Escuchar ahora
          </button>
        ) : null}
        <button className="btn" onClick={openFolder}>
          <Icon name="folder" /> Abrir carpeta
        </button>
        <button className="btn" onClick={() => setShowLog((s) => !s)} aria-pressed={showLog}>
          <Icon name="log" /> {showLog ? "Ocultar log" : "Ver log"}
        </button>
        <button className="btn ghost" onClick={onAnother}>
          <Icon name="eject" /> Ripear otro disco
        </button>
        <span className="small dim mono grow" style={{ textAlign: "right" }} title={done.cuePath}>
          {done.outDir}
        </span>
      </div>

      {showLog ? (
        <div className="card log-panel">
          <h3>Log del ripeo</h3>
          <pre>{done.logText || "El motor no entregó log."}</pre>
        </div>
      ) : null}

      <div className="card">
        <h3>Pistas</h3>
        <table className="tracks">
          <thead>
            <tr>
              <th className="num">N.º</th>
              <th>Título</th>
              <th className="right" title="Confianza AccurateRip / copias conocidas">
                AccurateRip
              </th>
              <th className="right" title="Confianza CUETools DB / entradas conocidas">
                CTDB
              </th>
              <th className="right">Sectores con error</th>
              {showAdvanced ? <th className="right">CRC</th> : null}
            </tr>
          </thead>
          <tbody>
            {done.tracks.map((t) => {
              const arOk = t.arTotal > 0 && t.arConfidence > 0;
              const arBad = t.arTotal > 0 && t.arConfidence === 0;
              return (
                <tr key={t.number}>
                  <td className="num">{String(t.number).padStart(2, "0")}</td>
                  <td>{t.title}</td>
                  <td className="right">
                    {t.arTotal > 0 ? (
                      <span className={"badge " + (arOk ? "ok" : "err")}>
                        {t.arConfidence}/{t.arTotal}
                      </span>
                    ) : (
                      <span className="dim">{arKnown ? "-" : "sin datos"}</span>
                    )}
                    {arBad ? <span className="sr-only">no coincide</span> : null}
                  </td>
                  <td className="right">
                    {t.ctdbTotal > 0 ? (
                      <span className={"badge " + (t.ctdbConfidence > 0 ? "ok" : "err")}>
                        {t.ctdbConfidence}/{t.ctdbTotal}
                      </span>
                    ) : (
                      <span className="dim">{ctdbKnown ? "-" : "sin datos"}</span>
                    )}
                  </td>
                  <td className="right">
                    {t.failedSectors > 0 ? <span className="badge err">{t.failedSectors}</span> : <span className="badge ok">0</span>}
                  </td>
                  {showAdvanced ? <td className="right mono small">{t.arCrc}</td> : null}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <Console lines={state.log} />
    </div>
  );
}
