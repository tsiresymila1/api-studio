import type { RuntimePlan, RuntimeStep } from "./compiler.ts";
import type { WorkflowNodeType } from "./index.ts";

/** Inputs supplied by the HTTP runtime for one endpoint invocation. */
export interface ExecutionRequest {
  method?: string;
  path?: string;
  headers?: Record<string, string>;
  body?: unknown;
  params?: Record<string, string>;
}

/** Structured, JSON-serialisable output of one endpoint invocation. */
export interface ExecutionResult {
  status: number;
  headers: Record<string, string>;
  body: unknown;
  steps: Record<string, unknown>;
  events: Array<{ type: string; nodeId: string; at?: string }>;
}

export interface DatabaseQueryRequest {
  connectionId: string;
  sql: string;
  params?: unknown[];
}

export interface DatabaseQueryResult {
  rows: unknown[];
  changes?: number;
  lastInsertRowid?: unknown;
}

export type DatabaseQueryHandler = (
  request: DatabaseQueryRequest,
) => Promise<DatabaseQueryResult>;

export interface CodeExecutionRequest {
  source: string;
  timeoutMs: number;
  input: Record<string, unknown>;
}

export interface CodeExecutionResult {
  output: unknown;
}

export type CodeExecutor = (request: CodeExecutionRequest) => Promise<CodeExecutionResult>;

export interface ExecutionOptions {
  /** Injection point for tests; otherwise the ambient `fetch` is used. */
  fetchImpl?: typeof fetch;
  /** Server-side handler for real database-query nodes. Secrets never leave the control plane. */
  database?: DatabaseQueryHandler;
  /** Server-side handler for `code` nodes. */
  codeExecutor?: CodeExecutor;
}

interface StepError {
  code: string;
  message: string;
  issues?: Array<{ field: string; code: string; message: string }>;
  status?: number;
  detail?: unknown;
  body?: unknown;
  [key: string]: unknown;
}

interface ResponseValue {
  status: number;
  headers: Record<string, string>;
  body: unknown;
}

interface ExecutionContext {
  method: string;
  path: string;
  headers: Record<string, string>;
  body: unknown;
  params: Record<string, string>;
  steps: Record<string, unknown>;
  /** Cloned from the plan: `insert` must never mutate the compiled plan. */
  datasets: Record<string, unknown[]>;
  events: ExecutionResult["events"];
  response: ResponseValue | null;
  stopped: boolean;
}

type PathToken = string | number;

const JSON_HEADERS: Readonly<Record<string, string>> = {
  "content-type": "application/json",
};
const EXPRESSION = /\{\{\s*([^{}]+?)\s*\}\}/g;
const WHOLE_EXPRESSION = /^\s*\{\{\s*([^{}]+?)\s*\}\}\s*$/;
const REQUEST_TIMEOUT_MS = 5000;

/* ------------------------------------------------------------------ *
 * Small, dependency-free helpers
 * ------------------------------------------------------------------ */

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Copies plain objects/arrays so plans, requests and datasets are never mutated. */
function cloneValue(value: unknown, seen = new WeakMap<object, unknown>()): unknown {
  if (value === null || typeof value !== "object") return value;
  const cached = seen.get(value);
  if (cached !== undefined) return cached;
  if (Array.isArray(value)) {
    const out: unknown[] = [];
    seen.set(value, out);
    for (const item of value) out.push(cloneValue(item, seen));
    return out;
  }
  if (isRecord(value)) {
    const out: Record<string, unknown> = {};
    seen.set(value, out);
    for (const [key, item] of Object.entries(value)) out[key] = cloneValue(item, seen);
    return out;
  }
  return value;
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  try {
    return JSON.stringify(error) ?? "Unknown error";
  } catch {
    return "Unknown error";
  }
}

function safeStringify(value: unknown): string {
  try {
    return JSON.stringify(value) ?? "";
  } catch {
    return "";
  }
}

function headerValue(headers: Record<string, string>, name: string): string | undefined {
  const wanted = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === wanted) return value;
  }
  return undefined;
}

