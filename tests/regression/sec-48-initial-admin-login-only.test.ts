// SEC-48: account email alone used to bootstrap an administrator after any login.
import { fixture, resetProof, token } from "@/tests/helpers/login-fixture";
import { vi, it, expect, afterEach } from "vitest";
import { verifySignInCode } from "@/lib/auth";
import { verifyMagicToken } from "@/tests/helpers/auth";
afterEach(() => vi.unstubAllEnvs());
it.each(["email", "sms"] as const)(
  "only promotes with actual email proof via %s",
  async (channel) => {
    resetProof(channel);
    vi.stubEnv("INITIAL_ADMIN_EMAIL", fixture.user.email);
    expect(
      await verifySignInCode(fixture.stored.destination, "012345", fixture.stored.flowId)
    ).toBe(true);
    const promoted = fixture.store.user.update.mock.calls.some(
      ([args]) => args.data.role === "ADMIN"
    );
    expect(promoted).toBe(channel === "email");
    expect(fixture.store.session.deleteMany).toHaveBeenCalledTimes(channel === "email" ? 1 : 0);
  }
);
it.each(["mismatch", "existing", "consumed", "METHOD_CHANGE", "IDENTITY_CHECK"])(
  "prevents promotion for %s",
  async (scenario) => {
    resetProof();
    vi.stubEnv(
      "INITIAL_ADMIN_EMAIL",
      scenario === "mismatch" ? "other@example.test" : fixture.user.email
    );
    if (scenario === "existing") fixture.store.user.count.mockResolvedValue(1);
    if (scenario === "consumed") fixture.stored.used = true;
    if (scenario.endsWith("CHANGE") || scenario.endsWith("CHECK")) fixture.stored.type = scenario;
    expect(await verifyMagicToken(token)).toBe(["existing", "mismatch"].includes(scenario));
    expect(fixture.store.user.update.mock.calls.some(([args]) => args.data.role === "ADMIN")).toBe(
      false
    );
  }
);
