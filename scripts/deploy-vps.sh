#!/usr/bin/env bash
# Guided production deployment on a Debian/Ubuntu VPS, without Docker.
# Usage: sudo bash scripts/deploy-vps.sh <zip> <studio-domain> <api-domain> [nginx|caddy|none]
set -euo pipefail

ZIP="${1:-}"
STUDIO_DOMAIN="${2:-}"
API_DOMAIN="${3:-}"
WEB_SERVER="${4:-nginx}"

if [ "$EUID" -ne 0 ]; then
  echo "ERROR: run this script as root (sudo bash scripts/deploy-vps.sh ...)" >&2
  exit 1
fi
if [ -z "$ZIP" ] || [ -z "$STUDIO_DOMAIN" ] || [ -z "$API_DOMAIN" ]; then
  echo "Usage: sudo bash scripts/deploy-vps.sh <zip> <studio-domain> <api-domain> [nginx|caddy|none]" >&2
  echo "Example: sudo bash scripts/deploy-vps.sh dist/api-studio-0.1.0.zip studio.example.com api.example.com caddy" >&2
  exit 1
fi
[ -f "$ZIP" ] || { echo "ERROR: archive not found: $ZIP" >&2; exit 1; }
case "$WEB_SERVER" in
  nginx|caddy|none) ;;
  *) echo "ERROR: web server must be nginx, caddy or none." >&2; exit 1 ;;
esac

if ! command -v cc >/dev/null 2>&1 && command -v apt-get >/dev/null 2>&1; then
  echo "==> Installing the C compiler required by Rust crates"
  apt-get update -qq
  DEBIAN_FRONTEND=noninteractive apt-get install -y -qq build-essential pkg-config libssl-dev
fi

TOOLS="unzip node pnpm cargo cc systemctl"
if [ "$WEB_SERVER" = "nginx" ]; then TOOLS="$TOOLS nginx"; fi
for tool in $TOOLS; do
  command -v "$tool" >/dev/null 2>&1 || { echo "ERROR: '$tool' is required." >&2; exit 1; }
done
HAS_ELIXIR=1
if command -v mix >/dev/null 2>&1; then
  echo "Elixir runtime: included, will be enabled"
else
  HAS_ELIXIR=0
  echo "Elixir runtime: source included, but mix is not installed -> skipped"
  echo "  Install Elixir 1.14+, then run: sudo bash scripts/enable-elixir.sh"
fi

ROOT_DIR="/opt/api-studio"
DATA_DIR="/var/lib/api-studio"
ENV_FILE="/etc/api-studio.env"
SERVICE_USER="api-studio"

echo "==> Creating system user and directories"
if ! id -u "$SERVICE_USER" >/dev/null 2>&1; then
  useradd --system --home-dir "$DATA_DIR" --shell /usr/sbin/nologin "$SERVICE_USER"
fi
mkdir -p "$ROOT_DIR" "$DATA_DIR"
chown -R "$SERVICE_USER:$SERVICE_USER" "$ROOT_DIR" "$DATA_DIR"

echo "==> Unpacking $ZIP into $ROOT_DIR"
unzip -oq "$ZIP" -d "$ROOT_DIR"
chown -R "$SERVICE_USER:$SERVICE_USER" "$ROOT_DIR"

echo "==> Generating production secrets"
ENCRYPTION_KEY="$(openssl rand -hex 32)"
JWT_SECRET="$(openssl rand -hex 32)"
ADMIN_PASSWORD="$(openssl rand -base64 18 | tr -d '/+=')"
cat >"$ENV_FILE" <<EOF
DATABASE_PATH=$DATA_DIR/control-plane.sqlite
API_STUDIO_ENCRYPTION_KEY=$ENCRYPTION_KEY
JWT_SECRET=$JWT_SECRET
INTERNAL_API_TOKEN=$(openssl rand -hex 24)
CORS_ORIGIN=https://$STUDIO_DOMAIN
RUST_RUNTIME_URL=http://127.0.0.1:8788
ELIXIR_RUNTIME_URL=http://127.0.0.1:8789
EXECUTION_RETENTION_DAYS=90
SEED_EMAIL=admin@$STUDIO_DOMAIN
SEED_PASSWORD=$ADMIN_PASSWORD
NEXT_PUBLIC_CONTROL_PLANE_URL=https://$API_DOMAIN
CONTROL_PLANE_URL=http://127.0.0.1:8787
EOF
chmod 600 "$ENV_FILE"
chown root:root "$ENV_FILE"

