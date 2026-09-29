#!/usr/bin/env bash
# Mutation check: proves the test suites are worth something by breaking the
# code on purpose and confirming the tests go red. Every mutation is reverted
# with `git checkout` afterwards, so run it on a clean tree (the script refuses
# to start otherwise).
#
# Usage (Git Bash, from the repo root):  bash scripts/mutation-check.sh
# Exit code 0 = every mutation was caught; 1 = at least one survived.

set -u
cd "$(dirname "$0")/.."

for f in src-tauri/src/lib.rs engine/Commands.cs engine/Session.cs engine/Protocol.cs; do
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
run_mutation "RipDone loses its ev discriminator" engine/Protocol.cs \
  'public string ev = "done";
        public string status;
        public string cuePath;
        public string outDir;' \
  'public string ev = "finished";
        public string status;
        public string cuePath;
        public string outDir;' "$CS"

echo
echo "caught: $caught  survived: $survived"
[ "$survived" -eq 0 ]
