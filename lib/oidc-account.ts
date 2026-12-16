import "server-only";
import { randomBytes } from "node:crypto";
import { cookies } from "next/headers";
import type { AuthTransaction } from "@/app/generated/prisma/client";
import { LOCALE_COOKIE, resolveLocale } from "@/i18n/config";
import { adoptLoginLocale, writeLocaleCookie } from "@/i18n/preferences";
import { getRequestLocale } from "@/i18n/server";
import { encryptConfig } from "./crypto";
import { db } from "./db";
import { binding, digest, lockAccount, recentMs, type Tx } from "./login-methods";
import { enqueue } from "./login-delivery";
import {
  completeMethodChange,
  completeMethodLogin,
  markIdentityCheck,
  requireRecentSession,
} from "./method-policy";
import {
  continuationAction,
  currentProvider,
  finishCookie,
  finishCookieDeletion,
  oidcLifetime,
  transactionCookie,
  type Identity,
  type exchangeAuthorization,
} from "./oidc";
import { providerCallbackUrl, type ProviderConfig } from "./oidc-config";
import { getSession, writeSessionCookie } from "./session";

type Login = Awaited<ReturnType<typeof completeMethodLogin>>;
type Exchange = Awaited<ReturnType<typeof exchangeAuthorization>>;

// A matching claim is a reason to require independent account proof. It
// never grants ownership or creates a delivery method, even for Google.
export async function matchingAccount(tx: Tx, proof: Identity, provider: ProviderConfig) {
  if (proof.email) {
    const match = await tx.user.findFirst({
      where: { email: { equals: proof.email, mode: "insensitive" }, deletedAt: null },
      select: { id: true },
    });
    if (match) return match.id;
  }
  if (proof.chatId && provider.id === "telegram") {
    const match = await tx.accountLoginIdentity.findFirst({
      where: {
        channel: "telegram",
        destination: proof.chatId,
        botId: provider.botId,
        revokedAt: null,
        method: { revokedAt: null, user: { deletedAt: null } },
      },
      select: { method: { select: { userId: true } } },
    });
    if (match) return match.method.userId;
  }
  return null;
}

// The confirmation names a specific destination. An intervening change of
// issuer, client or credential must invalidate it before the callback commits.
export function replacementReceipt(
  method: { id: string; federated: { provider: string; issuer: string } | null },
  provider: ProviderConfig
) {
  if (
    provider.id !== "custom" ||
    method.federated?.provider !== "custom" ||
    method.federated.issuer === provider.issuer
  )
    return undefined;
  return digest("oidc:replace", method.id, provider.revision);
}

export async function replacementMethodId(userId: string, provider: ProviderConfig) {
  if (provider.id !== "custom") return undefined;
  const method = await db.signInMethod.findFirst({
    where: {
      userId,
      kind: "federated",
      service: "oidc:custom",
      revokedAt: null,
      verifiedAt: { not: null },
    },
    select: { id: true, federated: { select: { provider: true, issuer: true } } },
  });
  return method ? replacementReceipt(method, provider) : undefined;
}

export async function linkContinuationState(
  userId: string,
  sessionId: string,
  provider: ProviderConfig
) {
  const live = await db.session.findFirst({
    where: {
      id: sessionId,
      userId,
      expiresAt: { gt: new Date() },
      user: { deletedAt: null, deletionScheduledAt: null, id: { not: "system" } },
      method: { userId, revokedAt: null, verifiedAt: { not: null } },
    },
    select: { methodId: true, authenticatedAt: true, user: { select: { role: true, name: true } } },
  });
  if (!live || Date.now() - live.authenticatedAt.getTime() > recentMs) {
    return { canLink: false, replaceMethodId: undefined, isGuest: false, name: "" } as const;
  }
  const isGuest = live.user.role === "GUEST";
  const name = live.user.name ?? "";
  if (provider.id !== "custom") {
    return { canLink: true, replaceMethodId: undefined, isGuest, name } as const;
  }
  const existing = await db.signInMethod.findFirst({
    where: {
      userId,
      kind: "federated",
      service: "oidc:custom",
      revokedAt: null,
      verifiedAt: { not: null },
    },
    select: { id: true, federated: { select: { provider: true, issuer: true } } },
  });
  const replaceMethodId = existing ? replacementReceipt(existing, provider) : undefined;
  if (replaceMethodId && existing?.id === live.methodId) {
    return { canLink: false, replaceMethodId: undefined, isGuest: false, name: "" } as const;
  }
  return { canLink: true, replaceMethodId, isGuest, name } as const;
}

