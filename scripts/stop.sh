#!/usr/bin/env bash
# Stops services started by scripts/start.sh, including their children.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

if [ ! -d "$ROOT/.pids" ]; then
  echo "No PID directory found; nothing to stop."
  exit 0
fi

stop_tree() {
  local pid="$1"
  local child
  for child in $(pgrep -P "$pid" 2>/dev/null || true); do
    stop_tree "$child"
  done
  kill "$pid" 2>/dev/null || true
}

for pidfile in "$ROOT"/.pids/*.pid; do
  [ -f "$pidfile" ] || continue
  name="$(basename "$pidfile" .pid)"
  pid="$(cat "$pidfile")"
  if kill -0 "$pid" 2>/dev/null; then
    stop_tree "$pid"
    echo "  stopped $name (pid $pid)"
  else
    echo "  $name was not running"
  fi
  rm -f "$pidfile"
done
