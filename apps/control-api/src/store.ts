import {
  createHash,
  randomBytes,
  randomUUID,
  scryptSync,
  timingSafeEqual,
} from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { ApiDefinition, RuntimePlan } from "api-ir";
import { decryptSecret, encryptSecret } from "./crypto.ts";
import type { ConnectionType } from "./integrations.ts";

/** Public, sensitive-free event shape used by SSE and the audit log. */
export interface ControlPlaneEvent {
  id: string;
  type: string;
  apiId: string;
  status?: number;
  at: string;
}

export interface AppendEventInput {
  type: string;
  apiId: string;
  status?: number;
  /** Internal metadata; never forwarded to SSE subscribers. */
  payload?: Record<string, unknown>;
}

function parseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (typeof raw !== "string" || raw === "") return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

/* -------------------------------------------------------------------------- */
/* Authentication primitives                                                  */
/* -------------------------------------------------------------------------- */

const PASSWORD_KEY_LENGTH = 64;
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/** Scrypt with a fresh random salt. Stored as `scrypt$<salt>$<derived>`. */
export function hashPassword(password: string): string {
  const salt = randomBytes(16);
  const derived = scryptSync(password, salt, PASSWORD_KEY_LENGTH);
  return `scrypt$${salt.toString("hex")}$${derived.toString("hex")}`;
}

/** Constant-time verification against a stored scrypt hash. */
export function verifyPassword(password: string, stored: string): boolean {
  const [scheme, saltHex, hashHex] = stored.split("$");
  if (scheme !== "scrypt" || !saltHex || !hashHex) return false;
  try {
    const expected = Buffer.from(hashHex, "hex");
    if (expected.length === 0) return false;
    const actual = scryptSync(password, Buffer.from(saltHex, "hex"), expected.length);
    return expected.length === actual.length && timingSafeEqual(expected, actual);
  } catch {
    return false;
  }
}

/** SHA-256 of a bearer token or API key. Plaintext is never persisted. */
export function hashSecret(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

/** Generates an opaque, high-entropy bearer token (returned to the caller). */
export function generateToken(): string {
  return randomBytes(32).toString("base64url");
}

/** Generates an API key: a public prefix plus a secret, joined by a dot. */
export function generateApiKey(): { key: string; prefix: string } {
  const prefix = `apk_${randomBytes(6).toString("hex")}`;
  return { key: `${prefix}.${randomBytes(32).toString("base64url")}`, prefix };
}

/* -------------------------------------------------------------------------- */
/* Workspace / identity shapes                                                */
/* -------------------------------------------------------------------------- */

export const ROLES = ["owner", "admin", "developer", "viewer", "consumer"] as const;
export type Role = (typeof ROLES)[number];

export function isRole(value: unknown): value is Role {
  return typeof value === "string" && (ROLES as readonly string[]).includes(value);
}

export interface User {
  id: string;
  email: string;
  name: string | null;
  created_at: string;
}

interface UserRow extends User {
  password_hash: string;
}

export interface Session {
  id: string;
  user_id: string;
  expires_at: string;
}

export interface Workspace {
  id: string;
  name: string;
  owner_id: string;
  created_at: string;
}

export interface WorkspaceMembership {
  workspace_id: string;
  user_id: string;
  role: Role;
}

export interface Project {
  id: string;
  workspace_id: string;
  name: string;
  description: string | null;
  created_at: string;
}

export interface Environment {
  id: string;
  project_id: string;
  name: string;
  config: Record<string, unknown>;
}

export interface ApiKey {
  id: string;
  project_id: string;
  workspace_id: string;
  name: string;
  prefix: string;
  scopes: string[];
  revoked: boolean;
  created_at: string;
}

interface ApiKeyRow extends Omit<ApiKey, "scopes"> {
  scopes: string;
  key_hash: string;
}

/**
 * Integration connection. `config` is decrypted on read and is for internal
 * use (connectivity probes/updates) only; HTTP routes expose a masked view.
 */
export interface Connection {
  id: string;
  workspace_id: string;
  project_id: string;
  type: ConnectionType;
  name: string;
  config: Record<string, unknown>;
  created_at: string;
}

interface ConnectionRow {
  id: string;
  workspace_id: string;
  project_id: string;
  type: string;
  name: string;
  config_encrypted: string;
  created_at: string;
}

/** `value` is decrypted on read; only a masked form is ever served over HTTP. */
export interface EnvironmentVariable {
  id: string;
  project_id: string;
  environment: string;
  key: string;
  value: string;
  updated_at: string;
}

interface EnvironmentVariableRow {
  id: string;
  project_id: string;
  environment: string;
  key: string;
  value_encrypted: string;
  updated_at: string;
}

export interface AuditLog {
  id: string;
  workspace_id: string;
  actor_id: string;
  action: string;
  target: string;
  at: string;
}

/**
 * Sensitive-free telemetry for one execution. Request bodies, headers and
 * secrets are never part of this shape — only routing/status metadata.
 */
export interface Execution {
  id: string;
  apiId: string;
  workspaceId: string | null;
  endpointId: string | null;
  environment: string | null;
  method: string | null;
  path: string | null;
  status: number;
  durationMs: number;
  traceId: string;
  at: string;
  errorCode: string | null;
}

/** Input for `recordExecution`; ids and timestamps are generated when omitted. */
export interface ExecutionInput {
  apiId: string;
  workspaceId?: string | null;
  endpointId?: string | null;
  environment?: string | null;
  method?: string | null;
  path?: string | null;
  status: number;
  durationMs: number;
  errorCode?: string | null;
  /** Raw trace snapshot; the store redacts and bounds it before persisting. */
  details?: unknown;
  id?: string;
  traceId?: string;
  at?: string;
}

/** Marker written wherever a sensitive value was removed from a trace. */
export const REDACTED_VALUE = "***REDACTED***";
/** Marker written wherever a captured trace had to be cut to stay bounded. */
export const TRUNCATED_VALUE = "***TRUNCATED***";
/** Hard cap (in UTF-8 bytes) for a serialized execution detail snapshot. */
export const EXECUTION_DETAILS_MAX_BYTES = 64 * 1024;

const SENSITIVE_KEY =
  /authorization|api[-_]?key|cookie|token|secret|password|passwd|credential/i;

/** Full, redacted snapshot of one execution, persisted as JSON beside its row. */
export interface ExecutionDetails {
  id: string;
  traceId: string;
  apiId: string;
  workspaceId: string | null;
  endpointId: string | null;
  environment: string | null;
  /** HTTP method used to execute the workflow (distinct from the transport method). */
  method: string | null;
  request: {
    /** Transport method of the control-plane request. */
    method: string | null;
    path: string | null;
    query: Record<string, unknown>;
    /** Redacted HTTP headers of the control-plane request. */
    headers: Record<string, unknown>;
    /** Redacted headers supplied in the execution payload for the API under test. */
    executionHeaders: Record<string, unknown>;
    params: Record<string, unknown>;
    body: unknown;
    sourceIp: string | null;
    userAgent: string | null;
  };
  response: {
    /** Status returned by the executed API (may differ from the transport status). */
    status: number;
    /** HTTP status of the control-plane response that carried the result. */
    transportStatus: number;
    headers: Record<string, unknown>;
    body: unknown;
  };
  /** Per-node results (`{ output }` or `{ error }`), keyed by node id. */
  steps: Record<string, unknown>;
  events: unknown[];
  error: { code: string | null; message: string | null } | null;
  durationMs: number;
  at: string;
  /** Present (true) only when the snapshot exceeded the storage cap. */
  truncated?: boolean;
  /** Present only when truncation happened. */
  truncation?: string;
}

/**
 * Recursively replaces any object key matching a credential-like pattern with
 * a fixed marker. Header maps go through the same helper, so `authorization`,
 * `x-api-key`, `cookie`, `set-cookie` and friends are masked identically.
 * The input is never mutated and cyclic structures are cut short.
 */
export function redactSensitive(value: unknown): unknown {
  const secrets = new Set<string>();
  return scrubValues(maskKeys(value, new WeakSet<object>(), secrets), secrets);
}

function maskKeys(value: unknown, seen: WeakSet<object>, secrets: Set<string>): unknown {
  if (Array.isArray(value)) {
    if (seen.has(value)) return "[Circular]";
    seen.add(value);
    const result = value.map((entry) => maskKeys(entry, seen, secrets));
    seen.delete(value);
    return result;
  }
  if (value !== null && typeof value === "object") {
    if (seen.has(value)) return "[Circular]";
    seen.add(value);
    const result: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) {
      if (SENSITIVE_KEY.test(key)) {
        // Remember the plaintext just long enough to erase echoes of it that
        // landed under an innocuous key (e.g. a greeting built from a secret).
        if (typeof entry === "string" && entry.length >= 6) secrets.add(entry);
        result[key] = REDACTED_VALUE;
      } else {
        result[key] = maskKeys(entry, seen, secrets);
      }
    }
    seen.delete(value);
    return result;
  }
  return value;
}

function scrubValues(value: unknown, secrets: Set<string>): unknown {
  if (secrets.size === 0) return value;
  if (typeof value === "string") {
    let result = value;
    for (const secret of secrets) result = result.split(secret).join(REDACTED_VALUE);
    return result;
  }
  if (Array.isArray(value)) return value.map((entry) => scrubValues(entry, secrets));
  if (value !== null && typeof value === "object") {
    const result: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) {
      result[key] = scrubValues(entry, secrets);
    }
    return result;
  }
  return value;
}

function byteLength(json: string): number {
  return Buffer.byteLength(json, "utf8");
}

function boundText(value: string): string {
  return value.length <= 512 ? value : `${value.slice(0, 512)}${TRUNCATED_VALUE}`;
}

function bounded(value: unknown, depth = 0): unknown {
  if (typeof value === "string") return boundText(value);
  if (Array.isArray(value)) {
    return value.slice(0, 20).map((entry) => bounded(entry, depth + 1));
  }
  if (value !== null && typeof value === "object" && depth < 8) {
    const result: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value).slice(0, 40)) {
      result[key] = bounded(entry, depth + 1);
    }
    return result;
  }
  return value;
}

/**
 * Serializes a trace to at most 64 KB. Large bodies/lists are replaced with an
 * explicit marker first; a final metadata-only fallback guarantees the bound
 * even for pathological query strings or error messages.
 */
