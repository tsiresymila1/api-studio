import type { DatabaseQueryHandler } from "api-ir";
import { quote, type DatabaseDriver } from "./schema-sql.ts";
import { validateJsonSchema, type SchemaValidationIssue } from "./json-schema.ts";
import type { Store } from "./store.ts";

export interface DataContext {
  store: Store;
  workspaceId: string;
  projectId: string;
  userId: string;
  userRoles: string[];
  schemaId: string;
  schemaName: string;
  schemaJson: Record<string, unknown>;
  driver: DatabaseDriver;
  connectionId: string;
  query: DatabaseQueryHandler;
}

export function createDataContext(
  store: Store,
  workspaceId: string,
  projectId: string,
  userId: string,
  userRoles: string[],
  schemaId: string,
): DataContext | null {
  const schema = store.getSchema(schemaId);
  if (!schema || schema.project_id !== projectId || schema.workspace_id !== workspaceId) return null;
  const connection = store.listConnections(projectId).find((item) => item.type === "database");
  if (!connection) return null;
  const driver = String(connection.config.driver ?? "sqlite") as DatabaseDriver;
  const query = createQuery(store, workspaceId);
  return {
    store, workspaceId, projectId, userId, userRoles, schemaId,
    schemaName: schema.name,
    schemaJson: schema.schema_json,
    driver,
    connectionId: connection.id,
    query,
  };
}

// Imported lazily to avoid a circular type-only dependency.
let queryFactory: ((store: Store, workspaceId: string) => DatabaseQueryHandler) | null = null;
export function setQueryFactory(factory: (store: Store, workspaceId: string) => DatabaseQueryHandler): void {
  queryFactory = factory;
}
function createQuery(store: Store, workspaceId: string): DatabaseQueryHandler {
  if (!queryFactory) throw new Error("Query factory is not configured.");
  return queryFactory(store, workspaceId);
}

function properties(ctx: DataContext): Record<string, Record<string, unknown>> {
  const raw = ctx.schemaJson.properties;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const result: Record<string, Record<string, unknown>> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (value && typeof value === "object" && !Array.isArray(value)) {
      result[key] = value as Record<string, unknown>;
    }
  }
  return result;
}

function primaryKey(ctx: DataContext): string {
  const found = Object.entries(properties(ctx)).find(([, value]) => value.primaryKey === true);
  return found?.[0] ?? "id";
}

function isOwnerRestricted(ctx: DataContext): boolean {
  return ctx.schemaJson["x-owner"] === true && !ctx.userRoles.includes("owner") && !ctx.userRoles.includes("admin");
}

function ownerClause(ctx: DataContext): { sql: string; params: unknown[] } {
  return isOwnerRestricted(ctx)
    ? { sql: ` WHERE ${quote("owner_id", ctx.driver)} = ?`, params: [ctx.userId] }
    : { sql: "", params: [] };
}

function bind(value: unknown): unknown {
  if (value !== null && typeof value === "object") return JSON.stringify(value);
  if (typeof value === "boolean") return value ? 1 : 0;
  return value;
}

function selectColumns(ctx: DataContext): string {
  return Object.keys(properties(ctx)).map((key) => quote(key, ctx.driver)).join(", ");
}

export interface ListOptions {
  q?: string;
  expand?: string[];
  sort?: string;
  order?: "asc" | "desc";
  limit?: number;
  offset?: number;
}

function relationMeta(ctx: DataContext, field: string): { schemaId: string; field: string } | null {
  const meta = properties(ctx)[field]?.relation;
  if (!meta || typeof meta !== "object" || Array.isArray(meta)) return null;
  const record = meta as Record<string, unknown>;
  let schemaId = typeof record.schemaId === "string" ? record.schemaId : "";
  if (!schemaId && typeof record.name === "string") {
    schemaId = ctx.store.listSchemas(ctx.projectId).find((item) => item.name === record.name)?.id ?? "";
  }
  if (!schemaId) return null;
  return {
    schemaId,
    field: typeof record.field === "string" && record.field ? record.field : "id",
  };
}

