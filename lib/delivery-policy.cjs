/* eslint-disable @typescript-eslint/no-require-imports */
// Side-effect-free configuration, provider selection, and login eligibility policy
// shared between the Next.js server runtime and standalone startup/readiness CLIs.
// Must remain plain CommonJS using only Node built-ins and zod (pruned runtime closure).
const crypto = require("node:crypto");
const { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } = crypto;
const { isIP } = require("node:net");
const { z } = require("zod");
const {
  isPublicAddress,
  isAllowedPlaintextAppriseHost,
  validateAppriseApiUrl,
  encodeAppriseBasicAuth,
  safeOidcEndpoint,
} = require("./network-policy.cjs");
const {
  TELEGRAM_BOT_TOKEN_PATTERN,
  TELEGRAM_PRIVATE_CHAT_ID_PATTERN,
  TELEGRAM_BOT_ID_PATTERN,
  E164_PHONE_PATTERN,
  LEGACY_PHONE_PATTERN,
  validateGateway,
  isValidAppriseEmailFrom,
} = require("./gateway-policy.cjs");

const LEGACY_EMAIL_DB_KEYS = [
  "cloudflare_worker_email_url",
  "cloudflare_worker_api_secret",
  "cloudflare_inbound_forward_to",
];
const LEGACY_EMAIL_ENV_VARS = [
  "CLOUDFLARE_WORKER_EMAIL_URL",
  "CLOUDFLARE_WORKER_API_SECRET",
  "INBOUND_FORWARD_TO",
];
const LEGACY_SMS_DB_KEYS = ["twilio_account_sid", "twilio_auth_token", "twilio_phone_number"];
const LEGACY_SMS_ENV_VARS = ["TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN", "TWILIO_PHONE_NUMBER"];
const SURVIVING_EMAIL_PROVIDERS = ["smtp", "cloudflare_api", "apprise"];
const SURVIVING_SMS_PROVIDERS = ["apprise"];

const CONFIG_SECRET_KEYS = [
  "oidc_google_secret",
  "oidc_telegram_secret",
  "oidc_custom_secret",
  "smtp_pass",
  "cloudflare_worker_api_secret",
  "cloudflare_api_token",
  "twilio_auth_token",
  "apprise_api_auth",
  "apprise_email_url",
  "apprise_sms_url",
  "apprise_signal_url",
  "apprise_whatsapp_url",
  "telegram_bot_token",
];

const ALGORITHM = "aes-256-gcm";
const AAD = Buffer.from("rsvp-to-me:config:v2");
const V2_PATTERN = /^v2:([0-9a-f]{32}):([0-9a-f]{24}):([0-9a-f]{32}):((?:[0-9a-f]{2})+)$/;
const LEGACY_PATTERN = /^([0-9a-f]{24}):([0-9a-f]{32}):((?:[0-9a-f]{2})+)$/;

const CLOUDFLARE_API_ORIGIN = "https://api.cloudflare.com";
const CLOUDFLARE_ACCOUNT_ID = /^[0-9a-f]{32}$/i;

const emailSchema = z.string().trim().email().max(100);

const {
  privateServices: PRIVATE_PERSONAL_SERVICES,
  allowedProviders: allowedPersonalProviders,
  registry,
} = require("./apprise/provider-registry.cjs");
const SELF_STARTING_SERVICES = new Set(["email", "sms", "telegram", "signal"]);

const OIDC_PROVIDER_IDS = ["google", "telegram", "custom"];
const OIDC_GOOGLE_ISSUER = "https://accounts.google.com";
const OIDC_TELEGRAM_ISSUER = "https://oauth.telegram.org";

const oidcClientIdSchema = z
  .string()
  .trim()
  .min(1)
  .max(256)
  .regex(/^[!-~]+$/);
const oidcLabelSchema = z
  .string()
  .trim()
  .min(1)
  .max(48)
  .regex(/^[^\p{Cc}\p{Cf}]+$/u);
const oidcScopeSchema = z
  .string()
  .trim()
  .max(256)
  .regex(/^[A-Za-z0-9_:.-]+(?: [A-Za-z0-9_:.-]+)*$/)
  .refine(
    (value) => value.split(" ").includes("openid") && !value.split(" ").includes("offline_access")
  );
const oidcSecretTuple = z.tuple([
  z.enum(OIDC_PROVIDER_IDS),
  z.string(),
  oidcClientIdSchema,
  z.string().min(1),
]);

function getConfigEncryptionSecret(env = process.env) {
  const secret = env.ENCRYPTION_KEY || env.SESSION_SECRET;
  if (!secret) {
    throw new Error("Neither ENCRYPTION_KEY nor SESSION_SECRET is configured.");
  }
  return secret;
}

const SCRYPT_KEY_CACHE_LIMIT = 256;
const v2ConfigKeyCache = new Map();

function scryptCacheKey(secret, saltHex) {
  const secretDigest = createHash("sha256").update(String(secret), "utf8").digest("hex");
  return `${secretDigest}:${saltHex}`;
}

function getCachedV2ConfigKey(cacheKey) {
  return v2ConfigKeyCache.get(cacheKey) || null;
}

