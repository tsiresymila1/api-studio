import assert from "node:assert/strict";
import { test } from "node:test";

import type {
  RuntimePlan,
  WorkflowDefinition,
  WorkflowEdge,
  WorkflowNode,
  WorkflowNodeType,
} from "api-ir";

import { createExecutionContext } from "./context.ts";
import {
  WorkflowValidationError,
  branchResult,
  compilePlan,
  failure,
  output,
  resolveBranchPort,
  resolveNext,
  runGraph,
  type CoreStep,
  type ExecutionContext,
  type HandlerRegistry,
} from "./index.ts";

function node(id: string, type: WorkflowNodeType, config: Record<string, unknown> = {}): WorkflowNode {
  return { id, type, position: { x: 0, y: 0 }, config };
}

function edge(
  source: string,
  target: string,
  sourceHandle?: string,
  targetHandle?: string,
): WorkflowEdge {
  return {
    id: `${source}:${sourceHandle ?? "out"}->${target}`,
    source,
    target,
    ...(sourceHandle === undefined ? {} : { sourceHandle }),
    ...(targetHandle === undefined ? {} : { targetHandle }),
  };
}

function linearWorkflow(): WorkflowDefinition {
  return {
    nodes: [
      node("trigger", "http-trigger", { method: "GET", path: "/" }),
      node("transform", "transform", { mapping: {} }),
      node("response", "http-response", { status: 200, bodyTemplate: "" }),
    ],
    edges: [edge("trigger", "transform"), edge("transform", "response")],
  };
}

test("linear execution visits steps in compiled order and flows the payload", async () => {
  const plan = compilePlan(linearWorkflow());
  const context = createExecutionContext({ body: { name: "Ada" } });
  const visited: string[] = [];

  const handlers: Partial<HandlerRegistry> = {
    "http-trigger": async (_config, ctx) => {
      visited.push("trigger");
      return output(ctx.payload);
    },
    transform: async (_config, ctx) => {
      visited.push("transform");
      const body = ctx.payload as { name: string };
      return output({ greeting: `hi ${body.name}` });
    },
    "http-response": async (_config, ctx) => {
      visited.push("response");
      return output(ctx.payload);
    },
  };

  const result = await runGraph(plan, context, handlers);
  assert.deepEqual(visited, ["trigger", "transform", "response"]);
  assert.deepEqual(result.payload, { greeting: "hi Ada" });
  assert.equal(result.stopped, true);
  assert.equal(result.failure, null);
  assert.deepEqual(result.events.map((event) => [event.type, event.nodeId]), [
    ["step", "trigger"],
    ["step", "transform"],
    ["step", "response"],
  ]);
  assert.deepEqual(result.steps.transform, {
    output: { greeting: "hi Ada" },
    branch: "next",
  });
  assert.equal(result.step, null);
});

test("branch ports select the wired successor and skip the other branch", async () => {
  const workflow: WorkflowDefinition = {
    nodes: [
      node("trigger", "http-trigger", { method: "POST", path: "/users" }),
      node("validate", "validate", { rules: [{ field: "email", required: true }] }),
      node("ok", "http-response", { status: 200, bodyTemplate: "ok" }),
      node("bad", "http-response", { status: 422, bodyTemplate: "bad" }),
    ],
    edges: [
      edge("trigger", "validate"),
      edge("validate", "ok", "next"),
      edge("validate", "bad", "invalid"),
    ],
  };
  const plan = compilePlan(workflow);
  const visited: string[] = [];
  const handlers: Partial<HandlerRegistry> = {
    "http-trigger": async () => {
      visited.push("trigger");
      return output({});
    },
    validate: async () => {
      visited.push("validate");
      return branchResult("invalid", { issues: ["email is required"] });
    },
    "http-response": async (config) => {
      visited.push(config.status === 200 ? "ok" : "bad");
      return output({ done: true });
    },
  };

  const result = await runGraph(plan, createExecutionContext(), handlers);
  assert.deepEqual(visited, ["trigger", "validate", "bad"]);
  assert.equal(result.failure, null);
  assert.deepEqual(result.steps.validate.branch, "invalid");
});

test("resolveNext honours next/invalid/error/empty and explicit overrides", () => {
  const step: CoreStep = {
    id: "v",
    type: "validate",
    config: {},
    next: "after-next",
    branches: {
      next: "after-next",
      invalid: "after-invalid",
      error: "after-error",
      empty: "after-empty",
    },
  };

  assert.equal(resolveBranchPort({ output: 1 }), "next");
  assert.equal(resolveBranchPort({ invalid: true }), "invalid");
  assert.equal(resolveBranchPort({ error: new Error("x") }), "error");
  assert.equal(resolveBranchPort({ empty: true }), "empty");
  assert.equal(resolveBranchPort({ branch: "custom" }), "custom");
  assert.equal(resolveBranchPort({ branch: null }), null);

  assert.equal(resolveNext(step, { output: 1 }), "after-next");
  assert.equal(resolveNext(step, { invalid: true }), "after-invalid");
  assert.equal(resolveNext(step, { error: "boom" }), "after-error");
  assert.equal(resolveNext(step, { empty: true }), "after-empty");
  assert.equal(resolveNext(step, { branch: null }), null);

  // A plain API-IR step has no branch map: only `next` can continue.
  const plain = { id: "v", type: "validate" as const, config: {}, next: "after-next" };
  assert.equal(resolveNext(plain, { invalid: true }), null);
  assert.equal(resolveNext(plain, { output: 1 }), "after-next");
});

