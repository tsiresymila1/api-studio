import { after, test } from "node:test";
import assert from "node:assert/strict";
import { createServer as createHttpServer, type Server as HttpServer } from "node:http";
import { createServer as createTcpServer, type Server as TcpServer } from "node:net";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createApp } from "./app.ts";
import { SECRET_MASK } from "./crypto.ts";
import { Store } from "./store.ts";

const root = mkdtempSync(join(tmpdir(), "control-plane-integrations-"));
after(() => rmSync(root, { recursive: true, force: true }));

let counter = 0;
function setup() {
  const dir = join(root, `case-${++counter}`);
  const store = new Store(join(dir, "db.sqlite"));
  const app = createApp(store);
  return { store, app, dir };
}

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
type ConnectionRecord = {
  id: string;
  workspaceId: string;
  projectId: string;
  type: string;
  name: string;
  config: Record<string, unknown>;
  hint: string;
  createdAt: string;
};
type VariableRecord = {
  id: string;
  projectId: string;
  environment: string;
  key: string;
  value: string;
};
type TestOutcome = { ok: boolean; message: string };

async function call(
  app: App,
  path: string,
  options: { method?: string; body?: unknown; token?: Token } = {},
): Promise<Response> {
  const headers: Record<string, string> = {};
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

async function expectStatus(response: Response, expected: number): Promise<void> {
  if (response.status !== expected) {
    assert.fail(`expected HTTP ${expected}, got ${response.status}: ${await response.text()}`);
  }
}

async function register(
  app: App,
  email: string,
  password = "password123",
): Promise<{ token: Token; user: { id: string; email: string } }> {
  const response = await call(app, "/auth/register", {
    method: "POST",
    body: { email, password },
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
    body: { name },
  });
  await expectStatus(response, 201);
  return json(response);
}

async function invite(
  app: App,
  token: Token,
  workspaceId: string,
  email: string,
  role: string,
): Promise<void> {
  const response = await call(app, `/workspaces/${workspaceId}/members`, {
    method: "POST",
    token,
    body: { email, role },
  });
  await expectStatus(response, 201);
}

async function createConnection(
  app: App,
  token: Token,
  projectId: string,
  type: string,
  name: string,
  config: Record<string, unknown>,
): Promise<ConnectionRecord> {
  const response = await call(app, `/projects/${projectId}/connections`, {
    method: "POST",
    token,
    body: { name, type, config },
  });
  await expectStatus(response, 201);
  return json(response);
}

function assertClean(text: string, secrets: string[]): void {
  for (const secret of secrets) {
    assert.ok(!text.includes(secret), `plaintext secret leaked in response: ${secret}`);
  }
}

async function localHttp(): Promise<{
  url: string;
  close: () => Promise<void>;
}> {
  const server: HttpServer = createHttpServer((_request, response) => {
    response.writeHead(200, { "content-type": "text/plain" });
    response.end("ok");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  return {
    url: `http://127.0.0.1:${address.port}`,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.closeAllConnections?.();
        server.close((error) => (error ? reject(error) : resolve()));
      }),
  };
}

async function localTcp(): Promise<{
  url: string;
  close: () => Promise<void>;
}> {
  const server: TcpServer = createTcpServer((socket) => socket.end());
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  return {
    url: `redis://127.0.0.1:${address.port}`,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.closeAllConnections?.();
        server.close((error) => (error ? reject(error) : resolve()));
      }),
  };
}

