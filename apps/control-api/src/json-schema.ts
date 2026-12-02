/** Minimal JSON Schema validation for generated CRUD endpoints. */
export interface SchemaValidationIssue {
  field: string;
  code: string;
  message: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function matchesType(value: unknown, type: string): boolean {
  switch (type.toLowerCase()) {
    case "string": return typeof value === "string";
    case "number": return typeof value === "number" && Number.isFinite(value);
    case "integer": return typeof value === "number" && Number.isInteger(value);
    case "boolean": return typeof value === "boolean";
    case "object": return isRecord(value);
    case "array": return Array.isArray(value);
    default: return true;
  }
}

export function validateJsonSchema(
  value: unknown,
  schema: Record<string, unknown>,
  path = "body",
): SchemaValidationIssue[] {
  const issues: SchemaValidationIssue[] = [];
  const push = (code: string, message: string, field = path || "body") => issues.push({ field, code, message });
  if (typeof schema.type === "string" && !matchesType(value, schema.type)) {
    push("type", `${path || "body"} must be a ${schema.type}`);
    return issues;
  }
  if (Array.isArray(schema.enum) && !schema.enum.some((entry) => JSON.stringify(entry) === JSON.stringify(value))) {
    push("enum", `${path || "body"} is not an allowed value`);
  }
  if (typeof schema.minLength === "number" && typeof value === "string" && value.length < schema.minLength) {
    push("minLength", `${path || "body"} is too short`);
  }
  if (typeof schema.maxLength === "number" && typeof value === "string" && value.length > schema.maxLength) {
    push("maxLength", `${path || "body"} is too long`);
  }
  if (typeof schema.pattern === "string" && typeof value === "string") {
    try { if (!new RegExp(schema.pattern).test(value)) push("pattern", `${path || "body"} does not match ${schema.pattern}`); }
    catch { push("invalidPattern", `${path || "body"} has an invalid pattern`); }
  }
  if (typeof schema.minimum === "number" && typeof value === "number" && value < schema.minimum) push("minimum", `${path || "body"} is below the minimum`);
  if (typeof schema.maximum === "number" && typeof value === "number" && value > schema.maximum) push("maximum", `${path || "body"} is above the maximum`);
  if (isRecord(value)) {
    for (const field of Array.isArray(schema.required) ? schema.required : []) {
      if (typeof field === "string" && (value[field] === undefined || value[field] === null)) {
        push("required", `${field} is required`, field);
      }
    }
    const properties = isRecord(schema.properties) ? schema.properties : {};
    for (const [key, child] of Object.entries(properties)) {
      if (isRecord(child) && value[key] !== undefined) {
        issues.push(...validateJsonSchema(value[key], child, path ? `${path}.${key}` : key));
      }
    }
  }
  if (Array.isArray(value) && isRecord(schema.items)) {
    value.forEach((item, index) => issues.push(...validateJsonSchema(item, schema.items as Record<string, unknown>, `${path}[${index}]`)));
  }
  return issues;
}
