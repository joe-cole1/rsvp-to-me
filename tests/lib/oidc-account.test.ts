import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthTransaction } from "@/app/generated/prisma/client";
import type { Identity } from "@/lib/oidc";
import type { ProviderConfig } from "@/lib/oidc-config";
import {
  completeAuthorization,
  finishAuthorization,
  formReceipt,
  replacementReceipt,
} from "@/lib/oidc-account";

const mocks = vi.hoisted(() => {
  const tx = {
    $executeRaw: vi.fn(),
    authTransaction: { create: vi.fn(), deleteMany: vi.fn() },
    accountLoginIdentity: { findFirst: vi.fn() },
    federatedIdentity: { findUnique: vi.fn(), updateMany: vi.fn() },
    signInMethod: { findFirst: vi.fn(), findMany: vi.fn(), create: vi.fn(), delete: vi.fn() },
    user: { findFirst: vi.fn(), findUniqueOrThrow: vi.fn(), create: vi.fn(), update: vi.fn() },
    systemConfig: { findUnique: vi.fn() },
    hostInviteCode: { findUnique: vi.fn(), update: vi.fn() },
  };
  return {
    tx,
    transaction: vi.fn((work: (client: typeof tx) => Promise<unknown>) => work(tx)),
    jar: { set: vi.fn(), delete: vi.fn(), get: vi.fn() },
    session: vi.fn(),
    publish: vi.fn(),
    login: vi.fn(),
    change: vi.fn(),
    check: vi.fn(),
    recent: vi.fn(),
    lock: vi.fn(),
    provider: vi.fn(),
    notify: vi.fn(),
    encrypt: vi.fn(),
    adopt: vi.fn(),
    locale: vi.fn(),
  };
});

vi.mock("@/lib/db", () => ({ db: { ...mocks.tx, $transaction: mocks.transaction } }));
vi.mock("next/headers", () => ({ cookies: async () => mocks.jar }));
vi.mock("@/lib/session", () => ({ getSession: mocks.session, writeSessionCookie: mocks.publish }));
vi.mock("@/lib/login-delivery", () => ({ enqueue: mocks.notify }));
vi.mock("@/lib/crypto", () => ({ encryptConfig: mocks.encrypt }));
vi.mock("@/lib/login-methods", () => ({
  digest: (...parts: string[]) => JSON.stringify(parts),
  lockAccount: mocks.lock,
  binding: (delivery: unknown) => delivery,
}));
vi.mock("@/lib/method-policy", () => ({
  completeMethodLogin: mocks.login,
  completeMethodChange: mocks.change,
  markIdentityCheck: mocks.check,
  requireRecentSession: mocks.recent,
}));
vi.mock("@/lib/oidc-config", () => ({
  appOrigin: () => new URL("https://events.example.org"),
  providerCallbackUrl: () => "https://events.example.org/callback",
}));
vi.mock("@/lib/oidc", async (original) => ({
  ...(await original<typeof import("@/lib/oidc")>()),
  currentProvider: mocks.provider,
}));
vi.mock("@/i18n/preferences", () => ({
  adoptLoginLocale: mocks.adopt,
  writeLocaleCookie: mocks.locale,
}));
vi.mock("@/i18n/server", () => ({ getRequestLocale: async () => "en-US" }));

const { tx } = mocks;
const provider: ProviderConfig = {
  id: "custom",
  issuer: "https://id.example.org",
  label: "Example",
  revision: "current",
  clientId: "client",
  clientSecret: "",
  scopes: "openid",
  botId: null,
};
const proof: Identity = {
  issuer: provider.issuer,
  subject: "subject",
  email: null,
  chatId: null,
  name: "Alex",
  redirect: "/dashboard",
};
const row: AuthTransaction = {
  id: "request",
  browserHash: "browser",
  provider: provider.id,
  revision: provider.revision,
  userId: null,
  sessionId: null,
  purpose: "oidc:redeeming",
  data: "",
  createdAt: new Date(),
  expiresAt: new Date(Date.now() + 600_000),
};
const account = { userId: "owner", sessionId: "session" };
const pending = { ...row, purpose: "oidc:finish" };
const signup = { name: "Alex" };
const receipt = formReceipt(pending.id);
const consent = formReceipt(pending.id, account.sessionId);
const callback = { row, proof, purpose: "login", methodId: undefined } as const;
const enroll = { ...callback, row: { ...row, ...account }, purpose: "enroll" } as const;
const check = { ...enroll, purpose: "check", methodId: "identity" } as const;
const owner = { id: "identity", method: { userId: account.userId } };
const previous = {
  id: "previous",
  verifiedAt: new Date(),
  federated: { provider: "custom", issuer: "https://old.example.org" },
};

