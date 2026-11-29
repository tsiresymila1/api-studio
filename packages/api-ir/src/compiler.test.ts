import { test } from "node:test";
import assert from "node:assert/strict";

import {
  NODE_REGISTRY,
  compileWorkflow,
  validateWorkflow,
  type RuntimePlan,
  type ValidationIssue,
  type WorkflowDefinition,
  type WorkflowEdge,
  type WorkflowNode,
  type WorkflowNodeType,
} from "./index.ts";

function node(
  id: string,
  type: WorkflowNodeType,
  config: Record<string, unknown> = {},
): WorkflowNode {
  return {
    id,
    type,
    position: { x: 0, y: 0 },
    config: { ...NODE_REGISTRY[type].defaultConfig, ...config },
  };
}

function edge(
  id: string,
  source: string,
  target: string,
  sourceHandle?: string | null,
  targetHandle?: string | null,
): WorkflowEdge {
  return { id, source, target, sourceHandle, targetHandle };
}

function fullWorkflow(): WorkflowDefinition {
  // Declared in reverse order on purpose: the compiler must start at the trigger.
  return {
    nodes: [
      node("response", "http-response", { status: 200, bodyTemplate: "{{ id }}" }),
      node("transform", "transform", { mapping: { id: "{{ steps.validate.output.id }}" } }),
      node("db", "database-query", { table: "orders", operation: "findOne" }),
      node("validate", "validate", {
        rules: [{ field: "id", required: true, type: "string" }],
      }),
      node("trigger", "http-trigger", { method: "POST", path: "/orders" }),
    ],
    edges: [
      edge("e1", "trigger", "validate", "next", "in"),
      edge("e2", "validate", "db", "next", "in"),
      edge("e3", "db", "transform", "next", "in"),
      edge("e4", "transform", "response", "next", "in"),
    ],
  };
}

function expectPlan(result: {
  plan: RuntimePlan | null;
  issues: ValidationIssue[];
}): RuntimePlan {
  assert.deepEqual(result.issues, []);
  assert.ok(result.plan, "expected a plan");
  return result.plan;
}

test("steps follow a deterministic topological order with linear next pointers", () => {
  const plan = expectPlan(
    compileWorkflow(fullWorkflow(), {
      apiId: "api-42",
      endpointId: "ep-7",
      version: "2.3.4",
    }),
  );

  assert.deepEqual(
    plan.steps.map((step) => step.id),
    ["trigger", "validate", "db", "transform", "response"],
  );
  assert.deepEqual(
    plan.steps.map((step) => step.type),
    ["http-trigger", "validate", "database-query", "transform", "http-response"],
  );
  assert.deepEqual(
    plan.steps.map((step) => step.next),
    ["validate", "db", "transform", "response", null],
  );

  const workflow = fullWorkflow();
  for (const step of plan.steps) {
    const source = workflow.nodes.find((candidate) => candidate.id === step.id)!;
    assert.deepEqual(step.config, source.config, `config of ${step.id}`);
  }
});

test("id, version, method, path and ids are copied deterministically", () => {
  const plan = expectPlan(
    compileWorkflow(fullWorkflow(), {
      apiId: "api-42",
      endpointId: "ep-7",
      version: "2.3.4",
    }),
  );

  assert.equal(plan.id, "plan-api-42-2.3.4");
  assert.equal(plan.apiId, "api-42");
  assert.equal(plan.endpointId, "ep-7");
  assert.equal(plan.version, "2.3.4");
  assert.equal(plan.method, "POST");
  assert.equal(plan.path, "/orders");
});

test("missing ids fall back to plan-api-1.0.0", () => {
  const plan = expectPlan(compileWorkflow(fullWorkflow()));
  assert.equal(plan.id, "plan-api-1.0.0");
  assert.equal(plan.apiId, "");
  assert.equal(plan.endpointId, "");
  assert.equal(plan.version, "1.0.0");
});

test("repeated calls and reordered edges produce identical JSON", () => {
  const workflow = fullWorkflow();
  const first = JSON.stringify(compileWorkflow(workflow, { apiId: "api-1" }));
  const second = JSON.stringify(compileWorkflow(workflow, { apiId: "api-1" }));
  assert.equal(second, first);

  const reordered = fullWorkflow();
  reordered.edges = [...reordered.edges].reverse();
  assert.equal(
    JSON.stringify(compileWorkflow(reordered, { apiId: "api-1" })),
    first,
  );
});

test("database-query data is merged into datasets", () => {
  const workflow: WorkflowDefinition = {
    nodes: [
      node("trigger", "http-trigger", { method: "GET", path: "/users" }),
      node("db-1", "database-query", {
        table: "users",
        operation: "find",
        data: {
          users: [{ id: 1, name: "Ada" }],
          orders: [{ id: 10 }],
          invalid: "not an array",
        },
      }),
      node("db-2", "database-query", {
        table: "users",
        operation: "findOne",
        data: { users: [{ id: 2, name: "Grace" }] },
      }),
      node("response", "http-response", { status: 200, bodyTemplate: "" }),
    ],
    edges: [
      edge("e1", "trigger", "db-1", "next", "in"),
      edge("e2", "db-1", "db-2", "next", "in"),
      edge("e3", "db-2", "response", "next", "in"),
    ],
  };

  const plan = expectPlan(compileWorkflow(workflow));
  assert.deepEqual(plan.datasets, {
    users: [{ id: 2, name: "Grace" }],
    orders: [{ id: 10 }],
  });
});

