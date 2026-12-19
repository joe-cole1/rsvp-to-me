// B6: a denied schema previously consumed a pending slot despite no possible code delivery.
import { it, expect, vi, afterEach } from "vitest";
import {
  getAppriseCapabilities,
  getAppriseCapabilitiesQuickly,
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
  vi.useRealTimers();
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
// #1055: notification settings awaited a live probe, and failures were never cached, so a hung
// server held every page load for the full 30-second transport timeout.
it("doesn't hold a page load on a hung server", async () => {
  vi.useFakeTimers();
  const fetch = vi.fn(() => new Promise<Response>(() => {}));
  vi.stubGlobal("fetch", fetch);
  const loads = Promise.all([
    getAppriseCapabilitiesQuickly(api),
    getAppriseCapabilitiesQuickly(api),
  ]);
  await vi.advanceTimersByTimeAsync(2_000);
  for (const result of await loads) expect(available(result, "ntfys")).toBe("unknown");
  expect(fetch).toHaveBeenCalledOnce();
});
it("remembers a failed check briefly, then notices recovery", async () => {
  vi.useFakeTimers();
  const down = vi.fn().mockRejectedValue(new Error());
  vi.stubGlobal("fetch", down);
  await getAppriseCapabilities(api);
  await getAppriseCapabilities(api);
  expect(down).toHaveBeenCalledOnce();
  network();
  expect(available(await getAppriseCapabilities(api), "ntfys")).toBe("unknown");
  expect(available(await getAppriseCapabilities(api, true), "ntfys")).toBe("operational");
  invalidateCapabilities();
  vi.stubGlobal("fetch", down);
  await getAppriseCapabilities(api);
  network();
  await vi.advanceTimersByTimeAsync(30_001);
  expect(available(await getAppriseCapabilities(api), "ntfys")).toBe("operational");
});