beforeEach(() => {
  vi.resetAllMocks();
  mocks.provider.mockResolvedValue(provider);
  mocks.encrypt.mockReturnValue("encrypted");
  mocks.session.mockResolvedValue(null);
  mocks.recent.mockResolvedValue({ methodId: "independent" });
  const login = { user: { id: "owner", preferredLocale: "de-DE" }, session: { id: "renewed" } };
  mocks.login.mockResolvedValue(login);
  mocks.change.mockResolvedValue(login);
  tx.authTransaction.deleteMany.mockResolvedValue({ count: 1 });
  tx.federatedIdentity.updateMany.mockResolvedValue({ count: 1 });
  tx.signInMethod.create.mockResolvedValue({ id: "attached" });
  tx.signInMethod.findMany.mockResolvedValue([]);
  tx.user.create.mockResolvedValue({ id: account.userId });
  tx.systemConfig.findUnique.mockResolvedValue({ value: "false" });
});

describe("OIDC callback", () => {
  it("switches to the proven owner without connecting the initiating account", async () => {
    tx.federatedIdentity.findUnique.mockResolvedValue(owner);
    mocks.adopt.mockResolvedValue("de-DE");
    expect(
      await completeAuthorization({
        ...callback,
        row: { ...row, sessionId: "other-session", userId: "other" },
      })
    ).toBe(proof.redirect);
    expect(tx.federatedIdentity.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { issuer_subject: { issuer: proof.issuer, subject: proof.subject } },
      })
    );
    expect(mocks.lock).toHaveBeenCalledWith(tx, account.userId);
    expect(mocks.login).toHaveBeenCalledWith(tx, account.userId, owner.id);
    expect(mocks.publish).toHaveBeenCalledWith({ id: "renewed" });
    expect(mocks.locale).toHaveBeenCalledWith("de-DE");
    expect(tx.signInMethod.create).not.toHaveBeenCalled();
  });

  it("refreshes only the requested method and session on an identity check", async () => {
    tx.federatedIdentity.findUnique.mockResolvedValue(owner);
    await completeAuthorization(check);
    expect(mocks.check).toHaveBeenCalledWith(tx, account.userId, account.sessionId, owner.id);
    expect(mocks.publish).not.toHaveBeenCalled();
    expect(mocks.login).not.toHaveBeenCalled();
  });

  it.each([null, { ...owner, id: "other" }, { ...owner, method: { userId: "other" } }])(
    "rejects an unlinked or mismatched identity during an identity check (%#)",
    async (identity) => {
      tx.federatedIdentity.findUnique.mockResolvedValue(identity);
      await expect(completeAuthorization(check)).rejects.toThrow();
      expect(mocks.check).not.toHaveBeenCalled();
      expect(tx.authTransaction.create).not.toHaveBeenCalled();
    }
  );

  it.each(["issuer", "replay", "revoked"])(
    "fails closed on %s changes at redemption",
    async (reason) => {
      tx.federatedIdentity.findUnique.mockResolvedValue(owner);
      if (reason === "issuer")
        mocks.provider.mockResolvedValue({ ...provider, issuer: "https://other.example.org" });
      if (reason === "replay") tx.authTransaction.deleteMany.mockResolvedValue({ count: 0 });
      if (reason === "revoked") tx.federatedIdentity.updateMany.mockResolvedValue({ count: 0 });
      await expect(completeAuthorization(callback)).rejects.toThrow();
      expect(mocks.login).not.toHaveBeenCalled();
      expect(mocks.publish).not.toHaveBeenCalled();
    }
  );

  it("holds an encrypted continuation for a matching email without auto-linking", async () => {
    tx.user.findFirst.mockResolvedValue({ id: account.userId });
    const email = "alex@example.org";
    const result = await completeAuthorization({ ...callback, proof: { ...proof, email } });
    expect(result).toBe("/auth/oidc/finish");
    expect(tx.user.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { email: { equals: email, mode: "insensitive" }, deletedAt: null },
      })
    );
    expect(tx.authTransaction.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        userId: account.userId,
        purpose: "oidc:finish",
        revision: provider.revision,
        data: "encrypted",
      }),
    });
    expect(mocks.jar.set).toHaveBeenCalledWith("__Host-rsvp-oidc-finish", expect.any(String), {
      httpOnly: true,
      secure: true,
      path: "/",
      sameSite: "lax",
      maxAge: 600,
    });
    expect(mocks.publish).not.toHaveBeenCalled();
    expect(tx.signInMethod.create).not.toHaveBeenCalled();
  });

  it("checks the same bot and an active private chat before reserving the matching account", async () => {
    mocks.provider.mockResolvedValue({ ...provider, id: "telegram", botId: "123" });
    tx.accountLoginIdentity.findFirst.mockResolvedValue(owner);
    await completeAuthorization({ ...callback, proof: { ...proof, chatId: "456" } });
    expect(tx.accountLoginIdentity.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          botId: "123",
          destination: "456",
          revokedAt: null,
          method: { revokedAt: null, user: { deletedAt: null } },
        }),
      })
    );
    expect(tx.authTransaction.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ userId: account.userId }),
    });
    expect(mocks.login).not.toHaveBeenCalled();
  });
});

