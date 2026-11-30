#!/usr/bin/env bash
# Manual installation of API Studio without Docker.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

DO_SEED=1
for arg in "$@"; do
  case "$arg" in
    --no-seed) DO_SEED=0 ;;
    --help)
      echo "Usage: scripts/install.sh [--no-seed]"
      echo "  --no-seed  keep the existing SQLite database untouched"
      exit 0
      ;;
    *) echo "Unknown option: $arg" >&2; exit 1 ;;
  esac
done

need() {
  if ! command -v "$1" >/dev/null 2>&1; then
    echo "ERROR: '$1' is required. Install it and re-run." >&2
    exit 1
  fi
}

echo "==> Checking prerequisites"
need node
need pnpm
need cargo
need cc

NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
if [ "$NODE_MAJOR" -lt 20 ]; then
  echo "ERROR: Node.js 20+ is required (found $(node -v))." >&2
  exit 1
fi

HAS_ELIXIR=1
if command -v mix >/dev/null 2>&1 && command -v elixir >/dev/null 2>&1; then
  echo "    Elixir found: $(elixir -v 2>/dev/null | grep -m1 Elixir || true)"
else
  HAS_ELIXIR=0
  echo "    WARNING: Elixir not found. Local and Rust runtimes will work;"
  echo "             the Elixir runtime will be unavailable."
fi

echo "==> Installing JavaScript dependencies"
pnpm install --frozen-lockfile

echo "==> Building the Rust runtime"
cargo build --manifest-path runtimes/rust/Cargo.toml

if [ "$HAS_ELIXIR" -eq 1 ]; then
  echo "==> Building the Elixir runtime"
  (
    cd runtimes/elixir
    mix deps.get
    MIX_ENV=dev mix compile
  )
fi

mkdir -p data

if [ "$DO_SEED" -eq 1 ]; then
  echo "==> Seeding the demo database"
  pnpm seed
  echo "    Demo account: seed@example.com / password123"
else
  echo "==> Skipping seed (existing database kept)"
fi

echo
echo "Installation complete."
echo "Next: bash scripts/start.sh  (or see docs/INSTALL.md for manual commands)"
