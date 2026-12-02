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
  id?: string | number;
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

type JoinSpec = {
  alias: string;
  table: string;
  leftAlias: string;
  leftField: string;
  rightField: string;
  pathKey: string;
  ctx: DataContext;
};

function expandPaths(ctx: DataContext, fields: string[]): string[][] {
  if (!fields.length) return [];
  if (fields.includes("*")) {
    return Object.keys(properties(ctx))
      .filter((key) => relationMeta(ctx, key))
      .map((key) => [key]);
  }
  return fields.map((field) => field.split(".").filter(Boolean)).filter((path) => path.length && path.length <= 5);
}

function buildJoins(ctx: DataContext, paths: string[][]): JoinSpec[] {
  const joins: JoinSpec[] = [];
  for (const path of paths) {
    let current = ctx;
    let leftAlias = "t0";
    let pathKey = "";
    for (const field of path) {
      const meta = relationMeta(current, field);
      if (!meta) break;
      const target = createDataContext(ctx.store, ctx.workspaceId, ctx.projectId, ctx.userId, ctx.userRoles, meta.schemaId);
      if (!target) break;
      const alias = `t${joins.length + 1}`;
      pathKey = pathKey ? `${pathKey}__${field}` : field;
      joins.push({
        alias,
        table: target.schemaName,
        leftAlias,
        leftField: field,
        rightField: meta.field,
        pathKey,
        ctx: target,
      });
      current = target;
      leftAlias = alias;
    }
  }
  return joins;
}

function hydrateJoined(flat: Record<string, unknown>, joins: JoinSpec[], primary: string): Record<string, unknown> {
  const root: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(flat)) {
    if (!key.includes("__")) root[key] = value;
  }
  for (const join of [...joins].sort((a, b) => a.pathKey.length - b.pathKey.length)) {
    const prefix = `${join.pathKey}__`;
    const detail: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(flat)) {
      if (key.startsWith(prefix)) detail[key.slice(prefix.length)] = value;
    }
    if (!Object.keys(detail).length) continue;
    const segments = join.pathKey.split("__");
    let holder = root;
    for (let i = 0; i < segments.length - 1; i++) {
      const key = `${segments[i]}_detail`;
      if (Array.isArray(holder)) holder = (holder[0] ??= {}) as Record<string, unknown>;
      if (!holder[key] || typeof holder[key] !== "object") holder[key] = {};
      holder = holder[key] as Record<string, unknown>;
    }
    if (Array.isArray(holder)) holder = (holder[0] ??= {}) as Record<string, unknown>;
    holder[`${segments[segments.length - 1]}_detail`] = [detail];
  }
  return root;
}

export async function listRecords(ctx: DataContext, options: ListOptions = {}): Promise<unknown[]> {
  const props = properties(ctx);
  const paths = expandPaths(ctx, options.expand ?? []);
  const joins = buildJoins(ctx, paths);
  const alias = (column: string) => (joins.length ? `t0.${quote(column, ctx.driver)}` : quote(column, ctx.driver));
  const clauses: string[] = [];
  const params: unknown[] = [];
  if (options.id !== undefined) { clauses.push(`${alias(primaryKey(ctx))} = ?`); params.push(options.id); }
  if (ctx.schemaJson["x-owner"] === true && !ctx.userRoles.includes("owner") && !ctx.userRoles.includes("admin")) {
    clauses.push(`${alias("owner_id")} = ?`);
    params.push(ctx.userId);
  }
  if (options.q) {
    const textColumns = Object.entries(props).filter(([, value]) => value.type === "string").map(([key]) => alias(key));
    if (textColumns.length) {
      clauses.push(`(${textColumns.map((column) => `${column} LIKE ?`).join(" OR ")})`);
      for (let i = 0; i < textColumns.length; i++) params.push(`%${options.q}%`);
    }
  }
  const where = clauses.length ? ` WHERE ${clauses.join(" AND ")}` : "";
  const sort = options.sort && props[options.sort] ? alias(options.sort) : null;
  const order = sort ? ` ORDER BY ${sort} ${options.order === "desc" ? "DESC" : "ASC"}` : "";

  if (!joins.length) {
    const limit = Math.min(Math.max(options.limit ?? 100, 1), 500);
    const offset = Math.max(options.offset ?? 0, 0);
    const result = await ctx.query({
      connectionId: ctx.connectionId,
      sql: `SELECT ${selectColumns(ctx) || "*"} FROM ${quote(ctx.schemaName, ctx.driver)}${where}${order} LIMIT ${limit} OFFSET ${offset}`,
      params,
    });
    return result.rows;
  }

  const selected: string[] = Object.keys(props).map((key) => `t0.${quote(key, ctx.driver)} AS ${quote(key, ctx.driver)}`);
  const joinSql = joins
    .map((join) => {
      for (const key of Object.keys(properties(join.ctx))) {
        selected.push(`${join.alias}.${quote(key, join.ctx.driver)} AS ${quote(`${join.pathKey}__${key}`, join.ctx.driver)}`);
      }
      return `LEFT JOIN ${quote(join.table, join.ctx.driver)} AS ${join.alias} ON ${join.leftAlias}.${quote(join.leftField, ctx.driver)} = ${join.alias}.${quote(join.rightField, join.ctx.driver)}`;
    })
    .join(" ");
  const result = await ctx.query({
    connectionId: ctx.connectionId,
    sql: `SELECT ${selected.join(", ")} FROM ${quote(ctx.schemaName, ctx.driver)} AS t0 ${joinSql}${where}${order}`,
    params,
  });
  const rows = result.rows
    .map((row) => hydrateJoined(row as Record<string, unknown>, joins, primaryKey(ctx)))
    .filter((row, index, all) => all.findIndex((item) => String(item[primaryKey(ctx)]) === String(row[primaryKey(ctx)])) === index);
  const offset = Math.max(options.offset ?? 0, 0);
  const limit = Math.min(Math.max(options.limit ?? 100, 1), 500);
  return rows.slice(offset, offset + limit);
}

export async function getRecord(ctx: DataContext, id: string | number, expand: string[] = []): Promise<unknown | null> {
  const list = await listRecords(ctx, { expand, id, limit: 1 });
  const found = list.find((row) => String((row as Record<string, unknown>)[primaryKey(ctx)]) === String(id));
  return found ?? null;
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