function normalizePath(value: unknown): string {
  if (typeof value !== "string" || value === "") return "/";
  const withSlash = value.startsWith("/") ? value : `/${value}`;
  return withSlash.length > 1 ? withSlash.replace(/\/+$/, "") : withSlash;
}

/** `{{headers.x-token}}` and friends: undefined/null become "" when interpolated. */
function renderScalar(value: unknown): string {
  if (value === undefined || value === null) return "";
  if (typeof value === "object") return safeStringify(value);
  return String(value);
}

/* ------------------------------------------------------------------ *
 * Safe template grammar (no eval / new Function)
 * ------------------------------------------------------------------ */

/**
 * Parses `a.b[0].c` into path tokens. Only identifiers, dots and decimal array
 * indexes are accepted — anything else resolves to `undefined`.
 */
function tokenizePath(expression: string): PathToken[] | null {
  const tokens: PathToken[] = [];
  let cursor = 0;
  while (cursor < expression.length) {
    const char = expression[cursor];
    if (char === "." || /\s/.test(char)) {
      cursor++;
      continue;
    }
    if (char === "[") {
      const end = expression.indexOf("]", cursor + 1);
      if (end === -1) return null;
      const raw = expression.slice(cursor + 1, end).trim();
      if (!/^\d+$/.test(raw)) return null;
      tokens.push(Number(raw));
      cursor = end + 1;
      continue;
    }
    // Hyphens are allowed so header names such as `x-token` work.
    const identifier = /^[A-Za-z_$][A-Za-z0-9_$-]*/.exec(expression.slice(cursor));
    if (!identifier) return null;
    tokens.push(identifier[0]);
    cursor += identifier[0].length;
  }
  return tokens;
}

/** Rebuilds a token path without turning array indexes into dotted keys. */
function joinTokens(tokens: PathToken[]): string {
  return tokens
    .map((token, index) => (typeof token === "number" ? `[${token}]` : index === 0 ? token : `.${token}`))
    .join("");
}

/** Walks tokens from an arbitrary root; missing or malformed paths → undefined. */
function resolveIn(root: unknown, expression: string): unknown {
  const tokens = tokenizePath(expression);
  if (!tokens || tokens.length === 0) return undefined;
  let current: unknown = root;
  for (const token of tokens) {
    if (current === undefined || current === null) return undefined;
    if (typeof token === "number") {
      if (Array.isArray(current) || typeof current === "string") {
        current = (current as unknown[])[token];
      } else {
        return undefined;
      }
    } else if (typeof current === "object") {
      current = (current as Record<string, unknown>)[token];
    } else {
      return undefined;
    }
  }
  return current;
}

/**
 * Supported roots: `body`, `params`, `headers`, `steps`, `dataset`/`datasets`.
 * Missing roots, missing keys, out-of-range indexes and malformed expressions
 * resolve to `undefined`. A whole-string expression keeps its native value;
 * embedded expressions render missing values as the empty string.
 */
function resolveExpression(expression: string, ctx: ExecutionContext): unknown {
  const tokens = tokenizePath(expression);
  if (!tokens || tokens.length === 0) return undefined;
  const root = String(tokens[0]);
  const rest = joinTokens(tokens.slice(1));
  switch (root) {
    case "body":
      return resolveIn(ctx.body, rest);
    case "params":
      return resolveIn(ctx.params, rest);
    case "headers": {
      if (tokens.length === 2 && typeof tokens[1] === "string") {
        return headerValue(ctx.headers, tokens[1]);
      }
      return resolveIn(ctx.headers, rest);
    }
    case "steps":
      return resolveIn(ctx.steps, rest);
    case "dataset":
    case "datasets":
      return resolveIn(ctx.datasets, rest);
    default:
      return undefined;
  }
}

