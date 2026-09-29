// Extended M3U (.m3u8, UTF-8) reader and writer.
//
// Written files use absolute paths so the list survives being moved; read
// files may use relative paths, which resolve against the playlist's folder.

export interface M3uEntry {
  path: string;
  title?: string;
  artist?: string;
  /** Seconds; undefined when the file gives none (-1 or missing). */
  duration?: number;
}

export function serializeM3u(entries: M3uEntry[]): string {
  const lines = ["#EXTM3U"];
  for (const e of entries) {
    const dur = e.duration !== undefined && Number.isFinite(e.duration) ? Math.round(e.duration) : -1;
    const label = [e.artist, e.title].filter((s) => s && s.trim()).join(" - ") || fileStem(e.path);
    lines.push(`#EXTINF:${dur},${label}`);
    lines.push(e.path);
  }
  return lines.join("\n") + "\n";
}

/** True for `C:\x`, `\\server\share`, `/abs` and `file:` style paths. */
export function isAbsolutePath(p: string): boolean {
  return /^[a-zA-Z]:[\\/]/.test(p) || p.startsWith("\\\\") || p.startsWith("/");
}

/** Joins a relative playlist entry to the folder that holds the playlist. */
export function resolveEntryPath(entry: string, baseDir: string): string {
  const clean = entry.trim().replace(/^file:\/\/\/?/i, "");
  if (isAbsolutePath(clean)) return clean.replace(/\//g, "\\");
  const base = baseDir.replace(/[\\/]+$/, "");
  const parts = (base + "\\" + clean.replace(/\//g, "\\")).split("\\");
  const out: string[] = [];
  for (const part of parts) {
    if (part === "." || part === "") {
      if (out.length === 0 && part === "") out.push("");
      continue;
    }
    if (part === "..") {
      if (out.length > 1 || (out.length === 1 && !/^[a-zA-Z]:$/.test(out[0]))) out.pop();
      continue;
    }
    out.push(part);
  }
  return out.join("\\");
}

export function parseM3u(text: string, baseDir: string): M3uEntry[] {
  const entries: M3uEntry[] = [];
  let pending: Partial<M3uEntry> | null = null;
  for (const raw of text.replace(/^\uFEFF/, "").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith("#EXTINF:")) {
      const body = line.slice("#EXTINF:".length);
      const comma = body.indexOf(",");
      const durText = (comma >= 0 ? body.slice(0, comma) : body).trim().split(/\s+/)[0];
      const label = comma >= 0 ? body.slice(comma + 1).trim() : "";
      const dur = Number(durText);
      pending = {};
      if (Number.isFinite(dur) && dur >= 0) pending.duration = dur;
      if (label) {
        const dash = label.indexOf(" - ");
        if (dash > 0) {
          pending.artist = label.slice(0, dash).trim();
          pending.title = label.slice(dash + 3).trim();
        } else pending.title = label;
      }
      continue;
    }
    if (line.startsWith("#")) continue;
    entries.push({ ...(pending ?? {}), path: resolveEntryPath(line, baseDir) });
    pending = null;
  }
  return entries;
}

export function fileStem(path: string): string {
  const name = path.split(/[\\/]/).pop() ?? path;
  return name.replace(/\.[a-z0-9]{2,5}$/i, "");
}

export function dirOf(path: string): string {
  const i = Math.max(path.lastIndexOf("\\"), path.lastIndexOf("/"));
  return i > 0 ? path.slice(0, i) : "";
}
