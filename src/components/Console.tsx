import { useEffect, useRef, useState } from "react";
import type { LogLine } from "../state.ts";
import { Icon } from "./Icon.tsx";

interface Props {
  lines: LogLine[];
  defaultOpen?: boolean;
}

function stamp(at: number): string {
  const d = new Date(at);
  return [d.getHours(), d.getMinutes(), d.getSeconds()].map((n) => String(n).padStart(2, "0")).join(":");
}

export function Console({ lines, defaultOpen = false }: Props) {
  const [open, setOpen] = useState(defaultOpen);
  const pre = useRef<HTMLPreElement>(null);

  useEffect(() => {
    if (open && pre.current) pre.current.scrollTop = pre.current.scrollHeight;
  }, [lines.length, open]);

  return (
    <div className="console">
      <header onClick={() => setOpen((o) => !o)} role="button" tabIndex={0} onKeyDown={(e) => (e.key === "Enter" || e.key === " " ? setOpen((o) => !o) : null)} aria-expanded={open}>
        <span>
          Registro del motor · {lines.length} {lines.length === 1 ? "línea" : "líneas"}
        </span>
        <Icon name={open ? "chevron-up" : "chevron-down"} />
      </header>
      {open ? (
        <pre ref={pre}>
          {lines.length === 0
            ? "Sin mensajes todavía."
            : lines.map((l, i) => (
                <div key={i} className={"l-" + l.kind}>
                  <span className="dim">{stamp(l.at)}</span> {l.text}
                </div>
              ))}
        </pre>
      ) : null}
    </div>
  );
}
