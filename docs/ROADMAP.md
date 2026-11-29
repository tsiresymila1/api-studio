# Roadmap — API Studio

Reprise du roadmap de [FULL_GOAL.md](../FULL_GOAL.md) §22, avec l'état courant.

| Phase | Contenu | État |
|---|---|---|
| 0 — Foundation | monorepo, Docker Compose, PostgreSQL, authentification, workspaces, projets, CI | en cours (structure à aligner) |
| 1 — API-IR | schéma, validation, modèle de graphe, versioning, migrations, fixtures | livré partiellement (registre, validation, compilateur, executor) |
| 2 — Visual Editor | arbre d'API, éditeur d'endpoint, canvas, panneau de config, connexions, autosave, undo/redo | à faire |
| 3 — Control Plane | CRUD API/endpoint, brouillons, environnements, permissions | en cours |
| 4 — Runtime Rust | gateway, loader, interpréteur, nœuds coeurs, tests de conformité | en cours |
| 5 — Runtime Elixir | OTP, supervision, exécution, nœuds coeurs, télémétrie, conformité | à faire |
| 6 — Testing & Publishing | runner, rapports, versions immuables, publication, rollback, promotion | partiel (publication de base) |
| 7 — Docs & Portal | OpenAPI, documentation interactive, consommateurs, clés, SDK | à faire |
| 8 — Observability | logs, traces, métriques, tableau de bord, audit | à faire |
| 9 — Production | revue sécurité, load test, backups, déploiement, health checks | à faire |

## MVP (§23)

Parcours vertical prioritaire : register → project → API → endpoint → schémas → workflow visuel → test → publication → appel HTTP → logs → OpenAPI.

## Non-objectifs MVP (§24)

Marketplace de plugins, code arbitraire, multi-région, facturation, tous les connecteurs DB, tous les providers d'auth, grande collection de nœuds.