echo "==> Installing dependencies and building"
cd "$ROOT_DIR"
set -a
# shellcheck disable=SC1090
source "$ENV_FILE"
set +a
runuser -u "$SERVICE_USER" -- pnpm install --frozen-lockfile
runuser -u "$SERVICE_USER" -- cargo build --release --manifest-path runtimes/rust/Cargo.toml
if [ "$HAS_ELIXIR" -eq 1 ]; then
  runuser -u "$SERVICE_USER" -- bash -c 'cd /opt/api-studio/runtimes/elixir && mix deps.get && MIX_ENV=dev mix compile'
fi
runuser -u "$SERVICE_USER" -- env NEXT_PUBLIC_CONTROL_PLANE_URL="https://$API_DOMAIN" pnpm --filter web build

echo "==> Seeding the database"
runuser -u "$SERVICE_USER" -- env DATABASE_PATH="$DATA_DIR/control-plane.sqlite" \
  SEED_EMAIL="admin@$STUDIO_DOMAIN" SEED_PASSWORD="$ADMIN_PASSWORD" pnpm seed

echo "==> Installing systemd units"
for unit in control-api rust web elixir; do
  unit_file="/etc/systemd/system/api-studio-$unit.service"
  if [ "$unit" = "elixir" ] && [ "$HAS_ELIXIR" -eq 0 ]; then
    echo "  skipping $unit (Elixir not installed)"
    continue
  fi
  cp "$ROOT_DIR/deploy/systemd/api-studio-$unit.service" "$unit_file"
  echo "  installed $unit"
done
systemctl daemon-reload
for unit in control-api rust web elixir; do
  if [ "$unit" = "elixir" ] && [ "$HAS_ELIXIR" -eq 0 ]; then continue; fi
  systemctl enable --now "api-studio-$unit.service"
done

case "$WEB_SERVER" in
  nginx)
    echo "==> Configuring nginx"
    sed -e "s/__STUDIO_DOMAIN__/$STUDIO_DOMAIN/g" -e "s/__API_DOMAIN__/$API_DOMAIN/g" \
      "$ROOT_DIR/deploy/nginx/api-studio.conf" >"/etc/nginx/sites-available/api-studio"
    ln -sf /etc/nginx/sites-available/api-studio /etc/nginx/sites-enabled/api-studio
    nginx -t
    systemctl reload nginx
    ;;
  caddy)
    echo "==> Configuring Caddy"
    mkdir -p /etc/caddy/conf.d
    sed -e "s/__STUDIO_DOMAIN__/$STUDIO_DOMAIN/g" -e "s/__API_DOMAIN__/$API_DOMAIN/g" \
      "$ROOT_DIR/deploy/caddy/Caddyfile.snippet" >"/etc/caddy/conf.d/api-studio.caddy"
    if grep -q 'conf.d/\*\.caddy' /etc/caddy/Caddyfile 2>/dev/null; then
      systemctl reload caddy
      echo "  Caddy reloaded with the new site blocks"
    else
      echo "  Add this line to your main Caddyfile, then reload Caddy:"
      echo "    import /etc/caddy/conf.d/*.caddy"
    fi
    ;;
  none)
    echo "==> Skipping reverse proxy configuration (WEB_SERVER=none)"
    ;;
esac

echo
echo "Deployment complete."
echo "  Studio:  https://$STUDIO_DOMAIN"
echo "  API:     https://$API_DOMAIN"
echo "  Admin:   admin@$STUDIO_DOMAIN"
echo "  Password: $ADMIN_PASSWORD"
echo
echo "Next steps:"
echo "  1. Point both DNS records to this VPS."
if [ "$WEB_SERVER" = "nginx" ]; then
  echo "  2. sudo certbot --nginx -d $STUDIO_DOMAIN -d $API_DOMAIN"
else
  echo "  2. Caddy handles TLS automatically once DNS resolves; no certbot needed."
fi
echo "  3. Open only ports 80 and 443 in your firewall."
echo "  4. Check: systemctl status api-studio-control-api api-studio-rust api-studio-web"
