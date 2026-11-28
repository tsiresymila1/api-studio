# Contract — Control Plane HTTP API

Base URL par défaut : `http://localhost:8787`. Format JSON, sauf `/events` (SSE).

| Méthode | Chemin | Corps | Réponse |
|---|---|---|---|
| GET | `/health` | — | `200 { ok: true }` |
| GET | `/apis` | — | `200 ApiDefinition[]` |
| POST | `/apis` | `ApiDefinition` | `201 ApiDefinition` |
| GET | `/apis/:id` | — | `200 ApiDefinition` ou `404` |
| PUT | `/apis/:id` | `ApiDefinition` | `200 ApiDefinition` ou `404` |
| DELETE | `/apis/:id` | — | `204` ou `404` |
| POST | `/apis/:id/validate` | — | `200 { issues: ValidationIssue[] }` |
| POST | `/apis/:id/compile` | — | `200 { plan: RuntimePlan, issues: [] }` ou `422 { issues }` |
| POST | `/apis/:id/publish` | — | `200 { version, plan }` ou `422 { issues }` |
| POST | `/apis/:id/execute` | `{ endpointId?, method?, path?, headers?, body? }` | `200 { status, headers, body, steps, events }` ou `422` |
| GET | `/runtime/plans/:id` | — | `200 RuntimePlan` ou `404` |
| GET | `/events` | — | `200 text/event-stream` (`data: {"id","type","apiId","status?","at"}`) |

Règles : un identifiant inconnu donne `404` ; une définition invalide donne `422` avec la liste des `ValidationIssue` ; toutes les réponses d'erreur ont la forme `{ error: string, issues?: ValidationIssue[] }`.

Voir [runtime-plan.md](runtime-plan.md) pour le schéma du plan compilé.