test("all five connection types are encrypted at rest and returned masked", async () => {
  const { store, app } = setup();
  try {
    const owner = await register(app, "owner@example.com");
    const ws = await workspace(app, owner.token, "Acme");
    const createdProject = await project(app, owner.token, ws.id, "Payments");

    const secrets = {
      http: "http-super-secret-token",
      oauth: "oauth-super-secret-value",
      postgres: "postgres-super-secret-password",
      redis: "redis-super-secret-password",
      rabbit: "rabbit-super-secret-password",
    };
    const specs: Array<{
      type: string;
      name: string;
      config: Record<string, unknown>;
      secret: string;
      maskedField: string;
    }> = [
      {
        type: "http",
        name: "HTTP API",
        config: {
          baseUrl: "https://api.example.test",
          headers: { Authorization: `Bearer ${secrets.http}` },
          token: secrets.http,
        },
        secret: secrets.http,
        maskedField: "token",
      },
      {
        type: "oauth2",
        name: "OAuth provider",
        config: {
          tokenUrl: "https://auth.example.test/token",
          clientId: "client-id",
          clientSecret: secrets.oauth,
          scope: "read write",
          grantType: "client_credentials",
        },
        secret: secrets.oauth,
        maskedField: "clientSecret",
      },
      {
        type: "database",
        name: "Primary database",
        config: {
          driver: "postgres",
          url: `postgres://app:${secrets.postgres}@127.0.0.1:5432/app`,
          database: "app",
        },
        secret: secrets.postgres,
        maskedField: "url",
      },
      {
        type: "redis",
        name: "Cache",
        config: { url: `redis://:${secrets.redis}@127.0.0.1:6379/0` },
        secret: secrets.redis,
        maskedField: "url",
      },
      {
        type: "rabbitmq",
        name: "Queue",
        config: {
          url: `amqp://guest:${secrets.rabbit}@127.0.0.1:5672/`,
          queue: "jobs",
        },
        secret: secrets.rabbit,
        maskedField: "url",
      },
    ];

    const allSecrets = Object.values(secrets);
    for (const spec of specs) {
      const response = await call(app, `/projects/${createdProject.id}/connections`, {
        method: "POST",
        token: owner.token,
        body: { name: spec.name, type: spec.type, config: spec.config },
      });
      await expectStatus(response, 201);
      const created = await json<ConnectionRecord>(response);
      assert.equal(created.type, spec.type);
      assert.equal(created.name, spec.name);
      assert.equal(created.workspaceId, ws.id);
      assert.equal(created.projectId, createdProject.id);
      if (spec.maskedField === "url") {
        // URL fields keep non-sensitive host/path metadata but lose userinfo.
        assert.ok(String(created.config.url).includes("***@"));
      } else {
        assert.equal(created.config[spec.maskedField], SECRET_MASK);
      }
      assert.equal(created.hint.includes(SECRET_MASK), true);
      assertClean(JSON.stringify(created), allSecrets);
      if (spec.type === "http") {
        const headers = created.config.headers as Record<string, unknown>;
        assert.equal(headers.Authorization, SECRET_MASK);
      }

      // Only an authenticated envelope is stored, never the plaintext config.
      const row = store.db
        .prepare("SELECT config_encrypted FROM connections WHERE id = ?")
        .get(created.id) as { config_encrypted: string };
      assert.ok(row.config_encrypted.startsWith("aes256gcm.v1."));
      assertClean(row.config_encrypted, allSecrets);

      // URL userinfo is redacted even though the envelope hides it at rest.
      if (typeof spec.config.url === "string" && spec.config.url.includes("@")) {
        assert.ok(!JSON.stringify(created.config.url).includes(spec.secret));
      }
    }

    const listed = await json<ConnectionRecord[]>(
      await call(app, `/projects/${createdProject.id}/connections`, { token: owner.token }),
    );
    assert.equal(listed.length, 5);
    assert.deepEqual(listed.map((entry) => entry.type).sort(), [
      "database",
      "http",
      "oauth2",
      "rabbitmq",
      "redis",
    ]);
    assertClean(JSON.stringify(listed), allSecrets);

    for (const record of listed) {
      const single = await json<ConnectionRecord>(
        await call(app, `/connections/${record.id}`, { token: owner.token }),
      );
      assert.equal(single.id, record.id);
      assertClean(JSON.stringify(single), allSecrets);
    }
  } finally {
    store.close();
  }
});

