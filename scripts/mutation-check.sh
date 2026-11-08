#!/usr/bin/env bash
# Mutation check: proves the test suites are worth something by breaking the
# code on purpose and confirming the tests go red. Every mutation is reverted
# with `git checkout` afterwards, so run it on a clean tree (the script refuses
# to start otherwise).
#
# Usage (Git Bash, from the repo root):  bash scripts/mutation-check.sh
# Exit code 0 = every mutation was caught; 1 = at least one survived.
#
# MUTATION_DRY=1 only checks that every mutation still finds its target, which
# takes seconds and changes nothing: code that moved leaves a mutation pointing at
# nothing, and that would otherwise show up only in a run of more than an hour.

set -u
cd "$(dirname "$0")/.."

for f in src-tauri/src/lib.rs engine/Commands.cs engine/Session.cs engine/Protocol.cs engine/Tagger.cs src/state.ts src/template.ts src/settings.ts src/player/lrc.ts src/player/lyrics.ts src/player/library.ts src/player/webampHost.ts src/player/queue/queue.ts src/player/queue/m3u.ts src/player/shortcuts.ts src/player/format.ts src-tauri/src/flac.rs src-tauri/src/library.rs src-tauri/src/lyrics_cache.rs src-tauri/src/skins.rs src-tauri/src/album.rs src/player/skins/museum.ts src/player/skins/SkinGallery.tsx; do
  if ! git diff --quiet -- "$f"; then
    echo "Working tree has uncommitted changes in $f; commit or stash first." >&2
    exit 2
  fi
done

survived=0
caught=0

# run_mutation <label> <file> <python-replace-src> <python-replace-dst> <test command that must FAIL>
run_mutation() {
  local label="$1" file="$2" src="$3" dst="$4" cmd="$5"
  # MUTATION_FILTER=<regex> runs only the mutations whose label matches (quick re-checks).
  if [ -n "${MUTATION_FILTER:-}" ] && ! [[ "$label" =~ $MUTATION_FILTER ]]; then return; fi
  if [ -n "${MUTATION_DRY:-}" ]; then
    if python -c 'import sys; sys.exit(sys.argv[2] not in open(sys.argv[1], encoding="utf-8").read())' "$file" "$src"; then
      caught=$((caught + 1))
    else
      echo "[error ] $label (target missing in $file)"; survived=$((survived + 1))
    fi
    return
  fi
  python - "$file" "$src" "$dst" <<'EOF'
import sys
path, src, dst = sys.argv[1:4]
text = open(path, encoding="utf-8").read()
if src not in text:
    print(f"  mutation target not found in {path}: {src[:60]}", file=sys.stderr)
    sys.exit(3)
open(path, "w", encoding="utf-8").write(text.replace(src, dst, 1))
EOF
  if [ $? -ne 0 ]; then
    echo "[error ] $label (target missing)"; survived=$((survived + 1)); git checkout -q -- "$file"; return
  fi
  if bash -c "$cmd" >/dev/null 2>&1; then
    echo "[SURVIVED] $label"; survived=$((survived + 1))
  else
    echo "[caught ] $label"; caught=$((caught + 1))
  fi
  git checkout -q -- "$file"
}

RUST="cd src-tauri && cargo test --quiet 2>/dev/null"
CS="cd engine && dotnet build RayaoEngine.csproj -c Release -nologo -v q >/dev/null 2>&1 && ./bin/Release/RayaoEngine.exe selftest 2>/dev/null | grep -q '\"failed\":0'"

echo "== Rust: src-tauri/src/lib.rs"
run_mutation "first result wins instead of last" src-tauri/src/lib.rs \
  'Some("result") => result = Some(v),' \
  'Some("result") => { if result.is_none() { result = Some(v) } },' "$RUST"
run_mutation "engine error text ignored" src-tauri/src/lib.rs \
  'error = v.get("text").and_then(|t| t.as_str()).map(|s| s.to_string())' \
  'error = None' "$RUST"
run_mutation "stderr fallback not trimmed" src-tauri/src/lib.rs \
  'stderr.trim().to_string()' 'stderr.to_string()' "$RUST"
run_mutation "non-JSON event lines dropped" src-tauri/src/lib.rs \
  '.unwrap_or_else(|_| serde_json::json!({ "ev": "raw", "text": line })),' \
  '.unwrap_or_else(|_| serde_json::json!({ "ev": "raw", "text": "" })),' "$RUST"
