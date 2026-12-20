import { logger } from "./logger";
import { createCipheriv, randomBytes, scryptSync, createHmac } from "crypto";
import { decryptConfigStrictValue } from "./delivery-policy.cjs";

const ALGORITHM = "aes-256-gcm";
const AAD = Buffer.from("rsvp-to-me:config:v2");

export function getConfigEncryptionSecret(): string {
  const secret = process.env.ENCRYPTION_KEY || process.env.SESSION_SECRET;
  if (!secret) {
    throw new Error("Neither ENCRYPTION_KEY nor SESSION_SECRET is configured.");
  }
  return secret;
}

export function encryptConfig(text: string): string {
  if (!text) return "";
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const key = scryptSync(getConfigEncryptionSecret(), salt, 32);
  const cipher = createCipheriv(ALGORITHM, key, iv);
  cipher.setAAD(AAD);

  let encrypted = cipher.update(text, "utf8", "hex");
  encrypted += cipher.final("hex");

  const authTag = cipher.getAuthTag();

  return `v2:${salt.toString("hex")}:${iv.toString("hex")}:${authTag.toString("hex")}:${encrypted}`;
}

// Migration needs to distinguish an invalid value from an empty setting.
export function decryptConfigStrict(encryptedData: string): string {
  if (!encryptedData) return "";

  try {
    return decryptConfigStrictValue(encryptedData, getConfigEncryptionSecret());
  } catch {
    throw new Error("Invalid or undecryptable configuration credential.");
  }
}

export function decryptConfig(value: string): string {
  try {
    return decryptConfigStrict(value);
  } catch {
    // SEC-26 / #339: never return raw input or log credential/key values.
    logger.error("config.credential_invalid");
    return "";
  }
}

export function getUnlockSignature(slug: string, passwordHash: string | null): string {
  const secret = process.env.SESSION_SECRET;
  if (!secret) {
    throw new Error("SESSION_SECRET is not configured");
  }
  return createHmac("sha256", secret)
    .update(JSON.stringify([slug, passwordHash]))
    .digest("hex");
}

// Keyed KDF digest for internal configuration comparison and admin confirmation tokens
// that may include credentials or secret-bearing settings. Never used for user passwords.
export function configDigest(domain: string, ...values: unknown[]): string {
  const salt = createHmac("sha256", getConfigEncryptionSecret())
    .update(`config-digest:salt:v1:${domain}`)
    .digest();
  return scryptSync(JSON.stringify([domain, ...values]), salt, 32).toString("hex");
}