function storeCachedV2ConfigKey(cacheKey, key) {
  if (v2ConfigKeyCache.has(cacheKey)) {
    v2ConfigKeyCache.delete(cacheKey);
  } else if (v2ConfigKeyCache.size >= SCRYPT_KEY_CACHE_LIMIT) {
    const oldest = v2ConfigKeyCache.keys().next().value;
    if (oldest !== undefined) v2ConfigKeyCache.delete(oldest);
  }
  v2ConfigKeyCache.set(cacheKey, key);
}

function decryptConfigStrictValue(encryptedData, secret) {
  if (!encryptedData) return "";
  const match = V2_PATTERN.exec(encryptedData);
  if (!match) throw new Error("Invalid or undecryptable configuration credential.");
  const [, salt, ivHex, tagHex, encryptedText] = match;
  const cacheKey = scryptCacheKey(secret, salt);
  const cachedKey = getCachedV2ConfigKey(cacheKey);
  const key = cachedKey || crypto.scryptSync(secret, Buffer.from(salt, "hex"), 32);
  const decipher = createDecipheriv(ALGORITHM, key, Buffer.from(ivHex, "hex"));
  decipher.setAAD(AAD);
  decipher.setAuthTag(Buffer.from(tagHex, "hex"));
  let decrypted = decipher.update(encryptedText, "hex", "utf8");
  decrypted += decipher.final("utf8");
  storeCachedV2ConfigKey(cacheKey, key);
  return decrypted;
}

function decodePreConversionSecret(value, secret, encryptionMarker) {
  if (!value) return "";
  if (value.startsWith("v2:")) {
    return decryptConfigStrictValue(value, secret);
  }
  if (encryptionMarker) {
    throw new Error("Legacy configuration credential found after v2 marker.");
  }
  if (!value.includes(":")) return value;
  const match = LEGACY_PATTERN.exec(value);
  if (!match) throw new Error("Invalid or undecryptable legacy configuration credential.");
  const [, iv, tag, ciphertext] = match;
  const key = crypto.scryptSync(secret, "rsvp-to-me-salt", 32);
  const decipher = createDecipheriv(ALGORITHM, key, Buffer.from(iv, "hex"));
  decipher.setAuthTag(Buffer.from(tag, "hex"));
  return Buffer.concat([
    decipher.update(Buffer.from(ciphertext, "hex")),
    decipher.final(),
  ]).toString("utf8");
}

function buildSecretDecoder(map, env = process.env, mode = "runtime") {
  const marker = map.config_encryption_version;
  return (value) => {
    if (!value) return "";
    const secret = getConfigEncryptionSecret(env);
    if (mode === "readiness") {
      return decodePreConversionSecret(value, secret, marker);
    }
    return decryptConfigStrictValue(value, secret);
  };
}

function cloudflareApiSendUrl(accountId) {
  const id = accountId?.trim() ?? "";
  if (!CLOUDFLARE_ACCOUNT_ID.test(id)) return null;
  return `${CLOUDFLARE_API_ORIGIN}/client/v4/accounts/${id.toLowerCase()}/email/sending/send`;
}

function resolveAppriseConfigSync(map, env = process.env, decodeStrict) {
  const decrypt = decodeStrict || buildSecretDecoder(map, env, "runtime");
  const dbRawUrl = (map.apprise_api_url || "").trim();
  const envRawUrl = (env.APPRISE_API_URL || "").trim();
  const rawUrl = dbRawUrl || envRawUrl;
  if (!rawUrl) return { status: "unconfigured" };
  const urlResult = validateAppriseApiUrl(rawUrl, env);
  if (!urlResult.ok) return { status: "invalid", reason: urlResult.reason };

  let rawAuth = "";
  const storedAuth = map.apprise_api_auth;
  if (storedAuth) {
    try {
      rawAuth = decrypt(storedAuth);
    } catch {
      return { status: "invalid", reason: "invalid_auth" };
    }
    const boundRawUrl = (map.apprise_api_auth_url || "").trim();
    const boundUrlResult = boundRawUrl ? validateAppriseApiUrl(boundRawUrl, env) : null;
    if (!boundUrlResult?.ok || boundUrlResult.url !== urlResult.url) {
      rawAuth = "";
    }
  } else {
    const envUrlResult = envRawUrl ? validateAppriseApiUrl(envRawUrl, env) : null;
    const urlMatchesEnv =
      !dbRawUrl || (envUrlResult?.ok === true && envUrlResult.url === urlResult.url);
    rawAuth = urlMatchesEnv ? env.APPRISE_API_AUTH || "" : "";
  }
  if (!rawAuth) return { status: "configured", url: urlResult.url };
  const encoded = encodeAppriseBasicAuth(rawAuth);
  if (!encoded.ok) return { status: "invalid", reason: "invalid_auth" };
  return { status: "configured", url: urlResult.url, authHeader: encoded.header };
}

