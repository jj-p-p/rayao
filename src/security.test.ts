// Checks on the security surface that live outside Rust: the webview capability file,
// the URLs the UI opens, what the IPC bridges send, and the Content-Security-Policy.
//
// Run from the repo root with
//   node --test src/security.test.ts

import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { MUSEUM_SITE, museumUrl } from "./player/skins/museum.ts";

const root = new URL("..", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
const read = (rel: string) => readFileSync(join(root, rel), "utf8");

interface PermissionObject {
  identifier: string;
  allow?: Array<{ url?: string; path?: string }>;
}
const capability = JSON.parse(read("src-tauri/capabilities/default.json")) as { permissions: Array<string | PermissionObject> };

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) out.push(...sourceFiles(full));
    else if (/\.(ts|tsx)$/.test(name) && !/\.test\.ts$/.test(name)) out.push(full);
  }
  return out;
}

/** Whether `url` matches a Tauri URL scope pattern (`*` matches anything). */
function matches(pattern: string, url: string): boolean {
  const re = new RegExp("^" + pattern.split("*").map((p) => p.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*") + "$");
  return re.test(url);
}

test("the webview cannot open arbitrary paths", () => {
  const ids = capability.permissions.map((p) => (typeof p === "string" ? p : p.identifier));
  assert.ok(!ids.includes("opener:allow-open-path"), "opener:allow-open-path must not be granted to the webview");
  for (const p of capability.permissions) {
    if (typeof p === "object") {
      for (const rule of p.allow ?? []) assert.notEqual(rule.path, "**", `${p.identifier} allows every path`);
    }
  }
});

test("the webview has no dialog, reveal or blanket opener permission and imports neither plugin API", () => {
  const ids = capability.permissions.map((p) => (typeof p === "string" ? p : p.identifier));
  for (const id of ids) {
    assert.ok(!id.startsWith("dialog:"), `${id}: dialogs are opened by the shell, not the webview`);
    assert.ok(id !== "opener:default", "opener:default allows any http(s) URL and reveal; list opener:allow-open-url with a scope instead");
    assert.ok(!/^opener:(allow-)?(reveal|open-path)/.test(id), `${id} must not be granted`);
  }
  for (const file of sourceFiles(join(root, "src"))) {
    const text = readFileSync(file, "utf8");
    assert.ok(!/@tauri-apps\/plugin-dialog/.test(text), `${file} imports the dialog plugin`);
    assert.ok(!/\b(revealItemInDir|openPath)\b/.test(text), `${file} uses an opener API that reads paths from the webview`);
  }
});

test("every URL the frontend opens is on the opener allowlist", () => {
  const perm = capability.permissions.find((p): p is PermissionObject => typeof p === "object" && p.identifier === "opener:allow-open-url");
  if (!perm) throw new Error("opener:allow-open-url must be configured");
  const patterns = (perm.allow ?? []).map((r) => r.url ?? "");

  // Known call sites: the expression passed to openUrl and the URL it produces.
  const known: Record<string, string> = {
    MUSEUM_SITE: MUSEUM_SITE,
    "s.museumUrl": museumUrl("0123456789abcdef0123456789abcdef"),
  };
  let calls = 0;
  for (const file of sourceFiles(join(root, "src"))) {
    for (const m of readFileSync(file, "utf8").matchAll(/\bopenUrl\(([^)]*)\)/g)) {
      calls++;
      const expr = m[1].trim();
      const url = known[expr];
      assert.ok(url, `${file}: openUrl(${expr}) is not registered in this test; add its URL here and to the capability allowlist`);
      const href = new URL(url).href;
      assert.ok(
        patterns.some((p) => matches(p, href)),
        `${href} (from openUrl(${expr})) is not covered by the opener allowlist`,
      );
    }
  }
  assert.ok(calls > 0, "the scan found no openUrl calls: the pattern is stale");
  // The museum entries must be exactly the https skins.webamp.org prefix.
  assert.ok(patterns.includes("https://skins.webamp.org/*"));
  // ...and no other scheme for that host (parsed, not compared as text).
  const museumHosts = patterns.map((p) => new URL(p.replace(/\*$/, ""))).filter((u) => u.hostname === "skins.webamp.org");
  assert.ok(museumHosts.length > 0 && museumHosts.every((u) => u.protocol === "https:"));
});

test("the IPC bridges never let the webview name a path to read or write", () => {
  const bridged = ["eq_export_apo", "eq_import_file", "playlist_write", "playlist_read", "skins_import", "album_cover_pick", "library_root_add"];
  const sources = ["src/player/api.ts", "src/player/skins/api.ts", "src/player/album/api.ts"].map(read).join("\n");
  for (const command of bridged) {
    const call = new RegExp(`invoke<[^>]*(?:<[^>]*>)?[^>]*>\\("${command}"([^)]*)\\)`).exec(sources);
    if (!call) throw new Error(`${command} is not invoked from a bridge`);
    assert.ok(!/\bpath\b|\boverwrite\b/.test(call[1]), `${command} must not take a path or an overwrite flag from the webview: ${call[1]}`);
  }
  assert.ok(!/read_skin_file/.test(sources), "read_skin_file was removed");
  assert.ok(!/"album_add_track"[^)]*source/.test(sources), "album_add_track must not take a source path");
});

test("the production CSP does not allow eval but keeps WebAssembly compilation for Milkdrop", () => {
  const conf = JSON.parse(read("src-tauri/tauri.conf.json")) as { app: { security: { csp: string } } };
  const scriptSrc = conf.app.security.csp.split(";").map((d) => d.trim()).find((d) => d.startsWith("script-src ")) ?? "";
  assert.ok(scriptSrc.includes("'wasm-unsafe-eval'"), scriptSrc);
  assert.ok(!scriptSrc.includes("'unsafe-eval'"), `script-src must not allow eval: ${scriptSrc}`);
  assert.ok(!scriptSrc.includes("'unsafe-inline'"), scriptSrc);
});

test("the Milkdrop tuning keeps the options Webamp passes to Butterchurn", () => {
  // Webamp's own visualizer passes onlyUseWASM: true, so Butterchurn never calls new Function
  // on preset equations (verified against the bundled presets under a CSP without
  // 'unsafe-eval'). The tuning must spread the caller's options, not replace them.
  const director = read("src/player/milkdropDirector.ts");
  assert.ok(/createVisualizer\(context, canvas, \{ \.\.\.options, \.\.\.MESH \}\)/.test(director), "tuneButterchurn must spread the original options");
  assert.ok(!/onlyUseWASM\s*:\s*false/.test(director));
});

test("native file drops stay on: the webview never receives dropped files", () => {
  const conf = JSON.parse(read("src-tauri/tauri.conf.json")) as { app: { windows: Array<{ dragDropEnabled?: boolean }> } };
  for (const w of conf.app.windows) assert.equal(w.dragDropEnabled, true);
});
