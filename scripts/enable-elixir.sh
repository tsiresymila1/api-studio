#!/usr/bin/env bash
# Enables the Elixir runtime after Elixir has been installed on the VPS.
set -euo pipefail

if [ "$EUID" -ne 0 ]; then
  echo "ERROR: run as root (sudo bash scripts/enable-elixir.sh)" >&2
  exit 1
fi
command -v mix >/dev/null 2>&1 || { echo "ERROR: install Elixir 1.14+ first." >&2; exit 1; }

ROOT_DIR="/opt/api-studio"
SERVICE_USER="api-studio"

echo "==> Compiling the Elixir runtime"
runuser -u "$SERVICE_USER" -- bash -c \
  'cd /opt/api-studio/runtimes/elixir && mix deps.get && MIX_ENV=dev mix compile'

echo "==> Enabling the systemd unit"
cp "$ROOT_DIR/deploy/systemd/api-studio-elixir.service" /etc/systemd/system/api-studio-elixir.service
systemctl daemon-reload
systemctl enable --now api-studio-elixir.service

echo "Elixir runtime enabled on http://127.0.0.1:8789"
systemctl status api-studio-elixir.service --no-pager || true