run_mutation "blank event lines not skipped" src-tauri/src/lib.rs \
  'if line.is_empty() {
        return None;
    }
    Some(' \
  'Some(' "$RUST"

run_mutation "dev engine dir uses canonicalize (verbatim path)" src-tauri/src/lib.rs   'std::path::absolute(&joined).unwrap_or(joined)'   'joined.canonicalize().unwrap_or(joined)' "$RUST"
run_mutation "dev engine dir leaves .. unresolved" src-tauri/src/lib.rs   'std::path::absolute(&joined).unwrap_or(joined)' 'joined' "$RUST"
run_mutation "control error ignores that the engine exited" src-tauri/src/lib.rs   'if engine_exited {
        AppError::Msg("El motor ya terminó.".into())'   'if false {
        AppError::Msg("El motor ya terminó.".into())' "$RUST"
run_mutation "reader thread takes any job in the slot" src-tauri/src/lib.rs   'slot_id == Some(mine)' 'slot_id.is_some()' "$RUST"

echo "== Rust: player backend (flac.rs, library.rs, lyrics_cache.rs, asset scope)"
run_mutation "scope_diff never revokes" src-tauri/src/lib.rs \
  'let forbid = current.difference(wanted).cloned().collect();' 'let forbid = Vec::new();' "$RUST"
run_mutation "ID3v2 footer not skipped" src-tauri/src/flac.rs \
  'let footer = if flags & 0x10 != 0 { ID3V2_HEADER_LEN } else { 0 };' 'let footer = 0;' "$RUST"
run_mutation "syncsafe accepts high bits" src-tauri/src/flac.rs \
  'if b.len() != 4 || b.iter().any(|x| x & 0x80 != 0) {' 'if b.len() != 4 {' "$RUST"
run_mutation "comment size limit ignored" src-tauri/src/flac.rs \
  'BLOCK_VORBIS_COMMENT if length <= max_comment_bytes => {' 'BLOCK_VORBIS_COMMENT => {' "$RUST"
run_mutation "picture size limit ignored" src-tauri/src/flac.rs \
  'BLOCK_PICTURE if length <= max_picture_bytes => {' 'BLOCK_PICTURE => {' "$RUST"
run_mutation "later covers overwrite the first" src-tauri/src/library.rs \
  'if entry.cover_path.is_none() {' 'if true {' "$RUST"
run_mutation "explicit empty roots fall back to defaults" src-tauri/src/library.rs \
  'Some(f) if f.explicit || !f.roots.is_empty() => f.roots,' 'Some(f) if !f.roots.is_empty() => f.roots,' "$RUST"
run_mutation "save_roots forgets the explicit flag" src-tauri/src/library.rs \
  'explicit: true,' 'explicit: false,' "$RUST"
run_mutation "byte total ignores replaced entries" src-tauri/src/lyrics_cache.rs \
  'self.total_bytes = self.total_bytes.saturating_sub(Self::cost(&key, &old.value));' 'self.total_bytes = self.total_bytes;' "$RUST"
run_mutation "eviction takes the newest entry" src-tauri/src/lyrics_cache.rs \
  'let Some((&seq, _)) = self.order.iter().next() else { break };' 'let Some((&seq, _)) = self.order.iter().next_back() else { break };' "$RUST"
run_mutation "load does not rebuild the index" src-tauri/src/lyrics_cache.rs \
  'cache.rebuild_index();
        cache' 'cache' "$RUST"
run_mutation "set never marks the cache dirty" src-tauri/src/lyrics_cache.rs \
  '        self.dirty = true;
    }' '    }' "$RUST"

echo "== C#: engine"
run_mutation "EscapeTemplate never quotes" engine/Commands.cs \
  'if (dir.IndexOfAny(new[] { '"'"'['"'"', '"'"']'"'"', '"'"'%'"'"', '"'"'\'"'"''"'"' }) >= 0)' \
  'if (false)' "$CS"
run_mutation "EscapeTemplate keeps single quotes" engine/Commands.cs \
  'dir.Replace("'"'"'", "'"'"''"'"'")' 'dir' "$CS"
run_mutation "EscapeTemplate keeps trailing separators" engine/Commands.cs \
  "dir = dir.TrimEnd('\\\\', '/');" "dir = dir;" "$CS"
run_mutation "ParseDrive does not uppercase" engine/Session.cs \
  'return char.ToUpperInvariant(drive.Trim()[0]);' 'return drive.Trim()[0];' "$CS"
run_mutation "ParseDrive accepts empty input" engine/Session.cs \
  'if (string.IsNullOrWhiteSpace(drive))' 'if (drive == null)' "$CS"
run_mutation "RipRequest default mode changed" engine/Protocol.cs \
  'public int mode = 1;' 'public int mode = 0;' "$CS"
