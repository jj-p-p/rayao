import { useEffect, useState } from "react";
import type { ReleaseDto } from "../engine.ts";
import {
  currentSpeed,
  currentTrack,
  elapsedSeconds,
  errorCount,
  etaSeconds,
  formatDuration,
  overallProgress,
  passLabel,
  trackStatuses,
  type State,
} from "../state.ts";
import { Icon } from "./Icon.tsx";
import { Console } from "./Console.tsx";

interface Props {
  state: State;
  meta: ReleaseDto | null;
  onPause: () => void;
  onStop: () => void;
}

const R = 112;
const CIRC = 2 * Math.PI * R;

export function RipView({ state, meta, onPause, onStop }: Props) {
  const [now, setNow] = useState(() => Date.now());
  const [armed, setArmed] = useState(false);

  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    if (!armed) return;
    const id = setTimeout(() => setArmed(false), 4000);
    return () => clearTimeout(id);
  }, [armed]);

  const repairing = state.phase === "repairing";
  const p = overallProgress(state);
  const pct = Math.round(p * 100);
  const track = currentTrack(state);
  const title = track > 0 && meta ? meta.tracks[track - 1]?.title ?? "" : "";
  const speed = currentSpeed(state);
  const errors = errorCount(state);
  const elapsed = elapsedSeconds(state, now);
  const eta = etaSeconds(state, now);
  const trackCount = meta?.tracks.length ?? 0;
  const statuses = trackStatuses(state, trackCount);
  const lastStatus = [...state.log].reverse().find((l) => l.kind === "status")?.text;

  const headline = repairing
    ? state.progress?.text || "Reparando con CUETools DB"
    : state.paused
      ? "En pausa"
      : state.ripTestAndCopy && state.lap === 0
        ? "Pasada de prueba"
        : passLabel(state.read);

  return (
    <div className="rip-layout">
      <div className="card ring-wrap">
        <div className={"ring" + (state.paused ? " paused" : "")} role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}>
          <svg viewBox="0 0 260 260">
            <circle className="disc-spin" cx="130" cy="130" r="86" fill="none" strokeWidth="2" strokeDasharray="6 10" />
            <circle className="track-bg" cx="130" cy="130" r={R} fill="none" strokeWidth="12" />
            <circle
              className="track-fg"
              cx="130"
              cy="130"
              r={R}
              fill="none"
              strokeWidth="12"
              strokeLinecap="round"
              strokeDasharray={CIRC}
              strokeDashoffset={CIRC * (1 - p)}
            />
          </svg>
          <div className="center">
            <div className="pct">{pct}%</div>
            <div className="sub">{headline}</div>
          </div>
        </div>

        <div className="now-playing">
          {repairing ? (
            <div className="t">{state.repairEntry ? `Referencia CTDB con confianza ${state.repairEntry.confidence}` : "Buscando referencia en CTDB"}</div>
          ) : track > 0 ? (
            <>
              <div className="small dim">Pista {String(track).padStart(2, "0")}</div>
              <div className="t">{title}</div>
            </>
          ) : (
            <div className="t muted">{lastStatus ?? "Preparando la unidad"}</div>
          )}
        </div>

        <div className="stats">
          <div className="stat">
            <div className="k">Velocidad</div>
            <div className="v">{repairing ? "-" : speed > 0 ? speed.toFixed(1) + "x" : "-"}</div>
          </div>
          <div className="stat">
            <div className="k">Sectores con error</div>
            <div className={"v" + (errors > 0 ? " err" : " ok")}>{repairing ? "-" : errors}</div>
          </div>
          <div className="stat">
            <div className="k">Transcurrido</div>
            <div className="v">{formatDuration(elapsed)}</div>
          </div>
          <div className="stat">
            <div className="k">Restante</div>
            <div className="v">{eta === null ? "-" : formatDuration(eta)}</div>
          </div>
        </div>

        {state.speedInfo && !state.speedInfo.ok ? (
          <div className="notice warn small">
            <Icon name="alert" />
            <div>La lectora no aceptó el límite de velocidad: {state.speedInfo.problem ?? "sin detalle"}. Sigue a su velocidad propia.</div>
          </div>
        ) : null}

        <div className="row" style={{ width: "100%" }}>
          <button className="btn grow" onClick={onPause} disabled={repairing && !state.read} aria-pressed={state.paused}>
            <Icon name={state.paused ? "play" : "pause"} /> {state.paused ? "Reanudar" : "Pausar"}
          </button>
          <button
            className={"btn danger grow" + (armed ? " armed" : "")}
            onClick={() => {
              if (armed) {
                setArmed(false);
                onStop();
              } else {
                setArmed(true);
              }
            }}
            disabled={state.stopRequested}
          >
            <Icon name="stop" /> {state.stopRequested ? "Deteniendo" : armed ? "Confirmar detener" : "Detener"}
          </button>
        </div>
      </div>

      <div className="stack">
        <div className="card">
          <h3>{meta ? `${meta.artist} - ${meta.album}` : "Disco"}</h3>
          <table className="tracks">
            <thead>
              <tr>
                <th className="num">N.º</th>
                <th>Título</th>
                <th className="status">Estado</th>
              </tr>
            </thead>
            <tbody>
              {(meta?.tracks ?? []).map((t, i) => {
                const st = repairing ? "done" : statuses[i] ?? "pending";
                return (
                  <tr key={i}>
                    <td className="num">{String(i + 1).padStart(2, "0")}</td>
                    <td>{t.title}</td>
                    <td className="status">
                      <span className={"track-state " + st}>
                        <Icon name={st === "done" ? "check" : st === "reading" ? "disc" : "info"} size={14} />
                        {st === "done" ? "lista" : st === "reading" ? "leyendo" : "pendiente"}
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <Console lines={state.log} />
      </div>
    </div>
  );
}
