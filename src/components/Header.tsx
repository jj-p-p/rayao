import type { DriveDto } from "../engine.ts";
import { Icon, Logo } from "./Icon.tsx";

interface Props {
  drives: DriveDto[];
  selectedDrive: string | null;
  enginePresent: boolean | null;
  busy: boolean;
  onSelectDrive: (letter: string) => void;
  onRefresh: () => void;
  onOpenSettings: () => void;
}

function driveLabel(d: DriveDto): string {
  const name = d.arName ?? d.eacName ?? "Unidad óptica";
  const disc = d.hasAudio ? "CD de audio" : d.hasDisc ? "sin audio" : "sin disco";
  return `${d.letter}:  ${name}  (${disc})`;
}

export function Header({ drives, selectedDrive, enginePresent, busy, onSelectDrive, onRefresh, onOpenSettings }: Props) {
  return (
    <header className="header">
      <div className="brand">
        <Logo />
        <span>Rayao</span>
        <span className="tag">ripeo verificado</span>
      </div>
      <div className="spacer" />
      <label className="sr-only" htmlFor="drive-select">
        Unidad
      </label>
      <select
        id="drive-select"
        className="input"
        style={{ width: "auto", minWidth: 260 }}
        value={selectedDrive ?? ""}
        disabled={busy || drives.length === 0}
        onChange={(e) => onSelectDrive(e.target.value)}
      >
        {drives.length === 0 ? <option value="">Sin unidades detectadas</option> : null}
        {drives.map((d) => (
          <option key={d.letter} value={d.letter}>
            {driveLabel(d)}
          </option>
        ))}
      </select>
      <button className="btn icon" onClick={onRefresh} disabled={busy} aria-label="Volver a detectar unidades y disco" title="Volver a detectar">
        <Icon name="refresh" />
      </button>
      <span className={"engine-dot" + (enginePresent ? "" : " off")} title={enginePresent ? "Motor listo" : "Motor no encontrado"}>
        {enginePresent === null ? "motor" : enginePresent ? "motor listo" : "sin motor"}
      </span>
      <button className="btn icon" onClick={onOpenSettings} aria-label="Ajustes" title="Ajustes">
        <Icon name="settings" />
      </button>
    </header>
  );
}