run_mutation "CueAudioFiles ignores the audio files named by the cue" engine/Commands.cs \
  'if (!audio.Contains(path)) audio.Add(path);' \
  'if (false) audio.Add(path);' "$CS"
run_mutation "CueAudioFiles skips missing files silently" engine/Commands.cs \
  'throw new FileNotFoundException("El cue nombra un archivo que no existe: " + name, path);' \
  'return path;' "$CS"
run_mutation "SwapInPlace never rolls back" engine/Commands.cs \
  'for (int i = moved.Count - 1; i >= 0; i--)' 'for (int i = -1; i >= 0; i--)' "$CS"
run_mutation "SwapInPlace overwrites colliding files" engine/Commands.cs \
  '                    if (File.Exists(to))
                        throw new IOException("Ya existe " + to + " y no se sobrescribe.");' \
  '                    if (File.Exists(to)) File.Delete(to);' "$CS"
run_mutation "UniqueDir reuses an existing keep folder" engine/Commands.cs \
  'if (!Directory.Exists(path)) return path;' 'return path;' "$CS"
run_mutation "IsSharingViolation ignores lock violations" engine/Tagger.cs \
  'if (code == ErrorSharingViolation || code == ErrorLockViolation) return true;' \
  'if (code == ErrorSharingViolation) return true;' "$CS"
run_mutation "IsSharingViolation ignores inner exceptions" engine/Tagger.cs \
  'for (var e = ex; e != null; e = e.InnerException)' 'for (var e = ex; e != null; e = null)' "$CS"
run_mutation "RetryWhileLocked retries every exception" engine/Tagger.cs \
  'catch (Exception ex) when (IsSharingViolation(ex) && clock.ElapsedMilliseconds + delay <= timeoutMs)' \
  'catch (Exception ex) when (clock.ElapsedMilliseconds + delay <= timeoutMs)' "$CS"
run_mutation "RetryWhileLocked never gives up" engine/Tagger.cs \
  'clock.ElapsedMilliseconds + delay <= timeoutMs)' 'true)' "$CS"
run_mutation "ExtractPath returns the whole message" engine/Commands.cs \
  'return a >= 0 && b > a ? message.Substring(a + 1, b - a - 1) : message;' 'return message;' "$CS"
run_mutation "default folder template drops %unique%" engine/Protocol.cs \
  "[ '('%unique%')']" "" "$CS"
run_mutation "RipDone loses its ev discriminator" engine/Protocol.cs \
  'public string ev = "done";
        public string status;
        public string cuePath;
        public string outDir;' \
  'public string ev = "finished";
        public string status;
        public string cuePath;
        public string outDir;' "$CS"

TS="node src/state.test.ts >/dev/null 2>&1"

echo "== TypeScript: src/state.ts, src/template.ts, src/settings.ts"
run_mutation "readProgress ignores the pass cap" src/state.ts \
  'const pass = Math.min(read.pass, quality);' 'const pass = read.pass;' "$TS"
run_mutation "readProgress divides by quality instead of quality+1" src/state.ts \
  'const value = read.passStart + range * ((pass + within) / (quality + 1));' \
  'const value = read.passStart + range * ((pass + within) / (quality || 1));' "$TS"
run_mutation "overallProgress forgets the Test & Copy lap" src/state.ts \
  'if (state.ripTestAndCopy) return Math.min(1, (state.lap + p) / 2);' \
  'if (state.ripTestAndCopy) return p;' "$TS"
run_mutation "etaSeconds returns total instead of remaining" src/state.ts \
  'return Math.max(0, elapsed / p - elapsed);' 'return Math.max(0, elapsed / p);' "$TS"
run_mutation "trackStatuses marks the current track as done" src/state.ts \
  'else if (n < current) out.push("done");' 'else if (n <= current) out.push("done");' "$TS"
run_mutation "verdict tolerates one failed sector" src/state.ts \
  'if (done.failedSectors > 0) return "errors";' 'if (done.failedSectors > 1) return "errors";' "$TS"
run_mutation "verdict never reports repaired" src/state.ts \
  'if (done.repaired) return "repaired";' 'if (false) return "repaired";' "$TS"
run_mutation "verdict ignores CTDB verification" src/state.ts \
  'if (done.accurate || done.ctdbAccurate) return "exact";' 'if (done.accurate) return "exact";' "$TS"
run_mutation "verifiedBy never says both" src/state.ts \
  'if (done.accurate && done.ctdbAccurate) return "both";' 'if (false) return "both";' "$TS"
