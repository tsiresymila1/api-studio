import { randomUUID } from "node:crypto";
import { gzipSync } from "node:zlib";
import { Hono, type Context, type MiddlewareHandler } from "hono";
import { cors } from "hono/cors";
import { streamSSE } from "hono/streaming";
import {
  compileWorkflow,
  executePlan,
  validateWorkflow,
  type ApiDefinition,
  type EndpointDefinition,
  type ExecutionRequest,
  type ExecutionResult,
  type RuntimePlan,
  type ValidationIssue,
  type WorkflowDefinition,
} from "api-ir";
import {
  canonicalEnvironment,
  generateApiKey,
  generateToken,
  hashSecret,
  isRole,
  type ApiRecord,
  type ApiVersion,
  type Connection,
  type ControlPlaneEvent,
  type EnvironmentVariable,
  type ExecutionDetails,
  type Project,
  type Role,
  type Store,
  type User,
  type WorkspaceMembership,
  summarizeExecutionDetails,
} from "./store.ts";
import { maskSecret } from "./crypto.ts";
import {
  issueConsumerToken,
  scopesSatisfy,
  verifyConsumerToken,
} from "./consumer-auth.ts";
import { createDatabaseHandler } from "./database.ts";
import { createCodeExecutor } from "./code-executor.ts";
import { createCrmTemplate } from "./crm-template.ts";
import {
  createDataContext,
  setQueryFactory,
  listRecords,
  getRecord,
  createRecord,
  updateRecord,
  deleteRecord,
  validateRecord,
} from "./data-api.ts";
import { validateJsonSchema } from "./json-schema.ts";
import { alterTableStatements, createTableStatement } from "./schema-sql.ts";
import { dispatchWebhooks, runDueSchedules } from "./automation.ts";
import { findApp, MARKET_APPS } from "./marketplace.ts";
import {
  connectionHint,
  isConnectionType,
  publicConfig,
  testConnection,
  validateConnection,
  validateVariableKey,
  type ConfigIssue,
} from "./integrations.ts";

interface AuthContext {
  user: User;
  memberships: WorkspaceMembership[];
}

interface AppVariables {
  auth?: AuthContext;
  api?: ApiRecord;
  version?: ApiVersion;
  /** Set only when the request authenticated with an x-api-key header. */
  apiKeyId?: string;
  apiKeyHash?: string;
  /** Scopes granted to a consumer token (JWT) on this request. */
  consumerScopes?: string[];
}

type AppEnv = { Variables: AppVariables };
type AppContext = Context<AppEnv>;

/** Permission sets enforced server-side; viewers and consumers never write. */
const ROLE_SETS = {
  workspace: ["owner"],
  projectWrite: ["owner", "admin", "developer"],
  projectDelete: ["owner", "admin"],
  environmentWrite: ["owner", "admin", "developer"],
  credentials: ["owner", "admin"],
  publish: ["owner", "admin", "developer"],
  /** Rollback, promotion and version retirement are admin/owner-only. */
  lifecycle: ["owner", "admin"],
  read: ["owner", "admin", "developer", "viewer"],
} satisfies Record<string, Role[]>;

const HTTP_METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE"]);
const VERSION_PATTERN = /^(\d+)\.(\d+)\.(\d+)$/;
const PROXY_TIMEOUT_MS = 5000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function issue(code: string, message: string, field?: string): ValidationIssue {
  return field ? { code, message, field } : { code, message };
}

/** Structural validation plus the shared api-ir workflow validator. */
export function validateApiDefinition(value: unknown): ValidationIssue[] {
  if (!isRecord(value)) {
    return [issue("INVALID_API", "API definition must be an object.")];
  }
  const issues: ValidationIssue[] = [];
  if (typeof value.id !== "string" || value.id.trim() === "") {
    issues.push(issue("INVALID_ID", "API id must be a non-empty string.", "id"));
  }
  if (typeof value.name !== "string" || value.name.trim() === "") {
    issues.push(issue("INVALID_NAME", "API name must be a non-empty string.", "name"));
  }
  if (typeof value.version !== "string" || !VERSION_PATTERN.test(value.version)) {
    issues.push(
      issue("INVALID_VERSION", "API version must be MAJOR.MINOR.PATCH.", "version"),
    );
  }
  if (
    typeof value.basePath !== "string" ||
    !value.basePath.startsWith("/") ||
    /\s/.test(value.basePath)
  ) {
    issues.push(
      issue("INVALID_BASE_PATH", "API basePath must start with '/' and contain no spaces.", "basePath"),
    );
  }

  const endpoints = value.endpoints;
  if (!Array.isArray(endpoints) || endpoints.length === 0) {
    issues.push(issue("NO_ENDPOINTS", "API must define at least one endpoint.", "endpoints"));
    return issues;
  }

  const seenIds = new Set<string>();
  for (const raw of endpoints) {
    if (!isRecord(raw)) {
      issues.push(issue("INVALID_ENDPOINT", "Each endpoint must be an object.", "endpoints"));
      continue;
    }
    const endpointId = typeof raw.id === "string" ? raw.id : "";
    if (endpointId === "" || seenIds.has(endpointId)) {
      issues.push(
        issue("INVALID_ENDPOINT_ID", `Duplicate or missing endpoint id: ${endpointId}`, "id"),
      );
    }
    seenIds.add(endpointId);
    if (typeof raw.name !== "string" || raw.name.trim() === "") {
      issues.push(issue("INVALID_ENDPOINT_NAME", `Endpoint ${endpointId} needs a name.`, "name"));
    }
    if (typeof raw.method !== "string" || !HTTP_METHODS.has(raw.method)) {
      issues.push(
        issue("INVALID_METHOD", `Endpoint ${endpointId} has an unsupported method.`, "method"),
      );
    }
    if (typeof raw.path !== "string" || !raw.path.startsWith("/")) {
      issues.push(
        issue("INVALID_PATH", `Endpoint ${endpointId} path must start with '/'.`, "path"),
      );
    }

    const wf = raw.workflow;
    if (!isRecord(wf) || !Array.isArray(wf.nodes) || !Array.isArray(wf.edges)) {
      issues.push(
        issue("INVALID_WORKFLOW", `Endpoint ${endpointId} needs nodes[] and edges[].`, "workflow"),
      );
      continue;
    }
    const workflow: WorkflowDefinition = {
      nodes: wf.nodes as WorkflowDefinition["nodes"],
      edges: wf.edges as WorkflowDefinition["edges"],
    };
    issues.push(...validateWorkflow(workflow));
  }
  return issues;
}

/**
 * A stored schema must be an object describing object-shaped data: either
 * `type: "object"`, a `properties` map or a `$ref`. Errors never echo values.
 */
export function validateSchemaJson(value: unknown): ValidationIssue[] {
  if (!isRecord(value)) {
    return [issue("INVALID_SCHEMA", "schemaJson must be an object.", "schemaJson")];
  }
  const hasObjectType = value.type === "object";
  const hasProperties = isRecord(value.properties);
  const hasRef = typeof value.$ref === "string" && value.$ref.trim() !== "";
  if (!hasObjectType && !hasProperties && !hasRef) {
    return [
      issue(
        "INVALID_SCHEMA",
        'schemaJson must define type "object", a "properties" object, or a "$ref".',
        "schemaJson",
      ),
    ];
  }
  return [];
}

/** UTC minute bucket used as the rate-limit counter key (never a raw key). */
function utcMinuteBucket(now = Date.now()): string {
  return new Date(Math.floor(now / 60_000) * 60_000).toISOString();
}

function bumpPatch(version: string): string {
  const match = VERSION_PATTERN.exec(version);
  if (!match) return "1.0.1";
  return `${match[1]}.${match[2]}.${Number(match[3]) + 1}`;
}

function selectEndpoint(
  api: ApiDefinition,
  requestedId: unknown,
): EndpointDefinition | undefined {
  if (typeof requestedId !== "string" || requestedId === "") return api.endpoints[0];
  return api.endpoints.find((endpoint) => endpoint.id === requestedId);
}

async function readJson(c: AppContext): Promise<unknown> {
  try {
    return await c.req.json();
  } catch {
    return undefined;
  }
}

function jsonError(c: AppContext, status: number, error: string, issues?: ValidationIssue[]) {
  return c.json(
    { error, ...(issues === undefined ? {} : { issues }) },
    status as 400 | 404 | 409 | 422 | 500,
  );
}

/** Query strings and fragments can carry secrets; only the path is persisted. */
function telemetryPath(value: unknown): string | null {
  if (typeof value !== "string" || value.trim() === "") return null;
  return value.split(/[?#]/, 1)[0] || null;
}

/** Uses the runtime's structured error code when it provides one. */
function executionErrorCode(result: ExecutionResult): string | null {
  if (result.status < 400) return null;
  const body: unknown = result.body;
  if (isRecord(body) && isRecord(body.error) && typeof body.error.code === "string") {
    return body.error.code;
  }
  return `HTTP_${result.status}`;
}

/** Human-readable error for traces; never a stack trace or raw secret. */
function executionErrorMessage(body: unknown): string | null {
  if (isRecord(body)) {
    if (isRecord(body.error) && typeof body.error.message === "string") {
      return body.error.message;
    }
    if (typeof body.message === "string") return body.message;
    if (typeof body.error === "string") return body.error;
  }
  return null;
}

function trimmedHeader(value: string | undefined): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed === "" ? null : trimmed;
}

/** Best-effort socket address when no proxy header is present. */
function socketAddress(c: AppContext): string | null {
  const env: unknown = c.env;
  if (isRecord(env) && isRecord(env.incoming) && isRecord(env.incoming.socket)) {
    const address = env.incoming.socket.remoteAddress;
    if (typeof address === "string" && address.trim() !== "") return address.trim();
  }
  const raw: unknown = c.req.raw;
  if (isRecord(raw) && isRecord(raw.socket)) {
    const address = raw.socket.remoteAddress;
    if (typeof address === "string" && address.trim() !== "") return address.trim();
  }
  return null;
}

/** Client IP from the usual reverse-proxy headers, then the socket address. */
function requestSourceIp(c: AppContext): string | null {
  const forwarded = trimmedHeader(c.req.header("x-forwarded-for"));
  if (forwarded) return forwarded.split(",")[0]?.trim() || null;
  return (
    trimmedHeader(c.req.header("cf-connecting-ip")) ??
    trimmedHeader(c.req.header("x-real-ip")) ??
    socketAddress(c)
  );
}

/** Strict, bounded `?limit=` parsing used by the telemetry listing route. */
function parseLimit(value: string | undefined): number | null {
  if (value === undefined || value === "") return 100;
  if (!/^\d+$/.test(value)) return null;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1) return null;
  return Math.min(parsed, 1000);
}

/** Maps config validation to the same issue shape used elsewhere in the API. */
function configIssues(issues: ConfigIssue[]): ValidationIssue[] {
  return issues.map((entry) => ({
    code: "INVALID_CONFIG",
    message: entry.message,
    field: entry.field,
  }));
}

function isExecutionResult(value: unknown): value is ExecutionResult {
  return (
    isRecord(value) &&
    typeof value.status === "number" &&
    "body" in value &&
    isRecord(value.headers) &&
    isRecord(value.steps) &&
    Array.isArray(value.events)
  );
}

async function readResponsePayload(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    try {
      const text = await response.text();
      if (text.startsWith("{") || text.startsWith("[")) return JSON.parse(text);
      return text;
    } catch {
      return null;
    }
  }
}

/**
 * Optional delegation to a running runtime. A control-plane-compatible
 * `/apis/:id/execute` endpoint is tried first; runtimes implementing only the
 * `/r/{path}` contract are supported as a second choice. Any failure falls
 * back to the in-process reference executor.
 */
async function proxyExecute(
  runtimeUrl: string,
  apiId: string,
  body: Record<string, unknown>,
  request: ExecutionRequest,
  plan: RuntimePlan,
): Promise<ExecutionResult | null> {
  const base = runtimeUrl.replace(/\/+$/, "");
  const candidates: Array<{ url: string; payload: unknown }> = [
    { url: `${base}/apis/${encodeURIComponent(apiId)}/execute`, payload: body },
    { url: `${base}/r${request.path ?? "/"}`, payload: body },
    { url: `${base}/execute`, payload: { plan, request } },
  ];
  for (const { url, payload } of candidates) {
    try {
      const response = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(PROXY_TIMEOUT_MS),
      });
      if (!response.ok) continue;
      const resultPayload = await readResponsePayload(response);
      if (isExecutionResult(resultPayload)) return resultPayload;
      if (url.includes("/r/")) {
        return {
          status: response.status,
          headers: Object.fromEntries(response.headers.entries()),
          body: resultPayload,
          steps: {},
          events: [],
        };
      }
    } catch {
      // Try the next candidate, then the local executor.
    }
  }
  return null;
}

export interface CreateAppOptions {
  /** Runtime delegate base URL; defaults to process.env.RUNTIME_URL. */
  runtimeUrl?: string;
}

/** Builds the Hono application around a Store (no port binding required). */
/**
 * Applies the endpoint's documented JSON body schema to the compiled plan so
 * request validation happens at runtime, not only in the editor.
 */
function applyBodySchema<T extends RuntimePlan>(plan: T, endpoint: EndpointDefinition): T {
  const request = (endpoint as unknown as { request?: { bodySchema?: unknown; body?: unknown } }).request;
  const schema = request?.bodySchema ?? request?.body;
  if (!schema || typeof schema !== "object" || Array.isArray(schema)) return plan;
  const steps = plan.steps.map((step) => ({ ...step, config: { ...(step.config ?? {}) } }));
  const triggerIndex = steps.findIndex((step) => step.type === "http-trigger");
  if (triggerIndex < 0) return plan;
  const existing = steps.find((step) => step.type === "validate");
  if (existing) {
    if (!existing.config.schema) existing.config.schema = schema;
    return { ...plan, steps };
  }
  const step = {
    id: "__request-schema",
    type: "validate" as const,
    config: { schema, source: "body" },
    next: steps[triggerIndex]!.next,
  };
  steps[triggerIndex]!.next = step.id;
  steps.splice(triggerIndex + 1, 0, step);
  return { ...plan, steps };
}

setQueryFactory(createDatabaseHandler);

