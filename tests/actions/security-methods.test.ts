import "@/tests/helpers/english-request-locale";
import { beforeEach, it, expect, vi } from "vitest";
import {
  claimPasskeyOffer,
  securityMethods,
  editSecurityMethod,
  checkSecurityCode,
} from "@/app/actions/security-methods";
import { contactMethods, changeMethod } from "@/app/actions/login-methods";
import { providerPatch } from "@/lib/oidc-config";

const m = vi.hoisted(() => ({
  session: vi.fn(),
  cookie: vi.fn(),
  lock: vi.fn(),
  recent: vi.fn(),
  usable: vi.fn(),
  changed: vi.fn(),
  mark: vi.fn(),
  limit: vi.fn(),
  eligible: vi.fn(),
  send: vi.fn(),
  notice: vi.fn(),
  issue: vi.fn(),
  consume: vi.fn(),
  config: vi.fn(),
  claim: vi.fn(),
  retire: vi.fn(),
  services: vi.fn(),
}));
const tx = vi.hoisted(() => ({
  session: { findFirst: vi.fn() },
  user: { findFirst: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
  signInMethod: {
    findMany: vi.fn(),
    findFirst: vi.fn(),
    create: vi.fn(),
    delete: vi.fn(),
    update: vi.fn(),
    updateMany: vi.fn(),
  },
  accountLoginIdentity: { findFirst: vi.fn(), updateMany: vi.fn() },
  passkey: { update: vi.fn() },
  magicToken: { findFirst: vi.fn() },
  notificationConnection: {
    findMany: vi.fn(),
    findFirst: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
  },
  coHostInvitation: { findFirst: vi.fn() },
}));
vi.mock("@/lib/db", () => ({
  db: { ...tx, $transaction: (fn: (client: typeof tx) => unknown) => fn(tx) },
}));
vi.mock("@/lib/session", () => ({ getSession: m.session, writeSessionCookie: m.cookie }));
vi.mock("@/lib/rateLimit", () => ({ rateLimit: m.limit }));
vi.mock("@/lib/login-methods", async (original) => ({
  ...(await original<typeof import("@/lib/login-methods")>()),
  lockAccount: m.lock,
  issue: m.issue,
  consume: m.consume,
  eligible: m.eligible,
  config: m.config,
  services: m.services,
}));
vi.mock("@/lib/method-policy", () => ({
  completeMethodChange: m.changed,
  usableMethodIds: m.usable,
  markIdentityCheck: m.mark,
  requireRecentSession: m.recent,
}));
vi.mock("@/lib/login-delivery", () => ({ enqueue: m.notice, enqueueProof: m.send }));
vi.mock("@/lib/login-claims", () => ({ claimable: m.claim }));
vi.mock("@/lib/notifications/lifecycle", () => ({ retireChangedAccountConnection: m.retire }));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn() }, safeErrorFields: () => ({}) }));

const session = { userId: "owner", sessionId: "session", role: "HOST" };
const current = { methodId: "key", authenticatedAt: new Date() };
const key = {
  id: "key",
  kind: "passkey",
  service: "passkey",
  verifiedAt: new Date(),
  passkey: { name: "My key", credentialId: "hidden" },
};
const email = {
  id: "mail",
  kind: "delivery",
  service: "email",
  verifiedAt: new Date(),
  delivery: { channel: "email", destination: "host@example.org" },
};
const flow = "a".repeat(48);
const proof = { flow, code: "123456" };
const remove = { type: "remove", methodId: "key" };
const rename = { type: "rename", methodId: "key", name: "New label" };
const error = { state: "error" };
beforeEach(() => {
  vi.resetAllMocks();
  m.session.mockResolvedValue(session);
  m.recent.mockResolvedValue(current);
  m.usable.mockResolvedValue(["key", "mail"]);
  m.changed.mockResolvedValue({
    session: { sessionId: "renewed" },
    user: { preferredLocale: "en-US" },
  });
  m.limit.mockResolvedValue({ success: true });
  m.eligible.mockResolvedValue(true);
  m.consume.mockResolvedValue(true);
  m.issue.mockResolvedValue({ id: "challenge" });
  m.config.mockResolvedValue({});
  m.services.mockResolvedValue(["email", "personal_telegram"]);
  tx.session.findFirst.mockResolvedValue(current);
  tx.signInMethod.findMany.mockResolvedValue([key, email]);
  tx.signInMethod.findFirst.mockResolvedValue(key);
  tx.signInMethod.create.mockResolvedValue({ id: "new" });
  tx.user.updateMany.mockResolvedValue({ count: 1 });
});