run_mutation "log trimming off by one" src/state.ts \
  'const next = log.length >= MAX_LOG_LINES ? log.slice(log.length - MAX_LOG_LINES + 1) : log.slice();' \
  'const next = log.length > MAX_LOG_LINES ? log.slice(log.length - MAX_LOG_LINES + 1) : log.slice();' "$TS"
run_mutation "repair-done keeps failed sectors on tracks" src/state.ts \
  'merged.tracks = (e.tracks.length > 0 ? e.tracks : base.tracks).map((t: TrackResultDto) => ({ ...t, failedSectors: 0 }));' \
  'merged.tracks = (e.tracks.length > 0 ? e.tracks : base.tracks).map((t: TrackResultDto) => ({ ...t }));' "$TS"
run_mutation "repair-done leaves canRepair on after a failed attempt" src/state.ts \
  '    cuePath: e.cuePath || base.cuePath,
    canRepair: false,' \
  '    cuePath: e.cuePath || base.cuePath,
    canRepair: base.canRepair,' "$TS"
run_mutation "repair-done drops the failure reason from the log" src/state.ts \
  '"No se pudo reparar." + (e.repairStatus ? " " + e.repairStatus : "")' '"No se pudo reparar."' "$TS"
run_mutation "template optional groups always rendered" src/template.ts \
  'if (inner.resolved) {
        out += inner.text;
        resolved = true;
      }' \
  'out += inner.text;
      resolved = true;' "$TS"
run_mutation "template treats empty variables as resolved" src/template.ts \
  'return s === "" ? null : s;' 'return s;' "$TS"
run_mutation "mergeSettings ignores value types" src/settings.ts \
  'typeof v !== typeof DEFAULT_SETTINGS[key]) continue;' \
  'false) continue;' "$TS"
run_mutation "mergeSettings skips the domain validators" src/settings.ts \
  'if (validate && !validate(v)) continue;' 'if (false) continue;' "$TS"
run_mutation "mergeSettings accepts any mode" src/settings.ts \
  'mode: (v) => v === 0 || v === 1 || v === 2,' 'mode: () => true,' "$TS"
run_mutation "mergeSettings accepts flac levels above 8" src/settings.ts \
  'flacLevel: (v) => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 8,' \
  'flacLevel: (v) => Number.isInteger(v) && (v as number) >= 0,' "$TS"
run_mutation "mergeSettings accepts fractional speeds" src/settings.ts \
  'speed: (v) => Number.isInteger(v) && (v as number) >= 0,' \
  'speed: (v) => typeof v === "number" && (v as number) >= 0,' "$TS"
run_mutation "default folder template loses %unique%" src/settings.ts \
  '%unique%' '%uniq%' "$TS"

PLAYER="node src/player/player.test.ts >/dev/null 2>&1"

echo "== TypeScript: src/player (lrc, lyrics, library, settings del reproductor)"
run_mutation "parseLrc keeps unsynced lines when the doc is synced" src/player/lrc.ts \
  '        .filter((l) => l.time >= 0)' '        .filter(() => true)' "$PLAYER"
run_mutation "parseLrc ignores [offset:]" src/player/lrc.ts \
  '        if (Number.isFinite(n)) offsetMs = n;' '        if (Number.isFinite(n)) offsetMs = 0;' "$PLAYER"
run_mutation "parseLrc treats centiseconds as milliseconds" src/player/lrc.ts \
  '      const frac = Number(fracRaw) / Math.pow(10, fracRaw.length);' '      const frac = Number(fracRaw) / 1000;' "$PLAYER"
run_mutation "activeLineIndex picks the next line instead of the last reached" src/player/lrc.ts \
  '    if (t <= seconds) {' '    if (t < seconds) {' "$PLAYER"
run_mutation "cacheKey keeps case" src/player/lyrics.ts \
  '  const norm = (s: string) => s.trim().toLowerCase();' '  const norm = (s: string) => s.trim();' "$PLAYER"
run_mutation "parseCacheEntry ignores the TTL" src/player/lyrics.ts \
  '    if (now - e.at > ttl) return null;' '    if (false) return null;' "$PLAYER"
run_mutation "parseCacheEntry ignores the per-entry TTL" src/player/lyrics.ts \
  '    const ttl = typeof e.ttl === "number" && e.ttl > 0 ? e.ttl : CACHE_TTL_MS;' '    const ttl = CACHE_TTL_MS;' "$PLAYER"
run_mutation "nextDelayMs ignores an HTTP-date Retry-After" src/player/lyrics.ts \
  '        if (Number.isFinite(at)) wait = Math.max(0, at - input.now);' '        if (false) wait = Math.max(0, at - input.now);' "$PLAYER"
