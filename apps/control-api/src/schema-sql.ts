/** Generates a CREATE TABLE statement from a JSON Schema object. */
export type DatabaseDriver = "sqlite" | "postgres" | "mysql";

export interface SchemaIssue {
  field: string;
  code: string;
  message: string;
}

export function quote(identifier: string, driver: DatabaseDriver): string {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(identifier)) {
    throw new Error(`Invalid SQL identifier: ${identifier}`);
  }
  return driver === "mysql" ? `\`${identifier}\`` : `"${identifier}"`;
}

function sqlType(property: Record<string, unknown>, driver: DatabaseDriver): string {
  const type = typeof property.type === "string" ? property.type : "string";
  const strings = driver === "sqlite" ? "TEXT" : "VARCHAR(255)";
  switch (type) {
    case "integer":
      return "INTEGER";
    case "number":
      return driver === "postgres" ? "NUMERIC" : "REAL";
    case "boolean":
      return driver === "postgres" ? "BOOLEAN" : "INTEGER";
    case "object":
      return driver === "postgres" ? "JSONB" : driver === "mysql" ? "JSON" : "TEXT";
    case "array":
      return driver === "postgres" ? "JSONB" : driver === "mysql" ? "JSON" : "TEXT";
    default:
      return strings;
  }
}

export function createTableStatement(
  name: string,
  schema: Record<string, unknown>,
  driver: DatabaseDriver,
): string {
  const properties = schema.properties;
  if (!properties || typeof properties !== "object" || Array.isArray(properties)) {
    throw new Error("The JSON schema must define an object with properties.");
  }
  const required = Array.isArray(schema.required) ? schema.required : [];
  const columns: string[] = [];
  for (const [key, raw] of Object.entries(properties as Record<string, unknown>)) {
    const property = raw && typeof raw === "object" && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {};
    const column = `${quote(key, driver)} ${sqlType(property, driver)}`;
    const parts = [column];
    if (property.primaryKey === true) parts.push("PRIMARY KEY");
    if (property.unique === true) parts.push("UNIQUE");
    if (required.includes(key) || property.primaryKey === true) parts.push("NOT NULL");
    columns.push(parts.join(" "));
  }
  if (schema["x-owner"] === true) columns.push(`${quote("owner_id", driver)} TEXT`);
  if (columns.length === 0) throw new Error("The schema has no properties to model.");
  return `CREATE TABLE IF NOT EXISTS ${quote(name, driver)} (\n  ${columns.join(",\n  ")}\n)`;
}

/** Statements required to add missing columns to an existing table. */
export function alterTableStatements(
  name: string,
  schema: Record<string, unknown>,
  driver: DatabaseDriver,
  existingColumns: string[],
): string[] {
  const properties = schema.properties;
  if (!properties || typeof properties !== "object" || Array.isArray(properties)) {
    throw new Error("The JSON schema must define an object with properties.");
  }
  const required = Array.isArray(schema.required) ? schema.required : [];
  const existing = new Set(existingColumns);
  const statements: string[] = [];
  for (const [key, raw] of Object.entries(properties as Record<string, unknown>)) {
    if (existing.has(key)) continue;
    const property = raw && typeof raw === "object" && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {};
    const parts = [`${quote(key, driver)} ${sqlType(property, driver)}`];
    if (property.unique === true) parts.push("UNIQUE");
    if (required.includes(key)) parts.push("NOT NULL");
    statements.push(`ALTER TABLE ${quote(name, driver)} ADD COLUMN ${parts.join(" ")}`);
  }
  if (schema["x-owner"] === true && !existing.has("owner_id")) {
    statements.push(`ALTER TABLE ${quote(name, driver)} ADD COLUMN ${quote("owner_id", driver)} TEXT`);
  }
  return statements;
}
