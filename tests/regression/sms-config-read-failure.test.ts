// Task d2b41b29: one failed settings read in the SMS channel stopped every channel.
//
// Root cause: the SMS adapter read SystemConfig without the fallback used by the other SMS
// functions. Delivery builds all adapters together, so its rejection also lost the email.
//
// Fix: every SMS settings read goes through one helper that logs and falls back.
import { beforeEach, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ readConfig: vi.fn(), error: vi.fn() }));
vi.mock("@/lib/config", () => ({
  getSystemConfigMap: m.readConfig,
  getFreshSystemConfigMap: m.readConfig,
  isChannelEnabled: async () => true,
}));
vi.mock("@/lib/db", () => ({ db: {} }));
vi.mock("@/lib/logger", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/logger")>();
  return { ...original, logger: { ...original.logger, error: m.error } };
});

import { createSmsNotificationAdapter } from "@/lib/sms";

beforeEach(() => vi.clearAllMocks());

it("reports SMS as unavailable instead of failing the whole delivery", async () => {
  m.readConfig.mockRejectedValueOnce(new Error("connection lost"));

  await expect(createSmsNotificationAdapter()).resolves.toMatchObject({
    channel: "sms",
    available: false,
  });
  expect(m.error).toHaveBeenCalledWith("sms.config_failed", expect.anything());
});
