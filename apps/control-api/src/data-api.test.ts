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

test("relations can be expanded on list", async () => {
  const { store, workspace, project } = setup();
  try {
    const conn = store.listConnections(project.id)[0]!;
    const query = createDatabaseHandler(store, workspace.id);
    await query({ connectionId: conn.id, sql: 'CREATE TABLE IF NOT EXISTS "companies" ("id" INTEGER PRIMARY KEY, "name" TEXT)' });
    await query({ connectionId: conn.id, sql: 'CREATE TABLE IF NOT EXISTS "contacts_rel" ("id" INTEGER PRIMARY KEY, "name" TEXT, "company_id" INTEGER)' });
    await query({ connectionId: conn.id, sql: 'INSERT INTO "companies" ("name") VALUES (?)', params: ["Acme"] });
    await query({ connectionId: conn.id, sql: 'INSERT INTO "contacts_rel" ("name", "company_id") VALUES (?, ?)', params: ["Ada", 1] });
    const companySchema = store.createSchema({
      workspaceId: workspace.id, projectId: project.id, name: "companies", version: "1.0.0",
      schemaJson: { type: "object", properties: { id: { type: "integer", primaryKey: true }, name: { type: "string" } } },
    })!;
    const contactSchema = store.createSchema({
      workspaceId: workspace.id, projectId: project.id, name: "contacts_rel", version: "1.0.0",
      schemaJson: { type: "object", properties: {
        id: { type: "integer", primaryKey: true },
        name: { type: "string" },
        company_id: { type: "integer", relation: { schemaId: companySchema.id, field: "id" } },
      } },
    })!;
    const ctx = createDataContext(store, workspace.id, project.id, "user-1", ["viewer"], contactSchema.id)!;
    const rows = await listRecords(ctx, { expand: ["*"] }) as Array<Record<string, unknown>>;
    const detail = rows[0]?.company_id_detail as Array<Record<string, unknown>>;
    assert.equal(detail?.[0]?.name, "Acme");
  } finally {
    store.close();
  }
});

test("CRM template creates schemas, sample records and pages", async () => {
  const { store, workspace, project } = setup();
  try {
    const connection = store.listConnections(project.id)[0]!;
    const result = await (
      await import("./crm-template.ts")
    ).createCrmTemplate(store, workspace.id, project.id, createDatabaseHandler(store, workspace.id), connection.id);
    assert.ok(result.schemas.length >= 3);
    assert.deepEqual(result.pages, ["contacts", "new-contact", "deals"]);
    const deals = store.listSchemas(project.id).find((item) => item.name === "deals")!;
    const ctx = createDataContext(store, workspace.id, project.id, "user-1", ["viewer"], deals.id)!;
    const rows = await listRecords(ctx);
    assert.ok(rows.length >= 2);
  } finally {
    store.close();
  }
});

test("multi-level relations are joined in one SQL query", async () => {
  const { store, workspace, project } = setup();
  try {
    const conn = store.listConnections(project.id)[0]!;
    const query = createDatabaseHandler(store, workspace.id);
    await query({ connectionId: conn.id, sql: 'CREATE TABLE IF NOT EXISTS "companies_j" ("id" INTEGER PRIMARY KEY, "name" TEXT)' });
    await query({ connectionId: conn.id, sql: 'CREATE TABLE IF NOT EXISTS "contacts_j" ("id" INTEGER PRIMARY KEY, "name" TEXT, "company_id" INTEGER)' });
    await query({ connectionId: conn.id, sql: 'CREATE TABLE IF NOT EXISTS "deals_j" ("id" INTEGER PRIMARY KEY, "title" TEXT, "contact_id" INTEGER)' });
    await query({ connectionId: conn.id, sql: 'INSERT INTO "companies_j" ("name") VALUES (?)', params: ["Acme"] });
    await query({ connectionId: conn.id, sql: 'INSERT INTO "contacts_j" ("name", "company_id") VALUES (?, ?)', params: ["Ada", 1] });
    await query({ connectionId: conn.id, sql: 'INSERT INTO "deals_j" ("title", "contact_id") VALUES (?, ?)', params: ["Big deal", 1] });
    const companies = store.createSchema({ workspaceId: workspace.id, projectId: project.id, name: "companies_j", version: "1.0.0", schemaJson: { type: "object", properties: { id: { type: "integer", primaryKey: true }, name: { type: "string" } } } })!;
    const contacts = store.createSchema({ workspaceId: workspace.id, projectId: project.id, name: "contacts_j", version: "1.0.0", schemaJson: { type: "object", properties: { id: { type: "integer", primaryKey: true }, name: { type: "string" }, company_id: { type: "integer", relation: { schemaId: companies.id, field: "id" } } } } })!;
    const deals = store.createSchema({ workspaceId: workspace.id, projectId: project.id, name: "deals_j", version: "1.0.0", schemaJson: { type: "object", properties: { id: { type: "integer", primaryKey: true }, title: { type: "string" }, contact_id: { type: "integer", relation: { schemaId: contacts.id, field: "id" } } } } })!;
    let calls = 0;
    setQueryFactory((s, w) => {
      const base = createDatabaseHandler(s, w);
      return async (request) => { calls++; return base(request); };
    });
    const ctx = createDataContext(store, workspace.id, project.id, "user-1", ["viewer"], deals.id)!;
    const rows = await listRecords(ctx, { expand: ["contact_id.company_id"] }) as Array<Record<string, unknown>>;
    assert.equal(calls, 1);
    const contact = (rows[0]?.contact_id_detail as Array<Record<string, unknown>>)[0]!;
    const company = (contact.company_id_detail as Array<Record<string, unknown>>)[0]!;
    assert.equal(company.name, "Acme");
    setQueryFactory(createDatabaseHandler);
  } finally {
    store.close();
  }
});
