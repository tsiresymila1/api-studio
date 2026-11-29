import { DatabaseSync } from "node:sqlite";
import pg from "pg";
import mysql from "mysql2/promise";
import type { DatabaseQueryHandler } from "api-ir";
import type { Store } from "./store.ts";

/**
 * Executes database-query nodes against a connection declared in the control
 * plane. Only the server sees the decrypted URL; only bound parameters are
 * accepted, and multiple statements are rejected.
 */
export function createDatabaseHandler(store: Store, workspaceId: string | null): DatabaseQueryHandler {
  return async ({ connectionId, sql, params = [] }) => {
    const connection = workspaceId
      ? store.getConnectionForWorkspace(workspaceId, connectionId)
      : store.getConnection(connectionId);
    if (!connection || connection.type !== "database") {
      throw new Error("Database connection not found.");
    }
    const driver = connection.config.driver;
    if (driver !== "sqlite" && driver !== "postgres" && driver !== "mysql") {
      throw new Error("Unsupported database driver.");
    }
    const statements = sql.split(";").filter((part) => part.trim() !== "");
    if (statements.length !== 1) {
      throw new Error("Only one SQL statement is allowed per database-query node.");
    }
    const url = typeof connection.config.url === "string" ? connection.config.url : "";
    const statement = statements[0]!;
    if (driver === "postgres" || driver === "mysql") {
      const expected = driver === "postgres" ? ["postgres:", "postgresql:"] : ["mysql:"];
      let parsed: URL;
      try {
        parsed = new URL(url);
      } catch {
        throw new Error("Invalid database URL.");
      }
      if (!expected.includes(parsed.protocol)) {
        throw new Error(`A ${driver} connection requires a ${expected[0]}// URL.`);
      }
      const bindings = params.map((parameter) =>
        parameter !== null && typeof parameter === "object" ? JSON.stringify(parameter) : parameter,
      );
      if (driver === "postgres") {
        const client = new pg.Client({ connectionString: url, connectionTimeoutMillis: 5000 });
        await client.connect();
        try {
          const result = await client.query(statement, bindings);
          return { rows: result.rows, changes: result.rowCount ?? 0 };
        } finally {
          await client.end();
        }
      }
      const connection = await mysql.createConnection({ uri: url, connectTimeout: 5000 });
      try {
        const [rows, fields] = await connection.execute(statement, bindings);
        const info = Array.isArray(fields) ? fields[0] : fields;
        return {
          rows: Array.isArray(rows) ? rows : [],
          changes: typeof info?.affectedRows === "number" ? info.affectedRows : 0,
          ...(typeof info?.insertId === "number" ? { lastInsertRowid: info.insertId } : {}),
        };
      } finally {
        await connection.end();
      }
    }
    const file = url.replace(/^file:/, "");
    if (!file || file === ":memory:") {
      throw new Error("The database connection has no executable file path.");
    }
    const database = new DatabaseSync(file);
    try {
      const statement = database.prepare(statements[0]!);
      const bindings = params.map((parameter) =>
        parameter !== null && typeof parameter === "object"
          ? JSON.stringify(parameter)
          : parameter,
      );
      if (/^\s*(select|with|pragma)\b/i.test(statements[0]!)) {
        return { rows: statement.all(...bindings) as unknown[] };
      }
      const info = statement.run(...bindings);
      return {
        rows: [],
        changes: Number(info.changes),
        lastInsertRowid: info.lastInsertRowid,
      };
    } finally {
      database.close();
    }
  };
}