async function attach(
  tx: Tx,
  userId: string,
  proof: Identity,
  provider: ProviderConfig,
  currentMethodId?: string | null,
  replaceMethodId?: string
) {
  const service = "oidc:" + provider.id;
  const match = await matchingAccount(tx, proof, provider);
  if (match && match !== userId) throw new Error("Cannot connect account");
  const existing = await tx.signInMethod.findFirst({
    where: { userId, kind: "federated", service, revokedAt: null },
    select: { id: true, verifiedAt: true, federated: { select: { provider: true, issuer: true } } },
  });
  if (existing || replaceMethodId) {
    if (
      !existing?.verifiedAt ||
      !currentMethodId ||
      currentMethodId === existing.id ||
      !replaceMethodId ||
      replaceMethodId !== replacementReceipt(existing, provider)
    )
      throw new Error("Cannot replace account");
    // The account and configuration are locked. A failed insert, including
    // an issuer/subject collision, rolls the old link back with the transaction.
    await tx.signInMethod.delete({ where: { id: existing.id } });
  }
  const now = new Date();
  // The issuer/subject unique index arbitrates concurrent attempts to link
  // the same provider identity to different accounts.
  return tx.signInMethod.create({
    data: {
      userId,
      service,
      kind: "federated",
      verifiedAt: now,
      federated: {
        create: {
          issuer: proof.issuer,
          subject: proof.subject,
          provider: provider.id,
          botId: provider.botId,
          lastUsedAt: now,
        },
      },
    },
    select: { id: true },
  });
}

async function consumeTransaction(tx: Tx, row: AuthTransaction, purpose: string, proof: Identity) {
  const provider = await currentProvider(row, tx);
  if (provider.issuer !== proof.issuer) throw new Error("Wrong issuer");
  const deleted = await tx.authTransaction.deleteMany({
    where: {
      id: row.id,
      purpose,
      provider: provider.id,
      revision: provider.revision,
      browserHash: row.browserHash,
      expiresAt: { gt: new Date() },
    },
  });
  if (deleted.count !== 1) throw new Error("Expired sign-in");
  return provider;
}

async function publish(login: Login, change: boolean) {
  await writeSessionCookie(login.session);
  if (!change) {
    const next = await adoptLoginLocale(login.user, (await cookies()).get(LOCALE_COOKIE)?.value);
    if (next) await writeLocaleCookie(next);
    return;
  }
  const methods = await db.signInMethod.findMany({
    where: { userId: login.user.id, revokedAt: null, verifiedAt: { not: null }, kind: "delivery" },
    select: { delivery: true },
  });
  const locale = resolveLocale(login.user.preferredLocale, await getRequestLocale());
  for (const { delivery } of methods) {
    if (delivery && !delivery.revokedAt)
      enqueue({ userId: login.user.id, target: binding(delivery), locale });
  }
}

export async function completeAuthorization({
  row,
  proof,
  purpose,
  methodId,
  replaceMethodId,
}: Exchange) {
  const result = await db.$transaction(async (tx) => {
    if (purpose === "enroll") {
      if (!row.sessionId || !row.userId) throw new Error("Missing session");
      const session = await requireRecentSession(tx, row.userId, row.sessionId);
      const provider = await consumeTransaction(tx, row, "oidc:redeeming", proof);
      const method = await attach(
        tx,
        row.userId,
        proof,
        provider,
        session.methodId,
        replaceMethodId
      );
      return { login: await completeMethodChange(tx, row.userId, method.id) };
    }
    const key = { issuer: proof.issuer, subject: proof.subject };
    const owner = await tx.federatedIdentity.findUnique({
      where: { issuer_subject: key },
      select: { id: true, method: { select: { userId: true } } },
    });
    if (!owner) {
      if (purpose === "check") throw new Error("Wrong account");
      await tx.$executeRaw`SELECT pg_advisory_xact_lock_shared(hashtextextended('telegram:bot-config',0))`;
      const provider = await consumeTransaction(tx, row, "oidc:redeeming", proof);
      const key = randomBytes(32).toString("hex");
      await tx.authTransaction.create({
        data: {
          id: digest("oidc:pending", key),
          browserHash: digest("oidc:finish", key),
          purpose: "oidc:finish",
          provider: provider.id,
          revision: provider.revision,
          userId: await matchingAccount(tx, proof, provider),
          sessionId: row.sessionId,
          data: encryptConfig(JSON.stringify(proof)),
          expiresAt: new Date(Date.now() + oidcLifetime * 1000),
        },
      });
      return { key, provider: provider.id };
    }
    const userId = owner.method.userId;
    await lockAccount(tx, userId);
    const provider = await consumeTransaction(tx, row, "oidc:redeeming", proof);
    const current = await tx.federatedIdentity.updateMany({
      where: {
        ...key,
        id: owner.id,
        provider: provider.id,
        botId: provider.botId,
        method: {
          userId,
          kind: "federated",
          service: "oidc:" + provider.id,
          verifiedAt: { not: null },
          revokedAt: null,
        },
      },
      data: { lastUsedAt: new Date() },
    });
    if (current.count !== 1) throw new Error("Stale identity");
    if (purpose === "check") {
      if (!row.sessionId || userId !== row.userId || owner.id !== methodId)
        throw new Error("Wrong proof");
      await markIdentityCheck(tx, userId, row.sessionId, owner.id);
      return {};
    }
    return { login: await completeMethodLogin(tx, userId, owner.id) };
  });
  if (result.key && result.provider) {
    (await cookies()).set(
      finishCookie(),
      result.key,
      transactionCookie(providerCallbackUrl(result.provider))
    );
    return "/auth/oidc/finish";
  }
  if (result.login) await publish(result.login, purpose === "enroll");
  return proof.redirect;
}

