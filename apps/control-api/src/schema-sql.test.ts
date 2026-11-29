import { test } from "node:test";
import assert from "node:assert/strict";
import { alterTableStatements, createTableStatement } from "./schema-sql.ts";

const schema = {
  type: "object",
  properties: {
    id: { type: "integer", primaryKey: true },
    name: { type: "string" },
    active: { type: "boolean" },
    meta: { type: "object" },
  },
  required: ["name"],
};

test("createTableStatement generates portable SQLite DDL", () => {
  const sql = createTableStatement("Users", schema, "sqlite");
  assert.match(sql, /CREATE TABLE IF NOT EXISTS "Users"/);
  assert.match(sql, /"id" INTEGER PRIMARY KEY NOT NULL/);
  assert.match(sql, /"name" TEXT NOT NULL/);
  assert.match(sql, /"active" INTEGER/);
  assert.match(sql, /"meta" TEXT/);
});

test("createTableStatement uses native types on Postgres and MySQL", () => {
  const postgres = createTableStatement("users", schema, "postgres");
  assert.match(postgres, /"name" VARCHAR\(255\) NOT NULL/);
  assert.match(postgres, /"active" BOOLEAN/);
  assert.match(postgres, /"meta" JSONB/);
  const mysql = createTableStatement("users", schema, "mysql");
  assert.match(mysql, /`users`/);
  assert.match(mysql, /`active` INTEGER/);
  assert.match(mysql, /`meta` JSON/);
});

test("createTableStatement rejects invalid schemas and identifiers", () => {
  assert.throws(() => createTableStatement("users", {}, "sqlite"), /properties/);
  assert.throws(
    () => createTableStatement("bad-name", schema, "sqlite"),
    /Invalid SQL identifier/,
  );
});

test("alterTableStatements only adds missing columns", () => {
  const statements = alterTableStatements("users", schema, "sqlite", ["id", "name"]);
  assert.deepEqual(statements, [
    'ALTER TABLE "users" ADD COLUMN "active" INTEGER',
    'ALTER TABLE "users" ADD COLUMN "meta" TEXT',
  ]);
  assert.deepEqual(alterTableStatements("users", schema, "postgres", ["id", "name", "active", "meta"]), []);
});
