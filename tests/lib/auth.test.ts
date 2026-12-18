import "@/tests/helpers/english-request-locale";
import { fixture, resetProof, token } from "@/tests/helpers/login-fixture";
import { describe, it, expect, beforeEach } from "vitest";
import {
  createLoginChallenge,
  isSafeRedirect,
  verifySignInCode,
  isOpenRegistrationActive,
  registerHost,
} from "@/lib/auth";
import { verifyMagicToken } from "@/tests/helpers/auth";
import { hashToken } from "@/lib/hash";
import { digest, normalizeSource } from "@/lib/login-methods";
beforeEach(() => resetProof());
describe("isSafeRedirect", () => {
  it("accepts a normal relative path", () => {
    expect(isSafeRedirect("/e/panton-wine-night")).toBe(true);
  });

  it("accepts a relative path with query string", () => {
    expect(isSafeRedirect("/e/slug?foo=bar")).toBe(true);
  });

  it("rejects a protocol-relative URL", () => {
    expect(isSafeRedirect("//evil.com")).toBe(false);
  });

  it("rejects a backslash-prefixed path (browser normalises to //)", () => {
    expect(isSafeRedirect("/\\evil.com")).toBe(false);
  });

  it("rejects an absolute http URL", () => {
    expect(isSafeRedirect("http://evil.com")).toBe(false);
  });

  it("rejects an absolute https URL", () => {
    expect(isSafeRedirect("https://evil.com")).toBe(false);
  });

  it("rejects a javascript: URI", () => {
    expect(isSafeRedirect("javascript:alert(1)")).toBe(false);
  });

  it("rejects an empty string", () => {
    expect(isSafeRedirect("")).toBe(false);
  });

  it("rejects a bare domain with no leading slash", () => {
    expect(isSafeRedirect("evil.com")).toBe(false);
  });

  it.each([
    "/\t/evil.com",
    "/\n/evil.com",
    "/\r/evil.com",
    "/\t\\evil.com",
    "/e/\u0000x",
    "/e/\u007f",
  ])("rejects control characters the URL parser strips or normalises: %j", (path) => {
    expect(isSafeRedirect(path)).toBe(false);
  });

  it("rejects a backslash anywhere in the path", () => {
    expect(isSafeRedirect("/e\\slug")).toBe(false);
  });

  it("accepts encoded characters and spaces that stay on the same origin", () => {
    expect(isSafeRedirect("/e/my%20slug?q=a b#rsvp")).toBe(true);
  });
});

describe("service-qualified credentials", () => {
  it.each([
    ["sms", " +1 (555) 012-3456 ", "+15550123456"],
    ["email", " USER@example.com ", "user@example.com"],
    ["signal", "555-0123", null],
    ["telegram", "-1234567", null],
    ["pushover", "123456", null],
  ])("validates %s identifiers", (service, value, expected) =>
    expect(normalizeSource(service, value)).toBe(expected)
  );
  it.each(["/events?q=1", "https://other.test", "//other.test", undefined])(
    "stores the hashed pair and safe redirect %s",
    async (redirect) => {
      const before = Date.now();
      const proof = (await createLoginChallenge(fixture.user.email, redirect))!;
      const url = new URL(proof.link);
      expect(url.searchParams.get("redirect")).toBe(redirect === "/events?q=1" ? redirect : null);
      expect(proof.record.token).toBe(hashToken(url.searchParams.get("token")!));
      expect(proof.code).toMatch(/^\d{6}$/);
      expect(proof.record.codeHash).toBe(digest("LOGIN", proof.record.flowId!, proof.code));
      expect(proof.record.codeHash).not.toBe(hashToken(proof.code));
      expect(proof.record.expiresAt.getTime()).toBeGreaterThanOrEqual(before + 900000);
      expect(proof.record.expiresAt.getTime()).toBeLessThanOrEqual(Date.now() + 900000);
      expect(fixture.store.magicToken.updateMany).toHaveBeenCalled();
    }
  );
  it("rejects missing proof, wrong identifier, flow substitution and exhausted attempts", async () => {
    const { stored } = fixture;
    expect(await verifySignInCode("other@example.com", "012345", stored.flowId)).toBe(false);
    expect(await verifySignInCode(stored.destination, "012345")).toBe(false);
    stored.codeAttempts = 5;
    expect(await verifySignInCode(stored.destination, "012345", stored.flowId)).toBe(false);
    expect(await verifyMagicToken(token)).toBe(false);
    expect(fixture.write).not.toHaveBeenCalled();
  });
  it("rejects both credentials if another writer wins", async () => {
    fixture.store.magicToken.updateMany.mockResolvedValue({ count: 0 });
    expect(await verifySignInCode(fixture.user.email, "012345", fixture.stored.flowId)).toBe(false);
    expect(await verifyMagicToken(token)).toBe(false);
    expect(fixture.store.session.create).not.toHaveBeenCalled();
  });
  it.each(["true", "false"])("honors registration setting %s", async (value) => {
    fixture.store.systemConfig.findUnique.mockResolvedValue({ value });
    expect(await isOpenRegistrationActive()).toBe(value === "true");
    if (value === "false")
      expect((await registerHost(fixture.user.email, "Owner", "unknown")).success).toBe(false);
  });
});
