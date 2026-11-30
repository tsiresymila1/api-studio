import { after, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { ApiDefinition, ExecutionResult, RuntimePlan } from "api-ir";
import { createApp } from "./app.ts";
import { demoDefinition } from "./demo.ts";
import {
  REDACTED_VALUE,
  TRUNCATED_VALUE,
  EXECUTION_DETAILS_MAX_BYTES,
  type ExecutionDetails,
  Store,
} from "./store.ts";

const root = mkdtempSync(join(tmpdir(), "control-plane-http-"));
after(() => rmSync(root, { recursive: true, force: true }));

type App = ReturnType<typeof createApp>;
type Token = string;
type Workspace = { id: string; name: string; owner_id: string; created_at: string };
type Project = {
  id: string;
  workspace_id: string;
  name: string;
  description: string | null;
  created_at: string;
};
type AuditEntry = {
  id: string;
  workspace_id: string;
  actor_id: string;
  action: string;
  target: string;
  at: string;
};
type Version = {
  id: string;
  api_id: string;
  version: string;
  environment: string;
  plan: RuntimePlan;
  published_at: string;
  active: boolean;
  deprecated: boolean;
  retired: boolean;
};
type PlanDescriptor = {
  id: string;
  apiId: string;
  version: string;
  environment: string;
  active: boolean;
};
type Execution = {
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
};
type Metrics = {
  total: number;
  errors: number;
  errorRate: number;
  avgLatencyMs: number;
  byStatus: Record<string, number>;
  byApi: Array<{ apiId: string; total: number; errors: number; avgLatencyMs: number }>;
};
type SchemaRecord = {
  id: string;
  workspace_id: string;
  project_id: string;
  name: string;
  version: string;
  schema_json: Record<string, unknown>;
  created_at: string;
};
type PlanRecord = {
  id: string;
  workspace_id: string;
  project_id: string;
  name: string;
  description: string | null;
  rate_limit: number;
  cost: number | string | null;
  metadata_json: Record<string, unknown>;
};
type SubscriptionRecord = {
  id: string;
  api_key_id: string;
  plan_id: string;
  status: "active" | "canceled";
  created_at: string;
};
type ExportBundle = {
  version: number;
  apis: ApiDefinition[];
  schemas: SchemaRecord[];
  connections: Array<Record<string, unknown>>;
  variables: Array<Record<string, unknown>>;
};

let counter = 0;

async function call(
  app: App,
  path: string,
  options: {
    method?: string;
    body?: unknown;
    token?: Token;
    headers?: Record<string, string>;
  } = {},
): Promise<Response> {
  const headers: Record<string, string> = { ...(options.headers ?? {}) };
  if (options.body !== undefined) headers["content-type"] = "application/json";
  if (options.token) headers.authorization = `Bearer ${options.token}`;
  return app.request(path, {
    method: options.method ?? "GET",
    headers,
    ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
  });
}

async function json<T>(response: Response): Promise<T> {
  return (await response.json()) as T;
}

/** Reads the body only on failure, so successful responses stay consumable. */
async function expectStatus(response: Response, expected: number): Promise<void> {
  if (response.status !== expected) {
    assert.fail(`expected HTTP ${expected}, got ${response.status}: ${await response.text()}`);
  }
}

async function register(app: App, email: string): Promise<{ token: Token; user: { id: string } }> {
  const response = await call(app, "/auth/register", {
    method: "POST",
    body: { email, password: "password123" },
  });
  await expectStatus(response, 201);
  return json(response);
}

async function workspace(app: App, token: Token, name: string): Promise<Workspace> {
  const response = await call(app, "/workspaces", { method: "POST", token, body: { name } });
  await expectStatus(response, 201);
  return json(response);
}

async function project(
  app: App,
  token: Token,
  workspaceId: string,
  name: string,
): Promise<Project> {
  const response = await call(app, `/workspaces/${workspaceId}/projects`, {
    method: "POST",
    token,
    body: { name, description: "test project" },
  });
  await expectStatus(response, 201);
  return json(response);
}

async function addMember(
  app: App,
  token: Token,
  workspaceId: string,
  email: string,
  role: "admin" | "developer" | "viewer" | "consumer",
): Promise<Token> {
  const member = await register(app, email);
  const invited = await call(app, `/workspaces/${workspaceId}/members`, {
    method: "POST",
    token,
    body: { email, role },
  });
  await expectStatus(invited, 201);
  return member.token;
}

async function setup() {
  const dir = join(root, `case-${++counter}`);
  const store = new Store(join(dir, "db.sqlite"));
  const app = createApp(store);
  const owner = await register(app, "owner@example.com");
  const ws = await workspace(app, owner.token, "Acme");
  const createdProject = await project(app, owner.token, ws.id, "Payments");
  return { store, app, dir, owner, ws, project: createdProject };
}

async function createDemo(app: App, token: Token, ws: Workspace, project: Project): Promise<void> {
  const response = await call(app, "/apis", {
    method: "POST",
    token,
    body: { ...demoDefinition, workspaceId: ws.id, projectId: project.id },
  });
  assert.equal(response.status, 201, await response.text());
}

function publish(
  app: App,
  token: Token,
  ws?: Workspace,
  project?: Project,
  extra: Record<string, unknown> = {},
) {
  return call(app, "/apis/demo/publish", {
    method: "POST",
    token,
    body: {
      ...(ws === undefined ? {} : { workspaceId: ws.id }),
      ...(project === undefined ? {} : { projectId: project.id }),
      ...extra,
    },
  });
}

async function readSseEvent(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  buffer: { text: string },
): Promise<Record<string, unknown>> {
  const decoder = new TextDecoder();
  while (true) {
    const end = buffer.text.indexOf("\n\n");
    if (end !== -1) {
      const frame = buffer.text.slice(0, end);
      buffer.text = buffer.text.slice(end + 2);
      const line = frame.split(/\r?\n/).find((entry) => entry.startsWith("data: "));
      assert.ok(line, `SSE frame had no data line: ${frame}`);
      return JSON.parse(line.slice(6)) as Record<string, unknown>;
    }
    const { value, done } = await reader.read();
    assert.equal(done, false, "SSE stream closed before an event arrived");
    buffer.text += decoder.decode(value, { stream: true });
  }
}

test("health, CORS and unknown-route handling stay open", async () => {
  const { store, app } = await setup();
  try {
    const health = await app.request("/health");
    assert.equal(health.status, 200);
    assert.deepEqual(await health.json(), { ok: true });
    assert.equal(health.headers.get("access-control-allow-origin"), "*");

    const missing = await app.request("/does-not-exist");
    assert.equal(missing.status, 404);
    assert.deepEqual(await missing.json(), { error: "Not found." });

    assert.equal((await call(app, "/apis")).status, 401);
    assert.equal((await call(app, "/apis/demo")).status, 401);
  } finally {
    store.close();
  }
});

test("API CRUD persists through the authenticated HTTP routes", async () => {
  const { store, app, owner, ws, project } = await setup();
  try {
    await createDemo(app, owner.token, ws, project);
    assert.equal(
      (
        await call(app, "/apis", {
          method: "POST",
          token: owner.token,
          body: { ...demoDefinition, workspaceId: ws.id, projectId: project.id },
        })
      ).status,
      409,
    );
    const list = await json<ApiDefinition[]>(await call(app, "/apis", { token: owner.token }));
    assert.equal(list.length, 1);
    assert.equal(list[0].id, "demo");

    const get = await call(app, "/apis/demo", { token: owner.token });
    assert.equal(get.status, 200);
    assert.deepEqual(await get.json(), demoDefinition);

    const missing = await call(app, "/apis/unknown", { token: owner.token });
    assert.equal(missing.status, 404);
    assert.deepEqual(await missing.json(), { error: "API not found." });

    const renamed = { ...demoDefinition, name: "Renamed API" };
    const updated = await call(app, "/apis/demo", {
      method: "PUT",
      token: owner.token,
      body: renamed,
    });
    assert.equal(updated.status, 200);
    assert.equal(((await updated.json()) as ApiDefinition).name, "Renamed API");
    assert.equal(store.getApi("demo")?.name, "Renamed API");

    const invalid = await call(app, "/apis", {
      method: "POST",
      token: owner.token,
      body: { id: "bad" },
    });
    assert.equal(invalid.status, 422);
    const invalidBody = await invalid.json<{ error: string; issues: unknown[] }>();
    assert.equal(typeof invalidBody.error, "string");
    assert.ok(invalidBody.issues.length > 0);

    const deleted = await call(app, "/apis/demo", { method: "DELETE", token: owner.token });
    assert.equal(deleted.status, 204);
    assert.equal((await call(app, "/apis/demo", { token: owner.token })).status, 404);
    assert.equal(
      (await call(app, "/apis/demo", { method: "DELETE", token: owner.token })).status,
      404,
    );
  } finally {
    store.close();
  }
});

test("validate and compile report workflow issues, otherwise produce a plan", async () => {
  const { store, app, owner, ws, project } = await setup();
  try {
    await createDemo(app, owner.token, ws, project);

    const valid = await call(app, "/apis/demo/validate", { method: "POST", token: owner.token });
    assert.deepEqual(await valid.json(), { issues: [] });

    const compiled = await call(app, "/apis/demo/compile", { method: "POST", token: owner.token });
    assert.equal(compiled.status, 200);
    const compiledBody = await compiled.json<{ plan: RuntimePlan; issues: unknown[] }>();
    assert.deepEqual(compiledBody.issues, []);
    assert.equal(compiledBody.plan.id, "plan-demo-1.0.0");
    assert.deepEqual(
      compiledBody.plan.steps.map((step) => step.id),
      ["trigger", "validate", "transform", "response"],
    );

    // Inject an invalid draft directly to exercise the validation route.
    const workflow = demoDefinition.endpoints[0].workflow;
    store.updateApi("demo", {
      ...demoDefinition,
      endpoints: [
        {
          ...demoDefinition.endpoints[0],
          workflow: {
            ...workflow,
            nodes: workflow.nodes.filter((node) => node.type !== "http-response"),
          },
        },
      ],
    });

    const invalid = await call(app, "/apis/demo/validate", { method: "POST", token: owner.token });
    const invalidBody = await invalid.json<{ issues: Array<{ code: string }> }>();
    assert.ok(invalidBody.issues.some((entry) => entry.code === "MISSING_RESPONSE"));

    const failedCompile = await call(app, "/apis/demo/compile", {
      method: "POST",
      token: owner.token,
    });
    assert.equal(failedCompile.status, 422);
    const failure = await failedCompile.json<{ error: string; issues: Array<{ code: string }> }>();
    assert.equal(typeof failure.error, "string");
    assert.ok(failure.issues.length > 0);

    assert.equal(
      (await call(app, "/apis/unknown/compile", { method: "POST", token: owner.token })).status,
      404,
    );
  } finally {
    store.close();
  }
});

test("publish bumps the patch version and keeps published plans immutable", async () => {
  const { store, app, owner, ws, project } = await setup();
  try {
    await createDemo(app, owner.token, ws, project);
    const published = await publish(app, owner.token, ws, project);
    assert.equal(published.status, 200);
    const first = await published.json<{ version: string; plan: RuntimePlan }>();
    assert.equal(first.version, "1.0.1");
    assert.equal(first.plan.version, "1.0.1");

    const api = await json<ApiDefinition>(await call(app, "/apis/demo", { token: owner.token }));
    assert.equal(api.version, "1.0.1");

    const planRoute = await call(app, `/runtime/plans/${first.plan.id}`);
    assert.equal(planRoute.status, 200);
    assert.deepEqual(await planRoute.json(), first.plan);
    assert.equal((await call(app, "/runtime/plans/unknown")).status, 404);

    // Editing the draft must not change the already-published plan.
    const workflow = demoDefinition.endpoints[0].workflow;
    store.updateApi("demo", {
      ...api,
      endpoints: [
        {
          ...demoDefinition.endpoints[0],
          workflow: {
            ...workflow,
            nodes: workflow.nodes.map((node) =>
              node.type === "http-response"
                ? { ...node, config: { ...node.config, bodyTemplate: '"changed"' } }
                : node,
            ),
          },
        },
      ],
    });
    const secondResponse = await publish(app, owner.token, ws, project);
    const second = await json<{ version: string; plan: RuntimePlan }>(secondResponse);
    assert.equal(second.version, "1.0.2");
    assert.equal(second.plan.version, "1.0.2");
    assert.deepEqual(await json(await call(app, `/runtime/plans/${first.plan.id}`)), first.plan);
    assert.deepEqual(await json(await call(app, `/runtime/plans/${second.plan.id}`)), second.plan);

    const events = store.listEvents().filter((item) => item.type === "published");
    assert.equal(events.length, 2);
  } finally {
    store.close();
  }
});

test("a failed publication never replaces the active version", async () => {
  const { store, app, owner, ws, project } = await setup();
  try {
    await createDemo(app, owner.token, ws, project);
    const first = await json<{ version: string; plan: RuntimePlan }>(
      await publish(app, owner.token, ws, project),
    );

    // Corrupt only the draft: validation must reject before any snapshot write.
    const workflow = demoDefinition.endpoints[0].workflow;
    store.updateApi("demo", {
      ...store.getApi("demo")!,
      endpoints: [
        {
          ...demoDefinition.endpoints[0],
          workflow: {
            ...workflow,
            nodes: workflow.nodes.filter((node) => node.type !== "http-response"),
          },
        },
      ],
    });

    const failed = await publish(app, owner.token, ws, project);
    assert.equal(failed.status, 422);
    assert.equal(store.getActiveVersion("demo", "development")?.version, first.version);
    assert.deepEqual(store.getPublishedPlan("demo"), first.plan);
    assert.equal(store.listVersions("demo", "development").length, 1);
    assert.equal(store.getApi("demo")?.version, first.version);
    assert.equal(
      store.listEvents().filter((event) => event.type === "published").length,
      1,
    );
  } finally {
    store.close();
  }
});

test("test route executes an unpublished draft endpoint", async () => {
  const { store, app, owner, ws, project } = await setup();
  try {
    await createDemo(app, owner.token, ws, project);
    const api = store.getApi("demo")!;
    const source = api.endpoints[0]!;
    store.updateApi("demo", {
      ...api,
      endpoints: [...api.endpoints, { ...source, id: "new-endpoint", name: "Draft", path: "/draft", workflow: {
        ...source.workflow,
        nodes: source.workflow.nodes.map((node) =>
          node.type === "http-trigger"
            ? { ...node, config: { ...node.config, path: "/draft" } }
            : node,
        ),
      } }],
    });
    const response = await call(app, "/apis/demo/test", {
      method: "POST",
      token: owner.token,
      body: { endpointId: "new-endpoint", environment: "dev", body: { name: "Ada" } },
    });
    assert.equal(response.status, 200);
    const result = await response.json<ExecutionResult>();
    assert.equal(result.status, 200);
    assert.deepEqual(result.body, { greeting: "Hello Ada" });
    assert.ok(
      store.listExecutions({ apiId: "demo" }).some((entry) => entry.endpointId === "new-endpoint"),
    );
  } finally {
    store.close();
  }
});

test("endpoint cache returns a hit on the second identical execution", async () => {
  const { store, app, owner, ws, project } = await setup();
  try {
    await createDemo(app, owner.token, ws, project);
    await publish(app, owner.token, ws, project);
    const api = store.getApi("demo")!;
    store.updateApi("demo", {
      ...api,
      endpoints: api.endpoints.map((endpoint) => ({ ...endpoint, cacheTtlSeconds: 60 })),
    });
    const input = {
      method: "POST",
      token: owner.token,
      body: { environment: "dev", endpointId: "hello", body: { name: "Ada" } },
    };
    const first = await call(app, "/apis/demo/execute", input);
    assert.equal(first.status, 200);
    const firstBody = await first.json<Record<string, unknown>>();
    assert.ok(firstBody.cache !== "hit");
    const second = await call(app, "/apis/demo/execute", input);
    const secondBody = await second.json<Record<string, unknown>>();
    assert.equal(secondBody.cache, "hit");
  } finally {
    store.close();
  }
});

test("marketplace apps can be installed and removed per workspace", async () => {
  const { app, owner, ws } = await setup();
  try {
    const installed = await call(app, "/marketplace/apps/audit-logger/install", {
      method: "POST",
      token: owner.token,
      body: { workspaceId: ws.id },
    });
    assert.equal(installed.status, 200);
    const listed = await call(app, `/marketplace/apps?workspaceId=${ws.id}`, {
      token: owner.token,
    });
    assert.equal(listed.status, 200);
    const result = await listed.json<{ apps: Array<{ key: string; installed: boolean }> }>();
    assert.equal(result.apps.find((item) => item.key === "audit-logger")?.installed, true);
    assert.equal(result.apps.find((item) => item.key === "error-alert")?.installed, false);
    const removed = await call(app, `/marketplace/apps/audit-logger?workspaceId=${ws.id}`, {
      method: "DELETE",
      token: owner.token,
    });
    assert.equal(removed.status, 204);
  } finally {
    // each setup keeps its own store; nothing global to close here
  }
});

test("endpoint request body schema is enforced at runtime", async () => {
  const { store, app, owner, ws, project } = await setup();
  try {
    await createDemo(app, owner.token, ws, project);
    const api = store.getApi("demo")!;
    store.updateApi("demo", {
      ...api,
      endpoints: api.endpoints.map((endpoint) => ({
        ...endpoint,
        request: {
          bodySchema: {
            type: "object",
            required: ["name"],
            properties: { name: { type: "string", minLength: 2 } },
          },
        },
      })),
    });
    const rejected = await call(app, "/apis/demo/test", {
      method: "POST",
      token: owner.token,
      body: { endpointId: "hello", body: { name: "A" } },
    });
    assert.equal(rejected.status, 200);
    const result = await rejected.json<ExecutionResult>();
    assert.equal(result.status, 422);
  } finally {
    store.close();
  }
});

test("OAuth2 client credentials issue a scoped JWT and endpoints enforce scopes", async () => {
  const { store, app, owner, ws, project } = await setup();
  try {
    await createDemo(app, owner.token, ws, project);
    store.createApiKey({
      projectId: project.id,
      workspaceId: ws.id,
      name: "Portal",
      key: "consumer-secret-value",
      prefix: "consumer-client",
      scopes: ["read:users"],
    });
    const tokenResponse = await call(app, "/oauth2/token", {
      method: "POST",
      body: {
        grant_type: "client_credentials",
        client_id: "consumer-client",
        client_secret: "consumer-secret-value",
      },
    });
    assert.equal(tokenResponse.status, 200);
    const tokenResult = await tokenResponse.json<{ access_token: string; scope: string }>();
    assert.equal(tokenResult.scope, "read:users");
    await publish(app, owner.token, ws, project);

    const allowed = await call(app, "/apis/demo/execute", {
      method: "POST",
      token: tokenResult.access_token,
      body: { environment: "dev", endpointId: "hello", body: { name: "Ada" } },
    });
    assert.equal(allowed.status, 200);

    const api = store.getApi("demo")!;
    store.updateApi("demo", {
      ...api,
      endpoints: api.endpoints.map((endpoint) => ({ ...endpoint, scopes: ["admin"] })),
    });
    const denied = await call(app, "/apis/demo/execute", {
      method: "POST",
      token: tokenResult.access_token,
      body: { environment: "dev", endpointId: "hello", body: { name: "Ada" } },
    });
    assert.equal(denied.status, 403);
  } finally {
    store.close();
  }
});

test("database-query runs real SQL through a workspace database connection", async () => {
  const { store, app, owner, ws, project } = await setup();
  const dbPath = join(root, `db-${Date.now()}.sqlite`);
  const db = new DatabaseSync(dbPath);
  db.exec("CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT)");
  db.prepare("INSERT INTO users (name) VALUES (?)").run("Ada");
  db.close();
  try {
    await createDemo(app, owner.token, ws, project);
    const connection = store.createConnection({
      workspaceId: ws.id,
      projectId: project.id,
      type: "database",
      name: "Primary",
      config: { driver: "sqlite", url: dbPath },
    });
    const api = store.getApi("demo")!;
    store.updateApi("demo", {
      ...api,
      endpoints: api.endpoints.map((endpoint) => ({
        ...endpoint,
        workflow: {
          nodes: [
            endpoint.workflow.nodes[0]!,
            {
              id: "query",
              type: "database-query",
              position: { x: 220, y: 0 },
              config: {
                operation: "find",
                connectionId: connection.id,
                sql: "SELECT * FROM users WHERE name = ?",
                params: ["{{body.name}}"],
              },
            },
            {
              id: "response",
              type: "http-response",
              position: { x: 440, y: 0 },
              config: { status: 200, bodyTemplate: "{{steps.query.output.rows}}" },
            },
          ],
          edges: [
            { id: "e1", source: "trigger", target: "query", sourceHandle: "next", targetHandle: "in" },
            { id: "e2", source: "query", target: "response", sourceHandle: "next", targetHandle: "in" },
          ],
        },
      })),
    });
    const response = await call(app, "/apis/demo/test", {
      method: "POST",
      token: owner.token,
      body: { endpointId: "hello", body: { name: "Ada" } },
    });
    assert.equal(response.status, 200);
    const result = await response.json<ExecutionResult>();
    assert.equal(result.status, 200);
    assert.deepEqual(result.body, [{ id: 1, name: "Ada" }]);
  } finally {
    store.close();
    rmSync(dbPath, { force: true });
  }
});

test("execute runs the published plan and records a sensitive-free event", async () => {
  const { store, app, owner, ws, project } = await setup();
  try {
    await createDemo(app, owner.token, ws, project);
    const unpublished = await call(app, "/apis/demo/execute", {
      method: "POST",
      token: owner.token,
      body: {},
    });
    assert.equal(unpublished.status, 422);

    await publish(app, owner.token, ws, project);
    const executed = await call(app, "/apis/demo/execute", {
      method: "POST",
      token: owner.token,
      body: { body: { name: "Ada" } },
    });
    assert.equal(executed.status, 200);
    const result = await executed.json<ExecutionResult>();
    assert.equal(result.status, 200);
    assert.deepEqual(result.body, { greeting: "Hello Ada" });
    assert.deepEqual(Object.keys(result.steps), ["trigger", "validate", "transform", "response"]);
    assert.equal(result.events.length, 4);

    const rejected = await json<ExecutionResult>(
      await call(app, "/apis/demo/execute", {
        method: "POST",
        token: owner.token,
        body: {},
      }),
    );
    assert.equal(rejected.status, 422);

    const events = store.listEvents().filter((item) => item.type === "executed");
    assert.equal(events.length, 2);
    assert.equal(events[0].status, 200);
    assert.equal(events[1].status, 422);
    assert.ok(!JSON.stringify(events).includes("Ada"));

    assert.equal(
      (await call(app, "/apis/unknown/execute", {
        method: "POST",
        token: owner.token,
        body: {},
      })).status,
      404,
    );
    assert.equal(
      (await call(app, "/apis/demo/execute", {
        method: "POST",
        token: owner.token,
        body: { endpointId: "other" },
      })).status,
      404,
    );
  } finally {
    store.close();
  }
});

test("SSE streams published and executed events without request bodies", async () => {
  const { store, app, owner, ws, project } = await setup();
  try {
    await createDemo(app, owner.token, ws, project);
    const controller = new AbortController();
    const response = await app.request("/events", { signal: controller.signal });
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type") ?? "", /text\/event-stream/);
    const reader = response.body!.getReader();
    const buffer = { text: "" };

    await publish(app, owner.token, ws, project);
    const published = await readSseEvent(reader, buffer);
    assert.equal(published.type, "published");
    assert.equal(published.apiId, "demo");
    assert.deepEqual(Object.keys(published).sort(), ["apiId", "at", "id", "type"]);

    await call(app, "/apis/demo/execute", {
      method: "POST",
      token: owner.token,
      body: { body: { name: "Ada" } },
    });
    const executed = await readSseEvent(reader, buffer);
    assert.equal(executed.type, "executed");
    assert.equal(executed.status, 200);
    assert.ok(!JSON.stringify(executed).includes("Ada"));

    controller.abort();
    reader.releaseLock();
  } finally {
    store.close();
  }
});

test("an explicitly selected runtime never silently falls back to local", async () => {
  const { store, app, owner, ws, project } = await setup();
  try {
    await createDemo(app, owner.token, ws, project);
    await publish(app, owner.token, ws, project);
    const api = store.getApi("demo")!;
    store.updateApi("demo", { ...api, runtime: "rust" });
    const offline = createApp(store, { runtimeUrl: "http://runtime.local" });
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () => {
      throw new Error("runtime offline");
    }) as typeof fetch;
    try {
      const response = await call(offline, "/apis/demo/execute", {
        method: "POST",
        token: owner.token,
        body: { body: { name: "Ada" } },
      });
      assert.equal(response.status, 502);
      assert.equal(response.headers.get("x-api-studio-runtime"), "rust");
    } finally {
      globalThis.fetch = originalFetch;
    }
  } finally {
    store.close();
  }
});

