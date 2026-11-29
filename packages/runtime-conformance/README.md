# @api-studio/runtime-conformance

Shared conformance fixtures for API Studio runtimes (see `FULL_GOAL.md` §13).
Every fixture is a self-contained, deterministic case: a compiled
`RuntimePlan`, one HTTP request, and the expected response. No fixture needs
network access, a database server, or environment configuration.

## Fixture shape

Each `fixtures/*.json` file is one object with this shape:

```ts
interface Fixture {
  /** Unique, human-readable name used as the test title. */
  name: string;
  /** Compiled API-IR plan, exactly as emitted by `compileWorkflow`. */
  plan: RuntimePlan;
  /** Simulated HTTP request passed to `executePlan`. */
  request: {
    method: string;
    path: string;
    headers?: Record<string, string>;
    body?: unknown;
  };
  /** Expected response. `headers` may omit headers a runtime adds itself. */
  expected: {
    status: number;
    body: unknown;
    headers?: Record<string, string>;
  };
}
```

`RuntimePlan` is the contract defined in `packages/api-ir/src/compiler.ts`:
`{ id, apiId, endpointId, version, method, path, steps, datasets }`. Each step
is `{ id, type, config, next }` and steps execute in array order. The expected
results follow the semantics of `executePlan` in
`packages/api-ir/src/executor.ts`. `assertFixture` compares `status` and `body`
exactly, and checks that every expected header is present with the same value
(header names are compared case-insensitively; extra runtime headers are
allowed).

Plans are valid compiler output: each fixture's plan can be reconstructed as a
workflow and recompiled to the identical plan. The test suite checks this along
with fixture name uniqueness.

## Included fixtures

| Fixture | Covers |
| --- | --- |
| `01-greeting-happy-path.json` | `POST /hello` trigger → validate → transform → response (200) |
| `02-validation-failure.json` | Missing required `name` → structured `VALIDATION_FAILED` error (422) |
| `03-database-find.json` | `find` over an embedded dataset with a filter (200) |
| `04-http-request-failure.json` | Unparseable URL → `HTTP_REQUEST_FAILED` (502), no network call |

The 502 fixture deliberately uses `not-a-url` as the upstream URL: `fetch`
rejects it before any connection is attempted, so the failure is deterministic
and offline.

## Usage

```ts
import { loadFixtures, assertFixture } from "@api-studio/runtime-conformance";
import { executePlan } from "api-ir";

for (const fixture of loadFixtures()) {
  const result = await executePlan(fixture.plan, fixture.request);
  assertFixture(fixture, result);
}
```

Run the reference conformance suite with `pnpm --filter @api-studio/runtime-conformance test`
or directly with `node --test packages/runtime-conformance/src/*.test.ts`.