it("fails closed before reads and mutations without a live session", async () => {
  m.session.mockResolvedValue(null);
  expect(await contactMethods()).toBeNull();
  expect(await securityMethods()).toBeNull();
  expect(await claimPasskeyOffer()).toBe(false);
  expect(await checkSecurityCode(proof)).toEqual(error);
  expect(await changeMethod(proof)).toEqual(error);
  expect(await editSecurityMethod(remove)).toEqual(error);
  expect(m.lock).not.toHaveBeenCalled();
  m.session.mockResolvedValue(session);
  tx.session.findFirst.mockResolvedValue(null);
  expect(await securityMethods()).toBeNull();
  expect(await checkSecurityCode(proof)).toEqual(error);
  expect(await changeMethod(proof)).toEqual(error);
  expect(await claimPasskeyOffer()).toBe(false);
  expect(tx.signInMethod.findMany).not.toHaveBeenCalled();
});

it("limits the invitation to a fresh eligible browser claim", async () => {
  m.config.mockResolvedValueOnce({ passkeys_enabled: "false" });
  expect(await claimPasskeyOffer()).toBe(false);
  tx.session.findFirst.mockResolvedValueOnce({ ...current, authenticatedAt: new Date(0) });
  expect(await claimPasskeyOffer()).toBe(false);
  expect(tx.user.updateMany).not.toHaveBeenCalled();
  expect(await claimPasskeyOffer()).toBe(true);
  expect(tx.user.updateMany).toHaveBeenCalledWith(
    expect.objectContaining({
      where: {
        id: "owner",
        passkeyOfferedAt: null,
        methods: { none: { kind: "passkey", revokedAt: null } },
      },
    })
  );
  tx.user.updateMany.mockResolvedValue({ count: 0 });
  expect(await claimPasskeyOffer()).toBe(false);
});

it("displays a rotated custom provider separately and never emits issuer, subject or credential material", async () => {
  const options = providerPatch(
    {
      id: "custom",
      issuer: "https://new.example.org",
      enabled: true,
      clientId: "client",
      secret: "fixture",
      scopes: "openid",
      label: "New IdP",
    },
    {}
  );
  m.config.mockResolvedValue(options);
  m.usable.mockResolvedValue(["key"]);
  const old = {
    id: "old",
    service: "oidc:custom",
    federated: { provider: "custom", issuer: "https://old.example.org", subject: "hidden" },
  };
  tx.signInMethod.findMany.mockResolvedValue([
    key,
    old,
    email,
    { id: "other", service: "personal_telegram", delivery: { channel: "personal_telegram" } },
  ]);
  const view = await securityMethods();
  expect(view?.methods).toMatchObject([
    { label: "My key", last: true, current: true },
    { label: "Previous sign-in provider", available: false },
    { delivery: "email", available: false },
    { delivery: "personal_telegram", available: true },
  ]);
  expect(view?.addProviders).toEqual([
    { id: "custom", label: "New IdP", replaceMethodId: expect.any(String), requiresCheck: false },
  ]);
  expect(view?.recoveryHint).toBe(true);
  expect(JSON.stringify(view)).not.toMatch(/hidden|example.org|credentialId/);
  tx.signInMethod.findMany.mockResolvedValue([
    { ...old, federated: { ...old.federated, issuer: options.oidc_custom_issuer } },
  ]);
  expect((await securityMethods())?.addProviders).toEqual([]);
});

