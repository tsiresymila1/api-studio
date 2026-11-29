import assert from "node:assert/strict";
import { test } from "node:test";
import { NODE_REGISTRY, validateWorkflow } from "api-ir";
import type { WorkflowNodeType } from "api-ir";
import {
  checkConnection,
  createDefaultWorkflow,
  createFlowNode,
  defaultPort,
  duplicateFlowNode,
  fromFlow,
  NODE_TYPES,
  toFlowEdges,
  toFlowNodes,
} from "./ir.ts";

test("registry defaults are used when creating canvas nodes", () => {
  for (const type of NODE_TYPES) {
    const node = createFlowNode(type);
    assert.equal(node.type, "studio");
    assert.equal(node.data.nodeType, type);
    assert.equal(node.data.label, NODE_REGISTRY[type].label);
    assert.deepEqual(node.data.config, NODE_REGISTRY[type].defaultConfig);
  }
  assert.deepEqual(NODE_TYPES, Object.keys(NODE_REGISTRY));
});

test("workflow round-trip preserves id, type, position, config and handles", () => {
  const workflow = createDefaultWorkflow("POST", "/hello");
  const nodes = toFlowNodes(workflow);
  const edges = toFlowEdges(workflow);

  assert.equal(nodes.length, 2);
  assert.deepEqual(nodes[0]!.position, { x: 80, y: 140 });
  assert.deepEqual(nodes[0]!.data.config, { method: "POST", path: "/hello" });
  assert.equal(nodes[1]!.data.nodeType, "http-response");
  assert.equal(edges[0]!.sourceHandle, "next");
  assert.equal(edges[0]!.targetHandle, "in");

  const restored = fromFlow(nodes, edges);
  assert.deepEqual(restored, workflow);
});

test("unspecified handles serialise to null, not undefined", () => {
  const nodes = toFlowNodes({
    nodes: [
      { id: "t", type: "http-trigger", position: { x: 0, y: 0 }, config: {} },
      { id: "r", type: "http-response", position: { x: 1, y: 0 }, config: {} },
    ],
    edges: [{ id: "e", source: "t", target: "r" }],
  });
  const edges = toFlowEdges({
    nodes: [],
    edges: [{ id: "e", source: "t", target: "r" }],
  });
  const restored = fromFlow(nodes, edges);
  assert.equal(restored.edges[0]!.sourceHandle, null);
  assert.equal(restored.edges[0]!.targetHandle, null);
});

test("default workflow is structurally valid API-IR", () => {
  const workflow = createDefaultWorkflow("GET", "/health");
  assert.deepEqual(validateWorkflow(workflow), []);
  const trigger = workflow.nodes.find((node) => node.type === "http-trigger")!;
  assert.equal(trigger.config.method, "GET");
  assert.equal(trigger.config.path, "/health");
});

test("duplicate node keeps configuration but gets a new id and offset", () => {
  const original = createFlowNode("transform", { x: 100, y: 50 });
  original.data.config = { mapping: { ok: "yes" } };
  const copy = duplicateFlowNode(original);
  assert.notEqual(copy.id, original.id);
  assert.deepEqual(copy.data.config, original.data.config);
  assert.deepEqual(copy.position, { x: 148, y: 98 });
  assert.equal(defaultPort(original.data.nodeType, "in"), "in");
});

test("connection validation rejects missing ports, self loops and bad handles", () => {
  const trigger = createFlowNode("http-trigger", { x: 0, y: 0 }, "trigger");
  const transform = createFlowNode("transform", { x: 100, y: 0 }, "transform");
  const response = createFlowNode("http-response", { x: 100, y: 0 }, "response");
  const nodes = [trigger, transform, response];

  assert.equal(checkConnection({ source: "trigger", target: "response", sourceHandle: "next", targetHandle: "in" }, nodes).valid, true);
  assert.match(
    checkConnection({ source: "transform", target: "trigger", sourceHandle: "next" }, nodes).reason ?? "",
    /no input/,
  );
  assert.match(
    checkConnection({ source: "response", target: "trigger", sourceHandle: "in", targetHandle: "next" }, nodes).reason ?? "",
    /not an output/,
  );
  assert.match(
    checkConnection({ source: "trigger", target: "trigger", sourceHandle: "next", targetHandle: "in" }, nodes).reason ?? "",
    /itself/,
  );
  assert.match(
    checkConnection({ source: "trigger", target: "response", sourceHandle: "bogus", targetHandle: "in" }, nodes).reason ?? "",
    /not an output/,
  );
  assert.match(
    checkConnection({ source: "trigger", target: "response", sourceHandle: "next", targetHandle: "bogus" }, nodes).reason ?? "",
    /not an input/,
  );
});

test("connection validation rejects occupied inputs and cycles", () => {
  const trigger = createFlowNode("http-trigger", { x: 0, y: 0 }, "trigger");
  const validate = createFlowNode("validate", { x: 100, y: 0 }, "validate");
  const transform = createFlowNode("transform", { x: 200, y: 0 }, "transform");
  const nodes = [trigger, validate, transform];

  const occupied = checkConnection(
    { source: "transform", target: "validate", sourceHandle: "next", targetHandle: "in" },
    nodes,
    [{ id: "e1", source: "trigger", target: "validate", sourceHandle: "next", targetHandle: "in" }],
  );
  assert.equal(occupied.valid, false);
  assert.match(occupied.reason ?? "", /already connected/);

  const cycle = checkConnection(
    { source: "transform", target: "validate", sourceHandle: "next", targetHandle: "in" },
    nodes,
    [{ id: "e1", source: "validate", target: "transform", sourceHandle: "next", targetHandle: "in" }],
  );
  assert.equal(cycle.valid, false);
  assert.match(cycle.reason ?? "", /cycle/);
});

test("unknown node types or port-less nodes are rejected", () => {
  const unknown = createFlowNode("transform", { x: 0, y: 0 }, "x");
  unknown.data.nodeType = "bogus" as WorkflowNodeType;
  const response = createFlowNode("http-response", { x: 100, y: 0 }, "r");
  const result = checkConnection(
    { source: "x", target: "r", sourceHandle: "next", targetHandle: "in" },
    [unknown, response],
  );
  assert.equal(result.valid, false);
});
