import { Component, type ErrorInfo, type ReactNode } from "react";
import { reportFrontendError } from "../diagnostics.ts";
import { Icon } from "./Icon.tsx";

interface Props {
  /** Name of the area, shown in the message and the log ("reproductor", "ripeo"). */
  area: string;
  /** Lets the user leave the failing area (for example, go back to ripping). */
  onLeave?: () => void;
  leaveLabel?: string;
  children: ReactNode;
}

interface State {
  error: Error | null;
  detail: string;
}

/**
 * Keeps one broken area from taking the whole window with it: React unmounts the
 * entire tree on an uncaught render error, which the user sees as the app "dying".
 * The error is written to the diagnostics log and shown with a way out.
 */
export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null, detail: "" };

  static getDerivedStateFromError(error: Error): Partial<State> {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    const detail = (info.componentStack ?? "").trim();
    this.setState({ detail });
    void reportFrontendError("render:" + this.props.area, error, detail);
  }

  reset = () => this.setState({ error: null, detail: "" });

  render() {
    const { error, detail } = this.state;
    if (!error) return this.props.children;
    const text = `${error.name}: ${error.message}\n${error.stack ?? ""}\n${detail}`;
    return (
      <div className="card error-boundary" role="alert">
        <h2>
          <Icon name="alert" /> Falló la sección "{this.props.area}"
        </h2>
        <p className="small">
          La interfaz se recuperó y el detalle quedó en el registro de diagnóstico (ajustes, "Abrir registro").
        </p>
        <pre className="small mono">{error.name}: {error.message}</pre>
        <div className="row wrap">
          <button className="btn" onClick={this.reset}>
            <Icon name="refresh" /> Reintentar
          </button>
          {this.props.onLeave ? (
            <button className="btn primary" onClick={this.props.onLeave}>
              <Icon name="disc" /> {this.props.leaveLabel ?? "Salir de esta sección"}
            </button>
          ) : null}
          <button className="btn ghost" onClick={() => void navigator.clipboard?.writeText(text)}>
            <Icon name="log" /> Copiar detalle
          </button>
        </div>
      </div>
    );
  }
}
