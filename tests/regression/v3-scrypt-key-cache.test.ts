// #1031 / F-08 root cause: decryptConfigStrictValue() ran an uncached synchronous scryptSync()
// on every encrypted config value, causing ~146 ms/call stalls in resolveEffectiveAuthRoutesSync()
// and widening sign-in timing variance when multiple encrypted provider secrets are configured.
import crypto from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { decryptConfigStrict, encryptConfig } from "@/lib/crypto";
import {
  decryptConfigStrictValue,
  encryptConfigValue,
  resolveEffectiveAuthRoutesSync,
} from "@/lib/delivery-policy.cjs";

const SECRET_A = "secret-key-alpha-at-least-32-bytes-long";
const SECRET_B = "secret-key-beta-at-least-32-bytes-long";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("#1031 / F-08: bounded scrypt key cache for v2 config secrets", () => {
  it("skips scryptSync derivations on warm resolveEffectiveAuthRoutesSync calls across multiple secrets", () => {
    const server = "https://apprise.example.test";
    const map: Record<string, string> = {
      email_provider: "smtp",
      smtp_host: "smtp.example.test",
      smtp_port: "587",
      smtp_user: "mailer",
      smtp_pass: encryptConfigValue("smtp-password", SECRET_A),
      cloudflare_account_id: "0123456789abcdef0123456789abcdef",
      cloudflare_api_token: encryptConfigValue("cf-token", SECRET_A),
      apprise_api_url: server,
      apprise_api_auth: encryptConfigValue("user:pass", SECRET_A),
      apprise_api_auth_url: server,
      apprise_email_url: encryptConfigValue(
        JSON.stringify({
          server,
          channel: "email",
          raw: "mailtos://user:pass@example.test?mode=starttls",
        }),
        SECRET_A
      ),
      apprise_sms_url: encryptConfigValue(
        JSON.stringify({
          server,
          channel: "sms",
          raw: "msgbird://1234567890123456789012345/+14155550100",
        }),
        SECRET_A
      ),
      telegram_bot_id: "123456789",
      telegram_bot_username: "example_bot",
      telegram_server: server,
      telegram_bot_token: encryptConfigValue("123456789:AAExampleBotTokenValueHere12345", SECRET_A),
      oidc_google_enabled: "true",
      oidc_google_client_id: "google-client-id",
      oidc_google_secret: encryptConfigValue(
        JSON.stringify(["google", "https://accounts.google.com", "google-client-id", "g-secret"]),
        SECRET_A
      ),
    };
    const env = { ENCRYPTION_KEY: SECRET_A, NEXT_PUBLIC_APP_URL: "https://events.example.test" };

    // Warm cache once.
    const warm = resolveEffectiveAuthRoutesSync(map, env);
    expect(warm.routes.email).toBeDefined();

    const spy = vi.spyOn(crypto, "scryptSync");
    for (let i = 0; i < 20; i++) {
      const result = resolveEffectiveAuthRoutesSync(map, env);
      expect(result.routes.email).toBeDefined();
    }
    expect(spy).not.toHaveBeenCalled();
  });

  it("respects secret rotation immediately without serving stale cached keys", () => {
    const encryptedA = encryptConfigValue("value-under-alpha", SECRET_A);
    const encryptedB = encryptConfigValue("value-under-beta", SECRET_B);
    const spy = vi.spyOn(crypto, "scryptSync");

    expect(decryptConfigStrictValue(encryptedA, SECRET_A)).toBe("value-under-alpha");
    expect(spy).toHaveBeenCalledTimes(1);

    spy.mockClear();
    expect(() => decryptConfigStrictValue(encryptedA, SECRET_B)).toThrow();
    expect(spy).toHaveBeenCalledTimes(1);

    spy.mockClear();
    expect(decryptConfigStrictValue(encryptedB, SECRET_B)).toBe("value-under-beta");
    expect(spy).toHaveBeenCalledTimes(1);

    vi.stubEnv("ENCRYPTION_KEY", SECRET_A);
    const appEncrypted = encryptConfig("shared-cache-secret");
    spy.mockClear();
    expect(decryptConfigStrict(appEncrypted)).toBe("shared-cache-secret");
    expect(spy).toHaveBeenCalledTimes(1);
    expect(decryptConfigStrictValue(appEncrypted, SECRET_A)).toBe("shared-cache-secret");
    expect(spy).toHaveBeenCalledTimes(1);

    vi.stubEnv("ENCRYPTION_KEY", SECRET_B);
    expect(() => decryptConfigStrict(appEncrypted)).toThrow(
      "Invalid or undecryptable configuration credential."
    );
    expect(spy).toHaveBeenCalledTimes(2);
  });

  it("never caches plaintext or skips auth-tag checks for tampered ciphertexts reusing a cached salt", () => {
    const valid = encryptConfigValue("sensitive-secret", SECRET_A);
    expect(decryptConfigStrictValue(valid, SECRET_A)).toBe("sensitive-secret");

    const parts = valid.split(":");
    const tag = parts[3];
    const tamperedTag = (tag[0] === "0" ? "1" : "0") + tag.slice(1);
    const tampered = [parts[0], parts[1], parts[2], tamperedTag, parts[4]].join(":");
    expect(() => decryptConfigStrictValue(tampered, SECRET_A)).toThrow();
    expect(decryptConfigStrictValue(valid, SECRET_A)).toBe("sensitive-secret");
  });

  it("evicts the least-recently-used salt after 256 entries and does not let failed decrypts evict valid entries", () => {
    // Over 500 real derivations took 14-27 s. The cache only sees the derived key, so a cheap
    // deterministic stand-in proves the same bound; the other cases use real scrypt.
    const spy = vi.spyOn(crypto, "scryptSync").mockImplementation((password, salt) =>
      crypto
        .createHash("sha256")
        .update(password as string)
        .update(salt as Buffer)
        .digest()
    );
    const first = encryptConfigValue("first-entry", SECRET_A);
    const second = encryptConfigValue("second-entry", SECRET_A);
    spy.mockClear();

    // Populate first and second (2 derivations).
    expect(decryptConfigStrictValue(first, SECRET_A)).toBe("first-entry");
    expect(decryptConfigStrictValue(second, SECRET_A)).toBe("second-entry");
    expect(spy).toHaveBeenCalledTimes(2);

    // Touch first to promote it to MRU (0 new derivations); second is now LRU.
    spy.mockClear();
    expect(decryptConfigStrictValue(first, SECRET_A)).toBe("first-entry");
    expect(spy).not.toHaveBeenCalled();

    // Attempt a tampered ciphertext reusing second's cached salt: must hit cache (0 derivations),
    // fail authentication, and NOT promote second ahead of first or newer entries.
    const secondParts = second.split(":");
    const badSecondTag = (secondParts[3][0] === "0" ? "1" : "0") + secondParts[3].slice(1);
    const tamperedSecond = [
      secondParts[0],
      secondParts[1],
      secondParts[2],
      badSecondTag,
      secondParts[4],
    ].join(":");
    spy.mockClear();
    expect(() => decryptConfigStrictValue(tamperedSecond, SECRET_A)).toThrow();
    expect(spy).not.toHaveBeenCalled();

    // Fill cache with 255 more distinct salts (total 257 > 256 -> evicts second, retains first).
    const filler = Array.from({ length: 255 }, (_, i) =>
      encryptConfigValue(`entry-${i}`, SECRET_A)
    );
    for (let i = 0; i < filler.length; i++) {
      expect(decryptConfigStrictValue(filler[i], SECRET_A)).toBe(`entry-${i}`);
    }

    // Attempt a tampered ciphertext with a brand-new salt: must fail and must NOT evict first.
    const bogus = encryptConfigValue("bogus-entry", SECRET_A);
    const parts = bogus.split(":");
    const badTag = (parts[3][0] === "0" ? "1" : "0") + parts[3].slice(1);
    expect(() =>
      decryptConfigStrictValue([parts[0], parts[1], parts[2], badTag, parts[4]].join(":"), SECRET_A)
    ).toThrow();

    spy.mockClear();
    expect(decryptConfigStrictValue(first, SECRET_A)).toBe("first-entry");
    expect(spy).not.toHaveBeenCalled();

    expect(decryptConfigStrictValue(second, SECRET_A)).toBe("second-entry");
    expect(spy).toHaveBeenCalledTimes(1);
  });
});
