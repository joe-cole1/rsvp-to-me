import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { changeSignInSettings, loadSignInSettings } from "@/app/actions/signin-settings";

const m = vi.hoisted(() => ({
  assert: vi.fn(),
  revalidate: vi.fn(),
  lock: vi.fn(),
  retire: vi.fn(),
  tx: {
    session: { findFirst: vi.fn() },
    user: { findMany: vi.fn() },
    systemConfig: { findMany: vi.fn(), upsert: vi.fn() },
    authTransaction: { deleteMany: vi.fn() },
  },
}));
vi.mock("@/lib/auth-guards", () => ({ assertAdmin: m.assert }));
vi.mock("@/lib/db", () => ({
  db: { ...m.tx, $transaction: (work: (tx: typeof m.tx) => unknown) => work(m.tx) },
}));
vi.mock("@/lib/login-controls", () => ({ lockLoginConfig: m.lock, retireProofs: m.retire }));
vi.mock("@/lib/delivery-routes", () => ({ deliveryRoutes: async () => ({}) }));
vi.mock("next/cache", () => ({ revalidatePath: m.revalidate }));

const off = { id: "passkey", enabled: false };
function settings(map: Record<string, string>) {
  m.tx.systemConfig.findMany.mockResolvedValue(
    Object.entries(map).map(([key, value]) => ({ key, value }))
  );
}
beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://events.example.org");
  m.assert.mockResolvedValue({ userId: "admin", sessionId: "session" });
  m.tx.session.findFirst.mockResolvedValue({ id: "session" });
  m.tx.user.findMany.mockResolvedValue([]);
  settings({});
});
afterEach(() => vi.unstubAllEnvs());

it("checks admin access for every action and rechecks session and deletion status under lock", async () => {
  m.assert.mockRejectedValue(new Error("denied"));
  await expect(loadSignInSettings()).rejects.toThrow("denied");
  await expect(changeSignInSettings(off, "")).rejects.toThrow("denied");
  expect(m.tx.systemConfig.findMany).not.toHaveBeenCalled();
  m.assert.mockResolvedValue({ userId: "admin", sessionId: "session" });
  m.tx.session.findFirst.mockResolvedValue(null);
  expect(await changeSignInSettings(off, "")).toEqual({ state: "invalid" });
  expect(m.lock).toHaveBeenCalledBefore(m.tx.session.findFirst);
  expect(m.tx.session.findFirst).toHaveBeenCalledWith(
    expect.objectContaining({
      where: expect.objectContaining({
        id: "session",
        userId: "admin",
        user: { role: "ADMIN", deletedAt: null, deletionScheduledAt: null },
      }),
    })
  );
  expect(m.tx.systemConfig.upsert).not.toHaveBeenCalled();
});

it("previews without writing and saves only the confirmed passkey change", async () => {
  const { version } = await loadSignInSettings();
  const preview = await changeSignInSettings(off, version);
  if (preview.state !== "preview") throw new Error("Missing preview");
  expect(preview.blocked).toBe(0);
  expect(m.tx.systemConfig.upsert).not.toHaveBeenCalled();
  const result = await changeSignInSettings(off, version, preview.token);
  expect(result).toMatchObject({ state: "saved", settings: { passkeys: false } });
  expect(m.retire).toHaveBeenCalledWith(m.tx, ["passkey"]);
  expect(m.tx.systemConfig.upsert).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      create: { key: "passkeys_enabled", value: "false" },
    })
  );
  expect(m.tx.authTransaction.deleteMany).not.toHaveBeenCalled();
  expect(m.revalidate).toHaveBeenCalledWith("/admin");
});

it("rejects stale forms and confirmations after input, session, or concurrent configuration changes", async () => {
  const { version } = await loadSignInSettings();
  const preview = await changeSignInSettings(off, version);
  if (preview.state !== "preview") throw new Error("Missing preview");
  expect(await changeSignInSettings({ ...off, enabled: true }, version, preview.token)).toEqual({
    state: "stale",
  });
  m.assert.mockResolvedValueOnce({ userId: "admin", sessionId: "new-session" });
  expect(await changeSignInSettings(off, version, preview.token)).toEqual({ state: "stale" });
  settings({ email_enabled: "false" });
  expect(await changeSignInSettings(off, version, preview.token)).toEqual({ state: "stale" });
  settings({ passkeys_enabled: "false" });
  expect(await changeSignInSettings(off, version)).toEqual({ state: "stale" });
  expect(m.tx.systemConfig.upsert).not.toHaveBeenCalled();
  expect(m.retire).not.toHaveBeenCalled();
});

it("rechecks newly dependent administrators at confirmation and refuses a blocked preview token", async () => {
  const { version } = await loadSignInSettings();
  const preview = await changeSignInSettings(off, version);
  if (preview.state !== "preview") throw new Error("Missing preview");
  m.tx.user.findMany.mockResolvedValue([
    {
      id: "owner",
      role: "ADMIN",
      activatedAt: new Date(),
      methods: [
        {
          kind: "passkey",
          service: "passkey",
          verifiedAt: new Date(),
          passkey: { rpId: "events.example.org" },
        },
      ],
    },
  ]);
  const result = await changeSignInSettings(off, version, preview.token);
  expect(result).toMatchObject({ state: "preview", blocked: 1 });
  if (result.state !== "preview") throw new Error("Missing preview");
  expect(await changeSignInSettings(off, version, result.token)).toMatchObject({
    state: "preview",
    blocked: 1,
  });
  expect(m.tx.systemConfig.upsert).not.toHaveBeenCalled();
  expect(m.retire).not.toHaveBeenCalled();
});