function resolveGatewayConfigSync(channel, map, env = process.env, decodeStrict) {
  const decrypt = decodeStrict || buildSecretDecoder(map, env, "runtime");
  const api = resolveAppriseConfigSync(map, env, decrypt);
  if (api.status !== "configured") return null;
  const key = `apprise_${channel}_url`;
  let raw = "";
  try {
    if (map[key]) {
      const stored = z
        .object({ server: z.string(), channel: z.literal(channel), raw: z.string() })
        .parse(JSON.parse(decrypt(map[key])));
      if (stored.server !== api.url) return null;
      raw = stored.raw;
    } else if (channel === "email" || channel === "sms") {
      const envApi = validateAppriseApiUrl(env.APPRISE_API_URL ?? "", env);
      if (!envApi.ok || envApi.url !== api.url) return null;
      raw = (channel === "email" ? env.APPRISE_EMAIL_URL : env.APPRISE_SMS_URL)?.trim() ?? "";
    }
    return validateGateway(channel, raw, env) ? { api, raw } : null;
  } catch {
    return null;
  }
}

function resolveTelegramBotCredentialsSync(
  map,
  env = process.env,
  respectEnabledToggle = true,
  decodeStrict
) {
  const decrypt = decodeStrict || buildSecretDecoder(map, env, "runtime");
  const storedToken = (map.telegram_bot_token || "").trim();
  const botId = (map.telegram_bot_id || "").trim();
  const botUsername = (map.telegram_bot_username || "").trim();
  if (!storedToken) return { status: "unconfigured" };
  if (respectEnabledToggle && map.telegram_enabled === "false") {
    return {
      status: "disabled",
      ...(botId ? { botId } : {}),
      ...(botUsername ? { botUsername } : {}),
    };
  }
  let botToken = "";
  try {
    botToken = decrypt(storedToken).trim();
  } catch {
    return { status: "invalid", reason: "invalid_token" };
  }
  if (!TELEGRAM_BOT_TOKEN_PATTERN.test(botToken)) {
    return { status: "invalid", reason: "invalid_token" };
  }
  const activeServer = validateAppriseApiUrl(
    map.apprise_api_url?.trim() || env.APPRISE_API_URL || "",
    env
  );
  const bound = validateAppriseApiUrl(map.telegram_server || "", env);
  if (activeServer.ok && (!bound.ok || bound.url !== activeServer.url)) {
    return { status: "invalid", reason: "invalid_token" };
  }
  const tokenPrefix = botToken.split(":")[0];
  if (!TELEGRAM_BOT_ID_PATTERN.test(botId) || botId !== tokenPrefix || !botUsername) {
    return { status: "invalid", reason: "missing_bot_identity" };
  }
  return { status: "configured", botToken, botId, botUsername };
}

function decodePersonalEndpointSync(row, server, decodeStrict) {
  try {
    const secret = JSON.parse(decodeStrict(row.destination));
    if (
      secret.userId === row.userId &&
      secret.provider === row.providerKey &&
      secret.server === server &&
      typeof secret.urls === "string"
    ) {
      return secret.urls;
    }
  } catch {
    // Fail closed on corrupt or mismatched-server personal endpoint ciphertext.
  }
  return null;
}

function appOriginSync(env = process.env) {
  const raw = env.NEXT_PUBLIC_APP_URL?.trim();
  if (!raw || !URL.canParse(raw)) return null;
  const url = new URL(raw);
  if (url.username || url.password || url.search || url.hash || url.pathname !== "/") return null;
  if (url.protocol !== "https:" && !(url.protocol === "http:" && url.hostname === "localhost")) {
    return null;
  }
  return url;
}

function passkeyOriginSync(map, env = process.env) {
  const url = appOriginSync(env);
  if (
    map.passkeys_enabled === "false" ||
    !url ||
    isIP(url.hostname) ||
    url.hostname.startsWith("[") ||
    url.hostname.endsWith(".") ||
    (!url.hostname.includes(".") && url.hostname !== "localhost")
  ) {
    return null;
  }
  return { origin: url.origin, rpID: url.hostname };
}

function resolveOidcProviderSync(id, map, env = process.env, decodeStrict) {
  const decrypt = decodeStrict || buildSecretDecoder(map, env, "runtime");
  const p = `oidc_${id}_`;
  const enabled = map[p + "enabled"] === "true";
  const clientId = map[p + "client_id"] || "";
  const label = id === "custom" ? map[p + "label"] || "" : id === "google" ? "Google" : "Telegram";
  const issuer =
    id === "custom"
      ? map[p + "issuer"] || ""
      : id === "google"
        ? OIDC_GOOGLE_ISSUER
        : OIDC_TELEGRAM_ISSUER;
  const scopes =
    id === "telegram"
      ? "openid profile telegram:bot_access"
      : (id === "custom" && map[p + "scopes"]) || "openid profile email";
  const origin = appOriginSync(env);
  if (
    !enabled ||
    !origin ||
    !oidcLabelSchema.safeParse(label).success ||
    !oidcScopeSchema.safeParse(scopes).success
  ) {
    return null;
  }
  if (id === "custom") {
    if (!URL.canParse(issuer) || issuer.length > 1024) return null;
    const url = new URL(issuer);
    if (
      !safeOidcEndpoint(url, env) ||
      url.search ||
      issuer.includes("/.well-known/") ||
      [OIDC_GOOGLE_ISSUER, OIDC_TELEGRAM_ISSUER, "https://appleid.apple.com"].includes(
        url.origin
      ) ||
      (issuer !== url.href && issuer !== url.origin)
    ) {
      return null;
    }
  }
  if (id === "telegram") {
    const bot = resolveTelegramBotCredentialsSync(map, env, true, decrypt);
    if (bot.status !== "configured" || bot.botId !== clientId) return null;
  }
  const encrypted = map[p + "secret"];
  if (!encrypted) return null;
  try {
    const [provider, savedIssuer, savedClient, clientSecret] = oidcSecretTuple.parse(
      JSON.parse(decrypt(encrypted))
    );
    if (provider !== id || savedIssuer !== issuer || savedClient !== clientId) return null;
    return {
      id,
      issuer,
      clientId,
      clientSecret,
      label,
      scopes,
      botId: id === "telegram" ? clientId : null,
    };
  } catch {
    return null;
  }
}

