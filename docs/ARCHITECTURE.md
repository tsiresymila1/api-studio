# Architecture — API Studio

Source de vérité produit : [FULL_GOAL.md](../FULL_GOAL.md). Ce document décrit l'architecture technique et les frontières de responsabilité.

## Principes directeurs

- **API-IR est la source unique de vérité** : éditeur, validateur, générateurs OpenAPI/SDK et runtimes consomment le même modèle versionné. Les métadonnées visuelles (positions du canvas) n'influencent jamais l'exécution.
- **Séparation des préoccupations** : workflow engine pur, passerelle HTTP, control-plane, générateurs et runtimes sont des modules indépendants.
- **Contrat de nœud stable** : un plugin de nœud fournit type, version, schéma de configuration, ports, règles de validation et contrat d'exécution sans modifier le cœur de l'éditeur.
- **Exécution sûre** : pas d'exécution de code arbitraire ; les expressions sont interprétées dans un sous-ensemble borné.
- **Équivalence des runtimes** : Rust et Elixir exécutent les mêmes fixtures de conformité.

## Couches

```
apps/web                 interface Next.js/React/TypeScript (canvas React Flow, panneaux, portail)
apps/control-api         API REST TypeScript : authentification, workspaces, projets, API-IR,
                         validation, publication, environnements, consommateurs, observabilité
packages/api-ir          modèle canonique versionné, sérialisation JSON, validation, migrations
packages/workflow-core   moteur de graphe agnostique du transport (exécution, branches, erreurs)
packages/node-contracts  registre des types de nœuds et contrats d'exécution
packages/openapi-generator  génération OpenAPI depuis API-IR
packages/sdk-generator      génération de SDK reproductibles
packages/runtime-conformance fixtures partagées Rust/Elixir
runtimes/rust            passerelle HTTP + interpréteur de workflow (axum)
runtimes/elixir          runtime OTP concurrent + supervision + télémétrie
docs/                    documentation durable
tasks/phase-*/           spécifications de tâches par phase
```

## Flux de données

1. L'utilisateur conçoit une API dans `apps/web` : métadonnées, endpoints, schémas, workflow.
2. Le control-plane valide l'API-IR, gère les brouillons, les versions immuables et les environnements.
3. La publication produit un snapshot JSON immuable, chargé par les runtimes.
4. La passerelle résout la route, la version active, le consommateur et les politiques, puis dispatch vers le runtime.
5. Le runtime exécute le workflow, émet traces/logs/métriques et renvoie la réponse.

## État d'avancement

Voir [ROADMAP.md](ROADMAP.md) : les phases 0 à 3 sont en cours ; les modules manquants sont créés incrémentalement sans casser les parties déjà livrées.
