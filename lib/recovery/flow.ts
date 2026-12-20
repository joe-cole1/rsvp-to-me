import { randomInt, timingSafeEqual } from "node:crypto";
import { db } from "../db";
import { administrators, settings, commitRepair, preview, replacement } from "./repair";
import { resolveEffectiveDeliveryDetails } from "../delivery-policy.cjs";
import {
  digest,
  issueSavedSession,
  prepareStorage,
  readGrant,
  rotate,
  cookieName,
  recoveryPath,
  lifetime,
  origin,
  RecoveryUnavailableError,
  type Grant,
} from "./grant";
import { deliver } from "./delivery";
import { logger } from "../logger";

export { origin };
const RECOVERY_PROVIDERS = new Set(["keep", "smtp", "cloudflare_api", "apprise"]);

export function isFormContentType(value: string | null | undefined): boolean {
  if (!value) return false;
  const mediaType = value.split(";", 1)[0]?.trim().toLowerCase();
  return mediaType === "application/x-www-form-urlencoded";
}

export function recoveryRedirectLocation(status: string, form?: URLSearchParams): string {
  const params = new URLSearchParams();
  if (status) params.set("status", status);
  if (status === "failed") {
    const provider = form?.get("provider")?.trim() ?? "";
    if (RECOVERY_PROVIDERS.has(provider)) params.set("provider", provider);
  }
  const query = params.toString();
  return recoveryPath + (query ? "?" + query : "");
}

export function sessionCookie(token: string) {
  return (
    cookieName +
    "=" +
    token +
    "; Path=" +
    recoveryPath +
    "; HttpOnly; SameSite=Strict; Max-Age=" +
    (token ? lifetime : 0) +
    (origin().startsWith("https:") ? "; Secure" : "")
  );
}
// Only the schema-checked reason is logged, never error text.
function unavailable(failure: unknown) {
  if (!(failure instanceof RecoveryUnavailableError)) throw failure;
  const { reason } = failure;
  logger.warn("admin.recovery.unavailable", { reason });
}
export async function view(token: string, upgrade: boolean) {
  let grant: Grant | null;
  try {
    grant = readGrant(token);
  } catch (err) {
    unavailable(err);
    return null;
  }
  if (!grant || grant.upgrade !== upgrade) return null;
  if (grant.stage === "verify" && grant.proposal)
    return { stage: "verify" as const, proposal: grant.proposal };
  const details = resolveEffectiveDeliveryDetails(await settings(), process.env, {
    mode: upgrade ? "readiness" : "runtime",
  });
  return {
    stage: "choose" as const,
    admins: await administrators(),
    provider: details.emailSelection.provider,
    available: details.emailOperational,
    apprise: details.appriseApi.status === "configured",
  };
}
export type View = Awaited<ReturnType<typeof view>>;
// Codes saved in advance need the current schema and Next.js. Only the normal
// route passes them, so the paused upgrade listener cannot accept one.
export type SavedCodes = {
  parse: (text: string) => string | null;
  allowed: () => Promise<boolean>;
  redeem: (code: string) => Promise<string | null>;
  completed: () => Promise<void>;
};
let windowEnd = 0,
  attempts = 0;
export async function advance(
  form: URLSearchParams,
  cookie: string,
  upgrade: boolean,
  saved?: SavedCodes
) {
  try {
    return await step(form, cookie, upgrade, saved);
  } catch (err) {
    unavailable(err);
    return { status: "storage", token: "" };
  }
}
async function step(form: URLSearchParams, cookie: string, upgrade: boolean, saved?: SavedCodes) {
  const result = (status: string, grant?: Grant) => ({ status, token: grant ? rotate(grant) : "" });
  const operator = form.get("operator")?.trim();
  if (operator) {
    const code = upgrade ? null : saved?.parse(operator);
    // Before the shared limit, so one client cannot use it up with saved codes.
    if (code && !(await saved!.allowed())) return result("blocked");
    if (Date.now() >= windowEnd) {
      windowEnd = Date.now() + 60000;
      attempts = 0;
    }
    if (++attempts > 30) return result("limited");
    if (code) {
      // Unusable storage must not spend the code.
      prepareStorage();
      const issuer = await saved!.redeem(code);
      return issuer ? { status: "", token: issueSavedSession(issuer) } : result("expired");
    }
    const grant = readGrant(operator, true);
    if (!grant || grant.stage !== "operator") return result("expired");
    return result("", { ...grant, stage: "choose", upgrade });
  }
  const grant = readGrant(cookie, true);
  if (!grant || grant.upgrade !== upgrade) return result("expired");
  if (form.has("cancel")) return result("cancelled");
  if (form.has("back"))
    return result("", { ...grant, stage: "choose", proof: undefined, proposal: undefined });
  if (grant.stage === "verify" && grant.proof && grant.proposal) {
    const proof = digest(form.get("proof")?.trim() || "");
    if (!timingSafeEqual(Buffer.from(grant.proof), Buffer.from(proof))) {
      return ++grant.tries >= 5 ? result("expired") : result("incorrect", grant);
    }
    try {
      await commitRepair(grant.proposal, grant.expires, grant.generation, grant.issuer);
    } catch {
      return result("stale");
    }
    // Delivery works again after a repair, so repeat the notice about a saved code.
    if (grant.issuer) await saved?.completed();
    return result("done");
  }
  if (grant.stage !== "choose" || ++grant.sends > 5) return result("expired");
  try {
    const id = form.get("id") || "";
    const admin = (await administrators()).find((a) => a.id === id);
    const email = form.get("email")?.trim() || admin?.email || "";
    const changes = replacement(form, await settings());
    const { details, proposal } = await preview(db, id, email, changes, upgrade);
    const code = String(randomInt(10000000, 100000000));
    await deliver(details, proposal.email, code);
    return result("", { ...grant, stage: "verify", proposal, proof: digest(code) });
  } catch {
    return result("failed", grant);
  }
}

export async function readForm(stream: AsyncIterable<Uint8Array>) {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of stream) {
    size += chunk.byteLength;
    if (size > 16384) throw Error("size");
    chunks.push(chunk);
  }
  return new URLSearchParams(Buffer.concat(chunks).toString("utf8"));
}
