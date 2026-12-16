// A helper exported by a use-server module bypassed the administrator guard.
import { it, expect, vi } from "vitest";
import * as actions from "@/app/actions/legacy-cleanup";
vi.mock("@/lib/auth-guards", () => ({
  assertAdmin: vi.fn().mockRejectedValue(new Error("denied")),
}));
it("exports only guarded cleanup actions", async () => {
  expect(Object.keys(actions).sort()).toEqual([
    "clearLegacyNotificationConfigAction",
    "getLegacyNotificationStatusAction",
    "testLegacyReplacementAction",
  ]);
  for (const action of Object.values(actions)) await expect(action({})).rejects.toThrow("denied");
});