function resolveEffectiveEmailProvider(map, env = process.env) {
  const dbSel = (map.email_provider || "").trim();
  const envSel = (env.EMAIL_PROVIDER || "").trim();

  if (SURVIVING_EMAIL_PROVIDERS.includes(dbSel)) {
    return { provider: dbSel, source: "database", retiredSelected: false, legacyImplicit: false };
  }
  if (dbSel === "console") {
    return {
      provider: "console",
      source: "database",
      retiredSelected: false,
      legacyImplicit: false,
    };
  }
  if (dbSel === "cloudflare") {
    if (SURVIVING_EMAIL_PROVIDERS.includes(envSel)) {
      return {
        provider: envSel,
        source: "environment",
        retiredSelected: true,
        legacyImplicit: false,
      };
    }
    if (envSel && envSel !== "cloudflare") {
      return {
        provider: "invalid",
        source: "environment",
        retiredSelected: true,
        legacyImplicit: false,
      };
    }
    return {
      provider: "retired",
      source: "database",
      retiredSelected: true,
      legacyImplicit: false,
    };
  }
  if (dbSel) {
    return {
      provider: "invalid",
      source: "database",
      retiredSelected: false,
      legacyImplicit: false,
    };
  }

  if (SURVIVING_EMAIL_PROVIDERS.includes(envSel)) {
    return {
      provider: envSel,
      source: "environment",
      retiredSelected: false,
      legacyImplicit: false,
    };
  }
  if (envSel === "cloudflare") {
    return {
      provider: "retired",
      source: "environment",
      retiredSelected: true,
      legacyImplicit: false,
    };
  }
  if (envSel === "console") {
    return {
      provider: "console",
      source: "environment",
      retiredSelected: false,
      legacyImplicit: false,
    };
  }
  if (envSel) {
    return {
      provider: "invalid",
      source: "environment",
      retiredSelected: false,
      legacyImplicit: false,
    };
  }

  // Historically implicit Worker installation: never auto-promote dormant SMTP_HOST.
  if ((env.CLOUDFLARE_WORKER_EMAIL_URL || "").trim()) {
    return { provider: "retired", source: "default", retiredSelected: true, legacyImplicit: true };
  }
  if ((map.smtp_host || env.SMTP_HOST || "").trim()) {
    return { provider: "smtp", source: "default", retiredSelected: false, legacyImplicit: false };
  }
  return { provider: "console", source: "default", retiredSelected: false, legacyImplicit: false };
}

function hasLegacyTwilioConfig(map, env = process.env) {
  return (
    LEGACY_SMS_DB_KEYS.some((key) => !!(map[key] || "").trim()) ||
    LEGACY_SMS_ENV_VARS.some((key) => !!(env[key] || "").trim())
  );
}

function resolveEffectiveSmsProvider(map, env = process.env, options = {}) {
  const hasPhase4Schema = options.hasPhase4Schema !== false;
  const dbSel = (map.sms_provider || "").trim();
  const envSel = (env.SMS_PROVIDER || "").trim();

  if (dbSel === "apprise") {
    return {
      provider: "apprise",
      source: "database",
      retiredSelected: false,
      legacyImplicit: false,
    };
  }
  if (dbSel === "twilio") {
    if (envSel === "apprise") {
      return {
        provider: "apprise",
        source: "environment",
        retiredSelected: true,
        legacyImplicit: false,
      };
    }
    if (envSel && envSel !== "twilio") {
      return {
        provider: "invalid",
        source: "environment",
        retiredSelected: true,
        legacyImplicit: false,
      };
    }
    return {
      provider: "retired",
      source: "database",
      retiredSelected: true,
      legacyImplicit: false,
    };
  }
  if (dbSel) {
    return {
      provider: "invalid",
      source: "database",
      retiredSelected: false,
      legacyImplicit: false,
    };
  }

  if (envSel === "apprise") {
    return {
      provider: "apprise",
      source: "environment",
      retiredSelected: false,
      legacyImplicit: false,
    };
  }
  if (envSel === "twilio") {
    return {
      provider: "retired",
      source: "environment",
      retiredSelected: true,
      legacyImplicit: false,
    };
  }
  if (envSel) {
    return {
      provider: "invalid",
      source: "environment",
      retiredSelected: false,
      legacyImplicit: false,
    };
  }

  if (hasPhase4Schema && (map.apprise_sms_url || "").trim()) {
    return {
      provider: "apprise",
      source: "default",
      retiredSelected: false,
      legacyImplicit: false,
    };
  }
  // Historically implicit direct Twilio installation: never auto-promote dormant APPRISE_SMS_URL.
  if (hasLegacyTwilioConfig(map, env)) {
    return { provider: "retired", source: "default", retiredSelected: true, legacyImplicit: true };
  }
  if ((env.APPRISE_SMS_URL || "").trim()) {
    return {
      provider: "apprise",
      source: "default",
      retiredSelected: false,
      legacyImplicit: false,
    };
  }
  return { provider: "none", source: "none", retiredSelected: false, legacyImplicit: false };
}