test("RUNTIME_URL delegates execution and falls back to the local executor", async () => {
  const { store, app, owner, ws, project } = await setup();
  const originalFetch = globalThis.fetch;
  try {
    await createDemo(app, owner.token, ws, project);
    const published = await publish(app, owner.token, ws, project);
    const { plan } = await published.json<{ plan: RuntimePlan }>();
    assert.ok(plan);

    let calledUrl = "";
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      calledUrl = String(input);
      return new Response(
        JSON.stringify({
          status: 200,
          headers: {},
          body: { from: "runtime" },
          steps: {},
          events: [],
        } satisfies ExecutionResult),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }) as typeof fetch;

    const proxied = createApp(store, { runtimeUrl: "http://runtime.local" });
    const proxyResponse = await call(proxied, "/apis/demo/execute", {
      method: "POST",
      token: owner.token,
      body: { body: { name: "Ada" } },
    });
    assert.equal(proxyResponse.status, 200);
    assert.equal(calledUrl, "http://runtime.local/apis/demo/execute");
    assert.deepEqual((await proxyResponse.json<ExecutionResult>()).body, { from: "runtime" });

    globalThis.fetch = (async () => {
      throw new Error("runtime offline");
    }) as typeof fetch;
    const fallback = createApp(store, { runtimeUrl: "http://runtime.local" });
    const fallbackResponse = await call(fallback, "/apis/demo/execute", {
      method: "POST",
      token: owner.token,
      body: { body: { name: "Ada" } },
    });
    assert.equal(fallbackResponse.status, 200);
    assert.deepEqual((await fallbackResponse.json<ExecutionResult>()).body, {
      greeting: "Hello Ada",
    });
  } finally {
    globalThis.fetch = originalFetch;
    store.close();
  }
});

