# API-IR — Modèle canonique

API-IR est la représentation intermédiaire versionnée de toute API définie dans API Studio. Elle est indépendante de tout runtime et de toute UI.

## Responsabilités

- Métadonnées de l'API, version, références d'environnement.
- Endpoints : méthode, chemin, paramètres, schémas de requête et de réponse, authentification, erreurs.
- Workflow : nœuds, connexions, configurations, gestion d'erreurs.
- Paramètres de l'API et politiques de sécurité.

## Exigences

- Schéma versionné avec stratégie de compatibilité ascendante et migrations.
- Identifiants stables.
- Validation stricte avant publication.
- Sérialisation JSON déterministe.
- Snapshots publiés immuables.
- Aucune donnée de layout du canvas dans la partie exécutable.

## Structure actuelle (à étendre selon les phases)

```ts
interface ApiDefinition {
  id: string;
  name: string;
  version: string;
  basePath: string;
  endpoints: EndpointDefinition[];
}
interface EndpointDefinition {
  id: string;
  name: string;
  method: HttpMethod;
  path: string;
  workflow: WorkflowDefinition;
}
```

Les extensions prévues par FULL_GOAL.md (schémas de requête/réponse, politiques, environnements, erreurs) seront ajoutées de façon rétrocompatible dans `packages/api-ir`.

## Compilation

`compileWorkflow` transforme un workflow valide en `RuntimePlan` : ordre topologique, pointeurs `next`, jeux de données embarqués. Ce plan est le contrat consommé par les runtimes Rust et Elixir.
