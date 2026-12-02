import { test } from "node:test";
import assert from "node:assert/strict";

import {
  NODE_REGISTRY,
  getNodeDefinition,
  isPortValid,
  type WorkflowNodeType,
} from "./index.ts";

const NODE_TYPES: WorkflowNodeType[] = [
  "http-trigger",
  "validate",
  "transform",
  "database-query",
  "http-request",
  "http-response",
  "code",
];

const EXPECTED_PORTS: Record<
  WorkflowNodeType,
  { inputs: string[]; outputs: string[] }
> = {
  "http-trigger": { inputs: [], outputs: ["next"] },
  validate: { inputs: ["in"], outputs: ["next", "invalid"] },
  transform: { inputs: ["in"], outputs: ["next"] },
  "database-query": { inputs: ["in"], outputs: ["next", "empty"] },
  "http-request": { inputs: ["in"], outputs: ["next", "error"] },
  "http-response": { inputs: ["in"], outputs: [] },
  code: { inputs: ["in"], outputs: ["next"] },
};

const EXPECTED_DEFAULTS: Record<WorkflowNodeType, Record<string, unknown>> = {
  "http-trigger": { method: "GET", path: "/" },
  validate: { rules: [] },
  transform: { mapping: {} },
  "database-query": { connectionId: "", sql: "", params: [], table: "", operation: "find", filter: {}, data: {} },
  "http-request": { method: "GET", url: "", headers: {}, bodyTemplate: "" },
  "http-response": { status: 200, bodyTemplate: "" },
  code: { source: "", timeoutMs: 50 },
};

test("registry exposes exactly the documented node types", () => {
  assert.deepEqual(Object.keys(NODE_REGISTRY).sort(), [...NODE_TYPES].sort());
});

test("every definition has metadata and well-formed config fields", () => {
  const allowedTypes = ["string", "number", "boolean", "object", "array"];

  for (const type of NODE_TYPES) {
    const definition = NODE_REGISTRY[type];
    assert.ok(definition, `missing definition for ${type}`);
    assert.ok(definition.label.length > 0, `empty label for ${type}`);
    assert.ok(
      definition.description.length > 0,
      `empty description for ${type}`,
    );
    assert.ok(
      definition.configFields.length > 0,
      `no config fields for ${type}`,
    );

    const seenNames = new Set<string>();
    for (const field of definition.configFields) {
      assert.ok(field.name.length > 0, `empty field name for ${type}`);
      assert.ok(
        allowedTypes.includes(field.type),
        `unsupported field type ${field.type} for ${type}`,
      );
      assert.equal(typeof field.required, "boolean");
      assert.ok("default" in field, `field ${field.name} has no default`);
      assert.ok(!seenNames.has(field.name), `duplicate field ${field.name}`);
      seenNames.add(field.name);
    }
  }
});

test("ports match the documented contract for all six types", () => {
  for (const type of NODE_TYPES) {
    assert.deepEqual(
      NODE_REGISTRY[type].inputs,
      EXPECTED_PORTS[type].inputs,
      `unexpected inputs for ${type}`,
    );
    assert.deepEqual(
      NODE_REGISTRY[type].outputs,
      EXPECTED_PORTS[type].outputs,
      `unexpected outputs for ${type}`,
    );
  }
});

test("port names are unique, non-empty and disjoint per node", () => {
  for (const type of NODE_TYPES) {
    const { inputs, outputs } = NODE_REGISTRY[type];
    for (const ports of [inputs, outputs]) {
      assert.equal(new Set(ports).size, ports.length, `duplicate port on ${type}`);
      for (const port of ports) {
        assert.ok(port.length > 0, `empty port name on ${type}`);
      }
    }
    for (const port of inputs) {
      assert.ok(!outputs.includes(port), `port ${port} is both in and out`);
    }
  }
});

test("defaultConfig values match config field defaults and documented values", () => {
  for (const type of NODE_TYPES) {
    const definition = NODE_REGISTRY[type];
    const fromFields = Object.fromEntries(
      definition.configFields.map((field) => [field.name, field.default]),
    );
    assert.deepEqual(
      definition.defaultConfig,
      fromFields,
      `defaults disagree with config fields for ${type}`,
    );
    assert.deepEqual(
      definition.defaultConfig,
      EXPECTED_DEFAULTS[type],
      `unexpected defaultConfig for ${type}`,
    );
  }
});

test("getNodeDefinition returns registered definitions, undefined otherwise", () => {
  for (const type of NODE_TYPES) {
    assert.equal(getNodeDefinition(type), NODE_REGISTRY[type]);
  }
  assert.equal(getNodeDefinition("unknown" as WorkflowNodeType), undefined);
});

test("isPortValid accepts declared ports in the right direction only", () => {
  for (const type of NODE_TYPES) {
    const { inputs, outputs } = NODE_REGISTRY[type];

    for (const port of inputs) {
      assert.equal(isPortValid(type, port, "in"), true, `${type}.${port} in`);
      assert.equal(isPortValid(type, port, "out"), false, `${type}.${port} out`);
    }
    for (const port of outputs) {
      assert.equal(isPortValid(type, port, "out"), true, `${type}.${port} out`);
      assert.equal(isPortValid(type, port, "in"), false, `${type}.${port} in`);
    }

    assert.equal(isPortValid(type, "missing", "in"), false);
    assert.equal(isPortValid(type, "missing", "out"), false);
    assert.equal(isPortValid("unknown" as WorkflowNodeType, "in", "in"), false);
  }
});