export function serializeExecutionDetails(details: ExecutionDetails): string {
  const full = JSON.stringify(details);
  if (byteLength(full) <= EXECUTION_DETAILS_MAX_BYTES) return full;

  const capped: ExecutionDetails = {
    ...details,
    truncated: true,
    truncation: TRUNCATED_VALUE,
    request: {
      ...details.request,
      query: bounded(details.request.query) as Record<string, unknown>,
      headers: bounded(details.request.headers) as Record<string, unknown>,
      executionHeaders: bounded(details.request.executionHeaders) as Record<string, unknown>,
      params: bounded(details.request.params) as Record<string, unknown>,
      body: TRUNCATED_VALUE,
    },
    response: {
      ...details.response,
      headers: bounded(details.response.headers) as Record<string, unknown>,
      body: TRUNCATED_VALUE,
    },
    steps: bounded(details.steps) as Record<string, unknown>,
    events: Array.isArray(details.events) ? (bounded(details.events) as unknown[]) : [],
  };
  const reduced = JSON.stringify(capped);
  if (byteLength(reduced) <= EXECUTION_DETAILS_MAX_BYTES) return reduced;

  const minimal: ExecutionDetails = {
    ...details,
    truncated: true,
    truncation: TRUNCATED_VALUE,
    request: {
      method: details.request.method,
      path: details.request.path === null ? null : boundText(details.request.path),
      query: {},
      headers: {},
      executionHeaders: {},
      params: {},
      body: TRUNCATED_VALUE,
      sourceIp: details.request.sourceIp,
      userAgent:
        details.request.userAgent === null ? null : boundText(details.request.userAgent),
    },
    response: {
      status: details.response.status,
      transportStatus: details.response.transportStatus,
      headers: {},
      body: TRUNCATED_VALUE,
    },
    steps: {},
    events: [],
    error: details.error
      ? {
          code: details.error.code,
          message:
            details.error.message === null ? null : boundText(details.error.message),
        }
      : null,
  };
  return JSON.stringify(minimal);
}

/** Safe, body-free detail view used by `?details=1` on the executions list. */
export interface ExecutionDetailSummary {
  request: {
    method: string | null;
    path: string | null;
    sourceIp: string | null;
    userAgent: string | null;
  };
  response: { status: number };
  error: ExecutionDetails["error"];
  truncated: boolean;
}

export function summarizeExecutionDetails(details: ExecutionDetails): ExecutionDetailSummary {
  return {
    request: {
      method: details.request.method,
      path: details.request.path,
      sourceIp: details.request.sourceIp,
      userAgent: details.request.userAgent,
    },
    response: { status: details.response.status },
    error: details.error,
    truncated: details.truncated === true,
  };
}

/** Aggregated, dashboard-ready view over the execution table. */
export interface ExecutionMetrics {
  total: number;
  errors: number;
  errorRate: number;
  avgLatencyMs: number;
  byStatus: Record<string, number>;
  byApi: Array<{
    apiId: string;
    total: number;
    errors: number;
    avgLatencyMs: number;
  }>;
}

interface ExecutionRow {
  id: string;
  api_id: string;
  workspace_id: string | null;
  endpoint_id: string | null;
  environment: string | null;
  method: string | null;
  path: string | null;
  status: number;
  duration_ms: number;
  trace_id: string;
  at: string;
  error_code: string | null;
  /** Redacted, size-bounded JSON snapshot; absent for legacy executions. */
  details_json: string | null;
}

/** Ownership metadata stored alongside (never inside) the API-IR definition. */
export interface ApiRecord {
  definition: ApiDefinition;
  workspace_id: string | null;
  project_id: string | null;
  owner_id: string | null;
  updated_at: string | null;
}

/** An immutable published snapshot plus its per-environment lifecycle flags. */
export interface ApiVersion {
  id: string;
  api_id: string;
  version: string;
  environment: string;
  plan: RuntimePlan;
  published_at: string;
  active: boolean;
  deprecated: boolean;
  retired: boolean;
}

/** Lightweight descriptor used by runtimes to discover published plans. */
export interface PlanDescriptor {
  id: string;
  apiId: string;
  version: string;
  environment: string;
  active: boolean;
}

/** A versioned, immutable JSON Schema definition owned by a project. */
export interface SchemaDefinition {
  id: string;
  workspace_id: string;
  project_id: string;
  name: string;
  version: string;
  schema_json: Record<string, unknown>;
  created_at: string;
}

/** A monetised, rate-limited usage plan attached to a project. */
export interface Plan {
  id: string;
  workspace_id: string;
  project_id: string;
  name: string;
  description: string | null;
  rate_limit: number;
  cost: number | string | null;
  metadata_json: Record<string, unknown>;
}

export type SubscriptionStatus = "active" | "canceled";

/** Binds a consumer API key to a plan; only `active` subscriptions enforce limits. */
export interface Subscription {
  id: string;
  api_key_id: string;
  plan_id: string;
  status: SubscriptionStatus;
  created_at: string;
}

/** Canonical lifecycle environments; short aliases are accepted on input. */
export const ENVIRONMENTS = ["development", "staging", "production"] as const;
export type EnvironmentName = (typeof ENVIRONMENTS)[number];

/** Maps `dev`/`development`, `stage`/`staging` and `prod`/`production`. */
export function canonicalEnvironment(value: unknown): string | null {
  if (value === undefined || value === null || value === "") return "development";
  if (typeof value !== "string" || value.trim() === "") return null;
  const normalized = value.trim().toLowerCase();
  if (normalized === "dev" || normalized === "development") return "development";
  if (normalized === "stage" || normalized === "staging") return "staging";
  if (normalized === "prod" || normalized === "production") return "production";
  return normalized;
}

interface ApiRecordRow {
  definition: string;
  workspace_id: string | null;
  project_id: string | null;
  owner_id: string | null;
  updated_at: string | null;
}

interface ApiVersionRow {
  id: string;
  api_id: string;
  version: string;
  environment: string;
  plan_id: string;
  plan_json: string;
  published_at: string;
  active: number;
  deprecated: number;
  retired: number;
}

interface SchemaRow {
  id: string;
  workspace_id: string;
  project_id: string;
  name: string;
  version: string;
  schema_json: string;
  created_at: string;
}

interface PlanRow {
  id: string;
  workspace_id: string;
  project_id: string;
  name: string;
  description: string | null;
  rate_limit: number;
  cost: string | null;
  metadata_json: string;
}

interface SubscriptionRow {
  id: string;
  api_key_id: string;
  plan_id: string;
  status: string;
  created_at: string;
}

/**
 * Local persistence for the control plane. Only `node:sqlite` is used: no
 * external database, no native dependency and no network access.
 *
 * Published plans are additionally stored as immutable snapshots in the event
 * table (id `plan:<plan.id>`) so a new publication can never rewrite an older
 * version's plan. Those snapshot rows are filtered out of `listEvents()`.
 */
export class Store {
  readonly path: string;
  readonly db: DatabaseSync;

