# API Studio

Plateforme visuelle de développement d'API : concevoir, tester, publier, exposer, documenter et superviser des API depuis un seul environnement. Le cahier des charges complet est dans [FULL_GOAL.md](FULL_GOAL.md).

## État d'avancement

| Module | Emplacement | État |
|---|---|---|
| API-IR (registre, validation, compilation, exécution TS) | `packages/api-ir` | livré |
| Moteur + contrats de nœuds, fixtures de conformité | `packages/runtime-conformance` | livré (fixtures) |
| Générateurs OpenAPI et SDK (TS, Python, PHP, Dart) | `packages/openapi-generator`, `packages/sdk-generator` | livrés |
| Contrat de nœuds extensible et moteur de workflow | `packages/node-contracts`, `packages/workflow-core` | livrés |
| Intégrations (variables chiffrées, OAuth, HTTP, base, Redis, RabbitMQ) | `apps/control-api`, section Access | livrées |
| Control-plane (auth, workspaces, projets, environnements, API, versions, audit) | `apps/control-api` | livré |
| Éditeur visuel (Next.js + React Flow) | `apps/web` | en cours |
| Runtime HTTP Rust | `runtimes/rust` | livré |
| Runtime Elixir / OTP | `runtimes/elixir` | en cours |
| Observabilité (dashboard), documentation interactive/portail consommateur | — | roadmap phases 7-8 |

Détails : [docs/ROADMAP.md](docs/ROADMAP.md), [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Démarrage local

Deux options, au choix.

### Sans Docker (recommandé pour un zip)

```bash
bash scripts/install.sh     # dépendances, builds, seed SQLite
bash scripts/start.sh       # lance les 4 services et attend les health checks
bash scripts/stop.sh        # arrête les services
```

Procédure complète, prérequis et démarrage manuel : [docs/INSTALL.md](docs/INSTALL.md). Déploiement VPS : [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md).

Pour distribuer le projet :

```bash
bash scripts/package.sh     # -> dist/api-studio-0.1.0.zip
```

Le ZIP ne contient que les sources. L'éditeur écoute sur `http://localhost:3002`, le control-plane sur `8787`, le runtime Rust sur `8788` et le runtime Elixir sur `8789` (optionnel). Le stockage applicatif est SQLite local.

### Avec Docker

```bash
docker compose up --build
docker compose down
```

Le compose démarre PostgreSQL, le control-plane, l'éditeur (`http://localhost:3002`) et les deux runtimes. Le control-plane utilise SQLite local pour l'instant ; PostgreSQL est prévu pour la production.

## Tests

```bash
pnpm test
pnpm --filter web typecheck && pnpm --filter web build
cargo test --manifest-path runtimes/rust/Cargo.toml
cd runtimes/elixir && mix test
```

Les tests n'utilisent aucun service externe. Les deux runtimes partagent les fixtures de `packages/runtime-conformance`.

## Parcours MVP

1. Se connecter (ou `pnpm seed` pour le compte de démonstration).
2. Sélectionner un workspace et un projet.
3. Créer une API et un endpoint (méthode, chemin, schémas).
4. Construire le workflow visuel avec les nœuds du registre.
5. Tester l'endpoint : statut, en-têtes, corps et trace par nœud.
6. Publier une version immuable dans un environnement.
7. Appeler l'endpoint publié via le runtime Rust.
8. Consulter les événements, les versions et la documentation OpenAPI.

## Limites connues

- Le stockage est SQLite local (migration PostgreSQL à faire pour la production).
- Les tokens d'API sont conservés côté navigateur (`localStorage`) pour la démo ; une session httpOnly est prévue.
- Les environnements sont stockés sous forme JSON, pas encore chiffrés au repos.
- Le générateur de SDK ne développe pas les `$ref` ni les modèles typés.
- Le catalogue de nœuds couvre les opérations coeur ; les connecteurs avancés et le marketplace sont des non-objectifs MVP.