function normalizeSmtpHost(host) {
  return (host || "").trim().toLowerCase();
}

function matchesEnvironmentSmtpHost(map, host, env = process.env) {
  const envHost = normalizeSmtpHost(env.SMTP_HOST);
  const dbHost = normalizeSmtpHost(map.smtp_host);
  return Boolean(envHost) && normalizeSmtpHost(host) === envHost && (!dbHost || dbHost === envHost);
}

function hasCompleteSmtpCredentials(user, pass) {
  return Boolean(user?.trim()) === Boolean(pass);
}

// Empty means no password was configured. Null means an unusable saved password.
function resolveSmtpPassword(map, host, env = process.env, decodeStrict) {
  const mode = map.smtp_auth_mode;
  if (mode === "none") return "";
  if (mode && mode !== "credentials") return null;
  if (map.smtp_pass) {
    const dbHost = normalizeSmtpHost(map.smtp_host);
    if (!dbHost || normalizeSmtpHost(host) !== dbHost) return null;
    try {
      return (decodeStrict || buildSecretDecoder(map, env))(map.smtp_pass);
    } catch {
      return null;
    }
  }
  if (mode === "credentials" || !env.SMTP_PASS) return "";
  return matchesEnvironmentSmtpHost(map, host, env) ? env.SMTP_PASS : null;
}

function resolveSmtpConfig(map, env = process.env, decodeStrict) {
  const dbHost = (map.smtp_host || "").trim();
  const host = dbHost || (env.SMTP_HOST || "").trim();
  const port = Number.parseInt(map.smtp_port || env.SMTP_PORT || "587", 10);
  if (!host || !Number.isInteger(port) || port < 1 || port > 65535) return null;

  const secure = (map.smtp_secure || env.SMTP_SECURE) === "true";
  const mode = map.smtp_auth_mode;
  if (mode === "none") return { host, port, secure, user: "", pass: undefined };

  let user = (map.smtp_user || "").trim();
  if (!user && !mode && env.SMTP_USER?.trim()) {
    if (!matchesEnvironmentSmtpHost(map, host, env)) return null;
    user = env.SMTP_USER.trim();
  }
  const pass = resolveSmtpPassword(map, host, env, decodeStrict);
  if (pass === null || !hasCompleteSmtpCredentials(user, pass)) return null;
  if ((mode === "credentials" || map.smtp_pass) && !pass) return null;
  return { host, port, secure, user, pass: pass || undefined };
}

function resolveEffectiveDeliveryDetails(map, env = process.env, options = {}) {
  const decrypt =
    options.decodeStrict ||
    buildSecretDecoder(map, env, options.mode === "readiness" ? "readiness" : "runtime");
  const emailSelection = resolveEffectiveEmailProvider(map, env);
  const smsSelection = resolveEffectiveSmsProvider(map, env, options);
  const from = (map.email_from || env.EMAIL_FROM || "RSVP to Me <noreply@example.com>").trim();
  const smtpConfig = resolveSmtpConfig(map, env, decrypt);
  const smtpValid = smtpConfig !== null;

  let cloudflareApiValid = false;
  let cloudflareApiConfig = null;
  const cfAccountId = map.cloudflare_account_id || env.CLOUDFLARE_ACCOUNT_ID || "";
  let cfApiToken = "";
  let cfTokenCorrupt = false;
  if (map.cloudflare_api_token) {
    try {
      cfApiToken = decrypt(map.cloudflare_api_token);
    } catch {
      cfTokenCorrupt = true;
    }
  } else {
    cfApiToken = env.CLOUDFLARE_API_TOKEN || "";
  }
  if (!cfTokenCorrupt && cfApiToken && cloudflareApiSendUrl(cfAccountId)) {
    cloudflareApiValid = true;
    cloudflareApiConfig = { accountId: cfAccountId.trim(), apiToken: cfApiToken };
  }

  const appriseApi = resolveAppriseConfigSync(map, env, decrypt);
  const appriseEmailGateway = resolveGatewayConfigSync("email", map, env, decrypt);
  const appriseEmailValid = !!(appriseEmailGateway && isValidAppriseEmailFrom(from));
  const appriseSmsGateway = resolveGatewayConfigSync("sms", map, env, decrypt);
  const appriseSmsValid = !!appriseSmsGateway;

  let emailOperational = false;
  if (emailSelection.provider === "smtp") emailOperational = smtpValid;
  else if (emailSelection.provider === "cloudflare_api") emailOperational = cloudflareApiValid;
  else if (emailSelection.provider === "apprise") emailOperational = appriseEmailValid;
  else if (emailSelection.provider === "console") emailOperational = options.allowConsole === true;

  const smsEnabled = map.sms_enabled !== "false";
  const smsOperational = smsEnabled && smsSelection.provider === "apprise" && appriseSmsValid;

  return {
    emailSelection,
    smsSelection,
    from,
    smtpValid,
    smtpConfig,
    cloudflareApiValid,
    cloudflareApiConfig,
    appriseApi,
    appriseEmailGateway,
    appriseEmailValid,
    appriseSmsGateway,
    appriseSmsValid,
    emailOperational,
    smsEnabled,
    smsOperational,
    decrypt,
  };
}