run_mutation "nextDelayMs ignores Retry-After seconds" src/player/lyrics.ts \
  '      if (Number.isFinite(secs) && secs >= 0) wait = secs * 1000;' '      if (false) wait = secs * 1000;' "$PLAYER"
run_mutation "nextDelayMs forgets the minimum interval" src/player/lyrics.ts \
  '    delay = Math.max(0, MIN_INTERVAL_MS - (input.now - input.lastRequestAt));' '    delay = 0;' "$PLAYER"
run_mutation "pickSearchHit ignores duration closeness" src/player/lyrics.ts \
  '  const pool = close.length > 0 ? close : hits;' '  const pool = hits;' "$PLAYER"
run_mutation "resolver skips the embedded lyrics" src/player/lyrics.ts \
  '    if (embedded && (embedded.synced || embedded.plain)) {' '    if (false) {' "$PLAYER"
run_mutation "resolver queries LRCLIB even when disabled" src/player/lyrics.ts \
  '    if (!this.options.useLrclib) return { source: "none", synced: null, plain: null };' '    if (false) return { source: "none", synced: null, plain: null };' "$PLAYER"
run_mutation "resolver never caches a miss" src/player/lyrics.ts \
  '      notFound: !hit,' '      notFound: false,' "$PLAYER"
run_mutation "resolver caches a transport failure as a miss" src/player/lyrics.ts \
  '        notFound: false,
        ttl: ERROR_TTL_MS,' \
  '        notFound: true,
        ttl: ERROR_TTL_MS,' "$PLAYER"
run_mutation "resolver remembers a transport failure for a week" src/player/lyrics.ts \
  '        ttl: ERROR_TTL_MS,' '        ttl: CACHE_TTL_MS,' "$PLAYER"
run_mutation "request treats a 5xx as a real answer" src/player/lyrics.ts \
  '    if (res.status >= 500) return { kind: "transport", error: "LRCLIB respondió con error " + res.status + "." };' \
  '    if (false) return { kind: "transport", error: "LRCLIB respondió con error " + res.status + "." };' "$PLAYER"
run_mutation "request treats an exhausted 429 as a real answer" src/player/lyrics.ts \
  '      if (res.status === 429) return { kind: "transport", error: "LRCLIB pidió esperar (límite de peticiones)." };' \
  '      if (false) return { kind: "transport", error: "LRCLIB pidió esperar (límite de peticiones)." };' "$PLAYER"
run_mutation "parseLrc applies [offset:] with the inverted sign" src/player/lrc.ts \
  '        .map((l) => ({ time: Math.max(0, l.time - offsetMs / 1000), text: l.text }))' \
  '        .map((l) => ({ time: Math.max(0, l.time + offsetMs / 1000), text: l.text }))' "$PLAYER"
run_mutation "resolver ignores force" src/player/lyrics.ts \
  '    if (!force) {' '    if (true) {' "$PLAYER"
run_mutation "sortName keeps the leading article" src/player/library.ts \
  '  return key(s).replace(/^(the|los|las|el|la|le|les)\s+/, "");' '  return key(s);' "$PLAYER"
run_mutation "filterAlbums requires only one term" src/player/library.ts \
  '    return terms.every((t) => hay.includes(t));' '    return terms.some((t) => hay.includes(t));' "$PLAYER"
run_mutation "sortTracks ignores the disc number" src/player/library.ts \
  '    (a, b) => (a.discNumber ?? 1) - (b.discNumber ?? 1) || (a.trackNumber ?? 0) - (b.trackNumber ?? 0) || a.path.localeCompare(b.path),' \
  '    (a, b) => (a.trackNumber ?? 0) - (b.trackNumber ?? 0) || a.path.localeCompare(b.path),' "$PLAYER"
run_mutation "findAlbumByFolder is case sensitive" src/player/library.ts \
  '  const norm = (p: string) => p.replace(/[\\/]+$/, "").replace(/\//g, "\\").toLowerCase();' \
  '  const norm = (p: string) => p.replace(/[\\/]+$/, "").replace(/\//g, "\\");' "$PLAYER"
run_mutation "toWebampTracks drops the album artist fallback" src/player/library.ts \
  '      artist: t.artist || t.albumArtist || "",' '      artist: t.artist || "",' "$PLAYER"
run_mutation "player settings accept any uiMode" src/settings.ts \
  '  uiMode: (v) => v === "rip" || v === "listen",' '  uiMode: () => true,' "$PLAYER"
