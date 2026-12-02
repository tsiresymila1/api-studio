import {
  NODE_REGISTRY,
  getNodeDefinition,
  isPortValid,
  type ConfigField,
  type ConfigFieldType,
  type PortDirection,
  type WorkflowNodeType,
} from "api-ir";

import {
  NodeDefinitionError,
  defineNode,
  type ConfigFieldDescriptor,
  type NodeCategory,
  type NodeDefinition,
  type Port,
} from "./contract.ts";

/* Keep the upstream names available from this package as well. */
export { NODE_REGISTRY, getNodeDefinition, isPortValid } from "api-ir";
export type {
  ConfigField,
  ConfigFieldType,
  NodeDefinition as ApiIrNodeDefinition,
  PortDirection,
} from "api-ir";

/** Mutable-by-convention registry of plugin definitions, keyed by node type. */
export type NodeRegistry = Record<string, NodeDefinition>;

const CATEGORY_BY_TYPE: Record<WorkflowNodeType, NodeCategory> = {
  "http-trigger": "trigger",
  validate: "logic",
  transform: "logic",
  "database-query": "database",
  "http-request": "integration",
  "http-response": "response",
  code: "logic",
};

const EXECUTE_BY_TYPE: Record<WorkflowNodeType, string> = {
  "http-trigger":
    "Matches the invocation against method/path and emits `next` with request metadata.",
  validate:
    "Checks the payload against `rules`; emits `next` on success or `invalid` with the validation issues.",
  transform:
    "Maps the current payload into a new shape and emits `next`.",
  "database-query":
    "Runs `find`, `findOne` or `insert` on the configured dataset; emits `empty` when a read matches no rows.",
  "http-request":
    "Calls an external endpoint; emits `next` with status/headers/body or `error` on failure.",
  "http-response":
    "Terminal node: renders configured status/headers/body and stops execution.",
  code:
    "Runs a bounded sandboxed JavaScript transformation and emits `next` with its output.",
};

function clone<T>(value: T): T {
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map((item) => clone(item)) as T;
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) out[key] = clone(item);
  return out as T;
}

function humanize(name: string): string {
  return name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[-_]+/g, " ")
    .trim()
    .replace(/\b\w/g, (char) => char.toUpperCase());
}

function toPorts(names: string[], direction: "in" | "out"): Port[] {
  return names.map((name) => ({
    name,
    label: humanize(name),
    required: direction === "in",
  }));
}

function toConfigSchema(fields: ConfigField[]): Record<string, ConfigFieldDescriptor> {
  const schema: Record<string, ConfigFieldDescriptor> = {};
  for (const field of fields) {
    schema[field.name] = {
      type: field.type as ConfigFieldType,
      required: field.required,
      default: clone(field.default),
      label: humanize(field.name),
    };
  }
  return schema;
}

/** Adapts one API-IR registry entry into the stable plugin contract. */
function adaptDefinition(type: WorkflowNodeType): NodeDefinition {
  const source = NODE_REGISTRY[type];
  return defineNode({
    type,
    version: "1.0.0",
    label: source.label,
    description: source.description,
    category: CATEGORY_BY_TYPE[type],
    inputs: toPorts(source.inputs, "in"),
    outputs: toPorts(source.outputs, "out"),
    configSchema: toConfigSchema(source.configFields),
    defaults: clone(source.defaultConfig),
    execute: EXECUTE_BY_TYPE[type],
  });
}

/** Built-in definitions for the six core API-IR node types. */
export const CORE_NODE_DEFINITIONS: Record<WorkflowNodeType, NodeDefinition> = {
  "http-trigger": adaptDefinition("http-trigger"),
  validate: adaptDefinition("validate"),
  transform: adaptDefinition("transform"),
  "database-query": adaptDefinition("database-query"),
  "http-request": adaptDefinition("http-request"),
  "http-response": adaptDefinition("http-response"),
  code: adaptDefinition("code"),
};

export const CORE_NODE_TYPES = Object.keys(CORE_NODE_DEFINITIONS) as WorkflowNodeType[];

/** Returns an independent registry seeded with the six built-in definitions. */
export function createCoreRegistry(): NodeRegistry {
  return { ...CORE_NODE_DEFINITIONS };
}

export const CORE_NODE_REGISTRY: NodeRegistry = createCoreRegistry();

/**
 * Adds a validated definition to a registry without mutating the input.
 * Duplicate type identifiers are rejected so plugins cannot silently replace
 * a core node.
 */
export function registerNode(
  definition: NodeDefinition,
  registry: NodeRegistry = {},
): NodeRegistry {
  const valid = defineNode(definition);
  if (Object.prototype.hasOwnProperty.call(registry, valid.type)) {
    throw new NodeDefinitionError([
      `duplicate node type: ${valid.type} is already registered`,
    ]);
  }
  return { ...registry, [valid.type]: valid };
}

export { NODE_CATEGORIES } from "./contract.ts";
export type { NodeCategory } from "./contract.ts";