async function expandOne(
  ctx: DataContext,
  rows: unknown[],
  path: string[],
): Promise<unknown[]> {
  if (!path.length || path.length > 5) return rows;
  const field = path[0]!;
  const meta = relationMeta(ctx, field);
  if (!meta) return rows;
  const target = createDataContext(ctx.store, ctx.workspaceId, ctx.projectId, ctx.userId, ctx.userRoles, meta.schemaId);
  if (!target) return rows;
  const ids = new Set<string>();
  for (const row of rows) {
    if (!row || typeof row !== "object") continue;
    const value = (row as Record<string, unknown>)[field];
    const values = Array.isArray(value) ? value : [value];
    for (const item of values) if (item !== null && item !== undefined) ids.add(String(item));
  }
  if (!ids.size) return rows;
  const list = [...ids];
  const result = await ctx.query({
    connectionId: target.connectionId,
    sql: `SELECT ${selectColumns(target) || "*"} FROM ${quote(target.schemaName, target.driver)} WHERE ${quote(meta.field, target.driver)} IN (${list.map(() => "?").join(", ")})`,
    params: list,
  });
  const byKey = new Map<string, unknown>();
  for (const item of result.rows) {
    if (item && typeof item === "object") byKey.set(String((item as Record<string, unknown>)[meta.field]), item);
  }
  const details: unknown[] = [];
  for (const row of rows) {
    if (!row || typeof row !== "object") continue;
    const record = row as Record<string, unknown>;
    const value = record[field];
    const values = Array.isArray(value) ? value : [value];
    const items = values.map((item) => (item === null || item === undefined ? null : byKey.get(String(item)) ?? null));
    record[`${field}_detail`] = items;
    details.push(...items.filter((item) => item !== null));
  }
  if (path.length > 1 && details.length) await expandOne(target, details, path.slice(1));
  return rows;
}

async function expandRows(ctx: DataContext, rows: unknown[], fields: string[]): Promise<unknown[]> {
  if (!fields.length) return rows;
  const expandAll = fields.includes("*");
  const paths = expandAll
    ? Object.keys(properties(ctx)).filter((key) => relationMeta(ctx, key)).map((key) => [key])
    : fields.map((field) => field.split(".").filter(Boolean));
  for (const path of paths) await expandOne(ctx, rows, path);
  return rows;
}

export async function listRecords(ctx: DataContext, options: ListOptions = {}): Promise<unknown[]> {
  const props = properties(ctx);
  const clauses: string[] = [];
  const params: unknown[] = [];
  const owner = ownerClause(ctx);
  if (owner.sql) { clauses.push(`${quote("owner_id", ctx.driver)} = ?`); params.push(...owner.params); }
  if (options.q) {
    const textColumns = Object.entries(props)
      .filter(([, value]) => value.type === "string")
      .map(([key]) => quote(key, ctx.driver));
    if (textColumns.length) {
      clauses.push(`(${textColumns.map((column) => `${column} LIKE ?`).join(" OR ")})`);
      for (let i = 0; i < textColumns.length; i++) params.push(`%${options.q}%`);
    }
  }
  const where = clauses.length ? ` WHERE ${clauses.join(" AND ")}` : "";
  const sort = options.sort && props[options.sort] ? quote(options.sort, ctx.driver) : null;
  const order = sort ? ` ORDER BY ${sort} ${options.order === "desc" ? "DESC" : "ASC"}` : "";
  const limit = Math.min(Math.max(options.limit ?? 100, 1), 500);
  const offset = Math.max(options.offset ?? 0, 0);
  const pagination = ctx.driver === "mysql" ? ` LIMIT ${limit} OFFSET ${offset}` : ` LIMIT ${limit} OFFSET ${offset}`;
  const result = await ctx.query({
    connectionId: ctx.connectionId,
    sql: `SELECT ${selectColumns(ctx) || "*"} FROM ${quote(ctx.schemaName, ctx.driver)}${where}${order}${pagination}`,
    params,
  });
  return expandRows(ctx, result.rows, options.expand ?? []);
}

