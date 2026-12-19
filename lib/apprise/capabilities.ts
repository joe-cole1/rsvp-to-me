import "server-only";
import { createHash } from "node:crypto";
import type { ResolvedAppriseConfig } from "./config";
import { checkAppriseStatus, checkAppriseDetails } from "./transport";
import { registry, providers, type ProviderKey } from "./personal-providers";

type Api = ResolvedAppriseConfig;
const ttl = 300_000;
// Long enough that page loads don't each wait on a broken server, short enough to notice recovery.
const failureTtl = 30_000;
const quickWait = 2_000;
function identity(api: Api) {
  return api.status === "configured"
    ? createHash("sha256")
        .update(JSON.stringify([api.url, api.authHeader]))
        .digest("hex")
    : null;
}
async function probe(api: Api) {
  const status = await checkAppriseStatus(api);
  if (!status.ok) return status;
  return checkAppriseDetails(api);
}
type Result = Awaited<ReturnType<typeof probe>>;
let cache: { key: string; expires: number; request: Promise<Result> } | undefined;
export function invalidateCapabilities() {
  cache = undefined;
}
export async function getAppriseCapabilities(api: Api, fresh = false) {
  const key = identity(api);
  if (!key) return probe(api);
  if (!fresh && cache?.key === key && cache.expires > Date.now()) return cache.request;
  const request = probe(api).catch(() => ({ ok: false as const, error: "unreachable" as const }));
  cache = { key, expires: Date.now() + ttl, request };
  const result = await request;
  if (cache?.request === request && (!result.ok || !result.schemes))
    cache.expires = Date.now() + failureTtl;
  return result;
}
// For page loads: report availability as unknown instead of waiting on a hung server. The
// probe carries on and fills the cache for the next load.
export async function getAppriseCapabilitiesQuickly(api: Api): Promise<Result> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<Result>((resolve) => {
    timer = setTimeout(() => resolve({ ok: false, error: "unreachable" }), quickWait);
  });
  try {
    return await Promise.race([getAppriseCapabilities(api), timeout]);
  } finally {
    clearTimeout(timer);
  }
}
export function available(result: Result, scheme: string) {
  return result.ok && result.schemes
    ? result.schemes.includes(scheme)
      ? "operational"
      : "unavailable_on_server"
    : "unknown";
}
export function providerAvailable(result: Result, key: ProviderKey) {
  return (
    Object.hasOwn(registry, key) &&
    available(result, registry[key].schemas[0]) !== "unavailable_on_server"
  );
}
export function capabilityProjection(result: Result) {
  const schemes = new Set([
    ...providers.map((k) => registry[k].schemas[0]),
    "mailtos",
    "signal",
    "signals",
    "twilio",
    "msgbird",
    "vonage",
    "telnyx",
    "whatsapp",
    "tgram",
  ]);
  return Object.fromEntries(
    [...schemes].map((s) => ["apprise_support_" + s, available(result, s)])
  );
}
export function recheckCapabilities(before: Api, after: Api) {
  if (identity(before) !== identity(after)) throw new Error("providerUnavailable");
}
export function serverSources(map: Record<string, string>, api: Api) {
  return {
    apprise_api_url_source: map.apprise_api_url?.trim()
      ? "database"
      : process.env.APPRISE_API_URL?.trim()
        ? "environment"
        : "none",
    apprise_api_auth_source:
      api.status === "configured" && api.authHeader
        ? map.apprise_api_auth
          ? "database"
          : "environment"
        : "none",
  };
}