run_mutation "player settings accept a default skin with a path separator" src/settings.ts \
  'defaultSkin: (v) => v === null || (typeof v === "string" && v.trim() !== "" && !/[\\/]/.test(v)),' \
  'defaultSkin: (v) => v === null || (typeof v === "string" && v.trim() !== ""),' "$PLAYER"

run_mutation "defaultLayout ignores the scale" src/player/webampLayout.ts \
  'const column = WINDOW_WIDTH * scale;' 'const column = WINDOW_WIDTH;' "$PLAYER"
run_mutation "defaultLayout places Milkdrop over the main window" src/player/webampLayout.ts \
  'milkdrop: { x: STAGE_PAD + column, y: STAGE_PAD,' 'milkdrop: { x: STAGE_PAD, y: STAGE_PAD,' "$PLAYER"
run_mutation "clampVolume does not clamp the top" src/player/webampHost.ts \
  'return Math.min(100, Math.max(0, Math.round(n)));' 'return Math.max(0, Math.round(n));' "$PLAYER"
run_mutation "clampVolume passes NaN through" src/player/webampHost.ts \
  'if (!Number.isFinite(n)) return fallback;' 'if (false) return fallback;' "$PLAYER"

EQ="node src/player/eq/eq.test.ts >/dev/null 2>&1"

echo "== TypeScript: src/player/eq (ADR-0009)"
run_mutation "clampDb does not clamp the low end" src/player/eq/model.ts \
  'return round1(Math.min(EQ_MAX_DB, Math.max(EQ_MIN_DB, n)));' 'return round1(Math.min(EQ_MAX_DB, n));' "$EQ"
run_mutation "eqfToDb treats 33 as +12" src/player/eq/model.ts \
  'return clampDb(((v - 1) / 63) * 24 - 12);' 'return clampDb(((v - 1) / 63) * 24);' "$EQ"
run_mutation "parseApoConfig ignores decimal commas" src/player/eq/model.ts \
  'const num = (s: string) => Number(s.replace(",", "."));' 'const num = (s: string) => Number(s);' "$EQ"
run_mutation "parseApoConfig treats OFF filters as ON" src/player/eq/model.ts \
  'on: m[2].toUpperCase() === "ON",' 'on: true,' "$EQ"
run_mutation "parseApoConfig forgets kHz" src/player/eq/model.ts \
  'const fc = m[4] !== undefined ? num(m[4]) * (m[5] ? 1000 : 1) : NaN;' 'const fc = m[4] !== undefined ? num(m[4]) : NaN;' "$EQ"
run_mutation "responseDb sums OFF filters too" src/player/eq/model.ts \
  'for (const flt of config.filters) if (flt.on) db += biquadMagnitudeDb(biquadFor(flt), f);' \
  'for (const flt of config.filters) db += biquadMagnitudeDb(biquadFor(flt), f);' "$EQ"
run_mutation "peaking biquad ignores the gain" src/player/eq/model.ts \
  'return { b0: 1 + alpha * A, b1: -2 * cos, b2: 1 - alpha * A, a0: 1 + alpha / A, a1: -2 * cos, a2: 1 - alpha / A };' \
  'return { b0: 1 + alpha, b1: -2 * cos, b2: 1 - alpha, a0: 1 + alpha, a1: -2 * cos, a2: 1 - alpha };' "$EQ"
run_mutation "graphicEqDb interpolates linearly in frequency" src/player/eq/model.ts \
  'const t = (Math.log(f) - Math.log(f0)) / (Math.log(f1) - Math.log(f0));' 'const t = (f - f0) / (f1 - f0);' "$EQ"
run_mutation "fromApoConfig never reports clipping" src/player/eq/model.ts \
  'if (Math.abs(c - v) > 0.05) clippedBands.push(EQ_BANDS[i]);' 'if (false) clippedBands.push(EQ_BANDS[i]);' "$EQ"
run_mutation "toApoConfig drops the preamp" src/player/eq/model.ts \
  '`Preamp: ${fmt(p.preamp)} dB`,' '`Preamp: 0 dB`,' "$EQ"
run_mutation "describeApproximation hides large deviations" src/player/eq/model.ts \
  'if (r.maxDeviationDb <= 1) parts.push' 'if (r.maxDeviationDb <= 100) parts.push' "$EQ"
run_mutation "albumIdForTrack matches any album" src/player/eq/model.ts \
  'for (const a of albums) if (a.tracks.some((t) => t.path === path)) return a.id;' 'for (const a of albums) return a.id;' "$EQ"
