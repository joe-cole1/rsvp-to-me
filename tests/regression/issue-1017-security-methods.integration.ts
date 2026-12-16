// #1017: delivery-only checks missed other surviving credentials, and selecting
// by service cannot distinguish two passkeys belonging to one account.
// After rotating a custom issuer the old identity occupied the service slot
// while incorrectly displaying the new label and preventing reconnection.
import "@/tests/helpers/english-request-locale";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { db, truncateAll } from "@/tests/integration/helpers/db";
import { changeMethod } from "@/app/actions/login-methods";
import {
  securityMethods,
  editSecurityMethod,
  checkSecurityCode,
  claimPasskeyOffer,
} from "@/app/actions/security-methods";
import { buildAccountExport } from "@/lib/account-export";
import { performImmediateUserDeletion } from "@/lib/account-deletion";
import { newSession } from "@/lib/login-methods";
import {
  completeAuthorization,
  finishAuthorization,
  formReceipt,
  linkContinuationState,
} from "@/lib/oidc-account";
import { providerPatch, resolveProvider } from "@/lib/oidc-config";

const state = vi.hoisted(() => ({
  session: null as { userId: string; sessionId: string } | null,
  send: vi.fn(),
  notice: vi.fn(),
}));
vi.mock("@/lib/session", () => ({
  SESSION_TTL: 604800,
  getSession: async () => state.session,
  writeSessionCookie: async (session: NonNullable<typeof state.session>) => {
    state.session = session;
  },
}));
vi.mock("@/lib/login-delivery", () => ({ enqueueProof: state.send, enqueue: state.notice }));
vi.mock("next/headers", () => ({ cookies: async () => ({ delete: vi.fn() }) }));

let emailMethod = "";
beforeEach(async () => {
  await truncateAll();
  vi.clearAllMocks();
  vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://example.test");
  vi.stubEnv("SMTP_HOST", "smtp.example.test");
  await db.user.create({
    data: { id: "owner", email: "host@example.test", activatedAt: new Date() },
  });
  await db.signInMethod.updateMany({
    where: { userId: "owner" },
    data: { verifiedAt: new Date() },
  });
  emailMethod = (await db.signInMethod.findFirstOrThrow({ where: { userId: "owner" } })).id;
  state.session = (await newSession(db, "owner", emailMethod)).session;
});
afterEach(() => {
  vi.unstubAllEnvs();
});

async function passkey(id: string, userId = "owner", rpId = "example.test") {
  return db.signInMethod.create({
    data: {
      id,
      userId,
      kind: "passkey",
      service: "passkey",
      verifiedAt: new Date(),
      passkey: {
        create: {
          name: "Tablet",
          credentialId: "credential-" + id,
          publicKey: new Uint8Array([1]),
          counter: BigInt(0),
          aaguid: "fixture",
          backupEligible: true,
          backedUp: false,
          transports: [],
          rpId,
        },
      },
    },
  });
}

async function customIdentity(userId: string, issuer: string, subject: string) {
  return db.signInMethod.create({
    data: {
      userId,
      service: "oidc:custom",
      kind: "federated",
      verifiedAt: new Date(),
      federated: { create: { issuer, subject, provider: "custom" } },
    },
  });
}