function evaluateTemplate(value: unknown, ctx: ExecutionContext): unknown {
  if (typeof value === "string") {
    const whole = WHOLE_EXPRESSION.exec(value);
    if (whole) return resolveExpression(whole[1], ctx);
    if (!value.includes("{{")) return value;
    return value.replace(EXPRESSION, (_match: string, expression: string) =>
      renderScalar(resolveExpression(expression, ctx)),
    );
  }
  if (Array.isArray(value)) return value.map((item) => evaluateTemplate(item, ctx));
  if (isRecord(value)) {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) out[key] = evaluateTemplate(item, ctx);
    return out;
  }
  return value;
}

/* ------------------------------------------------------------------ *
 * Context and step bookkeeping
 * ------------------------------------------------------------------ */

function createContext(plan: RuntimePlan, request: ExecutionRequest): ExecutionContext {
  const source: Record<string, unknown> = isRecord(request) ? request : {};
  const rawHeaders = isRecord(source.headers) ? source.headers : {};
  const headers: Record<string, string> = {};
  for (const [key, value] of Object.entries(rawHeaders)) headers[key] = renderScalar(value);
  const rawParams = isRecord(source.params) ? source.params : {};
  const params: Record<string, string> = {};
  for (const [key, value] of Object.entries(rawParams)) params[key] = renderScalar(value);

  const method = typeof source.method === "string"
    ? source.method
    : typeof plan?.method === "string" ? plan.method : "GET";
  const path = typeof source.path === "string"
    ? source.path
    : typeof plan?.path === "string" ? plan.path : "/";

  const datasets: Record<string, unknown[]> = {};
  if (isRecord(plan?.datasets)) {
    for (const [table, rows] of Object.entries(plan.datasets)) {
      datasets[table] = Array.isArray(rows) ? (cloneValue(rows) as unknown[]) : [];
    }
  }

  return {
    method: method.toUpperCase(),
    path: normalizePath(path),
    headers,
    body: cloneValue(source.body),
    params,
    steps: {},
    datasets,
    // No wall-clock `at`: identical inputs produce byte-identical results.
    events: [],
    response: null,
    stopped: false,
  };
}

function storeOutput(ctx: ExecutionContext, step: RuntimeStep, output: unknown): void {
  ctx.steps[step.id] = { output: cloneValue(output) };
}

function storeError(ctx: ExecutionContext, step: RuntimeStep, error: StepError): void {
  ctx.steps[step.id] = { error: cloneValue(error) };
}

function stopWith(
  ctx: ExecutionContext,
  status: number,
  error: StepError,
  headers: Record<string, string> = { ...JSON_HEADERS },
): void {
  ctx.response = { status, headers, body: { error } };
  ctx.stopped = true;
}

function emit(ctx: ExecutionContext, type: string, nodeId: string): void {
  ctx.events.push({ type, nodeId });
}

/* ------------------------------------------------------------------ *
 * Node implementations
 * ------------------------------------------------------------------ */

function runTrigger(step: RuntimeStep, plan: RuntimePlan, ctx: ExecutionContext): void {
  const config = step.config ?? {};
  const expectedMethod = (
    typeof config.method === "string" ? config.method : typeof plan.method === "string" ? plan.method : "GET"
  ).toUpperCase();
  const expectedPath = normalizePath(
    typeof config.path === "string" ? config.path : typeof plan.path === "string" ? plan.path : "/",
  );

  if (ctx.path !== expectedPath) {
    const error: StepError = {
      code: "NOT_FOUND",
      message: `No endpoint matches ${ctx.method} ${ctx.path}`,
    };
    storeError(ctx, step, error);
    stopWith(ctx, 404, error);
    return;
  }
  if (ctx.method !== expectedMethod) {
    const error: StepError = {
      code: "METHOD_NOT_ALLOWED",
      message: `${ctx.method} ${ctx.path} is not allowed; expected ${expectedMethod}`,
    };
    storeError(ctx, step, error);
    stopWith(ctx, 405, error, { ...JSON_HEADERS, allow: expectedMethod });
    return;
  }
  storeOutput(ctx, step, { method: ctx.method, path: ctx.path });
}

function lengthOf(value: unknown): number | undefined {
  if (typeof value === "string" || Array.isArray(value)) return value.length;
  return undefined;
}

