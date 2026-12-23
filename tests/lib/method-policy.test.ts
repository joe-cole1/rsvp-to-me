import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Tx } from "@/lib/login-methods";
import {
  applyAuthChange,
  previewAuthChange,
  usableMethodIds,
  countDisabled,
  completeMethodChange,
  completeMethodLogin,
  markIdentityCheck,
  requireRecentSession,
} from "@/lib/method-policy";

const now = new Date();
const key = {
  id: "key",
  kind: "passkey",
  service: "passkey",
  verifiedAt: now,
  passkey: { rpId: "example.test" },
};
const address = "host@example.test";
const mail = {
  id: "mail",
  kind: "delivery",
  service: "email",
  verifiedAt: now,
  delivery: { channel: "email", destination: address },
};
const unsupported = { id: "linked", kind: "other", service: "other", verifiedAt: now };
const owner = {
  id: "owner",
  role: "ADMIN",
  email: address,
  activatedAt: now,
  methods: [key, mail],
};
const settings = { email_provider: "smtp", smtp_host: "smtp.example.test" };
const db = {
  user: {
    findFirst: vi.fn(),
    findMany: vi.fn(),
    findUniqueOrThrow: vi.fn(async () => owner),
    updateMany: vi.fn(),
  },
  systemConfig: {
    findMany: vi.fn(async () => Object.entries(settings).map(([key, value]) => ({ key, value }))),
  },
  session: { findFirst: vi.fn(), update: vi.fn(), create: vi.fn(), deleteMany: vi.fn() },
  signInMethod: { findFirstOrThrow: vi.fn() },
  authFailure: { updateMany: vi.fn() },
  authTransaction: { deleteMany: vi.fn() },
  magicToken: { updateMany: vi.fn(), deleteMany: vi.fn() },
  welcomeReference: { deleteMany: vi.fn() },
  $executeRaw: vi.fn(),
};
const tx = db as unknown as Tx;
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://example.test");
  db.user.findFirst.mockResolvedValue(owner);
  db.user.findMany.mockResolvedValue([owner]);
  db.session.findFirst.mockResolvedValue({ methodId: key.id, authenticatedAt: now });
});
afterEach(() => vi.unstubAllEnvs());

