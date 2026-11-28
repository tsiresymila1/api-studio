# Research — API Studio plateforme complète

## Stockage : SQLite intégré plutôt qu'un serveur PostgreSQL

- **Decision**: utiliser `node:sqlite` (`DatabaseSync`) avec un fichier local `data/control-plane.sqlite`, configurable par `DATABASE_PATH`.
- **Rationale**: le README suggère PostgreSQL « for example » ; un moteur intégré garantit des gates reproductibles sans service externe et permet la persistance réelle entre redémarrages.
- **Alternatives considered**: PostgreSQL + Docker (nécessite un service externe et des tests non reproductibles en CI locale) ; stockage JSON pur (pas de requêtes transactionnelles ni d'index).

## Exécution de référence : TypeScript dans api-ir

- **Decision**: l'executor TypeScript vit dans `api-ir` et sert au control-plane (`/execute`) et aux tests de contrat.
- **Rationale**: un seul contrat JSON (`RuntimePlan`) partagé avec le runtime Rust ; les tests comparent les deux implémentations sur la même fixture.
- **Alternatives considered**: exécution uniquement dans le studio (impossible à tester côté serveur) ; appel obligatoire au runtime Rust (rend le control-plane dépendant d'un service externe et les tests lents).

## Expressions de transformation : sous-ensemble sûr

- **Decision**: grammaire de templage `{{body.x}}`, `{{params.y}}`, `{{steps.id.output.z}}`, `{{dataset.table[0].field}}` et littéraux ; aucun JavaScript arbitraire.
- **Rationale**: exécutable de façon identique en TypeScript et Rust, sans sandbox à maintenir.
- **Alternatives considered**: eval JS (risque de sécurité et divergence entre runtimes) ; expressions JSONLogic (dépendance supplémentaire et syntaxe moins lisible).

## Nœud Database Query

- **Decision**: opérations `find` / `findOne` / `insert` sur des datasets JSON embarqués dans le plan.
- **Rationale**: comportement déterministe et identique dans les deux runtimes ; suffisant pour une plateforme de démonstration.
- **Alternatives considered**: SQL arbitraire avec moteurs locaux distincts (divergence de dialectes et de résultats) ; appel à une base externe (dépendance de test).

## Temps réel : Elixir autonome

- **Decision**: service OTP séparé qui consomme le flux SSE du control-plane et le relaye à ses propres abonnés.
- **Rationale**: conforme à la note du README (« add Elixir later for realtime/event-driven workloads ») et isolé du chemin critique de l'exécution.
- **Alternatives considered**: WebSocket dans le control-plane (mélange les responsabilités) ; message bus externe (service additionnel non nécessaire pour un boilerplate).

## Vérification

- **Decision**: gates par paquet (`node --test`, `cargo test`, `mix test`) + gate global séquentiel.
- **Rationale**: chaque tâche prouve sa propre complétude ; la revue indépendante juge la qualité au-dessus du gate.
- **Alternatives considered**: tests E2E navigateur seuls (non reproductibles en headless et trop lents par tâche).