test("roles gate reads, tests, publishing, rollback and promotion", async () => {
  const { store, app, owner, ws, project } = await setup();
  try {
    const viewer = await addMember(app, owner.token, ws.id, "viewer@example.com", "viewer");
    const developer = await addMember(
      app,
      owner.token,
      ws.id,
      "developer@example.com",
      "developer",
    );
    const consumer = await addMember(app, owner.token, ws.id, "consumer@example.com", "consumer");
    const admin = await addMember(app, owner.token, ws.id, "admin@example.com", "admin");
    await createDemo(app, owner.token, ws, project);

    // Viewer is read-only; consumers are denied every API route.
    assert.equal((await call(app, "/apis/demo", { token: viewer })).status, 200);
    assert.equal(
      (await call(app, "/apis/demo/validate", { method: "POST", token: viewer })).status,
      200,
    );
    assert.equal(
      (await call(app, "/apis/demo/compile", { method: "POST", token: viewer })).status,
      200,
    );
    assert.equal((await publish(app, viewer, ws, project)).status, 403);
    assert.equal((await call(app, "/apis/demo", { method: "PUT", token: viewer, body: demoDefinition })).status, 403);
    assert.equal((await call(app, "/apis/demo", { method: "DELETE", token: viewer })).status, 403);
    assert.equal(
      (await call(app, "/apis/demo/execute", { method: "POST", token: viewer, body: {} })).status,
      403,
    );
    assert.equal((await call(app, "/apis", { token: consumer })).status, 403);
    assert.equal((await call(app, "/apis/demo", { token: consumer })).status, 403);
    assert.equal((await publish(app, consumer, ws, project)).status, 403);

    // Developers may read, test, compile and publish but not roll back or promote.
    assert.equal((await call(app, "/apis/demo", { token: developer })).status, 200);
    assert.equal(
      (await call(app, "/apis/demo/compile", { method: "POST", token: developer })).status,
      200,
    );
    const developerPublish = await publish(app, developer, ws, project);
    assert.equal(developerPublish.status, 200);
    assert.equal(
      (await call(app, "/apis/demo/execute", { method: "POST", token: developer, body: {} })).status,
      200,
    );
    assert.equal(
      (await call(app, "/apis/demo/rollback", {
        method: "POST",
        token: developer,
        body: { version: "1.0.1", environment: "development" },
      })).status,
      403,
    );
    assert.equal(
      (await call(app, "/apis/demo/promote", {
        method: "POST",
        token: developer,
        body: { version: "1.0.1", from: "development", to: "staging" },
      })).status,
      403,
    );

    // Admins own the deployment lifecycle.
    assert.equal(
      (await call(app, "/apis/demo/rollback", {
        method: "POST",
        token: admin,
        body: { version: "1.0.1", environment: "development" },
      })).status,
      200,
    );
    assert.equal(
      (await call(app, "/apis/demo/promote", {
        method: "POST",
        token: admin,
        body: { version: "1.0.1", from: "development", to: "staging" },
      })).status,
      200,
    );
    assert.equal(store.getActiveVersion("demo", "development")?.version, "1.0.1");
    assert.equal(store.getActiveVersion("demo", "staging")?.version, "1.0.1");
  } finally {
    store.close();
  }
});