export function createApp(store: Store, options: CreateAppOptions = {}) {
  const app = new Hono<AppEnv>();
  /** In-memory SSE subscribers, notified after every persisted event. */
  const subscribers = new Set<(event: ControlPlaneEvent) => void>();

  const broadcast = (event: ControlPlaneEvent): void => {
    for (const listener of subscribers) {
      try {
        listener(event);
      } catch {
        subscribers.delete(listener);
      }
    }
  };

  const record = (
    input: Parameters<Store["appendEvent"]>[0],
  ): ControlPlaneEvent => {
    const event = store.appendEvent(input);
    broadcast(event);
    return event;
  };
  /** Persists and streams a lifecycle event (same public, sensitive-free shape). */
  const emit = (event: ControlPlaneEvent) => {
    const saved = record(event);
    const workspaceId = store.getApiRecord(event.apiId)?.workspace_id ?? undefined;
    if (workspaceId) {
      dispatchWebhooks(store, workspaceId, saved);
      if (store.isAppInstalled(workspaceId, "audit-logger")) {
        store.appendAudit({
          workspaceId,
          actorId: "market-app",
          action: `app.audit.${saved.type}`,
          target: `api:${saved.apiId}`,
        });
      }
      if (saved.type !== "alert" && event.status !== undefined && event.status >= 400 && store.isAppInstalled(workspaceId, "error-alert")) {
        record({ type: "alert", apiId: event.apiId, status: event.status, payload: { source: saved.type } });
      }
    }
    return saved;
  };
  const retentionDays = Number(process.env.EXECUTION_RETENTION_DAYS ?? "90");
  if (Number.isFinite(retentionDays) && retentionDays > 0) {
    store.deleteExecutionsBefore(new Date(Date.now() - retentionDays * 86_400_000).toISOString());
  }
  const automationTimer = setInterval(() => void runDueSchedules(store), 60_000);
  automationTimer.unref?.();
  const responseCache = new Map<string, { expires: number; body: unknown }>();
  const endpointQuotas = new Map<string, { minute: number; count: number }>();

  const bearerToken = (c: AppContext): string | null => {
    const header = c.req.header("authorization");
    if (!header || !/^Bearer\s+/i.test(header)) return null;
    return header.replace(/^Bearer\s+/i, "").trim() || null;
  };

  const resolveAuth = (c: AppContext): AuthContext | null => {
    const token = bearerToken(c);
    if (!token) return null;
    const user = store.resolveSession(token);
    if (!user) return null;
    return { user, memberships: store.listMembershipsForUser(user.id) };
  };

  /** Bearer-token middleware: attaches the user and workspace memberships. */
  const auth: MiddlewareHandler<AppEnv> = async (c, next) => {
    if (!bearerToken(c)) return jsonError(c, 401, "Authentication required.");
    const authContext = resolveAuth(c);
    if (!authContext) return jsonError(c, 401, "Invalid or expired token.");
    c.set("auth", authContext);
    await next();
  };

  /** Reusable workspace role gate. Returns 401 unauthenticated, 403 otherwise. */
  const requireRole = (
    workspaceId: string,
    ...roles: Role[]
  ): MiddlewareHandler<AppEnv> => {
    return async (c, next) => {
      const authContext = c.get("auth");
      if (!authContext) return jsonError(c, 401, "Authentication required.");
      const role = store.getMembership(workspaceId, authContext.user.id);
      if (!role || !roles.includes(role)) {
        return jsonError(c, 403, "Insufficient permissions.");
      }
      await next();
    };
  };

  /** Role gate for a route whose :id is the workspace id. */
  const requireWorkspaceRole = (
    ...roles: Role[]
  ): MiddlewareHandler<AppEnv> => {
    return async (c, next) =>
      requireRole(c.req.param("id"), ...roles)(c, next);
  };

  /** Role gate for a route whose :id is a project id (workspace inferred). */
  const requireProjectRole = (
    ...roles: Role[]
  ): MiddlewareHandler<AppEnv> => {
    return async (c, next) => {
      const project = store.getProject(c.req.param("id"));
      if (!project) return jsonError(c, 404, "Project not found.");
      return requireRole(project.workspace_id, ...roles)(c, next);
    };
  };

  /** Role gate for a route whose :id is an environment id. */
  const requireEnvironmentRole = (
    ...roles: Role[]
  ): MiddlewareHandler<AppEnv> => {
    return async (c, next) => {
      const environment = store.getEnvironment(c.req.param("id"));
      if (!environment) return jsonError(c, 404, "Environment not found.");
      const project = store.getProject(environment.project_id);
      if (!project) return jsonError(c, 404, "Project not found.");
      return requireRole(project.workspace_id, ...roles)(c, next);
    };
  };

  /** Role gate for a route whose :id is an API key id. */
  const requireApiKeyRole = (
    ...roles: Role[]
  ): MiddlewareHandler<AppEnv> => {
    return async (c, next) => {
      const key = store.getApiKey(c.req.param("id"));
      if (!key) return jsonError(c, 404, "API key not found.");
      return requireRole(key.workspace_id, ...roles)(c, next);
    };
  };

  /** Role gate for a route whose :id is an integration connection id. */
  const requireConnectionRole = (
    ...roles: Role[]
  ): MiddlewareHandler<AppEnv> => {
    return async (c, next) => {
      const connection = store.getConnection(c.req.param("id"));
      if (!connection) return jsonError(c, 404, "Connection not found.");
      const project = store.getProject(connection.project_id);
      if (!project || project.workspace_id !== connection.workspace_id) {
        return jsonError(c, 404, "Connection not found.");
      }
      return requireRole(connection.workspace_id, ...roles)(c, next);
    };
  };

  /** Role gate for a route whose :id is an API id (ownership comes from the API). */
  const requireApiRole = (...roles: Role[]): MiddlewareHandler<AppEnv> => {
    return async (c, next) => {
      const authContext = c.get("auth");
      if (!authContext) return jsonError(c, 401, "Authentication required.");
      const record = store.getApiRecord(c.req.param("id"));
      if (!record) return jsonError(c, 404, "API not found.");
      if (!record.workspace_id) return jsonError(c, 403, "Insufficient permissions.");
      const role = store.getMembership(record.workspace_id, authContext.user.id);
      if (!role || !roles.includes(role)) {
        return jsonError(c, 403, "Insufficient permissions.");
      }
      c.set("api", record);
      await next();
    };
  };

  /** Role gate for a route whose :id is a plan id. */
  const requirePlanRole = (...roles: Role[]): MiddlewareHandler<AppEnv> => {
    return async (c, next) => {
      const plan = store.getPlan(c.req.param("id"));
      if (!plan) return jsonError(c, 404, "Plan not found.");
      return requireRole(plan.workspace_id, ...roles)(c, next);
    };
  };

  /** Role gate for a route whose :id is a schema id. */
  const requireSchemaRole = (...roles: Role[]): MiddlewareHandler<AppEnv> => {
    return async (c, next) => {
      const schema = store.getSchema(c.req.param("id"));
      if (!schema) return jsonError(c, 404, "Schema not found.");
      return requireRole(schema.workspace_id, ...roles)(c, next);
    };
  };

  /** Role gate for a route whose :id is a subscription id. */
  const requireSubscriptionRole = (...roles: Role[]): MiddlewareHandler<AppEnv> => {
    return async (c, next) => {
      const subscription = store.getSubscription(c.req.param("id"));
      if (!subscription) return jsonError(c, 404, "Subscription not found.");
      const key = store.getApiKey(subscription.api_key_id);
      if (!key) return jsonError(c, 404, "Subscription not found.");
      return requireRole(key.workspace_id, ...roles)(c, next);
    };
  };

  /**
   * Execution accepts either a workspace bearer token or a consumer API key.
   * A presented key is resolved by hash and scoped to the API's workspace; the
   * plaintext key is never stored in the context, logged or persisted.
   */
  const requireExecuteAccess: MiddlewareHandler<AppEnv> = async (c, next) => {
    const presented = c.req.header("x-api-key");
    const jwt = bearerToken(c);
    if (presented === undefined || presented.trim() === "") {
      if (jwt) {
        const consumer = verifyConsumerToken(jwt);
        if (consumer) {
          const apiRecord = store.getApiRecord(c.req.param("id"));
          if (!apiRecord) return jsonError(c, 404, "API not found.");
          if (apiRecord.workspace_id !== consumer.workspaceId) {
            return jsonError(c, 403, "Insufficient permissions.");
          }
          if (apiRecord.project_id && apiRecord.project_id !== consumer.projectId) {
            return jsonError(c, 403, "Insufficient permissions.");
          }
          c.set("api", apiRecord);
          c.set("consumerScopes", consumer.scopes);
          await next();
          return;
        }
      }
      const authContext = resolveAuth(c);
      if (!authContext) {
        return bearerToken(c)
          ? jsonError(c, 401, "Invalid or expired token.")
          : jsonError(c, 401, "Authentication required.");
      }
      c.set("auth", authContext);
      return requireApiRole(...ROLE_SETS.projectWrite)(c, next);
    }
    const keyHash = hashSecret(presented.trim());
    const key = store.getApiKeyByHash(keyHash);
    if (!key || Number(key.revoked) === 1) {
      return jsonError(c, 401, "Invalid or revoked API key.");
    }
    const apiRecord = store.getApiRecord(c.req.param("id"));
    if (!apiRecord) return jsonError(c, 404, "API not found.");
    if (!apiRecord.workspace_id || apiRecord.workspace_id !== key.workspace_id) {
      return jsonError(c, 403, "Insufficient permissions.");
    }
    if (apiRecord.project_id && apiRecord.project_id !== key.project_id) {
      return jsonError(c, 403, "Insufficient permissions.");
    }
    c.set("api", apiRecord);
    c.set("apiKeyId", key.id);
    c.set("apiKeyHash", keyHash);
    await next();
  };

  /** Workspace/project ids are accepted in either the JSON body or the query. */
  const requestedIds = (
    body: unknown,
    c: AppContext,
  ): { workspaceId?: string; projectId?: string } => {
    const pick = (key: "workspaceId" | "projectId"): string | undefined => {
      if (isRecord(body) && typeof body[key] === "string" && body[key] !== "") {
        return body[key] as string;
      }
      return c.req.query(key) || undefined;
    };
    return { workspaceId: pick("workspaceId"), projectId: pick("projectId") };
  };

  const auditApi = (c: AppContext, record: ApiRecord, action: string): void => {
    const workspaceId = record.workspace_id;
    if (!workspaceId) return;
    store.appendAudit({
      workspaceId,
      actorId: c.get("auth")!.user.id,
      action,
      target: `api:${record.definition.id}`,
    });
  };

  const auditProject = (c: AppContext, project: Project, action: string, target: string): void => {
    store.appendAudit({
      workspaceId: project.workspace_id,
      actorId: c.get("auth")!.user.id,
      action,
      target,
    });
  };

  /** Every connection field returned by an HTTP route is whitelisted/masked. */
  const publicConnection = (connection: Connection): Record<string, unknown> => ({
    id: connection.id,
    workspaceId: connection.workspace_id,
    projectId: connection.project_id,
    type: connection.type,
    name: connection.name,
    config: publicConfig(connection.type, connection.config),
    hint: connectionHint(connection.type, connection.config),
    createdAt: connection.created_at,
    // snake_case aliases keep the response consistent with the older endpoints.
    workspace_id: connection.workspace_id,
    project_id: connection.project_id,
    created_at: connection.created_at,
  });

  /** Variable values are masked even for owners; only a hint is exposed. */
  const publicVariable = (variable: EnvironmentVariable): Record<string, unknown> => ({
    id: variable.id,
    projectId: variable.project_id,
    project_id: variable.project_id,
    environment: variable.environment,
    key: variable.key,
    value: maskSecret(variable.value),
    updatedAt: variable.updated_at,
    updated_at: variable.updated_at,
  });

  const corsOrigins = (process.env.CORS_ORIGIN ?? "")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);
  app.use(
    "*",
    cors({
      origin: corsOrigins.length > 0 ? corsOrigins : "*",
      allowHeaders: ["authorization", "content-type", "x-api-key"],
      exposeHeaders: ["x-request-id", "x-api-studio-runtime"],
    }),
  );

  app.post("/internal/code", async (c) => {
    const token = process.env.INTERNAL_API_TOKEN;
    if (!token || c.req.header("x-api-studio-internal") !== token) {
      return jsonError(c, 404, "Not found.");
    }
    const body = (await readJson(c)) ?? {};
    const input = isRecord(body) ? body : {};
    if (typeof input.source !== "string") return jsonError(c, 422, "source is required.");
    try {
      const result = await createCodeExecutor()({
        source: input.source,
        timeoutMs: Math.min(Math.max(Number(input.timeoutMs ?? 50) || 50, 1), 100),
        input: isRecord(input.input) ? input.input : {},
      });
      return c.json(result);
    } catch (error) {
      return jsonError(c, 422, error instanceof Error ? error.message : "Code execution failed.");
    }
  });

  app.get("/health", (c) => c.json({ ok: true }));

  /* APIs belong to a workspace/project and every route is role-gated. */
  app.get("/apis", auth, (c) => {
    const authContext = c.get("auth")!;
    const workspaceId = c.req.query("workspaceId");
    if (workspaceId !== undefined) {
      if (!store.getWorkspace(workspaceId)) return jsonError(c, 404, "Workspace not found.");
      const role = store.getMembership(workspaceId, authContext.user.id);
      if (!role || !ROLE_SETS.read.includes(role)) {
        return jsonError(c, 403, "Insufficient permissions.");
      }
      const apis = store.listApisForWorkspace(workspaceId);
      const projectId = c.req.query("projectId");
      return c.json(
        projectId
          ? apis.filter((api) => store.getApiRecord(api.id)?.project_id === projectId)
          : apis,
      );
    }
    const allowed = authContext.memberships
      .filter((membership) => ROLE_SETS.read.includes(membership.role))
      .map((membership) => membership.workspace_id);
    if (allowed.length === 0) return jsonError(c, 403, "Insufficient permissions.");
    return c.json(
      store
        .listApiRecords()
        .filter((record) => record.workspace_id !== null && allowed.includes(record.workspace_id))
        .map((record) => record.definition),
    );
  });

  app.post("/apis", auth, async (c) => {
    const value = await readJson(c);
    if (value === undefined) return jsonError(c, 400, "Invalid JSON body.");
    const issues = validateApiDefinition(value);
    if (issues.length > 0) return jsonError(c, 422, "Invalid API definition.", issues);
    const { workspaceId, projectId } = requestedIds(value, c);
    if (!workspaceId || !store.getWorkspace(workspaceId)) {
      return jsonError(c, 404, "Workspace not found.");
    }
    const project = projectId ? store.getProject(projectId) : null;
    if (!project || project.workspace_id !== workspaceId) {
      return jsonError(c, 404, "Project not found.");
    }
    const role = store.getMembership(workspaceId, c.get("auth")!.user.id);
    if (!role || !ROLE_SETS.projectWrite.includes(role)) {
      return jsonError(c, 403, "Insufficient permissions.");
    }
    const { workspaceId: _workspaceId, projectId: _projectId, ...definition } =
      value as ApiDefinition & { workspaceId?: unknown; projectId?: unknown };
    if (store.getApi(definition.id)) return jsonError(c, 409, "API already exists.");
    const created = store.createApi(definition as ApiDefinition, {
      workspaceId,
      projectId: project.id,
      ownerId: c.get("auth")!.user.id,
    });
    auditApi(c, store.getApiRecord(created.id)!, "api.created");
    return c.json(created, 201);
  });

  app.get("/apis/:id", auth, requireApiRole(...ROLE_SETS.read), (c) => {
    return c.json(c.get("api")!.definition);
  });

  app.get("/apis/:id/versions", auth, requireApiRole(...ROLE_SETS.read), (c) => {
    const record = c.get("api")!;
    return c.json(
      store.listVersions(record.definition.id).map((version) => ({
        id: version.id,
        planId: version.plan.id,
        version: version.version,
        environment: version.environment,
        active: version.active,
        deprecated: version.deprecated,
        retired: version.retired,
        published_at: version.published_at,
      })),
    );
  });

  app.put("/apis/:id", auth, requireApiRole(...ROLE_SETS.projectWrite), async (c) => {
    const record = c.get("api")!;
    const id = record.definition.id;
    const value = await readJson(c);
    if (value === undefined) return jsonError(c, 400, "Invalid JSON body.");
    if (isRecord(value) && typeof value.workspaceId === "string" && value.workspaceId !== record.workspace_id) {
      return jsonError(c, 403, "Insufficient permissions.");
    }
    const issues = validateApiDefinition(value);
    if (issues.length > 0) return jsonError(c, 422, "Invalid API definition.", issues);
    const { workspaceId: _workspaceId, projectId: _projectId, ...rest } =
      value as ApiDefinition & { workspaceId?: unknown; projectId?: unknown };
    const updated = store.updateApi(id, { ...(rest as ApiDefinition), id })!;
    auditApi(c, record, "api.updated");
    return c.json(updated);
  });

  app.delete("/apis/:id", auth, requireApiRole(...ROLE_SETS.projectDelete), (c) => {
    const record = c.get("api")!;
    if (!store.deleteApi(record.definition.id)) return jsonError(c, 404, "API not found.");
    auditApi(c, record, "api.deleted");
    return c.body(null, 204);
  });

  app.post("/apis/:id/validate", auth, requireApiRole(...ROLE_SETS.read), (c) => {
    return c.json({ issues: validateApiDefinition(c.get("api")!.definition) });
  });

  app.post("/apis/:id/compile", auth, requireApiRole(...ROLE_SETS.read), async (c) => {
    const api = c.get("api")!.definition;
    const body = (await readJson(c)) ?? {};
    const endpointId = isRecord(body) ? body.endpointId ?? c.req.query("endpointId") : undefined;
    const endpoint = selectEndpoint(api, endpointId);
    if (!endpoint) return jsonError(c, 404, "Endpoint not found.");
    const result = compileWorkflow(endpoint.workflow, {
      apiId: api.id,
      endpointId: endpoint.id,
      version: api.version,
      method: endpoint.method,
      path: endpoint.path,
    });
    if (result.issues.length > 0 || !result.plan) {
      return jsonError(c, 422, "Invalid workflow.", result.issues);
    }
    return c.json({ plan: applyBodySchema(result.plan!, endpoint), issues: [] });
  });

  app.post("/apis/:id/test", auth, requireApiRole(...ROLE_SETS.read), async (c) => {
    const id = c.req.param("id");
    const record = c.get("api")!;
    const api = record.definition;
    const raw = (await readJson(c)) ?? {};
    const input = isRecord(raw) ? raw : {};
    const endpoint = selectEndpoint(api, input.endpointId);
    if (!endpoint) return jsonError(c, 404, "Endpoint not found.");
    const compiled = compileWorkflow(endpoint.workflow, {
      apiId: api.id,
      endpointId: endpoint.id,
      version: api.version,
      method: endpoint.method,
      path: endpoint.path,
    });
    if (compiled.issues.length > 0 || !compiled.plan) {
      return jsonError(c, 422, "Invalid workflow.", compiled.issues);
    }
    const request: ExecutionRequest = {
      method: typeof input.method === "string" ? input.method : endpoint.method,
      path: typeof input.path === "string" ? input.path : endpoint.path,
      headers: isRecord(input.headers) ? (input.headers as Record<string, string>) : {},
      ...(isRecord(input.params) ? { params: input.params as Record<string, string> } : {}),
      body: input.body,
    };
    const requestId = randomUUID();
    const startedAt = performance.now();
    const result = await executePlan(applyBodySchema(compiled.plan, endpoint), request, {
      database: createDatabaseHandler(store, record.workspace_id ?? null),
      codeExecutor: createCodeExecutor(),
    });
    const environment = canonicalEnvironment(
      input.environment ?? c.req.query("environment") ?? "development",
    );
    emit({
      type: "executed",
      apiId: id,
      status: result.status,
      payload: { endpointId: endpoint.id, planId: compiled.plan.id },
    });
    const durationMs = performance.now() - startedAt;
    const params = isRecord(input.params) ? input.params : {};
    const details: ExecutionDetails = {
      id: requestId,
      traceId: requestId,
      apiId: id,
      workspaceId: record.workspace_id ?? null,
      endpointId: endpoint.id,
      environment: environment ?? null,
      method: request.method,
      request: {
        method: "POST",
        path: `/apis/${id}/test`,
        query: {},
        headers: {},
        executionHeaders: request.headers,
        params,
        body: input.body ?? null,
        sourceIp: null,
        userAgent: null,
      },
      response: {
        status: result.status,
        transportStatus: 200,
        headers: result.headers,
        body: result.body,
      },
      steps: result.steps,
      events: result.events,
      error:
        result.status >= 400
          ? { code: executionErrorCode(result), message: executionErrorMessage(result.body) }
          : null,
      durationMs,
      at: new Date().toISOString(),
    };
    store.recordExecution({
      id: requestId,
      traceId: requestId,
      apiId: id,
      workspaceId: record.workspace_id ?? undefined,
      endpointId: endpoint.id,
      environment: environment ?? undefined,
      method: request.method,
      path: request.path,
      status: result.status,
      durationMs,
      errorCode: executionErrorCode(result),
      details,
    });
    return c.json({
      requestId,
      status: result.status,
      headers: result.headers,
      body: result.body,
      steps: result.steps,
      events: result.events,
    });
  });

  app.post("/apis/:id/publish", auth, requireApiRole(...ROLE_SETS.publish), async (c) => {
    const apiRecord = c.get("api")!;
    const api = apiRecord.definition;
    const body = (await readJson(c)) ?? {};
    const input = isRecord(body) ? body : {};
    const ids = requestedIds(body, c);
    if (ids.workspaceId && ids.workspaceId !== apiRecord.workspace_id) {
      return jsonError(c, 403, "Insufficient permissions.");
    }
    if (ids.projectId && ids.projectId !== apiRecord.project_id) {
      return jsonError(c, 403, "Insufficient permissions.");
    }
    const environmentName = canonicalEnvironment(input.environment ?? c.req.query("environment"));
    if (!environmentName) return jsonError(c, 422, "Invalid environment.");
    const projectId =
      apiRecord.project_id ?? store.listProjects(apiRecord.workspace_id!)[0]?.id ?? null;
    if (!projectId) return jsonError(c, 409, "API has no project.");
    const environment = store.resolveEnvironment(projectId, environmentName);
    if (!environment) return jsonError(c, 404, "Environment not found.");

    const issues = validateApiDefinition(api);
    if (issues.length > 0) return jsonError(c, 422, "Invalid API definition.", issues);
    const endpoint = selectEndpoint(api, input.endpointId ?? c.req.query("endpointId"));
    if (!endpoint) return jsonError(c, 404, "Endpoint not found.");
    const version = bumpPatch(api.version);
    const result = compileWorkflow(endpoint.workflow, {
      apiId: api.id,
      endpointId: endpoint.id,
      version,
      method: endpoint.method,
      path: endpoint.path,
    });
    // Nothing is persisted until validation and compilation have succeeded.
    if (result.issues.length > 0 || !result.plan) {
      return jsonError(c, 422, "Invalid workflow.", result.issues);
    }
    store.saveVersion({
      apiId: api.id,
      version,
      environment: environmentName,
      plan: applyBodySchema(result.plan!, endpoint),
    });
    store.updateApi(api.id, { ...api, version });
    emit({
      type: "published",
      apiId: api.id,
      payload: { version, planId: result.plan.id, environment: environmentName },
    });
    auditApi(c, apiRecord, "api.published");
    return c.json({ version, plan: result.plan, environment: environmentName });
  });

  app.post("/apis/:id/rollback", auth, requireApiRole(...ROLE_SETS.lifecycle), async (c) => {
    const apiRecord = c.get("api")!;
    const body = (await readJson(c)) ?? {};
    const input = isRecord(body) ? body : {};
    if (typeof input.version !== "string" || input.version.trim() === "") {
      return jsonError(c, 422, "Version is required.");
    }
    const environmentName = canonicalEnvironment(input.environment ?? c.req.query("environment"));
    if (!environmentName) return jsonError(c, 422, "Invalid environment.");
    const existing =
      store.getVersion(apiRecord.definition.id, input.version, environmentName) ??
      store.getVersion(apiRecord.definition.id, input.version);
    if (!existing) return jsonError(c, 404, "Version not found.");
    const activated = store.activateVersion(
      existing.api_id,
      existing.version,
      existing.environment,
    )!;
    emit({
      type: "rollback",
      apiId: existing.api_id,
      payload: { version: activated.version, environment: activated.environment },
    });
    auditApi(c, apiRecord, "api.rollback");
    return c.json({
      version: activated.version,
      plan: activated.plan,
      environment: activated.environment,
    });
  });

  app.post("/apis/:id/promote", auth, requireApiRole(...ROLE_SETS.lifecycle), async (c) => {
    const apiRecord = c.get("api")!;
    const body = (await readJson(c)) ?? {};
    const input = isRecord(body) ? body : {};
    if (typeof input.version !== "string" || input.version.trim() === "") {
      return jsonError(c, 422, "Version is required.");
    }
    const from = canonicalEnvironment(input.from ?? c.req.query("from"));
    const to = canonicalEnvironment(input.to ?? c.req.query("to"));
    if (!from || !to) return jsonError(c, 422, "Source and target environments are required.");
    if (from === to) return jsonError(c, 422, "Source and target environments must differ.");
    const source =
      store.getVersion(apiRecord.definition.id, input.version, from) ??
      store.getVersion(apiRecord.definition.id, input.version);
    if (!source) return jsonError(c, 404, "Version not found.");
    const projectId =
      apiRecord.project_id ?? store.listProjects(apiRecord.workspace_id!)[0]?.id ?? null;
    if (!projectId || !store.resolveEnvironment(projectId, to)) {
      return jsonError(c, 404, "Environment not found.");
    }
    // Promotion copies the immutable plan; it performs no external calls.
    const promoted = store.saveVersion({
      apiId: source.api_id,
      version: source.version,
      environment: to,
      plan: source.plan,
    })!;
    emit({
      type: "promotion",
      apiId: source.api_id,
      payload: { version: source.version, from, to },
    });
    auditApi(c, apiRecord, "api.promotion");
    return c.json({ version: promoted.version, plan: promoted.plan, from, to });
  });

  const versionMutation = (
    kind: "deprecate" | "retire",
  ): MiddlewareHandler<AppEnv> => {
    return async (c, next) => {
      const apiRecord = c.get("api")!;
      const body = (await readJson(c)) ?? {};
      const input = isRecord(body) ? body : {};
      const version = c.req.param("version");
      const environmentName = canonicalEnvironment(
        input.environment ?? c.req.query("environment"),
      );
      if (!environmentName) return jsonError(c, 422, "Invalid environment.");
      const existing =
        store.getVersion(apiRecord.definition.id, version, environmentName) ??
        store.getVersion(apiRecord.definition.id, version);
      if (!existing) return jsonError(c, 404, "Version not found.");
      const updated =
        kind === "deprecate"
          ? store.deprecateVersion(existing.api_id, version, existing.environment)
          : store.retireVersion(existing.api_id, version, existing.environment);
      emit({
        type: kind === "deprecate" ? "deprecated" : "retired",
        apiId: existing.api_id,
        payload: { version, environment: existing.environment },
      });
      auditApi(c, apiRecord, kind === "deprecate" ? "api.deprecated" : "api.retired");
      c.set("version", updated!);
      await next();
    };
  };

  app.post(
    "/apis/:id/versions/:version/deprecate",
    auth,
    requireApiRole(...ROLE_SETS.lifecycle),
    versionMutation("deprecate"),
    (c) => c.json(c.get("version")),
  );

  app.post(
    "/apis/:id/versions/:version/retire",
    auth,
    requireApiRole(...ROLE_SETS.lifecycle),
    versionMutation("retire"),
    (c) => c.json(c.get("version")),
  );

  app.post(
    "/apis/:id/versions/:version/deactivate",
    auth,
    requireApiRole(...ROLE_SETS.lifecycle),
    async (c) => {
      const apiRecord = c.get("api")!;
      const body = (await readJson(c)) ?? {};
      const input = isRecord(body) ? body : {};
      const environmentName = canonicalEnvironment(input.environment ?? c.req.query("environment"));
      if (!environmentName) return jsonError(c, 422, "Invalid environment.");
      const existing =
        store.getVersion(apiRecord.definition.id, c.req.param("version"), environmentName) ??
        store.getVersion(apiRecord.definition.id, c.req.param("version"));
      if (!existing) return jsonError(c, 404, "Version not found.");
      const updated = store.deactivateVersion(existing.api_id, existing.version, existing.environment)!;
      emit({
        type: "unpublished",
        apiId: existing.api_id,
        payload: { version: existing.version, environment: existing.environment },
      });
      auditApi(c, apiRecord, "api.unpublished");
      return c.json(updated);
    },
  );

  app.post("/apis/:id/execute", requireExecuteAccess, async (c) => {
    const id = c.req.param("id");
    const apiRecord = c.get("api")!;
    const requestId = randomUUID();
    const startedAt = performance.now();
    const raw = (await readJson(c)) ?? {};
    const body = isRecord(raw) ? raw : {};

    const selectedEndpoint = store
      .getApi(apiRecord.definition.id)
      ?.endpoints.find((endpoint) => endpoint.id === body.endpointId);
    const cacheTtl = Number(selectedEndpoint?.cacheTtlSeconds ?? 0);
    const quota = Number(selectedEndpoint?.quotaPerMinute ?? 0);
    const cacheKey = `${id}:${body.endpointId ?? ""}:${body.method ?? ""}:${body.path ?? ""}:${JSON.stringify(body.body ?? null)}`;
    const cached = responseCache.get(cacheKey);
    if (cacheTtl > 0 && cached && cached.expires > Date.now()) {
      return c.json({ ...(cached.body as object), requestId, cache: "hit" });
    }
    const keyId = c.get("apiKeyId");
    if (quota > 0 && keyId) {
      const minute = Math.floor(Date.now() / 60_000);
      const quotaKey = `${keyId}:${body.endpointId ?? ""}`;
      const current = endpointQuotas.get(quotaKey);
      const count = current?.minute === minute ? current.count + 1 : 1;
      endpointQuotas.set(quotaKey, { minute, count });
      if (count > quota) {
        return jsonError(c, 429, "Endpoint quota exceeded for the current minute.");
      }
    }

    const requiredScopes = selectedEndpoint?.scopes ?? [];
    if (requiredScopes.length > 0 && !c.get("auth")) {
      const keyId = c.get("apiKeyId");
      const granted = c.get("consumerScopes") ?? (keyId ? store.getApiKey(keyId)?.scopes ?? [] : []);
      if (!scopesSatisfy(granted, requiredScopes)) {
        return jsonError(c, 403, "Insufficient scopes for this endpoint.");
      }
    }

    let status = 500;
    let errorCode: string | null = "EXECUTION_ERROR";
    let runtime = "local";
    let codeFallback = false;
    let endpointId: string | undefined =
      typeof body.endpointId === "string" && body.endpointId !== ""
        ? body.endpointId
        : c.req.query("endpointId") || undefined;
    let environment: string | undefined;
    let method: string | undefined =
      typeof body.method === "string" ? body.method : undefined;
    let path: string | undefined = telemetryPath(body.path) ?? undefined;
    let response: Response = jsonError(c, 500, "Internal server error.");
    let resultSteps: Record<string, unknown> = {};
    let resultEvents: unknown[] = [];
    let responseBodySnapshot: unknown = null;
    let responseHeadersSnapshot: Record<string, string> = {};
    let resultStatus: number | null = null;

    // Consumer requests (x-api-key) need an active subscription and must stay
    // within the plan's per-minute quota. Only the key hash is ever used here.
    let preflight: Response | null = null;
    const apiKeyId = c.get("apiKeyId");
    const apiKeyHash = c.get("apiKeyHash");
    if (apiKeyId !== undefined && apiKeyHash !== undefined) {
      const subscription = store.getActiveSubscriptionForApiKey(apiKeyId);
      const plan = subscription ? store.getPlan(subscription.plan_id) : null;
      if (!plan) {
        status = 403;
        errorCode = "NO_ACTIVE_SUBSCRIPTION";
        preflight = c.json(
          {
            error: {
              code: "NO_ACTIVE_SUBSCRIPTION",
              message: "This API key has no active plan subscription.",
              traceId: requestId,
            },
          },
          403,
        );
      } else {
        const count = store.consumeRateLimit(apiKeyHash, utcMinuteBucket());
        if (count > plan.rate_limit) {
          status = 429;
          errorCode = "RATE_LIMIT_EXCEEDED";
          // Structured gateway error; the request id doubles as the trace id.
          preflight = c.json(
            {
              error: {
                code: "RATE_LIMIT_EXCEEDED",
                message: "Rate limit exceeded for the current minute.",
                traceId: requestId,
              },
            },
            429,
          );
        }
      }
    }

    const runPlan = async (basePlan: RuntimePlan): Promise<void> => {
      const endpoint = store.getApi(id)?.endpoints.find((item) => item.id === basePlan.endpointId);
      const plan = applyBodySchema({ ...basePlan }, endpoint ?? ({} as EndpointDefinition));
      if (typeof body.endpointId === "string" && body.endpointId !== plan.endpointId) {
        status = 404;
        errorCode = "ENDPOINT_NOT_FOUND";
        response = jsonError(c, 404, "Endpoint not found.");
        return;
      }
      const request: ExecutionRequest = {
        method: typeof body.method === "string" ? body.method : plan.method,
        path: typeof body.path === "string" ? body.path : plan.path,
        headers: isRecord(body.headers) ? (body.headers as Record<string, string>) : {},
        ...(isRecord(body.params) ? { params: body.params as Record<string, string> } : {}),
        body: body.body,
      };
      endpointId = plan.endpointId;
      method = request.method;
      path = telemetryPath(request.path) ?? undefined;

      const explicitRuntime = apiRecord.definition.runtime ?? "local";
      runtime = explicitRuntime;
      const runtimeUrl =
        options.runtimeUrl ??
        (runtime === "rust"
          ? process.env.RUST_RUNTIME_URL ?? "http://localhost:8788"
          : runtime === "elixir"
            ? process.env.ELIXIR_RUNTIME_URL ?? "http://localhost:8789"
            : process.env.RUNTIME_URL);
      let result: ExecutionResult | null = null;
      const needsControlPlaneStep = plan.steps.some(
        (step) => step.type === "database-query" && typeof step.config?.connectionId === "string" && step.config.connectionId !== "",
      );
      if (!needsControlPlaneStep && (runtime !== "local" || options.runtimeUrl) && runtimeUrl) {
        result = await proxyExecute(runtimeUrl, id, body, request, plan);
      }
      if (needsControlPlaneStep) codeFallback = true;
      if (!result && explicitRuntime !== "local") {
        status = 502;
        errorCode = "RUNTIME_UNAVAILABLE";
        response = jsonError(c, 502, `The selected ${explicitRuntime} runtime is unavailable.`);
        return;
      }
      if (!result) {
        runtime = "local";
      }
      result ??= await executePlan(plan, request, {
        database: createDatabaseHandler(store, apiRecord.workspace_id ?? null),
        codeExecutor: createCodeExecutor(),
      });

      emit({
        type: "executed",
        apiId: id,
        status: result.status,
        // No request body or other sensitive data is persisted.
        payload: { endpointId: plan.endpointId, planId: plan.id },
      });
      if (cacheTtl > 0 && result.status < 400) {
        const payload = {
          status: result.status,
          headers: result.headers,
          body: result.body,
          steps: result.steps,
          events: result.events,
        };
        responseCache.set(cacheKey, { expires: Date.now() + cacheTtl * 1000, body: payload });
      }
      status = result.status;
      errorCode = executionErrorCode(result);
      resultStatus = result.status;
      resultSteps = isRecord(result.steps) ? result.steps : {};
      resultEvents = Array.isArray(result.events) ? result.events : [];
      responseBodySnapshot = result.body ?? null;
      responseHeadersSnapshot = isRecord(result.headers)
        ? Object.fromEntries(
            Object.entries(result.headers).filter(
              (entry): entry is [string, string] => typeof entry[1] === "string",
            ),
          )
        : {};
      response = c.json({
        requestId,
        status: result.status,
        headers: result.headers,
        body: result.body,
        steps: result.steps,
        events: result.events,
      });
    };

    if (preflight !== null) {
      response = preflight;
    } else {
      try {
        if (body.environment !== undefined) {
          const environmentName = canonicalEnvironment(body.environment);
          if (!environmentName) {
            status = 422;
            errorCode = "INVALID_ENVIRONMENT";
            response = jsonError(c, 422, "Invalid environment.");
          } else {
            environment = environmentName;
            const selected = store.getActiveVersion(id, environmentName)?.plan ?? null;
            if (!selected) {
              status = 422;
              errorCode = "NOT_PUBLISHED";
              response = jsonError(c, 422, "API has no published version.", [
                issue("NOT_PUBLISHED", "Publish the API before executing it."),
              ]);
            } else {
              await runPlan(selected);
            }
          }
        } else {
          const selected = store.getPublishedPlan(id);
          if (!selected) {
            status = 422;
            errorCode = "NOT_PUBLISHED";
            response = jsonError(c, 422, "API has no published version.", [
              issue("NOT_PUBLISHED", "Publish the API before executing it."),
            ]);
          } else {
            await runPlan(selected);
          }
        }
      } catch (error) {
        console.error(error);
        status = 500;
        errorCode = "EXECUTION_ERROR";
        response = jsonError(c, 500, "Internal server error.");
      }
    }

    // Early denials have no runtime result; reading a clone keeps the streamed
    // response intact for the caller while the trace records what was returned.
    let responseBody = responseBodySnapshot;
    if (responseBody === null) {
      try {
        responseBody = await readResponsePayload(response.clone());
      } catch {
        responseBody = null;
      }
    }
    const transportHeaders: Record<string, string> = {};
    for (const [key, value] of response.headers.entries()) transportHeaders[key] = value;
    const responseHeaders =
      Object.keys(responseHeadersSnapshot).length > 0 ? responseHeadersSnapshot : transportHeaders;

    // Query params come from the control-plane URL and from the target path;
    // secret-looking keys are masked by the store before the JSON is written.
    const query: Record<string, unknown> = { ...c.req.query() };
    const requestedPath = typeof body.path === "string" ? body.path : undefined;
    if (requestedPath !== undefined) {
      const question = requestedPath.indexOf("?");
      if (question >= 0) {
        for (const [key, value] of new URLSearchParams(requestedPath.slice(question + 1))) {
          query[key] = value;
        }
      }
    }
    const httpHeaders: Record<string, string> = {};
    for (const [key, value] of c.req.raw.headers.entries()) httpHeaders[key] = value;

    const details: ExecutionDetails = {
      id: requestId,
      traceId: requestId,
      apiId: id,
      workspaceId: apiRecord.workspace_id ?? null,
      endpointId: endpointId ?? null,
      environment: environment ?? null,
      method: method ?? null,
      request: {
        method: c.req.method,
        path: path ?? c.req.path,
        query,
        headers: httpHeaders,
        executionHeaders: isRecord(body.headers) ? body.headers : {},
        params: isRecord(body.params) ? body.params : {},
        body: body.body ?? null,
        sourceIp: requestSourceIp(c),
        userAgent: c.req.header("user-agent") ?? null,
      },
      response: {
        status: resultStatus ?? response.status,
        transportStatus: response.status,
        headers: responseHeaders,
        body: responseBody,
      },
      steps: resultSteps,
      events: resultEvents,
      error:
        errorCode === null
          ? null
          : { code: errorCode, message: executionErrorMessage(responseBody) },
      durationMs: performance.now() - startedAt,
      at: new Date().toISOString(),
    };

    // One row per request, including rejected executions. The store redacts
    // and bounds the trace before it reaches disk.
    store.recordExecution({
      id: requestId,
      traceId: requestId,
      apiId: id,
      workspaceId: apiRecord.workspace_id ?? undefined,
      endpointId,
      environment,
      method,
      path,
      status,
      durationMs: details.durationMs,
      errorCode,
      details,
    });

    const headers = new Headers(response.headers);
    headers.set("x-request-id", requestId);
    headers.set("x-api-studio-runtime", runtime);
    if (codeFallback) headers.set("x-api-studio-code-fallback", "1");
    if (/\bgzip\b/i.test(c.req.header("accept-encoding") ?? "")) {
      const text = await response.clone().text();
      if (text.length > 1024) {
        const compressed = gzipSync(Buffer.from(text));
        headers.set("content-encoding", "gzip");
        headers.set("content-length", String(compressed.length));
        headers.set("vary", "accept-encoding");
        return new Response(new Uint8Array(compressed), {
          status: response.status,
          statusText: response.statusText,
          headers,
        });
      }
    }
    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  });

  /** Unauthenticated discovery endpoint: descriptors only, never plans or secrets. */
  app.get("/runtime/plans", (c) => c.json(store.listPlanDescriptors()));

  app.get("/runtime/plans/:id", (c) => {
    const plan: RuntimePlan | null = store.getPlanById(c.req.param("id"));
    return plan ? c.json(plan) : jsonError(c, 404, "Plan not found.");
  });

  app.get("/events", (c) => {
    return streamSSE(c, async (stream) => {
      await new Promise<void>((resolve) => {
        const listener = (event: ControlPlaneEvent): void => {
          if (stream.closed) return;
          void stream.writeSSE({ data: JSON.stringify(event) }).catch(() => {});
        };
        subscribers.add(listener);
        const close = (): void => {
          subscribers.delete(listener);
          resolve();
        };
        const signal = c.req.raw.signal;
        if (signal.aborted) {
          close();
          return;
        }
        signal.addEventListener("abort", close, { once: true });
      });
    });
  });

  /* ---------------------------------------------------------------- */
  /* Authentication                                                    */
  /* ---------------------------------------------------------------- */

  app.post("/auth/register", async (c) => {
    const body = await readJson(c);
    if (!isRecord(body)) return jsonError(c, 400, "Invalid JSON body.");
    const { email, password, name } = body;
    if (typeof email !== "string" || !/^\S+@\S+\.\S+$/.test(email.trim())) {
      return jsonError(c, 422, "A valid email is required.");
    }
    if (typeof password !== "string" || password.length < 8) {
      return jsonError(c, 422, "Password must be at least 8 characters.");
    }
    if (name !== undefined && typeof name !== "string") {
      return jsonError(c, 422, "Name must be a string.");
    }
    const normalizedEmail = email.trim().toLowerCase();
    if (store.getUserByEmail(normalizedEmail)) {
      return jsonError(c, 409, "Email already registered.");
    }
    const user = store.createUser(
      normalizedEmail,
      password,
      typeof name === "string" ? name : undefined,
    );
    const token = generateToken();
    store.createSession(user.id, token);
    return c.json({ token, user }, 201);
  });

  app.post("/auth/login", async (c) => {
    const body = await readJson(c);
    if (!isRecord(body)) return jsonError(c, 400, "Invalid JSON body.");
    if (typeof body.email !== "string" || typeof body.password !== "string") {
      return jsonError(c, 422, "Email and password are required.");
    }
    const user = store.authenticateUser(
      body.email.trim().toLowerCase(),
      body.password,
    );
    if (!user) return jsonError(c, 401, "Invalid credentials.");
    const token = generateToken();
    store.createSession(user.id, token);
    return c.json({ token, user });
  });

  app.post("/oauth2/token", async (c) => {
    const raw = (await readJson(c)) ?? {};
    const input = isRecord(raw) ? raw : {};
    const header = c.req.header("authorization") ?? "";
    let clientId = typeof input.client_id === "string" ? input.client_id : "";
    let clientSecret = typeof input.client_secret === "string" ? input.client_secret : "";
    if (header.startsWith("Basic ")) {
      const decoded = Buffer.from(header.slice(6), "base64").toString();
      const [id, secret] = decoded.split(":");
      clientId = id ?? clientId;
      clientSecret = secret ?? clientSecret;
    }
    if (input.grant_type !== "client_credentials" || !clientId || !clientSecret) {
      return jsonError(c, 400, "client_credentials grant with client_id and client_secret is required.");
    }
    const key = store.getApiKeyByPrefix(clientId);
    const candidate = store.getApiKeyByHash(hashSecret(clientSecret));
    if (!key || key.revoked || !candidate || candidate.id !== key.id) {
      return jsonError(c, 401, "Invalid client credentials.");
    }
    const token = issueConsumerToken({
      sub: key.id,
      workspaceId: key.workspace_id,
      projectId: key.project_id,
      scopes: key.scopes,
    });
    return c.json({
      access_token: token,
      token_type: "Bearer",
      expires_in: 3600,
      scope: key.scopes.join(" "),
    });
  });

  app.post("/auth/logout", auth, (c) => {
    store.deleteSession(bearerToken(c)!);
    return c.json({ ok: true });
  });

  /* ---------------------------------------------------------------- */
  /* Workspaces and members                                            */
  /* ---------------------------------------------------------------- */

  app.get("/marketplace/apps", auth, (c) => {
    const authContext = c.get("auth")!;
    const workspaceId = c.req.query("workspaceId")
      ?? store.listWorkspacesForUser(authContext.user.id)[0]?.id;
    const installed = workspaceId ? store.listInstalledApps(workspaceId) : [];
    return c.json({
      apps: MARKET_APPS.map((app) => ({ ...app, installed: installed.includes(app.key) })),
      workspaceId: workspaceId ?? null,
    });
  });

  app.post("/marketplace/apps/:key/install", auth, async (c) => {
    const body = (await readJson(c)) ?? {};
    const input = isRecord(body) ? body : {};
    const workspaceId = typeof input.workspaceId === "string" ? input.workspaceId : c.req.query("workspaceId");
    if (!workspaceId) return jsonError(c, 422, "workspaceId is required.");
    if (!findApp(c.req.param("key"))) return jsonError(c, 404, "App not found.");
    const role = store.getMembership(workspaceId, c.get("auth")!.user.id);
    if (!role || !ROLE_SETS.projectWrite.includes(role)) {
      return jsonError(c, 403, "Insufficient permissions.");
    }
    return c.json(store.installApp(workspaceId, c.req.param("key")));
  });

  app.delete("/marketplace/apps/:key", auth, async (c) => {
    const workspaceId = c.req.query("workspaceId");
    if (!workspaceId) return jsonError(c, 422, "workspaceId is required.");
    const role = store.getMembership(workspaceId, c.get("auth")!.user.id);
    if (!role || !ROLE_SETS.projectWrite.includes(role)) {
      return jsonError(c, 403, "Insufficient permissions.");
    }
    return store.uninstallApp(workspaceId, c.req.param("key"))
      ? c.body(null, 204)
      : jsonError(c, 404, "App is not installed.");
  });

  app.get("/workspaces", auth, (c) => {
    return c.json(store.listWorkspacesForUser(c.get("auth")!.user.id));
  });

  app.put("/workspaces/:id", auth, requireWorkspaceRole(...ROLE_SETS.projectWrite), async (c) => {
    const body = (await readJson(c)) ?? {};
    const input = isRecord(body) ? body : {};
    if (typeof input.name !== "string" || input.name.trim() === "") {
      return jsonError(c, 422, "Workspace name is required.");
    }
    const updated = store.updateWorkspace(c.req.param("id"), input.name.trim());
    if (!updated) return jsonError(c, 404, "Workspace not found.");
    const project = store.listProjects(updated.id)[0];
    if (project) auditProject(c, project, "workspace.updated", `workspace:${updated.id}`);
    return c.json(updated);
  });

  app.post("/workspaces", auth, async (c) => {
    const body = await readJson(c);
    if (!isRecord(body) || typeof body.name !== "string" || body.name.trim() === "") {
      return jsonError(c, 422, "Workspace name is required.");
    }
    const workspace = store.createWorkspace(
      body.name.trim(),
      c.get("auth")!.user.id,
    );
    return c.json(workspace, 201);
  });

  app.get(
    "/workspaces/:id",
    auth,
    requireWorkspaceRole(...ROLE_SETS.read),
    (c) => {
      const workspace = store.getWorkspace(c.req.param("id"));
      return workspace
        ? c.json(workspace)
        : jsonError(c, 404, "Workspace not found.");
    },
  );

  app.get(
    "/workspaces/:id/members",
    auth,
    requireWorkspaceRole(...ROLE_SETS.read),
    (c) => c.json(store.listWorkspaceMembers(c.req.param("id"))),
  );

  app.post(
    "/workspaces/:id/members",
    auth,
    requireWorkspaceRole(...ROLE_SETS.workspace),
    async (c) => {
      const body = await readJson(c);
      if (!isRecord(body)) return jsonError(c, 400, "Invalid JSON body.");
      if (typeof body.email !== "string" || !/^\S+@\S+\.\S+$/.test(body.email.trim())) {
        return jsonError(c, 422, "A valid email is required.");
      }
      if (!isRole(body.role)) return jsonError(c, 422, "Invalid role.");
      const user = store.getUserByEmail(body.email.trim().toLowerCase());
      if (!user) return jsonError(c, 404, "User not found.");
      const workspaceId = c.req.param("id");
      const membership = store.addWorkspaceMember(workspaceId, user.id, body.role);
      store.appendAudit({
        workspaceId,
        actorId: c.get("auth")!.user.id,
        action: "workspace.member.added",
        target: `user:${user.id}`,
      });
      return c.json(membership, 201);
    },
  );

  app.get(
    "/workspaces/:id/audit",
    auth,
    requireWorkspaceRole(...ROLE_SETS.workspace),
    (c) => c.json(store.listAuditLogs(c.req.param("id"))),
  );

  /* ---------------------------------------------------------------- */
  /* Execution telemetry                                               */
  /* ---------------------------------------------------------------- */

  app.get(
    "/workspaces/:id/executions",
    auth,
    requireWorkspaceRole(...ROLE_SETS.read),
    (c) => {
      const limit = parseLimit(c.req.query("limit"));
      if (limit === null) return jsonError(c, 422, "Invalid limit.");
      const apiId = c.req.query("apiId") || undefined;
      const workspaceId = c.req.param("id");
      const executions = store.listExecutions({
        workspaceId,
        ...(apiId === undefined ? {} : { apiId }),
        limit,
      });
      if (c.req.query("details") !== "1") return c.json(executions);
      // Summaries deliberately omit bodies and full header maps.
      return c.json(
        executions.map((execution) => {
          const details = store.getExecutionDetails(
            execution.id,
            execution.workspaceId ?? undefined,
          );
          return {
            ...execution,
            ...(details === null ? {} : { details: summarizeExecutionDetails(details) }),
          };
        }),
      );
    },
  );

  /** Full redacted trace for one execution, strictly scoped to a workspace. */
  app.get(
    "/workspaces/:workspaceId/executions/:executionId",
    auth,
    async (c, next) => {
      const workspaceId = c.req.param("workspaceId");
      const role = store.getMembership(workspaceId, c.get("auth")!.user.id);
      if (!role || !ROLE_SETS.read.includes(role)) {
        return jsonError(c, 403, "Insufficient permissions.");
      }
      await next();
    },
    (c) => {
      const workspaceId = c.req.param("workspaceId");
      const executionId = c.req.param("executionId");
      if (!store.getWorkspace(workspaceId)) return jsonError(c, 404, "Workspace not found.");
      const execution = store.getExecution(executionId);
      if (!execution) return jsonError(c, 404, "Execution not found.");
      if (execution.workspaceId !== workspaceId) {
        return jsonError(c, 403, "Insufficient permissions.");
      }
      const details = store.getExecutionDetails(executionId, workspaceId);
      if (!details) return jsonError(c, 404, "Execution details not found.");
      return c.json(details);
    },
  );

  app.get(
    "/workspaces/:id/metrics",
    auth,
    requireWorkspaceRole(...ROLE_SETS.read),
    (c) => c.json(store.aggregateMetrics(c.req.param("id"))),
  );

  /* ---------------------------------------------------------------- */
  /* Projects                                                          */
  /* ---------------------------------------------------------------- */

  app.get(
    "/workspaces/:id/projects",
    auth,
    requireWorkspaceRole(...ROLE_SETS.read),
    (c) => c.json(store.listProjects(c.req.param("id"))),
  );

  app.post(
    "/workspaces/:id/projects",
    auth,
    requireWorkspaceRole(...ROLE_SETS.projectWrite),
    async (c) => {
      const body = await readJson(c);
      if (!isRecord(body) || typeof body.name !== "string" || body.name.trim() === "") {
        return jsonError(c, 422, "Project name is required.");
      }
      if (body.description !== undefined && typeof body.description !== "string") {
        return jsonError(c, 422, "Description must be a string.");
      }
      const project = store.createProject(
        c.req.param("id"),
        body.name.trim(),
        typeof body.description === "string" ? body.description : undefined,
      );
      return c.json(project, 201);
    },
  );

  app.get(
    "/projects/:id",
    auth,
    requireProjectRole(...ROLE_SETS.read),
    (c) => {
      const project = store.getProject(c.req.param("id"));
      return project ? c.json(project) : jsonError(c, 404, "Project not found.");
    },
  );

  app.put(
    "/projects/:id",
    auth,
    requireProjectRole(...ROLE_SETS.projectWrite),
    async (c) => {
      const body = await readJson(c);
      if (!isRecord(body)) return jsonError(c, 400, "Invalid JSON body.");
      if (body.name !== undefined && (typeof body.name !== "string" || body.name.trim() === "")) {
        return jsonError(c, 422, "Project name must be a non-empty string.");
      }
      if (body.description !== undefined && body.description !== null && typeof body.description !== "string") {
        return jsonError(c, 422, "Description must be a string or null.");
      }
      const updated = store.updateProject(c.req.param("id"), {
        ...(typeof body.name === "string" ? { name: body.name.trim() } : {}),
        ...(body.description === undefined
          ? {}
          : { description: body.description as string | null }),
      });
      return updated ? c.json(updated) : jsonError(c, 404, "Project not found.");
    },
  );

  app.delete(
    "/projects/:id",
    auth,
    requireProjectRole(...ROLE_SETS.projectDelete),
    (c) =>
      store.deleteProject(c.req.param("id"))
        ? c.body(null, 204)
        : jsonError(c, 404, "Project not found."),
  );

  /* ---------------------------------------------------------------- */
  /* Environments                                                      */
  /* ---------------------------------------------------------------- */

  app.get(
    "/projects/:id/environments",
    auth,
    requireProjectRole(...ROLE_SETS.read),
    (c) => c.json(store.listEnvironments(c.req.param("id"))),
  );

  app.put(
    "/environments/:id",
    auth,
    requireEnvironmentRole(...ROLE_SETS.environmentWrite),
    async (c) => {
      const body = await readJson(c);
      if (!isRecord(body) || !isRecord(body.config)) {
        return jsonError(c, 422, "config must be an object.");
      }
      const updated = store.updateEnvironment(c.req.param("id"), body.config);
      return updated ? c.json(updated) : jsonError(c, 404, "Environment not found.");
    },
  );

  app.get(
    "/apis/:id/schedules",
    auth,
    requireApiRole(...ROLE_SETS.read),
    (c) => c.json(store.listSchedules(c.req.param("id"))),
  );

  app.post(
    "/apis/:id/schedules",
    auth,
    requireApiRole(...ROLE_SETS.projectWrite),
    async (c) => {
      const body = (await readJson(c)) ?? {};
      const input = isRecord(body) ? body : {};
      if (typeof input.expression !== "string" || input.expression.trim() === "") {
        return jsonError(c, 422, "A cron expression is required.");
      }
      const created = store.createSchedule({
        apiId: c.req.param("id"),
        endpointId: typeof input.endpointId === "string" ? input.endpointId : null,
        expression: input.expression,
        method: typeof input.method === "string" ? input.method : "GET",
        path: typeof input.path === "string" ? input.path : "/",
        body: input.body,
      });
      return c.json(created, 201);
    },
  );

  app.delete(
    "/schedules/:id",
    auth,
    requireApiRole(...ROLE_SETS.projectWrite),
    (c) =>
      store.deleteSchedule(c.req.param("id"))
        ? c.body(null, 204)
        : jsonError(c, 404, "Schedule not found."),
  );

  app.post(
    "/schedules/:id/enable",
    auth,
    requireApiRole(...ROLE_SETS.projectWrite),
    async (c) => {
      const body = (await readJson(c)) ?? {};
      const enabled = isRecord(body) ? body.enabled !== false : true;
      return store.setScheduleEnabled(c.req.param("id"), enabled)
        ? c.json({ ok: true, enabled })
        : jsonError(c, 404, "Schedule not found.");
    },
  );

  app.get(
    "/workspaces/:id/webhooks",
    auth,
    requireWorkspaceRole(...ROLE_SETS.read),
    (c) => c.json(store.listWebhooks(c.req.param("id"))),
  );

  app.post(
    "/workspaces/:id/webhooks",
    auth,
    requireWorkspaceRole(...ROLE_SETS.projectWrite),
    async (c) => {
      const body = (await readJson(c)) ?? {};
      const input = isRecord(body) ? body : {};
      if (typeof input.name !== "string" || input.name.trim() === "") {
        return jsonError(c, 422, "Webhook name is required.");
      }
      if (typeof input.url !== "string" || !/^https?:\/\//.test(input.url)) {
        return jsonError(c, 422, "A valid http(s) URL is required.");
      }
      const events = Array.isArray(input.events) ? input.events.filter((item) => typeof item === "string") : [];
      const created = store.createWebhook({
        workspaceId: c.req.param("id"),
        name: input.name.trim(),
        url: input.url,
        events: events as string[],
        secret: typeof input.secret === "string" && input.secret ? input.secret : generateToken(),
      });
      return c.json(created, 201);
    },
  );

  app.delete(
    "/webhooks/:id",
    auth,
    requireWorkspaceRole(...ROLE_SETS.projectWrite),
    (c) =>
      store.deleteWebhook(c.req.param("id"))
        ? c.body(null, 204)
        : jsonError(c, 404, "Webhook not found."),
  );

  /* ---------------------------------------------------------------- */
  /* Integrations — connections and encrypted environment variables     */
  /*                                                                    */
  /* Secrets are encrypted before persistence and every response below  */
  /* is built from a whitelisted, masked view. Writes and connectivity   */
  /* probes require owner/admin; reads are available to project roles.  */
  /* ---------------------------------------------------------------- */

  app.post(
    "/projects/:id/connections",
    auth,
    requireProjectRole(...ROLE_SETS.credentials),
    async (c) => {
      const body = await readJson(c);
      if (!isRecord(body)) return jsonError(c, 400, "Invalid JSON body.");
      if (typeof body.name !== "string" || body.name.trim() === "") {
        return jsonError(c, 422, "Connection name is required.");
      }
      if (!isConnectionType(body.type)) return jsonError(c, 422, "Invalid connection type.");
      if (!isRecord(body.config)) return jsonError(c, 422, "config must be an object.");
      const issues = validateConnection(body.type, body.config);
      if (issues.length > 0) return jsonError(c, 422, "Invalid connection config.", configIssues(issues));
      const project = store.getProject(c.req.param("id"))!;
      const created = store.createConnection({
        workspaceId: project.workspace_id,
        projectId: project.id,
        type: body.type,
        name: body.name.trim(),
        config: body.config,
      });
      auditProject(c, project, "connection.created", `connection:${created.id}`);
      return c.json(publicConnection(created), 201);
    },
  );

  app.get(
    "/projects/:id/connections",
    auth,
    requireProjectRole(...ROLE_SETS.read),
    (c) => c.json(store.listConnections(c.req.param("id")).map(publicConnection)),
  );

  app.post(
    "/connections/:id/schema/migrate",
    auth,
    requireConnectionRole(...ROLE_SETS.credentials),
    async (c) => {
      const connection = store.getConnection(c.req.param("id"))!;
      if (connection.type !== "database") {
        return jsonError(c, 422, "Only database connections can host schemas.");
      }
      const body = (await readJson(c)) ?? {};
      const input = isRecord(body) ? body : {};
      if (typeof input.name !== "string" || input.name.trim() === "") {
        return jsonError(c, 422, "Table name is required.");
      }
      if (!isRecord(input.schema)) return jsonError(c, 422, "schema must be a JSON object.");
      const run = createDatabaseHandler(store, connection.workspace_id);
      const driver = connection.config.driver as "sqlite" | "postgres" | "mysql";
      let introspection: string;
      let columnKey: string;
      if (driver === "sqlite") {
        introspection = `PRAGMA table_info("${input.name.replace(/"/g, '""')}")`;
        columnKey = "name";
      } else if (driver === "postgres") {
        introspection = "SELECT column_name AS name FROM information_schema.columns WHERE table_name = $1";
        columnKey = "name";
      } else {
        introspection = `SHOW COLUMNS FROM \`${input.name.replace(/`/g, "``")}\``;
        columnKey = "Field";
      }
      let columns: string[] = [];
      try {
        const result = await run({
          connectionId: connection.id,
          sql: introspection,
          params: driver === "postgres" ? [input.name] : [],
        });
        columns = result.rows
          .map((row) => (isRecord(row) ? String(row[columnKey] ?? "") : ""))
          .filter(Boolean);
      } catch {
        columns = [];
      }
      let statements: string[];
      try {
        statements = alterTableStatements(input.name.trim(), input.schema, driver, columns);
      } catch (error) {
        return jsonError(c, 422, error instanceof Error ? error.message : "Invalid schema.");
      }
      const applied: string[] = [];
      try {
        for (const sql of statements) {
          await run({ connectionId: connection.id, sql });
          applied.push(sql);
        }
      } catch (error) {
        return jsonError(c, 502, error instanceof Error ? error.message : "Migration failed.");
      }
      return c.json({ ok: true, applied });
    },
  );

  app.post(
    "/connections/:id/schema",
    auth,
    requireConnectionRole(...ROLE_SETS.credentials),
    async (c) => {
      const connection = store.getConnection(c.req.param("id"))!;
      if (connection.type !== "database") {
        return jsonError(c, 422, "Only database connections can host schemas.");
      }
      const body = (await readJson(c)) ?? {};
      const input = isRecord(body) ? body : {};
      if (typeof input.name !== "string" || input.name.trim() === "") {
        return jsonError(c, 422, "Table name is required.");
      }
      if (!isRecord(input.schema)) return jsonError(c, 422, "schema must be a JSON object.");
      let sql: string;
      try {
        sql = createTableStatement(
          input.name.trim(),
          input.schema,
          connection.config.driver as "sqlite" | "postgres" | "mysql",
        );
      } catch (error) {
        return jsonError(c, 422, error instanceof Error ? error.message : "Invalid schema.");
      }
      try {
        await createDatabaseHandler(store, connection.workspace_id)({
          connectionId: connection.id,
          sql,
        });
      } catch (error) {
        return jsonError(c, 502, error instanceof Error ? error.message : "Schema application failed.");
      }
      const project = store.getProject(connection.project_id)!;
      auditProject(c, project, "connection.schema", `connection:${connection.id}`);
      return c.json({ ok: true, sql });
    },
  );

  app.get(
    "/connections/:id",
    auth,
    requireConnectionRole(...ROLE_SETS.read),
    (c) => c.json(publicConnection(store.getConnection(c.req.param("id"))!)),
  );

  app.put(
    "/connections/:id",
    auth,
    requireConnectionRole(...ROLE_SETS.credentials),
    async (c) => {
      const body = await readJson(c);
      if (!isRecord(body)) return jsonError(c, 400, "Invalid JSON body.");
      if (body.name !== undefined && (typeof body.name !== "string" || body.name.trim() === "")) {
        return jsonError(c, 422, "Connection name must be a non-empty string.");
      }
      const connection = store.getConnection(c.req.param("id"))!;
      let config: Record<string, unknown> | undefined;
      if (body.config !== undefined) {
        if (!isRecord(body.config)) return jsonError(c, 422, "config must be an object.");
        const issues = validateConnection(connection.type, body.config);
        if (issues.length > 0) {
          return jsonError(c, 422, "Invalid connection config.", configIssues(issues));
        }
        config = body.config;
      }
      const updated = store.updateConnection(connection.id, {
        ...(body.name === undefined ? {} : { name: (body.name as string).trim() }),
        ...(config === undefined ? {} : { config }),
      })!;
      const project = store.getProject(connection.project_id)!;
      auditProject(c, project, "connection.updated", `connection:${connection.id}`);
      return c.json(publicConnection(updated));
    },
  );

  app.delete(
    "/connections/:id",
    auth,
    requireConnectionRole(...ROLE_SETS.credentials),
    (c) => {
      const connection = store.getConnection(c.req.param("id"))!;
      if (!store.deleteConnection(connection.id)) return jsonError(c, 404, "Connection not found.");
      const project = store.getProject(connection.project_id)!;
      auditProject(c, project, "connection.deleted", `connection:${connection.id}`);
      return c.body(null, 204);
    },
  );

  app.post(
    "/connections/:id/test",
    auth,
    requireConnectionRole(...ROLE_SETS.credentials),
    async (c) => {
      const connection = store.getConnection(c.req.param("id"))!;
      const result = await testConnection(connection.type, connection.config);
      const project = store.getProject(connection.project_id)!;
      auditProject(c, project, "connection.tested", `connection:${connection.id}`);
      return c.json(result);
    },
  );

  /** `:name` accepts an environment id, a canonical name or a short alias. */
  const variableScope = (c: AppContext): { project: Project; name: string } | null => {
    const project = store.getProject(c.req.param("id"));
    if (!project) return null;
    const requested = c.req.param("name").trim();
    const name = store.resolveEnvironment(project.id, requested)?.name ?? requested;
    return { project, name };
  };

  app.get(
    "/projects/:id/environments/:name/variables",
    auth,
    requireProjectRole(...ROLE_SETS.read),
    (c) => {
      const scope = variableScope(c)!;
      return c.json(
        store.listEnvironmentVariables(scope.project.id, scope.name).map(publicVariable),
      );
    },
  );

  app.put(
    "/projects/:id/environments/:name/variables",
    auth,
    requireProjectRole(...ROLE_SETS.credentials),
    async (c) => {
      const body = await readJson(c);
      if (!isRecord(body)) return jsonError(c, 400, "Invalid JSON body.");
      const keyError = validateVariableKey(body.key);
      if (keyError) return jsonError(c, 422, "Invalid variable key.", [issue("INVALID_KEY", keyError, "key")]);
      if (typeof body.value !== "string") {
        return jsonError(c, 422, "Variable value must be a string.", [
          issue("INVALID_VALUE", "value must be a string.", "value"),
        ]);
      }
      const scope = variableScope(c)!;
      const variable = store.setEnvironmentVariable({
        projectId: scope.project.id,
        environment: scope.name,
        key: body.key as string,
        value: body.value,
      });
      auditProject(c, scope.project, "variable.updated", `variable:${scope.name}/${variable.key}`);
      return c.json(publicVariable(variable));
    },
  );

  app.delete(
    "/projects/:id/environments/:name/variables",
    auth,
    requireProjectRole(...ROLE_SETS.credentials),
    async (c) => {
      const body = await readJson(c);
      const key = isRecord(body) && typeof body.key === "string" ? body.key : c.req.query("key");
      const keyError = validateVariableKey(key);
      if (keyError) return jsonError(c, 422, "Invalid variable key.", [issue("INVALID_KEY", keyError, "key")]);
      const scope = variableScope(c)!;
      if (!store.deleteEnvironmentVariable(scope.project.id, scope.name, key as string)) {
        return jsonError(c, 404, "Variable not found.");
      }
      auditProject(c, scope.project, "variable.deleted", `variable:${scope.name}/${key}`);
      return c.body(null, 204);
    },
  );

  app.delete(
    "/projects/:id/environments/:name/variables/:key",
    auth,
    requireProjectRole(...ROLE_SETS.credentials),
    (c) => {
      const key = c.req.param("key");
      const keyError = validateVariableKey(key);
      if (keyError) return jsonError(c, 422, "Invalid variable key.", [issue("INVALID_KEY", keyError, "key")]);
      const scope = variableScope(c)!;
      if (!store.deleteEnvironmentVariable(scope.project.id, scope.name, key)) {
        return jsonError(c, 404, "Variable not found.");
      }
      auditProject(c, scope.project, "variable.deleted", `variable:${scope.name}/${key}`);
      return c.body(null, 204);
    },
  );

  /* ---------------------------------------------------------------- */
  /* API keys — plaintext returned once, hash stored at rest           */
  /* ---------------------------------------------------------------- */

  app.post(
    "/projects/:id/api-keys",
    auth,
    requireProjectRole(...ROLE_SETS.credentials),
    async (c) => {
      const body = await readJson(c);
      if (!isRecord(body) || typeof body.name !== "string" || body.name.trim() === "") {
        return jsonError(c, 422, "API key name is required.");
      }
      const scopes = body.scopes;
      if (
        scopes !== undefined &&
        (!Array.isArray(scopes) || scopes.some((scope) => typeof scope !== "string"))
      ) {
        return jsonError(c, 422, "scopes must be an array of strings.");
      }
      const project = store.getProject(c.req.param("id"))!;
      const { key, prefix } = generateApiKey();
      const created = store.createApiKey({
        projectId: project.id,
        workspaceId: project.workspace_id,
        name: body.name.trim(),
        key,
        prefix,
        scopes: scopes as string[] | undefined,
      });
      store.appendAudit({
        workspaceId: project.workspace_id,
        actorId: c.get("auth")!.user.id,
        action: "api-key.created",
        target: `api-key:${created.id}`,
      });
      // The only time the plaintext key is ever returned.
      return c.json({ ...created, key }, 201);
    },
  );

  app.get(
    "/projects/:id/api-keys",
    auth,
    requireProjectRole(...ROLE_SETS.credentials),
    (c) => c.json(store.listApiKeys(c.req.param("id"))),
  );

  app.post(
    "/api-keys/:id/revoke",
    auth,
    requireApiKeyRole(...ROLE_SETS.credentials),
    (c) => {
      const id = c.req.param("id");
      const key = store.getApiKey(id)!;
      store.revokeApiKey(id);
      store.appendAudit({
        workspaceId: key.workspace_id,
        actorId: c.get("auth")!.user.id,
        action: "api-key.revoked",
        target: `api-key:${id}`,
      });
      return c.json({ ...store.getPublicApiKey(id), revoked: true });
    },
  );

  app.post(
    "/api-keys/:id/rotate",
    auth,
    requireApiKeyRole(...ROLE_SETS.credentials),
    (c) => {
      const { key, prefix } = generateApiKey();
      const rotated = store.rotateApiKey(c.req.param("id"), key, prefix)!;
      store.appendAudit({
        workspaceId: rotated.workspace_id,
        actorId: c.get("auth")!.user.id,
        action: "api-key.rotated",
        target: `api-key:${rotated.id}`,
      });
      // The only time the new plaintext key is ever returned.
      return c.json({ ...rotated, key });
    },
  );

  /* ---------------------------------------------------------------- */
  /* JSON Schema registry — every version is immutable once written    */
  /* ---------------------------------------------------------------- */

  const schemaPayload = (body: unknown): unknown =>
    isRecord(body) ? (body.schemaJson ?? body.schema_json) : undefined;

  app.get(
    "/projects/:id/schemas",
    auth,
    requireProjectRole(...ROLE_SETS.read),
    (c) => {
      const name = c.req.query("name");
      const version = c.req.query("version");
      let schemas = store.listSchemas(c.req.param("id"));
      if (name !== undefined) schemas = schemas.filter((entry) => entry.name === name);
      if (version !== undefined) schemas = schemas.filter((entry) => entry.version === version);
      return c.json(schemas);
    },
  );

  app.post(
    "/projects/:id/schemas",
    auth,
    requireProjectRole(...ROLE_SETS.projectWrite),
    async (c) => {
      const body = await readJson(c);
      if (!isRecord(body) || typeof body.name !== "string" || body.name.trim() === "") {
        return jsonError(c, 422, "Schema name is required.");
      }
      if (
        body.version !== undefined &&
        (typeof body.version !== "string" || body.version.trim() === "")
      ) {
        return jsonError(c, 422, "Schema version must be a non-empty string.");
      }
      const schemaJson = schemaPayload(body);
      const issues = validateSchemaJson(schemaJson);
      if (issues.length > 0) return jsonError(c, 422, "Invalid schema definition.", issues);
      const project = store.getProject(c.req.param("id"))!;
      const name = body.name.trim();
      const version =
        typeof body.version === "string" && body.version.trim() !== ""
          ? body.version.trim()
          : store.nextSchemaVersion(project.id, name);
      if (store.getSchemaByVersion(project.id, name, version)) {
        return jsonError(c, 409, "Schema version already exists.");
      }
      const created = store.createSchema({
        workspaceId: project.workspace_id,
        projectId: project.id,
        name,
        version,
        schemaJson: schemaJson as Record<string, unknown>,
      })!;
      const connection = store.listConnections(project.id).find((item) => item.type === "database");
      if (connection) {
        const driver = String(connection.config.driver ?? "sqlite") as "sqlite" | "postgres" | "mysql";
        try {
          await createDatabaseHandler(store, project.workspace_id)({
            connectionId: connection.id,
            sql: createTableStatement(name, schemaJson as Record<string, unknown>, driver),
          });
        } catch (error) {
          return jsonError(c, 500, `Schema saved but table creation failed: ${error instanceof Error ? error.message : "unknown error"}`);
        }
      }
      auditProject(c, project, "schema.created", `schema:${created.id}`);
      return c.json(created, 201);
    },
  );

  /** Generated CRUD over the table described by a JSON schema. */
  const dataContext = (c: AppContext) => {
    const authContext = c.get("auth")!;
    const schema = store.getSchema(c.req.param("id"))!;
    const role = authContext.memberships.find((item) => item.workspace_id === schema.workspace_id)?.role ?? "viewer";
    return createDataContext(
      store,
      schema.workspace_id,
      schema.project_id,
      authContext.user.id,
      [role],
      schema.id,
    );
  };

  app.get(
    "/schemas/:id/records",
    auth,
    requireSchemaRole(...ROLE_SETS.read),
    async (c) => {
      const ctx = dataContext(c);
      if (!ctx) return jsonError(c, 409, "No database connection is configured for this project.");
      try {
        const limit = Number(c.req.query("limit") ?? 100);
        const offset = Number(c.req.query("offset") ?? 0);
        return c.json(await listRecords(ctx, {
          q: c.req.query("q") ?? undefined,
          expand: (c.req.query("expand") ?? "").split(",").map((value) => value.trim()).filter(Boolean),
          sort: c.req.query("sort") ?? undefined,
          order: c.req.query("order") === "desc" ? "desc" : "asc",
          limit: Number.isFinite(limit) ? limit : 100,
          offset: Number.isFinite(offset) ? offset : 0,
        }));
      } catch (error) {
        return jsonError(c, 500, error instanceof Error ? error.message : "Query failed.");
      }
    },
  );

  app.post(
    "/schemas/:id/records",
    auth,
    requireSchemaRole(...ROLE_SETS.projectWrite),
    async (c) => {
      const ctx = dataContext(c);
      if (!ctx) return jsonError(c, 409, "No database connection is configured for this project.");
      const body = await readJson(c);
      const issues = validateRecord(ctx, body);
      if (issues.length) return jsonError(c, 422, "Invalid record.", issues as never);
      try {
        return c.json(await createRecord(ctx, body), 201);
      } catch (error) {
        return jsonError(c, 500, error instanceof Error ? error.message : "Insert failed.");
      }
    },
  );

  app.get(
    "/schemas/:id/records/:recordId",
    auth,
    requireSchemaRole(...ROLE_SETS.read),
    async (c) => {
      const ctx = dataContext(c);
      if (!ctx) return jsonError(c, 409, "No database connection is configured for this project.");
      const record = await getRecord(ctx, c.req.param("recordId"), (c.req.query("expand") ?? "").split(",").map((value) => value.trim()).filter(Boolean));
      return record ? c.json(record) : jsonError(c, 404, "Record not found.");
    },
  );

  app.put(
    "/schemas/:id/records/:recordId",
    auth,
    requireSchemaRole(...ROLE_SETS.projectWrite),
    async (c) => {
      const ctx = dataContext(c);
      if (!ctx) return jsonError(c, 409, "No database connection is configured for this project.");
      const body = await readJson(c);
      const issues = validateRecord(ctx, body, true);
      if (issues.length) return jsonError(c, 422, "Invalid record.", issues as never);
      const record = await updateRecord(ctx, c.req.param("recordId"), body);
      return record ? c.json(record) : jsonError(c, 404, "Record not found.");
    },
  );

  app.delete(
    "/schemas/:id/records/:recordId",
    auth,
    requireSchemaRole(...ROLE_SETS.projectWrite),
    async (c) => {
      const ctx = dataContext(c);
      if (!ctx) return jsonError(c, 409, "No database connection is configured for this project.");
      return (await deleteRecord(ctx, c.req.param("recordId")))
        ? c.body(null, 204)
        : jsonError(c, 404, "Record not found.");
    },
  );

  app.post(
    "/projects/:id/templates/crm",
    auth,
    requireProjectRole(...ROLE_SETS.projectWrite),
    async (c) => {
      const project = store.getProject(c.req.param("id"))!;
      const connection = store.listConnections(project.id).find((item) => item.type === "database");
      if (!connection) return jsonError(c, 409, "Add a database connection first (Access → Integrations).");
      try {
        const result = await createCrmTemplate(
          store,
          project.workspace_id,
          project.id,
          createDatabaseHandler(store, project.workspace_id),
          connection.id,
          (String(connection.config.driver ?? "sqlite") as "sqlite" | "postgres" | "mysql"),
        );
        return c.json(result, 201);
      } catch (error) {
        return jsonError(c, 500, error instanceof Error ? error.message : "Template installation failed.");
      }
    },
  );

  app.get(
    "/projects/:id/pages",
    auth,
    requireProjectRole(...ROLE_SETS.read),
    (c) => c.json(store.listPages(c.req.param("id"))),
  );

  app.post(
    "/projects/:id/pages",
    auth,
    requireProjectRole(...ROLE_SETS.projectWrite),
    async (c) => {
      const body = (await readJson(c)) ?? {};
      const input = isRecord(body) ? body : {};
      if (typeof input.slug !== "string" || !/^[a-z0-9-]+$/.test(input.slug)) {
        return jsonError(c, 422, "slug must contain lowercase letters, numbers and dashes.");
      }
      if (typeof input.name !== "string" || !input.name.trim()) return jsonError(c, 422, "name is required.");
      if (input.schemaId !== undefined && input.schemaId !== null && typeof input.schemaId !== "string") {
        return jsonError(c, 422, "schemaId must be a string.");
      }
      const project = store.getProject(c.req.param("id"))!;
      return c.json(store.createPage({
        workspaceId: project.workspace_id,
        projectId: project.id,
        slug: input.slug,
        name: input.name.trim(),
        schemaId: typeof input.schemaId === "string" ? input.schemaId : null,
        type: typeof input.type === "string" ? input.type : "list",
        config: {
          ...(isRecord(input.config) ? input.config : {}),
          ...(typeof input.writeToken === "string" && input.writeToken ? { writeToken: input.writeToken } : {}),
        },
      }), 201);
    },
  );

  app.get(
    "/pages/:id",
    auth,
    async (c) => {
      const page = store.getPage(c.req.param("id"));
      if (!page) return jsonError(c, 404, "Page not found.");
      const authContext = c.get("auth")!;
      const role = authContext.memberships.find((item) => item.workspace_id === page.workspace_id)?.role;
      if (!role || !ROLE_SETS.read.includes(role)) return jsonError(c, 403, "Insufficient permissions.");
      return c.json(page);
    },
  );

  app.put(
    "/pages/:id",
    auth,
    async (c) => {
      const page = store.getPage(c.req.param("id"));
      if (!page) return jsonError(c, 404, "Page not found.");
      const authContext = c.get("auth")!;
      const role = authContext.memberships.find((item) => item.workspace_id === page.workspace_id)?.role;
      if (!role || !ROLE_SETS.projectWrite.includes(role)) return jsonError(c, 403, "Insufficient permissions.");
      const body = (await readJson(c)) ?? {};
      const input = isRecord(body) ? body : {};
      const config = input.config;
      if (!isRecord(config)) return jsonError(c, 422, "config must be an object.");
      const existing = page.config && typeof page.config === "object" ? page.config as Record<string, unknown> : {};
      return c.json(store.updatePage(page.id as string, { ...existing, ...config })!);
    },
  );

  app.delete(
    "/pages/:id",
    auth,
    async (c) => {
      const page = store.getPage(c.req.param("id"));
      if (!page) return jsonError(c, 404, "Page not found.");
      const authContext = c.get("auth")!;
      const role = authContext.memberships.find((item) => item.workspace_id === page.workspace_id)?.role;
      if (!role || !ROLE_SETS.projectWrite.includes(role)) return jsonError(c, 403, "Insufficient permissions.");
      return store.deletePage(c.req.param("id"))
        ? c.body(null, 204)
        : jsonError(c, 404, "Page not found.");
    },
  );

  const publicWriteContext = (c: AppContext, write: boolean) => {
    const page = store.getPageBySlug(c.req.param("workspaceId"), c.req.param("projectId"), c.req.param("slug"));
    if (!page) return { error: jsonError(c, 404, "Page not found.") } as const;
    const config = page.config && typeof page.config === "object" ? page.config as Record<string, unknown> : {};
    const token = config.writeToken;
    if (write && (typeof token !== "string" || !token || c.req.header("x-page-token") !== token)) {
      return { error: jsonError(c, 401, "A valid page token is required.") } as const;
    }
    if (typeof page.schemaId !== "string" || !page.schemaId) {
      return { error: jsonError(c, 409, "This page has no linked schema.") } as const;
    }
    const ctx = createDataContext(
      store, c.req.param("workspaceId"), c.req.param("projectId"), "public", ["developer"], page.schemaId,
    );
    if (!ctx) return { error: jsonError(c, 409, "No database connection is configured.") } as const;
    return { ctx } as const;
  };

  app.post(
    "/public/:workspaceId/:projectId/:slug/records",
    async (c) => {
      const resolved = publicWriteContext(c, true);
      if ("error" in resolved) return resolved.error;
      const body = await readJson(c);
      const issues = validateRecord(resolved.ctx, body);
      if (issues.length) return jsonError(c, 422, "Invalid record.", issues as never);
      try {
        return c.json(await createRecord(resolved.ctx, body), 201);
      } catch (error) {
        return jsonError(c, 500, error instanceof Error ? error.message : "Insert failed.");
      }
    },
  );

  app.put(
    "/public/:workspaceId/:projectId/:slug/records/:recordId",
    async (c) => {
      const resolved = publicWriteContext(c, true);
      if ("error" in resolved) return resolved.error;
      const body = await readJson(c);
      const issues = validateRecord(resolved.ctx, body, true);
      if (issues.length) return jsonError(c, 422, "Invalid record.", issues as never);
      const record = await updateRecord(resolved.ctx, c.req.param("recordId"), body);
      return record ? c.json(record) : jsonError(c, 404, "Record not found.");
    },
  );

  app.delete(
    "/public/:workspaceId/:projectId/:slug/records/:recordId",
    async (c) => {
      const resolved = publicWriteContext(c, true);
      if ("error" in resolved) return resolved.error;
      return (await deleteRecord(resolved.ctx, c.req.param("recordId")))
        ? c.body(null, 204)
        : jsonError(c, 404, "Record not found.");
    },
  );

  app.get(
    "/public/:workspaceId/:projectId/:slug",
    async (c) => {
      const page = store.getPageBySlug(c.req.param("workspaceId"), c.req.param("projectId"), c.req.param("slug"));
      if (!page) return jsonError(c, 404, "Page not found.");
      const schemaId = typeof page.schemaId === "string" ? page.schemaId : null;
      let records: unknown[] = [];
      let schema: unknown = null;
      if (schemaId) {
        const ctx = createDataContext(store, c.req.param("workspaceId"), c.req.param("projectId"), "public", ["viewer"], schemaId);
        if (ctx) {
          schema = ctx.schemaJson;
          records = await listRecords(ctx, { limit: 200 });
        }
      }
      const safePage = { ...page } as Record<string, unknown>;
      if (safePage.config && typeof safePage.config === "object") {
        const { writeToken: _hidden, ...rest } = safePage.config as Record<string, unknown>;
        safePage.config = rest;
      }
      return c.json({ page: safePage, schema, records });
    },
  );

  app.post(
    "/attachments",
    auth,
    async (c) => {
      const authContext = c.get("auth")!;
      const body = (await readJson(c)) ?? {};
      const input = isRecord(body) ? body : {};
      const schema = typeof input.schemaId === "string" ? store.getSchema(input.schemaId) : null;
      if (!schema) return jsonError(c, 404, "Schema not found.");
      const role = authContext.memberships.find((item) => item.workspace_id === schema.workspace_id)?.role;
      if (!role || !ROLE_SETS.projectWrite.includes(role)) return jsonError(c, 403, "Insufficient permissions.");
      if (typeof input.recordId !== "string" || typeof input.filename !== "string" || typeof input.data !== "string") {
        return jsonError(c, 422, "recordId, filename and data are required.");
      }
      if (input.data.length > 2_000_000) return jsonError(c, 413, "File too large.");
      return c.json(store.createAttachment({
        workspaceId: schema.workspace_id,
        projectId: schema.project_id,
        schemaName: schema.name,
        recordId: input.recordId,
        filename: input.filename,
        mime: typeof input.mime === "string" ? input.mime : "application/octet-stream",
        data: input.data,
      }), 201);
    },
  );

  app.get(
    "/attachments",
    auth,
    async (c) => {
      const authContext = c.get("auth")!;
      const workspaceId = c.req.query("workspaceId");
      if (!workspaceId) return jsonError(c, 422, "workspaceId is required.");
      const role = authContext.memberships.find((item) => item.workspace_id === workspaceId)?.role;
      if (!role || !ROLE_SETS.read.includes(role)) return jsonError(c, 403, "Insufficient permissions.");
      return c.json(store.listAttachments(workspaceId, c.req.query("recordId") ?? undefined));
    },
  );

  app.delete(
    "/attachments/:id",
    auth,
    async (c) => {
      const authContext = c.get("auth")!;
      return store.deleteAttachment(c.req.param("id"))
        ? c.body(null, 204)
        : jsonError(c, 404, "Attachment not found.");
    },
  );

  /** Older versions stay readable by their original id after a PUT. */
  app.get(
    "/schemas/:id",
    auth,
    requireSchemaRole(...ROLE_SETS.read),
    (c) => c.json(store.getSchema(c.req.param("id"))),
  );

  /** PUT creates a NEW version row; it never mutates the addressed version. */
  app.put(
    "/schemas/:id",
    auth,
    requireSchemaRole(...ROLE_SETS.projectWrite),
    async (c) => {
      const existing = store.getSchema(c.req.param("id"))!;
      const body = await readJson(c);
      if (
        isRecord(body) &&
        body.version !== undefined &&
        (typeof body.version !== "string" || body.version.trim() === "")
      ) {
        return jsonError(c, 422, "Schema version must be a non-empty string.");
      }
      const schemaJson = schemaPayload(body) ?? existing.schema_json;
      const issues = validateSchemaJson(schemaJson);
      if (issues.length > 0) return jsonError(c, 422, "Invalid schema definition.", issues);
      const version =
        isRecord(body) && typeof body.version === "string" && body.version.trim() !== ""
          ? body.version.trim()
          : store.nextSchemaVersion(existing.project_id, existing.name);
      if (store.getSchemaByVersion(existing.project_id, existing.name, version)) {
        return jsonError(c, 409, "Schema version already exists.");
      }
      const created = store.createSchema({
        workspaceId: existing.workspace_id,
        projectId: existing.project_id,
        name: existing.name,
        version,
        schemaJson: schemaJson as Record<string, unknown>,
      })!;
      const project = store.getProject(existing.project_id)!;
      auditProject(c, project, "schema.versioned", `schema:${created.id}`);
      return c.json(created, 201);
    },
  );

  app.delete(
    "/schemas/:id",
    auth,
    requireSchemaRole(...ROLE_SETS.projectWrite),
    (c) => {
      const schema = store.getSchema(c.req.param("id"))!;
      if (!store.deleteSchema(schema.id)) return jsonError(c, 404, "Schema not found.");
      const project = store.getProject(schema.project_id)!;
      auditProject(c, project, "schema.deleted", `schema:${schema.id}`);
      return c.body(null, 204);
    },
  );

  /* ---------------------------------------------------------------- */
  /* Plans and subscriptions                                            */
  /* ---------------------------------------------------------------- */

  type PlanFields = {
    name?: string;
    description?: string | null;
    rateLimit?: number;
    cost?: number | string | null;
    metadataJson?: Record<string, unknown>;
  };

  const readPlanFields = (body: unknown): PlanFields | null => {
    if (!isRecord(body)) return null;
    const fields: PlanFields = {};
    if (body.name !== undefined) {
      if (typeof body.name !== "string" || body.name.trim() === "") return null;
      fields.name = body.name.trim();
    }
    if (
      body.description !== undefined &&
      body.description !== null &&
      typeof body.description !== "string"
    ) {
      return null;
    }
    if (body.description !== undefined) fields.description = body.description as string | null;
    const rateLimit = body.rateLimit ?? body.rate_limit;
    if (rateLimit !== undefined) {
      if (
        typeof rateLimit !== "number" ||
        !Number.isSafeInteger(rateLimit) ||
        rateLimit < 1 ||
        rateLimit > 1_000_000
      ) {
        return null;
      }
      fields.rateLimit = rateLimit;
    }
    if (
      body.cost !== undefined &&
      body.cost !== null &&
      typeof body.cost !== "number" &&
      typeof body.cost !== "string"
    ) {
      return null;
    }
    if (body.cost !== undefined) fields.cost = body.cost as number | string | null;
    const metadata = body.metadataJson ?? body.metadata_json;
    if (metadata !== undefined && !isRecord(metadata)) return null;
    if (metadata !== undefined) fields.metadataJson = metadata as Record<string, unknown>;
    return fields;
  };

  app.get(
    "/projects/:id/plans",
    auth,
    requireProjectRole(...ROLE_SETS.read),
    (c) => c.json(store.listPlans(c.req.param("id"))),
  );

  app.post(
    "/projects/:id/plans",
    auth,
    requireProjectRole(...ROLE_SETS.projectWrite),
    async (c) => {
      const fields = readPlanFields(await readJson(c));
      if (!fields || fields.name === undefined) {
        return jsonError(c, 422, "Plan name is required and all fields must be valid.");
      }
      const project = store.getProject(c.req.param("id"))!;
      const created = store.createPlan({
        workspaceId: project.workspace_id,
        projectId: project.id,
        name: fields.name,
        description: fields.description,
        rateLimit: fields.rateLimit ?? 60,
        cost: fields.cost,
        metadataJson: fields.metadataJson,
      });
      auditProject(c, project, "plan.created", `plan:${created.id}`);
      return c.json(created, 201);
    },
  );

  app.get(
    "/plans/:id",
    auth,
    requirePlanRole(...ROLE_SETS.read),
    (c) => c.json(store.getPlan(c.req.param("id"))),
  );

  app.put(
    "/plans/:id",
    auth,
    requirePlanRole(...ROLE_SETS.projectWrite),
    async (c) => {
      const fields = readPlanFields(await readJson(c));
      if (!fields) return jsonError(c, 422, "Invalid plan definition.");
      const existing = store.getPlan(c.req.param("id"))!;
      const updated = store.updatePlan(existing.id, {
        ...(fields.name === undefined ? {} : { name: fields.name }),
        ...(fields.description === undefined ? {} : { description: fields.description }),
        ...(fields.rateLimit === undefined ? {} : { rateLimit: fields.rateLimit }),
        ...(fields.cost === undefined ? {} : { cost: fields.cost }),
        ...(fields.metadataJson === undefined ? {} : { metadataJson: fields.metadataJson }),
      })!;
      return c.json(updated);
    },
  );

  app.delete(
    "/plans/:id",
    auth,
    requirePlanRole(...ROLE_SETS.projectWrite),
    (c) => {
      const plan = store.getPlan(c.req.param("id"))!;
      if (!store.deletePlan(plan.id)) return jsonError(c, 404, "Plan not found.");
      const project = store.getProject(plan.project_id)!;
      auditProject(c, project, "plan.deleted", `plan:${plan.id}`);
      return c.body(null, 204);
    },
  );

  app.post(
    "/plans/:id/subscribe",
    auth,
    requirePlanRole(...ROLE_SETS.credentials),
    async (c) => {
      const body = await readJson(c);
      if (!isRecord(body) || typeof body.apiKeyId !== "string" || body.apiKeyId.trim() === "") {
        return jsonError(c, 422, "apiKeyId is required.");
      }
      const key = store.getApiKey(body.apiKeyId.trim());
      if (!key) return jsonError(c, 404, "API key not found.");
      const plan = store.getPlan(c.req.param("id"))!;
      if (key.workspace_id !== plan.workspace_id) {
        return jsonError(c, 403, "Insufficient permissions.");
      }
      if (Number(key.revoked) === 1) return jsonError(c, 422, "API key is revoked.");
      const subscription = store.createSubscription({ apiKeyId: key.id, planId: plan.id });
      store.appendAudit({
        workspaceId: plan.workspace_id,
        actorId: c.get("auth")!.user.id,
        action: "plan.subscribed",
        target: `subscription:${subscription.id}`,
      });
      return c.json(subscription, 201);
    },
  );

  app.get(
    "/plans/:id/subscriptions",
    auth,
    requirePlanRole(...ROLE_SETS.read),
    (c) => c.json(store.listSubscriptionsForPlan(c.req.param("id"))),
  );

  app.delete(
    "/subscriptions/:id",
    auth,
    requireSubscriptionRole(...ROLE_SETS.credentials),
    (c) => {
      const subscription = store.getSubscription(c.req.param("id"))!;
      if (!store.deleteSubscription(subscription.id)) {
        return jsonError(c, 404, "Subscription not found.");
      }
      const key = store.getApiKey(subscription.api_key_id)!;
      store.appendAudit({
        workspaceId: key.workspace_id,
        actorId: c.get("auth")!.user.id,
        action: "plan.unsubscribed",
        target: `subscription:${subscription.id}`,
      });
      return c.body(null, 204);
    },
  );

  /* ---------------------------------------------------------------- */
  /* Import / export — metadata only, never secrets or variable values  */
  /* ---------------------------------------------------------------- */

  app.get(
    "/projects/:id/export",
    auth,
    requireProjectRole(...ROLE_SETS.read),
    (c) => {
      const project = store.getProject(c.req.param("id"))!;
      return c.json({
        version: 1,
        apis: store
          .listApiRecords()
          .filter((record) => record.project_id === project.id)
          .map((record) => record.definition),
        schemas: store.listSchemas(project.id),
        connections: store.listConnections(project.id).map(publicConnection),
        variables: store.listAllEnvironmentVariables(project.id).map(publicVariable),
      });
    },
  );

  app.post(
    "/projects/:id/import",
    auth,
    requireProjectRole(...ROLE_SETS.projectWrite),
    async (c) => {
      const body = await readJson(c);
      if (!isRecord(body)) return jsonError(c, 400, "Invalid JSON body.");
      if (body.version !== 1 && body.version !== "1") {
        return jsonError(c, 422, "Unsupported export version.", [
          issue("UNSUPPORTED_VERSION", "Only export version 1 can be imported.", "version"),
        ]);
      }
      const apis = Array.isArray(body.apis) ? body.apis : [];
      const schemas = Array.isArray(body.schemas) ? body.schemas : [];
      const connections = Array.isArray(body.connections) ? body.connections : [];
      const variables = Array.isArray(body.variables) ? body.variables : [];
      const project = store.getProject(c.req.param("id"))!;
      let importedApis = 0;
      let skippedApis = 0;
      let importedSchemas = 0;
      let skippedSchemas = 0;

      for (const raw of apis) {
        if (
          !isRecord(raw) ||
          typeof raw.id !== "string" ||
          raw.id === "" ||
          store.getApi(raw.id) ||
          validateApiDefinition(raw).length > 0
        ) {
          skippedApis += 1;
          continue;
        }
        const { workspaceId: _workspaceId, projectId: _projectId, ...definition } =
          raw as ApiDefinition & { workspaceId?: unknown; projectId?: unknown };
        store.createApi(definition as ApiDefinition, {
          workspaceId: project.workspace_id,
          projectId: project.id,
          ownerId: c.get("auth")!.user.id,
        });
        importedApis += 1;
      }

      for (const raw of schemas) {
        if (
          !isRecord(raw) ||
          typeof raw.name !== "string" ||
          raw.name.trim() === ""
        ) {
          skippedSchemas += 1;
          continue;
        }
        const schemaJson = raw.schemaJson ?? raw.schema_json;
        if (validateSchemaJson(schemaJson).length > 0) {
          skippedSchemas += 1;
          continue;
        }
        const name = raw.name.trim();
        const version =
          typeof raw.version === "string" && raw.version.trim() !== ""
            ? raw.version.trim()
            : store.nextSchemaVersion(project.id, name);
        if (store.getSchemaByVersion(project.id, name, version)) {
          skippedSchemas += 1;
          continue;
        }
        const created = store.createSchema({
          ...(typeof raw.id === "string" && raw.id !== "" ? { id: raw.id } : {}),
          workspaceId: project.workspace_id,
          projectId: project.id,
          name,
          version,
          schemaJson: schemaJson as Record<string, unknown>,
        });
        if (created) importedSchemas += 1;
        else skippedSchemas += 1;
      }

      // Connections and variables are exported as masked metadata only and are
      // deliberately never recreated: doing so could persist secret material.
      auditProject(c, project, "project.imported", `project:${project.id}`);
      return c.json({
        version: 1,
        imported: { apis: importedApis, schemas: importedSchemas },
        skipped: {
          apis: skippedApis,
          schemas: skippedSchemas,
          connections: connections.length,
          variables: variables.length,
        },
      });
    },
  );

  app.notFound((c) => jsonError(c, 404, "Not found."));
  app.onError((error, c) => {
    console.error(error);
    return jsonError(c, 500, "Internal server error.");
  });

  return app;
}
