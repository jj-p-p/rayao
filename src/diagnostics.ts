// Frontend diagnostics: every uncaught error, rejected promise and boundary catch
// is appended to a log file next to the app data, so a failure that only shows
// up in a release build (no devtools) can still be read afterwards.

import { invoke } from "@tauri-apps/api/core";

let installed = false;

export function describeError(err: unknown): string {
  if (err instanceof Error) return `${err.name}: ${err.message}\n${err.stack ?? ""}`.trim();
  if (typeof err === "string") return err;
  try {
    return JSON.stringify(err);
  } catch {
    return String(err);
  }
}

/** Writes one entry; never throws (a failing logger must not create a second error). */
export async function reportFrontendError(scope: string, err: unknown, extra = ""): Promise<void> {
  const entry = `[${new Date().toISOString()}] ${scope}\n${describeError(err)}${extra ? "\n" + extra : ""}\n`;
  try {
    await invoke("frontend_log", { entry });
  } catch {
    // The shell is unreachable; nothing else to do.
  }
}

/** Global hooks, installed once from main.tsx. */
export function installDiagnostics(): void {
  if (installed) return;
  installed = true;
  window.addEventListener("error", (e) => {
    void reportFrontendError("window.error", e.error ?? e.message, `${e.filename}:${e.lineno}:${e.colno}`);
  });
  window.addEventListener("unhandledrejection", (e) => {
    void reportFrontendError("unhandledrejection", e.reason);
  });
  document.addEventListener("securitypolicyviolation", (e) => {
    void reportFrontendError(
      "csp",
      `${e.violatedDirective} bloqueó ${e.blockedURI || "(inline)"}`,
      `${e.sourceFile ?? ""}:${e.lineNumber ?? 0} ${e.sample ? "muestra: " + e.sample : ""}`,
    );
  });
}
