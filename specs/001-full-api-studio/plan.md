# Implementation Plan: API Studio plateforme complète

**Branch**: `main` | **Date**: 2026-11-28 | **Spec**: [spec.md](spec.md)

**Input**: Feature specification from `/specs/001-full-api-studio/spec.md`

## Summary

Transformer le boilerplate en plateforme complète : un noyau `api-ir` typé (registre, validation, compilation, exécution de référence), un control-plane Hono persistant, un runtime HTTP Rust, un éditeur Next.js reconnecté au back-end et un service temps réel Elixir. Le plan de travail autonome est dans `docs/autopilot/backlog.md` et les tâches exécutables dans `.autopilot/tasks/`.

## Technical Context

**Language/Version**: TypeScript 5.7 (Node 26.13), Rust 1.100, Elixir 1.x (OTP 29)
**Primary Dependencies**: Next.js 15, React 19, @xyflow/react 12, zod 3, Hono, node:sqlite, axum, Plug/Cowboy
**Storage**: SQLite local via `node:sqlite` (`data/control-plane.sqlite`, configurable par `DATABASE_PATH`)
**Testing**: Node test runner (`node --test`), `cargo test`, `mix test`
**Target Platform**: macOS/Linux local, navigateur web moderne
**Project Type**: monorepo (bibliothèque + applications web + services)
**Performance Goals**: réponse < 2s pour un test avec un appel HTTP externe ; événements SSE < 2s
**Constraints**: pas de service externe requis pour les tests, pas d'exécution de code arbitraire, pas de secret commité
**Scale/Scope**: 6 types de nœuds, 1 API de démonstration, ~12 tâches sequentielles

## Constitution Check

| Principe | Évaluation |
|---|---|
| I. Library-First | ✓ `api-ir` possède modèle, validation, compilation et executor |
| II. Contrat Unique | ✓ `RuntimePlan` est le contrat partagé TS/Rust |
| III. Test-First | ✓ chaque tâche a un gate exécutable, aucun test désactivé |
| IV. Intégration bout en bout | ✓ fixtures partagées et serveurs locaux dans les gates |
| V. Simplicité | ✓ SQLite local, datasets JSON, expressions bornées |

Aucune violation ; aucune entrée dans Complexity Tracking.

## Project Structure

```text
packages/api-ir/        types IR, registre, validation, compilateur, executor TS
apps/studio/            éditeur Next.js + React Flow + panneau de configuration
apps/control-plane/     API Hono + persistance SQLite + SSE
services/runtime-rust/  service axum d'exécution des plans publiés
services/realtime/      service Elixir/OTP de diffusion SSE
specs/001-full-api-studio/  spec, research, data-model, contracts, quickstart, tasks
docs/autopilot/         quad documentaire committé
.autopilot/             espace de travail local (non committé)
```

**Structure Decision**: monorepo pnpm existant conservé ; ajout de `apps/control-plane`, `services/runtime-rust` et `services/realtime` selon la frontière définie dans `docs/autopilot/architecture.md`.

## Phases

### Phase 0 — Research

Voir [research.md](research.md) : choix du stockage local, du moteur d'exécution partagé, des expressions sûres et de la stratégie temps réel.

### Phase 1 — Design

- [data-model.md](data-model.md) : entités et règles de validation
- [contracts/](contracts/) : API control-plane, runtime et format du plan
- [quickstart.md](quickstart.md) : validation de bout en bout

### Phase 2 — Tasks

`tasks.md` est généré par `/speckit-tasks`, puis converti en fichiers `.autopilot/tasks/NNN-slug.md` avec gates exécutables.

## Complexity Tracking

Aucune violation de la constitution.
