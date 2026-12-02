import type { ApiDefinition, ValidationIssue } from "api-ir";
import type {
  ApiKeyRecord,
  AuditEntry,
  Environment,
  ExecutionResult,
  PlanDescriptor,
  Project,
  Session,
  StudioApi,
  StudioEvent,
  User,
  VersionSummary,
  Workspace,
} from "./types.ts";

/** Control plane base URL. Inlined by Next at build time for browser code. */
export const CONTROL_PLANE_URL = (
  process.env.NEXT_PUBLIC_CONTROL_PLANE_URL ?? "http://localhost:8787"
).replace(/\/+$/, "");

const TOKEN_KEY = "api-studio.token";
const USER_KEY = "api-studio.user";
const VERSION_KEY = "api-studio.versions";

export class ApiClientError extends Error {
  readonly status: number;
  readonly issues: ValidationIssue[];

  constructor(message: string, status: number, issues: ValidationIssue[] = []) {
    super(message);
    this.name = "ApiClientError";
    this.status = status;
    this.issues = issues;
  }
}

export type Result<T> = { ok: true; data: T } | { ok: false; error: ApiClientError };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  return "Network request failed";
}

function storage(): Storage | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function getToken(): string | null {
  return storage()?.getItem(TOKEN_KEY) ?? null;
}

export function setToken(token: string | null): void {
  const store = storage();
  if (!store) return;
  try {
    if (token === null) {
      store.removeItem(TOKEN_KEY);
      store.removeItem(USER_KEY);
    } else {
      store.setItem(TOKEN_KEY, token);
    }
  } catch {
    // Storage can be disabled; authentication then lasts for this page only.
  }
}

export function getStoredUser(): User | null {
  const raw = storage()?.getItem(USER_KEY);
  if (!raw) return null;
  try {
    const value: unknown = JSON.parse(raw);
    return isRecord(value) && typeof value.id === "string" ? (value as unknown as User) : null;
  } catch {
    return null;
  }
}

export function storeUser(user: User | null): void {
  const store = storage();
  if (!store) return;
  try {
    if (user === null) store.removeItem(USER_KEY);
    else store.setItem(USER_KEY, JSON.stringify(user));
  } catch {
    // Ignore private-mode failures.
  }
}

export function clearSession(): void {
  setToken(null);
  storeUser(null);
}

interface RequestOptions {
  method?: "GET" | "POST" | "PUT" | "DELETE";
  body?: unknown;
}

/**
 * Single fetch boundary. Every failure — network, parse or HTTP status — is
 * converted into a Result, so callers can never be surprised by a rejection.
 */
async function request<T>(
  path: string,
  options: RequestOptions = {},
): Promise<Result<T>> {
  const headers: Record<string, string> = { accept: "application/json" };
  if (options.body !== undefined) headers["content-type"] = "application/json";
  const token = getToken();
  if (token) headers.authorization = `Bearer ${token}`;

  try {
    const response = await fetch(`${CONTROL_PLANE_URL}${path}`, {
      method: options.method ?? "GET",
      headers,
      ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
    });
    const text = await response.text();
    let payload: unknown;
    if (text !== "") {
      try {
        payload = JSON.parse(text);
      } catch {
        payload = text;
      }
    }

    if (!response.ok) {
      const record = isRecord(payload) ? payload : {};
      const message =
        typeof record.error === "string" && record.error !== ""
          ? record.error
          : `Request failed with status ${response.status}`;
      const issues = Array.isArray(record.issues)
        ? (record.issues as ValidationIssue[])
        : [];
      return { ok: false, error: new ApiClientError(message, response.status, issues) };
    }
    return { ok: true, data: payload as T };
  } catch (error) {
    return { ok: false, error: new ApiClientError(errorMessage(error), 0) };
  }
}

/* -------------------------------------------------------------------------- */
/* Version history fallback                                                   */
/* -------------------------------------------------------------------------- */

function readLocalVersions(apiId: string): VersionSummary[] {
  const raw = storage()?.getItem(`${VERSION_KEY}.${apiId}`);
  if (!raw) return [];
  try {
    const value: unknown = JSON.parse(raw);
    return Array.isArray(value) ? (value as VersionSummary[]) : [];
  } catch {
    return [];
  }
}

