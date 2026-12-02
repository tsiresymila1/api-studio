import { existsSync, statSync } from "node:fs";
import { connect } from "node:net";
import { DatabaseSync } from "node:sqlite";
import { dirname } from "node:path";
import { mkdirSync } from "node:fs";
import pg from "pg";
import mysql from "mysql2/promise";
import { fileURLToPath } from "node:url";
import { maskSecret, redactUrl } from "./crypto.ts";

/** Connection types supported by the control plane and the workflow nodes. */
export const CONNECTION_TYPES = ["http", "oauth2", "database", "redis", "rabbitmq"] as const;
export type ConnectionType = (typeof CONNECTION_TYPES)[number];

export function isConnectionType(value: unknown): value is ConnectionType {
  return typeof value === "string" && (CONNECTION_TYPES as readonly string[]).includes(value);
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Environment variable keys: uppercase letters, digits and underscores only. */
export const VARIABLE_KEY_PATTERN = /^[A-Z0-9_]+$/;

export function validateVariableKey(value: unknown): string | null {
  if (typeof value !== "string" || value.trim() === "") return "Key is required.";
  if (value.length > 128) return "Key must be at most 128 characters.";
  if (!VARIABLE_KEY_PATTERN.test(value)) {
    return "Key may contain only uppercase letters, digits and underscores.";
  }
  return null;
}

export interface ConfigIssue {
  field: string;
  message: string;
}

function isUrl(value: unknown): value is string {
  if (typeof value !== "string" || value.trim() === "") return false;
  try {
    const parsed = new URL(value);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "";
}

/**
 * Validates only the fields required by each connection shape. All errors are
 * generic: no value (secret or otherwise) is ever echoed back in a message.
 */
export function validateConnection(
  type: ConnectionType,
  config: unknown,
): ConfigIssue[] {
  const issues: ConfigIssue[] = [];
  if (!isRecord(config)) return [{ field: "config", message: "config must be an object." }];
  const requireString = (field: string): void => {
    if (!isNonEmptyString(config[field])) {
      issues.push({ field: `config.${field}`, message: `${field} must be a non-empty string.` });
    }
  };

  switch (type) {
    case "http":
      if (!isUrl(config.baseUrl)) {
        issues.push({
          field: "config.baseUrl",
          message: "baseUrl must be an absolute http(s) URL.",
        });
      }
      if (config.headers !== undefined) {
        if (!isRecord(config.headers)) {
          issues.push({ field: "config.headers", message: "headers must be an object." });
        } else if (
          Object.values(config.headers).some((value) => typeof value !== "string")
        ) {
          issues.push({
            field: "config.headers",
            message: "Every header value must be a string.",
          });
        }
      }
      if (config.token !== undefined && typeof config.token !== "string") {
        issues.push({ field: "config.token", message: "token must be a string." });
      }
      break;
    case "oauth2":
      if (!isUrl(config.tokenUrl)) {
        issues.push({
          field: "config.tokenUrl",
          message: "tokenUrl must be an absolute http(s) URL.",
        });
      }
      requireString("clientId");
      requireString("clientSecret");
      requireString("grantType");
      if (config.scope !== undefined && typeof config.scope !== "string") {
        issues.push({ field: "config.scope", message: "scope must be a string." });
      }
      break;
    case "database":
      if (config.driver !== "sqlite" && config.driver !== "postgres" && config.driver !== "mysql") {
        issues.push({
          field: "config.driver",
          message: "driver must be 'sqlite', 'postgres' or 'mysql'.",
        });
      }
      requireString("url");
      if (typeof config.url === "string") {
        if (config.driver === "postgres") {
          if (!/^postgres(ql)?:\/\//.test(config.url)) issues.push({ field: "config.url", message: "Use postgresql://user:password@host:5432/database." });
        } else if (config.driver === "mysql") {
          if (!/^mysql:\/\//.test(config.url)) issues.push({ field: "config.url", message: "Use mysql://user:password@host:3306/database." });
        } else if (config.url.includes("\0")) {
          issues.push({ field: "config.url", message: "Invalid SQLite file path." });
        }
      }
      if (config.database !== undefined && typeof config.database !== "string") {
        issues.push({ field: "config.database", message: "database must be a string." });
      }
      break;
    case "redis":
      requireString("url");
      break;
    case "rabbitmq":
      requireString("url");
      if (config.queue !== undefined && typeof config.queue !== "string") {
        issues.push({ field: "config.queue", message: "queue must be a string." });
      }
      break;
  }
  return issues;
}

/**
 * Builds the only config representation that may leave the server. Fields are
 * whitelisted per type, header values are masked, and URL userinfo (which can
 * contain a password) is stripped. Plaintext secrets are never present.
 */
export function publicConfig(
  type: ConnectionType,
  config: Record<string, unknown>,
): Record<string, unknown> {
  switch (type) {
    case "http": {
      const rawHeaders = config.headers;
      const headers = isRecord(rawHeaders)
        ? Object.fromEntries(
            Object.keys(rawHeaders)
              .sort()
              .map((key) => [key, maskSecret(rawHeaders[key])]),
          )
        : undefined;
      return {
        baseUrl: redactUrl(config.baseUrl),
        ...(headers === undefined ? {} : { headers }),
        token: maskSecret(config.token),
      };
    }
    case "oauth2":
      return {
        tokenUrl: redactUrl(config.tokenUrl),
        clientId: typeof config.clientId === "string" ? config.clientId : "",
        clientSecret: maskSecret(config.clientSecret),
        scope: typeof config.scope === "string" ? config.scope : "",
        grantType: typeof config.grantType === "string" ? config.grantType : "",
      };
    case "database":
      return {
        driver: config.driver === "postgres" || config.driver === "mysql" ? config.driver : "sqlite",
        url: redactUrl(config.url),
        database: typeof config.database === "string" ? config.database : "",
      };
    case "redis":
      return { url: redactUrl(config.url) };
    case "rabbitmq":
      return {
        url: redactUrl(config.url),
        queue: typeof config.queue === "string" ? config.queue : "",
      };
  }
}

const SECRET_FIELDS: Record<ConnectionType, string[]> = {
  http: ["token"],
  oauth2: ["clientSecret"],
  database: ["url"],
  redis: ["url"],
  rabbitmq: ["url"],
};

const TYPE_LABELS: Record<ConnectionType, string> = {
  http: "HTTP",
  oauth2: "OAuth2",
  database: "Database",
  redis: "Redis",
  rabbitmq: "RabbitMQ",
};

/** Short non-sensitive descriptor safe for lists and UI badges. */
export function connectionHint(
  type: ConnectionType,
  config: Record<string, unknown>,
): string {
  const secret = SECRET_FIELDS[type]
    .map((field) => config[field])
    .find((value) => typeof value === "string" && value !== "");
  const masked = maskSecret(secret);
  return masked === "" ? TYPE_LABELS[type] : `${TYPE_LABELS[type]} · ${masked}`;
}

export interface TestResult {
  ok: boolean;
  message: string;
}

const TEST_TIMEOUT_MS = 3000;
const DEFAULT_PORTS: Record<string, number> = {
  postgres: 5432,
  mysql: 3306,
  redis: 6379,
  rabbitmq: 5672,
};

function failure(message: string): TestResult {
  return { ok: false, message };
}

function tcpCheck(url: unknown, kind: "postgres" | "redis" | "rabbitmq"): Promise<TestResult> {
  return new Promise((resolve) => {
    let target: URL;
    try {
      target = new URL(typeof url === "string" ? url : "");
    } catch {
      resolve(failure("Invalid URL."));
      return;
    }
    const port = target.port === "" ? DEFAULT_PORTS[kind] : Number(target.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535 || target.hostname === "") {
      resolve(failure("Invalid URL."));
      return;
    }
    let settled = false;
    const finish = (result: TestResult): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      resolve(result);
    };
    const socket = connect({ host: target.hostname, port });
    socket.setTimeout(TEST_TIMEOUT_MS);
    const timer = setTimeout(() => finish(failure("Connection timed out.")), TEST_TIMEOUT_MS);
    socket.once("connect", () => finish({ ok: true, message: "TCP connection established." }));
    socket.once("timeout", () => finish(failure("Connection timed out.")));
    socket.once("error", () => finish(failure("Connection refused or unreachable.")));
  });
}

async function httpCheck(url: unknown): Promise<TestResult> {
  let target: URL;
  try {
    target = new URL(typeof url === "string" ? url : "");
  } catch {
    return failure("Invalid URL.");
  }
  if (target.protocol !== "http:" && target.protocol !== "https:") {
    return failure("Unsupported protocol.");
  }
  for (const method of ["HEAD", "GET"] as const) {
    try {
      const response = await fetch(target, {
        method,
        signal: AbortSignal.timeout(TEST_TIMEOUT_MS),
      });
      // Any HTTP response proves reachability, including 4xx/5xx.
      void response.body?.cancel().catch(() => {});
      return { ok: true, message: `Reachable (HTTP ${response.status}).` };
    } catch (error) {
      const timedOut = error instanceof Error && error.name === "TimeoutError";
      if (method === "HEAD" && !timedOut) continue;
      return failure(timedOut ? "Connection timed out." : "Connection failed.");
    }
  }
  return failure("Connection failed.");
}

function sqliteCheck(url: unknown): TestResult {
  if (typeof url !== "string" || url.trim() === "" || url.includes("\0")) {
    return failure("Invalid database path.");
  }
  let filePath = url;
  if (url.startsWith("file://")) {
    try {
      filePath = fileURLToPath(url);
    } catch {
      return failure("Invalid database path.");
    }
  } else if (url.startsWith("file:")) {
    filePath = url.slice("file:".length);
  }
  try {
    if (existsSync(filePath) && !statSync(filePath).isFile()) return failure("Database path is not a file.");
    const parent = dirname(filePath);
    try {
      mkdirSync(parent, { recursive: true });
    } catch {
      return failure("Cannot create the parent directory.");
    }
    const created = !existsSync(filePath);
    const db = new DatabaseSync(filePath);
    db.close();
    return { ok: true, message: created ? "SQLite file created." : "SQLite file opened." };
  } catch {
    return failure("Database file could not be opened.");
  }
}

async function postgresCheck(url: unknown): Promise<TestResult> {
  if (typeof url !== "string" || !/^postgres(ql)?:\/\//.test(url)) return failure("Use a postgresql:// connection URL.");
  const client = new pg.Client({ connectionString: url, connectionTimeoutMillis: TEST_TIMEOUT_MS });
  try {
    await client.connect();
    return { ok: true, message: "PostgreSQL connection established." };
  } catch {
    return failure("PostgreSQL connection refused or credentials invalid.");
  } finally {
    await client.end().catch(() => undefined);
  }
}

async function mysqlCheck(url: unknown): Promise<TestResult> {
  if (typeof url !== "string" || !/^mysql:\/\//.test(url)) return failure("Use a mysql:// connection URL.");
  let connection: Awaited<ReturnType<typeof mysql.createConnection>> | null = null;
  try {
    connection = await mysql.createConnection({ uri: url, connectTimeout: TEST_TIMEOUT_MS });
    return { ok: true, message: "MySQL connection established." };
  } catch {
    return failure("MySQL connection refused or credentials invalid.");
  } finally {
    await connection?.end().catch(() => undefined);
  }
}

/**
 * Bounded connectivity probe (3s max). Errors are reduced to fixed messages:
 * no stack traces, URLs, headers, credentials or other secret material.
 */
export async function testConnection(
  type: ConnectionType,
  config: Record<string, unknown>,
): Promise<TestResult> {
  try {
    switch (type) {
      case "http":
        return await httpCheck(config.baseUrl);
      case "oauth2":
        return await httpCheck(config.tokenUrl);
      case "database":
        if (config.driver === "postgres") return await postgresCheck(config.url);
        if (config.driver === "mysql") return await mysqlCheck(config.url);
        return sqliteCheck(config.url);
      case "redis":
        return await tcpCheck(config.url, "redis");
      case "rabbitmq":
        return await tcpCheck(config.url, "rabbitmq");
    }
  } catch {
    return failure("Connection check failed.");
  }
  return failure("Unsupported connection type.");
}
