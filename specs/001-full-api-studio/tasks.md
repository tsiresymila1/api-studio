# Tasks: API Studio plateforme complète

**Input**: Design documents from `/specs/001-full-api-studio/`
**Prerequisites**: plan.md, spec.md, research.md, data-model.md, contracts/, quickstart.md

## Phase 1: Setup

- [ ] T001 [P] Initialize workspace tooling and durable docs in `docs/autopilot/` and `.autopilot/`
- [ ] T002 [P] Add `hono` and `node:sqlite` control-plane workspace in `apps/control-plane/package.json`

## Phase 2: Foundational (blocking prerequisite for all stories)

- [ ] T003 [P] Implement IR types, typed node registry and zod config schemas in `packages/api-ir/src/registry.ts`
- [ ] T004 [P] Implement advanced workflow validation in `packages/api-ir/src/validation.ts`
- [ ] T005 Implement deterministic IR→RuntimePlan compiler in `packages/api-ir/src/compiler.ts`
- [ ] T006 Implement reference TypeScript plan executor in `packages/api-ir/src/executor.ts`

## Phase 3: User Story 1 — Composer et configurer un workflow (Priority: P1)

**Goal**: canvas typé, palettes, connexions et formulaire de configuration par nœud.
**Independent Test**: ajouter quatre nœuds, les relier, configurer la transformation, vérifier qu'aucune erreur de graphe ne subsiste.

- [ ] T007 [P] [US1] Wire node palette and React Flow graph to IR in `apps/studio/src/app/page.tsx`
- [ ] T008 [P] [US1] Build dynamic node configuration panel in `apps/studio/src/components/node-config-panel.tsx`
- [ ] T009 [US1] Display validation issues in the studio canvas in `apps/studio/src/components/validation-panel.tsx`

## Phase 4: User Story 2 — Sauvegarder, valider et publier une API (Priority: P1)

**Goal**: CRUD persistant, validation/compilation/publish et version immuable.
**Independent Test**: créer un brouillon, le publier, modifier le brouillon et vérifier que la version publiée est inchangée.

- [ ] T010 [P] [US2] Implement SQLite repository and CRUD routes in `apps/control-plane/src/store.ts`
- [ ] T011 [US2] Implement validate/compile/publish/execute routes and SSE in `apps/control-plane/src/index.ts`
- [ ] T012 [US2] Wire studio save/publish actions to control-plane in `apps/studio/src/lib/client.ts`

## Phase 5: User Story 3 — Tester et exécuter réellement un endpoint (Priority: P1)

**Goal**: exécution locale et endpoint public servi par le runtime Rust avec réponses identiques.
**Independent Test**: exécuter un test via `/apis/:id/execute` puis appeler le runtime Rust avec la même requête.

- [ ] T013 [P] [US3] Implement plan types and node executors in `services/runtime-rust/src/executor.rs`
- [ ] T014 [US3] Implement axum server, plan loading and HTTP routes in `services/runtime-rust/src/main.rs`
- [ ] T015 [US3] Implement studio test runner UI in `apps/studio/src/components/test-runner.tsx`

## Phase 6: User Story 4 — Suivre les événements en temps réel (Priority: P2)

**Goal**: flux SSE relayé par un service Elixir.
**Independent Test**: publier puis exécuter une API et observer deux événements sur le flux Elixir.

- [ ] T016 [P] [US4] Implement Elixir event consumer and SSE relay in `services/realtime/lib/realtime/application.ex`
- [ ] T017 [US4] Add Elixir event parsing tests in `services/realtime/test/realtime_test.exs`

## Phase 7: Polish & Cross-Cutting Concerns

- [ ] T018 Update README, seed demo API and run all gates in `README.md`

## Dependencies

- T003–T006 (foundational) → all user stories
- T010 → T011 → T012 (US2)
- T005, T006 → T013 → T014 (US3)
- T011 → T016 → T017 (US4)
- T014, T015, T017 → T018

## Implementation Strategy

MVP = Phase 2 + US1 + US2 (éditeur + publication). Puis US3 (exécution réelle), puis US4 (temps réel), puis polish. Les tâches marquées [P] ont des fichiers disjoints et peuvent être parallélisées ; l'exécution autonome reste séquentielle par défaut.