function mergeVersions(primary: VersionSummary[], local: VersionSummary[]): VersionSummary[] {
  const byKey = new Map<string, VersionSummary>();
  for (const version of [...local, ...primary]) {
    if (!isRecord(version) || typeof version.version !== "string") continue;
    const key = `${version.version}:${version.environment}`;
    const previous = byKey.get(key);
    byKey.set(
      key,
      previous ? { ...previous, ...version, id: version.id || previous.id } : { ...version },
    );
  }
  return [...byKey.values()].sort((a, b) =>
    `${b.version}${b.environment}`.localeCompare(`${a.version}${a.environment}`),
  );
}

function rememberVersion(apiId: string, version: VersionSummary): void {
  const store = storage();
  if (!store) return;
  const versions = readLocalVersions(apiId).filter(
    (entry) =>
      !(entry.version === version.version && entry.environment === version.environment),
  );
  versions.push(version);
  try {
    store.setItem(`${VERSION_KEY}.${apiId}`, JSON.stringify(versions));
  } catch {
    // Non-fatal: the server response is still displayed.
  }
}

function markVersion(
  apiId: string,
  version: string,
  environment: string,
  patch: Partial<VersionSummary>,
): void {
  const versions = readLocalVersions(apiId);
  const index = versions.findIndex(
    (entry) => entry.version === version && entry.environment === environment,
  );
  if (index === -1) {
    rememberVersion(apiId, { id: `${version}:${environment}`, version, environment, active: false, deprecated: false, retired: false, published_at: "", ...patch });
    return;
  }
  versions[index] = { ...versions[index], ...patch };
  const store = storage();
  try {
    store?.setItem(`${VERSION_KEY}.${apiId}`, JSON.stringify(versions));
  } catch {
    // Non-fatal.
  }
}

/* -------------------------------------------------------------------------- */
/* Control plane API                                                          */
/* -------------------------------------------------------------------------- */

export interface SchemaRecord {
  id: string;
  workspaceId: string;
  projectId: string;
  name: string;
  version: string;
  schema: Record<string, unknown>;
  createdAt?: string;
}

export interface PlanRecord {
  id: string;
  workspaceId: string;
  projectId: string;
  name: string;
  description?: string | null;
  rateLimit: number;
  cost: number;
  metadata?: Record<string, unknown>;
}

export interface SubscriptionRecord {
  id: string;
  apiKeyId: string;
  planId: string;
  status: string;
  createdAt?: string;
}

export interface ProjectExport {
  version: number;
  apis: StudioApi[];
  schemas: SchemaRecord[];
  connections: ConnectionRecord[];
  variables: Array<{ key: string; value: string }>;
}

export interface ConnectionRecord {
  id: string;
  workspaceId: string;
  projectId: string;
  type: "http" | "oauth2" | "database" | "redis" | "rabbitmq";
  name: string;
  config: Record<string, unknown>;
  hint?: string;
  createdAt?: string;
}

export interface EnvironmentVariable {
  id?: string;
  projectId?: string;
  environment?: string;
  key: string;
  value: string;
}

export interface WorkspaceMember {
  workspace_id: string;
  user_id: string;
  role: "owner" | "admin" | "developer" | "viewer" | "consumer";
  email?: string;
  name?: string | null;
}

export interface ExecutionRecord {
  id: string;
  apiId: string;
  workspaceId: string;
  endpointId: string | null;
  environment: string;
  method: string;
  path: string;
  status: number;
  durationMs: number;
  traceId: string;
  at: string;
  errorCode: string | null;
}

export interface ExecutionDetail extends ExecutionRecord {
  request?: {
    method?: string;
    path?: string;
    query?: Record<string, unknown>;
    headers?: Record<string, unknown>;
    body?: unknown;
    sourceIp?: string;
    userAgent?: string;
  };
  response?: {
    status?: number;
    headers?: Record<string, unknown>;
    body?: unknown;
  };
  steps?: Record<string, unknown>;
  events?: unknown[];
  error?: unknown;
}

export interface WorkspaceMetrics {
  total: number;
  errors: number;
  errorRate: number;
  avgLatencyMs: number;
  byStatus: Record<string, number>;
  byApi: Array<{ apiId: string; total: number; errors: number; avgLatencyMs: number }>;
}

export interface ValidateResponse {
  issues: ValidationIssue[];
}

export interface CompileResponse {
  plan: unknown;
  issues: ValidationIssue[];
}

export interface PublishResponse {
  version: string;
  environment: string;
  plan: { id: string; steps?: unknown[] };
}

