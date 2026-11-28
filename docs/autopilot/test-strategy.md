# test strategy

> Owns: coverage classes, risk scenarios, expected checks, verification gaps.

## What must be tested

- `api-ir` : registre (chaque type a ports + schéma + defaults), validation (doublons, arêtes orphelines, ports invalides, cycle, trigger/response manquants, config invalide), compilateur (ordre topologique, `next`, nœuds inatteignables rejetés, plan déterministe), executor (chaque type de nœud, erreurs, templates, dataset).
- Control-plane : CRUD persistant (redémarrage du store), validate/compile/publish, exécution d'un workflow complet via l'executor, SSE event shape, gestion des 404/400.
- Runtime Rust : décodage du plan, exécution de chaque type de nœud, erreurs de validation, serveur axum (health + endpoint publié), réponse JSON exacte.
- Studio : conversion graphe ↔ IR, rendu du panneau de configuration, typecheck et build Next.js.
- Elixir : parsing des événements, diffusion SSE, tests `mix test`.

## Risk scenarios

- Graphe cyclique ou avec nœud inatteignable → compilation refusée sans plan partiel.
- Configuration incomplète (ex. URL HTTP Request absente) → erreur avant publication.
- Deux nœuds avec le même id / arête vers un port inexistant → erreurs explicites.
- Exécution avec body malformed → réponse 400 ou erreur structurée, pas de crash.
- Plan publié modifié en base → le runtime ne doit jamais exécuter un brouillon.
- Les deux runtimes (TS et Rust) doivent produire la même réponse pour le même plan (fixture partagée).

## Expected gates per task class

- node library (`api-ir`, control-plane) : `pnpm --filter <pkg> test` (Node test runner + TypeScript natif) et typecheck.
- studio : `pnpm --filter studio typecheck && pnpm --filter studio build`.
- rust : `cargo test` (unit + integration avec serveur local) et `cargo build`.
- elixir : `mix test`.
- gate global : `pnpm -r test`, `pnpm -r build`, `cargo test --manifest-path services/runtime-rust/Cargo.toml`, `mix test`.