test("a thrown handler error is captured, stops the run and is reported", async () => {
  const plan = compilePlan(linearWorkflow());
  const visited: string[] = [];
  const handlers: Partial<HandlerRegistry> = {
    "http-trigger": async () => {
      visited.push("trigger");
      return output({});
    },
    transform: async () => {
      visited.push("transform");
      throw new Error("boom");
    },
    "http-response": async () => {
      visited.push("response");
      return output({});
    },
  };

  const result = await runGraph(plan, createExecutionContext(), handlers);
  assert.deepEqual(visited, ["trigger", "transform"]);
  assert.equal(result.stopped, true);
  assert.equal(result.failure?.message, "boom");
  assert.equal((result.steps.transform.error as { message: string }).message, "boom");
  assert.ok(result.events.some((event) => event.type === "step.error" && event.nodeId === "transform"));
});

test("a failed step follows a wired error branch and records the error", async () => {
  const workflow: WorkflowDefinition = {
    nodes: [
      node("trigger", "http-trigger", { method: "GET", path: "/" }),
      node("call", "http-request", { method: "GET", url: "https://example.test" }),
      node("handler", "http-response", { status: 502, bodyTemplate: "failed" }),
      node("done", "http-response", { status: 200, bodyTemplate: "ok" }),
    ],
    edges: [
      edge("trigger", "call"),
      edge("call", "done", "next"),
      edge("call", "handler", "error"),
    ],
  };
  const plan = compilePlan(workflow);
  const visited: string[] = [];
  const handlers: Partial<HandlerRegistry> = {
    "http-trigger": async () => {
      visited.push("trigger");
      return output({});
    },
    "http-request": async () => {
      visited.push("call");
      return failure({ code: "UPSTREAM_DOWN", message: "upstream failed" });
    },
    "http-response": async (config) => {
      visited.push(config.status === 502 ? "handler" : "done");
      return output({});
    },
  };

  const result = await runGraph(plan, createExecutionContext(), handlers);
  assert.deepEqual(visited, ["trigger", "call", "handler"]);
  assert.equal(result.failure?.code, "UPSTREAM_DOWN");
  assert.deepEqual(result.steps.call.branch, "error");
});

test("unsupported node types stop with a structured failure", async () => {
  const plan = compilePlan(linearWorkflow());
  const result = await runGraph(plan, createExecutionContext(), {
    "http-trigger": async () => output({}),
  });
  assert.equal(result.failure?.code, "UNSUPPORTED_NODE_TYPE");
  assert.deepEqual(result.events.map((event) => [event.type, event.nodeId]), [
    ["step", "trigger"],
    ["execution.error", "transform"],
  ]);
});

test("API-IR validation rejects cycles before a plan is produced", () => {
  const workflow: WorkflowDefinition = {
    nodes: [
      node("trigger", "http-trigger", { method: "GET", path: "/" }),
      node("a", "transform", { mapping: {} }),
      node("b", "transform", { mapping: {} }),
      node("response", "http-response", { status: 200, bodyTemplate: "" }),
    ],
    edges: [
      edge("trigger", "a"),
      edge("a", "b"),
      edge("b", "a"),
      edge("a", "response"),
    ],
  };
  assert.throws(
    () => compilePlan(workflow),
    (error: unknown) => {
      assert.ok(error instanceof WorkflowValidationError);
      assert.ok(error.issues.some((issue) => issue.code === "CYCLE_DETECTED"));
      return true;
    },
  );
});

test("runGraph detects cycle safety violations in hand-written plans", async () => {
  const plan: RuntimePlan = {
    id: "cycle",
    apiId: "",
    endpointId: "",
    version: "1.0.0",
    method: "GET",
    path: "/",
    steps: [
      { id: "a", type: "transform", config: {}, next: "b" },
      { id: "b", type: "transform", config: {}, next: "a" },
    ],
    datasets: {},
  };
  const handlers: Partial<HandlerRegistry> = { transform: async () => output(1) };

  const result = await runGraph(plan, createExecutionContext(), handlers);
  assert.equal(result.failure?.code, "CYCLE_DETECTED");
  assert.deepEqual(result.events.map((event) => event.type), ["step", "step", "cycle.detected"]);
});

test("duplicate step ids are rejected before execution", async () => {
  const plan: RuntimePlan = {
    id: "dupes",
    apiId: "",
    endpointId: "",
    version: "1.0.0",
    method: "GET",
    path: "/",
    steps: [
      { id: "a", type: "transform", config: {}, next: "a" },
      { id: "a", type: "transform", config: {}, next: null },
    ],
    datasets: {},
  };
  const result = await runGraph(plan, createExecutionContext(), {
    transform: async () => output(1),
  });
  assert.equal(result.failure?.code, "DUPLICATE_STEP_ID");
  assert.deepEqual(result.events.map((event) => [event.type, event.nodeId]), [
    ["execution.error", "a"],
  ]);
});

test("repeated runs with identical inputs produce deterministic results", async () => {
  const plan = compilePlan(linearWorkflow());
  const handlers: Partial<HandlerRegistry> = {
    "http-trigger": async (_config, ctx: ExecutionContext) => output(ctx.payload),
    transform: async () => output({ value: 42 }),
    "http-response": async () => output({ value: 42 }),
  };

  const first = await runGraph(plan, createExecutionContext({ body: { name: "Ada" } }), handlers);
  const second = await runGraph(plan, createExecutionContext({ body: { name: "Ada" } }), handlers);
  assert.deepEqual(first, second);
});