run_mutation "normalizeProfiles keeps empty album keys" src/player/eq/model.ts \
  'for (const [k, v] of Object.entries(r.byAlbum)) if (k) out.byAlbum[k] = clampProfile(v, "Álbum");' \
  'for (const [k, v] of Object.entries(r.byAlbum)) out.byAlbum[k] = clampProfile(v, "Álbum");' "$EQ"
run_mutation "dbToSlider is off by half" src/player/eq/webampEq.ts \
  'return Math.round(((clampDb(dB) + 12) / 24) * 100);' 'return Math.round((clampDb(dB) / 24) * 100);' "$EQ"
run_mutation "applyProfile never turns the EQ on" src/player/eq/webampEq.ts \
  'if (!isFlat(profile)) store.dispatch({ type: "SET_EQ_ON" });' 'if (false) store.dispatch({ type: "SET_EQ_ON" });' "$EQ"
run_mutation "readProfile ignores the preamp slider" src/player/eq/webampEq.ts \
  'preamp: sliderToDb(sliders["preamp"] ?? 50),' 'preamp: 0,' "$EQ"
run_mutation "moveId drops the displaced neighbour" src/player/queue/queue.ts \
  '  out.splice(to, 0, id);' '  out.splice(to, 1, id);' "$PLAYER"
run_mutation "moveId ignores unknown ids badly" src/player/queue/queue.ts \
  'if (from < 0 || delta === 0) return order.slice();' 'if (delta === 0) return order.slice();' "$PLAYER"
run_mutation "removeIds keeps the removed ids" src/player/queue/queue.ts \
  'return order.filter((id) => !gone.has(id));' 'return order.filter((id) => gone.has(id) || true);' "$PLAYER"
run_mutation "pathFromAssetUrl accepts any URL" src/player/queue/queue.ts \
  'const m = /^(?:https?:\/\/asset\.localhost|asset:\/\/localhost)\/(.+)$/i.exec(url);' 'const m = /^(?:[a-z]+:\/\/[^/]+)\/(.+)$/i.exec(url);' "$PLAYER"
run_mutation "serializeM3u drops the duration" src/player/queue/m3u.ts \
  'lines.push(`#EXTINF:${dur},${label}`);' 'lines.push(`#EXTINF:-1,${label}`);' "$PLAYER"
run_mutation "parseM3u keeps comments as entries" src/player/queue/m3u.ts \
  'if (line.startsWith("#")) continue;' 'if (false) continue;' "$PLAYER"
run_mutation "parseM3u ignores EXTINF without comma" src/player/queue/m3u.ts \
  'const durText = (comma >= 0 ? body.slice(0, comma) : body).trim().split(/\s+/)[0];' 'const durText = (comma >= 0 ? body.slice(0, comma) : "").trim().split(/\s+/)[0];' "$PLAYER"
run_mutation "resolveEntryPath climbs past the drive" src/player/queue/m3u.ts \
  'if (out.length > 1 || (out.length === 1 && !/^[a-zA-Z]:$/.test(out[0]))) out.pop();' 'out.pop();' "$PLAYER"
run_mutation "resolveEntryPath treats absolute as relative" src/player/queue/m3u.ts \
  'if (isAbsolutePath(clean)) return clean.replace(/\//g, "\\");' 'if (false) return clean;' "$PLAYER"
run_mutation "shortcutFor acts inside Winamp" src/player/shortcuts.ts \
  'if (ev.insideWebamp || ev.editable) return null;' 'if (ev.editable) return null;' "$PLAYER"
run_mutation "shortcutFor ignores text fields badly" src/player/shortcuts.ts \
  'if (ev.targetTag && TEXT_TAGS.has(ev.targetTag)) return null;' 'if (false) return null;' "$PLAYER"
run_mutation "shortcutFor swaps ctrl arrows" src/player/shortcuts.ts \
  'return ctrl ? { type: "track", delta: 1 } : { type: "seek", seconds: 5 };' 'return ctrl ? { type: "seek", seconds: 5 } : { type: "track", delta: 1 };' "$PLAYER"
run_mutation "shortcutFor allows alt modifier" src/player/shortcuts.ts \
  'if (ev.altKey || ev.metaKey) return null;' 'if (ev.metaKey) return null;' "$PLAYER"
run_mutation "formatFormat mislabels stereo" src/player/format.ts \
  'const ch = t.channels === 1 ? "mono" : t.channels === 2 ? "estéreo" : t.channels > 2 ? t.channels + " canales" : null;' 'const ch = t.channels === 1 ? "mono" : t.channels === 2 ? "mono" : t.channels > 2 ? t.channels + " canales" : null;' "$PLAYER"