test("cross-workspace API access is forbidden and unknown scopes are reported", async () => {
  const { store, app, owner, ws, project: createdProject } = await setup();
  try {
    await createDemo(app, owner.token, ws, createdProject);
    const otherOwner = await register(app, "other@example.com");
    const otherWorkspace = await workspace(app, otherOwner.token, "Other");
    const otherProject = await project(app, otherOwner.token, otherWorkspace.id, "Other project");

    assert.equal((await call(app, "/apis/demo", { token: otherOwner.token })).status, 403);
    assert.equal(
      (await call(app, "/apis/demo", {
        method: "PUT",
        token: otherOwner.token,
        body: { ...demoDefinition, name: "Hijacked" },
      })).status,
      403,
    );
    assert.equal((await call(app, "/apis/demo", { method: "DELETE", token: otherOwner.token })).status, 403);
    assert.equal((await publish(app, otherOwner.token, otherWorkspace, otherProject)).status, 403);
    assert.equal(
      (await call(app, `/apis?workspaceId=${ws.id}`, { token: otherOwner.token })).status,
      403,
    );
    assert.equal(
      (await call(app, "/apis?workspaceId=missing", { token: otherOwner.token })).status,
      404,
    );
    assert.equal(
      (await call(app, "/apis", {
        method: "POST",
        token: otherOwner.token,
        body: { ...demoDefinition, id: "cross", workspaceId: "missing", projectId: otherProject.id },
      })).status,
      404,
    );
    assert.equal(
      (await call(app, "/apis", {
        method: "POST",
        token: otherOwner.token,
        body: { ...demoDefinition, id: "cross", workspaceId: otherWorkspace.id, projectId: createdProject.id },
      })).status,
      404,
    );
    assert.equal(store.getApi("cross"), null);
    assert.equal(store.getApi("demo")?.name, "Demo API");
    const own = await json<ApiDefinition[]>(
      await call(app, `/apis?workspaceId=${ws.id}`, { token: owner.token }),
    );
    assert.deepEqual(own.map((entry) => entry.id), ["demo"]);
  } finally {
    store.close();
  }
});

test("rollback restores an older published version without changing the draft", async () => {
  const { store, app, owner, ws, project } = await setup();
  try {
    await createDemo(app, owner.token, ws, project);
    const first = await json<{ version: string; plan: RuntimePlan }>(
      await publish(app, owner.token, ws, project),
    );
    const workflow = demoDefinition.endpoints[0].workflow;
    store.updateApi("demo", {
      ...demoDefinition,
      version: first.version,
      endpoints: [
        {
          ...demoDefinition.endpoints[0],
          workflow: {
            ...workflow,
            nodes: workflow.nodes.map((node) =>
              node.type === "http-response"
                ? { ...node, config: { ...node.config, bodyTemplate: '"changed"' } }
                : node,
            ),
          },
        },
      ],
    });
    const second = await json<{ version: string; plan: RuntimePlan }>(
      await publish(app, owner.token, ws, project),
    );
    assert.equal(second.version, "1.0.2");
    assert.equal(store.getActiveVersion("demo", "development")?.version, "1.0.2");

    const versions = store.listVersions("demo", "development");
    assert.deepEqual(versions.map((entry) => entry.version), ["1.0.1", "1.0.2"]);
    assert.deepEqual(versions.map((entry) => entry.active), [false, true]);

    const rolledBack = await call(app, "/apis/demo/rollback", {
      method: "POST",
      token: owner.token,
      body: { version: "1.0.1", environment: "development" },
    });
    assert.equal(rolledBack.status, 200);
    const restored = await json<{ version: string; plan: RuntimePlan }>(rolledBack);
    assert.equal(restored.version, "1.0.1");
    assert.deepEqual(restored.plan, first.plan);
    assert.deepEqual(store.getPublishedPlan("demo"), first.plan);
    assert.deepEqual(await json(await call(app, `/runtime/plans/${first.plan.id}`)), first.plan);

    const executed = await json<ExecutionResult>(
      await call(app, "/apis/demo/execute", {
        method: "POST",
        token: owner.token,
        body: { body: { name: "Ada" } },
      }),
    );
    assert.deepEqual(executed.body, { greeting: "Hello Ada" });

    const failed = await call(app, "/apis/demo/rollback", {
      method: "POST",
      token: owner.token,
      body: { version: "9.9.9", environment: "development" },
    });
    assert.equal(failed.status, 404);
    assert.equal(store.getActiveVersion("demo", "development")?.version, "1.0.1");
    assert.equal(store.getApi("demo")?.version, "1.0.2");
    assert.ok(store.listAuditLogs(ws.id).some((entry) => entry.action === "api.rollback"));
  } finally {
    store.close();
  }
});

test("promotion copies the immutable plan into another environment without external calls", async () => {
  const { store, app, owner, ws, project } = await setup();
  const originalFetch = globalThis.fetch;
  try {
    await createDemo(app, owner.token, ws, project);
    const published = await json<{ version: string; plan: RuntimePlan }>(
      await publish(app, owner.token, ws, project),
    );
    globalThis.fetch = (async () => {
      throw new Error("promotion must not call external services");
    }) as typeof fetch;

    const promoted = await call(app, "/apis/demo/promote", {
      method: "POST",
      token: owner.token,
      body: { version: published.version, from: "development", to: "staging" },
    });
    assert.equal(promoted.status, 200);
    const body = await promoted.json<{ version: string; plan: RuntimePlan; from: string; to: string }>();
    assert.equal(body.version, "1.0.1");
    assert.equal(body.from, "development");
    assert.equal(body.to, "staging");
    assert.deepEqual(body.plan, published.plan);

    const devVersion = store.getVersion("demo", "1.0.1", "development")!;
    const stagingVersion = store.getVersion("demo", "1.0.1", "staging")!;
    assert.notEqual(devVersion.id, stagingVersion.id);
    assert.deepEqual(stagingVersion.plan, devVersion.plan);
    assert.equal(stagingVersion.active, true);
    assert.equal(store.getActiveVersion("demo", "staging")?.version, "1.0.1");

    assert.equal(
      (await call(app, "/apis/demo/promote", {
        method: "POST",
        token: owner.token,
        body: { version: "9.9.9", from: "development", to: "staging" },
      })).status,
      404,
    );
    assert.equal(
      (await call(app, "/apis/demo/promote", {
        method: "POST",
        token: owner.token,
        body: { version: "1.0.1", from: "staging", to: "staging" },
      })).status,
      422,
    );
    assert.ok(store.listAuditLogs(ws.id).some((entry) => entry.action === "api.promotion"));
  } finally {
    globalThis.fetch = originalFetch;
    store.close();
  }
});

test("deprecate and retire control which versions the runtime can serve", async () => {
  const { store, app, owner, ws, project } = await setup();
  try {
    const developer = await addMember(
      app,
      owner.token,
      ws.id,
      "developer@example.com",
      "developer",
    );
    const viewer = await addMember(app, owner.token, ws.id, "viewer@example.com", "viewer");
    await createDemo(app, owner.token, ws, project);
    const published = await json<{ version: string; plan: RuntimePlan }>(
      await publish(app, owner.token, ws, project),
    );

    assert.equal(
      (await call(app, `/apis/demo/versions/${published.version}/deprecate`, {
        method: "POST",
        token: developer,
        body: { environment: "development" },
      })).status,
      403,
    );
    assert.equal(
      (await call(app, `/apis/demo/versions/${published.version}/retire`, {
        method: "POST",
        token: viewer,
        body: { environment: "development" },
      })).status,
      403,
    );

    const deprecated = await call(app, `/apis/demo/versions/${published.version}/deprecate`, {
      method: "POST",
      token: owner.token,
      body: { environment: "development" },
    });
    assert.equal(deprecated.status, 200);
    assert.equal((await deprecated.json<Version>()).deprecated, true);
    // Deprecation is advisory: the version is still served.
    assert.deepEqual(await json(await call(app, `/runtime/plans/${published.plan.id}`)), published.plan);

    const retired = await call(app, `/apis/demo/versions/${published.version}/retire`, {
      method: "POST",
      token: owner.token,
      body: { environment: "development" },
    });
    assert.equal(retired.status, 200);
    const retiredVersion = await retired.json<Version>();
    assert.equal(retiredVersion.retired, true);
    assert.equal(retiredVersion.active, false);
    assert.equal((await call(app, `/runtime/plans/${published.plan.id}`)).status, 404);
    assert.equal(
      (await call(app, "/apis/demo/execute", {
        method: "POST",
        token: owner.token,
        body: {},
      })).status,
      422,
    );
    assert.deepEqual(await json<PlanDescriptor[]>(await call(app, "/runtime/plans")), []);

    const next = await publish(app, owner.token, ws, project);
    assert.equal(next.status, 200);
    assert.equal(store.getActiveVersion("demo", "development")?.version, "1.0.2");
    assert.ok(store.listAuditLogs(ws.id).some((entry) => entry.action === "api.deprecated"));
    assert.ok(store.listAuditLogs(ws.id).some((entry) => entry.action === "api.retired"));
  } finally {
    store.close();
  }
});

test("runtime plan listing exposes descriptors for discovery", async () => {
  const { store, app, owner, ws, project } = await setup();
  try {
    await createDemo(app, owner.token, ws, project);
    const dev = await json<{ version: string; plan: RuntimePlan }>(
      await publish(app, owner.token, ws, project, { environment: "development" }),
    );
    const staging = await json<{ version: string; plan: RuntimePlan }>(
      await publish(app, owner.token, ws, project, { environment: "staging" }),
    );

    const descriptors = await json<PlanDescriptor[]>(await call(app, "/runtime/plans"));
    assert.deepEqual(descriptors, [
      {
        id: dev.plan.id,
        apiId: "demo",
        version: dev.version,
        environment: "development",
        active: true,
      },
      {
        id: staging.plan.id,
        apiId: "demo",
        version: staging.version,
        environment: "staging",
        active: true,
      },
    ]);
    assert.deepEqual(Object.keys(descriptors[0]).sort(), [
      "active",
      "apiId",
      "environment",
      "id",
      "version",
    ]);
    assert.deepEqual(
      await json(await call(app, `/runtime/plans/${staging.plan.id}`)),
      staging.plan,
    );
    assert.equal(store.listVersions("demo", "staging").length, 1);
  } finally {
    store.close();
  }
});

