import assert from "node:assert/strict";
import { test } from "node:test";

import {
  compileWorkflow,
  executePlan,
  getNodeDefinition,
  type RuntimePlan,
  type WorkflowDefinition,
} from "api-ir";

import { assertFixture, loadFixtures } from "./index.ts";

const fixtures = loadFixtures();

/** Rebuild the workflow a plan was compiled from, to verify compiler fidelity. */
function reconstructWorkflow(plan: RuntimePlan): WorkflowDefinition {
  return {
    nodes: plan.steps.map((step) => ({
      id: step.id,
      type: step.type,
      position: { x: 0, y: 0 },
      config: step.config,
    })),
    edges: plan.steps.flatMap((step) =>
      step.next === null
        ? []
        : [
            {
              id: `e-${step.id}-${step.next}`,
              source: step.id,
              target: step.next,
              sourceHandle: "next",
              targetHandle: "in",
            },
          ],
    ),
  };
}

function assertValidPlan(plan: RuntimePlan, name: string): void {
  const label = `fixture "${name}"`;
  assert.ok(plan && typeof plan === "object", `${label}: missing plan`);
  assert.equal(typeof plan.id, "string", `${label}: invalid plan.id`);
  assert.equal(typeof plan.apiId, "string", `${label}: invalid plan.apiId`);
  assert.equal(typeof plan.endpointId, "string", `${label}: invalid plan.endpointId`);
  assert.equal(typeof plan.version, "string", `${label}: invalid plan.version`);
  assert.equal(typeof plan.method, "string", `${label}: invalid plan.method`);
  assert.equal(typeof plan.path, "string", `${label}: invalid plan.path`);
  assert.ok(plan.datasets && typeof plan.datasets === "object", `${label}: invalid datasets`);
  assert.ok(Array.isArray(plan.steps) && plan.steps.length > 0, `${label}: no steps`);

  const positions = new Map(plan.steps.map((step, index) => [step.id, index]));
  assert.equal(positions.size, plan.steps.length, `${label}: duplicate step ids`);
  for (const [index, step] of plan.steps.entries()) {
    assert.ok(getNodeDefinition(step.type), `${label}: unknown node type ${step.type}`);
    assert.ok(step.config && typeof step.config === "object", `${label}: invalid config`);
    if (step.next !== null) {
      const target = positions.get(step.next);
      assert.ok(target !== undefined, `${label}: dangling next ${step.next}`);
      assert.ok(target > index, `${label}: next must point forward`);
    }
  }

  const { plan: compiled, issues } = compileWorkflow(reconstructWorkflow(plan), {
    apiId: plan.apiId,
    endpointId: plan.endpointId,
    version: plan.version,
  });
  assert.deepEqual(issues, [], `${label}: plan does not compile`);
  assert.deepEqual(compiled, plan, `${label}: plan is not valid compiler output`);
}

test("fixtures have unique names and valid plans", () => {
  assert.ok(fixtures.length >= 4, "expected at least four conformance fixtures");

  const names = fixtures.map((fixture) => fixture.name);
  assert.equal(new Set(names).size, names.length, "fixture names must be unique");

  for (const fixture of fixtures) {
    assertValidPlan(fixture.plan, fixture.name);
  }
});

for (const fixture of fixtures) {
  test(`fixture: ${fixture.name}`, async () => {
    const result = await executePlan(fixture.plan, fixture.request);
    assertFixture(fixture, result);
  });
}
