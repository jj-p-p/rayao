# After-the-fact dependency audit — 2026-09-28

Scope: everything downloaded on 2026-09-28 for Rayao without prior vetting (see ADR-0002):
npm packages (`pnpm-lock.yaml`), crates (`src-tauri/Cargo.lock`), NuGet restore
(`engine/obj/project.assets.json`) and vendored binaries (`vendor/cuetools`).
Reference date for the cooldown: 2026-09-28. Auditor: assisted review, read-only commands;
nothing was installed or updated.

## 1. Summary and verdict

| Item | Verdict | Reason |
|---|---|---|
| Node (67 lock entries, 63 packages) | **Accept with changes** | All legitimate, no advisories, no install scripts executed. 31 entries (vite, rolldown, @tauri-apps/*) violate the 7-day cooldown because `pnpm-workspace.yaml` was created after the `pnpm install`. `allowBuilds: esbuild` is superfluous: esbuild is not in the tree. |
| Rust (483 crates) | **Accept with changes** | All from crates.io, expected owners, no `build.rs` with network access, `cargo audit` with no vulnerabilities. 17 crates (tauri 2.12 family / plugins, tao, serde_with, brotli-decompressor, window-vibrancy) are less than 7 days old. `dirs` is duplicated (6.0.0 and 7.0.0). |
| .NET | **Accept** | NuGet restored no packages (`libraries: {}`). `Microsoft.NETFramework.ReferenceAssemblies` was not downloaded; the references come from the targeting pack installed on the machine. Nothing to vet. |
| Vendored binaries (CUETools 2.2.6) | **Accept with changes** | Official release of the `gchudov/cuetools.net` repo, license GPL-2.0-or-later (not "GPL v3" as ADR-0001 says). It ships 6 native DLLs and 20 plugins of which Rayao uses 5; it includes `Unrar.dll 6.11` and `SharpZipLib 0.85` with known CVEs. It is recommended to trim the vendor to what is used. |

Decisions that require the owner: (a) regenerate lockfiles with cooldown or explicitly
accept the recent versions; (b) which FLAC encoder to keep (only Flake, managed, or Flake +
native libFLAC); (c) correct the license declared in ADR-0001 and define under which license
Rayao is distributed.

## 2. Node inventory

Manager: pnpm 11.7.0, Node 24.14.1. Lockfile v9.0, 67 entries (63 unique packages, 38
platform-optional). `pnpm audit --json`: 0 advisories. OSV (npm ecosystem) over the 63
versions: 0 advisories. No deprecated version.

Actual installation moment: `pnpm-lock.yaml` and `node_modules/.modules.yaml` dated
2026-09-28 22:17 (UTC-3) = 2026-09-29T01:17Z. `pnpm-workspace.yaml` dated 22:29, that is,
**12 minutes later**: the 10080 min cooldown was not in force. The pnpm 11 default
(`minimumReleaseAge` = 1440 min) was, and all versions meet it. 7-day threshold relative to
the installation instant: 2026-09-22T01:17Z.

### 2.1 Packages, publisher and date (npm registry)

| Package | Version | Published (UTC) | Published by | Provenance | 7d cooldown |
|---|---|---|---|---|---|
| @tauri-apps/api | 2.12.0 | 2026-09-26 16:05 | GitHub Actions (tauri-apps) | yes | **violates** (2 days) |
| @tauri-apps/cli (+11 `cli-*` binaries) | 2.12.0 | 2026-09-26 17:08–17:11 | GitHub Actions (tauri-apps) | yes | **violates** |
| @tauri-apps/plugin-dialog | 2.8.0 | 2026-09-26 22:55 | GitHub Actions (tauri-apps) | yes | **violates** |
| @tauri-apps/plugin-opener | 2.6.0 | 2026-09-26 22:59 | GitHub Actions (tauri-apps) | yes | **violates** |
| vite | 8.3.1 | 2026-09-24 12:26 | GitHub Actions (vitejs) | yes | **violates** (4 days) |
| rolldown (+15 `@rolldown/binding-*` binaries) | 1.2.11 | 2026-09-24 13:54–14:30 | GitHub Actions (rolldown) | yes | **violates** |
| @oxc-project/types | 0.151.0 | 2026-09-21 12:25 | GitHub Actions (oxc-project) | yes | meets by 13 h |
| @rolldown/pluginutils | 1.0.1 | 2026-05-13 | GitHub Actions | yes | meets |
| react, react-dom, scheduler | 19.3.0 / 19.3.0 / 0.28.0 | 2026-09-09 | GitHub Actions (fb, react-bot) | yes | meets |
| @types/react, @types/react-dom | 19.3.0 | 2026-09-09 | `types` (DefinitelyTyped) | no | meets |
| @vitejs/plugin-react | 6.1.1 | 2026-08-28 | GitHub Actions (vitejs) | yes | meets |
| typescript | 6.0.3 | 2026-04-16 | typescript-bot (Microsoft) | no | meets |
| lightningcss (+11 binaries) | 1.33.0 | 2026-07-20 | devongovett (Parcel) | no | meets |
| postcss | 8.5.28 | 2026-09-03 | GitHub Actions (postcss) | yes | meets |
| nanoid | 3.3.19 | 2026-09-10 | GitHub Actions (ai) | yes | meets |
| picomatch | 4.0.7 | 2026-08-24 | doowb (micromatch) | no | meets |
| tinyglobby | 0.2.17 | 2026-05-30 | GitHub Actions (SuperchupuDev) | yes | meets |
| fdir | 6.5.0 | 2025-08-14 | thecodrr | no | meets |
| detect-libc | 2.1.2 | 2025-10-05 | GitHub Actions (lovell) | yes | meets |
| csstype | 3.2.3 | 2025-11-17 | faddee | no | meets |
| picocolors | 1.1.1 | 2024-10-16 | alexeyraspopov | no | meets |
| source-map-js | 1.2.1 | 2024-09-08 | 7rulnik | no | meets |
| fsevents | 2.3.3 | 2023-08-21 | pipobscure | no | meets (darwin only, not installed) |

Legitimacy: the 63 names match the canonical packages letter by letter and their
`repository` fields point to the official repos (tauri-apps/tauri,
tauri-apps/plugins-workspace, vitejs/vite, rolldown/rolldown, oxc-project/oxc, facebook
react, microsoft/TypeScript, parcel-bundler/lightningcss, postcss/postcss, ai/nanoid,
micromatch/picomatch, etc.). The maintainers listed in the registry are the historical ones
of each project. There are no typosquats or packages from unknown publishers. `nanoid`
stays on the 3.x branch because `postcss` requires `^3.3.11`; 3.3.19 is a maintenance
release by the same author with provenance.

Newest version that would meet the cooldown (to regenerate the lock): vite 8.3.0
(2026-09-10), rolldown 1.2.9 (2026-09-16), @tauri-apps/api 2.11.1 (2026-06-17),
@tauri-apps/cli 2.11.5 (2026-09-20), plugin-dialog 2.7.3 and plugin-opener 2.5.5
(2026-08-31). Except for vite/rolldown, they are exactly the versions of the already accepted
OptiToggle lock.

### 2.2 Install scripts

The installed `package.json` files in `node_modules/.pnpm` and the registry metadata of the
63 versions were read:

- No installed package declares `preinstall`, `install` or `postinstall`.
- `lightningcss@1.33.0` declares `prepare: patch-package`; pnpm does not run `prepare` in
  registry dependencies (only in git dependencies). It did not run.
- `fsevents@2.3.3` declares `install: node-gyp rebuild`; it is `os: [darwin]`, optional, and
  appears in `.modules.yaml` as skipped on Windows. It was neither downloaded nor run.
- `.modules.yaml` records no build executed or ignored. Consistent with pnpm 11, which
  blocks builds not listed in `allowBuilds` (`strictDepBuilds` by default).
- **esbuild is not in the tree.** Vite 8 uses rolldown (napi binary, no postinstall) and
  declares esbuild only as an optional peer. The `allowBuilds: { esbuild: true }` entry
  authorizes nothing today; if something pulls in esbuild in the future, it would be
  pre-approved without review. It should be removed.

### 2.3 Comparison with OptiToggle (accepted lock)

Identical in 48 entries (react 19.3.0, vite 8.3.1, rolldown 1.2.11 and bindings,
lightningcss 1.33.0, typescript 6.0.3, postcss 8.5.28, @vitejs/plugin-react 6.1.1, etc.).
Differences:

- New in Rayao (only version changes, same publishers): @tauri-apps/api 2.11.1 → 2.12.0,
  @tauri-apps/cli 2.11.5 → 2.12.0 (and its 11 binaries), plugin-dialog 2.7.3 → 2.8.0,
  plugin-opener 2.5.5 → 2.6.0.
- Absent in Rayao: OptiToggle's whole test chain (vitest 5.0.1, chai, @vitest/*,
  @jridgewell/*, magic-string, tinybench, etc.). Rayao has no JS tests yet.
- Side note: `OptiToggle/pnpm-workspace.yaml` uses `onlyBuiltDependencies`, a key removed in
  pnpm 11 (replaced by `allowBuilds`). With pnpm 11.7 that allowlist has no effect there.

## 3. Rust inventory

`Cargo.lock` with 483 crates + `rayao`, all with
`source = registry+https://github.com/rust-lang/crates.io-index` (no git dependency or
external path). Toolchain: cargo/rustc 1.96.0. Lock date: 2026-09-28 22:26 (UTC-3) =
2026-09-29T01:26Z; 7-day threshold: 2026-09-22T01:26Z.

Tools: `cargo audit` 0.22.2 (already installed; RustSec database of 1273 advisories updated
2026-09-28) and a batch OSV query of the 483 versions.

- Vulnerabilities: **0**.
- Warnings: RUSTSEC-2024-0370 `proc-macro-error 1.0.4` (unmaintained) and RUSTSEC-2024-0429
  `glib 0.18.5` (unsoundness). Both are only in the Linux GTK subtree: `cargo tree -i` for
  the Windows target does not find them ("nothing to print"). They are not compiled into
  Rayao's binary. Both also exist in OptiToggle's lock.

### 3.1 The 46 crates new or updated relative to OptiToggle

Source: `https://crates.io/api/v1/crates/<name>` and `/owners`. None yanked. `build.rs`
column according to the code downloaded in `~/.cargo/registry/src`.

| Crate | Version | Published | Published by / owners | Repository | build.rs | 7d cooldown |
|---|---|---|---|---|---|---|
| tauri | 2.12.0 | 2026-09-26 | tauri-bot | tauri-apps/tauri | yes (cfg, Android; no network) | **violates** |
| tauri-build | 2.7.0 | 2026-09-26 | tauri-bot | tauri-apps/tauri | no | **violates** |
| tauri-codegen | 2.7.0 | 2026-09-26 | tauri-bot | tauri-apps/tauri | no | **violates** |
| tauri-macros | 2.7.0 | 2026-09-26 | tauri-bot | tauri-apps/tauri | no | **violates** |
| tauri-plugin | 2.7.0 | 2026-09-26 | tauri-bot | tauri-apps/tauri | no | **violates** |
| tauri-runtime | 2.12.0 | 2026-09-26 | tauri-bot | tauri-apps/tauri | yes (cfg) | **violates** |
| tauri-runtime-wry | 2.12.0 | 2026-09-26 | tauri-bot | tauri-apps/tauri | yes (cfg) | **violates** |
| tauri-utils | 2.10.0 | 2026-09-26 | tauri-bot, nothingismagick | tauri-apps/tauri | no | **violates** |
| tauri-plugin-dialog | 2.8.0 | 2026-09-26 | tauri-bot | tauri-apps/plugins-workspace | yes (permissions) | **violates** |
| tauri-plugin-fs | 2.6.0 | 2026-09-26 | tauri-bot | tauri-apps/plugins-workspace | yes (permissions) | **violates** |
| tauri-plugin-opener | 2.6.0 | 2026-09-26 | tauri-bot | tauri-apps/plugins-workspace | yes (permissions) | **violates** |
| tauri-plugin-single-instance | 2.5.0 | 2026-09-26 | tauri-bot | tauri-apps/plugins-workspace | no | **violates** |
| tao | 0.37.1 | 2026-09-26 | tauri-bot | tauri-apps/tao | no | **violates** |
| serde_with | 3.24.0 | 2026-09-26 | GitHub trusted publishing `jonasbb/serde_with` (run 36256488764) | jonasbb/serde_with | no | **violates** |
| serde_with_macros | 3.24.0 | 2026-09-26 | idem | jonasbb/serde_with | no | **violates** |
| brotli-decompressor | 6.0.1 | 2026-09-24 | danielrh (Dropbox) | dropbox/rust-brotli-decompressor | no | **violates** |
| window-vibrancy | 0.8.1 | 2026-09-22 17:05 | tauri-bot | tauri-apps/tauri-plugin-vibrancy | no | **violates** (6 d 8 h) |
| tray-icon | 0.25.1 | 2026-09-16 | tauri-bot | tauri-apps/tray-icon | yes (cfg) | meets |
| muda | 0.20.0 | 2026-09-11 | tauri-bot | tauri-apps/muda | yes (cfg) | meets |
| wry | 0.57.0 | 2026-09-08 | tauri-bot, wusyong | tauri-apps/wry | yes (cfg; Kotlin only Android) | meets |
| cssparser-macros | 0.7.1 | 2026-09-07 | SimonSapin, servo:cargo-publish | servo/rust-cssparser | no | meets |
| dirs | 7.0.0 | 2026-09-05 | soc | codeberg.org/dirs/dirs-rs | no | meets |
| brotli | 9.0.0 | 2026-09-02 | danielrh; SimonSapin, servo | dropbox/rust-brotli | no | meets |
| cargo_toml | 1.0.1 | 2026-09-01 | kornelski | gitlab.com/lib.rs/cargo_toml | no | meets |
| ctor | 1.0.13 | 2026-08-09 | mmastrac | mmastrac/linktime | no | meets |
| infer | 0.22.0 | 2026-07-15 | bojand | bojand/infer | no | meets |
| alloc-no-stdlib | 3.0.0 | 2026-06-14 | danielrh | dropbox/rust-alloc-no-stdlib | no | meets |
| alloc-stdlib | 0.3.0 | 2026-06-14 | danielrh | dropbox/rust-alloc-no-stdlib | no | meets |
| dom_query | 0.28.0 | 2026-05-18 | niklak | niklak/dom_query | no | meets |
| selectors | 0.38.0 | 2026-05-06 | mrobinson; servo | servo/stylo | yes (generates attribute table; no network) | meets |
| json-patch | 4.2.0 | 2026-04-30 | idubrov | idubrov/json-patch | no | meets |
| cssparser | 0.37.0 | 2026-03-17 | emilio; servo | servo/rust-cssparser | no | meets |
| html5ever | 0.39.0 | 2026-03-13 | jdm; servo | servo/html5ever | no | meets |
| markup5ever | 0.39.0 | 2026-03-13 | jdm; servo | servo/html5ever | no | meets |
| webview2-com | 0.39.1 | 2026-03-11 | wravery | wravery/webview2-rs | no | meets |
| webview2-com-sys | 0.39.1 | 2026-03-11 | wravery | wravery/webview2-rs | yes (copies the WebView2 SDK included in the crate; no network) | meets |
| cfb | 0.14.0 | 2026-02-13 | mdsteele | mdsteele/rust-cfb | no | meets |
| urlpattern | 0.6.0 | 2026-02-12 | GitHub trusted publishing `denoland/rust-urlpattern` | denoland/rust-urlpattern | no | meets |
| windows | 0.62.2 | 2025-10-06 | kennykerr (Microsoft) | microsoft/windows-rs | no | meets |
| windows-collections | 0.3.2 | 2025-10-06 | kennykerr | microsoft/windows-rs | no | meets |
| windows-future | 0.3.2 | 2025-10-06 | kennykerr | microsoft/windows-rs | no | meets |
| windows-numerics | 0.3.1 | 2025-10-06 | kennykerr | microsoft/windows-rs | no | meets |
| windows-threading | 0.2.1 | 2025-10-06 | kennykerr | microsoft/windows-rs | no | meets |
| keyboard-types | 0.8.3 | 2025-10-02 | madsmtm; rust-windowing | rust-windowing/keyboard-types | no | meets |
| jsonptr | 0.7.1 | 2025-02-16 | chanced | chanced/jsonptr | no | meets |
| ndk-context | 0.1.1 | 2022-04-19 | francesca64; rust-windowing, rust-mobile | rust-windowing/android-ndk-rs | — (Android only; not even downloaded) | meets |

Observations:

- All owners are the expected ones for each project (the tauri-apps organization via
  `tauri-bot`, Servo, Dropbox, Microsoft, Deno, rust-windowing, and long-standing individual
  authors). `dirs` moved from GitHub to Codeberg by decision of its author (`soc`); it is the
  same crate and owner.
- `build.rs`: 11 of the 46 have a build script. None opens connections or runs downloads:
  they emit `cargo:rustc-cfg`, read `CARGO_CFG_*` variables, generate permission schemas
  (plugins) or copy files included in the `.crate` itself.
- `dirs 7.0.0` comes in because `tauri 2.12.0` and `tauri-build 2.7.0` declare `dirs = "7"`;
  Rayao declares `dirs = "6"`, so the lock contains **two copies** (6.0.0 and 7.0.0).
- With `cargo tree -i` it was confirmed that brotli, cfb/infer, dom_query, cargo_toml, etc.
  are transitive dependencies of `tauri-utils`, `tauri-codegen` and `tauri-build`
  (compile-time processing of `tauri.conf.json`, HTML and icons), not of Rayao's code.

Newest version that would meet the cooldown for the 17 that violate it: tauri 2.11.6
(2026-09-19), tauri-build/codegen/macros/plugin 2.6.3, tauri-runtime 2.11.3,
tauri-runtime-wry 2.11.4, tauri-utils 2.9.3, plugin-dialog 2.7.3, plugin-fs 2.5.2,
plugin-opener 2.5.5, plugin-single-instance 2.4.5, tao 0.37.0, serde_with 3.23.0,
brotli-decompressor 6.0.0, window-vibrancy 0.8.0. They match OptiToggle's lock (except tao
and window-vibrancy, whose version is pinned by tauri-runtime-wry).

### 3.2 Equivalent cooldown in Rust

Cargo has no `minimumReleaseAge`. Options, in order of effort:

1. **Lockfile policy (already applicable).** `Cargo.lock` is versioned; every dependency
   change is made with `cargo update -p <crate> --precise <ver>` and the lock diff is
   reviewed before committing. Never a blind `cargo update`.
2. **Age checker (own script, nothing to install).** A script that reads `Cargo.lock`,
   queries `https://crates.io/api/v1/crates/<name>/versions` and fails if any version is
   younger than N days. Sketch (Python 3, already available on the machine):

   ```python
   # scripts/cargo-cooldown.py  --  fails if a crate in the lock is < 7 days old
   import re, json, sys, time, urllib.request
   from datetime import datetime, timezone, timedelta
   MIN = timedelta(days=7); HDR = {"User-Agent": "rayao-cooldown (contact@example.com)"}
   lock = open("src-tauri/Cargo.lock", encoding="utf-8").read()
   pairs = re.findall(r'name = "([^"]+)"\nversion = "([^"]+)"\nsource = "registry', lock)
   bad = []
   for name, ver in pairs:
       d = json.load(urllib.request.urlopen(urllib.request.Request(
           f"https://crates.io/api/v1/crates/{name}/versions", headers=HDR)))
       ts = next(v["created_at"] for v in d["versions"] if v["num"] == ver)
       age = datetime.now(timezone.utc) - datetime.fromisoformat(ts.replace("Z", "+00:00"))
       if age < MIN: bad.append(f"{name}@{ver} ({age.days} d)")
       time.sleep(1)  # crates.io limit: 1 req/s
   print("\n".join(bad) or "OK"); sys.exit(1 if bad else 0)
   ```

3. **`cargo audit` on every change.** Already installed (0.22.2). Run `cargo audit` and
   attach the output to the PR/commit that touches `Cargo.lock`.
4. **`cargo deny` (future, requires vetting and installing the tool).** It covers advisories,
   licenses, allowed sources (`sources.allow-registry`) and crate bans. It has no cooldown,
   but it allows banning specific versions until they reach the required age.
5. **Optional exact pin.** `tauri = "=2.11.6"` in `Cargo.toml` after vetting. It gives total
   control but forces editing `Cargo.toml` on every update; the lock already plays that role
   if point 1 is respected.

## 4. .NET

Project: `engine/RayaoEngine.csproj`, `net472`, SDK 10.0.201, `PlatformTarget x64`.

- `engine/obj/project.assets.json`: `"libraries": {}` and
  `"projectFileDependencyGroups": { ".NETFramework,Version=v4.7.2": [] }`. **NuGet restored
  no packages.** There is no `PackageReference` in the csproj.
- `Microsoft.NETFramework.ReferenceAssemblies` was **not** downloaded: it does not exist in
  `%USERPROFILE%\.nuget\packages`. The SDK adds it implicitly only when the targeting pack is
  missing; here the references were resolved from
  `C:\Program Files (x86)\Reference Assemblies\Microsoft\Framework\.NETFramework\v4.7.2`
  (installed with Visual Studio / Build Tools).
- Configured restore sources: `https://api.nuget.org/v3/index.json` and the local folder
  `C:\Program Files (x86)\Microsoft SDKs\NuGetPackages\` (Visual Studio offline).
- If the targeting pack is missing on another machine, the SDK will restore
  `Microsoft.NETFramework.ReferenceAssemblies.net472` (author Microsoft, MIT license, repo
  `dotnet/reference-assemblies`, nuget.org). In that case it must be vetted and the version
  recorded in this document before accepting the lock.
- Private references: all point to `vendor/cuetools` (`Private=false`); see section 5.

Recommendation: enable `<RestorePackagesWithLockFile>true</RestorePackagesWithLockFile>` so
that `engine/packages.lock.json` appears and any future package is pinned and visible in the
diff.

## 5. Vendored binaries: `vendor/cuetools` (CUETools 2.2.6)

- **Origin.** Release `v2.2.6` of the `gchudov/cuetools.net` repo, published
  2024-06-28T20:47Z. Assets according to the GitHub API: `CUETools_2.2.6.zip` (4,129,596
  bytes, 127,424 downloads) and `CUETools_2.2.6.zip.sha256` (85 bytes), both uploaded by
  `c72578` (repo collaborator who maintains the releases). The SHA-256
  `103b209502935c911f2162a5babfb21550476413aee13d88187e39783a2a2e32` was verified by the
  owner against the published `.sha256`; it was not recomputed in this audit because the zip
  is no longer on disk. The managed DLLs carry `ProductVersion 2.2.6.0+4ddf769c…` (build
  commit) and `CompanyName "Grigory Chudov"`.
- **Author and license.** CUETools: Copyright 2006-2008 Moitah, 2008-2024 Gregory S. Chudov.
  `License.txt` says "GNU General Public License … either version 2 of the License, or (at
  your option) any later version", that is **GPL-2.0-or-later**, not exclusively GPL v3.
  ADR-0001 must be corrected. The same file adds component licenses: hdcd.dll (Christopher
  Key, permissive), unrar.dll (A. Roshal's freeware, not free), ALACDotNet, libFLAC
  (BSD-3), MAC_SDK (Monkey's Audio's own license, not OSI, with an obligation to contribute
  changes), libwavpack (BSD-3), FFmpeg.AutoGen (LGPL).
- **Size.** 9.8 MB in total; `plugins/` 5.8 MB, `interop/` 856 KB, executables 1.2 MB.

### 5.1 Included native DLLs (x64) and who loads them

| Native DLL (plugins\x64) | Version | Loaded by | License | Does Rayao use it? |
|---|---|---|---|---|
| libFLAC_dynamic.dll | (no VersionInfo) | CUETools.Codecs.libFLAC.dll | BSD-3 | Not by default (see 5.2) |
| hdcd.dll | (no VersionInfo) | CUETools.Codecs.HDCD.dll | permissive (C. Key) | No (`detectHDCD=false`) |
| libmp3lame.dll | 3.100 | CUETools.Codecs.libmp3lame.dll | LGPL | No |
| MACLibDll.dll | (no VersionInfo) | CUETools.Codecs.MACLib.dll | Monkey's Audio (not free) | No |
| Unrar.dll | 6.11.0 | CUETools.Compression.Rar.dll (mixed-mode) | Roshal freeware | No |
| wavpackdll.dll | 5.7.0 | CUETools.Codecs.libwavpack.dll | BSD-3 | No |

In addition there is a complete 32-bit copy in `plugins\win32` (the engine is x64) and
`plugins\x64\CUETools.Codecs.TTA.dll` (mixed-mode, C++/CLI). Plugins that depend on system
or external libraries: `OpenCLNet.dll → opencl.dll`, `WindowsMediaLib.dll → WMVCore.dll`,
`CUETools.Codecs.ffmpegdll.dll → ffmpeg.dll` (not included; that plugin always fails to
load).

Other third-party managed DLLs in the vendor: Newtonsoft.Json 13.0.3 (version with the fix
for CVE-2024-21907), TagLibSharp 2.3.0, DeviceId 4.0.0, Freedb 1.0.0.1,
ICSharpCode.SharpZipLib **0.85.5** (2010; affected by zip-slip CVE-2018-1002208 and
CVE-2021-32840/32841/32842, fixed in 1.3.3), FFmpeg.AutoGen 6.1.0, OpenCLNet 0.5.1,
WindowsMediaLib 1.1.0.

### 5.2 What Rayao needs

Engine code (`engine/*.cs`): `CUEProcessorPlugins.ripper` (ICDRipper), `AccurateRipVerify`,
`CUESheet.OpenCD/UseAccurateRip/UseCUEToolsDB`, FLAC encoding via
`config.formats["flac"].encoderLossless`, CTDB repair (`CUETools.Parity`), tags
(TagLibSharp), JSON (Newtonsoft). `detectHDCD/decodeHDCD = false`. It does not decode input
files (the source is the drive) and does not read compressed files.

Default FLAC encoder: with a new `CUEConfig`, `CUEToolsCodecsConfig` registers `flac` with
`encoders.GetDefault("flac", true)`, which picks the **highest** `Priority` among the loaded
encoders. In the source code: Flake (`Name "cuetools"`, Priority 4) > libFLAC (Priority 2) =
FLACCL (Priority 2). Therefore Rayao encodes with **CUETools.Codecs.Flake.dll, 100 %
managed**, and does not touch `libFLAC_dynamic.dll`.

Plugin loader (`CUEProcessorPlugins.cs`): it enumerates `plugins\CUETools.*.dll` only at the
first level, loads each one inside `try/catch` and registers encoders/decoders by interface;
the ripper is the first type that implements `ICDRipper`. Removing plugins is safe by
design: today `Codecs.ffmpegdll` already fails silently (ffmpeg.dll is missing).

Minimum set to keep:

- Root: CUETools.Processor, Codecs, CDImage, AccurateRip, CTDB, CTDB.Types, Ripper, Parity,
  Compression (referenced by Processor), Codecs.LossyWAV (idem), TagLibSharp,
  Newtonsoft.Json, DeviceId, License.txt. (Freedb.dll was removed on 2026-12-10: gnudb over plain http, never called by the engine: `CUESheet.LookupAlbumInfo` is its only caller inside CUETools.Processor and the engine does not use it; `selftest` checks it is absent and never loaded.) (CUEControls.dll and ProgressODoom.dll are
  WinForms controls of the GUI; probably dispensable, verify with `selftest`.)
- `plugins\`: CUETools.Ripper.SCSI.dll, Bwg.Scsi.dll, Bwg.Logging.dll, Bwg.Hardware.dll,
  CUETools.Codecs.Flake.dll. Optional: CUETools.Codecs.libFLAC.dll +
  `x64\libFLAC_dynamic.dll` as a native fallback (BSD). With only Flake the vendor is left
  **without native codec code**; Bwg.Scsi uses P/Invoke to the system's `ntdll`/`kernel32`.

Dispensable (recommended to remove from the vendor): all `*.exe` and `*.exe.config`,
`interop\`, `de-DE\`, `ru-RU\`, `plugins\de-DE\`, `plugins\ru-RU\`, `plugins\win32\`,
`plugins\flac.cl`, `user_profiles_enabled`, and the ALAC, FLACCL, HDCD, MACLib, MPEG, WMA,
ffmpegdll, libmp3lame, libwavpack, Compression.Zip plugins, together with their native and
auxiliary files (OpenCLNet, WindowsMediaLib, FFmpeg.AutoGen, ICSharpCode.SharpZipLib,
hdcd.dll, MACLibDll.dll, libmp3lame.dll, wavpackdll.dll, Unrar.dll,
CUETools.Compression.Rar.dll, CUETools.Codecs.TTA.dll). It reduces the vendor from 9.8 MB to
less than 3 MB and eliminates the two libraries with CVEs (Unrar 6.11, SharpZipLib 0.85) and
the two non-free licenses.

### 5.3 License and distribution

CUETools is GPL-2.0-or-later. `RayaoEngine.exe` links and calls `CUETools.Processor` and the
other DLLs directly, so it is a derivative work: **if Rayao is distributed, the engine (and,
by a conservative criterion, the whole package) must be published under GPL v2 or v3, with
source code available and the license text and third-party notices included** (the vendor's
`License.txt` already carries those of hdcd, libFLAC, wavpack, etc.). Keeping the Tauri
shell under a different license is defensible only if the separation by process and JSON
protocol is documented as a boundary; the simplest and safest is everything GPL-3.0.
Removing MACLib and Unrar also avoids distributing components with licenses that the FSF
does not consider free. The repo's `LICENSE` must be consistent with this (review).

## 6. Findings (by severity)

| # | Severity | Finding | Evidence |
|---|---|---|---|
| H1 | Medium | 31 npm entries and 17 crates less than 7 days old when installed; the cooldown was configured 12 min after the `pnpm install` and Cargo does not have one. None shows signs of compromise, but the policy was not met. | mtimes 22:17 vs 22:29; registry and crates.io dates (sections 2.1 and 3.1) |
| H2 | Medium | The vendor includes `Unrar.dll 6.11.0` (CVE-2022-30333, fixed in 6.12) and `ICSharpCode.SharpZipLib 0.85.5` (zip-slip, CVE-2021-3284x). Rayao does not use them, but they are copied to `engine/bin/Release` and travel in the installer. | VersionInfo of the files; `CopyCueTools` in the csproj |
| H3 | Medium | Wrongly declared license: ADR-0001 says "GPL v3"; `License.txt` is GPL-2.0-or-later and also adds MAC_SDK and unrar (not free). It affects the license decision for Rayao. | `vendor/cuetools/License.txt` lines 1-20, 49-70, 144-178 |
| H4 | Low | `allowBuilds: { esbuild: true }` pre-approves a package that is not in the tree (Vite 8 uses rolldown). ADR-0002 repeats the incorrect premise. | `pnpm-lock.yaml` without esbuild; `vite@8.3.1` declares it only as an optional peer |
| H5 | Low | `dirs` duplicated (6.0.0 by Rayao, 7.0.0 by tauri). More compiled code than necessary. | `cargo tree -i dirs@6.0.0` / `dirs@7.0.0` |
| H6 | Low | `CopyCueTools` excludes `de-DE`, `ru-RU` and `interop` from the root but not `plugins\de-DE`, `plugins\ru-RU` or `plugins\win32`; `bin` receives 32-bit binaries and resources that are not used. | `engine/RayaoEngine.csproj`, target `CopyCueTools` |
| H7 | Low | `Codecs.ffmpegdll` references `ffmpeg.dll`, which is not in the vendor: it fails on every startup (silenced by the loader's try/catch). Noise and surface with no function. | mapping of native references (section 5.1) |
| H8 | Info | Two RustSec warnings (proc-macro-error unmaintained, glib unsound) only in the Linux/GTK subtree; they are not compiled on Windows. Inherited from tauri, also in OptiToggle. | `cargo audit`; empty `cargo tree -i` for the current target |
| H9 | Info | `OptiToggle/pnpm-workspace.yaml` uses `onlyBuiltDependencies`, a key with no effect in pnpm 11. Out of Rayao's scope, but worth aligning. | pnpm doc "Build settings": removed in v11 |
| H10 | Info | npm packages without provenance: @types/*, typescript, lightningcss, csstype, fdir, picomatch, picocolors, source-map-js, fsevents. They are the historical publishers; noted for follow-up. | npm registry, `dist.attestations` field |

## 6.1 Decisions taken (2026-09-28, same day)

- H1: both lockfiles were regenerated under the 7-day cooldown (npm: vite 8.3.0, rolldown
  1.2.9, @tauri-apps/api 2.11.1, cli 2.11.5, dialog 2.7.3, opener 2.5.5; Rust: tauri
  2.11.6, tauri-build 2.6.3, plugins 2.7.3/2.5.5/2.4.5, serde_with 3.23.0,
  brotli-decompressor 6.0.0). `pnpm audit`: no vulnerabilities.
- H2, H3, H6, H7: vendor trimmed to the minimum set of section 5.2 (1.9 MB, no native code,
  no Unrar nor SharpZipLib nor MAC_SDK); ADR-0001, README and LICENSE corrected to
  GPL-2.0-or-later (CUETools) and GPL-3.0 (Rayao).
- H4: `allowBuilds: {}` and ADR-0002 corrected.
- H5: with tauri 2.11.6 the shared version of `dirs` is 6.0.0, so Rayao declares
  `dirs = "6"` (not "7" as proposed assuming tauri 2.12); a single copy in the tree.
- Action 5 done: `scripts/cargo-cooldown.py` resolves the lock from scratch
  (`cargo generate-lockfile`) and lowers each crate that is less than 7 days old to its
  oldest compatible version that does comply; groups with versions pinned to each other
  (wasm-bindgen, js-sys, web-sys) are lowered by editing the lock and validating with
  `cargo fetch`. No lock from another project is taken as a reference. Pending: evaluate
  `cargo deny` in a separate audit.

## 6.2 Addendum 2026-09-29: player

- `webamp` 2.3.1 (exact): vetted in `vetado-reproductor-2026-09-28.md`; zero transitive
  dependencies, no scripts, SLSA provenance. `pnpm audit`: no vulnerabilities.
- `protocol-asset` feature of `tauri` (necessary to play local files): adds a single crate,
  `http-range` 0.1.5 (MIT, 2022, more than 19 million downloads, dependency declared by
  Tauri for `Range` handling). `scripts/cargo-cooldown.py`: the lock complies. Accept.
- `CUETools.Ripper.SCSI.dll` is no longer the release binary: it is compiled from the sources
  of the v2.2.6 tag with the ADR-0007 patch (`vendor/cuetools-src`). No NuGet package
  restored.

## 7. Recommended actions

1. **Regenerate the npm lock with the policy active** (owner's decision: regenerate or
   accept the current versions in writing in this document).

   ```powershell
   # in <repo>
   Remove-Item pnpm-lock.yaml
   pnpm install            # minimumReleaseAge 10080 already in force
   pnpm audit
   git diff --stat         # review: expect vite 8.3.0, rolldown 1.2.9, @tauri-apps/api 2.11.1, cli 2.11.5, dialog 2.7.3, opener 2.5.5
   ```

   If it is preferred to keep `@tauri-apps/*` 2.12 (same version as the `tauri` crate), add
   `minimumReleaseAgeExclude` with a justification:

   ```yaml
   minimumReleaseAgeExclude:
     - "@tauri-apps/api@2.12.0"
     - "@tauri-apps/cli@2.12.0"
   ```

2. **Adjust `pnpm-workspace.yaml`**: remove `esbuild` from `allowBuilds` (leave the map
   empty so that any future build fails and forces a review) and correct the comment in
   ADR-0002.

   ```yaml
   minimumReleaseAge: 10080
   allowBuilds: {}
   ```

3. **Align `Cargo.lock` with versions 7 days old or more** (or accept in writing):

   ```powershell
   # in <repo>\src-tauri
   cargo update -p tauri --precise 2.11.6
   cargo update -p tauri-build --precise 2.6.3
   cargo update -p tauri-plugin-dialog --precise 2.7.3
   cargo update -p tauri-plugin-opener --precise 2.5.5
   cargo update -p tauri-plugin-single-instance --precise 2.4.5
   cargo update -p serde_with --precise 3.23.0
   cargo update -p brotli-decompressor --precise 6.0.0
   cargo audit
   git diff src-tauri/Cargo.lock   # confirm that tao, tauri-runtime*, tauri-utils, window-vibrancy went down by dragging
   ```

   If tauri 2.12.0 is kept, align `@tauri-apps/api` 2.12.0 in npm (same decision) and leave a
   note here.

4. **Remove the duplicate copy of `dirs`**: in `Cargo.toml` change `dirs = "6"` to
   `dirs = "7"` (7.0.0 is 23 days old and has the same author) and verify the API used; then
   `cargo update -p dirs@6.0.0 --precise 7.0.0`.

5. **Adopt the cooldown in Rust**: add `scripts/cargo-cooldown.py` (section 3.2) and run it
   together with `cargo audit` on every `Cargo.lock` change. Evaluate `cargo deny` as a tool
   dependency in a separate audit.

6. **Trim `vendor/cuetools`** to the set of section 5.2 and test:

   ```powershell
   # in <repo>\vendor\cuetools
   Remove-Item *.exe, *.exe.config, user_profiles_enabled
   Remove-Item -Recurse interop, de-DE, ru-RU, plugins\de-DE, plugins\ru-RU, plugins\win32
   Remove-Item plugins\flac.cl, plugins\OpenCLNet.dll, plugins\WindowsMediaLib.dll, plugins\FFmpeg.AutoGen.dll, plugins\ICSharpCode.SharpZipLib.dll
   Remove-Item plugins\CUETools.Codecs.ALAC.dll, plugins\CUETools.Codecs.FLACCL.dll, plugins\CUETools.Codecs.HDCD.dll, plugins\CUETools.Codecs.MACLib.dll, plugins\CUETools.Codecs.MPEG.dll, plugins\CUETools.Codecs.WMA.dll, plugins\CUETools.Codecs.ffmpegdll.dll, plugins\CUETools.Codecs.libmp3lame.dll, plugins\CUETools.Codecs.libwavpack.dll, plugins\CUETools.Compression.Zip.dll
   Remove-Item plugins\x64\hdcd.dll, plugins\x64\MACLibDll.dll, plugins\x64\libmp3lame.dll, plugins\x64\wavpackdll.dll, plugins\x64\Unrar.dll, plugins\x64\CUETools.Compression.Rar.dll, plugins\x64\CUETools.Codecs.TTA.dll
   # Owner's decision: whether or not to keep plugins\CUETools.Codecs.libFLAC.dll + plugins\x64\libFLAC_dynamic.dll
   cd ..\..
   pnpm engine
   engine\bin\Release\RayaoEngine.exe selftest
   engine\bin\Release\RayaoEngine.exe drives
   ```

   Record in this document the final list of files and their SHA-256
   (`Get-FileHash -Algorithm SHA256 vendor\cuetools\**\*.dll`).

7. **Fix the csproj**: in `CopyCueTools`, add to the `Exclude`
   `$(CueToolsDir)\plugins\de-DE\**;$(CueToolsDir)\plugins\ru-RU\**;$(CueToolsDir)\plugins\win32\**`
   (unnecessary if point 6 is applied, but it protects against a future vendor). Add
   `<RestorePackagesWithLockFile>true</RestorePackagesWithLockFile>`.

8. **License**: correct ADR-0001 ("GPL-2.0-or-later; Rayao is distributed under GPL-3.0"),
   review the repo's `LICENSE`, and include `vendor/cuetools/License.txt` in the installer's
   resources (it is already copied with the engine; confirm that it remains after the
   trimming).

9. **Document the acceptance**: once the above is applied, note at the foot of this file the
   final lock versions and the acceptance date.

## 8. Method

Commands and sources (all read-only; no installations):

- Lockfiles: full reading of `pnpm-lock.yaml` (67 entries) and `name/version/source`
  extraction from `Cargo.lock` (483 + rayao). Differences against OptiToggle's
  `pnpm-lock.yaml` and `src-tauri/Cargo.lock` (in a sibling repository checkout) with `comm`.
- npm registry: `https://registry.npmjs.org/<pkg>` for the 63 packages; fields
  `time[version]`, `versions[v]._npmUser`, `maintainers`, `repository`, `scripts`,
  `dist.attestations`, `deprecated`, `dist-tags.latest`. Alternative versions that meet the
  cooldown computed from `time`.
- Installed scripts: `node_modules/.pnpm/*/node_modules/**/package.json` and
  `node_modules/.modules.yaml` (`skipped` section, no builds executed).
- npm advisories: `pnpm audit --json` (0) and `https://api.osv.dev/v1/querybatch` with the
  `npm` ecosystem (0).
- pnpm documentation: `https://pnpm.io/settings/dependency-resolution`
  (`minimumReleaseAge` in minutes, default 1440 since v11; `minimumReleaseAgeExclude`) and
  `https://pnpm.io/settings/build` (`allowBuilds` since v10.26, `onlyBuiltDependencies`
  removed in v11, `strictDepBuilds` by default).
- crates.io: `https://crates.io/api/v1/crates/<name>` and `/owners` (46 crates; `created_at`,
  `published_by`, `yanked`, `repository`), `/crates/<name>/<ver>` for the `trustpub_data` of
  serde_with and urlpattern, `/crates/<name>/versions` for the cooldown alternatives. The
  lock's checksum was compared with crates.io's `checksum` (serde_with 3.24.0 `df9adc19…`);
  cargo verifies all checksums on every build.
- RustSec: `cargo audit --json` (cargo-audit 0.22.2 preinstalled; database of 1273
  advisories, 2026-09-28) and OSV `querybatch` with the `crates.io` ecosystem for the 483
  versions. Locating the warnings with `cargo tree --offline -i <crate>`.
- Tree: `cargo tree --offline -i dirs@7.0.0`, `-i cargo_toml`, `-i dom_query`, `-i brotli`,
  `-i cfb`, `-i dirs@6.0.0`.
- `build.rs`: presence and `grep -E 'http|reqwest|ureq|curl|download|Command::new'` over
  `~/.cargo/registry/src/index.crates.io-*/<crate>/build.rs` of the 46 crates.
- .NET: `engine/obj/project.assets.json`, `RayaoEngine.csproj.nuget.dgspec.json`,
  `RayaoEngine.csproj.nuget.g.props`; listing of `%USERPROFILE%\.nuget\packages`; existence
  of `C:\Program Files (x86)\Reference Assemblies\Microsoft\Framework\.NETFramework\v4.7.2`.
- Vendor: `find` of the tree (98 files, 9.8 MB); `VersionInfo` of the DLLs with PowerShell;
  search for ASCII/UTF-16 strings ending in `.dll` inside each plugin to map native
  dependencies; full `License.txt`. Release:
  `https://api.github.com/repos/gchudov/cuetools.net/releases/tags/v2.2.6`. Behavior of the
  loader and default encoder read from the source code at
  `https://github.com/gchudov/cuetools.net` (`CUETools.Processor/CUEProcessorPlugins.cs`,
  `CUETools.Codecs/CUEToolsCodecsConfig.cs`,
  `CUETools.Codecs/ViewModel/EncoderListViewModel.cs`,
  `CUETools.Codecs.Flake/EncoderSettings.cs`, `CUETools.Codecs.libFLAC/Writer.cs`,
  `CUETools.Codecs.FLACCL/FLACCLWriter.cs`).
- Actual use in Rayao: reading of `engine/Session.cs`, `Commands.cs`, `Program.cs`,
  `RayaoEngine.csproj`, `src-tauri/Cargo.toml`, `tauri.conf.json`,
  `capabilities/default.json`, the repo's and the user's `.npmrc`, ADR-0001 to 0004.

Limitations: the SHA-256 of the original zip was not recomputed (it is not on disk); the
encoder priorities were read from the code on `master`, not from the exact 2.2.6 tag (the
values 4/2/2 have not changed in years, but it is advisable to confirm with `selftest` after
the trimming).
