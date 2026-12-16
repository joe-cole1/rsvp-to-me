import "server-only";
import { createHash, randomUUID } from "node:crypto";
import { isIP } from "node:net";
import { z } from "zod";
import { decryptConfigStrict, encryptConfig } from "./crypto";
import { resolveTelegramBotCredentials } from "./apprise/telegram";
import { providerTransport, safeEndpoint } from "./oidc-network";

export const providerIds = ["google", "telegram", "custom"] as const;
export type ProviderId = (typeof providerIds)[number];
export type ProviderConfig = {
  id: ProviderId;
  issuer: string;
  clientId: string;
  clientSecret: string;
  label: string;
  scopes: string;
  botId: string | null;
  revision: string;
};
type Settings = Record<string, string>;
const google = "https://accounts.google.com";
const telegram = "https://oauth.telegram.org";

export function appOrigin() {
  const raw = process.env.NEXT_PUBLIC_APP_URL?.trim();
  if (!raw || !URL.canParse(raw)) return null;
  const url = new URL(raw);
  if (url.username || url.password || url.search || url.hash || url.pathname !== "/") return null;
  if (url.protocol !== "https:" && !(url.protocol === "http:" && url.hostname === "localhost"))
    return null;
  return url;
}

export function passkeyOrigin(map: Settings) {
  const url = appOrigin();
  if (
    map.passkeys_enabled === "false" ||
    !url ||
    isIP(url.hostname) ||
    url.hostname.startsWith("[") ||
    url.hostname.endsWith(".") ||
    (!url.hostname.includes(".") && url.hostname !== "localhost")
  )
    return null;
  return { origin: url.origin, rpID: url.hostname };
}

export function providerCallbackUrl(id: ProviderId) {
  const url = appOrigin();
  if (!url) throw new Error("Invalid application origin");
  return url.origin + "/auth/oidc/" + id + "/callback";
}

const clientIdSchema = z
  .string()
  .trim()
  .min(1)
  .max(256)
  .regex(/^[!-~]+$/);
const customIssuer = z
  .string()
  .trim()
  .max(1024)
  .refine((value) => {
    if (!URL.canParse(value)) return false;
    const url = new URL(value);
    return (
      safeEndpoint(url) &&
      !url.search &&
      !value.includes("/.well-known/") &&
      ![google, telegram, "https://appleid.apple.com"].includes(url.origin) &&
      (value === url.href || value === url.origin)
    );
  });
const labelSchema = z
  .string()
  .trim()
  .min(1)
  .max(48)
  .regex(/^[^\p{Cc}\p{Cf}]+$/u);
const scopeSchema = z
  .string()
  .trim()
  .max(256)
  .regex(/^[A-Za-z0-9_:.-]+(?: [A-Za-z0-9_:.-]+)*$/)
  .refine(
    (value) => value.split(" ").includes("openid") && !value.split(" ").includes("offline_access")
  );

export function providerFields(id: ProviderId, map: Settings) {
  const p = "oidc_" + id + "_";
  return {
    id,
    enabled: map[p + "enabled"] === "true",
    clientId: map[p + "client_id"] || "",
    secretSet: !!map[p + "secret"],
    label: id === "custom" ? map[p + "label"] || "" : id === "google" ? "Google" : "Telegram",
    issuer: id === "custom" ? map[p + "issuer"] || "" : id === "google" ? google : telegram,
    scopes:
      id === "telegram"
        ? "openid profile telegram:bot_access"
        : (id === "custom" && map[p + "scopes"]) || "openid profile email",
    callback: appOrigin() ? providerCallbackUrl(id) : "",
  };
}

export const providerInput = z.strictObject({
  id: z.enum(providerIds),
  enabled: z.boolean(),
  clientId: z.string().trim().max(256),
  secret: z.string().trim().max(4096),
  label: z.string().trim().max(48),
  issuer: z.string().trim().max(1024),
  scopes: z.string().trim().max(256),
});

// Ciphertext is valid only for the original provider, issuer and client.
// Leaving the password field blank never forwards an old secret to a new issuer.
export function providerPatch(value: z.infer<typeof providerInput>, before: Settings) {
  const { id, enabled, clientId, secret, label, issuer, scopes } = value;
  const p = "oidc_" + id + "_";
  const previous = providerFields(id, before);
  const updates: Settings = { [p + "enabled"]: String(enabled), [p + "client_id"]: clientId };
  // Even disable / restore with the same credentials starts a new revision
  // across every application process.
  if (enabled !== previous.enabled) updates[p + "generation"] = randomUUID();
  if (id === "custom") {
    updates[p + "issuer"] = issuer;
    updates[p + "label"] = label;
    updates[p + "scopes"] = scopes;
    if (issuer) customIssuer.parse(issuer);
    if (label) labelSchema.parse(label);
    if (scopes) scopeSchema.parse(scopes);
  }
  if (clientId) clientIdSchema.parse(clientId);
  const current = providerFields(id, { ...before, ...updates });
  if (secret) {
    if (!clientId || !current.issuer) throw new Error("Missing client");
    updates[p + "secret"] = encryptConfig(JSON.stringify([id, current.issuer, clientId, secret]));
  } else if (previous.clientId !== clientId || previous.issuer !== current.issuer || !clientId) {
    updates[p + "secret"] = "";
  }
  if (enabled && !resolveProvider(id, { ...before, ...updates }))
    throw new Error("Unavailable provider");
  return updates;
}

