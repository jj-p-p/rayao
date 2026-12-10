// Bridge to the shell's skin store (src-tauri/src/skins.rs).

import { invoke } from "@tauri-apps/api/core";
import { encodeHeaderValue } from "./museum.ts";

export interface SkinInfo {
  name: string;
  file: string;
  sizeBytes: number;
  addedAt: string;
  md5?: string;
  source: "museum" | "import";
}

export const skinsApi = {
  list: () => invoke<SkinInfo[]>("skins_list"),
  trashList: () => invoke<SkinInfo[]>("skins_trash_list"),
  /** Binary body + percent-encoded headers; the shell validates the archive and verifies the museum md5. */
  save: (name: string, md5: string | null, bytes: ArrayBuffer) =>
    invoke<SkinInfo>("skins_save", new Uint8Array(bytes), {
      headers: { name: encodeHeaderValue(name), ...(md5 ? { md5 } : {}) },
    }),
  /** The shell opens the file dialog; null when cancelled. */
  import: () => invoke<SkinInfo | null>("skins_import"),
  /** Binary response (tauri::ipc::Response). */
  read: (file: string) => invoke<ArrayBuffer>("skins_read", { file }),
  trash: (file: string) => invoke<void>("skins_trash", { file }),
  restore: (file: string) => invoke<SkinInfo>("skins_restore", { file }),
  emptyTrash: () => invoke<number>("skins_empty_trash"),
};