test("SSE streams rollback and promotion lifecycle events", async () => {
  const { store, app, owner, ws, project } = await setup();
  try {
    await createDemo(app, owner.token, ws, project);
    await publish(app, owner.token, ws, project);
    const controller = new AbortController();
    const response = await app.request("/events", { signal: controller.signal });
    const reader = response.body!.getReader();
    const buffer = { text: "" };

    await call(app, "/apis/demo/rollback", {
      method: "POST",
      token: owner.token,
      body: { version: "1.0.1", environment: "development" },
    });
    assert.equal((await readSseEvent(reader, buffer)).type, "rollback");

    await call(app, "/apis/demo/promote", {
      method: "POST",
      token: owner.token,
      body: { version: "1.0.1", from: "development", to: "production" },
    });
    assert.equal((await readSseEvent(reader, buffer)).type, "promotion");

    assert.deepEqual(
      store.listEvents().map((event) => event.type),
      ["published", "rollback", "promotion"],
    );
    controller.abort();
    reader.releaseLock();
  } finally {
    store.close();
  }
});

test("execute records a sensitive-free execution row for success and failure", async () => {
  const { store, app, owner, ws, project } = await setup();
  try {
    await createDemo(app, owner.token, ws, project);
    await publish(app, owner.token, ws, project);

    const ok = await call(app, "/apis/demo/execute", {
      method: "POST",
      token: owner.token,
      body: {
        body: { name: "Ada", password: "super-secret-value" },
        headers: { "x-api-key": "secret-header-value" },
      },
    });
    await expectStatus(ok, 200);
    const okResult = await ok.json<ExecutionResult & { requestId: string }>();
    assert.equal(okResult.status, 200);
    assert.match(okResult.requestId, /^[0-9a-f-]{36}$/);
    assert.equal(ok.headers.get("x-request-id"), okResult.requestId);

    const failed = await call(app, "/apis/demo/execute", {
      method: "POST",
      token: owner.token,
      body: {},
    });
    await expectStatus(failed, 200);
    const failedResult = await failed.json<ExecutionResult>();
    assert.equal(failedResult.status, 422);
    assert.equal(failed.headers.get("x-request-id")?.length, 36);

    // A path with a query string still executes but must be stored redacted.
    const withQuery = await call(app, "/apis/demo/execute", {
      method: "POST",
      token: owner.token,
      body: { path: "/hello?token=secret-query-value" },
    });
    await expectStatus(withQuery, 200);

    const rows = store.listExecutions({ workspaceId: ws.id });
    assert.equal(rows.length, 3);
    assert.equal(rows[0].status, 404);
    assert.equal(rows[0].errorCode, "NOT_FOUND");
    assert.equal(rows[0].path, "/hello");
    assert.equal(rows[1].status, 422);
    assert.equal(rows[1].errorCode, "VALIDATION_FAILED");
    assert.equal(rows[2].status, 200);
    assert.equal(rows[2].errorCode, null);
    assert.equal(rows[2].endpointId, "hello");
    assert.equal(rows[2].method, "POST");
    assert.equal(rows[2].path, "/hello");
    assert.equal(rows[2].workspaceId, ws.id);
    assert.equal(rows[2].apiId, "demo");
    assert.equal(rows[2].id, okResult.requestId);
    assert.equal(rows[2].traceId, okResult.requestId);
    assert.ok(rows[2].durationMs >= 0);

    const serialized = JSON.stringify(rows);
    for (const secret of ["Ada", "super-secret-value", "secret-header-value", "secret-query-value"]) {
      assert.ok(!serialized.includes(secret), `execution row leaked ${secret}`);
    }

    // Direct store calls generate ids when the caller does not supply one.
    const generated = store.recordExecution({ apiId: "demo", status: 200, durationMs: 1 });
    assert.equal(generated.traceId, generated.id);
  } finally {
    store.close();
  }
});

test("execution listing filters by API, honours limits and isolates workspaces", async () => {
  const { store, app, owner, ws, project: createdProject } = await setup();
  try {
    await createDemo(app, owner.token, ws, createdProject);
    await publish(app, owner.token, ws, createdProject);
    await call(app, "/apis/demo/execute", {
      method: "POST",
      token: owner.token,
      body: { body: { name: "Ada" } },
    });

    const otherOwner = await register(app, "other@example.com");
    const otherWs = await workspace(app, otherOwner.token, "Other");
    const otherProject = await project(app, otherOwner.token, otherWs.id, "Other project");
    const created = await call(app, "/apis", {
      method: "POST",
      token: otherOwner.token,
      body: {
        ...demoDefinition,
        id: "other",
        workspaceId: otherWs.id,
        projectId: otherProject.id,
      },
    });
    await expectStatus(created, 201);
    const published = await call(app, "/apis/other/publish", {
      method: "POST",
      token: otherOwner.token,
      body: { workspaceId: otherWs.id, projectId: otherProject.id },
    });
    await expectStatus(published, 200);
    await call(app, "/apis/other/execute", {
      method: "POST",
      token: otherOwner.token,
      body: { body: { name: "Grace" } },
    });

    const own = await json<Execution[]>(
      await call(app, `/workspaces/${ws.id}/executions`, { token: owner.token }),
    );
    assert.equal(own.length, 1);
    assert.equal(own[0].apiId, "demo");
    const other = await json<Execution[]>(
      await call(app, `/workspaces/${otherWs.id}/executions`, { token: otherOwner.token }),
    );
    assert.equal(other.length, 1);
    assert.equal(other[0].apiId, "other");
    assert.ok(!JSON.stringify(own).includes("Grace"));

    const filtered = await call(
      app,
      `/workspaces/${ws.id}/executions?apiId=missing`,
      { token: owner.token },
    );
    await expectStatus(filtered, 200);
    assert.deepEqual(await filtered.json(), []);
    const matching = await json<Execution[]>(
      await call(app, `/workspaces/${ws.id}/executions?apiId=demo`, { token: owner.token }),
    );
    assert.equal(matching.length, 1);
    const limited = await json<Execution[]>(
      await call(app, `/workspaces/${ws.id}/executions?limit=1`, { token: owner.token }),
    );
    assert.equal(limited.length, 1);

    const unauth = await call(app, `/workspaces/${ws.id}/executions`);
    assert.equal(unauth.status, 401);
    assert.deepEqual(await unauth.json(), { error: "Authentication required." });
    const forbidden = await call(app, `/workspaces/${ws.id}/executions`, {
      token: otherOwner.token,
    });
    assert.equal(forbidden.status, 403);
    assert.deepEqual(await forbidden.json(), { error: "Insufficient permissions." });
    const badLimit = await call(app, `/workspaces/${ws.id}/executions?limit=nope`, {
      token: owner.token,
    });
    assert.equal(badLimit.status, 422);
    assert.deepEqual(await badLimit.json(), { error: "Invalid limit." });

    const ownMetrics = await json<Metrics>(
      await call(app, `/workspaces/${ws.id}/metrics`, { token: owner.token }),
    );
    assert.equal(ownMetrics.total, 1);
    const otherMetrics = await json<Metrics>(
      await call(app, `/workspaces/${otherWs.id}/metrics`, { token: otherOwner.token }),
    );
    assert.equal(otherMetrics.total, 1);
    const forbiddenMetrics = await call(app, `/workspaces/${ws.id}/metrics`, {
      token: otherOwner.token,
    });
    assert.equal(forbiddenMetrics.status, 403);
    assert.deepEqual(await forbiddenMetrics.json(), { error: "Insufficient permissions." });
    const unauthMetrics = await call(app, `/workspaces/${ws.id}/metrics`);
    assert.equal(unauthMetrics.status, 401);
    assert.deepEqual(await unauthMetrics.json(), { error: "Authentication required." });
  } finally {
    store.close();
  }
});

test("metrics aggregate counts, error rate, latency and status/API distributions", async () => {
  const { store, app, owner, ws } = await setup();
  try {
    store.recordExecution({
      apiId: "demo",
      workspaceId: ws.id,
      endpointId: "hello",
      environment: "development",
      method: "POST",
      path: "/hello",
      status: 200,
      durationMs: 100,
      at: "2026-01-01T00:00:00.000Z",
    });
    store.recordExecution({
      apiId: "demo",
      workspaceId: ws.id,
      status: 500,
      durationMs: 300,
      errorCode: "INTERNAL_ERROR",
      at: "2026-01-01T00:00:01.000Z",
    });
    store.recordExecution({
      apiId: "other",
      workspaceId: ws.id,
      status: 404,
      durationMs: 200,
      errorCode: "NOT_FOUND",
      at: "2026-01-01T00:00:02.000Z",
    });
    store.recordExecution({
      apiId: "demo",
      workspaceId: "elsewhere",
      status: 200,
      durationMs: 50,
      at: "2026-01-01T00:00:03.000Z",
    });

    const response = await call(app, `/workspaces/${ws.id}/metrics`, { token: owner.token });
    await expectStatus(response, 200);
    assert.deepEqual(await response.json<Metrics>(), {
      total: 3,
      errors: 2,
      errorRate: 2 / 3,
      avgLatencyMs: 200,
      byStatus: { "200": 1, "404": 1, "500": 1 },
      byApi: [
        { apiId: "demo", total: 2, errors: 1, avgLatencyMs: 200 },
        { apiId: "other", total: 1, errors: 1, avgLatencyMs: 200 },
      ],
    });
    assert.equal(store.aggregateMetrics().total, 4);
    assert.deepEqual(store.aggregateMetrics("empty"), {
      total: 0,
      errors: 0,
      errorRate: 0,
      avgLatencyMs: 0,
      byStatus: {},
      byApi: [],
    });
  } finally {
    store.close();
  }
});

