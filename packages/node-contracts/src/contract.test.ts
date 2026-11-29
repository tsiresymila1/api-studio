import assert from "node:assert/strict";
import { test } from "node:test";

import {
  NODE_CATEGORIES,
  NodeDefinitionError,
  defineNode,
  validateNodeDefinition,
  type NodeDefinition,
} from "./index.ts";

const VALID: NodeDefinition = {
  type: "demo-node",
  version: "1.0.0",
  label: "Demo Node",
  description: "A valid minimal node used as the baseline for contract tests.",
  category: "logic",
  inputs: [{ name: "in", label: "In", required: true }],
  outputs: [{ name: "next", label: "Next", required: false }],
  configSchema: {
    message: { type: "string", required: true, default: "hello" },
  },
  defaults: { message: "hello" },
  execute: "Emits `next` with the configured message.",
};

test("a complete definition has no validation errors and defineNode is identity", () => {
  assert.deepEqual(validateNodeDefinition(VALID), []);
  assert.equal(defineNode(VALID), VALID);
});

test("missing and malformed top-level fields are reported", () => {
  const errors = validateNodeDefinition({
    ...VALID,
    type: "",
    version: undefined,
    label: "  ",
    description: null,
    execute: "",
  });
  for (const field of ["type", "version", "label", "description", "execute"]) {
    assert.ok(
      errors.some((message) => message.includes(field)),
      `expected an error mentioning ${field}: ${errors.join(" | ")}`,
    );
  }
  assert.ok(errors.some((message) => message.includes("definition must be an object")) === false);
  assert.deepEqual(validateNodeDefinition(null), ["definition must be an object"]);
  assert.deepEqual(validateNodeDefinition([]), ["definition must be an object"]);
});

test("unknown categories are rejected", () => {
  const errors = validateNodeDefinition({ ...VALID, category: "blockchain" });
  assert.deepEqual(errors, [`unknown category: blockchain`]);
  for (const category of NODE_CATEGORIES) {
    assert.deepEqual(validateNodeDefinition({ ...VALID, category }), []);
  }
});

test("duplicate ports are rejected within and across directions", () => {
  const within = validateNodeDefinition({
    ...VALID,
    outputs: [
      { name: "next", label: "Next", required: false },
      { name: "next", label: "Next again", required: false },
    ],
  });
  assert.ok(within.some((message) => message.includes('duplicate port "next" in outputs')));

  const across = validateNodeDefinition({
    ...VALID,
    outputs: [{ name: "in", label: "In", required: false }],
  });
  assert.ok(across.some((message) => message.includes('duplicate port "in" across')));
});

test("malformed ports and config descriptors are reported", () => {
  const errors = validateNodeDefinition({
    ...VALID,
    inputs: [{ name: "", label: "", required: "yes" }],
    configSchema: {
      message: { type: "function", required: "yes" },
    },
  });
  assert.ok(errors.some((message) => message.includes("inputs[0] has a missing or empty name")));
  assert.ok(errors.some((message) => message.includes("inputs[0] has a missing or empty label")));
  assert.ok(errors.some((message) => message.includes("boolean")));
  assert.ok(errors.some((message) => message.includes("unsupported type: function")));
  assert.ok(errors.some((message) => message.includes("is missing a default")));
});

test("required config fields must have a default", () => {
  const errors = validateNodeDefinition({ ...VALID, defaults: {} });
  assert.deepEqual(errors, ['defaults is missing required field "message"']);
});

test("defineNode throws a NodeDefinitionError carrying every message", () => {
  const invalid = { ...VALID, category: "nope", inputs: "bad" } as unknown as NodeDefinition;
  assert.throws(
    () => defineNode(invalid),
    (error: unknown) => {
      assert.ok(error instanceof NodeDefinitionError);
      assert.equal(error.errors.length, 2);
      assert.ok(error.message.includes("unknown category: nope"));
      assert.ok(error.message.includes("inputs"));
      return true;
    },
  );
});
