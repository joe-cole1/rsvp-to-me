"use server";

import { z } from "zod";
import { resolveLocale } from "@/i18n/config";
import { getRequestLocale } from "@/i18n/server";
import { configDigest } from "@/lib/crypto";
import { db } from "@/lib/db";
import { logger, safeErrorFields } from "@/lib/logger";
import { enqueue } from "@/lib/login-delivery";
import { binding, digest } from "@/lib/login-methods";
import { requireLiveSession, requireRecentSession } from "@/lib/method-policy";
import { rateLimit } from "@/lib/rateLimit";
import { confirmSet, createSet } from "@/lib/recovery/saved-codes";
import { getSession } from "@/lib/session";

const error = { state: "error" } as const;

async function administrator() {
  const session = await getSession();
  return session?.sessionId && session.role === "ADMIN"
    ? { userId: session.userId, sessionId: session.sessionId }
    : null;
}

// The only response that ever contains the codes. They stay inactive until
// confirmRecoveryCodes, and the previous set keeps working until then.
export async function createRecoveryCodes() {
  const admin = await administrator();
  if (!admin) return error;
  const { userId, sessionId } = admin;
  if (!(await rateLimit(digest("profile", userId, "recovery-codes"), 5, 900)).success) return error;
  try {
    const set = await db.$transaction(async (tx) => {
      await requireRecentSession(tx, userId, sessionId);
      return createSet(tx, userId);
    });
    return { state: "codes", ...set } as const;
  } catch (err) {
    if (err instanceof Error && err.message === "Identity check required")
      return { state: "identity" } as const;
    logger.warn("auth.method_failed", safeErrorFields(err));
    return error;
  }
}

export async function confirmRecoveryCodes(raw: unknown) {
  const setId = z.uuid().safeParse(raw);
  const admin = await administrator();
  if (!setId.success || !admin) return error;
  const { userId, sessionId } = admin;
  const locale = await getRequestLocale();
  try {
    const owner = await db.$transaction(async (tx) => {
      // Saving the codes can outlast the identity check that created them.
      await requireLiveSession(tx, userId, sessionId);
      if (!(await confirmSet(tx, userId, setId.data))) return null;
      return tx.user.findUniqueOrThrow({
        where: { id: userId },
        select: {
          preferredLocale: true,
          methods: {
            where: { kind: "delivery", verifiedAt: { not: null }, revokedAt: null },
            select: { delivery: true },
          },
        },
      });
    });
    if (!owner) return error;
    logger.info("admin.recovery.codes_created", {
      account: configDigest("recovery-audit", userId),
    });
    for (const { delivery } of owner.methods)
      if (delivery && !delivery.revokedAt)
        enqueue({
          userId,
          target: binding(delivery),
          locale: resolveLocale(owner.preferredLocale, locale),
          notice: "recoveryCreated",
        });
    return { state: "done" } as const;
  } catch (err) {
    logger.warn("auth.method_failed", safeErrorFields(err));
    return error;
  }
}