it.each(["enroll", "link"] as const)(
  "requires separate proof and consent to %s a new issuer, retaining the original on failure",
  async (purpose) => {
    const old = await customIdentity("owner", "https://a.example.test", "old");
    const issuer = "https://b.example.test";
    const map = providerPatch(
      {
        id: "custom",
        label: "New provider",
        issuer,
        clientId: "test",
        secret: "fixture",
        scopes: "openid",
        enabled: true,
      },
      {}
    );
    await db.systemConfig.createMany({
      data: Object.entries(map).map(([key, value]) => ({ key, value })),
    });
    const provider = resolveProvider("custom", map)!;
    const view = await securityMethods();
    expect(view?.methods.find((m) => m.id === old.id)).toMatchObject({
      label: "Previous sign-in provider",
      available: false,
    });
    expect(JSON.stringify(view)).not.toContain("https://a.example.test");
    const consent = view?.addProviders[0]?.replaceMethodId;
    expect(consent).toBeTruthy();
    expect(view?.addProviders[0]).toMatchObject({
      label: "New provider",
      replaceMethodId: consent,
    });
    const sessionId = state.session!.sessionId;
    expect(await linkContinuationState("owner", sessionId, provider)).toEqual({
      canLink: true,
      replaceMethodId: consent,
      isGuest: true,
      name: "",
    });
    const row = await db.authTransaction.create({
      data: {
        id: "exchange",
        purpose: purpose === "link" ? "oidc:finish" : "oidc:redeeming",
        userId: "owner",
        sessionId: purpose === "link" ? null : sessionId,
        provider: "custom",
        revision: provider.revision,
        browserHash: "fixture",
        data: "",
        expiresAt: new Date(Date.now() + 60000),
      },
    });
    const connect = (replaceMethodId?: string, subject = "new") => {
      const proof = { issuer, subject, name: "", chatId: null, email: null, redirect: "/profile" };
      return purpose === "link"
        ? finishAuthorization(
            row,
            proof,
            formReceipt(row.id, sessionId),
            undefined,
            replaceMethodId
          )
        : completeAuthorization({ row, proof, purpose, methodId: undefined, replaceMethodId });
    };
    await expect(connect()).rejects.toThrow();
    await expect(connect("0".repeat(64))).rejects.toThrow();
    await db.session.update({ where: { id: sessionId }, data: { methodId: old.id } });
    expect(await linkContinuationState("owner", sessionId, provider)).toEqual({
      canLink: false,
      replaceMethodId: undefined,
      isGuest: false,
      name: "",
    });
    await expect(connect(consent)).rejects.toThrow();
    await db.session.update({ where: { id: sessionId }, data: { methodId: emailMethod } });
    await db.session.update({
      where: { id: sessionId },
      data: { authenticatedAt: new Date(Date.now() - 20 * 60_000) },
    });
    expect(await linkContinuationState("owner", sessionId, provider)).toEqual({
      canLink: false,
      replaceMethodId: undefined,
      isGuest: false,
      name: "",
    });
    await db.session.update({ where: { id: sessionId }, data: { authenticatedAt: new Date() } });
    await db.user.update({
      where: { id: "owner" },
      data: { deletionScheduledAt: new Date(Date.now() + 86_400_000) },
    });
    expect(await linkContinuationState("owner", sessionId, provider)).toEqual({
      canLink: false,
      replaceMethodId: undefined,
      isGuest: false,
      name: "",
    });
    await db.user.update({ where: { id: "owner" }, data: { deletionScheduledAt: null } });
    await db.user.create({ data: { id: "other" } });
    await customIdentity("other", issuer, "taken");
    await expect(connect(consent, "taken")).rejects.toThrow();
    expect(await db.federatedIdentity.findUnique({ where: { id: old.id } })).toMatchObject({
      subject: "old",
    });
    expect(state.notice).not.toHaveBeenCalled();
    await expect(connect(consent!)).resolves.toBe("/profile");
    expect(state.session?.sessionId).not.toBe(sessionId);
    expect(state.notice).toHaveBeenCalledOnce();
    expect(await db.federatedIdentity.findMany({ where: { method: { userId: "owner" } } })).toEqual(
      [expect.objectContaining({ issuer, subject: "new" })]
    );
    expect(
      (await linkContinuationState("owner", state.session!.sessionId, provider)).replaceMethodId
    ).toBeUndefined();
    expect((await securityMethods())?.addProviders).toEqual([]);
  }
);

it("offers a passkey once across tabs and excludes unsupported origins", async () => {
  vi.stubEnv("NEXT_PUBLIC_APP_URL", "http://example.test");
  expect(await claimPasskeyOffer()).toBe(false);
  vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://example.test");
  expect((await Promise.all([claimPasskeyOffer(), claimPasskeyOffer()])).sort()).toEqual([
    false,
    true,
  ]);
  expect(await claimPasskeyOffer()).toBe(false);
});

