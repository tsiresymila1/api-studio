import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import type { ExecutionResult, RuntimePlan } from "api-ir";

/** Simulated HTTP request passed to `executePlan`. */
export interface FixtureRequest {
  method: string;
  path: string;
  headers?: Record<string, string>;
  body?: unknown;
}

/** Expected response of one conformance case. */
export interface ExpectedResponse {
  status: number;
  body: unknown;
  /** Extra headers emitted by a runtime are allowed; these must all match. */
  headers?: Record<string, string>;
}

/**
 * One self-contained runtime conformance case. `plan` is compiled API-IR,
 * `request` is the invocation, and `expected` is the response contract.
 */
export interface Fixture {
  name: string;
  plan: RuntimePlan;
  request: FixtureRequest;
  expected: ExpectedResponse;
}

/** Absolute path of the bundled fixture directory. */
export const FIXTURES_DIR = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "fixtures",
);

/**
 * Loads all JSON fixtures from `dir` (the bundled directory by default).
 * Reading is synchronous so fixtures can be enumerated at module load time.
 */
export function loadFixtures(dir: string = FIXTURES_DIR): Fixture[] {
  return readdirSync(dir)
    .filter((file) => file.endsWith(".json"))
    .sort()
    .map((file) => {
      const path = join(dir, file);
      try {
        return JSON.parse(readFileSync(path, "utf8")) as Fixture;
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        throw new Error(`Cannot load conformance fixture ${path}: ${detail}`);
      }
    });
}

/** Case-insensitive lookup so header casing never affects conformance. */
function actualHeader(
  headers: Record<string, string>,
  name: string,
): string | undefined {
  const wanted = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === wanted) return value;
  }
  return undefined;
}

/**
 * Asserts that an execution result satisfies a fixture: identical status and
 * body, plus every expected header with the same value.
 */
export function assertFixture(
  fixture: Fixture,
  result: ExecutionResult,
): void {
  const label = `fixture "${fixture.name}"`;
  assert.equal(
    result.status,
    fixture.expected.status,
    `${label}: unexpected status`,
  );
  assert.deepEqual(result.body, fixture.expected.body, `${label}: unexpected body`);

  for (const [name, value] of Object.entries(fixture.expected.headers ?? {})) {
    assert.equal(
      actualHeader(result.headers ?? {}, name),
      value,
      `${label}: unexpected header "${name}"`,
    );
  }
}