test("connection update/delete re-encrypts configs and never echoes old or new secrets", async () => {
  const { store, app } = setup();
  try {
    const owner = await register(app, "owner@example.com");
    const ws = await workspace(app, owner.token, "Acme");
    const createdProject = await project(app, owner.token, ws.id, "Payments");
    const oldSecret = "first-connection-secret";
    const newSecret = "second-connection-secret";

    const created = await createConnection(app, owner.token, createdProject.id, "http", "Old name", {
      baseUrl: "http://127.0.0.1:5656",
      token: oldSecret,
    });

    const invalidType = await call(app, `/projects/${createdProject.id}/connections`, {
      method: "POST",
      token: owner.token,
      body: { name: "Bad", type: "ftp", config: { url: "ftp://x" } },
    });
    assert.equal(invalidType.status, 422);
    const missingName = await call(app, `/projects/${createdProject.id}/connections`, {
      method: "POST",
      token: owner.token,
      body: { type: "http", config: { baseUrl: "http://127.0.0.1" } },
    });
    assert.equal(missingName.status, 422);
    const missingField = await call(app, `/projects/${createdProject.id}/connections`, {
      method: "POST",
      token: owner.token,
      body: { name: "Bad", type: "oauth2", config: { clientId: "x" } },
    });
    await expectStatus(missingField, 422);
    assert.ok((await json<{ issues: Array<{ field: string }> }>(missingField)).issues.some(
      (entry) => entry.field === "config.clientSecret",
    ));

    const updatedResponse = await call(app, `/connections/${created.id}`, {
      method: "PUT",
      token: owner.token,
      body: { name: "Renamed", config: { baseUrl: "http://127.0.0.1:5657", token: newSecret } },
    });
    await expectStatus(updatedResponse, 200);
    const updated = await json<ConnectionRecord>(updatedResponse);
    assert.equal(updated.name, "Renamed");
    assertClean(JSON.stringify(updated), [oldSecret, newSecret]);

    const badUpdate = await call(app, `/connections/${created.id}`, {
      method: "PUT",
      token: owner.token,
      body: { config: { baseUrl: 42 } },
    });
    assert.equal(badUpdate.status, 422);

    const listed = await json<ConnectionRecord[]>(
      await call(app, `/projects/${createdProject.id}/connections`, { token: owner.token }),
    );
    assert.equal(listed.length, 1);
    assertClean(JSON.stringify(listed), [oldSecret, newSecret]);
    const row = store.db
      .prepare("SELECT config_encrypted FROM connections WHERE id = ?")
      .get(created.id) as { config_encrypted: string };
    assertClean(row.config_encrypted, [oldSecret, newSecret]);

    const deleted = await call(app, `/connections/${created.id}`, {
      method: "DELETE",
      token: owner.token,
    });
    assert.equal(deleted.status, 204);
    assert.equal((await call(app, `/connections/${created.id}`, { token: owner.token })).status, 404);
    assert.deepEqual(
      await json<ConnectionRecord[]>(
        await call(app, `/projects/${createdProject.id}/connections`, { token: owner.token }),
      ),
      [],
    );
  } finally {
    store.close();
  }
});