test("schemas are validated, versioned, immutable and role/workspace scoped", async () => {
  const { store, app, owner, ws, project: createdProject } = await setup();
  try {
    const viewer = await addMember(app, owner.token, ws.id, "viewer@example.com", "viewer");
    const base = `/projects/${createdProject.id}/schemas`;
    const payload = {
      name: "User",
      version: "1",
      schemaJson: { type: "object", properties: { id: { type: "string" } } },
    };
    const created = await call(app, base, { method: "POST", token: owner.token, body: payload });
    await expectStatus(created, 201);
    const first = await created.json<SchemaRecord>();
    assert.equal(first.version, "1");
    assert.equal(first.name, "User");
    assert.equal(first.workspace_id, ws.id);
    assert.equal(first.project_id, createdProject.id);
    assert.deepEqual(first.schema_json, payload.schemaJson);

    for (const invalid of [null, [], 42, {}, { type: "string" }, { properties: "nope" }]) {
      const rejected = await call(app, base, {
        method: "POST",
        token: owner.token,
        body: { name: "Bad", schemaJson: invalid },
      });
      assert.equal(rejected.status, 422);
      const body = await rejected.json<{ error: string; issues: Array<{ code: string }> }>();
      assert.equal(typeof body.error, "string");
      assert.ok(body.issues.some((entry) => entry.code === "INVALID_SCHEMA"));
    }

    const duplicate = await call(app, base, { method: "POST", token: owner.token, body: payload });
    assert.equal(duplicate.status, 409);

    const updated = await call(app, `/schemas/${first.id}`, {
      method: "PUT",
      token: owner.token,
      body: { schemaJson: { type: "object", properties: { id: { type: "number" } } } },
    });
    await expectStatus(updated, 201);
    const second = await updated.json<SchemaRecord>();
    assert.notEqual(second.id, first.id);
    assert.equal(second.version, "2");
    assert.equal(second.name, "User");

    // The addressed version is never rewritten: the old id stays readable.
    const old = await call(app, `/schemas/${first.id}`, { token: owner.token });
    await expectStatus(old, 200);
    assert.deepEqual(await old.json<SchemaRecord>(), first);
    assert.equal(store.getSchema(first.id)?.version, "1");
    assert.equal(store.getSchema(second.id)?.version, "2");

    const listed = await json<SchemaRecord[]>(await call(app, base, { token: owner.token }));
    assert.deepEqual(listed.map((entry) => entry.version), ["1", "2"]);
    const filtered = await json<SchemaRecord[]>(
      await call(app, `${base}?name=User&version=2`, { token: owner.token }),
    );
    assert.deepEqual(filtered.map((entry) => entry.id), [second.id]);

    assert.equal((await call(app, base, { method: "POST", token: viewer, body: payload })).status, 403);
    assert.equal((await call(app, `/schemas/${first.id}`, { token: viewer })).status, 200);
    assert.equal(
      (await call(app, `/schemas/${first.id}`, { method: "PUT", token: viewer, body: {} })).status,
      403,
    );

    const otherOwner = await register(app, "other@example.com");
    assert.equal((await call(app, base, { token: otherOwner.token })).status, 403);
    assert.equal((await call(app, `/schemas/${first.id}`, { token: otherOwner.token })).status, 403);
    assert.equal(
      (await call(app, `/schemas/${first.id}`, { method: "DELETE", token: otherOwner.token })).status,
      403,
    );

    const deleted = await call(app, `/schemas/${second.id}`, {
      method: "DELETE",
      token: owner.token,
    });
    assert.equal(deleted.status, 204);
    assert.equal(store.getSchema(second.id), null);
    assert.equal(store.getSchema(first.id)?.version, "1");
    assert.ok(store.listAuditLogs(ws.id).some((entry) => entry.action === "schema.versioned"));
  } finally {
    store.close();
  }
});

test("plans and subscriptions enforce roles and workspace isolation", async () => {
  const { store, app, owner, ws, project: createdProject } = await setup();
  try {
    const viewer = await addMember(app, owner.token, ws.id, "viewer@example.com", "viewer");
    const base = `/projects/${createdProject.id}/plans`;
    const created = await call(app, base, {
      method: "POST",
      token: owner.token,
      body: {
        name: "Pro",
        description: "Pro tier",
        rateLimit: 100,
        cost: 19.99,
        metadataJson: { tier: "pro" },
      },
    });
    await expectStatus(created, 201);
    const plan = await created.json<PlanRecord>();
    assert.equal(plan.rate_limit, 100);
    assert.equal(plan.cost, 19.99);
    assert.deepEqual(plan.metadata_json, { tier: "pro" });
    assert.equal(plan.workspace_id, ws.id);

    assert.equal(
      (await call(app, base, {
        method: "POST",
        token: owner.token,
        body: { name: "Bad", rateLimit: 0 },
      })).status,
      422,
    );
    assert.equal((await call(app, base, { method: "POST", token: viewer, body: { name: "X" } })).status, 403);
    assert.equal((await call(app, base, { token: viewer })).status, 200);
    assert.equal((await call(app, `/plans/${plan.id}`, { token: viewer })).status, 200);

    const updated = await call(app, `/plans/${plan.id}`, {
      method: "PUT",
      token: owner.token,
      body: { rateLimit: 200, cost: "29 USD", description: null },
    });
    await expectStatus(updated, 200);
    const changed = await updated.json<PlanRecord>();
    assert.equal(changed.rate_limit, 200);
    assert.equal(changed.cost, "29 USD");
    assert.equal(changed.description, null);

    const keyResponse = await call(app, `/projects/${createdProject.id}/api-keys`, {
      method: "POST",
      token: owner.token,
      body: { name: "consumer" },
    });
    await expectStatus(keyResponse, 201);
    const keyRecord = await keyResponse.json<{ id: string; key: string }>();
    assert.ok(!JSON.stringify(keyRecord).includes("key_hash"));

    const subscribed = await call(app, `/plans/${plan.id}/subscribe`, {
      method: "POST",
      token: owner.token,
      body: { apiKeyId: keyRecord.id },
    });
    await expectStatus(subscribed, 201);
    const subscription = await subscribed.json<SubscriptionRecord>();
    assert.equal(subscription.status, "active");
    assert.equal(subscription.api_key_id, keyRecord.id);
    assert.equal(subscription.plan_id, plan.id);

    const subscriptions = await json<SubscriptionRecord[]>(
      await call(app, `/plans/${plan.id}/subscriptions`, { token: owner.token }),
    );
    assert.deepEqual(subscriptions.map((entry) => entry.id), [subscription.id]);
    assert.equal(
      (await call(app, `/plans/${plan.id}/subscribe`, {
        method: "POST",
        token: viewer,
        body: { apiKeyId: keyRecord.id },
      })).status,
      403,
    );
    assert.equal(
      (await call(app, `/plans/${plan.id}/subscribe`, {
        method: "POST",
        token: owner.token,
        body: { apiKeyId: "missing" },
      })).status,
      404,
    );

    // A key from another workspace cannot be bound to this plan.
    const otherOwner = await register(app, "other@example.com");
    const otherWorkspace = await workspace(app, otherOwner.token, "Other");
    const otherProject = await project(app, otherOwner.token, otherWorkspace.id, "Other project");
    const otherKeyResponse = await call(app, `/projects/${otherProject.id}/api-keys`, {
      method: "POST",
      token: otherOwner.token,
      body: { name: "other-consumer" },
    });
    await expectStatus(otherKeyResponse, 201);
    const otherKey = await otherKeyResponse.json<{ id: string }>();
    assert.equal(
      (await call(app, `/plans/${plan.id}/subscribe`, {
        method: "POST",
        token: owner.token,
        body: { apiKeyId: otherKey.id },
      })).status,
      403,
    );
    assert.equal((await call(app, `/plans/${plan.id}`, { token: otherOwner.token })).status, 403);
    assert.equal(
      (await call(app, `/subscriptions/${subscription.id}`, {
        method: "DELETE",
        token: otherOwner.token,
      })).status,
      403,
    );

    const unsubscribed = await call(app, `/subscriptions/${subscription.id}`, {
      method: "DELETE",
      token: owner.token,
    });
    assert.equal(unsubscribed.status, 204);
    assert.equal(store.getSubscription(subscription.id), null);
    assert.deepEqual(
      await json<SubscriptionRecord[]>(
        await call(app, `/plans/${plan.id}/subscriptions`, { token: owner.token }),
      ),
      [],
    );

    const deletedPlan = await call(app, `/plans/${plan.id}`, {
      method: "DELETE",
      token: owner.token,
    });
    assert.equal(deletedPlan.status, 204);
    assert.equal(store.getPlan(plan.id), null);
    assert.ok(store.listAuditLogs(ws.id).some((entry) => entry.action === "plan.subscribed"));
    assert.ok(store.listAuditLogs(ws.id).some((entry) => entry.action === "plan.unsubscribed"));
  } finally {
    store.close();
  }
});