it("issues a session-bound delivery proof without authority for a pending contact edit", async () => {
  tx.signInMethod.findFirst.mockResolvedValue(email);
  const result = await checkSecurityCode({ methodId: "mail" });
  expect(result).toEqual({ state: "code", flow: expect.stringMatching(/^[a-f0-9]{48}$/) });
  expect(m.issue).toHaveBeenCalledWith(
    tx,
    "owner",
    email.delivery,
    "mail",
    "IDENTITY_CHECK",
    expect.any(String),
    null,
    "session"
  );
  expect(m.send).toHaveBeenCalledWith({ id: "challenge" }, "en-US");
  tx.magicToken.findFirst.mockResolvedValue({ methodId: "mail", channel: "email" });
  m.consume.mockResolvedValueOnce(false);
  expect(await checkSecurityCode(proof)).toEqual(error);
  expect(m.mark).not.toHaveBeenCalled();
  expect(await checkSecurityCode(proof)).toEqual({ state: "done" });
  expect(tx.magicToken.findFirst).toHaveBeenCalledWith({
    where: {
      userId: "owner",
      flowId: flow,
      originSessionId: "session",
      type: "IDENTITY_CHECK",
      used: false,
      metadata: null,
    },
  });
  expect(m.mark).toHaveBeenCalledWith(tx, "owner", "session", "mail");
  expect(m.changed).not.toHaveBeenCalled();
});

it("rejects malformed, throttled or ineligible delivery checks", async () => {
  expect(await checkSecurityCode({ ...proof, methodId: "x" })).toEqual(error);
  m.limit.mockResolvedValueOnce({ success: false });
  expect(await checkSecurityCode(proof)).toEqual(error);
  expect(await checkSecurityCode({ methodId: "key" })).toEqual(error);
  tx.signInMethod.findFirst.mockResolvedValue(email);
  m.eligible.mockResolvedValue(false);
  expect(await checkSecurityCode({ methodId: "mail" })).toEqual(error);
  expect(await checkSecurityCode(proof)).toEqual(error);
  expect(m.issue).not.toHaveBeenCalled();
  expect(m.mark).not.toHaveBeenCalled();
});

it("restricts label updates to an owned passkey with recent identity proof", async () => {
  expect(await editSecurityMethod({ ...rename, name: "   " })).toEqual(error);
  expect(await editSecurityMethod({ ...rename, name: "hidden\u200b" })).toEqual(error);
  m.recent.mockRejectedValueOnce(new Error("Identity check required"));
  expect(await editSecurityMethod(rename)).toEqual({ state: "identity" });
  tx.signInMethod.findFirst
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce({ kind: "federated" });
  expect(await editSecurityMethod(rename)).toEqual(error);
  expect(await editSecurityMethod(rename)).toEqual(error);
  expect(await editSecurityMethod(rename)).toEqual({ state: "renamed" });
  expect(tx.signInMethod.findFirst).toHaveBeenCalledWith({
    where: expect.objectContaining({ id: "key", userId: "owner", revokedAt: null }),
    select: expect.any(Object),
  });
  expect(tx.passkey.update).toHaveBeenCalledExactlyOnceWith({
    where: { id: "key" },
    data: { name: "New label" },
  });
  expect(m.changed).not.toHaveBeenCalled();
});

it("requires a survivor and independent proof, rotates session and notifies after removal", async () => {
  m.usable.mockResolvedValueOnce(["key"]);
  expect(await editSecurityMethod(remove)).toEqual({ state: "last" });
  expect(await editSecurityMethod(remove)).toEqual({ state: "identity" });
  expect(tx.signInMethod.delete).not.toHaveBeenCalled();
  m.recent.mockResolvedValue({ ...current, methodId: "mail" });
  expect(await editSecurityMethod(remove)).toEqual({ state: "done" });
  expect(tx.signInMethod.delete).toHaveBeenCalledWith({ where: { id: "key" } });
  expect(m.changed).toHaveBeenCalledWith(tx, "owner", "mail", current.authenticatedAt);
  expect(m.cookie).toHaveBeenCalledWith({ sessionId: "renewed" });
  expect(m.notice).toHaveBeenCalledOnce();
  m.recent.mockRejectedValueOnce(new Error("Session required"));
  expect(await editSecurityMethod(remove)).toEqual(error);
});

