import { useState } from "react";
import { Icon } from "./Icon.tsx";

export type EmptyKind = "no-engine" | "no-drives" | "no-disc" | "blocked" | "scanning" | "no-audio";

interface Props {
  kind: EmptyKind;
  enginePath?: string;
  driveError?: string;
  onRefresh: () => void;
}

export function defenderCommand(enginePath: string): string {
  return (
    'powershell -Command "Start-Process powershell -Verb RunAs -ArgumentList ' +
    "'-NoProfile -Command Add-MpPreference -ControlledFolderAccessAllowedApplications \\\"" +
    enginePath +
    "\\\"'\""
  );
}

export function EmptyState({ kind, enginePath, driveError, onRefresh }: Props) {
  const [copied, setCopied] = useState(false);

  async function copy(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  }

  if (kind === "scanning") {
    return (
      <div className="empty" aria-live="polite">
        <div className="icon-wrap">
          <Icon name="disc" size={40} />
        </div>
        <h1>Leyendo el disco</h1>
        <p>Tabla de contenidos, AccurateRip, CUETools DB y metadatos. Unos segundos.</p>
      </div>
    );
  }

  if (kind === "no-engine") {
    return (
      <div className="empty">
        <div className="icon-wrap">
          <Icon name="alert" size={40} />
        </div>
        <h1>No encuentro el motor de ripeo</h1>
        <p>
          Rayao delega la lectura en RayaoEngine.exe, construido sobre las librerías de CUETools. Compílalo con{" "}
          <code>pnpm engine</code> y vuelve a intentar.
        </p>
        {enginePath ? <p className="small dim mono">{enginePath}</p> : null}
        <button className="btn" onClick={onRefresh}>
          <Icon name="refresh" /> Reintentar
        </button>
      </div>
    );
  }

  if (kind === "blocked") {
    const cmd = enginePath ? defenderCommand(enginePath) : "";
    return (
      <div className="empty">
        <div className="icon-wrap">
          <Icon name="shield" size={40} />
        </div>
        <h1>Windows está bloqueando el acceso a la lectora</h1>
        <p>
          El "Acceso controlado a carpetas" de Seguridad de Windows es la protección contra ransomware. Además de proteger
          carpetas, impide que las aplicaciones que no reconoce hablen directamente con las unidades de disco, y leer un CD
          sector a sector (SCSI) requiere justamente ese acceso.
        </p>
        <div className="guide stack">
          <div className="notice info">
            <Icon name="info" />
            <div>
              Autoriza solo al motor de Rayao ejecutando este comando en PowerShell. Pedirá permisos de administrador una
              sola vez y no cambia nada más de la protección.
            </div>
          </div>
          <div className="cmd">
            <pre>{cmd || "No se pudo determinar la ruta del motor."}</pre>
            <button className="btn" onClick={() => copy(cmd)} disabled={!cmd} aria-label="Copiar comando">
              <Icon name={copied ? "check" : "copy"} /> {copied ? "Copiado" : "Copiar"}
            </button>
          </div>
          {driveError ? <p className="small dim">Detalle del motor: {driveError}</p> : null}
          <div>
            <button className="btn primary" onClick={onRefresh}>
              <Icon name="refresh" /> Ya lo autoricé, volver a intentar
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (kind === "no-drives") {
    return (
      <div className="empty">
        <div className="icon-wrap">
          <Icon name="disc" size={40} />
        </div>
        <h1>No hay unidades ópticas</h1>
        <p>Conecta la lectora de CD y vuelve a detectar.</p>
        <button className="btn" onClick={onRefresh}>
          <Icon name="refresh" /> Volver a detectar
        </button>
      </div>
    );
  }

  if (kind === "no-audio") {
    return (
      <div className="empty">
        <div className="icon-wrap">
          <Icon name="music" size={40} />
        </div>
        <h1>Este disco no tiene pistas de audio</h1>
        <p>Rayao solo ripea CDs de audio. Prueba con otro disco.</p>
        <button className="btn" onClick={onRefresh}>
          <Icon name="refresh" /> Volver a detectar
        </button>
      </div>
    );
  }

  return (
    <div className="empty">
      <div className="icon-wrap">
        <Icon name="disc" size={40} />
      </div>
      <h1>Inserta un CD de audio</h1>
      <p>Cuando la lectora lo reconozca, vuelve a detectar. Rayao consultará las bases de datos antes de ripear.</p>
      {driveError ? <p className="small dim">Detalle del motor: {driveError}</p> : null}
      <button className="btn primary" onClick={onRefresh}>
        <Icon name="refresh" /> Volver a detectar
      </button>
    </div>
  );
}
