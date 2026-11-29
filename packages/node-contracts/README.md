# @api-studio/node-contracts

Stable, plugin-facing node contract for API Studio. This package defines *what a
node is* (metadata, ports, configuration schema, execution description) without
defining *how it runs*. It depends on `api-ir` as the single source of truth for
the six core node types and re-exports the upstream registry names unchanged.

## API

- `NodeDefinition` — `{ type, version, label, description, category, inputs,
  outputs, configSchema, defaults, execute }`.
- `Port` — `{ name, label, required }`; `required` is meaningful for inputs.
- `NODE_CATEGORIES` — `trigger | request | logic | database | integration |
  response | utility`.
- `validateNodeDefinition(definition): string[]` — all contract violations, no
  throw.
- `defineNode(definition)` — validates then returns the same object (identity),
  throwing `NodeDefinitionError` on invalid input.
- `registerNode(definition, registry?)` — returns a **new** registry with the
  definition added; duplicate types are rejected.
- `CORE_NODE_DEFINITIONS`, `CORE_NODE_REGISTRY`, `createCoreRegistry()`,
  `CORE_NODE_TYPES` — built-ins adapted from `api-ir`.
- Re-exports: `NODE_REGISTRY`, `getNodeDefinition`, `isPortValid` and their
  types from `api-ir`.

`execute` is documentation, not executable code: the contract intentionally
never accepts functions or arbitrary expressions.

## Tests

```bash
pnpm --filter @api-studio/node-contracts test
```