  constructor(path: string = process.env.DATABASE_PATH || "data/control-plane.sqlite") {
    this.path = path;
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS apis (
        id TEXT PRIMARY KEY,
        definition TEXT NOT NULL,
        compiled TEXT,
        published_version TEXT,
        updated_at TEXT,
        workspace_id TEXT,
        project_id TEXT,
        owner_id TEXT
      );
      CREATE TABLE IF NOT EXISTS api_versions (
        id TEXT PRIMARY KEY,
        api_id TEXT NOT NULL,
        version TEXT NOT NULL,
        environment TEXT NOT NULL,
        plan_id TEXT NOT NULL,
        plan_json TEXT NOT NULL,
        published_at TEXT NOT NULL,
        active INTEGER NOT NULL DEFAULT 0,
        deprecated INTEGER NOT NULL DEFAULT 0,
        retired INTEGER NOT NULL DEFAULT 0,
        UNIQUE (api_id, version, environment)
      );
      CREATE INDEX IF NOT EXISTS idx_api_versions_api
        ON api_versions (api_id, environment);
      CREATE TABLE IF NOT EXISTS events (
        id TEXT PRIMARY KEY,
        type TEXT,
        api_id TEXT,
        payload TEXT,
        at TEXT
      );

      CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        email TEXT NOT NULL UNIQUE,
        password_hash TEXT NOT NULL,
        name TEXT,
        created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS sessions (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        token_hash TEXT NOT NULL UNIQUE,
        expires_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS workspaces (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        owner_id TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS workspace_members (
        workspace_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        role TEXT NOT NULL,
        PRIMARY KEY (workspace_id, user_id)
      );
      CREATE TABLE IF NOT EXISTS projects (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        name TEXT NOT NULL,
        description TEXT,
        created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS environments (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        name TEXT NOT NULL,
        config_json TEXT NOT NULL
      );
      -- Only encrypted envelopes are stored; no plaintext secret is persisted.
      CREATE TABLE IF NOT EXISTS connections (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        project_id TEXT NOT NULL,
        type TEXT NOT NULL,
        name TEXT NOT NULL,
        config_encrypted TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_connections_project
        ON connections (project_id, created_at);
      CREATE TABLE IF NOT EXISTS environment_variables (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        environment TEXT NOT NULL,
        key TEXT NOT NULL,
        value_encrypted TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE (project_id, environment, key)
      );
      CREATE INDEX IF NOT EXISTS idx_variables_scope
        ON environment_variables (project_id, environment);
      CREATE TABLE IF NOT EXISTS api_keys (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        workspace_id TEXT NOT NULL,
        name TEXT NOT NULL,
        key_hash TEXT NOT NULL UNIQUE,
        prefix TEXT NOT NULL,
        revoked INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS audit_logs (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        actor_id TEXT NOT NULL,
        action TEXT NOT NULL,
        target TEXT NOT NULL,
        at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS executions (
        id TEXT PRIMARY KEY,
        api_id TEXT NOT NULL,
        workspace_id TEXT,
        endpoint_id TEXT,
        environment TEXT,
        method TEXT,
        path TEXT,
        status INTEGER NOT NULL,
        duration_ms INTEGER NOT NULL,
        trace_id TEXT NOT NULL,
        at TEXT NOT NULL,
        error_code TEXT,
        details_json TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_executions_workspace
        ON executions (workspace_id, at);
      CREATE INDEX IF NOT EXISTS idx_executions_api
        ON executions (api_id, at);
      -- Schema versions are immutable: one row per (project, name, version).
      CREATE TABLE IF NOT EXISTS schemas (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        project_id TEXT NOT NULL,
        name TEXT NOT NULL,
        version TEXT NOT NULL,
        schema_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS idx_schemas_version
        ON schemas (project_id, name, version);
      CREATE INDEX IF NOT EXISTS idx_schemas_project
        ON schemas (project_id, name, created_at);
      CREATE TABLE IF NOT EXISTS plans (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        project_id TEXT NOT NULL,
        name TEXT NOT NULL,
        description TEXT,
        rate_limit INTEGER NOT NULL,
        cost TEXT,
        metadata_json TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_plans_project
        ON plans (project_id, id);
      CREATE TABLE IF NOT EXISTS subscriptions (
        id TEXT PRIMARY KEY,
        api_key_id TEXT NOT NULL,
        plan_id TEXT NOT NULL,
        status TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_subscriptions_key
        ON subscriptions (api_key_id, status);
      CREATE INDEX IF NOT EXISTS idx_subscriptions_plan
        ON subscriptions (plan_id);
      -- Only key hashes (never plaintext keys) and UTC minute buckets are stored.
      CREATE TABLE IF NOT EXISTS schedules (
        id TEXT PRIMARY KEY,
        api_id TEXT NOT NULL,
        endpoint_id TEXT,
        expression TEXT NOT NULL,
        method TEXT NOT NULL,
        path TEXT NOT NULL,
        body_json TEXT NOT NULL DEFAULT '{}',
        enabled INTEGER NOT NULL DEFAULT 1,
        last_run_at TEXT,
        created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS webhooks (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        name TEXT NOT NULL,
        url TEXT NOT NULL,
        events_json TEXT NOT NULL,
        secret TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS app_pages (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        project_id TEXT NOT NULL,
        slug TEXT NOT NULL,
        name TEXT NOT NULL,
        schema_id TEXT,
        type TEXT NOT NULL,
        config_json TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL,
        UNIQUE (project_id, slug)
      );
      CREATE TABLE IF NOT EXISTS attachments (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        project_id TEXT NOT NULL,
        schema_name TEXT NOT NULL,
        record_id TEXT NOT NULL,
        filename TEXT NOT NULL,
        mime TEXT NOT NULL,
        data TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS market_apps (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        app_key TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        UNIQUE (workspace_id, app_key)
      );
      CREATE TABLE IF NOT EXISTS rate_limit_counters (
        key_hash TEXT NOT NULL,
        minute_bucket TEXT NOT NULL,
        count INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (key_hash, minute_bucket)
      );
    `);
    this.migrateApis();
    this.migrateKeyScopes();
    this.migrateExecutions();
  }

  /**
   * Old databases may predate workspace ownership. Missing columns are added
   * without touching existing definitions, then legacy rows are attached to
   * the first available workspace/project so they stay reachable.
   */
  private migrateKeyScopes(): void {
    const columns = new Set(
      (this.db.prepare("PRAGMA table_info(api_keys)").all() as Array<{ name: string }>).map(
        (column) => column.name,
      ),
    );
    if (!columns.has("scopes")) {
      this.db.exec("ALTER TABLE api_keys ADD COLUMN scopes TEXT NOT NULL DEFAULT '[]'");
    }
  }

  private migrateApis(): void {
    const columns = new Set(
      (this.db.prepare("PRAGMA table_info(apis)").all() as Array<{ name: string }>).map(
        (column) => column.name,
      ),
    );
    for (const column of ["workspace_id", "project_id", "owner_id"]) {
      if (!columns.has(column)) {
        this.db.exec(`ALTER TABLE apis ADD COLUMN ${column} TEXT`);
      }
    }
    const workspace = this.db
      .prepare("SELECT id, owner_id FROM workspaces ORDER BY created_at, id LIMIT 1")
      .get() as { id: string; owner_id: string } | undefined;
    if (!workspace) return;
    const project = this.db
      .prepare(
        "SELECT id FROM projects WHERE workspace_id = ? ORDER BY created_at, id LIMIT 1",
      )
      .get(workspace.id) as { id: string } | undefined;
    this.db
      .prepare(
        `UPDATE apis SET workspace_id = ?, project_id = ?,
           owner_id = COALESCE(owner_id, ?)
         WHERE workspace_id IS NULL OR workspace_id = ''`,
      )
      .run(workspace.id, project?.id ?? null, workspace.owner_id);
  }

  /** Older databases predate traces; the new column is added without a rewrite. */
  private migrateExecutions(): void {
    const columns = new Set(
      (
        this.db.prepare("PRAGMA table_info(executions)").all() as Array<{ name: string }>
      ).map((column) => column.name),
    );
    if (!columns.has("details_json")) {
      this.db.exec("ALTER TABLE executions ADD COLUMN details_json TEXT");
    }
  }

  close(): void {
    this.db.close();
  }

  createApi(
    definition: ApiDefinition,
    context: {
      workspaceId?: string | null;
      projectId?: string | null;
      ownerId?: string | null;
    } = {},
  ): ApiDefinition {
    const stored: ApiDefinition = {
      ...definition,
      id: definition.id || randomUUID(),
    };
    this.db
      .prepare(
        `INSERT INTO apis
           (id, definition, compiled, published_version, updated_at,
            workspace_id, project_id, owner_id)
         VALUES (?, ?, NULL, NULL, ?, ?, ?, ?)`,
      )
      .run(
        stored.id,
        JSON.stringify(stored),
        new Date().toISOString(),
        context.workspaceId ?? null,
        context.projectId ?? null,
        context.ownerId ?? null,
      );
    return stored;
  }

  getApi(id: string): ApiDefinition | null {
    const row = this.db
      .prepare("SELECT definition FROM apis WHERE id = ?")
      .get(id) as { definition: string } | undefined;
    return row ? parseJson<ApiDefinition | null>(row.definition, null) : null;
  }

  listApis(): ApiDefinition[] {
    const rows = this.db
      .prepare("SELECT definition FROM apis ORDER BY id")
      .all() as Array<{ definition: string }>;
    return rows.map((row) => parseJson<ApiDefinition>(row.definition, null!)).filter(Boolean);
  }

  updateApi(id: string, definition: ApiDefinition): ApiDefinition | null {
    const result = this.db
      .prepare("UPDATE apis SET definition = ?, updated_at = ? WHERE id = ?")
      .run(JSON.stringify(definition), new Date().toISOString(), id);
    return Number(result.changes) > 0 ? definition : null;
  }

  deleteApi(id: string): boolean {
    const result = this.db.prepare("DELETE FROM apis WHERE id = ?").run(id);
    return Number(result.changes) > 0;
  }

  private toApiRecord(row: ApiRecordRow): ApiRecord {
    return {
      definition: parseJson<ApiDefinition>(row.definition, null!),
      workspace_id: row.workspace_id,
      project_id: row.project_id,
      owner_id: row.owner_id,
      updated_at: row.updated_at,
    };
  }

  /** API-IR plus its ownership columns; published definitions stay untouched. */
  getApiRecord(id: string): ApiRecord | null {
    const row = this.db
      .prepare(
        `SELECT definition, workspace_id, project_id, owner_id, updated_at
         FROM apis WHERE id = ?`,
      )
      .get(id) as ApiRecordRow | undefined;
    return row ? this.toApiRecord(row) : null;
  }

  listApiRecords(): ApiRecord[] {
    const rows = this.db
      .prepare(
        `SELECT definition, workspace_id, project_id, owner_id, updated_at
         FROM apis ORDER BY id`,
      )
      .all() as ApiRecordRow[];
    return rows.map((row) => this.toApiRecord(row));
  }

  listApisForWorkspace(workspaceId: string): ApiDefinition[] {
    return this.listApiRecords()
      .filter((record) => record.workspace_id === workspaceId)
      .map((record) => record.definition);
  }

  getApiForWorkspace(workspaceId: string, apiId: string): ApiDefinition | null {
    const record = this.getApiRecord(apiId);
    return record?.workspace_id === workspaceId ? record.definition : null;
  }

  /** Reassigns the creator/owner without changing the immutable API-IR. */
  setApiOwner(id: string, ownerId: string): ApiDefinition | null {
    const result = this.db
      .prepare("UPDATE apis SET owner_id = ?, updated_at = ? WHERE id = ?")
      .run(ownerId, new Date().toISOString(), id);
    return Number(result.changes) > 0 ? this.getApi(id) : null;
  }

  /** Resolves a lifecycle environment (and its id) inside one project. */
  resolveEnvironment(projectId: string, requested?: unknown): Environment | null {
    const canonical = canonicalEnvironment(requested);
    if (!canonical) return null;
    const environments = this.listEnvironments(projectId);
    const direct = environments.find((entry) => entry.id === requested);
    if (direct) return direct;
    const aliases: Record<string, string[]> = {
      development: ["development", "dev"],
      staging: ["staging", "stage"],
      production: ["production", "prod"],
    };
    const names = aliases[canonical] ?? [canonical];
    return (
      environments.find((entry) => names.includes(entry.name.trim().toLowerCase())) ?? null
    );
  }

  private toVersion(row: ApiVersionRow): ApiVersion {
    return {
      id: row.id,
      api_id: row.api_id,
      version: row.version,
      environment: row.environment,
      plan: parseJson<RuntimePlan>(row.plan_json, null!),
      published_at: row.published_at,
      active: Number(row.active) === 1,
      deprecated: Number(row.deprecated) === 1,
      retired: Number(row.retired) === 1,
    };
  }

  private findVersionRows(
    apiId: string,
    version: string,
    environment?: string,
  ): ApiVersionRow[] {
    return environment === undefined
      ? (this.db
          .prepare(
            "SELECT * FROM api_versions WHERE api_id = ? AND version = ? ORDER BY rowid",
          )
          .all(apiId, version) as ApiVersionRow[])
      : (this.db
          .prepare(
            `SELECT * FROM api_versions
             WHERE api_id = ? AND version = ? AND environment = ?
             ORDER BY rowid LIMIT 1`,
          )
          .all(apiId, version, environment) as ApiVersionRow[]);
  }

  private transaction(work: () => void): void {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      work();
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  /** Stores an immutable snapshot and makes it the sole active version in its environment. */
  saveVersion(input: {
    apiId: string;
    version: string;
    environment: string;
    plan: RuntimePlan;
  }): ApiVersion | null {
    const id = randomUUID();
    const at = new Date().toISOString();
    this.transaction(() => {
      this.db
        .prepare(
          `INSERT INTO api_versions
             (id, api_id, version, environment, plan_id, plan_json, published_at,
              active, deprecated, retired)
           VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0, 0)
           ON CONFLICT (api_id, version, environment) DO UPDATE SET
             active = 0,
             deprecated = 0,
             retired = 0`,
        )
        .run(
          id,
          input.apiId,
          input.version,
          input.environment,
          input.plan.id,
          JSON.stringify(input.plan),
          at,
        );
      this.db
        .prepare(
          `UPDATE api_versions SET active = 0
           WHERE api_id = ? AND environment = ? AND version <> ?`,
        )
        .run(input.apiId, input.environment, input.version);
      this.db
        .prepare(
          `UPDATE api_versions SET active = 1
           WHERE api_id = ? AND environment = ? AND version = ?`,
        )
        .run(input.apiId, input.environment, input.version);
    });
    return this.getVersion(input.apiId, input.version, input.environment);
  }

  listVersions(apiId: string, environment?: string): ApiVersion[] {
    const rows =
      environment === undefined
        ? (this.db
            .prepare("SELECT * FROM api_versions WHERE api_id = ? ORDER BY published_at, rowid")
            .all(apiId) as ApiVersionRow[])
        : (this.db
            .prepare(
              `SELECT * FROM api_versions WHERE api_id = ? AND environment = ?
               ORDER BY published_at, rowid`,
            )
            .all(apiId, environment) as ApiVersionRow[]);
    return rows.map((row) => this.toVersion(row));
  }

  getVersion(apiId: string, version: string, environment?: string): ApiVersion | null {
    const row = this.findVersionRows(apiId, version, environment)[0];
    return row ? this.toVersion(row) : null;
  }

  getActiveVersion(apiId: string, environment?: string): ApiVersion | null {
    const row =
      environment === undefined
        ? (this.db
            .prepare(
              `SELECT * FROM api_versions
               WHERE api_id = ? AND active = 1 AND retired = 0
               ORDER BY CASE WHEN environment = 'development' THEN 0 ELSE 1 END,
                        published_at DESC, rowid DESC LIMIT 1`,
            )
            .get(apiId) as ApiVersionRow | undefined)
        : (this.db
            .prepare(
              `SELECT * FROM api_versions
               WHERE api_id = ? AND environment = ? AND active = 1 AND retired = 0
               ORDER BY published_at DESC, rowid DESC LIMIT 1`,
            )
            .get(apiId, environment) as ApiVersionRow | undefined);
    return row ? this.toVersion(row) : null;
  }

  activateVersion(
    apiId: string,
    version: string,
    environment?: string,
  ): ApiVersion | null {
    const existing = this.findVersionRows(apiId, version, environment)[0];
    if (!existing) return null;
    this.transaction(() => {
      this.db
        .prepare("UPDATE api_versions SET active = 0 WHERE api_id = ? AND environment = ?")
        .run(existing.api_id, existing.environment);
      this.db.prepare("UPDATE api_versions SET active = 1 WHERE id = ?").run(existing.id);
    });
    return this.getVersion(apiId, version, existing.environment);
  }

  deprecateVersion(
    apiId: string,
    version: string,
    environment?: string,
  ): ApiVersion | null {
    const existing = this.findVersionRows(apiId, version, environment)[0];
    if (!existing) return null;
    this.db.prepare("UPDATE api_versions SET deprecated = 1 WHERE id = ?").run(existing.id);
    return this.getVersion(apiId, version, existing.environment);
  }

  retireVersion(apiId: string, version: string, environment?: string): ApiVersion | null {
    const existing = this.findVersionRows(apiId, version, environment)[0];
    if (!existing) return null;
    this.db
      .prepare("UPDATE api_versions SET retired = 1, active = 0 WHERE id = ?")
      .run(existing.id);
    return this.getVersion(apiId, version, existing.environment);
  }

  deactivateVersion(apiId: string, version: string, environment?: string): ApiVersion | null {
    const existing = this.findVersionRows(apiId, version, environment)[0];
    if (!existing) return null;
    this.db.prepare("UPDATE api_versions SET active = 0 WHERE id = ?").run(existing.id);
    return this.getVersion(apiId, version, existing.environment);
  }

  /** Published plan descriptors for runtime discovery; retired rows are excluded. */
  listPlanDescriptors(): PlanDescriptor[] {
    const rows = this.db
      .prepare(
        `SELECT v.plan_id, v.api_id, v.version, v.environment, v.active
         FROM api_versions v JOIN apis a ON a.id = v.api_id
         WHERE v.retired = 0
         ORDER BY v.api_id, v.published_at, v.rowid`,
      )
      .all() as Array<{
      plan_id: string;
      api_id: string;
      version: string;
      environment: string;
      active: number;
    }>;
    return rows.map((row) => ({
      id: row.plan_id,
      apiId: row.api_id,
      version: row.version,
      environment: row.environment,
      active: Number(row.active) === 1,
    }));
  }

  /** Records the active compiled plan and keeps an immutable version snapshot. */
  savePublished(apiId: string, version: string, plan: RuntimePlan): void {
    const at = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE apis SET compiled = ?, published_version = ?, updated_at = ? WHERE id = ?`,
      )
      .run(JSON.stringify(plan), version, at, apiId);
    // The first snapshot for a given plan id wins; publications are immutable.
    this.db
      .prepare(
        `INSERT OR IGNORE INTO events (id, type, api_id, payload, at)
         VALUES (?, 'plan', ?, ?, ?)`,
      )
      .run(`plan:${plan.id}`, apiId, JSON.stringify(plan), at);
  }

  /**
   * Looks up a published plan by plan id or, as a convenience, an API id
   * (returning the active/last published plan for that API).
   */
  getPlanById(id: string): RuntimePlan | null {
    const row = this.db
      .prepare("SELECT plan_json FROM api_versions WHERE plan_id = ? AND retired = 0 ORDER BY published_at DESC LIMIT 1")
      .get(id) as { plan_json: string } | undefined;
    return row ? (JSON.parse(row.plan_json) as RuntimePlan) : null;
  }

  getPublishedPlan(id: string): RuntimePlan | null {
    // A known snapshot is served by plan id (even when superseded), unless it
    // was retired. Explicitly re-activating a retired row makes it servable.
    const versionRow = this.db
      .prepare(
        `SELECT plan_json, retired, active FROM api_versions
         WHERE plan_id = ? ORDER BY active DESC, rowid DESC LIMIT 1`,
      )
      .get(id) as
      | { plan_json: string; retired: number; active: number }
      | undefined;
    if (versionRow) {
      if (Number(versionRow.retired) === 1 && Number(versionRow.active) !== 1) return null;
      return parseJson<RuntimePlan | null>(versionRow.plan_json, null);
    }

    // By API id only the active, non-retired version is served.
    const active = this.getActiveVersion(id);
    if (active) return active.plan;

    const snapshot = this.db
      .prepare("SELECT payload FROM events WHERE id = ? AND type = 'plan'")
      .get(`plan:${id}`) as { payload: string } | undefined;
    if (snapshot) return parseJson<RuntimePlan | null>(snapshot.payload, null);

    const row = this.db
      .prepare("SELECT compiled FROM apis WHERE id = ?")
      .get(id) as { compiled: string | null } | undefined;
    if (row?.compiled) return parseJson<RuntimePlan | null>(row.compiled, null);

    const latest = this.db
      .prepare(
        `SELECT payload FROM events WHERE type = 'plan' AND api_id = ?
         ORDER BY at DESC LIMIT 1`,
      )
      .get(id) as { payload: string } | undefined;
    return latest ? parseJson<RuntimePlan | null>(latest.payload, null) : null;
  }

  appendEvent(input: AppendEventInput): ControlPlaneEvent {
    const event: ControlPlaneEvent = {
      id: randomUUID(),
      type: input.type,
      apiId: input.apiId,
      ...(input.status === undefined ? {} : { status: input.status }),
      at: new Date().toISOString(),
    };
    this.db
      .prepare(
        `INSERT INTO events (id, type, api_id, payload, at) VALUES (?, ?, ?, ?, ?)`,
      )
      .run(
        event.id,
        event.type,
        event.apiId,
        JSON.stringify({ ...(input.payload ?? {}), ...(input.status === undefined ? {} : { status: input.status }) }),
        event.at,
      );
    return event;
  }

  /** Chronological audit log; internal plan snapshots are excluded. */
  listEvents(limit = 200): ControlPlaneEvent[] {
    const rows = this.db
      .prepare(
        `SELECT id, type, api_id, payload, at FROM events
         WHERE type <> 'plan' ORDER BY rowid ASC LIMIT ?`,
      )
      .all(limit) as Array<{
      id: string;
      type: string;
      api_id: string;
      payload: string | null;
      at: string;
    }>;
    return rows.map((row) => {
      const payload = parseJson<Record<string, unknown>>(row.payload, {});
      return {
        id: row.id,
        type: row.type,
        apiId: row.api_id,
        ...(typeof payload.status === "number" ? { status: payload.status } : {}),
        at: row.at,
      };
    });
  }

  /* ------------------------------------------------------------------ */
  /* Users and sessions                                                  */
  /* ------------------------------------------------------------------ */

  private toUser(row: UserRow): User {
    return {
      id: row.id,
      email: row.email,
      name: row.name,
      created_at: row.created_at,
    };
  }

  private toApiKey(row: ApiKeyRow): ApiKey {
    return {
      id: row.id,
      project_id: row.project_id,
      workspace_id: row.workspace_id,
      name: row.name,
      prefix: row.prefix,
      scopes: typeof row.scopes === "string" ? JSON.parse(row.scopes) : [],
      revoked: Number(row.revoked) === 1,
      created_at: row.created_at,
    };
  }

  createUser(email: string, password: string, name?: string): User {
    const row: UserRow = {
      id: randomUUID(),
      email,
      password_hash: hashPassword(password),
      name: name ?? null,
      created_at: new Date().toISOString(),
    };
    this.db
      .prepare(
        `INSERT INTO users (id, email, password_hash, name, created_at)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(row.id, row.email, row.password_hash, row.name, row.created_at);
    return this.toUser(row);
  }

  getUserByEmail(email: string): User | null {
    const row = this.db
      .prepare("SELECT id, email, name, created_at, password_hash FROM users WHERE email = ?")
      .get(email) as UserRow | undefined;
    return row ? this.toUser(row) : null;
  }

  authenticateUser(email: string, password: string): User | null {
    const row = this.db
      .prepare("SELECT id, email, name, created_at, password_hash FROM users WHERE email = ?")
      .get(email) as UserRow | undefined;
    return row && verifyPassword(password, row.password_hash) ? this.toUser(row) : null;
  }

  createSession(userId: string, token: string, ttlMs = SESSION_TTL_MS): Session {
    const session: Session = {
      id: randomUUID(),
      user_id: userId,
      expires_at: new Date(Date.now() + ttlMs).toISOString(),
    };
    this.db
      .prepare(
        "INSERT INTO sessions (id, user_id, token_hash, expires_at) VALUES (?, ?, ?, ?)",
      )
      .run(session.id, userId, hashSecret(token), session.expires_at);
    return session;
  }

  /** Resolves a bearer token to its user; expired sessions are rejected. */
  resolveSession(token: string): User | null {
    const row = this.db
      .prepare(
        `SELECT u.id, u.email, u.name, u.created_at, s.expires_at
         FROM sessions s JOIN users u ON u.id = s.user_id
         WHERE s.token_hash = ?`,
      )
      .get(hashSecret(token)) as (User & { expires_at: string }) | undefined;
    if (!row || Date.parse(row.expires_at) <= Date.now()) return null;
    return this.toUser(row);
  }

  deleteSession(token: string): boolean {
    const result = this.db
      .prepare("DELETE FROM sessions WHERE token_hash = ?")
      .run(hashSecret(token));
    return Number(result.changes) > 0;
  }

  /* ------------------------------------------------------------------ */
  /* Workspaces and memberships                                          */
  /* ------------------------------------------------------------------ */

  createWorkspace(name: string, ownerId: string): Workspace {
    const workspace: Workspace = {
      id: randomUUID(),
      name,
      owner_id: ownerId,
      created_at: new Date().toISOString(),
    };
    this.db
      .prepare(
        `INSERT INTO workspaces (id, name, owner_id, created_at) VALUES (?, ?, ?, ?)`,
      )
      .run(workspace.id, workspace.name, workspace.owner_id, workspace.created_at);
    this.addWorkspaceMember(workspace.id, ownerId, "owner");
    return workspace;
  }

  getWorkspace(id: string): Workspace | null {
    return (
      (this.db
        .prepare("SELECT id, name, owner_id, created_at FROM workspaces WHERE id = ?")
        .get(id) as Workspace | undefined) ?? null
    );
  }

  updateWorkspace(id: string, name: string): Workspace | null {
    const result = this.db.prepare("UPDATE workspaces SET name = ? WHERE id = ?").run(name, id);
    return result.changes > 0 ? this.getWorkspace(id) : null;
  }

  listWorkspacesForUser(userId: string): Workspace[] {
    return this.db
      .prepare(
        `SELECT w.id, w.name, w.owner_id, w.created_at
         FROM workspaces w JOIN workspace_members m ON m.workspace_id = w.id
         WHERE m.user_id = ? ORDER BY w.created_at, w.id`,
      )
      .all(userId) as Workspace[];
  }

  addWorkspaceMember(
    workspaceId: string,
    userId: string,
    role: Role,
  ): WorkspaceMembership {
    const membership: WorkspaceMembership = {
      workspace_id: workspaceId,
      user_id: userId,
      role,
    };
    this.db
      .prepare(
        `INSERT INTO workspace_members (workspace_id, user_id, role) VALUES (?, ?, ?)
         ON CONFLICT(workspace_id, user_id) DO UPDATE SET role = excluded.role`,
      )
      .run(workspaceId, userId, role);
    return membership;
  }

  updateWorkspaceMember(
    workspaceId: string,
    userId: string,
    role: Role,
  ): WorkspaceMembership | null {
    const result = this.db
      .prepare("UPDATE workspace_members SET role = ? WHERE workspace_id = ? AND user_id = ?")
      .run(role, workspaceId, userId);
    return Number(result.changes) > 0
      ? { workspace_id: workspaceId, user_id: userId, role }
      : null;
  }

  listWorkspaceMembers(workspaceId: string): WorkspaceMembership[] {
    return this.db
      .prepare(
        "SELECT workspace_id, user_id, role FROM workspace_members WHERE workspace_id = ? ORDER BY user_id",
      )
      .all(workspaceId) as WorkspaceMembership[];
  }

  getMembership(workspaceId: string, userId: string): Role | null {
    const row = this.db
      .prepare("SELECT role FROM workspace_members WHERE workspace_id = ? AND user_id = ?")
      .get(workspaceId, userId) as { role: string } | undefined;
    return row && isRole(row.role) ? row.role : null;
  }

  listMembershipsForUser(userId: string): WorkspaceMembership[] {
    return this.db
      .prepare(
        "SELECT workspace_id, user_id, role FROM workspace_members WHERE user_id = ? ORDER BY workspace_id",
      )
      .all(userId) as WorkspaceMembership[];
  }

  /* ------------------------------------------------------------------ */
  /* Projects and environments                                           */
  /* ------------------------------------------------------------------ */

  /** Creates a project together with its three default empty environments. */
  createProject(
    workspaceId: string,
    name: string,
    description?: string,
  ): Project {
    const project: Project = {
      id: randomUUID(),
      workspace_id: workspaceId,
      name,
      description: description ?? null,
      created_at: new Date().toISOString(),
    };
    this.db
      .prepare(
        `INSERT INTO projects (id, workspace_id, name, description, created_at)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(project.id, project.workspace_id, project.name, project.description, project.created_at);
    const insertEnvironment = this.db.prepare(
      "INSERT INTO environments (id, project_id, name, config_json) VALUES (?, ?, ?, ?)",
    );
    for (const environmentName of ["dev", "staging", "production"]) {
      insertEnvironment.run(randomUUID(), project.id, environmentName, "{}");
    }
    return project;
  }

  getProject(id: string): Project | null {
    return (
      (this.db
        .prepare(
          "SELECT id, workspace_id, name, description, created_at FROM projects WHERE id = ?",
        )
        .get(id) as Project | undefined) ?? null
    );
  }

  listProjects(workspaceId: string): Project[] {
    return this.db
      .prepare(
        "SELECT id, workspace_id, name, description, created_at FROM projects WHERE workspace_id = ? ORDER BY created_at, id",
      )
      .all(workspaceId) as Project[];
  }

  updateProject(
    id: string,
    patch: { name?: string; description?: string | null },
  ): Project | null {
    const project = this.getProject(id);
    if (!project) return null;
    const updated: Project = {
      ...project,
      name: patch.name ?? project.name,
      description:
        patch.description === undefined ? project.description : patch.description,
    };
    this.db
      .prepare("UPDATE projects SET name = ?, description = ? WHERE id = ?")
      .run(updated.name, updated.description, id);
    return updated;
  }

  deleteProject(id: string): boolean {
    // Remove dependent rows before their parents so no subscription is orphaned.
    this.db
      .prepare(
        `DELETE FROM subscriptions
         WHERE plan_id IN (SELECT id FROM plans WHERE project_id = ?)
            OR api_key_id IN (SELECT id FROM api_keys WHERE project_id = ?)`,
      )
      .run(id, id);
    this.db.prepare("DELETE FROM plans WHERE project_id = ?").run(id);
    this.db.prepare("DELETE FROM schemas WHERE project_id = ?").run(id);
    this.db.prepare("DELETE FROM api_keys WHERE project_id = ?").run(id);
    this.db.prepare("DELETE FROM connections WHERE project_id = ?").run(id);
    this.db.prepare("DELETE FROM environment_variables WHERE project_id = ?").run(id);
    this.db.prepare("DELETE FROM environments WHERE project_id = ?").run(id);
    const result = this.db.prepare("DELETE FROM projects WHERE id = ?").run(id);
    return Number(result.changes) > 0;
  }

  listEnvironments(projectId: string): Environment[] {
    const rows = this.db
      .prepare("SELECT id, project_id, name, config_json FROM environments WHERE project_id = ? ORDER BY rowid")
      .all(projectId) as Array<{
      id: string;
      project_id: string;
      name: string;
      config_json: string;
    }>;
    return rows.map((row) => ({
      id: row.id,
      project_id: row.project_id,
      name: row.name,
      config: parseJson<Record<string, unknown>>(row.config_json, {}),
    }));
  }

  getEnvironment(id: string): Environment | null {
    const row = this.db
      .prepare("SELECT id, project_id, name, config_json FROM environments WHERE id = ?")
      .get(id) as
      | { id: string; project_id: string; name: string; config_json: string }
      | undefined;
    if (!row) return null;
    return {
      id: row.id,
      project_id: row.project_id,
      name: row.name,
      config: parseJson<Record<string, unknown>>(row.config_json, {}),
    };
  }

  updateEnvironment(id: string, config: unknown): Environment | null {
    const serialized = config === undefined ? "{}" : JSON.stringify(config);
    const result = this.db
      .prepare("UPDATE environments SET config_json = ? WHERE id = ?")
      .run(serialized, id);
    return Number(result.changes) > 0 ? this.getEnvironment(id) : null;
  }

  /* ------------------------------------------------------------------ */
  /* Integration connections (AES-256-GCM at rest)                       */
  /* ------------------------------------------------------------------ */

  private toConnection(row: ConnectionRow): Connection {
    const decrypted = decryptSecret(row.config_encrypted) ?? "{}";
    return {
      id: row.id,
      workspace_id: row.workspace_id,
      project_id: row.project_id,
      type: row.type as ConnectionType,
      name: row.name,
      config: parseJson<Record<string, unknown>>(decrypted, {}),
      created_at: row.created_at,
    };
  }


  createSchedule(input: {
    apiId: string;
    endpointId?: string | null;
    expression: string;
    method?: string;
    path?: string;
    body?: unknown;
  }): Record<string, unknown> {
    const row = {
      id: randomUUID(),
      api_id: input.apiId,
      endpoint_id: input.endpointId ?? null,
      expression: input.expression,
      method: input.method ?? "GET",
      path: input.path ?? "/",
      body_json: JSON.stringify(input.body ?? {}),
      enabled: 1,
      last_run_at: null,
      created_at: new Date().toISOString(),
    };
    this.db
      .prepare(
        `INSERT INTO schedules (id, api_id, endpoint_id, expression, method, path, body_json, enabled, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)`,
      )
      .run(row.id, row.api_id, row.endpoint_id, row.expression, row.method, row.path, row.body_json, row.created_at);
    return row;
  }

  listSchedules(apiId?: string): Array<Record<string, unknown>> {
    const rows = (apiId
      ? this.db.prepare("SELECT * FROM schedules WHERE api_id = ? ORDER BY created_at").all(apiId)
      : this.db.prepare("SELECT * FROM schedules ORDER BY created_at").all()) as Array<Record<string, unknown>>;
    return rows.map((row) => ({
      id: row.id,
      apiId: row.api_id,
      endpointId: row.endpoint_id,
      expression: row.expression,
      method: row.method,
      path: row.path,
      body: JSON.parse(String(row.body_json ?? "{}")),
      enabled: Number(row.enabled) === 1,
      lastRunAt: row.last_run_at ?? null,
      createdAt: row.created_at,
    }));
  }

  deleteSchedule(id: string): boolean {
    return this.db.prepare("DELETE FROM schedules WHERE id = ?").run(id).changes > 0;
  }

  setScheduleEnabled(id: string, enabled: boolean): boolean {
    return this.db.prepare("UPDATE schedules SET enabled = ? WHERE id = ?").run(enabled ? 1 : 0, id).changes > 0;
  }

  markScheduleRun(id: string): void {
    this.db.prepare("UPDATE schedules SET last_run_at = ? WHERE id = ?").run(new Date().toISOString(), id);
  }

  createWebhook(input: {
    workspaceId: string;
    name: string;
    url: string;
    events: string[];
    secret: string;
  }): Record<string, unknown> {
    const row = {
      id: randomUUID(),
      workspace_id: input.workspaceId,
      name: input.name,
      url: input.url,
      events_json: JSON.stringify(input.events),
      secret: input.secret,
      enabled: 1,
      created_at: new Date().toISOString(),
    };
    this.db
      .prepare(
        `INSERT INTO webhooks (id, workspace_id, name, url, events_json, secret, enabled, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 1, ?)`,
      )
      .run(row.id, row.workspace_id, row.name, row.url, row.events_json, row.secret, row.created_at);
    return row;
  }

  listWebhooks(workspaceId: string): Array<Record<string, unknown>> {
    const rows = this.db
      .prepare("SELECT * FROM webhooks WHERE workspace_id = ? ORDER BY created_at")
      .all(workspaceId) as Array<Record<string, unknown>>;
    return rows.map((row) => ({
      id: row.id,
      workspaceId: row.workspace_id,
      name: row.name,
      url: row.url,
      events: JSON.parse(String(row.events_json ?? "[]")),
      enabled: Number(row.enabled) === 1,
      createdAt: row.created_at,
    }));
  }

  listWebhookDeliveries(workspaceId: string): Array<Record<string, unknown>> {
    const rows = this.db
      .prepare("SELECT id, workspace_id, name, url, events_json FROM webhooks WHERE workspace_id = ?")
      .all(workspaceId) as Array<Record<string, unknown>>;
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      url: row.url,
      events: JSON.parse(String(row.events_json ?? "[]")),
    }));
  }

  getWebhookSecret(id: string): string | null {
    const row = this.db
      .prepare("SELECT secret FROM webhooks WHERE id = ?")
      .get(id) as { secret: string } | undefined;
    return row?.secret ?? null;
  }

  deleteWebhook(id: string): boolean {
    return this.db.prepare("DELETE FROM webhooks WHERE id = ?").run(id).changes > 0;
  }


  createPage(input: {
    workspaceId: string;
    projectId: string;
    slug: string;
    name: string;
    schemaId?: string | null;
    type: string;
    config?: Record<string, unknown>;
  }): Record<string, unknown> {
    const row = {
      id: randomUUID(),
      workspace_id: input.workspaceId,
      project_id: input.projectId,
      slug: input.slug,
      name: input.name,
      schema_id: input.schemaId ?? null,
      type: input.type,
      config: input.config ?? {},
      created_at: new Date().toISOString(),
    };
    this.db
      .prepare(
        `INSERT INTO app_pages (id, workspace_id, project_id, slug, name, schema_id, type, config_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(row.id, row.workspace_id, row.project_id, row.slug, row.name, row.schema_id ?? null, row.type, JSON.stringify(row.config), row.created_at);
    return { id: row.id, slug: row.slug, name: row.name, schemaId: row.schema_id ?? null, type: row.type, createdAt: row.created_at };
  }

  listPages(projectId: string): Array<Record<string, unknown>> {
    return (this.db.prepare("SELECT id, slug, name, schema_id, type, created_at FROM app_pages WHERE project_id = ? ORDER BY created_at").all(projectId) as Array<Record<string, unknown>>)
      .map((row) => ({ id: row.id, slug: row.slug, name: row.name, schemaId: row.schema_id ?? null, type: row.type, createdAt: row.created_at }));
  }

  getPageBySlug(workspaceId: string, projectId: string, slug: string): Record<string, unknown> | null {
    const row = this.db
      .prepare("SELECT * FROM app_pages WHERE workspace_id = ? AND project_id = ? AND slug = ?")
      .get(workspaceId, projectId, slug) as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      id: row.id,
      slug: row.slug,
      name: row.name,
      schemaId: row.schema_id ?? null,
      type: row.type,
      config: JSON.parse(String(row.config_json ?? "{}")),
      createdAt: row.created_at,
    };
  }

  getPage(id: string): Record<string, unknown> | null {
    const row = this.db.prepare("SELECT * FROM app_pages WHERE id = ?").get(id) as Record<string, unknown> | undefined;
    return row ? { ...row, config: JSON.parse(String(row.config_json ?? "{}")) } : null;
  }

  updatePage(id: string, config: Record<string, unknown>): Record<string, unknown> | null {
    const result = this.db.prepare("UPDATE app_pages SET config_json = ? WHERE id = ?").run(JSON.stringify(config), id);
    return result.changes > 0 ? this.getPage(id) : null;
  }

  deletePage(id: string): boolean {
    return this.db.prepare("DELETE FROM app_pages WHERE id = ?").run(id).changes > 0;
  }

  createAttachment(input: {
    workspaceId: string;
    projectId: string;
    schemaName: string;
    recordId: string;
    filename: string;
    mime: string;
    data: string;
  }): Record<string, unknown> {
    const row = {
      id: randomUUID(),
      ...input,
      created_at: new Date().toISOString(),
    };
    this.db
      .prepare(
        `INSERT INTO attachments (id, workspace_id, project_id, schema_name, record_id, filename, mime, data, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(row.id, row.workspace_id, row.project_id, row.schema_name, row.record_id, row.filename, row.mime, row.data, row.created_at);
    return { id: row.id, filename: row.filename, mime: row.mime, createdAt: row.created_at };
  }

  listAttachments(workspaceId: string, recordId?: string): Array<Record<string, unknown>> {
    const rows = (recordId
      ? this.db.prepare("SELECT id, filename, mime, created_at FROM attachments WHERE workspace_id = ? AND record_id = ? ORDER BY created_at DESC").all(workspaceId, recordId)
      : this.db.prepare("SELECT id, filename, mime, created_at FROM attachments WHERE workspace_id = ? ORDER BY created_at DESC").all(workspaceId)) as Array<Record<string, unknown>>;
    return rows.map((row) => ({ id: row.id, filename: row.filename, mime: row.mime, createdAt: row.created_at }));
  }

  deleteAttachment(id: string): boolean {
    return this.db.prepare("DELETE FROM attachments WHERE id = ?").run(id).changes > 0;
  }

  installApp(workspaceId: string, key: string): Record<string, unknown> {
    const row = {
      id: randomUUID(),
      workspace_id: workspaceId,
      app_key: key,
      enabled: 1,
      created_at: new Date().toISOString(),
    };
    this.db
      .prepare(
        `INSERT INTO market_apps (id, workspace_id, app_key, enabled, created_at)
         VALUES (?, ?, ?, 1, ?)
         ON CONFLICT (workspace_id, app_key) DO UPDATE SET enabled = 1`,
      )
      .run(row.id, row.workspace_id, row.app_key, row.created_at);
    return row;
  }

  uninstallApp(workspaceId: string, key: string): boolean {
    return this.db
      .prepare("DELETE FROM market_apps WHERE workspace_id = ? AND app_key = ?")
      .run(workspaceId, key).changes > 0;
  }

  isAppInstalled(workspaceId: string, key: string): boolean {
    return Boolean(
      this.db
        .prepare("SELECT 1 FROM market_apps WHERE workspace_id = ? AND app_key = ? AND enabled = 1")
        .get(workspaceId, key),
    );
  }

  listInstalledApps(workspaceId: string): string[] {
    return (
      this.db
        .prepare("SELECT app_key FROM market_apps WHERE workspace_id = ? AND enabled = 1")
        .all(workspaceId) as Array<{ app_key: string }>
    ).map((row) => row.app_key);
  }

  createConnection(input: {
    workspaceId: string;
    projectId: string;
    type: ConnectionType;
    name: string;
    config: Record<string, unknown>;
  }): Connection {
    const row: ConnectionRow = {
      id: randomUUID(),
      workspace_id: input.workspaceId,
      project_id: input.projectId,
      type: input.type,
      name: input.name,
      config_encrypted: encryptSecret(JSON.stringify(input.config)),
      created_at: new Date().toISOString(),
    };
    this.db
      .prepare(
        `INSERT INTO connections
           (id, workspace_id, project_id, type, name, config_encrypted, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        row.id,
        row.workspace_id,
        row.project_id,
        row.type,
        row.name,
        row.config_encrypted,
        row.created_at,
      );
    return this.toConnection(row);
  }

  /** Decrypted internal shape; never serialized directly by a route. */
  getConnection(id: string): Connection | null {
    const row = this.db.prepare("SELECT * FROM connections WHERE id = ?").get(id) as
      | ConnectionRow
      | undefined;
    return row ? this.toConnection(row) : null;
  }

  getConnectionForWorkspace(workspaceId: string, id: string): Connection | null {
    const connection = this.getConnection(id);
    return connection?.workspace_id === workspaceId ? connection : null;
  }

  listConnections(projectId: string): Connection[] {
    const rows = this.db
      .prepare("SELECT * FROM connections WHERE project_id = ? ORDER BY created_at, id")
      .all(projectId) as ConnectionRow[];
    return rows.map((row) => this.toConnection(row));
  }

  updateConnection(
    id: string,
    patch: { name?: string; config?: Record<string, unknown> },
  ): Connection | null {
    const row = this.db.prepare("SELECT * FROM connections WHERE id = ?").get(id) as
      | ConnectionRow
      | undefined;
    if (!row) return null;
    const name = patch.name ?? row.name;
    const configEncrypted =
      patch.config === undefined
        ? row.config_encrypted
        : encryptSecret(JSON.stringify(patch.config));
    this.db
      .prepare("UPDATE connections SET name = ?, config_encrypted = ? WHERE id = ?")
      .run(name, configEncrypted, id);
    return this.getConnection(id);
  }

  deleteConnection(id: string): boolean {
    const result = this.db.prepare("DELETE FROM connections WHERE id = ?").run(id);
    return Number(result.changes) > 0;
  }

  /* ------------------------------------------------------------------ */
  /* Environment variables (AES-256-GCM at rest)                         */
  /* ------------------------------------------------------------------ */

  private toVariable(row: EnvironmentVariableRow): EnvironmentVariable {
    return {
      id: row.id,
      project_id: row.project_id,
      environment: row.environment,
      key: row.key,
      value: decryptSecret(row.value_encrypted) ?? "",
      updated_at: row.updated_at,
    };
  }

  setEnvironmentVariable(input: {
    projectId: string;
    environment: string;
    key: string;
    value: string;
  }): EnvironmentVariable {
    this.db
      .prepare(
        `INSERT INTO environment_variables
           (id, project_id, environment, key, value_encrypted, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(project_id, environment, key)
         DO UPDATE SET value_encrypted = excluded.value_encrypted,
                       updated_at = excluded.updated_at`,
      )
      .run(
        randomUUID(),
        input.projectId,
        input.environment,
        input.key,
        encryptSecret(input.value),
        new Date().toISOString(),
      );
    return this.getEnvironmentVariable(input.projectId, input.environment, input.key)!;
  }

  getEnvironmentVariable(
    projectId: string,
    environment: string,
    key: string,
  ): EnvironmentVariable | null {
    const row = this.db
      .prepare(
        `SELECT * FROM environment_variables
         WHERE project_id = ? AND environment = ? AND key = ?`,
      )
      .get(projectId, environment, key) as EnvironmentVariableRow | undefined;
    return row ? this.toVariable(row) : null;
  }

  listEnvironmentVariables(projectId: string, environment: string): EnvironmentVariable[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM environment_variables
         WHERE project_id = ? AND environment = ? ORDER BY key`,
      )
      .all(projectId, environment) as EnvironmentVariableRow[];
    return rows.map((row) => this.toVariable(row));
  }

  /** Every variable in a project across environments (values still encrypted internally). */
  listAllEnvironmentVariables(projectId: string): EnvironmentVariable[] {
    const rows = this.db
      .prepare(
        "SELECT * FROM environment_variables WHERE project_id = ? ORDER BY environment, key",
      )
      .all(projectId) as EnvironmentVariableRow[];
    return rows.map((row) => this.toVariable(row));
  }

  deleteEnvironmentVariable(projectId: string, environment: string, key: string): boolean {
    const result = this.db
      .prepare(
        `DELETE FROM environment_variables
         WHERE project_id = ? AND environment = ? AND key = ?`,
      )
      .run(projectId, environment, key);
    return Number(result.changes) > 0;
  }

  /* ------------------------------------------------------------------ */
  /* API keys (hashed at rest)                                           */
  /* ------------------------------------------------------------------ */

  createApiKey(input: {
    projectId: string;
    workspaceId: string;
    name: string;
    key: string;
    prefix: string;
    scopes?: string[];
  }): ApiKey {
    const row: ApiKeyRow = {
      id: randomUUID(),
      project_id: input.projectId,
      workspace_id: input.workspaceId,
      name: input.name,
      key_hash: hashSecret(input.key),
      prefix: input.prefix,
      scopes: JSON.stringify(input.scopes ?? []),
      revoked: false,
      created_at: new Date().toISOString(),
    };
    this.db
      .prepare(
        `INSERT INTO api_keys (id, project_id, workspace_id, name, key_hash, prefix, scopes, revoked, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?)`,
      )
      .run(
        row.id,
        row.project_id,
        row.workspace_id,
        row.name,
        row.key_hash,
        row.prefix,
        row.scopes,
        row.created_at,
      );
    return this.toApiKey(row);
  }

  listApiKeys(projectId: string): ApiKey[] {
    const rows = this.db
      .prepare(
        "SELECT id, project_id, workspace_id, name, key_hash, prefix, revoked, created_at FROM api_keys WHERE project_id = ? ORDER BY created_at, id",
      )
      .all(projectId) as ApiKeyRow[];
    return rows.map((row) => this.toApiKey(row));
  }

  /** Internal shape including the hash; never returned by an HTTP route. */
  getApiKey(id: string): ApiKeyRow | null {
    return (
      (this.db.prepare("SELECT * FROM api_keys WHERE id = ?").get(id) as
        | ApiKeyRow
        | undefined) ?? null
    );
  }

  /** Resolves a presented API key by its SHA-256 hash; the plaintext is never stored. */
  getApiKeyByPrefix(prefix: string): ApiKey | null {
    const row = this.db
      .prepare("SELECT * FROM api_keys WHERE prefix = ? ORDER BY created_at DESC LIMIT 1")
      .get(prefix) as ApiKeyRow | undefined;
    return row ? this.toApiKey(row) : null;
  }

  getApiKeyByHash(keyHash: string): ApiKeyRow | null {
    return (
      (this.db.prepare("SELECT * FROM api_keys WHERE key_hash = ?").get(keyHash) as
        | ApiKeyRow
        | undefined) ?? null
    );
  }

  /** Public shape of a single key (never includes the hash). */
  getPublicApiKey(id: string): ApiKey | null {
    const row = this.getApiKey(id);
    return row ? this.toApiKey(row) : null;
  }

  revokeApiKey(id: string): boolean {
    const result = this.db
      .prepare("UPDATE api_keys SET revoked = 1 WHERE id = ?")
      .run(id);
    return Number(result.changes) > 0;
  }

  rotateApiKey(id: string, key: string, prefix: string): ApiKey | null {
    const result = this.db
      .prepare("UPDATE api_keys SET key_hash = ?, prefix = ?, revoked = 0 WHERE id = ?")
      .run(hashSecret(key), prefix, id);
    if (Number(result.changes) === 0) return null;
    const row = this.getApiKey(id);
    return row ? this.toApiKey(row) : null;
  }

  /* ------------------------------------------------------------------ */
  /* JSON Schema registry — versions are immutable once written          */
  /* ------------------------------------------------------------------ */

  private toSchema(row: SchemaRow): SchemaDefinition {
    return {
      id: row.id,
      workspace_id: row.workspace_id,
      project_id: row.project_id,
      name: row.name,
      version: row.version,
      schema_json: parseJson<Record<string, unknown>>(row.schema_json, {}),
      created_at: row.created_at,
    };
  }

  getSchema(id: string): SchemaDefinition | null {
    const row = this.db.prepare("SELECT * FROM schemas WHERE id = ?").get(id) as
      | SchemaRow
      | undefined;
    return row ? this.toSchema(row) : null;
  }

  getSchemaByVersion(projectId: string, name: string, version: string): SchemaDefinition | null {
    const row = this.db
      .prepare("SELECT * FROM schemas WHERE project_id = ? AND name = ? AND version = ?")
      .get(projectId, name, version) as SchemaRow | undefined;
    return row ? this.toSchema(row) : null;
  }

  listSchemas(projectId: string): SchemaDefinition[] {
    const rows = this.db
      .prepare("SELECT * FROM schemas WHERE project_id = ? ORDER BY name, created_at, id")
      .all(projectId) as SchemaRow[];
    return rows.map((row) => this.toSchema(row));
  }

  /** Next version for a name, preferring numeric sequences (1, 2, 3, ...). */
  nextSchemaVersion(projectId: string, name: string): string {
    const versions = this.db
      .prepare("SELECT version FROM schemas WHERE project_id = ? AND name = ?")
      .all(projectId, name) as Array<{ version: string }>;
    const numbers = versions
      .map((row) => Number(row.version))
      .filter((value) => Number.isSafeInteger(value) && value > 0);
    if (versions.length > 0 && numbers.length === versions.length) {
      return String(Math.max(...numbers) + 1);
    }
    return `v${versions.length + 1}`;
  }

  /** Null means the id or the (project, name, version) tuple already exists. */
  createSchema(input: {
    id?: string;
    workspaceId: string;
    projectId: string;
    name: string;
    version: string;
    schemaJson: Record<string, unknown>;
  }): SchemaDefinition | null {
    const id = input.id ?? randomUUID();
    if (this.getSchema(id) || this.getSchemaByVersion(input.projectId, input.name, input.version)) {
      return null;
    }
    this.db
      .prepare(
        `INSERT INTO schemas (id, workspace_id, project_id, name, version, schema_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.workspaceId,
        input.projectId,
        input.name,
        input.version,
        JSON.stringify(input.schemaJson),
        new Date().toISOString(),
      );
    return this.getSchema(id);
  }

  deleteSchema(id: string): boolean {
    return Number(this.db.prepare("DELETE FROM schemas WHERE id = ?").run(id).changes) > 0;
  }

  /* ------------------------------------------------------------------ */
  /* Plans and subscriptions                                             */
  /* ------------------------------------------------------------------ */

  private toPlan(row: PlanRow): Plan {
    return {
      id: row.id,
      workspace_id: row.workspace_id,
      project_id: row.project_id,
      name: row.name,
      description: row.description,
      rate_limit: Number(row.rate_limit),
      cost: parseJson<number | string | null>(row.cost ?? "null", null),
      metadata_json: parseJson<Record<string, unknown>>(row.metadata_json, {}),
    };
  }

  createPlan(input: {
    workspaceId: string;
    projectId: string;
    name: string;
    description?: string | null;
    rateLimit: number;
    cost?: number | string | null;
    metadataJson?: Record<string, unknown>;
  }): Plan {
    const row: PlanRow = {
      id: randomUUID(),
      workspace_id: input.workspaceId,
      project_id: input.projectId,
      name: input.name,
      description: input.description ?? null,
      rate_limit: input.rateLimit,
      cost: JSON.stringify(input.cost ?? null),
      metadata_json: JSON.stringify(input.metadataJson ?? {}),
    };
    this.db
      .prepare(
        `INSERT INTO plans (id, workspace_id, project_id, name, description,
                            rate_limit, cost, metadata_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        row.id,
        row.workspace_id,
        row.project_id,
        row.name,
        row.description,
        row.rate_limit,
        row.cost,
        row.metadata_json,
      );
    return this.toPlan(row);
  }

  getPlan(id: string): Plan | null {
    const row = this.db.prepare("SELECT * FROM plans WHERE id = ?").get(id) as PlanRow | undefined;
    return row ? this.toPlan(row) : null;
  }

  listPlans(projectId: string): Plan[] {
    const rows = this.db
      .prepare("SELECT * FROM plans WHERE project_id = ? ORDER BY id")
      .all(projectId) as PlanRow[];
    return rows.map((row) => this.toPlan(row));
  }

  updatePlan(
    id: string,
    patch: {
      name?: string;
      description?: string | null;
      rateLimit?: number;
      cost?: number | string | null;
      metadataJson?: Record<string, unknown>;
    },
  ): Plan | null {
    const row = this.db.prepare("SELECT * FROM plans WHERE id = ?").get(id) as
      | PlanRow
      | undefined;
    if (!row) return null;
    this.db
      .prepare(
        `UPDATE plans SET name = ?, description = ?, rate_limit = ?, cost = ?, metadata_json = ?
         WHERE id = ?`,
      )
      .run(
        patch.name ?? row.name,
        patch.description === undefined ? row.description : patch.description,
        patch.rateLimit ?? row.rate_limit,
        patch.cost === undefined ? row.cost : JSON.stringify(patch.cost),
        patch.metadataJson === undefined
          ? row.metadata_json
          : JSON.stringify(patch.metadataJson),
        id,
      );
    return this.getPlan(id);
  }

  /** Deleting a plan also removes its subscriptions. */
  deletePlan(id: string): boolean {
    this.db.prepare("DELETE FROM subscriptions WHERE plan_id = ?").run(id);
    return Number(this.db.prepare("DELETE FROM plans WHERE id = ?").run(id).changes) > 0;
  }

  private toSubscription(row: SubscriptionRow): Subscription {
    return {
      id: row.id,
      api_key_id: row.api_key_id,
      plan_id: row.plan_id,
      status: row.status === "active" ? "active" : "canceled",
      created_at: row.created_at,
    };
  }

  createSubscription(input: { apiKeyId: string; planId: string }): Subscription {
    const row: SubscriptionRow = {
      id: randomUUID(),
      api_key_id: input.apiKeyId,
      plan_id: input.planId,
      status: "active",
      created_at: new Date().toISOString(),
    };
    this.db
      .prepare(
        `INSERT INTO subscriptions (id, api_key_id, plan_id, status, created_at)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(row.id, row.api_key_id, row.plan_id, row.status, row.created_at);
    return this.toSubscription(row);
  }

  getSubscription(id: string): Subscription | null {
    const row = this.db.prepare("SELECT * FROM subscriptions WHERE id = ?").get(id) as
      | SubscriptionRow
      | undefined;
    return row ? this.toSubscription(row) : null;
  }

  listSubscriptionsForPlan(planId: string): Subscription[] {
    const rows = this.db
      .prepare("SELECT * FROM subscriptions WHERE plan_id = ? ORDER BY created_at, id")
      .all(planId) as SubscriptionRow[];
    return rows.map((row) => this.toSubscription(row));
  }

  getActiveSubscriptionForApiKey(apiKeyId: string): Subscription | null {
    const row = this.db
      .prepare(
        `SELECT * FROM subscriptions
         WHERE api_key_id = ? AND status = 'active' ORDER BY created_at, id LIMIT 1`,
      )
      .get(apiKeyId) as SubscriptionRow | undefined;
    return row ? this.toSubscription(row) : null;
  }

  deleteSubscription(id: string): boolean {
    return Number(this.db.prepare("DELETE FROM subscriptions WHERE id = ?").run(id).changes) > 0;
  }

  /**
   * Atomically increments the counter for one key hash in one UTC minute.
   * Returns the count after the increment so callers can compare it to a plan's
   * rate limit. Only hashes are stored — the plaintext key never reaches here.
   */
  consumeRateLimit(keyHash: string, minuteBucket: string): number {
    let count = 0;
    this.transaction(() => {
      this.db
        .prepare(
          `INSERT INTO rate_limit_counters (key_hash, minute_bucket, count)
           VALUES (?, ?, 1)
           ON CONFLICT(key_hash, minute_bucket) DO UPDATE SET count = count + 1`,
        )
        .run(keyHash, minuteBucket);
      const row = this.db
        .prepare(
          "SELECT count FROM rate_limit_counters WHERE key_hash = ? AND minute_bucket = ?",
        )
        .get(keyHash, minuteBucket) as { count: number } | undefined;
      count = Number(row?.count ?? 0);
    });
    return count;
  }

  /* ------------------------------------------------------------------ */
  /* Audit log                                                           */
  /* ------------------------------------------------------------------ */

  appendAudit(input: {
    workspaceId: string;
    actorId: string;
    action: string;
    target: string;
  }): AuditLog {
    const entry: AuditLog = {
      id: randomUUID(),
      workspace_id: input.workspaceId,
      actor_id: input.actorId,
      action: input.action,
      target: input.target,
      at: new Date().toISOString(),
    };
    this.db
      .prepare(
        `INSERT INTO audit_logs (id, workspace_id, actor_id, action, target, at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        entry.id,
        entry.workspace_id,
        entry.actor_id,
        entry.action,
        entry.target,
        entry.at,
      );
    return entry;
  }

  listAuditLogs(workspaceId: string, limit = 200): AuditLog[] {
    return this.db
      .prepare(
        `SELECT id, workspace_id, actor_id, action, target, at FROM audit_logs
         WHERE workspace_id = ? ORDER BY rowid ASC LIMIT ?`,
      )
      .all(workspaceId, limit) as AuditLog[];
  }

  /* ------------------------------------------------------------------ */
  /* Execution telemetry                                                 */
  /* ------------------------------------------------------------------ */

  private toExecution(row: ExecutionRow): Execution {
    return {
      id: row.id,
      apiId: row.api_id,
      workspaceId: row.workspace_id,
      endpointId: row.endpoint_id,
      environment: row.environment,
      method: row.method,
      path: row.path,
      status: Number(row.status),
      durationMs: Number(row.duration_ms),
      traceId: row.trace_id,
      at: row.at,
      errorCode: row.error_code,
    };
  }

  /**
   * Persists one execution row. The caller may supply a request id (so it can
   * be echoed to the client); otherwise a fresh one is generated. Any supplied
   * trace is redacted and size-bounded here, so no plaintext secret can be
   * persisted even if a caller forgets to sanitize it.
   */
  recordExecution(input: ExecutionInput): Execution {
    const id = input.id ?? randomUUID();
    const execution: Execution = {
      id,
      apiId: input.apiId,
      workspaceId: input.workspaceId ?? null,
      endpointId: input.endpointId ?? null,
      environment: input.environment ?? null,
      method: input.method ?? null,
      path: input.path ?? null,
      status: input.status,
      durationMs: Math.max(0, Math.round(input.durationMs)),
      traceId: input.traceId ?? id,
      at: input.at ?? new Date().toISOString(),
      errorCode: input.errorCode ?? null,
    };
    const detailsJson =
      input.details === undefined
        ? null
        : serializeExecutionDetails(redactSensitive(input.details) as ExecutionDetails);
    this.db
      .prepare(
        `INSERT INTO executions
           (id, api_id, workspace_id, endpoint_id, environment, method, path,
            status, duration_ms, trace_id, at, error_code, details_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        execution.id,
        execution.apiId,
        execution.workspaceId,
        execution.endpointId,
        execution.environment,
        execution.method,
        execution.path,
        execution.status,
        execution.durationMs,
        execution.traceId,
        execution.at,
        execution.errorCode,
        detailsJson,
      );
    return execution;
  }

  /** Single execution row; a workspace id, when given, scopes the lookup. */
  getExecution(id: string, workspaceId?: string): Execution | null {
    const row = this.db
      .prepare(
        `SELECT id, api_id, workspace_id, endpoint_id, environment, method, path,
                status, duration_ms, trace_id, at, error_code
         FROM executions WHERE id = ?`,
      )
      .get(id) as ExecutionRow | undefined;
    if (!row || (workspaceId !== undefined && row.workspace_id !== workspaceId)) return null;
    return this.toExecution(row);
  }

  /** Full redacted trace for one execution, scoped to a workspace when given. */
  getExecutionDetails(executionId: string, workspaceId?: string): ExecutionDetails | null {
    const row = this.db
      .prepare("SELECT workspace_id, details_json FROM executions WHERE id = ?")
      .get(executionId) as
      | { workspace_id: string | null; details_json: string | null }
      | undefined;
    if (!row || (workspaceId !== undefined && row.workspace_id !== workspaceId)) return null;
    return row.details_json ? parseJson<ExecutionDetails | null>(row.details_json, null) : null;
  }

  /** Most recent executions first, optionally scoped to a workspace and API. */
  deleteExecutionsBefore(iso: string): number {
    return this.db.prepare("DELETE FROM executions WHERE at < ?").run(iso).changes;
  }

  listExecutions(
    filters: { workspaceId?: string; apiId?: string; limit?: number } = {},
  ): Execution[] {
    const clauses: string[] = [];
    const values: Array<string | number> = [];
    if (filters.workspaceId !== undefined) {
      clauses.push("workspace_id = ?");
      values.push(filters.workspaceId);
    }
    if (filters.apiId !== undefined) {
      clauses.push("api_id = ?");
      values.push(filters.apiId);
    }
    const requested = Math.trunc(filters.limit ?? 100);
    const limit = Number.isFinite(requested) ? Math.min(Math.max(requested, 1), 1000) : 100;
    values.push(limit);
    const rows = this.db
      .prepare(
        `SELECT id, api_id, workspace_id, endpoint_id, environment, method, path,
                status, duration_ms, trace_id, at, error_code
         FROM executions
         ${clauses.length === 0 ? "" : `WHERE ${clauses.join(" AND ")}`}
         ORDER BY rowid DESC LIMIT ?`,
      )
      .all(...values) as ExecutionRow[];
    return rows.map((row) => this.toExecution(row));
  }

  /** Dashboard aggregates; a workspace id restricts every query consistently. */
  aggregateMetrics(workspaceId?: string): ExecutionMetrics {
    const where = workspaceId === undefined ? "" : "WHERE workspace_id = ?";
    const params: string[] = workspaceId === undefined ? [] : [workspaceId];
    const totals = this.db
      .prepare(
        `SELECT COUNT(*) AS total,
                COALESCE(SUM(CASE WHEN status >= 400 THEN 1 ELSE 0 END), 0) AS errors,
                COALESCE(AVG(duration_ms), 0) AS avg_latency_ms
         FROM executions ${where}`,
      )
      .get(...params) as { total: number; errors: number; avg_latency_ms: number };
    const statusRows = this.db
      .prepare(
        `SELECT CAST(status AS TEXT) AS status, COUNT(*) AS count
         FROM executions ${where} GROUP BY status ORDER BY status`,
      )
      .all(...params) as Array<{ status: string; count: number }>;
    const apiRows = this.db
      .prepare(
        `SELECT api_id,
                COUNT(*) AS total,
                COALESCE(SUM(CASE WHEN status >= 400 THEN 1 ELSE 0 END), 0) AS errors,
                COALESCE(AVG(duration_ms), 0) AS avg_latency_ms
         FROM executions ${where} GROUP BY api_id ORDER BY total DESC, api_id`,
      )
      .all(...params) as Array<{
      api_id: string;
      total: number;
      errors: number;
      avg_latency_ms: number;
    }>;

    const total = Number(totals.total);
    const errors = Number(totals.errors);
    return {
      total,
      errors,
      errorRate: total === 0 ? 0 : errors / total,
      avgLatencyMs: Math.round(Number(totals.avg_latency_ms)),
      byStatus: Object.fromEntries(
        statusRows.map((row) => [row.status, Number(row.count)]),
      ),
      byApi: apiRows.map((row) => ({
        apiId: row.api_id,
        total: Number(row.total),
        errors: Number(row.errors),
        avgLatencyMs: Math.round(Number(row.avg_latency_ms)),
      })),
    };
  }
}

export function createStore(path?: string): Store {
  return new Store(path);
}