it("keeps the account contact list separate from passkeys and includes matching personal endpoints", async () => {
  tx.notificationConnection.findMany
    .mockResolvedValueOnce([
      { id: "chat", providerKey: "telegram", label: "My chat" },
      { id: "invalid", providerKey: "unknown" },
    ])
    .mockResolvedValueOnce([
      { id: "address", ...email.delivery },
      { id: "other", channel: "email", destination: "other@example.org" },
    ]);
  expect(await contactMethods()).toMatchObject({
    matches: ["address"],
    methods: [{ service: "email", verified: true }],
    personal: [{ service: "personal_telegram", id: "chat", label: "My chat" }],
  });
});

it("allows a passkey to protect removal of a delivery method only if another login works", async () => {
  const request = { service: "email", remove: true };
  tx.session.findFirst.mockResolvedValueOnce({ ...current, methodId: "mail" });
  expect(await changeMethod(request)).toEqual({ state: "identity" });
  m.usable.mockResolvedValueOnce(["mail"]);
  expect(await changeMethod(request)).toEqual({ state: "last" });
  expect(tx.user.update).not.toHaveBeenCalled();
  expect(await changeMethod(request)).toEqual({ state: "done" });
  expect(m.retire).toHaveBeenCalledWith("owner", "email", email.delivery.destination, tx);
  expect(tx.user.update).toHaveBeenCalledWith({ where: { id: "owner" }, data: { email: null } });
  expect(m.changed).toHaveBeenCalledWith(tx, "owner", "key", current.authenticatedAt);
});

it("verifies a new address before changing the contact or opting into notifications", async () => {
  const destination = "other@example.org";
  tx.coHostInvitation.findFirst.mockResolvedValue({ email: destination });
  const start = await changeMethod({ service: "email", invite: "invite", notify: true });
  expect(start.state).toBe("code");
  expect(tx.user.update).not.toHaveBeenCalled();
  const metadata = m.issue.mock.calls[0][6];
  tx.magicToken.findFirst.mockResolvedValue({ type: "METHOD_CHANGE", metadata, channel: "email" });
  expect(await changeMethod({ flow: start.flow, code: "123456" })).toEqual({ state: "done" });
  expect(tx.notificationConnection.create).toHaveBeenCalledWith({
    data: expect.objectContaining({ destination, channel: "email", userId: "owner" }),
  });
  expect(m.claim).toHaveBeenCalledWith(tx, "owner", [{ channel: "email", destination }], true);
  expect(m.changed).toHaveBeenCalledWith(tx, "owner", "new", expect.any(Date));
  expect(m.notice).toHaveBeenCalledTimes(2);
});

it("does not treat identity proof alone as verification of a new contact", async () => {
  tx.session.findFirst.mockResolvedValue({ ...current, authenticatedAt: new Date(0) });
  tx.notificationConnection.findFirst.mockResolvedValue({ destination: "other@example.org" });
  expect(
    await changeMethod({ service: "email", contact: "contact", check: "email" })
  ).toMatchObject({ state: "check" });
  const metadata = m.issue.mock.calls[0][6];
  tx.magicToken.findFirst
    .mockResolvedValueOnce({
      type: "IDENTITY_CHECK",
      methodId: "mail",
      metadata: null,
      channel: "email",
    })
    .mockResolvedValue({ type: "IDENTITY_CHECK", methodId: "mail", metadata, channel: "email" });
  expect(await changeMethod(proof)).toEqual(error);
  expect(await changeMethod(proof)).toMatchObject({ state: "code" });
  expect(tx.signInMethod.create).not.toHaveBeenCalled();
  expect(m.changed).not.toHaveBeenCalled();
});