function resolveEffectiveAuthRoutesSync(map, env = process.env, options = {}) {
  const details = resolveEffectiveDeliveryDetails(map, env, options);
  const routes = {};

  if (details.emailOperational) {
    if (details.emailSelection.provider === "smtp") {
      routes.email = { kind: "smtp", from: details.from, smtp: details.smtpConfig };
    } else if (details.emailSelection.provider === "cloudflare_api") {
      routes.email = {
        kind: "cloudflare_api",
        from: details.from,
        cloudflare: details.cloudflareApiConfig,
        smtpFallback: details.smtpConfig,
      };
    } else if (details.emailSelection.provider === "apprise") {
      routes.email = {
        kind: "apprise",
        from: details.from,
        gateway: details.appriseEmailGateway,
        smtpFallback: details.smtpConfig,
      };
    } else if (details.emailSelection.provider === "console") {
      routes.email = { kind: "console" };
    }
  }

  if (details.smsOperational) {
    routes.sms = { kind: "apprise", gateway: details.appriseSmsGateway };
  }

  if (details.appriseApi.status === "configured") {
    if (map.signal_enabled !== "false" && map.signal_login !== "false") {
      const signalGateway = resolveGatewayConfigSync("signal", map, env, details.decrypt);
      if (signalGateway)
        routes.signal = { kind: "signal", gateway: signalGateway, api: details.appriseApi };
    }
    const bot = resolveTelegramBotCredentialsSync(map, env, true, details.decrypt);
    if (map.telegram_login !== "false" && bot.status === "configured") {
      routes.telegram = { kind: "telegram", botId: bot.botId, api: details.appriseApi };
    }
    if (map.personal_login !== "false") {
      const adminPersonal = allowedPersonalProviders(map, "ADMIN");
      for (const [service, providerKey] of Object.entries(PRIVATE_PERSONAL_SERVICES)) {
        if (adminPersonal.includes(providerKey)) {
          routes[service] = { kind: "personal", service, providerKey, api: details.appriseApi };
        }
      }
    }
  }

  const rp = passkeyOriginSync(map, env);
  if (rp) routes.passkey = { kind: "passkey", rpID: rp.rpID };

  for (const id of OIDC_PROVIDER_IDS) {
    const provider = resolveOidcProviderSync(id, map, env, details.decrypt);
    if (provider)
      routes[`oidc:${id}`] = { kind: "oidc", id, issuer: provider.issuer, botId: provider.botId };
  }

  return { routes, details };
}

function normalizeLoginSource(service, value) {
  if (!SELF_STARTING_SERVICES.has(service) || typeof value !== "string" || value.length > 150) {
    return null;
  }
  let dest;
  if (service === "email") dest = value.toLowerCase().trim();
  else if (service === "telegram") dest = value.trim();
  else dest = value.trim().replace(/[\s\-().]/g, "");

  if (service === "telegram") return TELEGRAM_PRIVATE_CHAT_ID_PATTERN.test(dest) ? dest : null;
  if (service === "email") return emailSchema.safeParse(dest).success ? dest : null;
  return (service === "signal" ? E164_PHONE_PATTERN : LEGACY_PHONE_PATTERN).test(dest)
    ? dest
    : null;
}

function supportsDestinationSync(map, env = process.env, service, destination, options = {}) {
  const smsSel = resolveEffectiveSmsProvider(map, env, options);
  if (service === "signal" || (service === "sms" && smsSel.provider === "apprise")) {
    return E164_PHONE_PATTERN.test(destination);
  }
  return true;
}

function isSelfStartingMethodUsable(owner, method, map, env, routes, options = {}) {
  if (!method || method.revokedAt) return false;
  const service = method.service;
  if (!SELF_STARTING_SERVICES.has(service) || !routes[service]) return false;
  if (owner.activatedAt && !method.verifiedAt) return false;
  if ((method.kind ?? "delivery") !== "delivery") return false;
  const d = method.delivery;
  if (!d || d.revokedAt || d.channel !== service || !d.destination) return false;
  const dest = d.destination;
  if (normalizeLoginSource(service, dest) !== dest) return false;
  if (!supportsDestinationSync(map, env, service, dest, options)) return false;
  if (service === "email" && dest !== owner.email) return false;
  if (service === "sms" && dest !== owner.phone) return false;
  if (service === "telegram" && (!d.botId || d.botId !== routes.telegram?.botId)) return false;
  return true;
}

