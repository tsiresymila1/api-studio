import assert from "node:assert/strict";
import { test } from "node:test";

import type { WorkflowDefinition, WorkflowNode, WorkflowNodeType } from "api-ir";

import { createExecutionContext } from "./context.ts";
import {
  compilePlan,
  createDefaultHandlers,
  runGraph,
} from "./index.ts";

function node(id: string, type: WorkflowNodeType, config: Record<string, unknown> = {}): WorkflowNode {
  return { id, type, position: { x: 0, y: 0 }, config };
}

test("default handlers preserve API-IR transform and response semantics", async () => {
  const workflow: WorkflowDefinition = {
    nodes: [
      node("trigger", "http-trigger", { method: "GET", path: "/" }),
      node("transform", "transform", { mapping: { greeting: "hi {{body.name}}" } }),
      node("response", "http-response", { status: 201, bodyTemplate: "{{body.name}}" }),
    ],
    edges: [
      { id: "e1", source: "trigger", target: "transform" },
      { id: "e2", source: "transform", target: "response" },
    ],
  };

  const context = createExecutionContext({ method: "GET", path: "/", body: { name: "Ada" } });
  const result = await runGraph(compilePlan(workflow), context, createDefaultHandlers());

  assert.deepEqual(result.steps.transform.output, { greeting: "hi Ada" });
  assert.deepEqual(result.result, { status: 201, headers: {}, body: "Ada" });
  assert.equal(result.failure, null);
  assert.equal(result.stopped, true);
});

test("default validate handler maps validation failures to the invalid branch", async () => {
  const workflow: WorkflowDefinition = {
    nodes: [
      node("trigger", "http-trigger", { method: "POST", path: "/users" }),
      node("validate", "validate", { rules: [{ field: "email", required: true }] }),
      node("ok", "http-response", { status: 200, bodyTemplate: "ok" }),
      node("bad", "http-response", { status: 422, bodyTemplate: "bad" }),
    ],
    edges: [
      { id: "e1", source: "trigger", target: "validate" },
      { id: "e2", source: "validate", target: "ok", sourceHandle: "next" },
      { id: "e3", source: "validate", target: "bad", sourceHandle: "invalid" },
    ],
  };

  const context = createExecutionContext({ method: "POST", path: "/users", body: {} });
  const result = await runGraph(compilePlan(workflow), context, createDefaultHandlers());

  assert.deepEqual(result.result, { status: 422, headers: {}, body: "bad" });
  assert.equal(result.failure?.code, "VALIDATION_FAILED");
  assert.deepEqual(result.steps.validate.branch, "invalid");
  assert.equal(result.steps.ok, undefined);
  assert.ok(result.steps.bad);
});

test("default database-query handler takes the empty branch on no matches", async () => {
  const workflow: WorkflowDefinition = {
    nodes: [
      node("trigger", "http-trigger", { method: "GET", path: "/" }),
      node("query", "database-query", {
        table: "users",
        operation: "find",
        filter: { id: "missing" },
        data: { users: [{ id: "1", name: "Ada" }] },
      }),
      node("found", "http-response", { status: 200, bodyTemplate: "found" }),
      node("empty", "http-response", { status: 404, bodyTemplate: "empty" }),
    ],
    edges: [
      { id: "e1", source: "trigger", target: "query" },
      { id: "e2", source: "query", target: "found", sourceHandle: "next" },
      { id: "e3", source: "query", target: "empty", sourceHandle: "empty" },
    ],
  };

  const context = createExecutionContext({ method: "GET", path: "/" });
  const result = await runGraph(compilePlan(workflow), context, createDefaultHandlers());

  assert.deepEqual(result.steps.query.output, []);
  assert.deepEqual(result.steps.query.branch, "empty");
  assert.deepEqual(result.result, { status: 404, headers: {}, body: "empty" });
  assert.deepEqual(context.datasets.users, [{ id: "1", name: "Ada" }]);
});

test("default trigger handler propagates API-IR routing failures", async () => {
  const workflow: WorkflowDefinition = {
    nodes: [
      node("trigger", "http-trigger", { method: "GET", path: "/expected" }),
      node("response", "http-response", { status: 200, bodyTemplate: "ok" }),
    ],
    edges: [{ id: "e1", source: "trigger", target: "response" }],
  };

  const context = createExecutionContext({ method: "GET", path: "/other" });
  const result = await runGraph(compilePlan(workflow), context, createDefaultHandlers());

  assert.equal(result.failure?.code, "NOT_FOUND");
  assert.equal(result.steps.response, undefined);
  assert.equal(result.stopped, true);
  assert.deepEqual(result.result, null);
});
