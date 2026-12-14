// SEC-7 — SSRF scanner bypass / loopback & private range evasion.
//
// Bug (found 2026-07, security review): outbound SSRF checks only blocked basic
//   strings like "127.0.0.1" and "10.", leaving other loopback subnets (127.0.0.2),
//   IPv6 local subnets (fc00::/7, fe80::/10), carrier-grade NAT ranges (100.64.0.0/10),
//   and IPv4-mapped IPv6 ranges accessible, which could allow SSRF bypasses.
//
// Fix: Enforce public-unicast IP classification across all reserved IPv4 and IPv6
//   subnets in `lib/public-address.ts` and `lib/delivery-policy.cjs` (`isPublicAddress`),
//   covering surviving OIDC HTTPS endpoints (`safeOidcEndpoint`).

import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import { isPublicAddress } from "@/lib/public-address";

const requirePolicy = createRequire(import.meta.url);
const { safeOidcEndpoint } = requirePolicy("../../lib/delivery-policy.cjs") as {
  safeOidcEndpoint: (url: URL, env?: Record<string, string | undefined>) => boolean;
};

describe("SEC-7 / SSRF: URL and IP range hardening", () => {
  it("allows public IPv4/IPv6 addresses and safe public OIDC HTTPS endpoints", () => {
    expect(isPublicAddress("1.1.1.1")).toBe(true);
    expect(isPublicAddress("172.15.255.255")).toBe(true);
    expect(isPublicAddress("172.32.0.1")).toBe(true);
    expect(isPublicAddress("100.63.255.255")).toBe(true);
    expect(isPublicAddress("100.128.0.1")).toBe(true);
    expect(isPublicAddress("198.17.255.255")).toBe(true);
    expect(isPublicAddress("198.20.0.1")).toBe(true);
    expect(safeOidcEndpoint(new URL("https://accounts.google.com"))).toBe(true);
    expect(safeOidcEndpoint(new URL("https://1.1.1.1/oidc"))).toBe(true);
  });

  it("blocks non-HTTPS protocols, credentials, fragments, and local hostnames", () => {
    expect(safeOidcEndpoint(new URL("http://example.com"))).toBe(false);
    expect(safeOidcEndpoint(new URL("https://user:pass@example.com"))).toBe(false);
    expect(safeOidcEndpoint(new URL("https://example.com/#frag"))).toBe(false);
    expect(safeOidcEndpoint(new URL("https://localhost/oidc"))).toBe(false);
    expect(safeOidcEndpoint(new URL("https://my-local-server.local/oidc"))).toBe(false);
  });

  it("blocks loopback IPv4 ranges (127.0.0.0/8) and unspecified 0.0.0.0/8", () => {
    expect(isPublicAddress("127.0.0.1")).toBe(false);
    expect(isPublicAddress("127.0.0.2")).toBe(false);
    expect(isPublicAddress("127.255.255.254")).toBe(false);
    expect(isPublicAddress("0.0.0.0")).toBe(false);
    expect(safeOidcEndpoint(new URL("https://127.0.0.1/oidc"))).toBe(false);
    expect(safeOidcEndpoint(new URL("https://127.0.0.2/oidc"))).toBe(false);
  });

  it("blocks private IPv4 ranges (Class A, B, C)", () => {
    expect(isPublicAddress("10.0.0.1")).toBe(false);
    expect(isPublicAddress("10.255.255.255")).toBe(false);
    expect(isPublicAddress("172.16.0.1")).toBe(false);
    expect(isPublicAddress("172.31.255.254")).toBe(false);
    expect(isPublicAddress("192.168.0.1")).toBe(false);
    expect(isPublicAddress("192.168.255.254")).toBe(false);
  });

  it("blocks link-local IPv4 (169.254.0.0/16), CGNAT (100.64.0.0/10), and benchmark ranges", () => {
    expect(isPublicAddress("169.254.169.254")).toBe(false);
    expect(isPublicAddress("169.254.0.1")).toBe(false);
    expect(isPublicAddress("100.64.0.1")).toBe(false);
    expect(isPublicAddress("100.127.255.255")).toBe(false);
    expect(isPublicAddress("198.18.0.1")).toBe(false);
    expect(isPublicAddress("198.19.255.255")).toBe(false);
  });

  it("blocks loopback, unique local (fc00::/7), link-local (fe80::/10), and IPv4-mapped IPv6", () => {
    expect(isPublicAddress("::1")).toBe(false);
    expect(isPublicAddress("0:0:0:0:0:0:0:1")).toBe(false);
    expect(isPublicAddress("::")).toBe(false);
    expect(isPublicAddress("fc00::1")).toBe(false);
    expect(isPublicAddress("fdff:ffff:ffff:ffff::1")).toBe(false);
    expect(isPublicAddress("fe80::1")).toBe(false);
    expect(isPublicAddress("::ffff:127.0.0.1")).toBe(false);
    expect(isPublicAddress("::ffff:192.168.1.1")).toBe(false);
    expect(safeOidcEndpoint(new URL("https://[::1]/oidc"))).toBe(false);
    expect(safeOidcEndpoint(new URL("https://[::ffff:127.0.0.1]/oidc"))).toBe(false);
  });
});