export async function getRecord(ctx: DataContext, id: string | number, expand: string[] = []): Promise<unknown | null> {
  const owner = ownerClause(ctx);
  const clauses = [`${quote(primaryKey(ctx), ctx.driver)} = ?`];
  const params: unknown[] = [id];
  if (owner.sql) { clauses.push(`${quote("owner_id", ctx.driver)} = ?`); params.push(...owner.params); }
  const result = await ctx.query({
    connectionId: ctx.connectionId,
    sql: `SELECT ${selectColumns(ctx) || "*"} FROM ${quote(ctx.schemaName, ctx.driver)} WHERE ${clauses.join(" AND ")} LIMIT 1`,
    params,
  });
  const rows = await expandRows(ctx, result.rows, expand);
  return rows[0] ?? null;
}

export function validateRecord(ctx: DataContext, body: unknown, partial = false): SchemaValidationIssue[] {
  if (!partial) return validateJsonSchema(body, ctx.schemaJson);
  const required = Array.isArray(ctx.schemaJson.required) ? ctx.schemaJson.required : [];
  return validateJsonSchema(body, { ...ctx.schemaJson, required: [] });
}

export async function createRecord(ctx: DataContext, body: unknown): Promise<unknown> {
  const data = body && typeof body === "object" && !Array.isArray(body) ? { ...(body as Record<string, unknown>) } : {};
  const props = properties(ctx);
  const columns = Object.keys(data).filter((key) => props[key] || key === "owner_id");
  if (!columns.length) throw new Error("No fields provided.");
  if (ctx.schemaJson["x-owner"] === true) data.owner_id = ctx.userId;
  const fields = Object.keys(data).filter((key) => props[key] || key === "owner_id");
  const sql = `INSERT INTO ${quote(ctx.schemaName, ctx.driver)} (${fields.map((key) => quote(key, ctx.driver)).join(", ")}) VALUES (${fields.map(() => "?").join(", ")})`;
  await ctx.query({ connectionId: ctx.connectionId, sql, params: fields.map((key) => bind(data[key])) });
  const insertedId = data[primaryKey(ctx)];
  if (insertedId !== undefined) return (await getRecord(ctx, insertedId as string | number)) ?? data;
  const latest = await ctx.query({
    connectionId: ctx.connectionId,
    sql: `SELECT ${selectColumns(ctx) || "*"} FROM ${quote(ctx.schemaName, ctx.driver)} ORDER BY ${quote(primaryKey(ctx), ctx.driver)} DESC LIMIT 1`,
  });
  return latest.rows[0] ?? data;
}

export async function updateRecord(ctx: DataContext, id: string | number, body: unknown): Promise<unknown | null> {
  const exists = await getRecord(ctx, id);
  if (!exists) return null;
  const data = body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
  const props = properties(ctx);
  const fields = Object.keys(data).filter((key) => props[key]);
  if (!fields.length) return exists;
  const set = fields.map((key) => `${quote(key, ctx.driver)} = ?`).join(", ");
  const params: unknown[] = fields.map((key) => bind(data[key]));
  const clauses = [`${quote(primaryKey(ctx), ctx.driver)} = ?`];
  params.push(id);
  if (isOwnerRestricted(ctx)) { clauses.push(`${quote("owner_id", ctx.driver)} = ?`); params.push(ctx.userId); }
  await ctx.query({
    connectionId: ctx.connectionId,
    sql: `UPDATE ${quote(ctx.schemaName, ctx.driver)} SET ${set} WHERE ${clauses.join(" AND ")}`,
    params,
  });
  return getRecord(ctx, id);
}

export async function deleteRecord(ctx: DataContext, id: string | number): Promise<boolean> {
  const exists = await getRecord(ctx, id);
  if (!exists) return false;
  const clauses = [`${quote(primaryKey(ctx), ctx.driver)} = ?`];
  const params: unknown[] = [id];
  if (isOwnerRestricted(ctx)) { clauses.push(`${quote("owner_id", ctx.driver)} = ?`); params.push(ctx.userId); }
  await ctx.query({
    connectionId: ctx.connectionId,
    sql: `DELETE FROM ${quote(ctx.schemaName, ctx.driver)} WHERE ${clauses.join(" AND ")}`,
    params,
  });
  return true;
}
