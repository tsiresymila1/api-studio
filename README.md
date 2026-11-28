# API Studio — boilerplate

A starter for a visual API/workflow builder. The frontend uses Next.js, React Flow and a shared `api-ir` package.

## Included

- Next.js App Router application (`apps/studio`)
- Visual workflow canvas with draggable nodes and connectable edges
- Node palette and basic draft status
- Shared API Intermediate Representation (IR) types
- Basic graph validation function

## Requirements

- Node.js 20+
- pnpm 9 or newer

## Run locally

```bash
pnpm install
pnpm dev
```

Open http://localhost:3000.

## Workspace structure

```text
apps/
  studio/          # Next.js visual editor
packages/
  api-ir/          # shared API/workflow model and validation
```

## Current limitations

This is the editor starter, not a complete API execution platform yet. Test API and Publish are UI placeholders. Next implementation steps:

1. Add typed node registry and node configuration panels.
2. Persist workflows to a control-plane API (Hono + PostgreSQL, for example).
3. Add validation for ports, required nodes, cycles and node-specific configuration.
4. Compile the canonical IR into a runtime format.
5. Implement the Rust HTTP runtime; add Elixir later for realtime/event-driven workloads.

The IR package is intentionally runtime-neutral so the visual editor does not depend on Rust or Elixir implementation details.
