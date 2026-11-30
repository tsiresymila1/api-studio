# Déploiement sur un VPS (sans Docker)

Procédure pour Debian/Ubuntu avec un accès root. Deux noms de domaine sont nécessaires : un pour l'interface (`studio.example.com`) et un pour l'API (`api.example.com`). Les deux doivent pointer vers le VPS.

## 1. Prérequis sur le VPS

```bash
apt update
apt install -y curl unzip nginx openssl build-essential pkg-config libssl-dev
corepack enable && corepack prepare pnpm@10.0.0 --activate
```

Installer ensuite :
- **Node.js 20+** (22 recommandé) ;
- **Rust / Cargo** (stable) via `rustup` ;
- **Elixir 1.17+ / OTP 26+** (optionnel, pour le runtime Elixir) ; installer via `mise` :

  ```bash
  curl https://mise.run | sh
  mise use -g erlang@26
  mise use -g elixir@1.17
  ```
- **certbot** avec le plugin nginx pour le HTTPS.

Vérifier : `node -v && pnpm -v && cargo --version && nginx -v`.

## 2. Préparer l'archive

Sur votre machine de développement :

```bash
bash scripts/package.sh
scp dist/api-studio-0.1.0.zip root@VPS:/tmp/
```

## 3. Déployer

Sur le VPS :

Avec Caddy déjà installé sur le serveur :

```bash
bash scripts/deploy-vps.sh /tmp/api-studio-0.1.0.zip \
  api-studio.miladev.site api-studio-api.miladev.site caddy
```

Le dernier argument peut être `caddy`, `nginx` ou `none` (par défaut `nginx`).

Le script :
1. crée l'utilisateur système `api-studio` et `/opt/api-studio` ;
2. dézippe l'archive ;
3. génère `API_STUDIO_ENCRYPTION_KEY`, `JWT_SECRET` et un mot de passe admin aléatoire dans `/etc/api-studio.env` (mode `600`) ;
4. installe les dépendances, compile Rust en release, compile Elixir si présent, puis **build Next avec l'URL publique de l'API** ;
5. initialise la base SQLite dans `/var/lib/api-studio/control-plane.sqlite` ;
6. installe et active les unités systemd ;
7. configure nginx pour les deux domaines.

Le script affiche les identifiants admin à conserver.

## 4. HTTPS

### Avec Caddy (votre cas)

Caddy obtient et renouvelle les certificats automatiquement. Le script écrit les blocs de site dans `/etc/caddy/conf.d/api-studio.caddy` :

```caddyfile
api-studio-api.miladev.site {
    reverse_proxy 127.0.0.1:8787 {
        flush_interval -1
        header_up X-Forwarded-Proto {scheme}
    }
}

api-studio.miladev.site {
    reverse_proxy 127.0.0.1:3002 {
        flush_interval -1
        header_up X-Forwarded-Proto {scheme}
    }
}
```

Si votre Caddyfile principal n’a pas encore d’import, ajoutez cette ligne puis rechargez Caddy :

```caddyfile
import /etc/caddy/conf.d/*.caddy
```

```bash
caddy validate --config /etc/caddy/Caddyfile
systemctl reload caddy
```

`flush_interval -1` est important pour que le flux SSE du monitoring fonctionne sans mise en tampon.

### Avec nginx

```bash
certbot --nginx -d api-studio.miladev.site -d api-studio-api.miladev.site
certbot renew --dry-run
```

Ouvrir uniquement les ports **80** et **443** dans le firewall (ex. `ufw allow 80,443/tcp && ufw enable`). Les ports `8787`, `8788`, `8789` et `3002` restent liés à `127.0.0.1` et ne doivent pas être exposés.

## 5. Vérification

```bash
systemctl status api-studio-control-api api-studio-rust api-studio-web
curl https://api-studio-api.miladev.site/health
curl -I https://api-studio.miladev.site
journalctl -u api-studio-control-api -f
```

Dans l'interface : se connecter avec l'admin généré, ouvrir un endpoint, choisir **Local**, **Rust** ou **Elixir** dans la barre du haut, puis **Test → Live**. L'en-tête `x-api-studio-runtime` confirme le runtime utilisé.

## 6. Sauvegardes

La base est un seul fichier :

```bash
cp /var/lib/api-studio/control-plane.sqlite /root/backups/control-plane-$(date +%F).sqlite
```

À automatiser avec cron, par exemple chaque nuit :

```cron
0 2 * * * cp /var/lib/api-studio/control-plane.sqlite /root/backups/control-plane-$(date +\%F).sqlite
```

Conservez aussi une copie de `/etc/api-studio.env` : sans ces secrets, les connexions chiffrées et les tokens JWT devenus invalides ne peuvent pas être restaurés.

## 7. Mise à jour

```bash
systemctl stop api-studio-control-api api-studio-rust api-studio-elixir api-studio-web
cd /opt/api-studio
unzip -oq /tmp/api-studio-0.1.1.zip -d /opt/api-studio
chown -R api-studio:api-studio /opt/api-studio
sudo -u api-studio pnpm install --frozen-lockfile
sudo -u api-studio cargo build --release --manifest-path runtimes/rust/Cargo.toml
sudo -u api-studio env NEXT_PUBLIC_CONTROL_PLANE_URL=https://api-studio-api.miladev.site pnpm --filter web build
systemctl start api-studio-control-api api-studio-rust api-studio-elixir api-studio-web
```

Ne relancez pas `deploy-vps.sh` sur une installation existante : il régénérerait les secrets et le mot de passe admin.

## 8. Dépannage

| Symptôme | Cause probable | Action |
|---|---|---|
| `502` sur l'API | runtime sélectionné injoignable | `systemctl status api-studio-rust` / `...elixir` |
| CORS bloqué dans le navigateur | `CORS_ORIGIN` incorrect | corriger `/etc/api-studio.env`, `systemctl restart api-studio-control-api` |
| Admin introuvable | seed non exécuté ou autre base | vérifier `DATABASE_PATH` dans `/etc/api-studio.env` |
| SSE monitoring coupé | proxy nginx qui bufferise | la config fournie contient `proxy_buffering off` |
| Elixir absent | `mix` non installé | installer Elixir puis `sudo bash scripts/enable-elixir.sh` |

## 9. Alternative Docker

Le dépôt conserve aussi `docker-compose.yml` et les Dockerfiles :

```bash
docker compose up --build -d
docker compose down
```

Mais la procédure ci-dessus est celle à utiliser pour un VPS sans Docker.
