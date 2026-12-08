import "server-only";
import { BlockList, isIP } from "node:net";
import { getSystemConfigMap } from "@/lib/config";
import { decryptConfigStrict } from "@/lib/crypto";
import { logger, safeErrorFields } from "@/lib/logger";

const SINGLE_LABEL_SERVICE_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const DEFAULT_TRUSTED_PLAINTEXT_HOSTS = new Set(["localhost", "apprise"]);

function getTrustedPlaintextHosts(): Set<string> {
  const hosts = new Set(DEFAULT_TRUSTED_PLAINTEXT_HOSTS);
  const rawExtra = process.env.APPRISE_TRUSTED_PLAINTEXT_HOSTS;
  if (!rawExtra) return hosts;
  for (const entry of rawExtra.split(",")) {
    const normalized = entry.trim().toLowerCase();
    if (normalized && SINGLE_LABEL_SERVICE_PATTERN.test(normalized)) {
      hosts.add(normalized);
    }
  }
  return hosts;
}

const allowedPlaintextIpv4 = new BlockList();
allowedPlaintextIpv4.addSubnet("127.0.0.0", 8, "ipv4");
allowedPlaintextIpv4.addSubnet("10.0.0.0", 8, "ipv4");
allowedPlaintextIpv4.addSubnet("172.16.0.0", 12, "ipv4");
allowedPlaintextIpv4.addSubnet("192.168.0.0", 16, "ipv4");

const allowedPlaintextIpv6 = new BlockList();
allowedPlaintextIpv6.addAddress("::1", "ipv6");
allowedPlaintextIpv6.addSubnet("fc00::", 7, "ipv6");
allowedPlaintextIpv6.addSubnet("::ffff:127.0.0.0", 104, "ipv6");
allowedPlaintextIpv6.addSubnet("::ffff:10.0.0.0", 104, "ipv6");
allowedPlaintextIpv6.addSubnet("::ffff:172.16.0.0", 108, "ipv6");
allowedPlaintextIpv6.addSubnet("::ffff:192.168.0.0", 112, "ipv6");

export type AppriseUrlValidationResult =
  { ok: true; url: string } | { ok: false; reason: "invalid_url" | "insecure_url" };

export type AppriseAuthEncodingResult =
  { ok: true; header: string } | { ok: false; reason: "invalid_auth" };

export type ResolvedAppriseConfig =
  | { status: "unconfigured" }
  | { status: "invalid"; reason: "invalid_url" | "insecure_url" | "invalid_auth" }
  | { status: "configured"; url: string; authHeader?: string };

/**
 * Classify a URL hostname strictly by its literal string value (never DNS),
 * permitting plaintext `http://` only for loopback, RFC 1918 / ULA, `apprise`,
 * or single-label hostnames explicitly listed in `APPRISE_TRUSTED_PLAINTEXT_HOSTS`.
 */
export function isAllowedPlaintextAppriseHost(hostname: string): boolean {
  const lower = hostname.trim().toLowerCase();
  const unwrapped = lower.startsWith("[") && lower.endsWith("]") ? lower.slice(1, -1) : lower;
  if (!unwrapped) return false;

  const ipFamily = isIP(unwrapped);
  if (ipFamily === 4) {
    return allowedPlaintextIpv4.check(unwrapped, "ipv4");
  }
  if (ipFamily === 6) {
    return allowedPlaintextIpv6.check(unwrapped, "ipv6");
  }
  return getTrustedPlaintextHosts().has(unwrapped);
}

/**
 * Validate and normalize `apprise_api_url` / `APPRISE_API_URL`.
 * External non-private endpoints must use `https://`.
 */
export function validateAppriseApiUrl(rawUrl: string): AppriseUrlValidationResult {
  const trimmed = rawUrl.trim();
  if (!trimmed) return { ok: false, reason: "invalid_url" };

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, reason: "invalid_url" };
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { ok: false, reason: "invalid_url" };
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash || !parsed.hostname) {
    return { ok: false, reason: "invalid_url" };
  }
  if (parsed.protocol === "http:" && !isAllowedPlaintextAppriseHost(parsed.hostname)) {
    return { ok: false, reason: "insecure_url" };
  }

  const normalizedPath = parsed.pathname.replace(/\/+$/, "");
  return { ok: true, url: `${parsed.origin}${normalizedPath}` };
}

/**
 * Encode `username:password` into an HTTP Basic Authorization header.
 */
export function encodeAppriseBasicAuth(rawAuth: string): AppriseAuthEncodingResult {
  if (!rawAuth || /[\r\n\0]/.test(rawAuth)) {
    return { ok: false, reason: "invalid_auth" };
  }
  const separatorIndex = rawAuth.indexOf(":");
  if (separatorIndex < 1) {
    return { ok: false, reason: "invalid_auth" };
  }
  return {
    ok: true,
    header: `Basic ${Buffer.from(rawAuth, "utf8").toString("base64")}`,
  };
}

/**
 * Resolve Apprise sidecar URL and Basic Auth credentials with DB-over-env precedence.
 * Corrupt encrypted DB credentials fail closed as `invalid` rather than dropping auth.
 */
export async function resolveAppriseConfig(
  configMap?: Record<string, string>
): Promise<ResolvedAppriseConfig> {
  const map = configMap ?? (await getSystemConfigMap());
  const dbRawUrl = (map.apprise_api_url || "").trim();
  const envRawUrl = (process.env.APPRISE_API_URL || "").trim();
  const rawUrl = dbRawUrl || envRawUrl;
  if (!rawUrl) {
    return { status: "unconfigured" };
  }

  const urlResult = validateAppriseApiUrl(rawUrl);
  if (!urlResult.ok) {
    return { status: "invalid", reason: urlResult.reason };
  }

  let rawAuth = "";
  const storedAuth = map.apprise_api_auth;
  if (storedAuth) {
    try {
      rawAuth = decryptConfigStrict(storedAuth);
    } catch (error) {
      logger.warn("apprise.config.invalid_auth", safeErrorFields(error));
      return { status: "invalid", reason: "invalid_auth" };
    }
    const boundRawUrl = (map.apprise_api_auth_url || "").trim();
    const boundUrlResult = boundRawUrl ? validateAppriseApiUrl(boundRawUrl) : null;
    if (!boundUrlResult?.ok || boundUrlResult.url !== urlResult.url) {
      rawAuth = "";
    }
  } else {
    const envUrlResult = envRawUrl ? validateAppriseApiUrl(envRawUrl) : null;
    const urlMatchesEnv =
      !dbRawUrl || (envUrlResult?.ok === true && envUrlResult.url === urlResult.url);
    rawAuth = urlMatchesEnv ? process.env.APPRISE_API_AUTH || "" : "";
  }

  if (!rawAuth) {
    return { status: "configured", url: urlResult.url };
  }

  const encoded = encodeAppriseBasicAuth(rawAuth);
  if (!encoded.ok) {
    return { status: "invalid", reason: "invalid_auth" };
  }

  return {
    status: "configured",
    url: urlResult.url,
    authHeader: encoded.header,
  };
}
