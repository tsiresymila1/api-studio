# Data Model — API Studio plateforme complète

## ApiDefinition (entité racine)

| Champ | Type | Règle |
|---|---|---|
| `id` | string | généré (UUID court), unique |
| `name` | string | non vide |
| `version` | string | `MAJOR.MINOR.PATCH`, incrémenté à la publication |
| `basePath` | string | commence par `/`, sans espace |
| `endpoints` | EndpointDefinition[] | au moins un endpoint |

## EndpointDefinition

| Champ | Type | Règle |
|---|---|---|
| `id` | string | unique dans l'API |
| `name` | string | non vide |
| `method` | `GET\|POST\|PUT\|PATCH\|DELETE` | énuméré |
| `path` | string | commence par `/` |
| `workflow` | WorkflowDefinition | voir ci-dessous |

## WorkflowDefinition

- `nodes: WorkflowNode[]` — identifiants uniques ; chaque nœud a `type`, `position`, `config`.
- `edges: WorkflowEdge[]` — `source` et `target` existent ; `sourceHandle`/`targetHandle` valides pour les ports du type.
- Règles : exactement un `http-trigger` et au moins un `http-response` ; aucun cycle ; tous les nœuds atteignables depuis le trigger ; configuration validée par le schéma du registre.

## WorkflowNodeType et configuration

| Type | Ports | Configuration obligatoire |
|---|---|---|
| `http-trigger` | sortie `next` | `method`, `path` |
| `validate` | entrée `in`, sorties `next`/`invalid` | `rules: [{ field, required?, type?, minLength?, pattern? }]` |
| `transform` | entrée `in`, sortie `next` | `mapping: Record<string, template>` |
| `database-query` | entrée `in`, sorties `next`/`empty` | `table`, `operation`, `filter?`, `data?` |
| `http-request` | entrée `in`, sorties `next`/`error` | `method`, `url`, `headers?`, `bodyTemplate?` |
| `http-response` | entrée `in` | `status`, `bodyTemplate` |

## RuntimePlan (entité compilée, immuable)

| Champ | Type | Règle |
|---|---|---|
| `id` | string | identifiant du plan |
| `apiId` | string | API d'origine |
| `endpointId` | string | endpoint d'origine |
| `version` | string | copiée de l'API au moment de la publication |
| `method`, `path` | string | contrainte de routage |
| `steps` | RuntimeStep[] | ordre topologique ; `next` pointe vers l'étape suivante ou `null` |
| `datasets` | `Record<string, unknown[]>` | jeux de données des nœuds `database-query` |

Transitions : `draft` → `validated` → `compiled` → `published`. Une publication crée une nouvelle version ; le brouillon reste modifiable.

## Events (entité de flux)

`{ id, type: "published"|"executed", apiId, status?, at }` — aucun corps de requête ni donnée sensible.