function matchesType(value: unknown, type: string): boolean {
  switch (type.toLowerCase()) {
    case "string":
      return typeof value === "string";
    case "number":
      return typeof value === "number" && Number.isFinite(value);
    case "integer":
      return typeof value === "number" && Number.isInteger(value);
    case "boolean":
      return typeof value === "boolean";
    case "object":
      return isRecord(value);
    case "array":
      return Array.isArray(value);
    default:
      return true; // Unknown rule types are ignored rather than fatal.
  }
}

/** Applies `[{ field, required?, type?, minLength?, pattern? }]` to the request body. */

/** Small dependency-free JSON Schema subset used by the validate node. */
function validateJsonSchema(
  value: unknown,
  schema: Record<string, unknown>,
  path = "body",
): Array<{ field: string; code: string; message: string }> {
  const issues: Array<{ field: string; code: string; message: string }> = [];
  const push = (code: string, message: string) => issues.push({ field: path || "body", code, message });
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
    try {
      if (!new RegExp(schema.pattern).test(value)) push("pattern", `${path || "body"} does not match ${schema.pattern}`);
    } catch {
      push("invalidPattern", `${path || "body"} has an invalid pattern`);
    }
  }
  if (typeof schema.minimum === "number" && typeof value === "number" && value < schema.minimum) {
    push("minimum", `${path || "body"} is below the minimum`);
  }
  if (typeof schema.maximum === "number" && typeof value === "number" && value > schema.maximum) {
    push("maximum", `${path || "body"} is above the maximum`);
  }
  if (isRecord(value)) {
    for (const field of Array.isArray(schema.required) ? schema.required : []) {
      if (typeof field !== "string") continue;
      if (value[field] === undefined || value[field] === null) {
        push("required", `${field} is required`);
      }
    }
    const properties = isRecord(schema.properties) ? schema.properties : {};
    for (const [field, child] of Object.entries(properties)) {
      if (isRecord(child) && value[field] !== undefined) {
        issues.push(...validateJsonSchema(value[field], child, path ? `${path}.${field}` : field));
      }
    }
  }
  if (Array.isArray(value) && isRecord(schema.items)) {
    value.forEach((item, index) => {
      issues.push(...validateJsonSchema(item, schema.items as Record<string, unknown>, `${path}[${index}]`));
    });
  }
  return issues;
}

async function runCode(step: RuntimeStep, ctx: ExecutionContext, options: ExecutionOptions): Promise<void> {
  const config = step.config ?? {};
  const source = typeof config.source === "string" ? config.source : "";
  if (!source.trim()) {
    const error: StepError = { code: "CODE_INVALID", message: "The code step has no source." };
    storeError(ctx, step, error);
    stopWith(ctx, 422, error);
    return;
  }
  if (!options.codeExecutor) {
    const error: StepError = { code: "CODE_UNAVAILABLE", message: "No code runtime is available in this executor." };
    storeError(ctx, step, error);
    stopWith(ctx, 500, error);
    return;
  }
  const timeoutMs = Math.min(Math.max(Number(config.timeoutMs ?? 50) || 50, 1), 100);
  try {
    const result = await options.codeExecutor({
      source,
      timeoutMs,
      input: {
        body: ctx.body,
        params: ctx.params,
        headers: ctx.headers,
        steps: ctx.steps,
        datasets: ctx.datasets,
      },
    });
    storeOutput(ctx, step, result.output);
  } catch (error) {
    const failure: StepError = {
      code: "CODE_ERROR",
      message: error instanceof Error ? error.message : "Code execution failed.",
    };
    storeError(ctx, step, failure);
    stopWith(ctx, 500, failure);
  }
}

