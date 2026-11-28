# API Studio Constitution

## Core Principles

### I. Library-First

Le modèle, la validation, la compilation et l'exécution de référence vivent dans `packages/api-ir`, indépendamment de toute application. Chaque capacité est testable isolément avant d'être consommée par un service.

### II. Contrat Unique

Le plan compilé (`RuntimePlan`) est le seul contrat entre la conception et l'exécution. Les runtimes TypeScript et Rust consomment le même schéma JSON et doivent produire des résultats identiques pour les mêmes entrées.

### III. Test-First (NON-NEGOTIABLE)

Aucune fonctionnalité n'est considérée terminée sans un gate exécutable qui échoue avant l'implémentation et passe après. Interdiction de désactiver un test, d'abaisser un seuil ou d'utiliser `@ts-ignore` pour forcer un gate vert.

### IV. Intégration Bout en Bout

Les tests couvrent les parcours complets : composér → valider → compiler → publier → exécuter, avec des serveurs locaux et sans dépendance réseau externe.

### V. Simplicité et traçabilité

Pas d'authentification, de base de données externe ou d'exécution de code arbitraire dans ce boilerplate. Toute décision technique est consignée dans les documents directeurs (`docs/autopilot/`) et le journal d'exécution.

## Development Workflow

Chaque tâche possède un fichier `.autopilot/tasks/NNN-slug.md` avec un gate, une liste de fichiers autorisés et une liste d'actions interdites. Une tâche passe par builder → vérification (scope + gate tâche + gate dépôt) → revue indépendante → commit.

## Governance

Cette constitution est la source des principes de conception. Toute violation doit être justifiée dans `plan.md` (Complexity Tracking) et validée dans `docs/autopilot/`.

**Version**: 1.0.0 | **Ratified**: 2026-11-28 | **Last Amended**: 2026-11-28