export interface AuthResponse {
  token: string;
  user: User;
}

export const client = {
  auth: {
    clientToken: (clientId: string, clientSecret: string) =>
      request<{ access_token: string; token_type: string; expires_in: number; scope: string }>(
        "/oauth2/token",
        {
          method: "POST",
          body: {
            grant_type: "client_credentials",
            client_id: clientId,
            client_secret: clientSecret,
          },
        },
      ),
    async register(email: string, password: string, name?: string): Promise<Result<AuthResponse>> {
      const result = await request<AuthResponse>("/auth/register", {
        method: "POST",
        body: { email, password, ...(name ? { name } : {}) },
      });
      if (result.ok) {
        setToken(result.data.token);
        storeUser(result.data.user);
      }
      return result;
    },
    async login(email: string, password: string): Promise<Result<AuthResponse>> {
      const result = await request<AuthResponse>("/auth/login", {
        method: "POST",
        body: { email, password },
      });
      if (result.ok) {
        setToken(result.data.token);
        storeUser(result.data.user);
      }
      return result;
    },
    async logout(): Promise<Result<{ ok: boolean }>> {
      const result = await request<{ ok: boolean }>("/auth/logout", { method: "POST" });
      clearSession();
      return result;
    },
    session(): Session | null {
      const token = getToken();
      const user = getStoredUser();
      return token && user ? { token, user } : null;
    },
  },

  workspaces: {
    list: () => request<Workspace[]>("/workspaces"),
    create: (name: string) =>
      request<Workspace>("/workspaces", { method: "POST", body: { name } }),
    update: (id: string, name: string) =>
      request<Workspace>(`/workspaces/${encodeURIComponent(id)}`, { method: "PUT", body: { name } }),
  },

  projects: {
    list: (workspaceId: string) =>
      request<Project[]>(`/workspaces/${encodeURIComponent(workspaceId)}/projects`),
    create: (workspaceId: string, name: string, description?: string) =>
      request<Project>(`/workspaces/${encodeURIComponent(workspaceId)}/projects`, {
        method: "POST",
        body: { name, ...(description ? { description } : {}) },
      }),
    update: (id: string, input: { name?: string; description?: string | null }) =>
      request<Project>(`/projects/${encodeURIComponent(id)}`, {
        method: "PUT",
        body: input,
      }),
    remove: (id: string) =>
      request<null>(`/projects/${encodeURIComponent(id)}`, { method: "DELETE" }),
  },

  environments: {
    list: (projectId: string) =>
      request<Environment[]>(`/projects/${encodeURIComponent(projectId)}/environments`),
    update: (id: string, config: Record<string, unknown>) =>
      request<Environment>(`/environments/${encodeURIComponent(id)}`, {
        method: "PUT",
        body: { config },
      }),
  },

  apis: {
    list: (workspaceId?: string, projectId?: string) =>
      request<StudioApi[]>(
        `/apis${workspaceId ? `?workspaceId=${encodeURIComponent(workspaceId)}` : ""}${
          workspaceId && projectId ? `&projectId=${encodeURIComponent(projectId)}` : ""
        }`,
      ),
    get: (id: string) => request<StudioApi>(`/apis/${encodeURIComponent(id)}`),
    create: (definition: StudioApi, workspaceId: string, projectId: string) =>
      request<StudioApi>("/apis", {
        method: "POST",
        body: { ...definition, workspaceId, projectId },
      }),
    update: (id: string, definition: StudioApi) =>
      request<StudioApi>(`/apis/${encodeURIComponent(id)}`, { method: "PUT", body: definition }),
    remove: (id: string) =>
      request<null>(`/apis/${encodeURIComponent(id)}`, { method: "DELETE" }),
    validate: (id: string) =>
      request<ValidateResponse>(`/apis/${encodeURIComponent(id)}/validate`, { method: "POST" }),
    compile: (id: string, endpointId?: string) =>
      request<CompileResponse>(`/apis/${encodeURIComponent(id)}/compile`, {
        method: "POST",
        body: endpointId ? { endpointId } : {},
      }),
    publish: (
      id: string,
      input: { environment: string; endpointId?: string; workspaceId?: string; projectId?: string },
    ) =>
      request<PublishResponse>(`/apis/${encodeURIComponent(id)}/publish`, {
        method: "POST",
        body: input,
      }),
    testExecute: (
      id: string,
      input: {
        endpointId?: string;
        method?: string;
        path?: string;
        headers?: Record<string, string>;
        params?: Record<string, string>;
        body?: unknown;
        environment?: string;
      },
    ) => request<ExecutionResult>(`/apis/${encodeURIComponent(id)}/test`, {
      method: "POST",
      body: input,
    }),
    execute: (
      id: string,
      input: {
        endpointId?: string;
        method?: string;
        path?: string;
        headers?: Record<string, string>;
        params?: Record<string, string>;
        body?: unknown;
        environment?: string;
      },
    ) => request<ExecutionResult>(`/apis/${encodeURIComponent(id)}/execute`, {
      method: "POST",
      body: input,
    }),
  },

  versions: {
    /**
     * The control plane does not expose a dedicated list route yet. We try it
     * anyway (forward compatible), then fall back to unauthenticated runtime
     * plan descriptors plus versions recorded by this browser session.
     */
    async list(apiId: string): Promise<Result<VersionSummary[]>> {
      const local = readLocalVersions(apiId);
      const direct = await request<VersionSummary[]>(`/apis/${encodeURIComponent(apiId)}/versions`);
      if (direct.ok && Array.isArray(direct.data)) {
        return { ok: true, data: mergeVersions(direct.data, local) };
      }
      const plans = await request<PlanDescriptor[]>("/runtime/plans");
      if (plans.ok && Array.isArray(plans.data)) {
        const derived: VersionSummary[] = plans.data
          .filter((plan) => plan && plan.apiId === apiId)
          .map((plan) => ({
            id: plan.id,
            planId: plan.id,
            version: plan.version,
            environment: plan.environment,
            active: plan.active === true,
            deprecated: false,
            retired: false,
            published_at: "",
          }));
        return { ok: true, data: mergeVersions(derived, local) };
      }
      if (local.length > 0) return { ok: true, data: local };
      return {
        ok: false,
        error: new ApiClientError("Version history is unavailable.", 404),
      };
    },
    async rollback(id: string, version: string, environment: string) {
      const result = await request<VersionSummary>(`/apis/${encodeURIComponent(id)}/rollback`, {
        method: "POST",
        body: { version, environment },
      });
      if (result.ok) {
        markVersion(id, version, environment, { active: true, retired: false });
        result.data.active = true;
      }
      return result;
    },
    async promote(id: string, version: string, from: string, to: string) {
      const result = await request<VersionSummary>(`/apis/${encodeURIComponent(id)}/promote`, {
        method: "POST",
        body: { version, from, to },
      });
      if (result.ok) {
        markVersion(id, version, to, { active: true, retired: false });
        result.data.environment = to;
        result.data.active = true;
      }
      return result;
    },
    async deprecate(id: string, version: string, environment: string) {
      const result = await request<VersionSummary>(
        `/apis/${encodeURIComponent(id)}/versions/${encodeURIComponent(version)}/deprecate`,
        { method: "POST", body: { environment } },
      );
      if (result.ok) markVersion(id, version, environment, { deprecated: true });
      return result;
    },
    async deactivate(id: string, version: string, environment: string) {
      const result = await request<VersionSummary>(
        `/apis/${encodeURIComponent(id)}/versions/${encodeURIComponent(version)}/deactivate`,
        { method: "POST", body: { environment } },
      );
      if (result.ok) markVersion(id, version, environment, { active: false });
      return result;
    },
    async retire(id: string, version: string, environment: string) {
      const result = await request<VersionSummary>(
        `/apis/${encodeURIComponent(id)}/versions/${encodeURIComponent(version)}/retire`,
        { method: "POST", body: { environment } },
      );
      if (result.ok) markVersion(id, version, environment, { retired: true, active: false });
      return result;
    },
  },

  pages: {
    list: (projectId: string) =>
      request<Array<{ id: string; slug: string; name: string; schemaId: string | null; type: string; createdAt: string }>>(
        `/projects/${encodeURIComponent(projectId)}/pages`,
      ),
    create: (projectId: string, input: { slug: string; name: string; schemaId?: string | null; type?: string }) =>
      request<{ id: string }>(`/projects/${encodeURIComponent(projectId)}/pages`, { method: "POST", body: input }),
    get: (id: string) =>
      request<{ id: string; slug: string; name: string; schemaId: string | null; type: string; config: Record<string, unknown> }>(`/pages/${encodeURIComponent(id)}`),
    update: (id: string, config: Record<string, unknown>) =>
      request<{ id: string }>(`/pages/${encodeURIComponent(id)}`, { method: "PUT", body: { config } }),
    remove: (id: string) => request<null>(`/pages/${encodeURIComponent(id)}`, { method: "DELETE" }),
    public: (workspaceId: string, projectId: string, slug: string) =>
      request<{
        page: { name: string; slug: string; type: string };
        schema: Record<string, unknown> | null;
        records: unknown[];
      }>(`/public/${encodeURIComponent(workspaceId)}/${encodeURIComponent(projectId)}/${encodeURIComponent(slug)}`),
  },

  templates: {
    crm: (projectId: string) =>
      request<{ schemas: string[]; pages: string[] }>(`/projects/${encodeURIComponent(projectId)}/templates/crm`, { method: "POST" }),
  },

  data: {
    list: (schemaId: string, options?: { q?: string; expand?: string; sort?: string; order?: string; limit?: number; offset?: number }) => {
      const params = new URLSearchParams();
      if (options?.q) params.set("q", options.q);
      if (options?.expand) params.set("expand", options.expand);
      if (options?.sort) params.set("sort", options.sort);
      if (options?.order) params.set("order", options.order);
      if (options?.limit) params.set("limit", String(options.limit));
      if (options?.offset) params.set("offset", String(options.offset));
      const query = params.toString();
      return request<unknown[]>(`/schemas/${encodeURIComponent(schemaId)}/records${query ? `?${query}` : ""}`);
    },
    get: (schemaId: string, recordId: string) =>
      request<unknown>(`/schemas/${encodeURIComponent(schemaId)}/records/${encodeURIComponent(recordId)}`),
    create: (schemaId: string, body: unknown) =>
      request<unknown>(`/schemas/${encodeURIComponent(schemaId)}/records`, { method: "POST", body }),
    update: (schemaId: string, recordId: string, body: unknown) =>
      request<unknown>(`/schemas/${encodeURIComponent(schemaId)}/records/${encodeURIComponent(recordId)}`, { method: "PUT", body }),
    remove: (schemaId: string, recordId: string) =>
      request<null>(`/schemas/${encodeURIComponent(schemaId)}/records/${encodeURIComponent(recordId)}`, { method: "DELETE" }),
    attachments: {
      list: (workspaceId: string, recordId?: string) =>
        request<Array<{ id: string; filename: string; mime: string; createdAt: string }>>(
          `/attachments?workspaceId=${encodeURIComponent(workspaceId)}${recordId ? `&recordId=${encodeURIComponent(recordId)}` : ""}`,
        ),
      upload: (input: { schemaId: string; recordId: string; filename: string; mime: string; data: string }) =>
        request<{ id: string }>("/attachments", { method: "POST", body: input }),
      remove: (id: string) => request<null>(`/attachments/${encodeURIComponent(id)}`, { method: "DELETE" }),
    },
  },

  marketplace: {
    list: (workspaceId?: string) =>
      request<{
        apps: Array<{
          key: string;
          name: string;
          description: string;
          category: string;
          events: string[];
          installed: boolean;
        }>;
        workspaceId: string | null;
      }>(`/marketplace/apps${workspaceId ? `?workspaceId=${encodeURIComponent(workspaceId)}` : ""}`),
    install: (key: string, workspaceId: string) =>
      request<Record<string, unknown>>(`/marketplace/apps/${encodeURIComponent(key)}/install`, {
        method: "POST",
        body: { workspaceId },
      }),
    uninstall: (key: string, workspaceId: string) =>
      request<null>(`/marketplace/apps/${encodeURIComponent(key)}?workspaceId=${encodeURIComponent(workspaceId)}`, {
        method: "DELETE",
      }),
  },

  automation: {
    schedules: (apiId: string) =>
      request<Array<Record<string, unknown>>>(`/apis/${encodeURIComponent(apiId)}/schedules`),
    createSchedule: (
      apiId: string,
      input: { expression: string; endpointId?: string; method?: string; path?: string; body?: unknown },
    ) =>
      request<Record<string, unknown>>(`/apis/${encodeURIComponent(apiId)}/schedules`, {
        method: "POST",
        body: input,
      }),
    deleteSchedule: (id: string) =>
      request<null>(`/schedules/${encodeURIComponent(id)}`, { method: "DELETE" }),
    toggleSchedule: (id: string, enabled: boolean) =>
      request<{ ok: boolean }>(`/schedules/${encodeURIComponent(id)}/enable`, {
        method: "POST",
        body: { enabled },
      }),
    webhooks: (workspaceId: string) =>
      request<Array<Record<string, unknown>>>(`/workspaces/${encodeURIComponent(workspaceId)}/webhooks`),
    createWebhook: (
      workspaceId: string,
      input: { name: string; url: string; events: string[]; secret?: string },
    ) =>
      request<Record<string, unknown>>(`/workspaces/${encodeURIComponent(workspaceId)}/webhooks`, {
        method: "POST",
        body: input,
      }),
    deleteWebhook: (id: string) =>
      request<null>(`/webhooks/${encodeURIComponent(id)}`, { method: "DELETE" }),
  },

  runtime: {
    plans: () => request<PlanDescriptor[]>("/runtime/plans"),
    plan: (id: string) => request<unknown>(`/runtime/plans/${encodeURIComponent(id)}`),
  },

  /** Opens an SSE stream. Returns a disposer; never throws on connection loss. */
  events(onEvent: (event: StudioEvent) => void, onError?: (message: string) => void): () => void {
    if (typeof window === "undefined" || typeof EventSource === "undefined") {
      onError?.("Server-sent events are unavailable in this browser.");
      return () => {};
    }
    try {
      const source = new EventSource(`${CONTROL_PLANE_URL}/events`);
      source.onmessage = (message: MessageEvent<string>) => {
        try {
          const value: unknown = JSON.parse(message.data);
          if (
            isRecord(value) &&
            typeof value.id === "string" &&
            typeof value.type === "string" &&
            typeof value.apiId === "string"
          ) {
            onEvent(value as unknown as StudioEvent);
          }
        } catch {
          // Ignore malformed frames; the feed stays live.
        }
      };
      source.onerror = () => onError?.("Event stream disconnected — retrying automatically.");
      return () => source.close();
    } catch (error) {
      onError?.(errorMessage(error));
      return () => {};
    }
  },

  audit: (workspaceId: string) =>
    request<AuditEntry[]>(`/workspaces/${encodeURIComponent(workspaceId)}/audit`),

  members: {
    list: (workspaceId: string) =>
      request<WorkspaceMember[]>(`/workspaces/${encodeURIComponent(workspaceId)}/members`),
    add: (workspaceId: string, email: string, role: string) =>
      request<WorkspaceMember>(`/workspaces/${encodeURIComponent(workspaceId)}/members`, {
        method: "POST",
        body: { email, role },
      }),
  },

  schemas: {
    list: async (projectId: string): Promise<Result<SchemaRecord[]>> => {
      const result = await request<Array<SchemaRecord & { schema_json: Record<string, unknown> }>>(
        `/projects/${encodeURIComponent(projectId)}/schemas`,
      );
      if (!result.ok) return result;
      return {
        ok: true,
        data: result.data.map((item) => ({
          ...item,
          schema: item.schema ?? item.schema_json,
        })),
      };
    },
    create: (projectId: string, name: string, schema: Record<string, unknown>) =>
      request<SchemaRecord>(`/projects/${encodeURIComponent(projectId)}/schemas`, {
        method: "POST",
        body: { name, schemaJson: schema },
      }),
    remove: (id: string) =>
      request<null>(`/schemas/${encodeURIComponent(id)}`, { method: "DELETE" }),
  },

  plans: {
    list: (projectId: string) =>
      request<PlanRecord[]>(`/projects/${encodeURIComponent(projectId)}/plans`),
    create: (projectId: string, input: { name: string; description?: string; rateLimit: number; cost?: number }) =>
      request<PlanRecord>(`/projects/${encodeURIComponent(projectId)}/plans`, {
        method: "POST",
        body: input,
      }),
    remove: (id: string) =>
      request<null>(`/plans/${encodeURIComponent(id)}`, { method: "DELETE" }),
    subscribe: (planId: string, apiKeyId: string) =>
      request<SubscriptionRecord>(`/plans/${encodeURIComponent(planId)}/subscribe`, {
        method: "POST",
        body: { apiKeyId },
      }),
  },

  project: {
    export: (projectId: string) =>
      request<ProjectExport>(`/projects/${encodeURIComponent(projectId)}/export`),
    import: (projectId: string, payload: ProjectExport) =>
      request<{ imported: { apis: number; schemas: number } }>(
        `/projects/${encodeURIComponent(projectId)}/import`,
        { method: "POST", body: payload },
      ),
  },

  connections: {
    list: (projectId: string) =>
      request<ConnectionRecord[]>(`/projects/${encodeURIComponent(projectId)}/connections`),
    applySchema: (id: string, input: { name: string; schema: Record<string, unknown> }) =>
      request<{ ok: boolean; sql: string }>(`/connections/${encodeURIComponent(id)}/schema`, {
        method: "POST",
        body: input,
      }),
    migrateSchema: (id: string, input: { name: string; schema: Record<string, unknown> }) =>
      request<{ ok: boolean; applied: string[] }>(`/connections/${encodeURIComponent(id)}/schema/migrate`, {
        method: "POST",
        body: input,
      }),
    create: (projectId: string, input: { name: string; type: string; config: Record<string, unknown> }) =>
      request<ConnectionRecord>(`/projects/${encodeURIComponent(projectId)}/connections`, {
        method: "POST",
        body: input,
      }),
    update: (id: string, input: { name?: string; config?: Record<string, unknown> }) =>
      request<ConnectionRecord>(`/connections/${encodeURIComponent(id)}`, { method: "PUT", body: input }),
    remove: (id: string) =>
      request<null>(`/connections/${encodeURIComponent(id)}`, { method: "DELETE" }),
    test: (id: string) =>
      request<{ ok: boolean; message: string }>(`/connections/${encodeURIComponent(id)}/test`, { method: "POST" }),
  },

  variables: {
    list: (projectId: string, environment: string) =>
      request<EnvironmentVariable[]>(
        `/projects/${encodeURIComponent(projectId)}/environments/${encodeURIComponent(environment)}/variables`,
      ),
    put: (projectId: string, environment: string, key: string, value: string) =>
      request<EnvironmentVariable>(
        `/projects/${encodeURIComponent(projectId)}/environments/${encodeURIComponent(environment)}/variables`,
        { method: "PUT", body: { key, value } },
      ),
    remove: (projectId: string, environment: string, key: string) =>
      request<null>(
        `/projects/${encodeURIComponent(projectId)}/environments/${encodeURIComponent(environment)}/variables/${encodeURIComponent(key)}`,
        { method: "DELETE" },
      ),
  },

  monitoring: {
    executions: (workspaceId: string, limit = 100) =>
      request<ExecutionRecord[]>(
        `/workspaces/${encodeURIComponent(workspaceId)}/executions?limit=${limit}`,
      ),
    detail: (workspaceId: string, executionId: string) =>
      request<ExecutionDetail>(
        `/workspaces/${encodeURIComponent(workspaceId)}/executions/${encodeURIComponent(executionId)}`,
      ),
    metrics: (workspaceId: string) =>
      request<WorkspaceMetrics>(`/workspaces/${encodeURIComponent(workspaceId)}/metrics`),
  },

  apiKeys: {
    list: (projectId: string) =>
      request<ApiKeyRecord[]>(`/projects/${encodeURIComponent(projectId)}/api-keys`),
    create: (projectId: string, name: string, scopes?: string[]) =>
      request<ApiKeyRecord>(`/projects/${encodeURIComponent(projectId)}/api-keys`, {
        method: "POST",
        body: { name, ...(scopes ? { scopes } : {}) },
      }),
    revoke: (id: string) =>
      request<ApiKeyRecord>(`/api-keys/${encodeURIComponent(id)}/revoke`, { method: "POST" }),
    rotate: (id: string) =>
      request<ApiKeyRecord>(`/api-keys/${encodeURIComponent(id)}/rotate`, { method: "POST" }),
  },
};

/** Convenience for components that need to show a failure consistently. */
export function failureMessage(error: ApiClientError | null | undefined): string {
  if (!error) return "";
  return error.status === 0 ? `Offline: ${error.message}` : error.message;
}

/** Type guard helper used by panels when loading lists defensively. */
export function asArray<T>(value: unknown): T[] {
  return Array.isArray(value) ? (value as T[]) : [];
}

/** Kept as a named export so the UI can show which backend it is talking to. */
export const apiDefinitionType: (definition: StudioApi) => ApiDefinition = (definition) =>
  definition as ApiDefinition;
