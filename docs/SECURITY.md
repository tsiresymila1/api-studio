# Sécurité — API Studio

Règles impératives de [FULL_GOAL.md](../FULL_GOAL.md) §15 et §9.

- Authentification des utilisateurs et des consommateurs ; permissions appliquées côté serveur pour chaque rôle (Owner, Admin, Developer, API Consumer, Viewer).
- Les clés d'API sont stockées sous forme de hachage ; la valeur originale n'est affichée qu'une fois. Révocation et rotation supportées.
- Secrets chiffrés au repos, jamais renvoyés au frontend après stockage, jamais exposés dans les logs ou traces.
- Isolation stricte entre workspaces : aucune donnée d'un workspace ne peut être lue depuis un autre.
- Rate limiting, audit des actions sensibles (publication, rollback, promotion, rotation de clé).
- Le runtime refuse l'exécution de code arbitraire ; les expressions sont limitées à un sous-ensemble sûr et les opérations de base de données sont contraintes par le plan compilé.
- Les erreurs destinées aux consommateurs ne révèlent ni stack trace ni secret ; format d'erreur cohérent avec `traceId`.
- Les valeurs sensibles sont masquées dans les traces et métriques.

## État actuel

Le control-plane local en cours d'implémentation ne dispose pas encore de ces mécanismes ; ils sont planifiés dans la phase 0 (fondation) et la phase 3 (control-plane) du roadmap.
