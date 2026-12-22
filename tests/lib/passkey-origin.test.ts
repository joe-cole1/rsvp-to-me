import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { passkeyOrigin, publicMethods } from "@/lib/passkey-origin";

beforeEach(() => vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://events.example.org/"));
afterEach(() => vi.unstubAllEnvs());

it("derives the WebAuthn domain solely from the configured origin", () => {
  expect(passkeyOrigin({})).toEqual({
    origin: "https://events.example.org",
    rpID: "events.example.org",
  });
  expect(publicMethods({})).toEqual({ passkeys: true });
  expect(passkeyOrigin({ passkeys_enabled: "false" })).toBeNull();
  vi.stubEnv("NEXT_PUBLIC_APP_URL", "http://localhost:3000");
  expect(passkeyOrigin({})?.rpID).toBe("localhost");
  for (const invalid of [
    "http://events.example.org",
    "https://events.example.org/path",
    "https://user@events.example.org",
    "bad",
  ]) {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", invalid);
    expect(passkeyOrigin({})).toBeNull();
  }
});
