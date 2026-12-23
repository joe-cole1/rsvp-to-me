"use server";

import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getRequestLocale, getRequestTranslator } from "@/i18n/server";
import { lockAndRecheckAdmin } from "@/app/actions/admin/session";
import { assertAdmin } from "@/lib/auth-guards";
import { getFreshSystemConfigMap } from "@/lib/config";
import { db } from "@/lib/db";
import { detectLegacyTransportStatus } from "@/lib/delivery-policy.cjs";
import { sendSavedEffectiveEmailTestNoFallback } from "@/lib/email";
import {
  effectiveConfigRevision,
  getLegacyNotificationStatus,
  LEGACY_CLEANUP_PURPOSE_PREFIX,
  LEGACY_CLEANUP_TTL_MS,
  legacyChannelRemovals,
  legacyCleanupBindingDigest,
  legacyKeyStateDigest,
  type LegacyChannel,
  type LegacyUnlockSummary,
  type SafeLegacyNotificationStatus,
} from "@/lib/legacy-notification-config";
import { lockLoginConfig } from "@/lib/login-controls";
import { config } from "@/lib/login-methods";
import { applyAuthChange, previewAuthChange } from "@/lib/method-policy";
import { rateLimit } from "@/lib/rateLimit";
import { sendSavedEffectiveSmsTestNoFallback } from "@/lib/sms";

const channelSchema = z.enum(["email", "sms"]);
const emailRecipientSchema = z.string().trim().email().max(100);
const phoneRecipientSchema = z
  .string()
  .trim()
  .regex(/^\+[1-9]\d{6,14}$/);

const testSchema = z.strictObject({
  channel: channelSchema,
  recipient: z.string().trim().min(1).max(200),
});

const clearSchema = z.strictObject({
  channel: channelSchema,
  confirmationToken: z.string().trim().min(1).max(128),
  // How many accounts the administrator was told would lose sign-in.
  affected: z.number().int().nonnegative().optional(),
});

async function resolveLegacyNotificationStatusForAdmin(
  admin: { userId: string; sessionId?: string },
  map: Record<string, string>
): Promise<SafeLegacyNotificationStatus> {
  const unlocks: Partial<Record<LegacyChannel, LegacyUnlockSummary>> = {};
  if (admin.sessionId) {
    const now = new Date();
    const detected = detectLegacyTransportStatus(map, process.env, { allowConsole: false });
    const rows = await db.authTransaction.findMany({
      where: {
        userId: admin.userId,
        sessionId: admin.sessionId,
        expiresAt: { gt: now },
        purpose: {
          in: [`${LEGACY_CLEANUP_PURPOSE_PREFIX}email`, `${LEGACY_CLEANUP_PURPOSE_PREFIX}sms`],
        },
      },
      orderBy: { createdAt: "desc" },
    });
    for (const channel of ["email", "sms"] as const) {
      const row = rows.find((r) => r.purpose === `${LEGACY_CLEANUP_PURPOSE_PREFIX}${channel}`);
      if (!row) continue;
      const base = detected[channel];
      if (!base.hasLegacyDb || !base.replacementReady) continue;
      const revision = effectiveConfigRevision(channel, map, process.env);
      const keyState = legacyKeyStateDigest(channel, map);
      const expectedHash = legacyCleanupBindingDigest({
        userId: admin.userId,
        sessionId: admin.sessionId,
        channel,
        provider: base.effectiveProvider,
        revision,
        keyState,
      });
      if (
        row.provider === base.effectiveProvider &&
        row.revision === revision &&
        row.browserHash === expectedHash
      ) {
        unlocks[channel] = {
          confirmationToken: row.id,
          testedProvider: base.effectiveProvider,
          expiresAt: row.expiresAt.toISOString(),
          keysToRemove: legacyChannelRemovals(channel, map),
        };
      }
    }
  }
  return getLegacyNotificationStatus(map, process.env, unlocks);
}

export async function getLegacyNotificationStatusAction(): Promise<SafeLegacyNotificationStatus> {
  const admin = await assertAdmin();
  const map = await getFreshSystemConfigMap();
  return resolveLegacyNotificationStatusForAdmin(admin, map);
}

