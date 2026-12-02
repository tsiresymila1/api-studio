#!/usr/bin/env bash
# Starts all services without Docker. Logs go to .logs/, PIDs to .pids/.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
export ROOT
cd "$ROOT"

mkdir -p .logs .pids data

start_service() {
  local name="$1"
  local logfile="$ROOT/.logs/$name.log"
  local pidfile="$ROOT/.pids/$name.pid"

  if [ -f "$pidfile" ] && kill -0 "$(cat "$pidfile")" 2>/dev/null; then
    echo "  $name already running (pid $(cat "$pidfile"))"
    return
  fi

  case "$name" in
    control-api)
      nohup bash -c 'cd "$ROOT/apps/control-api" && exec env DATABASE_PATH=data/control-plane.sqlite PORT=8787 \
        RUST_RUNTIME_URL=http://localhost:8788 \
        ELIXIR_RUNTIME_URL=http://localhost:8789 \
        INTERNAL_API_TOKEN=api-studio-dev-internal node src/index.ts' >"$logfile" 2>&1 &
      ;;
    rust)
      nohup env PORT=8788 CONTROL_PLANE_URL=http://localhost:8787 \
        INTERNAL_API_TOKEN=api-studio-dev-internal \
        "$ROOT/runtimes/rust/target/debug/runtime-rust" >"$logfile" 2>&1 &
      ;;
    elixir)
      if ! command -v mix >/dev/null 2>&1; then
        echo "  elixir skipped (mix not installed)"
        return
      fi
      nohup bash -c 'cd "$ROOT/runtimes/elixir" && exec env MIX_ENV=dev PORT=8789 \
        CONTROL_PLANE_URL=http://localhost:8787 \
        INTERNAL_API_TOKEN=api-studio-dev-internal mix run --no-halt' >"$logfile" 2>&1 &
      ;;
    web)
      if [ -f "$ROOT/apps/web/.next/BUILD_ID" ]; then
        nohup bash -c 'cd "$ROOT/apps/web" && exec env PORT=3002 \
          node node_modules/next/dist/bin/next start' >"$logfile" 2>&1 &
      else
        echo "  web: no production build found, falling back to dev mode (run install.sh first)"
        nohup bash -c 'cd "$ROOT/apps/web" && exec env PORT=3002 \
          node node_modules/next/dist/bin/next dev' >"$logfile" 2>&1 &
      fi
      ;;
  esac
  echo "$!" >"$pidfile"
  echo "  $name started (pid $(cat "$pidfile"))"
}

echo "==> Starting services"
start_service control-api
start_service rust
start_service elixir
start_service web

echo "==> Waiting for health checks"
wait_for() {
  local name="$1" url="$2"
  for _ in $(seq 1 40); do
    if curl -fsS "$url" >/dev/null 2>&1; then
      echo "  $name ready"
      return 0
    fi
    sleep 1
  done
  echo "  WARNING: $name did not become ready; see .logs/$name.log" >&2
}
wait_for control-api http://localhost:8787/health
wait_for rust http://localhost:8788/health
if [ -f "$ROOT/.pids/elixir.pid" ]; then
  wait_for elixir http://localhost:8789/health
fi
wait_for web http://localhost:3002/

echo
echo "Studio:      http://localhost:3002"
echo "Control API: http://localhost:8787"
echo "Rust:        http://localhost:8788"
echo "Elixir:      http://localhost:8789 (if installed)"
echo "Logs:        $ROOT/.logs/"
echo "Stop with:   bash scripts/stop.sh"
