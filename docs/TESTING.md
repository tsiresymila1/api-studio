# Stratégie de tests — API Studio

## Niveaux

- **Unitaires** : `api-ir` (validation, compilation, exécution), `workflow-core`, générateurs, contrats de nœuds.
- **Intégration** : control-plane (CRUD, publication par environnement, permissions, audit), serveurs locaux uniquement.
- **Conformité des runtimes** : fixtures partagées dans `packages/runtime-conformance` ; Rust et Elixir doivent produire le même statut, les mêmes headers et le même corps pour chaque fixture.
- **Bout en bout** : les dix processus de [PROCESSES.md](PROCESSES.md), depuis l'UI jusqu'au runtime.

## Règles

- Aucun test ne dépend d'un service externe ou du réseau public.
- Aucun test n'est désactivé ni affaibli pour masquer un échec.
- Chaque fonctionnalité livre des cas de succès **et** d'échec.
- Un snapshot publié ne peut pas être modifié par un test.
- Les secrets de test sont des valeurs fictives générées à l'exécution.

## Commandes

```bash
pnpm -r test
pnpm -r typecheck
cargo test --manifest-path runtimes/rust/Cargo.toml
cd runtimes/elixir && mix test
```
