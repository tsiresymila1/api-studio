import assert from "node:assert/strict";
import { test } from "node:test";

import {
  NODE_REGISTRY as API_IR_NODE_REGISTRY,
  getNodeDefinition as apiIrGetNodeDefinition,
  type WorkflowNodeType,
} from "api-ir";

import {
  CORE_NODE_DEFINITIONS,
  CORE_NODE_REGISTRY,
  CORE_NODE_TYPES,
  NODE_CATEGORIES,
  NODE_REGISTRY,
  NodeDefinitionError,
  createCoreRegistry,
  defineNode,
  getNodeDefinition,
  isPortValid,
  registerNode,
  validateNodeDefinition,
  type NodeDefinition,
  type NodeRegistry,
} from "./index.ts";

const CUSTOM: NodeDefinition = defineNode({
  type: "custom-node",
  version: "2.1.0",
  label: "Custom Node",
  description: "A plugin node registered at runtime.",
  category: "utility",
  inputs: [{ name: "in", label: "Input", required: true }],
  outputs: [{ name: "next", label: "Next", required: false }],
  configSchema: { enabled: { type: "boolean", required: false, default: true } },
  defaults: { enabled: true },
  execute: "Emits `next` unchanged.",
});

test("registerNode adds a definition without mutating the source registry", () => {
  const source: NodeRegistry = { seed: CUSTOM };
  const registered = registerNode(CUSTOM, source);
  assert.equal(registered["custom-node"], CUSTOM);
  assert.deepEqual(Object.keys(source), ["seed"]);
  assert.deepEqual(Object.keys(registered).sort(), ["custom-node", "seed"]);
  assert.deepEqual(registerNode(CUSTOM), { "custom-node": CUSTOM });
});

test("registerNode rejects duplicate types and invalid definitions", () => {
  assert.throws(
    () => registerNode(CUSTOM, { "custom-node": CUSTOM }),
    (error: unknown) => {
      assert.ok(error instanceof NodeDefinitionError);
      assert.ok(error.message.includes("duplicate node type: custom-node"));
      return true;
    },
  );
  assert.throws(
    () => registerNode({ ...CUSTOM, category: "unknown" as never }),
    NodeDefinitionError,
  );
});

test("built-in registry contains the built-in core types and is copyable", () => {
  assert.deepEqual([...CORE_NODE_TYPES].sort(), [...Object.keys(CORE_NODE_DEFINITIONS)].sort());
  assert.equal(CORE_NODE_TYPES.length, Object.keys(API_IR_NODE_REGISTRY).length);
  const copy = createCoreRegistry();
  assert.notEqual(copy, CORE_NODE_REGISTRY);
  assert.deepEqual(copy, CORE_NODE_REGISTRY);
  delete copy["http-trigger"];
  assert.ok(CORE_NODE_REGISTRY["http-trigger"]);
});

test("api-ir names are re-exported without changing the originals", () => {
  assert.equal(NODE_REGISTRY, API_IR_NODE_REGISTRY);
  assert.equal(getNodeDefinition("validate"), API_IR_NODE_REGISTRY.validate);
  assert.equal(apiIrGetNodeDefinition("validate"), API_IR_NODE_REGISTRY.validate);
  assert.equal(isPortValid("validate", "invalid", "out"), true);
  assert.equal(isPortValid("validate", "invalid", "in"), false);
});

test("built-in definitions are contract-valid and keep api-ir metadata", () => {
  for (const type of CORE_NODE_TYPES) {
    const adapted = CORE_NODE_DEFINITIONS[type];
    const upstream = API_IR_NODE_REGISTRY[type];

    assert.deepEqual(validateNodeDefinition(adapted), [], `${type} is not contract-valid`);
    assert.equal(adapted.type, type);
    assert.equal(adapted.label, upstream.label);
    assert.equal(adapted.description, upstream.description);
    assert.equal(adapted.version, "1.0.0");
    assert.ok((NODE_CATEGORIES as readonly string[]).includes(adapted.category));
    assert.ok(adapted.execute.length > 0);

    assert.deepEqual(
      adapted.inputs.map((port) => port.name),
      upstream.inputs,
      `${type} input ports drifted from api-ir`,
    );
    assert.deepEqual(
      adapted.outputs.map((port) => port.name),
      upstream.outputs,
      `${type} output ports drifted from api-ir`,
    );
    assert.ok(adapted.inputs.every((port) => port.required === true));
    assert.ok(adapted.outputs.every((port) => port.required === false));

    assert.deepEqual(adapted.defaults, upstream.defaultConfig, `${type} defaults drifted`);
    assert.deepEqual(
      Object.fromEntries(
        upstream.configFields.map((field) => [
          field.name,
          { type: field.type, required: field.required, default: field.default },
        ]),
      ),
      Object.fromEntries(
        Object.entries(adapted.configSchema).map(([name, field]) => [
          name,
          { type: field.type, required: field.required, default: field.default },
        ]),
      ),
      `${type} config schema drifted from api-ir`,
    );
  }
});

test("parity covers every api-ir core type (no missing or extra definitions)", () => {
  const upstreamTypes = Object.keys(API_IR_NODE_REGISTRY).sort() as WorkflowNodeType[];
  assert.deepEqual([...CORE_NODE_TYPES].sort(), upstreamTypes);
  for (const type of upstreamTypes) {
    assert.ok(CORE_NODE_DEFINITIONS[type], `missing built-in definition for ${type}`);
    assert.ok(CORE_NODE_REGISTRY[type], `missing registry entry for ${type}`);
  }
});