it("renames only an owned credential and projects no credential material", async () => {
  await passkey("a");
  await passkey("b");
  await db.user.create({ data: { id: "other" } });
  await passkey("c", "other");
  expect(await claimPasskeyOffer()).toBe(false);
  const rename = (methodId: string) =>
    editSecurityMethod({ type: "rename", methodId, name: "Phone" });
  expect(await rename("c")).toEqual({ state: "error" });
  expect(await rename("b")).toEqual({ state: "renamed" });
  const view = await securityMethods();
  expect(view?.methods.find((m) => m.id === "a")?.label).toBe("Tablet");
  expect(view?.methods.find((m) => m.id === "b")?.label).toBe("Phone");
  expect(view?.methods.find((m) => m.id === "c")).toBeUndefined();
  expect(JSON.stringify(view)).not.toMatch(/credential-|publicKey|subject|aaguid/);
});

it("requires a surviving method for removal and isolates identity checks from contact intents and other sessions", async () => {
  await passkey("a");
  const initial = state.session;
  const current = (await newSession(db, "owner", "a")).session;
  state.session = current;
  const remove = () => editSecurityMethod({ type: "remove", methodId: "a" });
  expect(await remove()).toEqual({ state: "identity" });
  const challenge = await checkSecurityCode({ methodId: emailMethod });
  if (challenge.state !== "code") throw new Error("No proof");
  const proof = { flow: challenge.flow, code: state.send.mock.calls.at(-1)![0].code };
  expect(await changeMethod(proof)).toEqual({ state: "error" });
  state.session = initial;
  expect(await checkSecurityCode(proof)).toEqual({ state: "error" });
  state.session = current;
  expect(await checkSecurityCode(proof)).toEqual({ state: "done" });
  expect(await checkSecurityCode(proof)).toEqual({ state: "error" });
  expect(await remove()).toEqual({ state: "done" });
  expect(await db.session.count()).toBe(1);
  expect(await db.passkey.count()).toBe(0);
  expect(state.session?.sessionId).not.toBe(current.sessionId);
  expect(state.notice).toHaveBeenCalledTimes(1);
});

it("counts only correctly scoped passkeys and accepts a recent passkey for contact changes", async () => {
  await passkey("a");
  await passkey("b", "owner", "other.test");
  state.session = (await newSession(db, "owner", "a")).session;
  expect(await changeMethod({ service: "email", remove: true })).toEqual({ state: "done" });
  expect(await editSecurityMethod({ type: "remove", methodId: "a" })).toEqual({ state: "last" });
  expect((await securityMethods())?.methods.find((m) => m.id === "a")?.last).toBe(true);
  await db.session.updateMany({ data: { authenticatedAt: new Date(0) } });
  expect(await editSecurityMethod({ type: "rename", methodId: "a", name: "Phone" })).toEqual({
    state: "identity",
  });
});
it("exports only safe credential details and removes all credential material on deletion", async () => {
  await passkey("a");
  await db.signInMethod.create({
    data: {
      userId: "owner",
      kind: "federated",
      service: "oidc:google",
      verifiedAt: new Date(),
      federated: {
        create: {
          provider: "google",
          issuer: "https://accounts.google.com",
          subject: "opaque-subject",
        },
      },
    },
  });
  await db.authTransaction.create({
    data: {
      id: "pending",
      purpose: "enroll",
      userId: "owner",
      browserHash: "fixture",
      data: "fixture",
      expiresAt: new Date(Date.now() + 60000),
    },
  });
  const exported = await buildAccountExport("owner");
  expect(exported?.signInMethods.find((m) => m.kind === "passkey")?.passkey).toEqual({
    name: "Tablet",
    lastUsedAt: null,
  });
  expect(JSON.stringify(exported)).not.toMatch(
    /opaque-subject|credential-a|passkeyHandle|publicKey|browserHash|aaguid/
  );
  await performImmediateUserDeletion("owner");
  expect(await db.passkey.count()).toBe(0);
  expect(await db.federatedIdentity.count()).toBe(0);
  expect(await db.authTransaction.count()).toBe(0);
  expect(await db.session.count()).toBe(0);
});
