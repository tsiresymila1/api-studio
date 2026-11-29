# @api-studio/workflow-core

Transport-agnostic execution engine for API Studio workflows. It depends only on
`api-ir`: the IR owns validation and compilation, this package owns stepping,
branch selection and handler dispatch. Nothing here reads or writes HTTP.

## API

- `compilePlan(workflow, ids?)` — delegates structural validation to API-IR
  `compileWorkflow`, throws `WorkflowValidationError` on invalid input, and
  reconstructs per-port branch targets that the linear `RuntimePlan` drops.
- `createExecutionContext(request)` — fresh deterministic state. `request.body`
  is cloned into `context.payload`; no clock or randomness is used.
- `runGraph(plan, context, handlers?)` — walks the plan, calls
  `handler(config, context)` for each step, and returns the same context. It
  never throws: errors become `context.failure` plus a structured step record.
- `resolveBranchPort(result)` / `resolveNext(step, result)` — choose a port
  (`next`, `invalid`, `error`, `empty`, or an explicit `branch`) and resolve it
  to a step id. Without reconstructed branch data, non-`next` ports terminate.
- Helpers `output`, `failure`, `branchResult`, `normalizeResult`, `toFailure`.

### Handler contract

A handler is `async (config, context) => value`. Returning a plain value means
`{ output: value }`; an object with any of `output`, `error`, `invalid`, `empty`
or `branch` is treated as a structured `NodeResult`. Use `output(payload)` if
the payload itself has a control-like key. Handlers mutate `context.datasets`
and `context.result` when they need to expose side effects; the engine mutates
`context.payload` to the returned output and records every step in
`context.steps`.

### Default handlers

`defaultHandlers` (or `createDefaultHandlers({ fetchImpl })`) implements the six
core nodes by delegating each single step to API-IR `executePlan`, so templates,
validation and response rendering keep the reference semantics. Deliberate
subset: templates resolve against the original request body and the current
datasets, while the `steps.*` template root is scoped to the delegated step;
callers needing richer cross-step templates should supply custom handlers.
Database `insert` results are mirrored back into `context.datasets`. No `eval`
or `new Function` is used anywhere.

## Tests

```bash
pnpm --filter @api-studio/workflow-core test
```