function runValidate(step: RuntimeStep, ctx: ExecutionContext): void {
  const config = step.config ?? {};
  if (isRecord(config.schema)) {
    const source = typeof config.source === "string" ? config.source : "body";
    const value = source === "params" ? ctx.params : source === "headers" ? ctx.headers : ctx.body;
    const schemaIssues = validateJsonSchema(value, config.schema);
    if (schemaIssues.length > 0) {
      const error: StepError = {
        code: "SCHEMA_VALIDATION_FAILED",
        message: "Request does not match the JSON schema",
        issues: schemaIssues,
      };
      storeError(ctx, step, error);
      stopWith(ctx, 422, error);
      return;
    }
    storeOutput(ctx, step, cloneValue(value));
    return;
  }
  const rules = Array.isArray(config.rules) ? config.rules : [];
  const issues: Array<{ field: string; code: string; message: string }> = [];

  for (const raw of rules) {
    if (!isRecord(raw)) continue;
    const field = typeof raw.field === "string" ? raw.field : "";
    const value = resolveIn(ctx.body, field);

    if (raw.required === true && (value === undefined || value === null || value === "")) {
      issues.push({ field, code: "required", message: `${field || "body"} is required` });
      continue;
    }
    if (value === undefined || value === null) continue;

    if (typeof raw.type === "string" && !matchesType(value, raw.type)) {
      issues.push({ field, code: "type", message: `${field} must be a ${raw.type}` });
      continue;
    }
    const length = lengthOf(value);
    if (typeof raw.minLength === "number" && length !== undefined && length < raw.minLength) {
      issues.push({
        field,
        code: "minLength",
        message: `${field} must have at least ${raw.minLength} characters`,
      });
    }
    if (typeof raw.pattern === "string") {
      let matches = false;
      try {
        matches = new RegExp(raw.pattern).test(String(value));
      } catch {
        issues.push({ field, code: "invalidPattern", message: `${field} has an invalid pattern rule` });
        continue;
      }
      if (!matches) {
        issues.push({ field, code: "pattern", message: `${field} does not match ${raw.pattern}` });
      }
    }
  }

  if (issues.length > 0) {
    const error: StepError = {
      code: "VALIDATION_FAILED",
      message: "Request validation failed",
      issues,
    };
    storeError(ctx, step, error);
    stopWith(ctx, 422, error);
    return;
  }
  storeOutput(ctx, step, cloneValue(ctx.body));
}

function runTransform(step: RuntimeStep, ctx: ExecutionContext): void {
  const mapping = isRecord(step.config?.mapping) ? step.config.mapping : {};
  storeOutput(ctx, step, evaluateTemplate(mapping, ctx));
}

async function runDatabaseQuery(
  step: RuntimeStep,
  ctx: ExecutionContext,
  options: ExecutionOptions,
): Promise<void> {
  const config = step.config ?? {};
  const connectionId =
    typeof config.connectionId === "string" ? config.connectionId.trim() : "";
  if (connectionId) {
    if (!options.database) {
      const error: StepError = {
        code: "DATABASE_UNAVAILABLE",
        message: "No database connection is available in this runtime.",
      };
      storeError(ctx, step, error);
      stopWith(ctx, 500, error);
      return;
    }
    const sql = typeof config.sql === "string" ? config.sql.trim() : "";
    if (!sql) {
      const error: StepError = {
        code: "DATABASE_INVALID_QUERY",
        message: "A SQL statement is required when a connection is selected.",
      };
      storeError(ctx, step, error);
      stopWith(ctx, 422, error);
      return;
    }
    const evaluated = evaluateTemplate(config.params ?? [], ctx);
    const params = Array.isArray(evaluated) ? evaluated : [];
    try {
      const result = await options.database({ connectionId, sql, params });
      storeOutput(ctx, step, {
        rows: result.rows,
        ...(result.changes === undefined ? {} : { changes: result.changes }),
        ...(result.lastInsertRowid === undefined ? {} : { lastInsertRowid: result.lastInsertRowid }),
      });
    } catch (error) {
      const failure: StepError = {
        code: "DATABASE_ERROR",
        message: error instanceof Error ? error.message : "Database query failed.",
      };
      storeError(ctx, step, failure);
      stopWith(ctx, 502, failure);
    }
    return;
  }
  const table = typeof config.table === "string" ? config.table : "";
  const operation = typeof config.operation === "string" ? config.operation.toLowerCase() : "find";
  if (!Array.isArray(ctx.datasets[table])) ctx.datasets[table] = [];

  if (operation === "insert") {
    const row = cloneValue(evaluateTemplate(config.data ?? {}, ctx));
    ctx.datasets[table].push(row);
    storeOutput(ctx, step, row);
    return;
  }
  if (operation !== "find" && operation !== "findone") {
    const error: StepError = {
      code: "UNSUPPORTED_OPERATION",
      message: `Unsupported database operation: ${String(config.operation)}`,
    };
    storeError(ctx, step, error);
    stopWith(ctx, 500, error);
    return;
  }

  const filter = evaluateTemplate(config.filter ?? {}, ctx);
  const matches = (row: unknown): boolean => {
    if (!isRecord(filter)) return true;
    return Object.entries(filter).every(
      ([key, expected]) => resolveIn(row, key) === expected,
    );
  };
  const rows = ctx.datasets[table].filter(matches);
  storeOutput(ctx, step, operation === "findone" ? cloneValue(rows[0]) : cloneValue(rows));
}

