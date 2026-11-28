import { test } from "node:test";
import assert from "node:assert/strict";

import {
  NODE_REGISTRY,
  validateWorkflow,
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

function withoutConfig(nodeToTrim: WorkflowNode, ...keys: string[]): WorkflowNode {
  const config = { ...nodeToTrim.config };
  for (const key of keys) delete config[key];
  return { ...nodeToTrim, config };
}

function codes(issues: ValidationIssue[]): string[] {
  return issues.map((issue) => issue.code);
}

function validWorkflow(): WorkflowDefinition {
  return {
    nodes: [
      node("trigger", "http-trigger", { method: "POST", path: "/orders" }),
      node("validate", "validate", {
        rules: [{ field: "id", required: true, type: "string" }],
      }),
      node("transform", "transform", { mapping: { id: "{{ id }}" } }),
      node("response", "http-response", {
        status: 201,
        bodyTemplate: "{{ id }}",
      }),
    ],
    edges: [
      edge("e1", "trigger", "validate", "next", "in"),
      edge("e2", "validate", "transform", "next", "in"),
      edge("e3", "transform", "response", "next", "in"),
    ],
  };
}

test("a complete trigger -> validate -> transform -> response workflow is valid", () => {
  assert.deepEqual(validateWorkflow(validWorkflow()), []);
});

test("a workflow using every registered node type is valid", () => {
  const workflow: WorkflowDefinition = {
    nodes: [
      node("trigger", "http-trigger", { method: "GET", path: "/orders" }),
      node("validate", "validate", { rules: [] }),
      node("db", "database-query", { table: "orders", operation: "findOne" }),
      node("request", "http-request", {
        method: "GET",
        url: "https://example.test/orders",
      }),
      node("response", "http-response", { status: 200, bodyTemplate: "" }),
    ],
    edges: [
      edge("e1", "trigger", "validate", "next", "in"),
      edge("e2", "validate", "db", "next", "in"),
      edge("e3", "db", "request", "next", "in"),
      edge("e4", "request", "response", "next", "in"),
    ],
  };

  assert.deepEqual(validateWorkflow(workflow), []);
});

test("EMPTY_WORKFLOW is reported for a workflow without nodes", () => {
  assert.deepEqual(codes(validateWorkflow({ nodes: [], edges: [] })), [
    "EMPTY_WORKFLOW",
  ]);
});

test("DUPLICATE_NODE_ID keeps the offending node id", () => {
  const workflow = validWorkflow();
  workflow.nodes.push(node("transform", "transform"));

  const issues = validateWorkflow(workflow);
  assert.ok(codes(issues).includes("DUPLICATE_NODE_ID"));
  assert.ok(
    issues.some(
      (issue) =>
        issue.code === "DUPLICATE_NODE_ID" && issue.nodeId === "transform",
    ),
  );
});

test("MISSING_EDGE_SOURCE and MISSING_EDGE_TARGET keep the edge id", () => {
  const workflow = validWorkflow();
  workflow.edges.push(edge("broken", "ghost-source", "ghost-target"));

  const issues = validateWorkflow(workflow);
  assert.ok(codes(issues).includes("MISSING_EDGE_SOURCE"));
  assert.ok(codes(issues).includes("MISSING_EDGE_TARGET"));
  assert.ok(
    issues.some(
      (issue) =>
        issue.code === "MISSING_EDGE_SOURCE" && issue.edgeId === "broken",
    ),
  );
  assert.ok(
    issues.some(
      (issue) =>
        issue.code === "MISSING_EDGE_TARGET" && issue.edgeId === "broken",
    ),
  );
});

test("INVALID_PORT flags an undeclared source handle", () => {
  const workflow = validWorkflow();
  workflow.edges[0] = edge("e1", "trigger", "validate", "bogus-out", "in");

  const issues = validateWorkflow(workflow);
  assert.ok(
    issues.some(
      (issue) =>
        issue.code === "INVALID_PORT" &&
        issue.edgeId === "e1" &&
        issue.nodeId === "trigger" &&
        issue.field === "sourceHandle",
    ),
  );
});

test("INVALID_PORT flags an undeclared target handle", () => {
  const workflow = validWorkflow();
  workflow.edges[1] = edge("e2", "validate", "transform", "next", "bogus-in");

  const issues = validateWorkflow(workflow);
  assert.ok(
    issues.some(
      (issue) =>
        issue.code === "INVALID_PORT" &&
        issue.edgeId === "e2" &&
        issue.nodeId === "transform" &&
        issue.field === "targetHandle",
    ),
  );
});

test("INVALID_PORT flags inferred handles on nodes with no port in that direction", () => {
  const workflow = validWorkflow();
  // http-response declares no outputs; http-trigger declares no inputs.
  workflow.edges = [edge("e1", "response", "trigger")];

  const issues = validateWorkflow(workflow);
  assert.ok(
    issues.some(
      (issue) =>
        issue.code === "INVALID_PORT" &&
        issue.field === "sourceHandle" &&
        issue.nodeId === "response",
    ),
  );
  assert.ok(
    issues.some(
      (issue) =>
        issue.code === "INVALID_PORT" &&
        issue.field === "targetHandle" &&
        issue.nodeId === "trigger",
    ),
  );
});

test("undefined and null handles are inferred as the first available port", () => {
  const workflow = validWorkflow();
  workflow.edges = [
    edge("e1", "trigger", "validate"),
    edge("e2", "validate", "transform", undefined, null),
    edge("e3", "transform", "response", "next"),
  ];

  assert.deepEqual(validateWorkflow(workflow), []);
});

test("MISSING_TRIGGER is reported for zero or several http-triggers", () => {
  const withoutTrigger = validWorkflow();
  withoutTrigger.nodes = withoutTrigger.nodes.filter(
    (candidate) => candidate.type !== "http-trigger",
  );
  withoutTrigger.edges = withoutTrigger.edges.filter(
    (candidate) => candidate.source !== "trigger",
  );
  assert.ok(codes(validateWorkflow(withoutTrigger)).includes("MISSING_TRIGGER"));

  const withTwoTriggers = validWorkflow();
  withTwoTriggers.nodes.push(node("trigger-2", "http-trigger"));
  assert.ok(codes(validateWorkflow(withTwoTriggers)).includes("MISSING_TRIGGER"));
});

test("MISSING_RESPONSE is reported when no http-response exists", () => {
  const workflow = validWorkflow();
  workflow.nodes = workflow.nodes.filter(
    (candidate) => candidate.type !== "http-response",
  );
  workflow.edges = workflow.edges.filter(
    (candidate) => candidate.target !== "response",
  );

  assert.ok(codes(validateWorkflow(workflow)).includes("MISSING_RESPONSE"));
});

test("CYCLE_DETECTED is reported for a graph containing a cycle", () => {
  const workflow = validWorkflow();
  workflow.edges.push(edge("cycle", "transform", "validate", "next", "in"));

  const issues = validateWorkflow(workflow);
  assert.ok(codes(issues).includes("CYCLE_DETECTED"));
  assert.ok(
    issues.some((issue) => issue.code === "CYCLE_DETECTED" && issue.nodeId),
  );
});

test("CYCLE_DETECTED is reported for a self-loop", () => {
  const workflow = validWorkflow();
  workflow.edges.push(edge("self", "transform", "transform", "next", "in"));

  assert.ok(codes(validateWorkflow(workflow)).includes("CYCLE_DETECTED"));
});

test("UNREACHABLE_NODE reports the id of disconnected nodes", () => {
  const workflow = validWorkflow();
  workflow.nodes.push(
    node("orphan", "http-request", { url: "https://example.test" }),
  );

  const issues = validateWorkflow(workflow);
  assert.ok(
    issues.some(
      (issue) =>
        issue.code === "UNREACHABLE_NODE" && issue.nodeId === "orphan",
    ),
  );
});

test("INVALID_CONFIG reports missing required fields", () => {
  const workflow = validWorkflow();
  workflow.nodes[0] = withoutConfig(workflow.nodes[0], "method");

  const issues = validateWorkflow(workflow);
  assert.ok(
    issues.some(
      (issue) =>
        issue.code === "INVALID_CONFIG" &&
        issue.nodeId === "trigger" &&
        issue.field === "method",
    ),
  );
});

test("INVALID_CONFIG reports values with the wrong primitive type", () => {
  const workflow = validWorkflow();
  workflow.nodes[3] = node("response", "http-response", { status: "201" });

  const issues = validateWorkflow(workflow);
  assert.ok(
    issues.some(
      (issue) =>
        issue.code === "INVALID_CONFIG" &&
        issue.nodeId === "response" &&
        issue.field === "status",
    ),
  );
});

test("INVALID_CONFIG rejects an unsupported database-query operation", () => {
  const workflow = validWorkflow();
  workflow.nodes.push(
    node("db", "database-query", { table: "orders", operation: "upsert" }),
  );
  workflow.edges.push(edge("e4", "transform", "db", "next", "in"));

  const issues = validateWorkflow(workflow);
  assert.ok(
    issues.some(
      (issue) =>
        issue.code === "INVALID_CONFIG" &&
        issue.nodeId === "db" &&
        issue.field === "operation",
    ),
  );
});

test("INVALID_CONFIG accepts every supported database-query operation", () => {
  for (const operation of ["find", "findOne", "insert"]) {
    const workflow = validWorkflow();
    workflow.nodes.push(
      node("db", "database-query", { table: "orders", operation }),
    );
    workflow.edges.push(edge("e4", "transform", "db", "next", "in"));

    assert.deepEqual(
      validateWorkflow(workflow).filter(
        (issue) => issue.code === "INVALID_CONFIG",
      ),
      [],
      `operation ${operation} should be accepted`,
    );
  }
});

test("INVALID_CONFIG requires validate rules to be an array", () => {
  const workflow = validWorkflow();
  workflow.nodes[1] = node("validate", "validate", { rules: {} });

  const issues = validateWorkflow(workflow);
  const rulesIssues = issues.filter(
    (issue) =>
      issue.code === "INVALID_CONFIG" &&
      issue.nodeId === "validate" &&
      issue.field === "rules",
  );
  assert.equal(rulesIssues.length, 1, "a field is reported only once");
});
