import type { WorkflowNodeType } from "./index.ts";

/** Primitive types understood by the studio's dynamic configuration panel. */
export type ConfigFieldType =
  | "string"
  | "number"
  | "boolean"
  | "object"
  | "array";

export interface ConfigField {
  name: string;
  type: ConfigFieldType;
  required: boolean;
  default: unknown;
  description?: string;
}

export type PortDirection = "in" | "out";

/** Single source of truth for a node's UI metadata, ports and configuration. */
export interface NodeDefinition {
  label: string;
  description: string;
  inputs: string[];
  outputs: string[];
  defaultConfig: Record<string, unknown>;
  configFields: ConfigField[];
}

export const NODE_REGISTRY: Record<WorkflowNodeType, NodeDefinition> = {
  "http-trigger": {
    label: "HTTP Trigger",
    description: "Entry point of an endpoint: starts the workflow on an HTTP request.",
    inputs: [],
    outputs: ["next"],
    defaultConfig: { method: "GET", path: "/" },
    configFields: [
      { name: "method", type: "string", required: true, default: "GET" },
      { name: "path", type: "string", required: true, default: "/" },
    ],
  },
  validate: {
    label: "Validate",
    description: "Checks the incoming payload against field rules and splits valid from invalid data.",
    inputs: ["in"],
    outputs: ["next", "invalid"],
    defaultConfig: { rules: [] },
    configFields: [
      { name: "rules", type: "array", required: true, default: [] },
    ],
  },
  transform: {
    label: "Transform",
    description: "Maps the payload into a new shape using templates.",
    inputs: ["in"],
    outputs: ["next"],
    defaultConfig: { mapping: {} },
    configFields: [
      { name: "mapping", type: "object", required: true, default: {} },
    ],
  },
  "database-query": {
    label: "Database Query",
    description: "Reads or writes the node's dataset and emits an empty branch when no row is returned.",
    inputs: ["in"],
    outputs: ["next", "empty"],
    defaultConfig: { connectionId: "", sql: "", params: [], table: "", operation: "find", filter: {}, data: {} },
    configFields: [
      { name: "connectionId", type: "string", required: false, default: "", description: "Database connection id. Leave empty to use the in-memory dataset." },
      { name: "sql", type: "string", required: false, default: "", description: "SQL statement with ? placeholders, used with a connection." },
      { name: "params", type: "array", required: false, default: [], description: "Values bound to the ? placeholders." },
      { name: "table", type: "string", required: false, default: "" },
      { name: "operation", type: "string", required: true, default: "find" },
      { name: "filter", type: "object", required: false, default: {} },
      { name: "data", type: "object", required: false, default: {} },
    ],
  },
  "http-request": {
    label: "HTTP Request",
    description: "Calls an external HTTP endpoint and splits success from error responses.",
    inputs: ["in"],
    outputs: ["next", "error"],
    defaultConfig: {
      method: "GET",
      url: "",
      headers: {},
      bodyTemplate: "",
    },
    configFields: [
      { name: "method", type: "string", required: true, default: "GET" },
      { name: "url", type: "string", required: true, default: "" },
      { name: "headers", type: "object", required: false, default: {} },
      { name: "bodyTemplate", type: "string", required: false, default: "" },
    ],
  },
  "code": {
    label: "Code",
    description: "Runs a small sandboxed JavaScript transformation.",
    inputs: ["in"],
    outputs: ["next"],
    defaultConfig: { source: "", timeoutMs: 50 },
    configFields: [
      { name: "source", type: "string", required: true, default: "" },
      { name: "timeoutMs", type: "number", required: false, default: 50 },
    ],
  },
  "http-response": {
    label: "HTTP Response",
    description: "Terminates the workflow by sending the configured status and body back to the caller.",
    inputs: ["in"],
    outputs: [],
    defaultConfig: { status: 200, bodyTemplate: "" },
    configFields: [
      { name: "status", type: "number", required: true, default: 200 },
      { name: "bodyTemplate", type: "string", required: true, default: "" },
    ],
  },
};

/** Returns the definition for a registered node type, or undefined if unknown. */
export function getNodeDefinition(
  type: WorkflowNodeType,
): NodeDefinition | undefined {
  return NODE_REGISTRY[type];
}

/** Checks that `port` exists on `type` in the requested direction. */
export function isPortValid(
  type: WorkflowNodeType,
  port: string,
  direction: PortDirection,
): boolean {
  const definition = getNodeDefinition(type);
  if (definition === undefined) return false;
  return (direction === "in" ? definition.inputs : definition.outputs).includes(
    port,
  );
}
