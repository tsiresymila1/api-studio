#!/usr/bin/env bash
# Builds a source-only ZIP that can be installed without Docker.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

VERSION="$(node -p "require('./package.json').version")"
ARCHIVE="$ROOT/dist/api-studio-${VERSION}.zip"
mkdir -p "$ROOT/dist"
rm -f "$ARCHIVE"

EXCLUDES=(
  -x '.git/*' \
  -x 'node_modules/*' \
  -x '*/node_modules/*' \
  -x '.next/*' \
  -x '*/.next/*' \
  -x 'target/*' \
  -x '*/target/*' \
  -x '_build/*' \
  -x '*/_build/*' \
  -x 'deps/*' \
  -x '*/deps/*' \
  -x '.elixir_ls/*' \
  -x '*/.elixir_ls/*' \
  -x 'data/*' \
  -x '*/data/*' \
  -x 'dist/*' \
  -x 'out/*' \
  -x 'logs/*' \
  -x '.logs/*' \
  -x '.pids/*' \
  -x '.autopilot/*' \
  -x '.autopilot.env' \
  -x '.env' \
  -x '.env.local' \
  -x '.env.production' \
  -x '.env.development' \
  -x '*.log' \
  -x 'erl_crash.dump' \
  -x '*.zip' \
)

zip -r -q "$ARCHIVE" . "${EXCLUDES[@]}"

echo "Archive created: $ARCHIVE"
echo "Size: $(du -h "$ARCHIVE" | cut -f1)"
echo "Contents: $(zip -sf "$ARCHIVE" | tail -n +3 | wc -l | tr -d ' ') files"
