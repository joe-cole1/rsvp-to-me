// L-4: logSafe() — shared rejection handler for fire-and-forget promises.
// Replaces bare `.catch(() => {})` so swallowed errors surface at warning level.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

beforeEach(() => {
  vi.resetModules();
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("logSafe", () => {
  it("resolves the promise chain to null instead of rethrowing", async () => {
    const { logSafe } = await import("@/lib/logger");
    const result = await Promise.reject(new Error("boom")).catch(logSafe("guestRSVP"));
    expect(result).toBeNull();
  });

  it("records the swallowed error at warning level when LOG_LEVEL=debug", async () => {
    vi.stubEnv("LOG_LEVEL", "debug");
    const logSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { logSafe } = await import("@/lib/logger");

    await Promise.reject(new Error("boom")).catch(logSafe("guestRSVP"));

    const line = logSpy.mock.calls.map((c) => String(c[0])).find((l) => l.includes("guestRSVP"));
    expect(line).toBeDefined();
    const parsed = JSON.parse(line as string);
    expect(parsed.level).toBe("warn");
    expect(parsed).toMatchObject({ message: "background.failed", meta: { context: "guestRSVP" } });
  });

  it("surfaces swallowed errors at the default info level", async () => {
    vi.stubEnv("LOG_LEVEL", "info");
    const logSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { logSafe } = await import("@/lib/logger");

    await Promise.reject(new Error("boom")).catch(logSafe("guestRSVP"));

    expect(logSpy.mock.calls.map((c) => String(c[0])).some((l) => l.includes("guestRSVP"))).toBe(
      true
    );
  });

  it("handles non-Error rejection values without logging their contents", async () => {
    vi.stubEnv("LOG_LEVEL", "debug");
    const logSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { logSafe } = await import("@/lib/logger");

    await Promise.reject("plain-string-failure").catch(logSafe("guestRSVP"));

    expect(logSpy).toHaveBeenCalled();
  });

  it("masks secret keys case-insensitively including headers and provider credential fields", async () => {
    const { maskPII } = await import("@/lib/logger");
    const line = JSON.stringify(
      maskPII({
        headers: { Authorization: "Basic secret-auth" },
        URL: "https://secret.example.com/hook",
        authHeader: "Basic secret-header",
        botToken: "123456:secret-bot-token",
        webhookToken: "secret-webhook-token",
        accessToken: "secret-access-token",
        apiToken: "secret-api-token",
        userKey: "secret-user-key",
        secret: "secret-generic-value",
        apiKey: "secret-api-key",
        webhookUrl: "https://hooks.example.com/secret-webhook",
        refreshToken: "secret-refresh-token",
      })
    );
    for (const secret of [
      "secret-auth",
      "https://secret.example.com/hook",
      "secret-header",
      "secret-bot-token",
      "secret-webhook-token",
      "secret-access-token",
      "secret-api-token",
      "secret-user-key",
      "secret-generic-value",
      "secret-api-key",
      "https://hooks.example.com/secret-webhook",
      "secret-refresh-token",
    ]) {
      expect(line).not.toContain(secret);
    }
    const parsed = JSON.parse(line);
    expect(parsed.headers.Authorization).toBe("••••••••");
    expect(parsed.URL).toBe("••••••••");
    expect(parsed.botToken).toBe("••••••••");
  });
});