const secretTuple = z.tuple([z.enum(providerIds), z.string(), clientIdSchema, z.string().min(1)]);
export function resolveProvider(id: ProviderId, map: Settings): ProviderConfig | null {
  const { enabled, issuer, clientId, label, scopes, callback } = providerFields(id, map);
  if (
    !enabled ||
    !callback ||
    !labelSchema.safeParse(label).success ||
    !scopeSchema.safeParse(scopes).success ||
    (id === "custom" && !customIssuer.safeParse(issuer).success)
  )
    return null;
  if (id === "telegram") {
    const bot = resolveTelegramBotCredentials(map, true);
    if (bot.status !== "configured" || bot.botId !== clientId) return null;
  }
  const encrypted = map["oidc_" + id + "_secret"];
  if (!encrypted) return null;
  try {
    const [provider, savedIssuer, savedClient, clientSecret] = secretTuple.parse(
      JSON.parse(decryptConfigStrict(encrypted))
    );
    if (provider !== id || savedIssuer !== issuer || savedClient !== clientId) return null;
    const generation = map["oidc_" + id + "_generation"];
    const revision = createHash("sha256")
      .update(JSON.stringify([id, issuer, clientId, scopes, callback, encrypted, generation]))
      .digest("hex");
    return {
      id,
      issuer,
      clientId,
      clientSecret,
      label,
      scopes,
      revision,
      botId: id === "telegram" ? clientId : null,
    };
  } catch {
    return null;
  }
}

export function publicMethods(map: Settings) {
  return {
    passkeys: !!passkeyOrigin(map),
    providers: providerIds.flatMap((id) => {
      const provider = resolveProvider(id, map);
      return provider ? [{ id, label: provider.label }] : [];
    }),
  };
}

// One slot per provider. Concurrent sign-ins share an in-flight validation,
// while an administrator's probe always fetches fresh metadata and keys.
const discovery = new Map<
  ProviderId,
  {
    revision: string;
    expires: number;
    pending: ReturnType<typeof validateDiscovery>;
  }
>();

export async function discoverProvider(provider: ProviderConfig, testKeys = false) {
  if (testKeys) return validateDiscovery(provider, true);
  const { id, revision } = provider;
  const cached = discovery.get(id);
  if (cached && cached.revision === revision && cached.expires > Date.now()) return cached.pending;
  const pending = validateDiscovery(provider, false);
  discovery.set(id, { revision, expires: Date.now() + 5 * 60_000, pending });
  try {
    return await pending;
  } catch (error) {
    if (discovery.get(id)?.pending === pending) discovery.delete(id);
    throw error;
  }
}

async function validateDiscovery(provider: ProviderConfig, testKeys: boolean) {
  const client = await import("openid-client");
  const issuer = new URL(provider.issuer);
  // Google publishes its signing keys and token endpoint on separate origins.
  const origins = new Set([issuer.origin]);
  if (provider.id === "google") {
    origins.add("https://oauth2.googleapis.com");
    origins.add("https://www.googleapis.com");
  }
  const transport = providerTransport(origins);
  const oidc = await client.discovery(
    issuer,
    provider.clientId,
    undefined,
    client.ClientSecretBasic(provider.clientSecret),
    {
      [client.customFetch]: transport,
      timeout: 8,
      execute: [client.enableNonRepudiationChecks],
    }
  );
  const metadata = oidc.serverMetadata();
  if (
    metadata.issuer !== provider.issuer ||
    !metadata.supportsPKCE("S256") ||
    !metadata.authorization_endpoint ||
    !metadata.token_endpoint ||
    !metadata.jwks_uri ||
    (metadata.token_endpoint_auth_methods_supported &&
      !metadata.token_endpoint_auth_methods_supported.includes("client_secret_basic"))
  )
    throw new Error("Unsupported provider metadata");
  for (const value of [
    metadata.authorization_endpoint,
    metadata.token_endpoint,
    metadata.jwks_uri,
  ]) {
    const endpoint = new URL(value);
    if (!safeEndpoint(endpoint) || !origins.has(endpoint.origin))
      throw new Error("Invalid provider endpoints");
  }
  if (testKeys) {
    const response = await transport(metadata.jwks_uri, {
      method: "GET",
      redirect: "manual",
      headers: { accept: "application/json" },
      body: undefined,
    });
    z.object({ keys: z.array(z.object({ kty: z.string().min(1) })).min(1) }).parse(
      await response.json()
    );
  }
  return oidc;
}