echo "== TypeScript: src/player/skins (museo, galería)"
run_mutation "buildSearchQuery ignores the result cap" src/player/skins/museum.ts \
  'variables: { query: text.trim(), first: clampFirst(first), offset: Math.max(0, Math.floor(offset)) },' \
  'variables: { query: text.trim(), first: first, offset: Math.max(0, Math.floor(offset)) },' "$PLAYER"
run_mutation "mapSkin accepts any md5" src/player/skins/museum.ts \
  'if (!isMd5(r.md5)) return null;' 'if (typeof r.md5 !== "string") return null;' "$PLAYER"
run_mutation "mapResponse keeps duplicates" src/player/skins/museum.ts \
  'if (m && !seen.has(m.md5)) {' 'if (m) {' "$PLAYER"
run_mutation "mapResponse swallows GraphQL errors" src/player/skins/museum.ts \
  'if (errors && errors.length > 0) throw new Error(errors.map((e) => e.message ?? "error").join("; "));' \
  'if (false) throw new Error("x");' "$PLAYER"
run_mutation "filterNsfw never hides" src/player/skins/museum.ts \
  'return showNsfw ? skins : skins.filter((s) => !s.nsfw);' 'return skins;' "$PLAYER"
run_mutation "nextAllowedAt drops the minimum gap" src/player/skins/museum.ts \
  'return Math.max(now, lastStartedAt + MIN_GAP_MS);' 'return now;' "$PLAYER"
run_mutation "acceptableSize ignores the limit" src/player/skins/museum.ts \
  'return Number.isFinite(n) && n > 0 && n <= MAX_SKIN_BYTES;' 'return Number.isFinite(n) && n > 0;' "$PLAYER"
run_mutation "museum client never waits between requests" src/player/skins/museum.ts \
  'if (wait > 0) await sleep(wait);' 'if (false) await sleep(wait);' "$PLAYER"
run_mutation "museum download accepts any HTTP status" src/player/skins/museum.ts \
  'if (!res.ok) throw new Error(`El museo respondió ${res.status}`);' 'if (false) throw new Error("x");' "$PLAYER"
run_mutation "defaultSkin validator allows path separators" src/settings.ts \
  'defaultSkin: (v) => v === null || (typeof v === "string" && v.trim() !== "" && !/[\\/]/.test(v)),' \
  'defaultSkin: (v) => v === null || (typeof v === "string" && v.trim() !== ""),' "$PLAYER"
run_mutation "formatSize reports bytes as MB" src/player/skins/museum.ts \
  'if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;' 'if (false) return "";' "$PLAYER"

echo "== Rust: skins store (skins.rs)"
run_mutation "skin store accepts non-ZIP bytes" src-tauri/src/skins.rs \
  'if !looks_like_zip(bytes) {' 'if false {' "$RUST"
run_mutation "skin store overwrites existing files" src-tauri/src/skins.rs \
  '    if !dir.join(file).exists() {
        return file.to_string();
    }' '    if true {
        return file.to_string();
    }' "$RUST"
run_mutation "skin store lets names escape the folder" src-tauri/src/skins.rs \
  'if file.is_empty() || file.contains('"'"'/'"'"') || file.contains('"'"'\\'"'"') || file.contains("..") {' 'if file.is_empty() {' "$RUST"
run_mutation "sanitize keeps leading dots" src-tauri/src/skins.rs \
  'let keep = c.is_alphanumeric() || (c == '"'"'.'"'"' && prev_alnum) || c == '"'"'-'"'"' || c == '"'"'_'"'"' || c == '"'"' '"'"';' \
  'let keep = c.is_alphanumeric() || c == '"'"'.'"'"' || c == '"'"'-'"'"' || c == '"'"'_'"'"' || c == '"'"' '"'"';' "$RUST"
run_mutation "trash deletes instead of moving" src-tauri/src/skins.rs \
  'std::fs::rename(&from, &target)?;' 'std::fs::remove_file(&from)?;' "$RUST"
run_mutation "percent_decode ignores escapes" src-tauri/src/skins.rs \
  'if let Ok(v) = u8::from_str_radix(hex, 16) {' 'if let Ok(v) = u8::from_str_radix("zz", 16) {' "$RUST"

# Each feature track keeps its own mutations in a separate file.
for extra in scripts/mutation-check.d/*.sh; do
  [ -f "$extra" ] || continue
  # shellcheck disable=SC1090
  . "$extra"
done

echo
echo "caught: $caught  survived: $survived"
[ "$survived" -eq 0 ]