export async function testLegacyReplacementAction(raw: unknown): Promise<
  | {
      ok: true;
      channel: LegacyChannel;
      confirmationToken: string;
      testedProvider: string;
      expiresAt: string;
      keysToRemove: string[];
      status: SafeLegacyNotificationStatus;
    }
  | { ok: false; error: string }
> {
  const admin = await assertAdmin();
  const tr = await getRequestTranslator();
  if (!admin.sessionId) {
    return { ok: false, error: tr("Ui.Admin.LegacyCleanup.sessionRequired") };
  }

  const parsed = testSchema.safeParse(raw);
  if (!parsed.success) {
    return { ok: false, error: tr("Ui.Admin.LegacyCleanup.invalidRecipient") };
  }
  const { channel, recipient } = parsed.data;

  const limitResult = await rateLimit(`legacy-test:${admin.userId}:${channel}`, 10, 600);
  if (!limitResult.success) {
    return { ok: false, error: tr("Ui.Admin.LegacyCleanup.rateLimited") };
  }

  const validatedRecipient =
    channel === "email"
      ? emailRecipientSchema.safeParse(recipient)
      : phoneRecipientSchema.safeParse(recipient);
  if (!validatedRecipient.success) {
    return { ok: false, error: tr("Ui.Admin.LegacyCleanup.invalidRecipient") };
  }

  const map = await getFreshSystemConfigMap();
  const channelStatus = detectLegacyTransportStatus(map, process.env, { allowConsole: false })[
    channel
  ];
  if (!channelStatus.hasLegacyDb || !channelStatus.replacementReady) {
    return { ok: false, error: tr("Ui.Admin.LegacyCleanup.replacementRequired") };
  }

  const locale = await getRequestLocale();
  const testResult =
    channel === "email"
      ? await sendSavedEffectiveEmailTestNoFallback(validatedRecipient.data, map, locale)
      : await sendSavedEffectiveSmsTestNoFallback(validatedRecipient.data, map, locale);

  if (!testResult.success) {
    const detail =
      "error" in testResult && typeof testResult.error === "string" && testResult.error
        ? testResult.error
        : tr("Ui.Admin.LegacyCleanup.testFailed");
    return { ok: false, error: detail };
  }

  const revision = effectiveConfigRevision(channel, map, process.env);
  const keyState = legacyKeyStateDigest(channel, map);
  const keysToRemove = legacyChannelRemovals(channel, map);
  const provider = channelStatus.effectiveProvider;
  const purpose = `${LEGACY_CLEANUP_PURPOSE_PREFIX}${channel}`;
  const expiresAt = new Date(Date.now() + LEGACY_CLEANUP_TTL_MS);
  const browserHash = legacyCleanupBindingDigest({
    userId: admin.userId,
    sessionId: admin.sessionId,
    channel,
    provider,
    revision,
    keyState,
  });

  const txOutcome = await db.$transaction(async (tx) => {
    await lockLoginConfig(tx);
    const currentMap = await config(tx);
    if (
      effectiveConfigRevision(channel, currentMap, process.env) !== revision ||
      legacyKeyStateDigest(channel, currentMap) !== keyState
    ) {
      return { ok: false as const, error: tr("Ui.Admin.LegacyCleanup.staleConfirmation") };
    }
    await tx.authTransaction.deleteMany({
      where: {
        userId: admin.userId,
        sessionId: admin.sessionId,
        purpose,
      },
    });
    const created = await tx.authTransaction.create({
      data: {
        id: randomUUID(),
        purpose,
        browserHash,
        userId: admin.userId,
        sessionId: admin.sessionId,
        provider,
        revision,
        data: JSON.stringify({ channel, provider, keyState, keysToRemove }),
        expiresAt,
      },
    });
    return { ok: true as const, created };
  });

  if (!txOutcome.ok) {
    return txOutcome;
  }

  const updatedStatus = await resolveLegacyNotificationStatusForAdmin(admin, map);
  return {
    ok: true,
    channel,
    confirmationToken: txOutcome.created.id,
    testedProvider: provider,
    expiresAt: txOutcome.created.expiresAt.toISOString(),
    keysToRemove,
    status: updatedStatus,
  };
}

export async function clearLegacyNotificationConfigAction(raw: unknown): Promise<
  | {
      ok: true;
      channel: LegacyChannel;
      removedKeys: string[];
      status: SafeLegacyNotificationStatus;
    }
  | { ok: false; error: string; affected?: number }
