# Contract — RuntimePlan et runtime Rust

## Schéma JSON du plan

```json
{
  "id": "plan-uuid",
  "apiId": "api-uuid",
  "endpointId": "endpoint-uuid",
  "version": "1.0.0",
  "method": "POST",
  "path": "/hello",
  "steps": [
    {
      "id": "trigger",
      "type": "http-trigger",
      "config": { "method": "POST", "path": "/hello" },
      "next": "validate"
    },
    {
      "id": "validate",
      "type": "validate",
      "config": { "rules": [{ "field": "name", "required": true, "type": "string" }] },
      "next": "response"
    },
    {
      "id": "response",
      "type": "http-response",
      "config": { "status": 200, "bodyTemplate": "{{steps.validate.output}}" },
      "next": null
    }
  ],
  "datasets": {}
}
```

## Sémantique d'exécution

1. Le contexte initial contient `method`, `path`, `headers`, `body`, `params`, `steps` (vide) et `datasets`.
2. Les étapes sont exécutées dans l'ordre de `steps`, en suivant `next`.
3. Chaque étape produit une sortie stockée dans `steps[nodeId].output` ; les erreurs produisent `steps[nodeId].error`.
4. `validate` : règle non respectée → `422` et arrêt (sortie `invalid`).
5. `transform` : chaque entrée de `mapping` est évaluée avec la grammaire de templage sûre.
6. `database-query` : `find`/`findOne`/`insert` sur `datasets[table]`.
7. `http-request` : appel HTTP (timeout 5 s), erreur → sortie `error`.
8. `http-response` : produit la réponse finale (`status`, `headers`, `body`).

## Contrat HTTP du runtime

| Méthode | Chemin | Réponse |
|---|---|---|
| GET | `/health` | `200 { ok: true, plans: number }` |
| ANY | `/r/{*path}` | exécute le plan chargé dont `method` et `path` correspondent ; sinon `404` |
| GET | `/events` | `200 text/event-stream` — événements d'exécution |

Le runtime charge les plans soit depuis un fichier (`--plan <file>`), soit depuis le control-plane (`RUNTIME_PLANS_URL`). Il ne modifie jamais le plan source.
