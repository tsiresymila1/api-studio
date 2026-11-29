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

```bash
pnpm install
pnpm seed                  # crée seed@example.com / password123, un workspace, un projet et l'API demo
pnpm dev                   # éditeur sur http://localhost:3000
pnpm dev:control-api       # control-plane sur http://localhost:8787
cargo run --manifest-path runtimes/rust/Cargo.toml -- --port 8788
```

Le runtime Rust peut charger les plans depuis le control-plane (`CONTROL_PLANE_URL`) ou depuis un fichier (`--plan <chemin>`). Le service Elixir écoute sur 8789.

`docker compose up --build` démarre l'ensemble (PostgreSQL, control-plane, web et les deux runtimes). Le stockage applicatif utilise actuellement SQLite en local ; PostgreSQL est prévu pour la production.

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
