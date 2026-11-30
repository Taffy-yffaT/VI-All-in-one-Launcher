#!/usr/bin/env bash
# Shot helper: launches VI All-in-one Launcher, injects a script, captures a PNG.
#
#   tools/shot.sh <out.png> [view] [panel] [delayMs] [scriptFile]
#
# Electron must not be started with ELECTRON_RUN_AS_NODE=1 (this shell env
# sets it), so the launch goes through PowerShell which clears the variable.
set -u

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT="${1:-$ROOT/shots/shot.png}"
VIEW="${2:-home}"
PANEL="${3:-game}"
DELAY="${4:-3000}"
SCRIPT_FILE="${5:-}"

OUT_WIN="$(cygpath -w "$OUT" 2>/dev/null || echo "$OUT")"
if [ -n "$SCRIPT_FILE" ]; then
  SCRIPT_WIN="$(cygpath -w "$SCRIPT_FILE" 2>/dev/null || echo "$SCRIPT_FILE")"
else
  SCRIPT_WIN=""
fi

cd "$ROOT" || exit 1
powershell -NoProfile -ExecutionPolicy Bypass -File /tmp/shot.ps1 -Out "$OUT_WIN" -View "$VIEW" -Panel "$PANEL" -Delay "$DELAY" -Script "$SCRIPT_WIN" 2>&1 | tail -3

[ -f "$OUT" ] && echo "shot: $OUT ($(stat -c %s "$OUT") bytes)" || echo "shot FAILED: $OUT"
