import { createHmac, timingSafeEqual } from "node:crypto";

export interface ConsumerToken {
  sub: string;
  workspaceId: string;
  projectId: string;
  scopes: string[];
  exp: number;
}

const secret = (): string =>
  process.env.JWT_SECRET ?? "api-studio-development-only-jwt-secret";

const encode = (value: object): string =>
  Buffer.from(JSON.stringify(value)).toString("base64url");

const sign = (payload: string): string =>
  createHmac("sha256", secret()).update(payload).digest("base64url");

export function issueConsumerToken(input: Omit<ConsumerToken, "exp">, ttlSeconds = 3600): string {
  const body = encode({ ...input, exp: Math.floor(Date.now() / 1000) + ttlSeconds });
  return `${header}.${body}.${sign(`${header}.${body}`)}`;
}

const header = encode({ alg: "HS256", typ: "JWT" });

export function verifyConsumerToken(token: string): ConsumerToken | null {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [head, body, signature] = parts as [string, string, string];
  const expected = sign(`${head}.${body}`);
  const a = Buffer.from(signature);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  try {
    const payload = JSON.parse(Buffer.from(body, "base64url").toString()) as ConsumerToken;
    if (typeof payload.exp !== "number" || payload.exp <= Date.now() / 1000) return null;
    if (!Array.isArray(payload.scopes)) return null;
    return payload;
  } catch {
    return null;
  }
}

export function scopesSatisfy(granted: string[], required: string[]): boolean {
  const set = new Set(granted);
  return required.every((scope) => set.has(scope) || scope === "*");
}