> {
  const admin = await assertAdmin();
  const tr = await getRequestTranslator();
  if (!admin.sessionId) {
    return { ok: false, error: tr("Ui.Admin.LegacyCleanup.sessionRequired") };
  }

  const parsed = clearSchema.safeParse(raw);
  if (!parsed.success) {
    return { ok: false, error: tr("Ui.Admin.LegacyCleanup.invalidConfirmation") };
  }
  const { channel, confirmationToken } = parsed.data;
  const purpose = `${LEGACY_CLEANUP_PURPOSE_PREFIX}${channel}`;

  const outcome = await db.$transaction(
    async (tx) => {
      if (!(await lockAndRecheckAdmin(tx, admin))) {
        return { ok: false as const, error: tr("Ui.Admin.LegacyCleanup.sessionRequired") };
      }

      const txRow = await tx.authTransaction.findFirst({
        where: {
          id: confirmationToken,
          purpose,
          userId: admin.userId,
          sessionId: admin.sessionId,
          expiresAt: { gt: new Date() },
        },
      });
      if (!txRow) {
        return { ok: false as const, error: tr("Ui.Admin.LegacyCleanup.invalidConfirmation") };
      }

      const before = await config(tx);
      const base = detectLegacyTransportStatus(before, process.env, { allowConsole: false })[
        channel
      ];
      if (!base.hasLegacyDb || !base.replacementReady) {
        return { ok: false as const, error: tr("Ui.Admin.LegacyCleanup.replacementRequired") };
      }

      const revision = effectiveConfigRevision(channel, before, process.env);
      const keyState = legacyKeyStateDigest(channel, before);
      const keysToRemove = legacyChannelRemovals(channel, before);
      const expectedHash = legacyCleanupBindingDigest({
        userId: admin.userId,
        sessionId: admin.sessionId!,
        channel,
        provider: base.effectiveProvider,
        revision,
        keyState,
      });

      let storedPayload: { keysToRemove?: unknown; keyState?: unknown } | null = null;
      try {
        storedPayload = JSON.parse(txRow.data) as { keysToRemove?: unknown; keyState?: unknown };
      } catch {
        storedPayload = null;
      }

      const keysMatch =
        Array.isArray(storedPayload?.keysToRemove) &&
        storedPayload.keysToRemove.length === keysToRemove.length &&
        storedPayload.keysToRemove.every((k, i) => k === keysToRemove[i]);

      if (
        txRow.provider !== base.effectiveProvider ||
        txRow.revision !== revision ||
        txRow.browserHash !== expectedHash ||
        storedPayload?.keyState !== keyState ||
        !keysMatch ||
        !keysToRemove.length
      ) {
        return { ok: false as const, error: tr("Ui.Admin.LegacyCleanup.staleConfirmation") };
      }

      const after = { ...before };
      for (const key of keysToRemove) {
        delete after[key];
      }

      const preview = await previewAuthChange(tx, before, after);
      if (preview.blocked) {
        return { ok: false as const, error: tr("Ui.Admin.LegacyCleanup.lockoutBlocked") };
      }
      // The confirmation stays valid: ask again with the number that applies now.
      if (preview.affected && preview.affected !== parsed.data.affected) {
        return {
          ok: false as const,
          error: tr("Ui.Admin.LegacyCleanup.staleConfirmation"),
          affected: preview.affected,
        };
      }

      const consumed = await tx.authTransaction.deleteMany({
        where: {
          id: txRow.id,
          purpose,
          userId: admin.userId,
          sessionId: admin.sessionId,
        },
      });
      if (consumed.count !== 1) {
        return { ok: false as const, error: tr("Ui.Admin.LegacyCleanup.invalidConfirmation") };
      }

      await applyAuthChange(tx, before, after, preview.revision);
      await tx.systemConfig.deleteMany({ where: { key: { in: keysToRemove } } });

      return { ok: true as const, removedKeys: keysToRemove };
    },
    { timeout: 15000 }
  );

  if (!outcome.ok) {
    return outcome;
  }

  revalidatePath("/admin");
  const updatedMap = await getFreshSystemConfigMap();
  const status = await resolveLegacyNotificationStatusForAdmin(admin, updatedMap);
  return {
    ok: true,
    channel,
    removedKeys: outcome.removedKeys,
    status,
  };
}
