// Vista previa local de las plantillas de CUETools (General.ReplaceMultiple).
//
// Sintaxis soportada, la misma que usa el motor para nombrar carpetas y pistas:
//   %variable%      se sustituye por su valor
//   [ ... ]         grupo opcional: se emite solo si alguna variable interna resolvió
//   ' ... '         literal entre comillas (dos comillas seguidas = una comilla)
// Es solo una vista previa para la UI; el nombre definitivo lo genera el motor.

export type TemplateVars = Record<string, string | null | undefined>;

export function renderTemplate(template: string, vars: TemplateVars): string {
  const { text } = renderSegment(template, 0, vars, false);
  return text;
}

function lookup(vars: TemplateVars, name: string): string | null {
  const v = vars[name.toLowerCase()];
  if (v === undefined || v === null) return null;
  const s = String(v).trim();
  return s === "" ? null : s;
}

function renderSegment(
  src: string,
  start: number,
  vars: TemplateVars,
  insideGroup: boolean,
): { text: string; end: number; resolved: boolean } {
  let out = "";
  let resolved = false;
  let i = start;
  while (i < src.length) {
    const ch = src[i];
    if (ch === "]" && insideGroup) {
      return { text: out, end: i + 1, resolved };
    }
    if (ch === "[") {
      const inner = renderSegment(src, i + 1, vars, true);
      if (inner.resolved) {
        out += inner.text;
        resolved = true;
      }
      i = inner.end;
      continue;
    }
    if (ch === "'") {
      // Dos comillas seguidas fuera de un literal son una comilla literal.
      if (src[i + 1] === "'") {
        out += "'";
        i += 2;
        continue;
      }
      let j = i + 1;
      let lit = "";
      while (j < src.length) {
        if (src[j] === "'") {
          if (src[j + 1] === "'") {
            lit += "'";
            j += 2;
            continue;
          }
          break;
        }
        lit += src[j];
        j++;
      }
      out += lit;
      i = j + 1;
      continue;
    }
    if (ch === "%") {
      const close = src.indexOf("%", i + 1);
      if (close > i) {
        const name = src.slice(i + 1, close);
        const value = lookup(vars, name);
        if (value !== null) {
          out += value;
          resolved = true;
        }
        i = close + 1;
        continue;
      }
    }
    out += ch;
    i++;
  }
  return { text: out, end: i, resolved };
}

/** Caracteres que Windows no acepta en nombres de archivo, como los limpia CUETools. */
export function cleanseFileName(s: string): string {
  return s.replace(/[<>:"/\\|?*]/g, "_").replace(/\s+/g, " ").trim();
}

export function exampleVars(): TemplateVars {
  return {
    artist: "The Strokes",
    "album artist": "The Strokes",
    album: "First Impressions of Earth",
    year: "2006",
    genre: "Rock",
    tracknumber: "01",
    title: "You Only Live Once",
    discnumber: "",
    totaldiscs: "",
    discnumberandname: "",
    label: "RCA",
    catalog: "",
    releasedate: "2006-01-03",
    country: "US",
    unique: "",
    filename: "The Strokes - First Impressions of Earth",
  };
}