test("unspecified source and target handles default to the first port", () => {
  const workflow: WorkflowDefinition = {
    nodes: [
      node("trigger", "http-trigger", { method: "GET", path: "/hello" }),
      node("validate", "validate", { rules: [] }),
      node("response", "http-response", { status: 200, bodyTemplate: "" }),
    ],
    edges: [
      edge("e1", "trigger", "validate"),
      edge("e2", "validate", "response", undefined, null),
    ],
  };

  assert.deepEqual(validateWorkflow(workflow), []);
  const plan = expectPlan(compileWorkflow(workflow));
  assert.deepEqual(
    plan.steps.map((step) => step.id),
    ["trigger", "validate", "response"],
  );
  assert.deepEqual(
    plan.steps.map((step) => step.next),
    ["validate", "response", null],
  );
});

test("a sole non-next port becomes the linear next target", () => {
  const workflow: WorkflowDefinition = {
    nodes: [
      node("trigger", "http-trigger", { method: "GET", path: "/hello" }),
      node("validate", "validate", { rules: [] }),
      node("error", "http-response", { status: 422, bodyTemplate: "invalid" }),
    ],
    edges: [
      edge("e1", "trigger", "validate", "next", "in"),
      edge("e2", "validate", "error", "invalid", "in"),
    ],
  };

  const plan = expectPlan(compileWorkflow(workflow));
  assert.deepEqual(
    plan.steps.map((step) => step.id),
    ["trigger", "validate", "error"],
  );
  assert.deepEqual(
    plan.steps.map((step) => step.next),
    ["validate", "error", null],
  );
});

test("the next port is preferred and branch targets are still included", () => {
  const workflow: WorkflowDefinition = {
    nodes: [
      node("trigger", "http-trigger", { method: "POST", path: "/orders" }),
      node("validate", "validate", { rules: [] }),
      node("transform", "transform", { mapping: {} }),
      node("ok", "http-response", { status: 200, bodyTemplate: "" }),
      node("error", "http-response", { status: 422, bodyTemplate: "" }),
    ],
    edges: [
      edge("e1", "trigger", "validate", "next", "in"),
      edge("e2", "validate", "transform", "next", "in"),
      edge("e3", "validate", "error", "invalid", "in"),
      edge("e4", "transform", "ok", "next", "in"),
    ],
  };

  const plan = expectPlan(compileWorkflow(workflow));
  assert.deepEqual(
    plan.steps.map((step) => step.id),
    ["trigger", "validate", "transform", "ok", "error"],
  );
  assert.equal(plan.steps[1].next, "transform");
  assert.equal(
    plan.steps.find((step) => step.id === "error")?.next,
    null,
    "no backwards next pointer",
  );
});

test("cycles produce no plan and preserve the validation issues", () => {
  const workflow = fullWorkflow();
  workflow.edges.push(edge("cycle", "transform", "validate", "next", "in"));

  const result = compileWorkflow(workflow, { apiId: "api-42" });
  const expected = validateWorkflow(workflow);
  assert.ok(expected.length > 0);
  assert.equal(result.plan, null);
  assert.deepEqual(result.issues, expected);
  assert.ok(result.issues.some((issue) => issue.code === "CYCLE_DETECTED"));
});

test("invalid workflows produce no partial plan", () => {
  const cases: Array<[string, WorkflowDefinition]> = [
    ["empty", { nodes: [], edges: [] }],
    [
      "missing response",
      {
        nodes: [
          node("trigger", "http-trigger", { method: "GET", path: "/" }),
          node("validate", "validate", { rules: [] }),
        ],
        edges: [edge("e1", "trigger", "validate", "next", "in")],
      },
    ],
    [
      "invalid config",
      (() => {
        const workflow = fullWorkflow();
        workflow.nodes[0] = node("response", "http-response", {
          status: "200",
          bodyTemplate: "",
        });
        return workflow;
      })(),
    ],
  ];

  for (const [name, workflow] of cases) {
    const result = compileWorkflow(workflow);
    assert.equal(result.plan, null, `${name}: plan must be null`);
    assert.deepEqual(result.issues, validateWorkflow(workflow), name);
    assert.ok(result.issues.length > 0, name);
  }
});

test("explicit endpoint route overrides a stale trigger config", () => {
  const workflow = {
    nodes: [
      node("trigger", "http-trigger", { method: "POST", path: "/old" }),
      node("response", "http-response", { status: 200, bodyTemplate: "ok" }),
    ],
    edges: [edge("e1", "trigger", "response", "next", "in")],
  };
  const result = compileWorkflow(workflow, {
    apiId: "demo",
    endpointId: "hello2",
    version: "1.0.0",
    method: "POST",
    path: "/hello2",
  });
  assert.ok(result.plan);
  assert.equal(result.plan.method, "POST");
  assert.equal(result.plan.path, "/hello2");
  assert.deepEqual(result.plan.steps[0].config, { method: "POST", path: "/hello2" });
});
