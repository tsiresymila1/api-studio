# Objectif complet — API Studio

Transformer le boilerplate en plateforme de création d'API visuelle complète et fonctionnelle.

## Fonctionnalités à livrer

1. **Noyau IR typé** (`packages/api-ir`) : types du workflow, registre des six nœuds, validation (ports, cycle, nœuds requis, configuration), compilateur `RuntimePlan` déterministe, executor TypeScript de référence.
2. **Control-plane** (`apps/control-plane`) : API Hono, persistance locale (SQLite via `node:sqlite`), CRUD des API, validation/compilation/publication, exécution d'une requête de test, flux d'événements SSE.
3. **Exécution réelle** : endpoint public servi par un runtime HTTP Rust (axum) à partir du plan publié ; réponses identiques à l'exécuteur de référence.
4. **Éditeur visuel** (`apps/studio`) : palette typée issue du registre, connexion des nœuds, panneau de configuration dynamique, validation affichée, sauvegarde/publication et runner de test connectés au control-plane.
5. **Temps réel** (`services/realtime`) : service Elixir/OTP relayant les événements de publication et d'exécution en SSE.
6. **Intégration** : documentation README à jour, script de démonstration et vérification globale (tous les tests et builds).

## Contraintes

- Aucun service externe requis pour les tests (serveurs locaux uniquement).
- Pas d'exécution de code arbitraire : expressions de template limitées à un sous-ensemble sûr.
- Pas de secret commité ; pas de test désactivé ni de seuil baissé.
- Le plan compilé est le contrat unique entre l'éditeur et les runtimes.