it("filters stale RP identities, unsupported mirrors and pending contacts after first proof", async () => {
  db.user.findFirst.mockResolvedValueOnce({
    ...owner,
    methods: [
      key,
      { ...key, id: "old", passkey: { rpId: "previous.test" } },
      { ...mail, verifiedAt: null },
      { ...mail, delivery: { ...mail.delivery, destination: "other@example.test" } },
      { ...mail, delivery: { ...mail.delivery, revokedAt: now } },
      { ...mail, service: "pushover" },
      unsupported,
    ],
  });
  expect(await usableMethodIds(tx, owner.id)).toEqual([key.id]);
  db.user.findFirst.mockResolvedValueOnce(null);
  expect(await usableMethodIds(tx, owner.id)).toEqual([]);
  db.user.findFirst.mockResolvedValueOnce({
    ...owner,
    activatedAt: null,
    methods: [{ ...mail, verifiedAt: null }],
  });
  expect(await usableMethodIds(tx, owner.id)).toEqual([mail.id]);
});
it("blocks disabling passkeys until a second route actually works", async () => {
  const before = settings;
  const after = { ...before, passkeys_enabled: "false" };
  db.user.findMany.mockResolvedValue([{ ...owner, methods: [key] }]);
  const plan = await previewAuthChange(tx, before, after);
  expect(plan.blocked).toBe(1);
  await expect(applyAuthChange(tx, before, after, plan.revision)).rejects.toThrow(
    "Sign-in required"
  );
  expect(db.authTransaction.deleteMany).not.toHaveBeenCalled();
  db.user.findMany.mockResolvedValue([{ ...owner, methods: [key, mail] }]);
  await expect(applyAuthChange(tx, before, after, plan.revision)).rejects.toThrow("Stale");
  const next = await previewAuthChange(tx, before, after);
  await applyAuthChange(tx, before, after, next.revision);
  expect(db.authTransaction.deleteMany).toHaveBeenCalledWith({
    where: { provider: "passkey" },
  });
});
it("paginates lockout counts and retires only passkey transactions when disabled", async () => {
  db.user.findMany.mockResolvedValueOnce(
    Array.from({ length: 250 }, (_, i) => ({ ...owner, id: String(i), methods: [key] }))
  );
  expect(await countDisabled(tx, ["passkey"])).toEqual({ administrators: 250, others: 0 });
  expect(db.user.findMany).toHaveBeenCalledTimes(2);
  const after = { ...settings, passkeys_enabled: "false" };
  const plan = await previewAuthChange(tx, settings, after);
  expect(plan.blocked).toBe(0);
  await applyAuthChange(tx, settings, after, plan.revision);
  expect(db.authTransaction.deleteMany).toHaveBeenCalledWith({
    where: { provider: "passkey" },
  });
});
it("requires a live recent session for changes and allows a verified recheck to renew provenance", async () => {
  db.session.findFirst
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce({ methodId: key.id, authenticatedAt: new Date(0) });
  await expect(requireRecentSession(tx, owner.id, "expired")).rejects.toThrow("Session required");
  await expect(requireRecentSession(tx, owner.id, "old")).rejects.toThrow(
    "Identity check required"
  );
  expect(await requireRecentSession(tx, owner.id, "active")).toMatchObject({ methodId: key.id });
  await markIdentityCheck(tx, owner.id, "active", mail.id);
  expect(db.session.update).toHaveBeenCalledWith({
    where: { id: "active" },
    data: { methodId: mail.id, authenticatedAt: expect.any(Date) },
  });
  expect(db.authFailure.updateMany).toHaveBeenCalledOnce();
});
it("distinguishes sign-in from a change that must retire all existing authority", async () => {
  await completeMethodLogin(tx, owner.id, key.id);
  expect(db.session.deleteMany).not.toHaveBeenCalled();
  expect(db.magicToken.updateMany).toHaveBeenCalledWith(
    expect.objectContaining({ where: { userId: owner.id, type: "LOGIN", used: false } })
  );
  const next = await completeMethodChange(tx, owner.id, mail.id, now);
  expect(next.session.userId).toBe(owner.id);
  for (const table of [db.authTransaction, db.welcomeReference, db.session])
    expect(table.deleteMany).toHaveBeenCalledWith({ where: { userId: owner.id } });
  expect(db.session.create).toHaveBeenLastCalledWith({
    data: expect.objectContaining({ methodId: mail.id, authenticatedAt: now }),
  });
});
it("lets a confirmed change go ahead for other accounts, but not for a different number of them", async () => {
  const guest = { ...owner, id: "guest", role: "GUEST", methods: [key] };
  const after = { ...settings, passkeys_enabled: "false" };
  db.user.findMany.mockResolvedValue([guest]);
  const plan = await previewAuthChange(tx, settings, after);
  expect(plan).toMatchObject({ blocked: 0, affected: 1 });
  db.user.findMany.mockResolvedValue([guest, { ...guest, id: "another" }]);
  await expect(applyAuthChange(tx, settings, after, plan.revision)).rejects.toThrow("Stale");
  // The same person, promoted after the preview, is now protected.
  db.user.findMany.mockResolvedValue([{ ...guest, role: "ADMIN" }]);
  await expect(applyAuthChange(tx, settings, after, plan.revision)).rejects.toThrow("Stale");
  expect(db.authTransaction.deleteMany).not.toHaveBeenCalled();
  db.user.findMany.mockResolvedValue([guest]);
  await applyAuthChange(tx, settings, after, plan.revision);
  expect(db.authTransaction.deleteMany).toHaveBeenCalledOnce();
});