function isPersonalLoginMethodUsable(owner, method, map, env, routes, details, options = {}) {
  if (!method || method.revokedAt || !owner.activatedAt || !method.verifiedAt) return false;
  if ((method.kind ?? "delivery") !== "delivery") return false;
  const service = method.service;
  const providerKey = PRIVATE_PERSONAL_SERVICES[service];
  if ((providerKey === "barks" && owner.role !== "ADMIN") || !providerKey || !routes[service])
    return false;
  if (!allowedPersonalProviders(map, owner.role).includes(providerKey)) return false;
  const d = method.delivery;
  if (!d || d.revokedAt || d.channel !== service || !d.connectionId || !d.connectionGeneration) {
    return false;
  }
  const conn = d.connection;
  if (
    !conn ||
    conn.userId !== owner.id ||
    conn.channel !== "apprise" ||
    conn.providerKey !== providerKey ||
    conn.endpointKind !== registry[providerKey].endpointKind ||
    conn.status !== "ACTIVE" ||
    !conn.verifiedAt ||
    conn.revokedAt ||
    conn.generation !== d.connectionGeneration
  ) {
    return false;
  }
  if (details.appriseApi.status !== "configured") return false;
  if (!decodePersonalEndpointSync(conn, details.appriseApi.url, details.decrypt)) return false;
  // Personal endpoints cannot independently start sign-in (lib/auth.ts checks source eligibility).
  return (owner.methods || []).some((m) =>
    isSelfStartingMethodUsable(owner, m, map, env, routes, options)
  );
}

function isAdminMethodUsable(owner, method, map, env, routes, details, options = {}) {
  if (!method || method.revokedAt) return false;
  const kind = method.kind ?? "delivery";
  const service = method.service;
  if (kind === "passkey") {
    return !!(
      owner.activatedAt &&
      method.verifiedAt &&
      service === "passkey" &&
      routes.passkey &&
      method.passkey?.rpId === routes.passkey.rpID
    );
  }
  if (kind === "federated") {
    const f = method.federated;
    return !!(
      owner.activatedAt &&
      method.verifiedAt &&
      f &&
      service === `oidc:${f.provider}` &&
      routes[service] &&
      f.issuer === routes[service].issuer &&
      (f.provider !== "telegram" || (!!f.botId && f.botId === routes[service].botId))
    );
  }
  if (SELF_STARTING_SERVICES.has(service)) {
    return isSelfStartingMethodUsable(owner, method, map, env, routes, options);
  }
  if (Object.hasOwn(PRIVATE_PERSONAL_SERVICES, service)) {
    return isPersonalLoginMethodUsable(owner, method, map, env, routes, details, options);
  }
  return false;
}

function blocksAdminSetup(user) {
  if (!user || user.id === "system" || user.role !== "ADMIN") return false;
  if (user.deletedAt) return false;
  if (user.email == null && user.phone == null && user.name === "Deleted User") return false;
  return true;
}

function isActiveRealAdminRecord(user) {
  return blocksAdminSetup(user) && !user.deletionScheduledAt;
}

function evaluateAdminEligibility(admins, map, env = process.env, options = {}) {
  const { hasPhase5Methods = true } = options;
  const { routes, details } = resolveEffectiveAuthRoutesSync(map, env, options);
  // A scheduled administrator can still sign in to cancel deletion and blocks setup.
  const candidates = (admins || []).filter(
    options.mode === "readiness" ? blocksAdminSetup : isActiveRealAdminRecord
  );
  let pendingAdmins = 0;
  let viablePendingAdmins = 0;

  let viableAdmins = 0;
  let losingAdmins = 0;
  for (const admin of candidates) {
    let viable = false;
    if (!hasPhase5Methods) {
      const validEmail = admin.email ? normalizeLoginSource("email", admin.email) : null;
      const validPhone = admin.phone ? normalizeLoginSource("sms", admin.phone) : null;
      viable = !!(
        (validEmail && routes.email) ||
        (validPhone && routes.sms && supportsDestinationSync(map, env, "sms", validPhone, options))
      );
    } else {
      viable = (admin.methods || []).some((method) =>
        isAdminMethodUsable(admin, method, map, env, routes, details, options)
      );
    }
    if (admin.deletionScheduledAt) {
      pendingAdmins++;
      if (viable) viablePendingAdmins++;
    }
    if (viable) viableAdmins++;
    else losingAdmins++;
  }

  return {
    totalAdmins: candidates.length,
    pendingAdmins,
    viablePendingAdmins,
    viableAdmins,
    losingAdmins,
    hasViableAdmin: viableAdmins > 0,
    routes,
    details,
  };
}