test("connectivity tests use bounded loopback/local targets and return generic outcomes", async () => {
  const { store, app } = setup();
  const httpTarget = await localHttp();
  const tcpTarget = await localTcp();
  const sqliteDir = mkdtempSync(join(root, "sqlite-"));
  const sqlitePath = join(sqliteDir, "integration.sqlite");
  const db = new DatabaseSync(sqlitePath);
  db.exec("CREATE TABLE IF NOT EXISTS probe (id INTEGER PRIMARY KEY)");
  db.close();
  try {
    const owner = await register(app, "owner@example.com");
    const ws = await workspace(app, owner.token, "Acme");
    const createdProject = await project(app, owner.token, ws.id, "Payments");

    async function outcome(connectionId: string): Promise<TestOutcome> {
      const response = await call(app, `/connections/${connectionId}/test`, {
        method: "POST",
        token: owner.token,
      });
      await expectStatus(response, 200);
      const result = await json<TestOutcome>(response);
      assert.equal(typeof result.ok, "boolean");
      assert.equal(typeof result.message, "string");
      assert.ok(result.message.length > 0);
      assert.ok(!/\bat\s+\S+\s+\(/.test(result.message), "stack trace leaked");
      return result;
    }

    const httpConn = await createConnection(app, owner.token, createdProject.id, "http", "Local HTTP", {
      baseUrl: httpTarget.url,
    });
    assert.equal((await outcome(httpConn.id)).ok, true);

    const oauthConn = await createConnection(app, owner.token, createdProject.id, "oauth2", "Local OAuth", {
      tokenUrl: httpTarget.url,
      clientId: "ci",
      clientSecret: "probe-oauth-secret",
      grantType: "client_credentials",
    });
    assert.equal((await outcome(oauthConn.id)).ok, true);

    const sqliteConn = await createConnection(app, owner.token, createdProject.id, "database", "Local sqlite", {
      driver: "sqlite",
      url: sqlitePath,
    });
    assert.equal((await outcome(sqliteConn.id)).ok, true);
    const missingFileConn = await createConnection(app, owner.token, createdProject.id, "database", "Missing sqlite", {
      driver: "sqlite",
      url: join(sqliteDir, "does-not-exist.sqlite"),
    });
    assert.equal((await outcome(missingFileConn.id)).ok, true);
    assert.ok(existsSync(join(sqliteDir, "does-not-exist.sqlite")));

    const redisConn = await createConnection(app, owner.token, createdProject.id, "redis", "Local redis", {
      url: tcpTarget.url,
    });
    assert.equal((await outcome(redisConn.id)).ok, true);

    const closedPortConn = await createConnection(app, owner.token, createdProject.id, "rabbitmq", "Closed rabbit", {
      url: "amqp://guest:probe-rabbit-secret@127.0.0.1:1/",
      queue: "jobs",
    });
    const failed = await outcome(closedPortConn.id);
    assert.equal(failed.ok, false);
    assert.ok(!failed.message.includes("probe-rabbit-secret"));

    await httpTarget.close();
    assert.equal((await outcome(httpConn.id)).ok, false);
    await tcpTarget.close();
    assert.equal((await outcome(redisConn.id)).ok, false);
  } finally {
    await httpTarget.close().catch(() => {});
    await tcpTarget.close().catch(() => {});
    rmSync(sqliteDir, { recursive: true, force: true });
    store.close();
  }
});

test("environment variables encrypt values, mask reads and enforce key uniqueness", async () => {
  const { store, app } = setup();
  try {
    const owner = await register(app, "owner@example.com");
    const ws = await workspace(app, owner.token, "Acme");
    const createdProject = await project(app, owner.token, ws.id, "Payments");
    const base = `/projects/${createdProject.id}/environments/dev/variables`;

    const firstValue = "first-env-secret-value";
    const rotatedValue = "rotated-env-secret-value";
    const created = await call(app, base, {
      method: "PUT",
      token: owner.token,
      body: { key: "API_TOKEN", value: firstValue },
    });
    await expectStatus(created, 200);
    const createdVariable = await json<VariableRecord>(created);
    assert.equal(createdVariable.key, "API_TOKEN");
    assert.equal(createdVariable.environment, "dev");
    assert.equal(createdVariable.value, SECRET_MASK);
    assertClean(JSON.stringify(createdVariable), [firstValue]);

    const listed = await json<VariableRecord[]>(await call(app, base, { token: owner.token }));
    assert.equal(listed.length, 1);
    assert.equal(listed[0].value, SECRET_MASK);
    assertClean(JSON.stringify(listed), [firstValue]);

    const rotated = await call(app, base, {
      method: "PUT",
      token: owner.token,
      body: { key: "API_TOKEN", value: rotatedValue },
    });
    await expectStatus(rotated, 200);
    const afterRotation = await json<VariableRecord[]>(await call(app, base, { token: owner.token }));
    assert.equal(afterRotation.length, 1, "PUT must upsert, not duplicate");
    assert.equal(afterRotation[0].id, createdVariable.id);
    assertClean(JSON.stringify(afterRotation), [firstValue, rotatedValue]);

    const row = store.db
      .prepare("SELECT value_encrypted FROM environment_variables WHERE id = ?")
      .get(createdVariable.id) as { value_encrypted: string };
    assert.ok(row.value_encrypted.startsWith("aes256gcm.v1."));
    assertClean(row.value_encrypted, [firstValue, rotatedValue]);

    const second = await call(app, base, {
      method: "PUT",
      token: owner.token,
      body: { key: "SECOND_KEY", value: "second-env-secret" },
    });
    assert.equal(second.status, 200);
    assert.equal((await json<VariableRecord[]>(await call(app, base, { token: owner.token }))).length, 2);

    for (const invalidKey of ["lower-case", "WITH-DASH", "WITH SPACE", "with.dot"]) {
      const response = await call(app, base, {
        method: "PUT",
        token: owner.token,
        body: { key: invalidKey, value: "x" },
      });
      assert.equal(response.status, 422, `key ${invalidKey} should be rejected`);
    }
    const missingValue = await call(app, base, {
      method: "PUT",
      token: owner.token,
      body: { key: "NO_VALUE" },
    });
    assert.equal(missingValue.status, 422);

    assert.equal(
      (await call(app, `${base}/API_TOKEN`, { method: "DELETE", token: owner.token })).status,
      204,
    );
    assert.equal(
      (await call(app, `${base}/API_TOKEN`, { method: "DELETE", token: owner.token })).status,
      404,
    );
    assert.equal(
      (await call(app, base, { method: "DELETE", token: owner.token, body: { key: "SECOND_KEY" } })).status,
      204,
    );
    assert.deepEqual(await json<VariableRecord[]>(await call(app, base, { token: owner.token })), []);
  } finally {
    store.close();
  }
});

test("integrations enforce roles and isolate workspaces", async () => {
  const { store, app } = setup();
  try {
    const owner = await register(app, "owner@example.com");
    const admin = await register(app, "admin@example.com");
    const developer = await register(app, "developer@example.com");
    const viewer = await register(app, "viewer@example.com");
    const outsider = await register(app, "outsider@example.com");
    const wsA = await workspace(app, owner.token, "Workspace A");
    const wsB = await workspace(app, outsider.token, "Workspace B");
    const projectA = await project(app, owner.token, wsA.id, "Project A");
    const projectB = await project(app, outsider.token, wsB.id, "Project B");
    await invite(app, owner.token, wsA.id, "admin@example.com", "admin");
    await invite(app, owner.token, wsA.id, "developer@example.com", "developer");
    await invite(app, owner.token, wsA.id, "viewer@example.com", "viewer");

    const connection = await createConnection(app, owner.token, projectA.id, "redis", "Cache", {
      url: "redis://127.0.0.1:6379/0",
    });
    const variables = `/projects/${projectA.id}/environments/dev/variables`;
    await call(app, variables, { method: "PUT", token: owner.token, body: { key: "SHARED_KEY", value: "v" } });

    // Reads are available to all project roles, writes only to owner/admin.
    assert.equal((await call(app, `/projects/${projectA.id}/connections`, { token: viewer.token })).status, 200);
    assert.equal((await call(app, `/connections/${connection.id}`, { token: developer.token })).status, 200);
    assert.equal((await call(app, variables, { token: viewer.token })).status, 200);

    const writeAttempts: Array<[string, string, unknown?]> = [
      ["POST", `/projects/${projectA.id}/connections`, { name: "Nope", type: "redis", config: { url: "redis://x" } }],
      ["PUT", `/connections/${connection.id}`, { name: "Nope" }],
      ["DELETE", `/connections/${connection.id}`, undefined],
      ["POST", `/connections/${connection.id}/test`, undefined],
    ];
    for (const [method, path, body] of writeAttempts) {
      const options: { method: string; token: Token; body?: unknown } = { method, token: viewer.token };
      if (body !== undefined) options.body = body;
      assert.equal((await call(app, path, options)).status, 403, `${method} ${path} must deny viewer`);
      options.token = developer.token;
      assert.equal((await call(app, path, options)).status, 403, `${method} ${path} must deny developer`);
    }
    assert.equal(
      (await call(app, variables, { method: "PUT", token: viewer.token, body: { key: "NOPE", value: "v" } })).status,
      403,
    );
    assert.equal((await call(app, `${variables}/SHARED_KEY`, { method: "DELETE", token: developer.token })).status, 403);

    // Admin may manage secrets; anonymous requests are always rejected.
    assert.equal(
      (await call(app, `/connections/${connection.id}`, {
        method: "PUT",
        token: admin.token,
        body: { name: "Admin renamed" },
      })).status,
      200,
    );
    assert.equal(
      (await call(app, variables, { method: "PUT", token: admin.token, body: { key: "ADMIN_KEY", value: "v" } })).status,
      200,
    );
    for (const path of [`/projects/${projectA.id}/connections`, variables]) {
      assert.equal((await call(app, path)).status, 401);
    }

    // A member of another workspace cannot read or mutate these resources.
    for (const [method, path, body] of [
      ["GET", `/projects/${projectA.id}/connections`, undefined],
      ["GET", `/connections/${connection.id}`, undefined],
      ["PUT", `/connections/${connection.id}`, { name: "Hijacked" }],
      ["POST", `/connections/${connection.id}/test`, undefined],
      ["DELETE", `/connections/${connection.id}`, undefined],
      ["GET", variables, undefined],
      ["PUT", variables, { key: "HACKED", value: "x" }],
    ] as Array<[string, string, unknown?]>) {
      const options: { method: string; token: Token; body?: unknown } = { method, token: outsider.token };
      if (body !== undefined) options.body = body;
      const response = await call(app, path, options);
      assert.equal(response.status, 403, `${method} ${path} must deny cross-workspace access`);
      assert.deepEqual(await response.json(), { error: "Insufficient permissions." });
    }

    // Nothing was changed by the denied attempts.
    assert.equal(
      (await json<ConnectionRecord>(await call(app, `/connections/${connection.id}`, { token: owner.token }))).name,
      "Admin renamed",
    );
    assert.equal((await call(app, `/projects/${projectB.id}/connections`, { token: owner.token })).status, 403);
  } finally {
    store.close();
  }
});

test("mask helper reveals neither content nor length", () => {
  assert.equal(SECRET_MASK, "••••••••");
  assert.equal(SECRET_MASK.length, 8);
  assert.equal(SECRET_MASK.includes("secret"), false);
});
