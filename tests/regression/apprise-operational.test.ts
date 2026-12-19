// B6: a denied schema previously consumed a pending slot despite no possible code delivery.
import { it, expect, vi, afterEach } from "vitest";
import {
  getAppriseCapabilities,
  available,
  invalidateCapabilities,
  recheckCapabilities,
} from "@/lib/apprise/capabilities";
import { changePush } from "@/lib/notifications/push";
const api = { status: "configured", url: "http://apprise:8000" } as const;
vi.mock("@/lib/config", () => ({
  getFreshSystemConfigMap: async () => ({
    apprise_api_url: "http://apprise:8000",
    push_discord: "true",
  }),
}));
vi.mock("@/lib/rateLimit", () => ({ rateLimit: async () => ({ success: true }) }));
vi.mock("@/lib/clientIp", () => ({ isTrustedIpConfigured: () => false }));
afterEach(() => {
  invalidateCapabilities();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});
function network() {
  const fetch = vi.fn(async (url: string) =>
    Response.json(
      url.endsWith("/status")
        ? { degraded: false, stateless_enabled: true, status: { details: ["OK"] } }
        : { version: "test", schemas: [{ protocols: null, secure_protocols: ["ntfys"] }] }
    )
  );
  vi.stubGlobal("fetch", fetch);
  return fetch;
}
it("rejects a denied enrollment before persistence or notify", async () => {
  vi.stubEnv("ENCRYPTION_KEY", "isolated-test-encryption-key");
  const fetch = network();
  await expect(
    changePush(
      "owner",
      {
        action: "begin",
        provider: "discord",
        label: "Chat",
        fields: { webhookId: "1".repeat(18), webhookToken: "a".repeat(64) },
      },
      "en-US"
    )
  ).rejects.toThrow("providerUnavailable");
  expect(fetch).toHaveBeenCalledTimes(2);
});
it("caches by effective server and credential, supports refresh and rejects stale observations", async () => {
  const fetch = network();
  expect(available(await getAppriseCapabilities(api), "ntfys")).toBe("operational");
  expect(available(await getAppriseCapabilities(api), "ntfy")).toBe("unavailable_on_server");
  expect(fetch).toHaveBeenCalledTimes(2);
  const changed = { ...api, authHeader: "fixture" };
  await getAppriseCapabilities(changed);
  await getAppriseCapabilities(changed, true);
  invalidateCapabilities();
  await getAppriseCapabilities(api);
  expect(fetch).toHaveBeenCalledTimes(8);
  expect(() => recheckCapabilities(api, changed)).toThrow("providerUnavailable");
});
it("keeps unknown availability on network failure", async () => {
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error()));
  expect(available(await getAppriseCapabilities(api), "ntfys")).toBe("unknown");
});
