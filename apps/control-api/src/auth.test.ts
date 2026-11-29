import { after, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "./app.ts";
import { demoDefinition } from "./demo.ts";
import { hashSecret, Store, verifyPassword } from "./store.ts";

const root = mkdtempSync(join(tmpdir(), "control-plane-auth-"));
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
type Environment = {
  id: string;
  project_id: string;
  name: string;
  config: Record<string, unknown>;
};
type KeyRecord = {
  id: string;
  project_id: string;
  workspace_id: string;
  name: string;
  prefix: string;
  revoked: boolean;
  created_at: string;
  key?: string;
};
type AuditEntry = {
  id: string;
  workspace_id: string;
  actor_id: string;
  action: string;
  target: string;
  at: string;
};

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

/** Reads the body only on failure, so successful responses stay consumable. */
async function expectStatus(response: Response, expected: number): Promise<void> {
  if (response.status !== expected) {
    assert.fail(`expected HTTP ${expected}, got ${response.status}: ${await response.text()}`);
  }
}

async function register(
  app: App,
  email: string,
  password = "password123",
  name?: string,
): Promise<{ token: Token; user: { id: string; email: string; name: string | null } }> {
  const response = await call(app, "/auth/register", {
    method: "POST",
    body: { email, password, ...(name === undefined ? {} : { name }) },
  });
  await expectStatus(response, 201);
  return json(response);
}

async function workspace(app: App, token: Token, name: string): Promise<Workspace> {
  const response = await call(app, "/workspaces", {
    method: "POST",
    token,
    body: { name },
  });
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

async function invite(
  app: App,
  token: Token,
  workspaceId: string,
  email: string,
  role: string,
): Promise<Response> {
  return call(app, `/workspaces/${workspaceId}/members`, {
    method: "POST",
    token,
    body: { email, role },
  });
}

test("register, login, logout and bearer-token authentication", async () => {
  const { store, app } = setup();
  try {
    const registered = await register(app, "owner@example.com", "password123", "Ada");
    assert.equal(registered.user.email, "owner@example.com");
    assert.equal(registered.user.name, "Ada");
    assert.ok(registered.token.length > 20);
    assert.ok(!JSON.stringify(registered).includes("password123"));

    const duplicate = await call(app, "/auth/register", {
      method: "POST",
      body: { email: "OWNER@example.com", password: "password123" },
    });
    assert.equal(duplicate.status, 409);

    const badPassword = await call(app, "/auth/login", {
      method: "POST",
      body: { email: "owner@example.com", password: "wrong-password" },
    });
    assert.equal(badPassword.status, 401);
    assert.deepEqual(await badPassword.json(), { error: "Invalid credentials." });

    const loggedIn = await call(app, "/auth/login", {
      method: "POST",
      body: { email: "owner@example.com", password: "password123" },
    });
    assert.equal(loggedIn.status, 200);
    const { token } = await json<{ token: Token }>(loggedIn);
    assert.ok(token.length > 20);

    const anonymous = await call(app, "/workspaces");
    assert.equal(anonymous.status, 401);
    assert.deepEqual(await anonymous.json(), { error: "Authentication required." });

    const forged = await call(app, "/workspaces", { token: "not-a-real-token" });
    assert.equal(forged.status, 401);
    assert.deepEqual(await forged.json(), { error: "Invalid or expired token." });

    const authed = await call(app, "/workspaces", { token });
    assert.equal(authed.status, 200);
    assert.deepEqual(await authed.json(), []);

    // Secrets are hashed at rest in the store, never stored verbatim.
    const userRow = store.db
      .prepare("SELECT password_hash FROM users WHERE email = ?")
      .get("owner@example.com") as { password_hash: string };
    assert.ok(!userRow.password_hash.includes("password123"));
    assert.ok(verifyPassword("password123", userRow.password_hash));
    const sessionRow = store.db
      .prepare("SELECT token_hash FROM sessions WHERE token_hash = ?")
      .get(hashSecret(token)) as { token_hash: string } | undefined;
    assert.ok(sessionRow);
    assert.notEqual(sessionRow!.token_hash, token);

    const logout = await call(app, "/auth/logout", { method: "POST", token });
    assert.equal(logout.status, 200);
    const afterLogout = await call(app, "/workspaces", { token });
    assert.equal(afterLogout.status, 401);
  } finally {
    store.close();
  }
});

test("workspace and project CRUD, default environments and role enforcement", async () => {
  const { store, app } = setup();
  try {
    const owner = await register(app, "owner@example.com");
    const viewer = await register(app, "viewer@example.com");
    const developer = await register(app, "developer@example.com");
    const consumer = await register(app, "consumer@example.com");
    const ws = await workspace(app, owner.token, "Acme");

    assert.equal((await invite(app, owner.token, ws.id, "viewer@example.com", "viewer")).status, 201);
    assert.equal((await invite(app, owner.token, ws.id, "developer@example.com", "developer")).status, 201);
    assert.equal((await invite(app, owner.token, ws.id, "consumer@example.com", "consumer")).status, 201);

    // Viewer can read the workspace but cannot create a project or invite members.
    assert.equal((await call(app, `/workspaces/${ws.id}`, { token: viewer.token })).status, 200);
    const viewerProject = await call(app, `/workspaces/${ws.id}/projects`, {
      method: "POST",
      token: viewer.token,
      body: { name: "Viewer project" },
    });
    assert.equal(viewerProject.status, 403);
    assert.deepEqual(await viewerProject.json(), { error: "Insufficient permissions." });
    assert.equal((await invite(app, viewer.token, ws.id, "x@example.com", "admin")).status, 403);

    // Consumer only reads docs, not workspace/project data.
    assert.equal((await call(app, `/workspaces/${ws.id}/projects`, { token: consumer.token })).status, 403);

    const created = await project(app, owner.token, ws.id, "Payments");
    assert.equal(created.workspace_id, ws.id);
    assert.deepEqual(await json<Project[]>(await call(app, `/workspaces/${ws.id}/projects`, {
      token: owner.token,
    })), [created]);

    // Three default environments with empty config.
    const environments = await json<Environment[]>(await call(
      app,
      `/projects/${created.id}/environments`,
      { token: owner.token },
    ));
    assert.deepEqual(environments.map((entry) => entry.name), ["dev", "staging", "production"]);
    assert.deepEqual(environments.map((entry) => entry.config), [{}, {}, {}]);

    const updatedEnvironment = await call(app, `/environments/${environments[0].id}`, {
      method: "PUT",
      token: owner.token,
      body: { config: { baseUrl: "https://dev.example.test" } },
    });
    assert.equal(updatedEnvironment.status, 200);
    assert.deepEqual((await json<Environment>(updatedEnvironment)).config, {
      baseUrl: "https://dev.example.test",
    });
    const reread = await json<Environment[]>(await call(
      app,
      `/projects/${created.id}/environments`,
      { token: owner.token },
    ));
    assert.deepEqual(reread[0].config, { baseUrl: "https://dev.example.test" });

    // Project updates respect roles; developers may also create projects.
    assert.equal((await call(app, `/projects/${created.id}`, {
      method: "PUT",
      token: viewer.token,
      body: { name: "Nope" },
    })).status, 403);
    const renamed = await call(app, `/projects/${created.id}`, {
      method: "PUT",
      token: owner.token,
      body: { name: "Payments v2" },
    });
    assert.equal(renamed.status, 200);
    assert.equal((await json<Project>(renamed)).name, "Payments v2");

    const developerProject = await call(app, `/workspaces/${ws.id}/projects`, {
      method: "POST",
      token: developer.token,
      body: { name: "Developer project" },
    });
    assert.equal(developerProject.status, 201);
    assert.equal((await call(app, `/projects/${created.id}`, { method: "DELETE", token: viewer.token })).status, 403);
    assert.equal((await call(app, `/projects/${created.id}`, { method: "DELETE", token: owner.token })).status, 204);
    assert.equal(store.getProject(created.id), null);
  } finally {
    store.close();
  }
});

test("cross-workspace access is forbidden for project and API lookups", async () => {
  const { store, app } = setup();
  try {
    const ownerA = await register(app, "a@example.com");
    const ownerB = await register(app, "b@example.com");
    const wsA = await workspace(app, ownerA.token, "Workspace A");
    const wsB = await workspace(app, ownerB.token, "Workspace B");
    const projectA = await project(app, ownerA.token, wsA.id, "Project A");
    const projectB = await project(app, ownerB.token, wsB.id, "Project B");

    // Workspace B's owner cannot observe workspace A at all.
    assert.equal((await call(app, `/workspaces/${wsA.id}`, { token: ownerB.token })).status, 403);
    assert.equal((await call(app, `/workspaces/${wsA.id}/members`, { token: ownerB.token })).status, 403);
    const projects = await call(app, `/workspaces/${wsA.id}/projects`, { token: ownerB.token });
    assert.equal(projects.status, 403);
    assert.deepEqual(await projects.json(), { error: "Insufficient permissions." });

    assert.equal((await call(app, `/projects/${projectA.id}`, { token: ownerB.token })).status, 403);
    assert.equal((await call(app, `/projects/${projectA.id}`, {
      method: "PUT",
      token: ownerB.token,
      body: { name: "Hijacked" },
    })).status, 403);
    assert.equal((await call(app, `/projects/${projectA.id}/environments`, { token: ownerB.token })).status, 403);
    assert.equal((await call(app, `/projects/${projectA.id}/api-keys`, { token: ownerB.token })).status, 403);
    assert.equal((await call(app, `/workspaces/${wsA.id}/audit`, { token: ownerB.token })).status, 403);

    // Owners still see their own data; nothing was mutated by the attempts.
    assert.equal((await call(app, `/projects/${projectA.id}`, { token: ownerA.token })).status, 200);
    assert.equal((await json<Project>(await call(app, `/projects/${projectA.id}`, {
      token: ownerA.token,
    }))).name, "Project A");
    assert.equal((await call(app, `/projects/${projectB.id}`, { token: ownerB.token })).status, 200);
  } finally {
    store.close();
  }
});

test("API keys are hashed at rest, shown once, revocable and rotatable", async () => {
  const { store, app } = setup();
  try {
    const owner = await register(app, "owner@example.com");
    const viewer = await register(app, "viewer@example.com");
    const ws = await workspace(app, owner.token, "Acme");
    const createdProject = await project(app, owner.token, ws.id, "Payments");
    assert.equal((await invite(app, owner.token, ws.id, "viewer@example.com", "viewer")).status, 201);

    const viewerAttempt = await call(app, `/projects/${createdProject.id}/api-keys`, {
      method: "POST",
      token: viewer.token,
      body: { name: "viewer-key" },
    });
    assert.equal(viewerAttempt.status, 403);

    const createdResponse = await call(app, `/projects/${createdProject.id}/api-keys`, {
      method: "POST",
      token: owner.token,
      body: { name: "ci" },
    });
    await expectStatus(createdResponse, 201);
    const created = await json<KeyRecord>(createdResponse);
    assert.ok(created.key);
    assert.ok(created.key.startsWith(`${created.prefix}.`));
    assert.equal((created as Record<string, unknown>).key_hash, undefined);
    const originalKey = created.key!;

    const listed = await json<KeyRecord[]>(await call(
      app,
      `/projects/${createdProject.id}/api-keys`,
      { token: owner.token },
    ));
    assert.equal(listed.length, 1);
    assert.equal(listed[0].id, created.id);
    assert.equal(listed[0].revoked, false);
    assert.equal(listed[0].key, undefined);
    assert.equal((listed[0] as Record<string, unknown>).key_hash, undefined);
    assert.ok(!JSON.stringify(listed).includes(originalKey));

    const keyRow = store.db
      .prepare("SELECT key_hash FROM api_keys WHERE id = ?")
      .get(created.id) as { key_hash: string };
    assert.equal(keyRow.key_hash, hashSecret(originalKey));
    assert.notEqual(keyRow.key_hash, originalKey);

    const revoked = await call(app, `/api-keys/${created.id}/revoke`, {
      method: "POST",
      token: owner.token,
    });
    assert.equal(revoked.status, 200);
    assert.equal((await json<KeyRecord>(revoked)).revoked, true);
    assert.equal((await json<KeyRecord[]>(await call(app, `/projects/${createdProject.id}/api-keys`, {
      token: owner.token,
    })))[0].revoked, true);

    const rotatedResponse = await call(app, `/api-keys/${created.id}/rotate`, {
      method: "POST",
      token: owner.token,
    });
    assert.equal(rotatedResponse.status, 200);
    const rotated = await json<KeyRecord>(rotatedResponse);
    assert.ok(rotated.key);
    assert.notEqual(rotated.key, originalKey);
    assert.equal(rotated.revoked, false);
    const newKey = rotated.key!;
    const rotatedRow = store.db
      .prepare("SELECT key_hash FROM api_keys WHERE id = ?")
      .get(created.id) as { key_hash: string };
    assert.equal(rotatedRow.key_hash, hashSecret(newKey));
    assert.notEqual(rotatedRow.key_hash, hashSecret(originalKey));

    const afterRotation = await json<KeyRecord[]>(await call(app, `/projects/${createdProject.id}/api-keys`, {
      token: owner.token,
    }));
    assert.ok(!JSON.stringify(afterRotation).includes(newKey));
    assert.ok(!JSON.stringify(afterRotation).includes(originalKey));

    assert.equal((await call(app, `/api-keys/${created.id}/revoke`, {
      method: "POST",
      token: viewer.token,
    })).status, 403);
    assert.equal((await call(app, `/api-keys/${created.id}/rotate`, {
      method: "POST",
      token: viewer.token,
    })).status, 403);
  } finally {
    store.close();
  }
});

test("audit log records member changes, key lifecycle and authenticated publish", async () => {
  const { store, app } = setup();
  try {
    const owner = await register(app, "owner@example.com");
    const admin = await register(app, "admin@example.com");
    const viewer = await register(app, "viewer@example.com");
    const outsider = await register(app, "outsider@example.com");
    const ws = await workspace(app, owner.token, "Acme");
    const createdProject = await project(app, owner.token, ws.id, "Payments");

    assert.equal((await invite(app, owner.token, ws.id, "admin@example.com", "admin")).status, 201);
    assert.equal((await invite(app, owner.token, ws.id, "viewer@example.com", "viewer")).status, 201);
    await workspace(app, outsider.token, "Other");

    const keyResponse = await call(app, `/projects/${createdProject.id}/api-keys`, {
      method: "POST",
      token: owner.token,
      body: { name: "ci" },
    });
    const key = await json<KeyRecord>(keyResponse);
    await call(app, `/api-keys/${key.id}/revoke`, { method: "POST", token: owner.token });
    await call(app, `/api-keys/${key.id}/rotate`, { method: "POST", token: owner.token });

    const apiResponse = await call(app, "/apis", {
      method: "POST",
      token: owner.token,
      body: { ...demoDefinition, workspaceId: ws.id, projectId: createdProject.id },
    });
    assert.equal(apiResponse.status, 201);

    // Viewer is a member but may not publish.
    assert.equal((await call(app, "/apis/demo/publish", {
      method: "POST",
      token: viewer.token,
      body: { workspaceId: ws.id },
    })).status, 403);
    // An outsider is not a member of this workspace either.
    assert.equal((await call(app, "/apis/demo/publish", {
      method: "POST",
      token: outsider.token,
      body: { workspaceId: ws.id },
    })).status, 403);

    // Admin may publish and it is recorded in the workspace audit log.
    const published = await call(app, "/apis/demo/publish", {
      method: "POST",
      token: admin.token,
      body: { workspaceId: ws.id },
    });
    await expectStatus(published, 200);

    const auditResponse = await call(app, `/workspaces/${ws.id}/audit`, { token: owner.token });
    assert.equal(auditResponse.status, 200);
    const entries = await json<AuditEntry[]>(auditResponse);
    const actions = entries.map((entry) => entry.action);
    assert.ok(actions.includes("workspace.member.added"));
    assert.ok(actions.includes("api-key.created"));
    assert.ok(actions.includes("api-key.revoked"));
    assert.ok(actions.includes("api-key.rotated"));
    assert.ok(actions.includes("api.published"));
    const publication = entries.find((entry) => entry.action === "api.published")!;
    assert.equal(publication.actor_id, (await json<{ user: { id: string } }>(await call(app, "/auth/login", {
      method: "POST",
      body: { email: "admin@example.com", password: "password123" },
    }))).user.id);
    assert.equal(publication.target, "api:demo");
    assert.ok(!JSON.stringify(entries).includes(key.key!));
    assert.equal((await call(app, `/workspaces/${ws.id}/audit`, { token: viewer.token })).status, 403);
  } finally {
    store.close();
  }
});
