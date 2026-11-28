# Quickstart — validation de bout en bout

## Prérequis

Node 26+, pnpm 10+, Rust 1.100+, Elixir/OTP 29+, curl.

## Installation et tests

```bash
pnpm install
pnpm -r test
pnpm -r typecheck
cargo test --manifest-path services/runtime-rust/Cargo.toml
mix test --cd services/realtime
```

## Parcours de validation

1. Démarrer le control-plane : `pnpm --filter control-plane dev` (port 8787).
2. Vérifier la santé : `curl -fsS http://localhost:8787/health` → `{"ok":true}`.
3. Créer et publier l'API de démonstration : `pnpm --filter control-plane seed` (script de seed fourni avec les tâches).
4. Tester l'exécution locale : `curl -sS -X POST http://localhost:8787/apis/demo/execute -H 'content-type: application/json' -d '{"endpointId":"hello","body":{"name":"Ada"}}'`.
5. Démarrer le runtime Rust : `cargo run --manifest-path services/runtime-rust/Cargo.toml -- --plan fixtures/hello-plan.json` (port 8788).
6. Appeler l'endpoint public : `curl -sS -X POST http://localhost:8788/r/hello -H 'content-type: application/json' -d '{"name":"Ada"}'` — la réponse doit être identique à l'étape 4.
7. S'abonner aux événements : `curl -N http://localhost:8787/events` puis relancer une exécution ; deux événements (`published`, `executed`) doivent apparaître.
8. Démarrer l'éditeur : `pnpm --filter studio dev` (port 3000) ; ajouter un nœud, le configurer, sauvegarder, publier et lancer un test depuis l'UI.
9. Démarrer le service Elixir : `mix run --no-halt --cd services/realtime` ; `curl -N http://localhost:8789/events` doit relayer les événements du control-plane.

## Résultat attendu

Tous les gates ci-dessus passent ; l'API de démonstration répond de façon identique via le test interne et l'endpoint public ; les événements sont visibles dans les deux flux SSE.
