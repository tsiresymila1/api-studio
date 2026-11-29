# Processus métier — API Studio

Résumé opérationnel des dix processus décrits dans [FULL_GOAL.md](../FULL_GOAL.md) §10. Chaque processus doit être couvert par un test de bout en bout dans `packages/runtime-conformance` ou par un test d'intégration du control-plane.

1. **Créer un projet** — workspace → projet → environnements par défaut → tableau de bord.
2. **Créer une API** — métadonnées → brouillon API-IR → endpoints → sauvegarde.
3. **Concevoir un endpoint** — méthode/chemin → paramètres → schémas → sécurité → workflow → validation.
4. **Construire un workflow** — ajout/configuration/connexion de nœuds → validation des connexions → mise à jour API-IR.
5. **Tester un endpoint** — requête de test → exécution du brouillon → statut/headers/body + trace + erreurs par nœud.
6. **Publier une API** — validation complète → rapport → environnement cible → snapshot immuable → health check → activation → audit. Un échec ne remplace jamais la version active.
7. **Exécuter une requête** — gateway → requestId → route/version → limites/auth → validation → workflow → réponse → logs/métriques/trace.
8. **Rollback** — historique des versions → sélection → confirmation → réactivation → health check → audit.
9. **Onboarding consommateur** — documentation → inscription → application → clé affichée une seule fois → usage → révocation/rotation.
10. **Promotion d'environnement** — dev → staging → production, avec validations, smoke tests et audit.

Cycle de vie : Draft → Validate → Test → Publish → Monitor → Deprecate → Retire.