test("x-api-key execution enforces plan rate limits with a structured 429", async () => {
  const { store, app, owner, ws, project: createdProject } = await setup();
  try {
    await createDemo(app, owner.token, ws, createdProject);
    await publish(app, owner.token, ws, createdProject);

    const planResponse = await call(app, `/projects/${createdProject.id}/plans`, {
      method: "POST",
      token: owner.token,
      body: { name: "Low", rateLimit: 2 },
    });
    await expectStatus(planResponse, 201);
    const plan = await planResponse.json<PlanRecord>();

    const keyResponse = await call(app, `/projects/${createdProject.id}/api-keys`, {
      method: "POST",
      token: owner.token,
      body: { name: "consumer" },
    });
    await expectStatus(keyResponse, 201);
    const { key, id: apiKeyId } = await keyResponse.json<{ key: string; id: string }>();
    const headers = { "x-api-key": key };
    const execute = () =>
      call(app, "/apis/demo/execute", {
        method: "POST",
        headers,
        body: { body: { name: "Ada" } },
      });

    const noSubscription = await execute();
    assert.equal(noSubscription.status, 403);
    const noSubscriptionBody = await noSubscription.json<{ error: { code: string } }>();
    assert.equal(noSubscriptionBody.error.code, "NO_ACTIVE_SUBSCRIPTION");

    const subscribed = await call(app, `/plans/${plan.id}/subscribe`, {
      method: "POST",
      token: owner.token,
      body: { apiKeyId },
    });
    await expectStatus(subscribed, 201);

    for (let index = 0; index < 2; index += 1) {
      const allowed = await execute();
      await expectStatus(allowed, 200);
      assert.equal((await allowed.json<ExecutionResult>()).status, 200);
    }

    const limited = await execute();
    assert.equal(limited.status, 429);
    const limitedBody = await limited.json<{
      error: { code: string; message: string; traceId: string };
    }>();
    assert.deepEqual(Object.keys(limitedBody.error).sort(), ["code", "message", "traceId"]);
    assert.equal(limitedBody.error.code, "RATE_LIMIT_EXCEEDED");
    assert.ok(limitedBody.error.message.length > 0);
    assert.match(limitedBody.error.traceId, /^[0-9a-f-]{36}$/);
    assert.equal(limited.headers.get("x-request-id"), limitedBody.error.traceId);

    const rows = store.listExecutions({ workspaceId: ws.id });
    assert.equal(rows.length, 4);
    assert.deepEqual(
      rows.map((entry) => entry.errorCode),
      ["RATE_LIMIT_EXCEEDED", null, null, "NO_ACTIVE_SUBSCRIPTION"],
    );

    // A key from another workspace cannot execute this workspace's API.
    const otherOwner = await register(app, "other@example.com");
    const otherWorkspace = await workspace(app, otherOwner.token, "Other");
    const otherProject = await project(app, otherOwner.token, otherWorkspace.id, "Other project");
    const otherKeyResponse = await call(app, `/projects/${otherProject.id}/api-keys`, {
      method: "POST",
      token: otherOwner.token,
      body: { name: "other-consumer" },
    });
    await expectStatus(otherKeyResponse, 201);
    const otherKey = await otherKeyResponse.json<{ key: string }>();
    assert.equal(
      (await call(app, "/apis/demo/execute", {
        method: "POST",
        headers: { "x-api-key": otherKey.key },
        body: {},
      })).status,
      403,
    );
    assert.equal(
      (await call(app, "/apis/demo/execute", {
        method: "POST",
        headers: { "x-api-key": "not-a-real-key" },
        body: {},
      })).status,
      401,
    );

    const revoked = await call(app, `/api-keys/${apiKeyId}/revoke`, {
      method: "POST",
      token: owner.token,
    });
    await expectStatus(revoked, 200);
    assert.equal((await execute()).status, 401);

    const serialized = JSON.stringify({
      executions: store.listExecutions({ workspaceId: ws.id }),
      audit: store.listAuditLogs(ws.id),
      events: store.listEvents(),
    });
    assert.ok(!serialized.includes(key), "plaintext API key leaked into persisted data");
  } finally {
    store.close();
  }
});

test("export/import round-trips stable ids and never carries or recreates secrets", async () => {
  const { store, app, owner, ws, dir, project: createdProject } = await setup();
  const targetStore = new Store(join(dir, "import.sqlite"));
  const targetApp = createApp(targetStore);
  try {
    await createDemo(app, owner.token, ws, createdProject);
    const schemaResponse = await call(app, `/projects/${createdProject.id}/schemas`, {
      method: "POST",
      token: owner.token,
      body: { name: "User", schemaJson: { type: "object", properties: {} } },
    });
    await expectStatus(schemaResponse, 201);
    const connectionResponse = await call(app, `/projects/${createdProject.id}/connections`, {
      method: "POST",
      token: owner.token,
      body: {
        type: "http",
        name: "External",
        config: { baseUrl: "https://example.com", token: "secret-token-value" },
      },
    });
    await expectStatus(connectionResponse, 201);
    const variableResponse = await call(app, `/projects/${createdProject.id}/environments/dev/variables`, {
      method: "PUT",
      token: owner.token,
      body: { key: "API_TOKEN", value: "secret-variable-value" },
    });
    await expectStatus(variableResponse, 200);

    const exported = await json<ExportBundle>(
      await call(app, `/projects/${createdProject.id}/export`, { token: owner.token }),
    );
    assert.equal(exported.version, 1);
    assert.deepEqual(exported.apis.map((entry) => entry.id), ["demo"]);
    assert.equal(exported.schemas.length, 1);
    assert.equal(exported.connections.length, 1);
    assert.equal(exported.variables.length, 1);
    const serialized = JSON.stringify(exported);
    for (const secret of ["secret-token-value", "secret-variable-value"]) {
      assert.ok(!serialized.includes(secret), `export leaked ${secret}`);
    }

    // Import into a separate installation so the stable ids are genuinely free.
    const targetOwner = await register(targetApp, "importer@example.com");
    const targetWs = await workspace(targetApp, targetOwner.token, "Importer");
    const target = await project(targetApp, targetOwner.token, targetWs.id, "Imported");
    const importResponse = await call(targetApp, `/projects/${target.id}/import`, {
      method: "POST",
      token: targetOwner.token,
      body: exported,
    });
    await expectStatus(importResponse, 200);
    const summary = await importResponse.json<{
      imported: { apis: number; schemas: number };
      skipped: { apis: number; schemas: number; connections: number; variables: number };
    }>();
    assert.deepEqual(summary.imported, { apis: 1, schemas: 1 });
    assert.deepEqual(summary.skipped, { apis: 0, schemas: 0, connections: 1, variables: 1 });

    const targetApis = targetStore
      .listApiRecords()
      .filter((record) => record.project_id === target.id);
    assert.deepEqual(targetApis.map((record) => record.definition.id), ["demo"]);
    assert.deepEqual(targetApis[0].definition, exported.apis[0]);
    assert.equal(targetApis[0].workspace_id, targetWs.id);
    const targetSchemas = targetStore.listSchemas(target.id);
    assert.equal(targetSchemas.length, 1);
    assert.equal(targetSchemas[0].id, exported.schemas[0].id);
    assert.deepEqual(targetSchemas[0].schema_json, exported.schemas[0].schema_json);
    assert.equal(targetStore.listConnections(target.id).length, 0);
    assert.equal(targetStore.listAllEnvironmentVariables(target.id).length, 0);

    const again = await json<typeof summary>(
      await call(targetApp, `/projects/${target.id}/import`, {
        method: "POST",
        token: targetOwner.token,
        body: exported,
      }),
    );
    assert.deepEqual(again.imported, { apis: 0, schemas: 0 });
    assert.equal(again.skipped.apis, 1);
    assert.equal(again.skipped.schemas, 1);

    assert.equal(
      (await call(targetApp, `/projects/${target.id}/import`, {
        method: "POST",
        token: targetOwner.token,
        body: { version: 2 },
      })).status,
      422,
    );

    const viewer = await addMember(targetApp, targetOwner.token, targetWs.id, "viewer@example.com", "viewer");
    assert.equal(
      (await call(targetApp, `/projects/${target.id}/export`, { token: viewer })).status,
      200,
    );
    assert.equal(
      (await call(targetApp, `/projects/${target.id}/import`, {
        method: "POST",
        token: viewer,
        body: exported,
      })).status,
      403,
    );
    const otherOwner = await register(targetApp, "other@example.com");
    assert.equal(
      (await call(targetApp, `/projects/${target.id}/export`, { token: otherOwner.token })).status,
      403,
    );
    assert.equal(
      (await call(targetApp, `/projects/${target.id}/import`, {
        method: "POST",
        token: otherOwner.token,
        body: exported,
      })).status,
      403,
    );
  } finally {
    targetStore.close();
    store.close();
  }
});

test("deleting a project removes its schemas, plans and subscriptions", async () => {
  const { store, app, owner, ws, project: createdProject } = await setup();
  try {
    const schemaResponse = await call(app, `/projects/${createdProject.id}/schemas`, {
      method: "POST",
      token: owner.token,
      body: { name: "User", schemaJson: { type: "object", properties: {} } },
    });
    await expectStatus(schemaResponse, 201);
    const schema = await schemaResponse.json<SchemaRecord>();

    const planResponse = await call(app, `/projects/${createdProject.id}/plans`, {
      method: "POST",
      token: owner.token,
      body: { name: "Basic", rateLimit: 10 },
    });
    await expectStatus(planResponse, 201);
    const plan = await planResponse.json<PlanRecord>();

    const keyResponse = await call(app, `/projects/${createdProject.id}/api-keys`, {
      method: "POST",
      token: owner.token,
      body: { name: "consumer" },
    });
    await expectStatus(keyResponse, 201);
    const key = await keyResponse.json<{ id: string }>();
    const subscribeResponse = await call(app, `/plans/${plan.id}/subscribe`, {
      method: "POST",
      token: owner.token,
      body: { apiKeyId: key.id },
    });
    await expectStatus(subscribeResponse, 201);
    const subscription = await subscribeResponse.json<SubscriptionRecord>();

    const deleted = await call(app, `/projects/${createdProject.id}`, {
      method: "DELETE",
      token: owner.token,
    });
    assert.equal(deleted.status, 204);
    assert.equal(store.getProject(createdProject.id), null);
    assert.equal(store.getSchema(schema.id), null);
    assert.equal(store.getPlan(plan.id), null);
    assert.equal(store.getSubscription(subscription.id), null);
    assert.ok(store.listAuditLogs(ws.id).length > 0);
  } finally {
    store.close();
  }
});

