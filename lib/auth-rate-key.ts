import "server-only";
import { createHmac } from "node:crypto";
import { getConfigEncryptionSecret } from "./crypto";

// Callers supply the same normalized destination or trusted IP used for the
// operation. Registration and initial setup deliberately share their quota.
export function authRateKey(
  kind: "id" | "ip",
  purpose: "magic-link" | "signin-code" | "register" | "recovery-code" | "setup-check",
  value: string
): string {
  const digest = createHmac("sha256", getConfigEncryptionSecret())
    .update(JSON.stringify(["auth-rate:v1", kind, purpose, value]))
    .digest("hex");
  return [kind, digest, purpose].join(":");
}

// Guest-invite rate limiting must never persist a raw RSVP edit token in the
// rate-limit store. Hash the token with the same keyed HMAC as authRateKey,
// keeping the per-token quota semantics of the previous `sec-18-guest-invite`
// bucket.
export function guestInviteTokenRateKey(editToken: string): string {
  const digest = createHmac("sha256", getConfigEncryptionSecret())
    .update(JSON.stringify(["guest-invite:token:v1", editToken]))
    .digest("hex");
  return `guest-invite:token:${digest}`;
}
