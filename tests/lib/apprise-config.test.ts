import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { encryptConfig } from "@/lib/crypto";

const configState = vi.hoisted(() => ({ map: {} as Record<string, string> }));

vi.mock("@/lib/config", () => ({
  getSystemConfigMap: async () => configState.map,
}));

import {
  encodeAppriseBasicAuth,
  isAllowedPlaintextAppriseHost,
  resolveAppriseConfig,
  validateAppriseApiUrl,
} from "@/lib/apprise/config";

describe("lib/apprise/config.ts", () => {
  beforeEach(() => {
    configState.map = {};
    vi.stubEnv("ENCRYPTION_KEY", "apprise-config-test-key-at-least-32-chars");
    vi.stubEnv("APPRISE_API_URL", "");
    vi.stubEnv("APPRISE_API_AUTH", "");
    vi.stubEnv("APPRISE_TRUSTED_PLAINTEXT_HOSTS", "");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  describe("literal hostname classification", () => {
    it.each([
      "localhost",
      "127.0.0.1",
      "127.0.1.5",
      "::1",
      "[::1]",
      "::ffff:127.0.0.1",
      "10.0.0.5",
      "172.16.0.1",
      "172.31.255.254",
      "192.168.1.10",
      "fc00::1",
      "fd12:3456:789a::1",
      "apprise",
    ])("allows plaintext HTTP for %s", (host) => {
      expect(isAllowedPlaintextAppriseHost(host)).toBe(true);
    });

    it.each([
      "",
      "example.com",
      "apprise.local",
      "apprise-api",
      "evil",
      "metadata",
      "localhost.",
      "127.0.0.1.nip.io",
      "169.254.169.254",
      "100.64.0.1",
      "172.15.255.255",
      "172.32.0.1",
      "0.0.0.0",
      "8.8.8.8",
      "fe80::1",
      "2001:4860:4860::8888",
      "-bad-service",
    ])("rejects plaintext HTTP for %s", (host) => {
      expect(isAllowedPlaintextAppriseHost(host)).toBe(false);
    });

    it("permits only valid single-label hostnames explicitly listed in APPRISE_TRUSTED_PLAINTEXT_HOSTS", () => {
      vi.stubEnv(
        "APPRISE_TRUSTED_PLAINTEXT_HOSTS",
        "apprise-api, notify-sidecar, evil.example.com"
      );
      expect(isAllowedPlaintextAppriseHost("apprise-api")).toBe(true);
      expect(isAllowedPlaintextAppriseHost("notify-sidecar")).toBe(true);
      expect(isAllowedPlaintextAppriseHost("evil.example.com")).toBe(false);
      expect(isAllowedPlaintextAppriseHost("other-host")).toBe(false);
    });
  });

  describe("validateAppriseApiUrl", () => {
    it("accepts and normalizes valid local HTTP and external HTTPS URLs", () => {
      expect(validateAppriseApiUrl("http://apprise:8000/")).toEqual({
        ok: true,
        url: "http://apprise:8000",
      });
      expect(validateAppriseApiUrl("  http://127.0.0.1:8000/sub/  ")).toEqual({
        ok: true,
        url: "http://127.0.0.1:8000/sub",
      });
      expect(validateAppriseApiUrl("http://[::1]:8000/")).toEqual({
        ok: true,
        url: "http://[::1]:8000",
      });
      expect(validateAppriseApiUrl("http://[::ffff:127.0.0.1]:8000")).toEqual({
        ok: true,
        url: "http://[::ffff:7f00:1]:8000",
      });
      expect(validateAppriseApiUrl("https://notify.example.com/apprise/")).toEqual({
        ok: true,
        url: "https://notify.example.com/apprise",
      });
    });

    it("rejects external plaintext HTTP and DNS-rebinding multi-label hosts", () => {
      expect(validateAppriseApiUrl("http://notify.example.com")).toEqual({
        ok: false,
        reason: "insecure_url",
      });
      expect(validateAppriseApiUrl("http://127.0.0.1.nip.io:8000")).toEqual({
        ok: false,
        reason: "insecure_url",
      });
      expect(validateAppriseApiUrl("http://169.254.169.254")).toEqual({
        ok: false,
        reason: "insecure_url",
      });
      expect(validateAppriseApiUrl("http://apprise.internal:8000")).toEqual({
        ok: false,
        reason: "insecure_url",
      });
    });

    it("rejects malformed URLs, embedded credentials, query strings, and non-HTTP schemes", () => {
      expect(validateAppriseApiUrl("")).toEqual({ ok: false, reason: "invalid_url" });
      expect(validateAppriseApiUrl("ftp://apprise:8000")).toEqual({
        ok: false,
        reason: "invalid_url",
      });
      expect(validateAppriseApiUrl("https://user:pass@notify.example.com")).toEqual({
        ok: false,
        reason: "invalid_url",
      });
      expect(validateAppriseApiUrl("https://notify.example.com?x=1")).toEqual({
        ok: false,
        reason: "invalid_url",
      });
      expect(validateAppriseApiUrl("https://notify.example.com#frag")).toEqual({
        ok: false,
        reason: "invalid_url",
      });
    });
  });

  describe("encodeAppriseBasicAuth", () => {
    it("encodes valid username:password values including colons in the password", () => {
      expect(encodeAppriseBasicAuth("alice:p@ss:word")).toEqual({
        ok: true,
        header: `Basic ${Buffer.from("alice:p@ss:word").toString("base64")}`,
      });
    });

    it.each(["", "nocolon", ":missinguser", "user:bad\r\nheader", "user:bad\0"])(
      "rejects invalid Basic Auth input %j",
      (raw) => {
        expect(encodeAppriseBasicAuth(raw)).toEqual({ ok: false, reason: "invalid_auth" });
      }
    );
  });

  describe("resolveAppriseConfig", () => {
    it("returns unconfigured when neither DB nor env URL is set", async () => {
      await expect(resolveAppriseConfig()).resolves.toEqual({ status: "unconfigured" });
    });

    it("gives DB precedence over env and decrypts apprise_api_auth", async () => {
      vi.stubEnv("APPRISE_API_URL", "http://env-apprise:8000");
      vi.stubEnv("APPRISE_API_AUTH", "envuser:envpass");
      configState.map = {
        apprise_api_url: "https://db-apprise.example.com/",
        apprise_api_auth: encryptConfig("dbuser:dbpass"),
        apprise_api_auth_url: "https://db-apprise.example.com",
      };

      await expect(resolveAppriseConfig()).resolves.toEqual({
        status: "configured",
        url: "https://db-apprise.example.com",
        authHeader: `Basic ${Buffer.from("dbuser:dbpass").toString("base64")}`,
      });
    });

    it("falls back to env when DB settings are absent", async () => {
      vi.stubEnv("APPRISE_API_URL", "http://apprise:8000/");
      vi.stubEnv("APPRISE_API_AUTH", "envuser:envpass");

      await expect(resolveAppriseConfig()).resolves.toEqual({
        status: "configured",
        url: "http://apprise:8000",
        authHeader: `Basic ${Buffer.from("envuser:envpass").toString("base64")}`,
      });
    });

    it("fails closed without falling back to env when DB auth ciphertext is corrupt", async () => {
      vi.spyOn(console, "warn").mockImplementation(() => {});
      vi.stubEnv("APPRISE_API_AUTH", "envuser:envpass");
      configState.map = {
        apprise_api_url: "http://apprise:8000",
        apprise_api_auth: "corrupt-ciphertext",
      };

      await expect(resolveAppriseConfig()).resolves.toEqual({
        status: "invalid",
        reason: "invalid_auth",
      });
    });

    it("returns invalid when URL violates transport policy", async () => {
      configState.map = { apprise_api_url: "http://public.example.com" };
      await expect(resolveAppriseConfig()).resolves.toEqual({
        status: "invalid",
        reason: "insecure_url",
      });
    });

    it("does not forward env APPRISE_API_AUTH when DB apprise_api_url overrides to a different host or env URL is unset", async () => {
      vi.stubEnv("APPRISE_API_URL", "http://apprise:8000");
      vi.stubEnv("APPRISE_API_AUTH", "envuser:envpass");
      configState.map = {
        apprise_api_url: "https://other-apprise.example.com",
      };

      await expect(resolveAppriseConfig()).resolves.toEqual({
        status: "configured",
        url: "https://other-apprise.example.com",
      });

      vi.stubEnv("APPRISE_API_URL", "");
      configState.map = {
        apprise_api_url: "https://db-only.example.com",
      };
      await expect(resolveAppriseConfig()).resolves.toEqual({
        status: "configured",
        url: "https://db-only.example.com",
      });
    });

    it("retains env APPRISE_API_AUTH when DB apprise_api_url normalizes to the same URL as env APPRISE_API_URL", async () => {
      vi.stubEnv("APPRISE_API_URL", "http://apprise:8000");
      vi.stubEnv("APPRISE_API_AUTH", "envuser:envpass");
      configState.map = {
        apprise_api_url: "http://apprise:8000/",
      };

      await expect(resolveAppriseConfig()).resolves.toEqual({
        status: "configured",
        url: "http://apprise:8000",
        authHeader: `Basic ${Buffer.from("envuser:envpass").toString("base64")}`,
      });
    });

    it("drops stored DB apprise_api_auth when apprise_api_auth_url is missing or bound to another endpoint", async () => {
      configState.map = {
        apprise_api_url: "https://new-apprise.example.com",
        apprise_api_auth: encryptConfig("dbuser:dbpass"),
        apprise_api_auth_url: "https://old-apprise.example.com",
      };

      await expect(resolveAppriseConfig()).resolves.toEqual({
        status: "configured",
        url: "https://new-apprise.example.com",
      });

      configState.map = {
        apprise_api_url: "https://new-apprise.example.com",
        apprise_api_auth: encryptConfig("dbuser:dbpass"),
      };

      await expect(resolveAppriseConfig()).resolves.toEqual({
        status: "configured",
        url: "https://new-apprise.example.com",
      });
    });
  });
});
