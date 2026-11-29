import type { ConfigFieldType } from "api-ir";

/**
 * Stable categories a plugin node may belong to. The editor and the runtime
 * treat these as opaque labels; only the set of values is contractual.
 */
export const NODE_CATEGORIES = [
  "trigger",
  "request",
  "logic",
  "database",
  "integration",
  "response",
  "utility",
] as const;

export type NodeCategory = (typeof NODE_CATEGORIES)[number];

/** A named connection point. `required` applies to inputs (must be wired). */
export interface Port {
  name: string;
  label: string;
  required: boolean;
}

/** Descriptor for one configuration field, keyed by its name in `configSchema`. */
export interface ConfigFieldDescriptor {
  type: ConfigFieldType;
  required: boolean;
  default: unknown;
  label?: string;
  description?: string;
}

/**
 * The plugin contract every node must satisfy. It is deliberately free of UI
 * layout data and of runtime implementations: `execute` documents semantics,
 * it does not contain code.
 */
export interface NodeDefinition {
  /** Stable, unique type identifier (e.g. `http-trigger`). */
  type: string;
  /** Contract version, independent of the API-IR version. */
  version: string;
  label: string;
  description: string;
  category: NodeCategory;
  inputs: Port[];
  outputs: Port[];
  configSchema: Record<string, ConfigFieldDescriptor>;
  defaults: Record<string, unknown>;
  /** Human-readable description of the execution contract and its ports. */
  execute: string;
}

const CONFIG_FIELD_TYPES: readonly string[] = [
  "string",
  "number",
  "boolean",
  "object",
  "array",
];
const CATEGORY_VALUES: readonly string[] = NODE_CATEGORIES;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function validatePorts(
  ports: unknown,
  direction: "inputs" | "outputs",
  errors: string[],
): void {
  if (!Array.isArray(ports)) {
    errors.push(`missing or invalid field: ${direction} (expected an array)`);
    return;
  }
  const seen = new Set<string>();
  ports.forEach((port, index) => {
    if (!isRecord(port)) {
      errors.push(`${direction}[${index}] must be an object`);
      return;
    }
    if (!isNonEmptyString(port.name)) {
      errors.push(`${direction}[${index}] has a missing or empty name`);
    } else if (seen.has(port.name)) {
      errors.push(`duplicate port "${port.name}" in ${direction}`);
    } else {
      seen.add(port.name);
    }
    if (!isNonEmptyString(port.label)) {
      errors.push(`${direction}[${index}] has a missing or empty label`);
    }
    if (typeof port.required !== "boolean") {
      errors.push(`${direction}[${index}] requires a boolean "required"`);
    }
  });
}

/**
 * Returns all contract violations for `definition`. An empty array means the
 * definition is safe to register. No exception is thrown.
 */
export function validateNodeDefinition(definition: unknown): string[] {
  const errors: string[] = [];
  if (!isRecord(definition)) return ["definition must be an object"];

  if (!isNonEmptyString(definition.type)) {
    errors.push("missing or invalid field: type");
  }
  if (!isNonEmptyString(definition.version)) {
    errors.push("missing or invalid field: version");
  }
  if (!isNonEmptyString(definition.label)) {
    errors.push("missing or invalid field: label");
  }
  if (!isNonEmptyString(definition.description)) {
    errors.push("missing or invalid field: description");
  }
  if (
    typeof definition.category !== "string" ||
    !CATEGORY_VALUES.includes(definition.category)
  ) {
    errors.push(`unknown category: ${String(definition.category)}`);
  }
  if (!isNonEmptyString(definition.execute)) {
    errors.push("missing or invalid field: execute");
  }

  validatePorts(definition.inputs, "inputs", errors);
  validatePorts(definition.outputs, "outputs", errors);

  const inputNames = new Set(
    Array.isArray(definition.inputs)
      ? definition.inputs.filter(isRecord).map((port) => String(port.name))
      : [],
  );
  if (Array.isArray(definition.outputs)) {
    for (const port of definition.outputs.filter(isRecord)) {
      if (inputNames.has(String(port.name))) {
        errors.push(`duplicate port "${String(port.name)}" across inputs and outputs`);
      }
    }
  }

  const schema = definition.configSchema;
  if (!isRecord(schema)) {
    errors.push("missing or invalid field: configSchema (expected an object)");
  } else {
    for (const [name, rawField] of Object.entries(schema)) {
      if (!isRecord(rawField)) {
        errors.push(`configSchema.${name} must be an object`);
        continue;
      }
      if (
        typeof rawField.type !== "string" ||
        !CONFIG_FIELD_TYPES.includes(rawField.type)
      ) {
        errors.push(`configSchema.${name} has an unsupported type: ${String(rawField.type)}`);
      }
      if (typeof rawField.required !== "boolean") {
        errors.push(`configSchema.${name} requires a boolean "required"`);
      }
      if (!("default" in rawField)) {
        errors.push(`configSchema.${name} is missing a default`);
      }
    }
  }

  const defaults = definition.defaults;
  if (!isRecord(defaults)) {
    errors.push("missing or invalid field: defaults (expected an object)");
  } else if (isRecord(schema)) {
    for (const [name, rawField] of Object.entries(schema)) {
      if (
        isRecord(rawField) &&
        rawField.required === true &&
        !(name in defaults)
      ) {
        errors.push(`defaults is missing required field "${name}"`);
      }
    }
  }

  return errors;
}

/** Error thrown by {@link defineNode} and {@link registerNode}. */
export class NodeDefinitionError extends Error {
  readonly errors: string[];

  constructor(errors: string[]) {
    super(`Invalid node definition: ${errors.join("; ")}`);
    this.name = "NodeDefinitionError";
    this.errors = errors;
  }
}

/**
 * Validates and returns the *same* definition object (identity), so callers
 * can use it as a zero-cost typed assertion at plugin declaration sites.
 */
export function defineNode<T extends NodeDefinition>(definition: T): T {
  const errors = validateNodeDefinition(definition);
  if (errors.length > 0) throw new NodeDefinitionError(errors);
  return definition;
}
