import "server-only";
import { createHmac } from "node:crypto";
import { getConfigEncryptionSecret } from "./crypto";

// Callers supply the same normalized destination or trusted IP used for the
// operation. Registration and initial setup deliberately share their quota.
export function authRateKey(
  kind: "id" | "ip",
  purpose: "magic-link" | "signin-code" | "register",
  value: string
): string {
  const digest = createHmac("sha256", getConfigEncryptionSecret())
    .update(JSON.stringify(["auth-rate:v1", kind, purpose, value]))
    .digest("hex");
  return [kind, digest, purpose].join(":");
}
