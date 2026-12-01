# Installation manuelle (sans Docker)

Cette procédure installe API Studio à partir d'une archive ZIP, uniquement avec les outils locaux. Si vous préférez Docker, utilisez `docker compose up --build` à la place (voir README).

## 1. Prérequis

| Outil | Version minimale | Utilité |
|---|---|---|
| Node.js | 20+ | control-plane et interface web |
| pnpm | 10+ | gestion des dépendances JS |
| Rust / Cargo | stable | runtime Rust (recommandé) |
| Elixir + Erlang | Elixir 1.17+ (OTP 27+) | runtime Elixir (optionnel) |
| zip / unzip | — | lecture de l'archive |
| compilateur C (`cc`) | — | requis par certaines crates Rust (`quote`, `libc`) |

Sur macOS : `xcode-select --install`. Sur Debian/Ubuntu : `apt install build-essential`.

Vérifier :

```bash
node -v && pnpm -v && cargo --version && elixir -v
```

## 2. Décompresser l'archive

```bash
unzip api-studio-0.1.0.zip
cd api-studio
```

Pour régénérer vous-même l'archive depuis le dépôt :

```bash
bash scripts/package.sh
# -> dist/api-studio-0.1.0.zip
```

L'archive contient uniquement les sources : ni `node_modules`, ni artefacts compilés, ni base de données locale.

## 3. Installer

Le build du web est en **production** et lit `NEXT_PUBLIC_CONTROL_PLANE_URL` (l'URL publique de l'API, sinon `http://localhost:8787`).

```bash
NEXT_PUBLIC_CONTROL_PLANE_URL=https://api-studio-api.miladev.site bash scripts/install.sh
```

Si vous accédez au studio depuis une autre machine que le VPS, cette variable doit pointer vers l'URL publique de l'API (sinon le navigateur appellera `localhost:8787`, qui n'existe pas chez l'utilisateur).

Le script :
1. vérifie les prérequis ;
2. `pnpm install --frozen-lockfile` ;
3. `cargo build` pour le runtime Rust ;
4. `mix deps.get` + `mix compile` pour Elixir (si disponible) ;
5. `pnpm seed` : crée `data/control-plane.sqlite` avec le compte de démonstration.

 Pour conserver une base existante :

```bash
bash scripts/install.sh --no-seed
```

## 4. Démarrer

```bash
bash scripts/start.sh
```

Sortie attendue :

```
  control-api ready
  rust ready
  elixir ready
  web ready

Studio:      http://localhost:3002
Control API: http://localhost:8787
Rust:        http://localhost:8788
Elixir:      http://localhost:8789
```

Compte de démonstration : `seed@example.com` / `password123`.

Arrêter :

```bash
bash scripts/stop.sh
```

Les journaux sont dans `.logs/` et les PID dans `.pids/`.

## 5. Démarrage manuel (si vous préférez sans script)

Dans quatre terminaux, depuis la racine du projet :

```bash
# 1. control-plane
DATABASE_PATH=data/control-plane.sqlite PORT=8787 \
RUST_RUNTIME_URL=http://localhost:8788 \
ELIXIR_RUNTIME_URL=http://localhost:8789 \
pnpm --filter control-api start

# 2. runtime Rust
PORT=8788 CONTROL_PLANE_URL=http://localhost:8787 \
./runtimes/rust/target/debug/runtime-rust

# 3. runtime Elixir (optionnel)
cd runtimes/elixir && MIX_ENV=dev PORT=8789 \
CONTROL_PLANE_URL=http://localhost:8787 mix run --no-halt

# 4. interface web
PORT=3002 pnpm --filter web dev
```

Le port web est forcé à `3002` pour coïncider avec l'URL utilisée par le control-plane. Si vous changez ce port, mettez à jour `NEXT_PUBLIC_CONTROL_PLANE_URL` dans `apps/web/.env.local` (voir `apps/web/src/lib/client.ts`).

## 6. Vérifier l'installation

```bash
pnpm typecheck
pnpm test
cargo test --manifest-path runtimes/rust/Cargo.toml
(cd runtimes/elixir && mix test)
curl http://localhost:8787/health
curl http://localhost:8788/health
curl http://localhost:8789/health
```

Dans l'interface : connectez-vous, sélectionnez un endpoint, puis dans la barre du haut choisissez **Local**, **Rust** ou **Elixir**. Ouvrez **Test**, basculez sur **Live** et envoyez la requête : l'en-tête `x-api-studio-runtime` de la réponse indique le runtime réellement utilisé.

## 7. Notes

- Le stockage est **SQLite local** (`apps/control-api/data/control-plane.sqlite`, chemin relatif au package `control-api`). Sauvegardez ce fichier pour conserver vos données.
- Si un runtime sélectionné est injoignable, l'appel échoue avec `502` au lieu de basculer silencieusement en local.
- Le runtime Rust reçoit le plan complet en ligne sur `POST /execute` : une publication immédiate fonctionne sans redémarrage.
- Aucun service ne démarre automatiquement au reboot : relancez `bash scripts/start.sh`.
