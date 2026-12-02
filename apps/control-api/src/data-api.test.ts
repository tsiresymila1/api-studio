import { after, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "./store.ts";
import {
  createDataContext,
  setQueryFactory,
  listRecords,
  createRecord,
  getRecord,
  updateRecord,
  deleteRecord,
  validateRecord,
} from "./data-api.ts";
import { createDatabaseHandler } from "./database.ts";
import { createCodeExecutor } from "./code-executor.ts";

const dir = mkdtempSync(join(tmpdir(), "api-studio-data-"));
after(() => rmSync(dir, { recursive: true, force: true }));
setQueryFactory(createDatabaseHandler);

function setup() {
  const store = new Store(join(dir, `db-${Math.random()}.sqlite`));
  const workspace = store.createWorkspace("Acme", "user-1");
  const project = store.createProject(workspace.id, "CRM");
  const connection = store.createConnection({
    workspaceId: workspace.id,
    projectId: project.id,
    type: "database",
    name: "Local",
    config: { driver: "sqlite", url: join(dir, `data-${Math.random()}.sqlite`) },
  });
  const schema = store.createSchema({
    workspaceId: workspace.id,
    projectId: project.id,
    name: "contacts",
    version: "1.0.0",
    schemaJson: {
      type: "object",
      required: ["name"],
      properties: {
        id: { type: "integer", primaryKey: true },
        name: { type: "string" },
        email: { type: "string" },
      },
    },
  })!;
  // Materialise the table for the test schema.
  return { store, workspace, project, connection, schema };
}

test("generated CRUD creates, lists, updates and deletes records", async () => {
  const { store, workspace, project, schema } = setup();
  try {
    await createDatabaseHandler(store, workspace.id)({
      connectionId: store.listConnections(project.id)[0]!.id,
      sql: 'CREATE TABLE IF NOT EXISTS "contacts" ("id" INTEGER PRIMARY KEY, "name" TEXT, "email" TEXT)',
    });
    const ctx = createDataContext(store, workspace.id, project.id, "user-1", ["developer"], schema.id)!;
    assert.ok(ctx);
    const created = await createRecord(ctx, { name: "Ada", email: "ada@example.com" }) as Record<string, unknown>;
    assert.equal(created.name, "Ada");
    assert.equal((await listRecords(ctx)).length, 1);
    assert.equal((await listRecords(ctx, { q: "Ada" })).length, 1);
    const id = String(created.id);
    assert.equal(((await getRecord(ctx, id)) as Record<string, unknown>).name, "Ada");
    const updated = await updateRecord(ctx, id, { name: "Grace" }) as Record<string, unknown>;
    assert.equal(updated.name, "Grace");
    assert.equal(await deleteRecord(ctx, id), true);
    assert.equal((await listRecords(ctx)).length, 0);
  } finally {
    store.close();
  }
});

test("record validation reports required fields", () => {
  const { store, workspace, project, schema } = setup();
  try {
    const ctx = createDataContext(store, workspace.id, project.id, "user-1", ["developer"], schema.id)!;
    const issues = validateRecord(ctx, { email: "x@example.com" });
    assert.ok(issues.some((issue) => issue.field === "name" && issue.code === "required"));
  } finally {
    store.close();
  }
});

test("code executor runs a bounded transformation", async () => {
  const execute = createCodeExecutor();
  const result = await execute({ source: "return { greeting: 'Hello ' + body.name }", timeoutMs: 50, input: { body: { name: "Ada" } } });
  assert.deepEqual(result.output, { greeting: "Hello Ada" });
  await assert.rejects(() => execute({ source: "while (true) {}", timeoutMs: 5, input: {} }));
});