describe("enrollment and custom issuer replacement", () => {
  it("requires an initiating session and rejects claims belonging to another account", async () => {
    await expect(completeAuthorization({ ...enroll, row })).rejects.toThrow();
    tx.user.findFirst.mockResolvedValue({ id: "other" });
    await expect(
      completeAuthorization({ ...enroll, proof: { ...proof, email: "other@example.org" } })
    ).rejects.toThrow();
    expect(tx.signInMethod.create).not.toHaveBeenCalled();
    expect(mocks.change).not.toHaveBeenCalled();
  });

  it("offers replacement only for a stored identity from another custom issuer", async () => {
    expect(replacementReceipt(previous, { ...provider, id: "google" })).toBeUndefined();
    expect(
      replacementReceipt(
        { ...previous, federated: { provider: "google", issuer: previous.federated.issuer } },
        provider
      )
    ).toBeUndefined();
    expect(
      replacementReceipt(previous, { ...provider, issuer: previous.federated.issuer })
    ).toBeUndefined();
    expect(replacementReceipt({ ...previous, federated: null }, provider)).toBeUndefined();
  });

  it("replaces only the specifically confirmed connection and notifies active contacts", async () => {
    tx.signInMethod.findFirst.mockResolvedValue(previous);
    const replaceMethodId = replacementReceipt(previous, provider);
    const target = { channel: "email", revokedAt: null };
    tx.signInMethod.findMany.mockResolvedValue([
      { delivery: target },
      { delivery: null },
      { delivery: { revokedAt: new Date() } },
    ]);
    await completeAuthorization({ ...enroll, replaceMethodId });
    expect(mocks.recent).toHaveBeenCalledWith(tx, account.userId, account.sessionId);
    expect(tx.signInMethod.delete).toHaveBeenCalledWith({ where: { id: previous.id } });
    expect(mocks.change).toHaveBeenCalledWith(tx, account.userId, "attached");
    expect(mocks.notify).toHaveBeenCalledTimes(1);
    expect(mocks.notify).toHaveBeenCalledWith({ userId: account.userId, target, locale: "de-DE" });
    expect(mocks.adopt).not.toHaveBeenCalled();
  });

  it.each(["absent", "stale", "current", "removed"])(
    "preserves the previous link on %s consent",
    async (reason) => {
      tx.signInMethod.findFirst.mockResolvedValue(reason === "removed" ? null : previous);
      if (reason === "current") mocks.recent.mockResolvedValue({ methodId: previous.id });
      const replaceMethodId =
        reason === "absent"
          ? undefined
          : replacementReceipt(
              previous,
              reason === "stale" ? { ...provider, revision: "old" } : provider
            );
      await expect(completeAuthorization({ ...enroll, replaceMethodId })).rejects.toThrow();
      expect(tx.signInMethod.delete).not.toHaveBeenCalled();
      expect(tx.signInMethod.create).not.toHaveBeenCalled();
      expect(mocks.publish).not.toHaveBeenCalled();
    }
  );
});

