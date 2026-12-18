/* eslint-disable @typescript-eslint/no-require-imports */
// Network boundary and URL safety policy shared by runtime adapters, OIDC
// transport pinning, and standalone readiness/policy scripts.
// Must remain plain CommonJS using only Node built-ins.
const { BlockList, isIP } = require("node:net");

const SINGLE_LABEL_SERVICE_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const DEFAULT_TRUSTED_PLAINTEXT_HOSTS = new Set(["localhost", "apprise"]);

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

const oidcPrivateRanges = new BlockList();
oidcPrivateRanges.addSubnet("10.0.0.0", 8);
oidcPrivateRanges.addSubnet("172.16.0.0", 12);
oidcPrivateRanges.addSubnet("192.168.0.0", 16);
oidcPrivateRanges.addSubnet("fc00::", 7, "ipv6");

// Public unicast IP check shared between SSRF guards and OIDC transport pinning.
const nonPublicIpv4 = new BlockList();
for (const [network, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
]) {
  nonPublicIpv4.addSubnet(network, prefix);
}
const globalIpv6 = new BlockList();
globalIpv6.addSubnet("2000::", 3, "ipv6");
const nonPublicIpv6 = new BlockList();
nonPublicIpv6.addSubnet("2001::", 23, "ipv6");
nonPublicIpv6.addSubnet("2001:db8::", 32, "ipv6");
nonPublicIpv6.addSubnet("2002::", 16, "ipv6");
nonPublicIpv6.addSubnet("3fff::", 20, "ipv6");

function isPublicAddress(address) {
  const family = isIP(address);
  if (family === 4) return !nonPublicIpv4.check(address);
  return family === 6 && globalIpv6.check(address, "ipv6") && !nonPublicIpv6.check(address, "ipv6");
}

function getTrustedPlaintextHosts(env = process.env) {
  const hosts = new Set(DEFAULT_TRUSTED_PLAINTEXT_HOSTS);
  const rawExtra = env.APPRISE_TRUSTED_PLAINTEXT_HOSTS;
  if (!rawExtra) return hosts;
  for (const entry of rawExtra.split(",")) {
    const normalized = entry.trim().toLowerCase();
    if (normalized && SINGLE_LABEL_SERVICE_PATTERN.test(normalized)) {
      hosts.add(normalized);
    }
  }
  return hosts;
}

/**
 * Classify a URL hostname strictly by its literal string value (never DNS),
 * permitting plaintext `http://` only for loopback, RFC 1918 / ULA, `apprise`,
 * or single-label hostnames explicitly listed in `APPRISE_TRUSTED_PLAINTEXT_HOSTS`.
 */
function isAllowedPlaintextAppriseHost(hostname, env = process.env) {
  const lower = hostname.trim().toLowerCase();
  const unwrapped = lower.startsWith("[") && lower.endsWith("]") ? lower.slice(1, -1) : lower;
  if (!unwrapped) return false;
  const ipFamily = isIP(unwrapped);
  if (ipFamily === 4) return allowedPlaintextIpv4.check(unwrapped, "ipv4");
  if (ipFamily === 6) return allowedPlaintextIpv6.check(unwrapped, "ipv6");
  return getTrustedPlaintextHosts(env).has(unwrapped);
}

/**
 * Validate and normalize `apprise_api_url` / `APPRISE_API_URL`.
 * External non-private endpoints must use `https://`.
 */
function validateAppriseApiUrl(rawUrl, env = process.env) {
  const trimmed = String(rawUrl || "").trim();
  if (!trimmed) return { ok: false, reason: "invalid_url" };
  let parsed;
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
  if (parsed.protocol === "http:" && !isAllowedPlaintextAppriseHost(parsed.hostname, env)) {
    return { ok: false, reason: "insecure_url" };
  }
  const normalizedPath = parsed.pathname.replace(/\/+$/, "");
  return { ok: true, url: `${parsed.origin}${normalizedPath}` };
}

/** Encode `username:password` into an HTTP Basic Authorization header. */
function encodeAppriseBasicAuth(rawAuth) {
  if (!rawAuth || /[\r\n\0]/.test(rawAuth)) return { ok: false, reason: "invalid_auth" };
  const separatorIndex = rawAuth.indexOf(":");
  if (separatorIndex < 1) return { ok: false, reason: "invalid_auth" };
  return { ok: true, header: `Basic ${Buffer.from(rawAuth, "utf8").toString("base64")}` };
}

function oidcPrivateOrigin(url, env = process.env) {
  const trusted = env.OIDC_PRIVATE_ORIGIN?.trim();
  return trusted === url.origin || trusted === url.origin + "/";
}

function permittedOidcAddress(url, address, env = process.env) {
  const family = isIP(address);
  if (!family) return false;
  return (
    isPublicAddress(address) ||
    (oidcPrivateOrigin(url, env) &&
      oidcPrivateRanges.check(address, family === 6 ? "ipv6" : "ipv4") &&
      !address.toLowerCase().includes(":ffff:"))
  );
}

function safeOidcEndpoint(url, env = process.env) {
  if (url.protocol !== "https:" || url.username || url.password || url.hash) return false;
  if (url.port && !oidcPrivateOrigin(url, env)) return false;
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (isIP(host)) return permittedOidcAddress(url, host, env);
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".")) return false;
  return oidcPrivateOrigin(url, env) || (host.includes(".") && !host.endsWith(".local"));
}

module.exports = {
  isPublicAddress,
  isAllowedPlaintextAppriseHost,
  validateAppriseApiUrl,
  encodeAppriseBasicAuth,
  oidcPrivateOrigin,
  permittedOidcAddress,
  safeOidcEndpoint,
};
