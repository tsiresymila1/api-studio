import { after, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { ApiDefinition, RuntimePlan } from "api-ir";
import { Store } from "./store.ts";

const root = mkdtempSync(join(tmpdir(), "control-plane-store-"));
after(() => rmSync(root, { recursive: true, force: true }));

let counter = 0;
function freshPath(): string {
  return join(root, `nested-${++counter}`, "db.sqlite");
}

function api(id: string): ApiDefinition {
  return {
    id,
    name: `API ${id}`,
    version: "1.0.0",
    basePath: "/",
    endpoints: [],
  };
}

function plan(version: string, greeting: string): RuntimePlan {
  return {
    id: `plan-demo-${version}`,
    apiId: "demo",
    endpointId: "hello",
    version,
    method: "POST",
    path: "/hello",
    steps: [
      { id: "trigger", type: "http-trigger", config: {}, next: "response" },
      { id: "response", type: "http-response", config: { bodyTemplate: greeting }, next: null },
    ],
    datasets: {},
  };
}

test("constructor creates the parent directory and tables; CRUD round-trips", () => {
  const path = freshPath();
  const store = new Store(path);
  assert.ok(existsSync(path));

  const definition = api("a1");
  assert.deepEqual(store.createApi(definition), definition);
  assert.deepEqual(store.getApi("a1"), definition);
  assert.deepEqual(store.listApis(), [definition]);

  const updated = { ...definition, name: "Renamed" };
  assert.deepEqual(store.updateApi("a1", updated), updated);
  assert.deepEqual(store.getApi("a1"), updated);

  assert.equal(store.updateApi("missing", updated), null);
  assert.equal(store.deleteApi("missing"), false);
  assert.equal(store.deleteApi("a1"), true);
  assert.equal(store.getApi("a1"), null);
  store.close();
});

test("createApi generates an id when absent and data survives reopening", () => {
  const path = freshPath();
  const first = new Store(path);
  const created = first.createApi({ ...api(""), name: "Generated" });
  assert.ok(created.id.length > 0);
  first.close();

  const second = new Store(path);
  assert.deepEqual(second.getApi(created.id), created);
  assert.equal(second.listApis().length, 1);
  second.close();
});

test("savePublished stores the active plan and immutable per-version snapshots", () => {
  const path = freshPath();
  const store = new Store(path);
  store.createApi(api("demo"));

  const first = plan("1.0.1", "first");
  const second = plan("1.0.2", "second");
  store.savePublished("demo", "1.0.1", first);
  assert.deepEqual(store.getPublishedPlan("demo"), first);
  assert.deepEqual(store.getPublishedPlan(first.id), first);

  store.savePublished("demo", "1.0.2", second);
  assert.deepEqual(store.getPublishedPlan("demo"), second);
  // The old version is still available and was not mutated by the new publish.
  assert.deepEqual(store.getPublishedPlan(first.id), first);
  assert.equal(store.getPublishedPlan("unknown"), null);
  store.close();
});

test("events keep only the public shape; plan snapshots are not listed", () => {
  const path = freshPath();
  const store = new Store(path);
  store.createApi(api("demo"));
  store.savePublished("demo", "1.0.1", plan("1.0.1", "hello"));

  const published = store.appendEvent({
    type: "published",
    apiId: "demo",
    payload: { version: "1.0.1", secret: "do-not-leak" },
  });
  const executed = store.appendEvent({
    type: "executed",
    apiId: "demo",
    status: 200,
    payload: { body: { password: "do-not-leak" } },
  });

  assert.equal(published.type, "published");
  assert.equal(executed.status, 200);
  assert.ok(published.id !== executed.id);
  assert.ok(published.at.length > 0);

  const events = store.listEvents();
  assert.equal(events.length, 2);
  assert.deepEqual(events[0], {
    id: published.id,
    type: "published",
    apiId: "demo",
    at: published.at,
  });
  assert.deepEqual(events[1], {
    id: executed.id,
    type: "executed",
    apiId: "demo",
    status: 200,
    at: executed.at,
  });
  assert.ok(!JSON.stringify(events).includes("do-not-leak"));
  store.close();
});

test("APIs are scoped to a workspace/project and ownership is mutable", () => {
  const store = new Store(freshPath());
  const created = store.createApi(api("a1"), {
    workspaceId: "ws-1",
    projectId: "p-1",
    ownerId: "u-1",
  });

  assert.deepEqual(store.getApiRecord("a1"), {
    definition: created,
    workspace_id: "ws-1",
    project_id: "p-1",
    owner_id: "u-1",
    updated_at: store.getApiRecord("a1")!.updated_at,
  });
  assert.deepEqual(store.listApisForWorkspace("ws-1"), [created]);
  assert.deepEqual(store.listApisForWorkspace("ws-2"), []);
  assert.deepEqual(store.getApiForWorkspace("ws-1", "a1"), created);
  assert.equal(store.getApiForWorkspace("ws-2", "a1"), null);

  assert.deepEqual(store.setApiOwner("a1", "u-2"), created);
  assert.equal(store.getApiRecord("a1")?.owner_id, "u-2");
  assert.equal(store.setApiOwner("missing", "u-2"), null);
  store.close();
});

test("environment resolution maps lifecycle aliases inside a project", () => {
  const store = new Store(freshPath());
  const project = store.createProject("ws-1", "Payments");
  assert.equal(store.resolveEnvironment(project.id)?.name, "dev");
  assert.equal(store.resolveEnvironment(project.id, "dev")?.name, "dev");
  assert.equal(store.resolveEnvironment(project.id, "development")?.name, "dev");
  assert.equal(store.resolveEnvironment(project.id, "staging")?.name, "staging");
  assert.equal(store.resolveEnvironment(project.id, "prod")?.name, "production");
  assert.equal(store.resolveEnvironment(project.id, "unknown"), null);
  store.close();
});

test("published versions are immutable and flags control runtime serving", () => {
  const store = new Store(freshPath());
  store.createApi(api("demo"));
  const first = plan("1.0.1", "first");
  const second = plan("1.0.2", "second");

  store.saveVersion({
    apiId: "demo",
    version: "1.0.1",
    environment: "development",
    plan: first,
  });
  store.saveVersion({
    apiId: "demo",
    version: "1.0.2",
    environment: "staging",
    plan: second,
  });
  assert.equal(store.getActiveVersion("demo", "development")?.version, "1.0.1");
  assert.equal(store.getActiveVersion("demo", "staging")?.version, "1.0.2");
  assert.deepEqual(store.getPublishedPlan("demo"), first);

  // Saving the same version/environment again never rewrites its snapshot.
  store.saveVersion({
    apiId: "demo",
    version: "1.0.2",
    environment: "staging",
    plan: first,
  });
  assert.deepEqual(store.getVersion("demo", "1.0.2", "staging")?.plan, second);

  store.saveVersion({
    apiId: "demo",
    version: "1.0.2",
    environment: "development",
    plan: second,
  });
  assert.deepEqual(store.listVersions("demo", "development").map((v) => v.version), [
    "1.0.1",
    "1.0.2",
  ]);
  assert.deepEqual(store.listVersions("demo", "development").map((v) => v.active), [false, true]);
  assert.deepEqual(store.getPublishedPlan(first.id), first);

  // Rollback reactivates a known-good snapshot without mutating its plan.
  assert.equal(store.activateVersion("demo", "1.0.1", "development")?.active, true);
  assert.equal(store.getActiveVersion("demo", "development")?.version, "1.0.1");
  assert.deepEqual(store.getPublishedPlan("demo"), first);

  assert.equal(store.deprecateVersion("demo", "1.0.1", "development")?.deprecated, true);
  assert.deepEqual(store.getPublishedPlan(first.id), first);

  assert.equal(store.retireVersion("demo", "1.0.1", "development")?.active, false);
  assert.equal(store.getActiveVersion("demo", "development"), null);
  assert.equal(store.getActiveVersion("demo", "staging")?.version, "1.0.2");
  assert.deepEqual(store.getPublishedPlan("demo"), second);
  assert.equal(store.getPublishedPlan(first.id), null);
  assert.ok(!store.listPlanDescriptors().some((descriptor) => descriptor.id === first.id));
  assert.equal(store.getVersion("demo", "9.9.9", "development"), null);
  assert.equal(store.activateVersion("demo", "9.9.9", "development"), null);
  store.close();
});

test("legacy API rows gain ownership columns and keep their definition", () => {
  const path = freshPath();
  mkdirSync(dirname(path), { recursive: true });
  const legacy = new DatabaseSync(path);
  legacy.exec(`
    CREATE TABLE apis (
      id TEXT PRIMARY KEY, definition TEXT NOT NULL, compiled TEXT,
      published_version TEXT, updated_at TEXT
    );
    CREATE TABLE workspaces (
      id TEXT PRIMARY KEY, name TEXT, owner_id TEXT, created_at TEXT
    );
    CREATE TABLE projects (
      id TEXT PRIMARY KEY, workspace_id TEXT, name TEXT, description TEXT,
      created_at TEXT
    );
  `);
  const definition = api("legacy");
  legacy
    .prepare(
      `INSERT INTO apis (id, definition, compiled, published_version, updated_at)
       VALUES (?, ?, NULL, NULL, ?)`,
    )
    .run(definition.id, JSON.stringify(definition), new Date().toISOString());
  legacy
    .prepare("INSERT INTO workspaces (id, name, owner_id, created_at) VALUES (?, ?, ?, ?)")
    .run("ws-legacy", "Legacy", "u-legacy", new Date().toISOString());
  legacy
    .prepare(
      `INSERT INTO projects (id, workspace_id, name, description, created_at)
       VALUES (?, ?, ?, NULL, ?)`,
    )
    .run("p-legacy", "ws-legacy", "Legacy", new Date().toISOString());
  legacy.close();

  const store = new Store(path);
  assert.deepEqual(store.getApi("legacy"), definition);
  const record = store.getApiRecord("legacy")!;
  assert.equal(record.workspace_id, "ws-legacy");
  assert.equal(record.project_id, "p-legacy");
  assert.equal(record.owner_id, "u-legacy");
  assert.deepEqual(store.listApisForWorkspace("ws-legacy"), [definition]);
  store.close();
});