describe("registration and explicit linking", () => {
  it("permits contactless registration under open registration without assigning contact authority", async () => {
    tx.systemConfig.findUnique.mockResolvedValue({ value: "true" });
    expect(await finishAuthorization(pending, proof, receipt, signup)).toBe(proof.redirect);
    expect(tx.user.create).toHaveBeenCalledWith({
      data: { name: signup.name, role: "HOST", activatedAt: expect.any(Date) },
    });
    expect(tx.signInMethod.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          kind: "federated",
          service: "oidc:custom",
          userId: account.userId,
          federated: {
            create: expect.objectContaining({ issuer: proof.issuer, subject: proof.subject }),
          },
        }),
      })
    );
    expect(tx.hostInviteCode.update).not.toHaveBeenCalled();
    expect(mocks.login).toHaveBeenCalledWith(tx, account.userId, "attached");
    expect(mocks.jar.delete).toHaveBeenCalledOnce();
  });

  it("consumes the invitation once in the same serializable registration transaction", async () => {
    tx.hostInviteCode.findUnique.mockResolvedValue({
      id: "invite",
      active: true,
      maxUses: 1,
      uses: 0,
    });
    await finishAuthorization(pending, proof, receipt, { ...signup, inviteCode: "invitation" });
    expect(mocks.transaction).toHaveBeenCalledWith(expect.any(Function), {
      isolationLevel: "Serializable",
    });
    expect(tx.hostInviteCode.update).toHaveBeenCalledWith({
      where: { id: "invite" },
      data: { uses: { increment: 1 } },
    });
    expect(tx.user.create).toHaveBeenCalledOnce();
  });

  it.each([
    null,
    { active: false },
    { active: true, expiresAt: new Date(0) },
    { active: true, maxUses: 1, uses: 1 },
  ])("rejects absent, inactive, expired or exhausted invitations (%#)", async (invitation) => {
    tx.hostInviteCode.findUnique.mockResolvedValue(invitation);
    await expect(
      finishAuthorization(pending, proof, receipt, {
        ...signup,
        inviteCode: invitation ? "invitation" : undefined,
      })
    ).rejects.toThrow();
    expect(tx.hostInviteCode.update).not.toHaveBeenCalled();
    expect(tx.user.create).not.toHaveBeenCalled();
    expect(mocks.jar.delete).not.toHaveBeenCalled();
  });

  it("requires separate proof and explicit consent from the matching account", async () => {
    const matched = { ...pending, userId: account.userId };
    await expect(finishAuthorization(matched, proof, receipt, signup)).rejects.toThrow();
    mocks.session.mockResolvedValue({ ...account, userId: "other" });
    await expect(finishAuthorization(matched, proof, consent)).rejects.toThrow();
    mocks.session.mockResolvedValue(account);
    await expect(finishAuthorization(matched, proof, receipt)).rejects.toThrow();
    await expect(finishAuthorization(matched, proof, consent, signup)).rejects.toThrow();
    expect(tx.signInMethod.create).not.toHaveBeenCalled();
    await finishAuthorization(matched, proof, consent);
    expect(mocks.recent).toHaveBeenCalledWith(tx, account.userId, account.sessionId);
    expect(mocks.change).toHaveBeenCalledWith(tx, account.userId, "attached");
    expect(tx.user.create).not.toHaveBeenCalled();
    expect(mocks.publish).toHaveBeenCalledOnce();
  });

  it("promotes a matching guest account during OIDC registration linking and sends security notices", async () => {
    const matched = { ...pending, userId: account.userId };
    const registerProof = { ...proof, register: true };
    mocks.session.mockResolvedValue(account);
    tx.user.findUniqueOrThrow.mockResolvedValue({ role: "GUEST" });
    tx.hostInviteCode.findUnique.mockResolvedValue({
      id: "invite",
      active: true,
      maxUses: 1,
      uses: 0,
    });
    tx.signInMethod.findMany.mockResolvedValue([
      { delivery: { channel: "email", revokedAt: null } },
    ]);
    await expect(finishAuthorization(matched, registerProof, consent)).rejects.toThrow();
    await finishAuthorization(matched, registerProof, consent, {
      name: "Promoted",
      inviteCode: "HOST",
    });
    expect(tx.hostInviteCode.update).toHaveBeenCalledWith({
      where: { id: "invite" },
      data: { uses: { increment: 1 } },
    });
    expect(tx.user.update).toHaveBeenCalledWith({
      where: { id: account.userId },
      data: { role: "HOST", name: "Promoted" },
    });
    expect(mocks.change).toHaveBeenCalledWith(tx, account.userId, "attached");
    expect(mocks.notify).toHaveBeenCalledOnce();
  });
});
