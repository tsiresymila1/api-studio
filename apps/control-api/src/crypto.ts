import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
  scryptSync,
} from "node:crypto";

/**
 * Secrets at rest are sealed with AES-256-GCM. The envelope is
 * `aes256gcm.v1.<iv hex>.<auth tag hex>.<ciphertext hex>`; the IV is freshly
 * random for every write, so identical secrets never produce identical rows.
 *
 * The 32-byte key is derived with scrypt from `API_STUDIO_ENCRYPTION_KEY`.
 * `DEV_ENCRYPTION_KEY` exists ONLY so local development works out of the box;
 * it is intentionally public. Production deployments MUST set the environment
 * variable (see apps/control-api/README.md). Changing the key makes previously
 * sealed values undecryptable — they return as empty/masked metadata, never as
 * plaintext. No plaintext secret is ever written to the database, logged or
 * returned by an HTTP route.
 */
const DEV_ENCRYPTION_KEY = "api-studio-dev-only-do-not-use-in-production";
const KEY_DERIVATION_SALT = "api-studio/integrations/v1";
const ENVELOPE_PREFIX = "aes256gcm.v1";
const IV_BYTES = 12;

let cachedSecret: string | undefined;
let cachedKey: Buffer | undefined;

/** True when the well-known development key is in use instead of a configured one. */
export function isUsingDevelopmentKey(): boolean {
  const configured = process.env.API_STUDIO_ENCRYPTION_KEY;
  return typeof configured !== "string" || configured.trim() === "";
}

function encryptionKey(): Buffer {
  const configured = process.env.API_STUDIO_ENCRYPTION_KEY;
  const secret =
    typeof configured === "string" && configured.trim() !== ""
      ? configured
      : DEV_ENCRYPTION_KEY;
  if (cachedSecret === secret && cachedKey) return cachedKey;
  cachedKey = scryptSync(secret, KEY_DERIVATION_SALT, 32);
  cachedSecret = secret;
  return cachedKey;
}

/** Encrypts one UTF-8 value into a self-describing, authenticated envelope. */
export function encryptSecret(plaintext: string): string {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", encryptionKey(), iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return [
    ENVELOPE_PREFIX,
    iv.toString("hex"),
    cipher.getAuthTag().toString("hex"),
    ciphertext.toString("hex"),
  ].join(".");
}

/**
 * Decrypts an envelope. Returns null (never throws) when the envelope is
 * malformed, tampered with, or was sealed with a different key.
 */
export function decryptSecret(envelope: string): string | null {
  if (typeof envelope !== "string" || !envelope.startsWith(ENVELOPE_PREFIX)) return null;
  const parts = envelope.slice(ENVELOPE_PREFIX.length + 1).split(".");
  if (parts.length !== 3) return null;
  const [ivHex, tagHex, dataHex] = parts;
  if (![ivHex, tagHex, dataHex].every((part) => /^[0-9a-f]+$/.test(part) && part.length % 2 === 0)) {
    return null;
  }
  try {
    const decipher = createDecipheriv("aes-256-gcm", encryptionKey(), Buffer.from(ivHex, "hex"));
    decipher.setAuthTag(Buffer.from(tagHex, "hex"));
    return Buffer.concat([decipher.update(Buffer.from(dataHex, "hex")), decipher.final()]).toString(
      "utf8",
    );
  } catch {
    return null;
  }
}

/** Fixed, non-sensitive placeholder. It reveals neither content nor length. */
export const SECRET_MASK = "••••••••";

export function maskSecret(value: unknown): string {
  return typeof value === "string" && value.length > 0 ? SECRET_MASK : "";
}

/**
 * Removes embedded credentials from a URL for display. Used for every URL-like
 * config field because database/queue URLs often carry a password in userinfo.
 */
export function redactUrl(value: unknown): string {
  if (typeof value !== "string") return "";
  try {
    const parsed = new URL(value);
    if (parsed.username === "" && parsed.password === "") return value;
    parsed.username = "";
    parsed.password = "";
    return `${parsed.protocol}//***@${parsed.host}${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    // Plain filesystem paths (sqlite) and non-URL strings have no userinfo.
    return value.replace(/\/\/[^/@\s]+@/, "//***@");
  }
}