function readResponseHeaders(response: Response): Record<string, string> {
  const out: Record<string, string> = {};
  const source = response?.headers as unknown;
  if (source && typeof (source as Headers).forEach === "function") {
    (source as Headers).forEach((value: string, key: string) => {
      out[key] = value;
    });
  } else if (isRecord(source)) {
    for (const [key, value] of Object.entries(source)) out[key] = renderScalar(value);
  }
  return out;
}

async function readResponseBody(response: Response): Promise<unknown> {
  const jsonCapable = response as Response & { json?: () => Promise<unknown> };
  if (typeof jsonCapable.json === "function") {
    try {
      const value = await jsonCapable.json();
      if (value !== undefined) return value;
    } catch {
      // Fall through: the response may be plain text.
    }
  }
  const textCapable = response as Response & { text?: () => Promise<string> };
  if (typeof textCapable.text === "function") {
    try {
      const text = await textCapable.text();
      if (text.startsWith("{") || text.startsWith("[")) {
        try {
          return JSON.parse(text);
        } catch {
          return text;
        }
      }
      return text;
    } catch {
      return null;
    }
  }
  return null;
}

function asStringRecord(value: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (isRecord(value)) {
    for (const [key, item] of Object.entries(value)) out[key] = renderScalar(item);
  }
  return out;
}