test("execution details capture the full redacted trace on success", async () => {
  const { store, app, owner, ws, project } = await setup();
  try {
    await createDemo(app, owner.token, ws, project);
    await publish(app, owner.token, ws, project);

    const executed = await call(app, "/apis/demo/execute?token=query-secret-value", {
      method: "POST",
      token: owner.token,
      headers: {
        "x-forwarded-for": "203.0.113.7, 10.0.0.1",
        "user-agent": "trace-inspector/2.1",
      },
      body: {
        environment: "development",
        body: { name: "Ada", password: "password-secret-value" },
        headers: { "x-api-key": "header-secret-value" },
        params: { token: "param-secret-value" },
      },
    });
    await expectStatus(executed, 200);
    const result = await executed.json<ExecutionResult & { requestId: string }>();

    const route = await call(app, `/workspaces/${ws.id}/executions/${result.requestId}`, {
      token: owner.token,
    });
    await expectStatus(route, 200);
    const details = await route.json<ExecutionDetails>();

    assert.equal(details.id, result.requestId);
    assert.equal(details.traceId, result.requestId);
    assert.equal(details.apiId, "demo");
    assert.equal(details.workspaceId, ws.id);
    assert.equal(details.endpointId, "hello");
    assert.equal(details.environment, "development");
    assert.equal(details.method, "POST");
    assert.equal(details.request.method, "POST");
    assert.equal(details.request.path, "/hello");
    assert.equal(details.request.sourceIp, "203.0.113.7");
    assert.equal(details.request.userAgent, "trace-inspector/2.1");
    assert.equal(details.request.query.token, REDACTED_VALUE);
    assert.equal(details.request.headers.authorization, REDACTED_VALUE);
    assert.equal(details.request.executionHeaders["x-api-key"], REDACTED_VALUE);
    assert.equal(details.request.params.token, REDACTED_VALUE);
    assert.equal((details.request.body as Record<string, unknown>).password, REDACTED_VALUE);
    assert.equal((details.request.body as Record<string, unknown>).name, "Ada");
    assert.equal(details.response.status, 200);
    assert.deepEqual(details.response.body, { greeting: "Hello Ada" });
    assert.equal(details.response.headers["content-type"], "application/json");
    assert.equal(details.error, null);
    assert.equal(details.truncated, undefined);
    assert.ok(details.durationMs >= 0);
    assert.ok(details.at.length > 0);
    assert.deepEqual(Object.keys(details.steps), ["trigger", "validate", "transform", "response"]);
    assert.ok((details.steps.transform as { output?: unknown }).output);
    assert.equal(details.events.length, 4);

    const secrets = [
      "password-secret-value",
      "header-secret-value",
      "param-secret-value",
      "query-secret-value",
      owner.token, // the bearer token must never be persisted
    ];
    const serialized = JSON.stringify(details);
    for (const secret of secrets) {
      assert.ok(!serialized.includes(secret), `detail response leaked ${secret}`);
    }
    assert.ok(serialized.includes(REDACTED_VALUE));

    const raw = store.db
      .prepare("SELECT details_json FROM executions WHERE id = ?")
      .get(result.requestId) as { details_json: string };
    for (const secret of secrets) {
      assert.ok(!raw.details_json.includes(secret), `stored trace leaked ${secret}`);
    }

    // Store-level lookups honour the same workspace boundary.
    assert.equal(store.getExecution(result.requestId)?.id, result.requestId);
    assert.equal(store.getExecution(result.requestId, ws.id)?.id, result.requestId);
    assert.equal(store.getExecution(result.requestId, "other-workspace"), null);
    assert.equal(store.getExecutionDetails(result.requestId, ws.id)?.traceId, result.requestId);
    assert.equal(store.getExecutionDetails(result.requestId, "other-workspace"), null);
  } finally {
    store.close();
  }
});

test("execution details capture validation failures with node errors and are workspace scoped", async () => {
  const { store, app, owner, ws, project } = await setup();
  try {
    await createDemo(app, owner.token, ws, project);
    await publish(app, owner.token, ws, project);

    const failed = await call(app, "/apis/demo/execute", {
      method: "POST",
      token: owner.token,
      headers: { "cf-connecting-ip": "198.51.100.9" },
      body: { body: { password: "failure-secret-value" } },
    });
    await expectStatus(failed, 200);
    const result = await failed.json<ExecutionResult & { requestId: string }>();
    assert.equal(result.status, 422);

    const details = store.getExecutionDetails(result.requestId, ws.id)!;
    assert.ok(details, "validation failure must still be traced");
    assert.equal(details.response.status, 422);
    assert.equal(details.error?.code, "VALIDATION_FAILED");
    assert.ok(details.error?.message && details.error.message.length > 0);
    assert.equal(details.request.sourceIp, "198.51.100.9");
    assert.ok(Object.keys(details.steps).includes("validate"));
    assert.ok("error" in (details.steps.validate as Record<string, unknown>));
    assert.ok(Array.isArray(details.events));
    assert.ok(!JSON.stringify(details).includes("failure-secret-value"));

    const route = await call(app, `/workspaces/${ws.id}/executions/${result.requestId}`, {
      token: owner.token,
    });
    await expectStatus(route, 200);
    assert.deepEqual(await route.json<ExecutionDetails>(), details);

    // Unknown ids, unauthenticated callers and cross-workspace access are denied.
    assert.equal(
      (await call(app, `/workspaces/${ws.id}/executions/missing`, { token: owner.token })).status,
      404,
    );
    assert.equal((await call(app, `/workspaces/${ws.id}/executions/${result.requestId}`)).status, 401);
    const otherOwner = await register(app, "details-other@example.com");
    assert.equal(
      (await call(app, `/workspaces/${ws.id}/executions/${result.requestId}`, {
        token: otherOwner.token,
      })).status,
      403,
    );
    // The owner belongs to both workspaces; the execution still cannot cross.
    const secondWorkspace = await workspace(app, owner.token, "Second");
    const cross = await call(
      app,
      `/workspaces/${secondWorkspace.id}/executions/${result.requestId}`,
      { token: owner.token },
    );
    assert.equal(cross.status, 403);
    assert.deepEqual(await cross.json(), { error: "Insufficient permissions." });
    assert.equal(store.getExecutionDetails(result.requestId, secondWorkspace.id), null);
  } finally {
    store.close();
  }
});

test("large execution traces are capped at 64 KB with an explicit marker", async () => {
  const { store, app, owner, ws, project } = await setup();
  try {
    await createDemo(app, owner.token, ws, project);
    await publish(app, owner.token, ws, project);

    const big = "X".repeat(80 * 1024);
    const executed = await call(app, "/apis/demo/execute", {
      method: "POST",
      token: owner.token,
      body: { body: { name: "Ada", password: "oversized-secret", blob: big } },
    });
    await expectStatus(executed, 200);
    const result = await executed.json<ExecutionResult & { requestId: string }>();
    assert.deepEqual(result.body, { greeting: "Hello Ada" });

    const details = store.getExecutionDetails(result.requestId, ws.id)!;
    assert.ok(details);
    assert.equal(details.truncated, true);
    assert.equal(details.truncation, TRUNCATED_VALUE);
    assert.equal(details.request.body, TRUNCATED_VALUE);
    assert.equal(details.response.body, TRUNCATED_VALUE);
    assert.ok(details.steps && typeof details.steps === "object");

    const serialized = JSON.stringify(details);
    assert.ok(Buffer.byteLength(serialized, "utf8") <= EXECUTION_DETAILS_MAX_BYTES);
    assert.ok(!serialized.includes(big));
    assert.ok(!serialized.includes("oversized-secret"));
    const raw = store.db
      .prepare("SELECT details_json FROM executions WHERE id = ?")
      .get(result.requestId) as { details_json: string };
    assert.ok(Buffer.byteLength(raw.details_json, "utf8") <= EXECUTION_DETAILS_MAX_BYTES);

    const route = await call(app, `/workspaces/${ws.id}/executions/${result.requestId}`, {
      token: owner.token,
    });
    await expectStatus(route, 200);
    assert.equal((await route.json<ExecutionDetails>()).truncated, true);
  } finally {
    store.close();
  }
});

test("redaction also removes secret echoes that land under benign keys", async () => {
  const { store, app, owner, ws, project } = await setup();
  try {
    await createDemo(app, owner.token, ws, project);
    await publish(app, owner.token, ws, project);

    const secret = "echo-secret-value";
    const executed = await call(app, "/apis/demo/execute", {
      method: "POST",
      token: owner.token,
      body: { body: { name: secret, password: secret } },
    });
    await expectStatus(executed, 200);
    const result = await executed.json<ExecutionResult & { requestId: string }>();
    // The caller still receives the real execution result...
    assert.deepEqual(result.body, { greeting: `Hello ${secret}` });

    // ...but the persisted trace contains neither copy of the secret.
    const details = store.getExecutionDetails(result.requestId, ws.id)!;
    assert.ok(details);
    const serialized = JSON.stringify(details);
    assert.ok(!serialized.includes(secret));
    assert.ok(serialized.includes(REDACTED_VALUE));
    assert.deepEqual(
      (details.steps.transform as { output: { greeting: string } }).output,
      { greeting: `Hello ${REDACTED_VALUE}` },
    );
  } finally {
    store.close();
  }
});

test("execution listing can include body-free detail summaries", async () => {
  const { store, app, owner, ws, project } = await setup();
  try {
    await createDemo(app, owner.token, ws, project);
    await publish(app, owner.token, ws, project);

    const executed = await call(app, "/apis/demo/execute", {
      method: "POST",
      token: owner.token,
      body: { body: { name: "Ada", password: "summary-secret-value" } },
    });
    await expectStatus(executed, 200);

    const plain = await json<Array<Execution & { details?: unknown }>>(
      await call(app, `/workspaces/${ws.id}/executions`, { token: owner.token }),
    );
    assert.equal(plain.length, 1);
    assert.equal(plain[0].details, undefined);

    const withDetails = await json<Array<Execution & { details: ExecutionDetails }>>(
      await call(app, `/workspaces/${ws.id}/executions?details=1`, { token: owner.token }),
    );
    assert.equal(withDetails.length, 1);
    const summary = withDetails[0].details;
    assert.equal(summary.request.path, "/hello");
    assert.equal(summary.request.method, "POST");
    assert.equal(summary.response.status, 200);
    assert.equal(summary.error, null);
    assert.equal(summary.truncated, false);
    assert.ok(!("body" in summary.request));
    assert.ok(!("headers" in summary.request));
    const serialized = JSON.stringify(withDetails);
    assert.ok(!serialized.includes("summary-secret-value"));
    assert.ok(!serialized.includes("Hello Ada"));

    const filtered = await json<Array<Execution & { details: ExecutionDetails }>>(
      await call(app, `/workspaces/${ws.id}/executions?details=1&apiId=demo`, {
        token: owner.token,
      }),
    );
    assert.equal(filtered.length, 1);
    assert.equal(store.listExecutions({ workspaceId: ws.id }).length, 1);
  } finally {
    store.close();
  }
});