async function requireRegistration(tx: Tx, code?: string) {
  const setting = await tx.systemConfig.findUnique({ where: { key: "open_registration" } });
  if ((setting?.value ?? process.env.OPEN_REGISTRATION) === "true") return;
  if (!code) throw new Error("Invite required");
  await tx.$executeRaw`SELECT id FROM "HostInviteCode" WHERE code=${code} FOR UPDATE`;
  const invitation = await tx.hostInviteCode.findUnique({ where: { code } });
  if (
    !invitation?.active ||
    (invitation.expiresAt && invitation.expiresAt <= new Date()) ||
    (invitation.maxUses !== null && invitation.uses >= invitation.maxUses)
  )
    throw new Error("Invitation unavailable");
  await tx.hostInviteCode.update({
    where: { id: invitation.id },
    data: { uses: { increment: 1 } },
  });
}

// A stale tab cannot confirm a different provider or signed-in account.
export function formReceipt(id: string, sessionId?: string) {
  return digest("oidc:form", id, sessionId ?? "signup");
}

export async function finishAuthorization(
  row: AuthTransaction,
  proof: Identity,
  receipt: string,
  registration?: { name: string; inviteCode?: string },
  replaceMethodId?: string
) {
  const session = await getSession();
  if (receipt !== formReceipt(row.id, session?.sessionId)) throw new Error("Stale form");
  const action = continuationAction(row, session);
  const login = await db.$transaction(
    async (tx) => {
      if (action === "link" && session?.sessionId) {
        const live = await requireRecentSession(tx, session.userId, session.sessionId);
        const owner = proof.register
          ? await tx.user.findUniqueOrThrow({
              where: { id: session.userId },
              select: { role: true },
            })
          : null;
        const promote = owner?.role === "GUEST";
        if (promote ? !registration : !!registration)
          throw new Error(
            promote ? "Registration details required" : "Existing account proof required"
          );
        const provider = await consumeTransaction(tx, row, "oidc:finish", proof);
        if (promote && registration) {
          await requireRegistration(tx, registration.inviteCode);
          await tx.user.update({
            where: { id: session.userId },
            data: { role: "HOST", name: registration.name },
          });
        }
        const method = await attach(
          tx,
          session.userId,
          proof,
          provider,
          live.methodId,
          replaceMethodId
        );
        return completeMethodChange(tx, session.userId, method.id);
      }
      if (action !== "register" || !registration || replaceMethodId)
        throw new Error("Existing account proof required");
      await tx.$executeRaw`SELECT pg_advisory_xact_lock_shared(hashtextextended('telegram:bot-config',0))`;
      const provider = await consumeTransaction(tx, row, "oidc:finish", proof);
      await requireRegistration(tx, registration.inviteCode);
      const user = await tx.user.create({
        data: { name: registration.name, role: "HOST", activatedAt: new Date() },
      });
      await lockAccount(tx, user.id);
      const method = await attach(tx, user.id, proof, provider);
      return completeMethodLogin(tx, user.id, method.id);
    },
    { isolationLevel: "Serializable" }
  );
  (await cookies()).delete(finishCookieDeletion());
  await publish(login, action === "link");
  return proof.redirect;
}