async function runHttpRequest(
  step: RuntimeStep,
  ctx: ExecutionContext,
  options: ExecutionOptions,
): Promise<void> {
  const config = step.config ?? {};
  const method = (typeof config.method === "string" ? config.method : "GET").toUpperCase();
  const url = renderScalar(evaluateTemplate(config.url ?? "", ctx));
  const headers = asStringRecord(evaluateTemplate(config.headers ?? {}, ctx));

  let body: string | undefined;
  const rawBody = config.bodyTemplate === undefined
    ? undefined
    : evaluateTemplate(config.bodyTemplate, ctx);
  if (rawBody !== undefined && rawBody !== "" && method !== "GET" && method !== "HEAD") {
    if (typeof rawBody === "string") {
      body = rawBody;
    } else {
      body = safeStringify(rawBody);
      if (headerValue(headers, "content-type") === undefined) {
        headers["content-type"] = "application/json";
      }
    }
  }

  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  let response: Response;
  try {
    response = await fetchImpl(url, {
      method,
      headers,
      ...(body === undefined ? {} : { body }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (error) {
    const failure: StepError = {
      code: "HTTP_REQUEST_FAILED",
      message: `HTTP request to ${url} failed`,
      detail: errorMessage(error),
    };
    storeError(ctx, step, failure);
    stopWith(ctx, 502, failure);
    return;
  }

  const status = typeof response?.status === "number" ? response.status : 0;
  const responseBody = await readResponseBody(response);
  if (status < 200 || status >= 300) {
    const failure: StepError = {
      code: "HTTP_REQUEST_FAILED",
      message: `HTTP request to ${url} returned ${status}`,
      status,
      body: responseBody,
    };
    storeError(ctx, step, failure);
    stopWith(ctx, 502, failure);
    return;
  }

  storeOutput(ctx, step, {
    status,
    headers: readResponseHeaders(response),
    body: responseBody,
  });
}

function runHttpResponse(step: RuntimeStep, ctx: ExecutionContext): void {
  const config = step.config ?? {};
  const rawStatus = evaluateTemplate(config.status ?? 200, ctx);
  const candidate = typeof rawStatus === "number" ? rawStatus : Number(renderScalar(rawStatus));
  const status = Number.isInteger(candidate) && candidate >= 100 && candidate <= 599 ? candidate : 500;
  const headers = asStringRecord(evaluateTemplate(config.headers ?? {}, ctx));
  const rawBody = evaluateTemplate(config.bodyTemplate ?? "", ctx);
  const body = rawBody === undefined ? "" : cloneValue(rawBody);

  storeOutput(ctx, step, { status, headers: { ...headers }, body: cloneValue(body) });
  ctx.response = { status, headers, body };
  ctx.stopped = true;
}

async function runStep(
  step: RuntimeStep,
  plan: RuntimePlan,
  ctx: ExecutionContext,
  options: ExecutionOptions,
): Promise<void> {
  const type: WorkflowNodeType = step.type;
  switch (type) {
    case "http-trigger":
      runTrigger(step, plan, ctx);
      return;
    case "validate":
      runValidate(step, ctx);
      return;
    case "code":
      await runCode(step, ctx, options);
      return;
    case "transform":
      runTransform(step, ctx);
      return;
    case "database-query":
      await runDatabaseQuery(step, ctx, options);
      return;
    case "http-request":
      await runHttpRequest(step, ctx, options);
      return;
    case "http-response":
      runHttpResponse(step, ctx);
      return;
    default: {
      const failure: StepError = {
        code: "UNKNOWN_NODE_TYPE",
        message: `Unknown node type: ${String(type)}`,
      };
      storeError(ctx, step, failure);
      stopWith(ctx, 500, failure);
    }
  }
}

/* ------------------------------------------------------------------ *
 * Public entry point
 * ------------------------------------------------------------------ */

/**
 * Executes a compiled plan deterministically. It never throws: malformed
 * plans, failing fetches and bad templates all become structured results.
 * Steps run in array order; `next === null` is the only continuation signal
 * (branch ports currently compile to a linear chain).
 */
export async function executePlan(
  plan: RuntimePlan,
  request: ExecutionRequest,
  options: ExecutionOptions = {},
): Promise<ExecutionResult> {
  const ctx = createContext(plan, request);
  try {
    const steps = Array.isArray(plan?.steps) ? plan.steps : [];
    for (const step of steps) {
      if (ctx.stopped) break;
      if (!isRecord(step)) continue;
      try {
        await runStep(step as unknown as RuntimeStep, plan, ctx, options);
      } catch (error) {
        const failure: StepError = {
          code: "INTERNAL_ERROR",
          message: errorMessage(error),
        };
        storeError(ctx, step as unknown as RuntimeStep, failure);
        if (ctx.response === null) stopWith(ctx, 500, failure);
      }
      const record = ctx.steps[step.id as string];
      const failed = isRecord(record) && "error" in record;
      emit(ctx, failed ? "step.error" : "step", String(step.id));
      if (step.next === null) ctx.stopped = true;
    }
  } catch (error) {
    if (ctx.response === null) {
      const failure: StepError = {
        code: "INTERNAL_ERROR",
        message: errorMessage(error),
      };
      stopWith(ctx, 500, failure);
    }
  }

  const response: ResponseValue = ctx.response ?? { status: 200, headers: {}, body: null };
  return {
    status: response.status,
    headers: { ...response.headers },
    body: cloneValue(response.body),
    steps: ctx.steps,
    events: ctx.events,
  };
}
