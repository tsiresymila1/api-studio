# backlog

> Owns: sequencing, exact implementation tasks, per-task mechanics, remaining gaps, future task intent.

## Milestones / sequencing

Ordre imposé par les dépendances : socle IR → validation + compilateur + executor → control-plane → runtime Rust → studio → temps réel Elixir → intégration finale et documentation.

## Tasks (autopilot derives its queue from this)

| id | titre | dépend | gate (résumé) |
|---|---|---|---|
| p0-010 | Socle IR : registre typé, schémas, ports, sérialisation | — | tests api-ir |
| p0-020 | Validation avancée (ports, cycle, nœuds requis, config) | p0-010 | tests api-ir |
| p0-030 | Compilateur IR → RuntimePlan | p0-020 | tests api-ir |
| p0-040 | Executor de référence TypeScript | p0-030 | tests api-ir |
| p1-010 | Control-plane Hono + persistance SQLite + CRUD | p0-010 | tests control-plane (serveur local) |
| p1-020 | Routes validate/compile/publish/execute + SSE | p0-040, p1-010 | tests control-plane bout en bout |
| p2-010 | Runtime Rust : types du plan + exécution des nœuds | p0-030 | `cargo test` |
| p2-020 | Runtime Rust : serveur axum + chargement plan + smoke HTTP | p2-010 | `cargo test` + smoke |
| p3-010 | Studio : registre, conversion IR, panneau de config | p0-010 | typecheck + build studio |
| p3-020 | Studio : client control-plane, validation, test runner, publish | p1-020, p3-010 | typecheck + build studio |
| p4-010 | Service temps réel Elixir (SSE) | p1-020 | `mix test` |
| p5-010 | Intégration finale, README, vérification globale | p2-020, p3-020, p4-010 | gate global (tous les packages) |

Chaque tâche possède un fichier `.autopilot/tasks/NNN-slug.md` avec `gate`, `Allowed Files`, `NEVER` et `Done when`.

## Known gaps

- L'authentification et les rôles sont volontairement absents (hors périmètre boilerplate).
- Postgres n'est pas utilisé : SQLite local garantit des gates exécutables sans service externe ; `DATABASE_PATH` permet la migration.
- Les expressions de template sont un sous-ensemble déclaratif (pas de JavaScript arbitraire).
- Le nœud « Database Query » opère sur des datasets JSON embarqués dans le plan (pas de SQL arbitraire) pour garder les deux runtimes déterministes et testables.
