import type { DatabaseQueryHandler } from "api-ir";
import { quote, type DatabaseDriver } from "./schema-sql.ts";
import type { Store } from "./store.ts";

type SchemaSpec = {
  name: string;
  schemaJson: Record<string, unknown>;
  rows: Record<string, unknown>[];
};

const SCHEMAS: SchemaSpec[] = [
  {
    name: "companies",
    schemaJson: {
      type: "object",
      required: ["name"],
      properties: {
        id: { type: "integer", primaryKey: true, title: "ID" },
        name: { type: "string", title: "Company" },
        industry: { type: "string", title: "Industry" },
      },
    },
    rows: [
      { name: "Acme", industry: "Software" },
      { name: "Globex", industry: "Manufacturing" },
    ],
  },
  {
    name: "contacts",
    schemaJson: {
      type: "object",
      required: ["name"],
      properties: {
        id: { type: "integer", primaryKey: true, title: "ID" },
        name: { type: "string", title: "Name" },
        email: { type: "string", title: "Email" },
        company_id: { type: "integer", title: "Company", relation: { name: "companies", field: "id" } },
      },
    },
    rows: [
      { name: "Ada Lovelace", email: "ada@acme.test", company_id: 1 },
      { name: "Grace Hopper", email: "grace@globex.test", company_id: 2 },
    ],
  },
  {
    name: "deals",
    schemaJson: {
      type: "object",
      required: ["title"],
      properties: {
        id: { type: "integer", primaryKey: true, title: "ID" },
        title: { type: "string", title: "Deal" },
        amount: { type: "number", title: "Amount" },
        stage: { type: "string", title: "Stage", enum: ["new", "won", "lost"] },
        contact_id: { type: "integer", title: "Contact", relation: { name: "contacts", field: "id" } },
      },
    },
    rows: [
      { title: "Enterprise license", amount: 12000, stage: "new", contact_id: 1 },
      { title: "Support renewal", amount: 4500, stage: "won", contact_id: 2 },
    ],
  },
  {
    name: "activities",
    schemaJson: {
      type: "object",
      required: ["note"],
      properties: {
        id: { type: "integer", primaryKey: true, title: "ID" },
        note: { type: "string", title: "Note" },
        contact_id: { type: "integer", title: "Contact", relation: { name: "contacts", field: "id" } },
      },
    },
    rows: [
      { note: "Intro call", contact_id: 1 },
      { note: "Sent proposal", contact_id: 2 },
    ],
  },
];

export async function createCrmTemplate(
  store: Store,
  workspaceId: string,
  projectId: string,
  query: DatabaseQueryHandler,
  connectionId: string,
  driver: DatabaseDriver = "sqlite",
): Promise<{ schemas: string[]; pages: string[] }> {
  const createdSchemas: string[] = [];
  for (const spec of SCHEMAS) {
    let schema = store.listSchemas(projectId).find((item) => item.name === spec.name);
    if (!schema) {
      schema = store.createSchema({
        workspaceId,
        projectId,
        name: spec.name,
        version: "1.0.0",
        schemaJson: spec.schemaJson,
      }) ?? null;
    }
    if (!schema) continue;
    createdSchemas.push(schema.id);
    const columns = Object.entries(spec.schemaJson.properties as Record<string, Record<string, unknown>>);
    const ddl = `CREATE TABLE IF NOT EXISTS ${quote(spec.name, driver)} (${columns
      .map(([key, value]) => `${quote(key, driver)} ${value.type === "number" ? "REAL" : value.type === "integer" ? "INTEGER" : "TEXT"}${value.primaryKey ? " PRIMARY KEY" : ""}`)
      .join(", ")})`;
    await query({ connectionId, sql: ddl });
    const count = await query({ connectionId, sql: `SELECT COUNT(*) AS total FROM ${quote(spec.name, driver)}` });
    if (!count.rows.length || Number((count.rows[0] as { total?: number }).total ?? 0) === 0) {
      for (const row of spec.rows) {
        const fields = Object.keys(row);
        await query({
          connectionId,
          sql: `INSERT INTO ${quote(spec.name, driver)} (${fields.map((field) => quote(field, "sqlite")).join(", ")}) VALUES (${fields.map(() => "?").join(", ")})`,
          params: fields.map((field) => row[field]),
        });
      }
    }
  }
  const pages = [
    { name: "Contacts", slug: "contacts", schemaName: "contacts", type: "list" },
    { name: "New contact", slug: "new-contact", schemaName: "contacts", type: "form" },
    { name: "Deals", slug: "deals", schemaName: "deals", type: "list" },
  ];
  for (const page of pages) {
    if (store.listPages(projectId).some((item) => item.slug === page.slug)) continue;
    const schema = store.listSchemas(projectId).find((item) => item.name === page.schemaName);
    store.createPage({
      workspaceId,
      projectId,
      slug: page.slug,
      name: page.name,
      schemaId: schema?.id ?? null,
      type: page.type,
    });
  }
  return { schemas: createdSchemas, pages: pages.map((item) => item.slug) };
}