function detectLegacyTransportStatus(map, env = process.env, options = {}) {
  const details = resolveEffectiveDeliveryDetails(map, env, {
    ...options,
    allowConsole: env.NODE_ENV !== "production",
  });

  const legacyEmailDbKeys = LEGACY_EMAIL_DB_KEYS.filter((k) => !!(map[k] || "").trim());
  if ((map.email_provider || "").trim() === "cloudflare")
    legacyEmailDbKeys.unshift("email_provider");
  const legacyEmailEnvVars = LEGACY_EMAIL_ENV_VARS.filter((k) => !!(env[k] || "").trim());
  if ((env.EMAIL_PROVIDER || "").trim() === "cloudflare")
    legacyEmailEnvVars.unshift("EMAIL_PROVIDER");

  const emailHasDb = legacyEmailDbKeys.length > 0;
  const emailHasEnv = legacyEmailEnvVars.length > 0;
  const emailReplacementReady =
    SURVIVING_EMAIL_PROVIDERS.includes(details.emailSelection.provider) && details.emailOperational;

  let emailState = "clean";
  if (emailHasDb || emailHasEnv) {
    if (details.emailSelection.provider === "retired") {
      emailState = "retired_selected";
    } else if (!emailReplacementReady) {
      emailState = "replacement_missing";
    } else if (emailHasDb) {
      emailState = "replacement_ready";
    } else {
      emailState = "env_only";
    }
  }

  const legacySmsDbKeys = LEGACY_SMS_DB_KEYS.filter((k) => !!(map[k] || "").trim());
  if ((map.sms_provider || "").trim() === "twilio") legacySmsDbKeys.unshift("sms_provider");
  const legacySmsEnvVars = LEGACY_SMS_ENV_VARS.filter((k) => !!(env[k] || "").trim());
  if ((env.SMS_PROVIDER || "").trim() === "twilio") legacySmsEnvVars.unshift("SMS_PROVIDER");

  const smsHasDb = legacySmsDbKeys.length > 0;
  const smsHasEnv = legacySmsEnvVars.length > 0;
  const smsReplacementReady =
    details.smsSelection.provider === "apprise" && details.appriseSmsValid;

  let smsState = "clean";
  if (smsHasDb || smsHasEnv) {
    if (details.smsSelection.provider === "retired") {
      smsState = "retired_selected";
    } else if (!smsReplacementReady) {
      smsState = "replacement_missing";
    } else if (smsHasDb) {
      smsState = "replacement_ready";
    } else {
      smsState = "env_only";
    }
  }

  return {
    email: {
      channel: "email",
      hasLegacyDb: emailHasDb,
      legacyDbKeys: legacyEmailDbKeys,
      hasLegacyEnv: emailHasEnv,
      legacyEnvVars: legacyEmailEnvVars,
      retiredSelectorActive: details.emailSelection.retiredSelected,
      legacyImplicit: details.emailSelection.legacyImplicit,
      effectiveProvider: details.emailSelection.provider,
      providerSource: details.emailSelection.source,
      replacementReady: emailReplacementReady,
      state: emailState,
    },
    sms: {
      channel: "sms",
      hasLegacyDb: smsHasDb,
      legacyDbKeys: legacySmsDbKeys,
      hasLegacyEnv: smsHasEnv,
      legacyEnvVars: legacySmsEnvVars,
      retiredSelectorActive: details.smsSelection.retiredSelected,
      legacyImplicit: details.smsSelection.legacyImplicit,
      effectiveProvider: details.smsSelection.provider,
      providerSource: details.smsSelection.source,
      replacementReady: smsReplacementReady,
      state: smsState,
    },
  };
}

function configDigestValue(secret, domain, ...values) {
  const salt = createHmac("sha256", secret).update(`config-digest:salt:v1:${domain}`).digest();
  return crypto.scryptSync(JSON.stringify([domain, ...values]), salt, 32).toString("hex");
}

function encryptConfigValue(text, secret) {
  if (!text) return "";
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const key = crypto.scryptSync(secret, salt, 32);
  const cipher = createCipheriv(ALGORITHM, key, iv);
  cipher.setAAD(AAD);
  let encrypted = cipher.update(text, "utf8", "hex");
  encrypted += cipher.final("hex");
  return `v2:${salt.toString("hex")}:${iv.toString("hex")}:${cipher.getAuthTag().toString("hex")}:${encrypted}`;
}

module.exports = {
  LEGACY_EMAIL_DB_KEYS,
  LEGACY_EMAIL_ENV_VARS,
  LEGACY_SMS_DB_KEYS,
  LEGACY_SMS_ENV_VARS,
  SURVIVING_EMAIL_PROVIDERS,
  SURVIVING_SMS_PROVIDERS,
  CONFIG_SECRET_KEYS,
  isPublicAddress,
  getConfigEncryptionSecret,
  decryptConfigStrictValue,
  decodePreConversionSecret,
  buildSecretDecoder,
  cloudflareApiSendUrl,
  isAllowedPlaintextAppriseHost,
  validateAppriseApiUrl,
  encodeAppriseBasicAuth,
  resolveAppriseConfigSync,
  validateGateway,
  resolveGatewayConfigSync,
  isValidAppriseEmailFrom,
  resolveTelegramBotCredentialsSync,
  allowedPersonalProviders,
  decodePersonalEndpointSync,
  passkeyOriginSync,
  safeOidcEndpoint,
  resolveOidcProviderSync,
  resolveEffectiveEmailProvider,
  resolveEffectiveSmsProvider,
  matchesEnvironmentSmtpHost,
  hasCompleteSmtpCredentials,
  resolveSmtpPassword,
  resolveSmtpConfig,
  resolveEffectiveDeliveryDetails,
  resolveEffectiveAuthRoutesSync,
  normalizeLoginSource,
  supportsDestinationSync,
  isSelfStartingMethodUsable,
  isPersonalLoginMethodUsable,
  isAdminMethodUsable,
  isActiveRealAdminRecord,
  evaluateAdminEligibility,
  detectLegacyTransportStatus,
  configDigestValue,
  encryptConfigValue,
};
