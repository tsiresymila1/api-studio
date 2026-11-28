# requirements

> Owns: product behaviour, user-visible requirements, API contracts, security/data rules, roles, permissions, external contracts, and the project's hard constraints (never-do).

## What the product must do

API Studio doit passer d'un éditeur visuel factice à une plateforme complète : concevoir un workflow d'API sur un canvas, configurer chaque nœud, valider le graphe, compiler l'IR en plan exécutable, publier la définition et exécuter réellement les endpoints via un runtime HTTP. Un service temps réel (Elixir) expose les événements de publication/exécution.

## User-visible behaviour

- Canvas React Flow : palette de nœuds typée (HTTP Trigger, Validate, Transform, Database Query, HTTP Request, HTTP Response), ajout par clic/drag, connexion des handles, suppression, déplacement persistant.
- Panneau de configuration contextuel par type de nœud (champs typés, valeurs par défaut, erreurs affichées).
- Validation en direct : ports compatibles, nœud déclencheur et réponse obligatoires, cycles, nœuds inatteignables, configuration invalide.
- Sauvegarde du workflow (draft) et publication (version compilée immuable) via le control-plane.
- « Test API » : éditeur de requête (méthode/chemin/body/headers), exécution réelle et affichage de la réponse + des événements.
- Endpoint public servi par le runtime Rust à partir du plan publié.

## API contracts

Control-plane (Hono, port 8787) :
- `GET /health` → `{ ok: true }`
- `GET /apis`, `POST /apis`, `GET /apis/:id`, `PUT /apis/:id`, `DELETE /apis/:id`
- `POST /apis/:id/validate` → `{ issues: ValidationIssue[] }`
- `POST /apis/:id/compile` → `{ plan: RuntimePlan, issues: ValidationIssue[] }`
- `POST /apis/:id/publish` → `{ version: string, plan: RuntimePlan }`
- `POST /apis/:id/execute` → `{ status, headers, body, events }` (exécution locale, ou proxy vers `RUNTIME_URL` si défini)
- `GET /events` → flux SSE des événements (publish/execute)
- `GET /runtime/plans/:id` → plan publié (consommé par le runtime Rust / Elixir)

`RuntimePlan` (JSON, propriété de `api-ir`) : `{ id, apiId, version, method, path, steps: RuntimeStep[], datasets: Record<string, unknown[]> }`. Chaque `RuntimeStep` : `{ id, type, config, next: string | null }`.

Runtime Rust (axum, port 8788) : `GET /health`, `ANY /r/{*path}` exécute le plan chargé depuis `--plan <file>` ou `RUNTIME_PLANS_URL`, et `GET /events` relaie les événements d'exécution.

## Security / data rules · roles · permissions

- Pas d'authentification dans cette passe (boilerplate local) : toutes les routes sont ouvertes, documentées comme telles.
- Aucun secret, clé ou jeton n'est écrit dans le dépôt ; `.env` reste ignoré.
- Le runtime n'exécute que des plans compilés (jamais du code arbitraire) ; les expressions de template sont limitées à un sous-ensemble sûr (chemins `{{body.x}}`, `{{steps.id.output.x}}`, littéraux).
- Les événements SSE ne contiennent jamais de corps de requête sensible (uniquement id, type, horodatage, statut).

## Constraints (never do)

- Ne pas casser la compatibilité du package `api-ir` avec le studio (types partagés).
- Ne pas ajouter de runtime TypeScript dupliqué dans le studio : l'exécution passe par `api-ir` (executor de référence) ou le runtime Rust.
- Ne pas utiliser de captures réseau externes dans les tests (serveurs locaux uniquement).
- Ne pas désactiver de test, baisser un seuil ou utiliser `@ts-ignore` pour forcer un gate vert.
- Ne pas committer `node_modules`, `.next`, `target/`, `_build/`, `data/` ni `.autopilot/`.
