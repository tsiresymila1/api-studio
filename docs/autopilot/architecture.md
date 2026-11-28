# architecture

> Owns: stable module layout, runtime ownership, provider wiring, service boundaries, data-flow shape, top-level file/folder responsibility.

## Module layout

```text
packages/api-ir/        types IR, registre typé des nœuds (schémas zod + ports + métadonnées UI),
                        validation (ports, cycle, nœuds requis, config), compilateur IR→RuntimePlan,
                        executor de référence TypeScript (utilisé par le control-plane et les tests)
apps/studio/            Next.js App Router : canvas React Flow, palette issue du registre,
                        panneau de configuration dynamique, client HTTP vers le control-plane
apps/control-plane/     API Hono + persistance SQLite (node:sqlite Intl.DatabaseSync),
                        routes CRUD/validate/compile/publish/execute + SSE /events
services/runtime-rust/  binaire axum : charge un RuntimePlan (fichier ou URL), sert les endpoints,
                        exécute les six types de nœuds, relaie les événements
services/realtime/      application Elixir/OTP : consomme /events du control-plane et diffuse
                        un flux SSE temps réel (temps réel / événementiel)
docs/autopilot/         quad documentaire (source de vérité autonome)
```

## Boundaries (what may import what)

- `api-ir` n'importe aucun service applicatif ; c'est le seul propriétaire du modèle IR, du schéma `RuntimePlan` et de la sémantique d'exécution de référence.
- `apps/studio` importe `api-ir` (types + registre) et appelle le control-plane via HTTP uniquement.
- `apps/control-plane` importe `api-ir` (validation, compilation, exécution) et expose le plan publié aux services externes via HTTP.
- `services/runtime-rust` ne dépend pas de Node : il consomme le JSON du plan et reproduit la sémantique documentée dans `api-ir`.
- `services/realtime` ne dépend que du flux HTTP `/events` du control-plane.
- Aucun service n'écrit dans les fichiers d'un autre service.

## Provider / service wiring

- Données : SQLite local `data/control-plane.sqlite` via `node:sqlite` (aucun serveur Postgres requis pour dev/tests). `DATABASE_PATH` permet de déplacer le fichier.
- Studio → control-plane : `NEXT_PUBLIC_CONTROL_PLANE_URL` (défaut `http://localhost:8787`).
- Rust → control-plane : `RUNTIME_PLANS_URL` (défaut `http://localhost:8787`), option `--plan <file>` pour un plan local (tests/CI).
- Elixir → control-plane : `CONTROL_PLANE_URL` (défaut `http://localhost:8787`).
- Test runner : le control-plane utilise l'executor TS de `api-ir` ; si `RUNTIME_URL` est défini, il proxy vers le runtime Rust.

## Data flow

1. L'utilisateur compose le graphe dans le studio ; chaque nœud React Flow porte `{ irType, config }` et ses positions.
2. Le studio convertit le graphe en `WorkflowDefinition` (IR), appelle `validate` puis sauvegarde via `PUT /apis/:id`.
3. La publication appelle `compile` : tri topologique depuis le trigger → `RuntimePlan` avec `steps[].next`, puis stockage comme version publiée.
4. Le control-plane émet un événement `published` (SSE).
5. Le runtime Rust charge le plan publié, expose `METHOD /r/<path>`, exécute les nœuds en chaîne (validate → transform → database → http-request → response) et émet un événement `executed`.
6. Le service Elixir relaie les événements en SSE pour les clients temps réel.
