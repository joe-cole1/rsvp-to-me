"use server";

import { getRequestTranslator } from "@/i18n/server";
import { assertCaptcha } from "@/lib/captcha";
import { normalizeDestination, CHANNELS, type Channel } from "@/lib/notifications/preferences";
import { organizerEligibility } from "@/lib/notifications/service";
import { upsertRsvpContact } from "@/lib/rsvp-contacts";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/session-user";
import {
  readManagement,
  saveManagement,
  requestDestinationProof,
  verifyDestinationProof,
  removeConnection,
  authorizeManagement,
  assertNotificationContactAvailable,
} from "@/lib/notifications/manage";

async function result<T>(operation: () => Promise<T>) {
  try {
    return { success: true as const, data: await operation() };
  } catch (error) {
    const keys = [
      "unauthorized",
      "proofRequired",
      "settingsChanged",
      "invalidPreferences",
      "invalidDestination",
      "rateLimited",
      "verificationUnavailable",
      "invalidProof",
      "contactConflict",
      "useProfileConnections",
      "telegramPrivateChatOnly",
      "telegramStartRequired",
    ] as const;
    const key = keys.find((key) => error instanceof Error && key === error.message);
    // Unexpected failures were invisible to operators. Log the error's kind only: messages
    // from validation or the database can carry addresses.
    if (!key)
      console.error("[notifications] Unexpected action failure", {
        name: error instanceof Error ? error.name : typeof error,
        code: (error as { code?: unknown } | null)?.code,
      });
    return {
      success: false as const,
      code: key ?? "saveFailed",
      error: (await getRequestTranslator())(`Ui.Notifications.errors.${key ?? "saveFailed"}`),
    };
  }
}

export async function getNotificationManagement(scope: unknown) {
  return result(() => readManagement(scope));
}
export async function saveNotificationPreferences(scope: unknown, data: unknown) {
  return result(async () => {
    await saveManagement(scope, data);
    return readManagement(scope);
  });
}
export async function beginNotificationProof(
  scope: unknown,
  data: unknown,
  captchaToken?: string | null
) {
  return result(async () => {
    await authorizeManagement(scope);
    await assertCaptcha("profile_edit", captchaToken);
    return requestDestinationProof(scope, data);
  });
}
export async function completeNotificationProof(scope: unknown, data: unknown) {
  return result(async () => {
    await verifyDestinationProof(scope, data);
    return readManagement(scope);
  });
}
export async function removeNotificationConnection(scope: unknown, channel: unknown) {
  return result(async () => {
    await removeConnection(scope, channel);
    return readManagement(scope);
  });
}

export async function bindNotificationConnection(scope: unknown, connectionId: string) {
  return result(async () => {
    const context = await authorizeManagement(scope);
    const user = await getSessionUser();
    if (
      context.scope.kind === "profile" ||
      !user ||
      typeof connectionId !== "string" ||
      connectionId.length > 128
    )
      throw new Error("unauthorized");
    await db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${context.id}, 0))`;
      const initialConnection = await tx.notificationConnection.findFirst({
        where: { id: connectionId, userId: user.id, revokedAt: null },
      });
      if (
        !initialConnection ||
        !(CHANNELS as readonly string[]).includes(initialConnection.channel)
      )
        throw new Error("proofRequired");
      let activeConnection = initialConnection;
      if (activeConnection.channel === "telegram") {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock_shared(hashtextextended('telegram:bot-config', 0))`;
        const freshConnection = await tx.notificationConnection.findFirst({
          where: { id: activeConnection.id, userId: user.id, revokedAt: null },
        });
        const botRows = await tx.systemConfig.findMany({
          where: { key: { in: ["telegram_bot_id", "telegram_bot_token", "telegram_enabled"] } },
        });
        const botMap = Object.fromEntries(botRows.map((r) => [r.key, r.value]));
        const activeBotId =
          botMap.telegram_enabled !== "false" && botMap.telegram_bot_token
            ? (botMap.telegram_bot_id || "").trim()
            : null;
        if (!freshConnection || !activeBotId || freshConnection.botId !== activeBotId) {
          throw new Error("proofRequired");
        }
        activeConnection = freshConnection;
      }
      const binding = {
        destination: activeConnection.destination,
        botId: activeConnection.botId ?? null,
        verifiedAt: activeConnection.verifiedAt,
        revokedAt: null,
        connectionId: activeConnection.id,
        connectionGeneration: activeConnection.generation,
      };
      if (context.event) {
        // Creating the personal row keeps the eligibility this organizer already had.
        await tx.notificationSettings.upsert({
          where: { id: context.id },
          update: {},
          create: {
            id: context.id,
            userId: user.id,
            eventId: context.event.id,
            legacyChannels: organizerEligibility(context.event),
          },
        });
        await tx.notificationBinding.upsert({
          where: {
            settingsId_channel: { settingsId: context.id, channel: activeConnection.channel },
          },
          create: { settingsId: context.id, channel: activeConnection.channel, ...binding },
          update: binding,
        });
        return;
      }
      const current = await tx.rSVP.findUniqueOrThrow({
        where: { id: context.rsvp!.id },
        include: { contacts: true },
      });
      const old =
        activeConnection.channel === "email"
          ? current.guestEmail
          : activeConnection.channel === "sms"
            ? current.guestPhone
            : (current.contacts.find((c) => c.channel === activeConnection.channel)?.destination ??
              null);
      for (const contact of [
        ...new Set(
          [old, activeConnection.destination]
            .filter((value): value is string => !!value)
            .map((value) => {
              const normalized = normalizeDestination(activeConnection.channel, value);
              return activeConnection.channel === "telegram"
                ? `telegram:${normalized}`
                : normalized;
            })
        ),
      ].sort())
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"invitation:" + current.eventId}), hashtext(${contact}))`;
      await assertNotificationContactAvailable(
        tx,
        current.eventId,
        current.id,
        activeConnection.channel,
        activeConnection.destination
      );
      if (activeConnection.channel === "email" || activeConnection.channel === "sms") {
        await tx.rSVP.update({
          where: { id: current.id },
          data:
            activeConnection.channel === "email"
              ? { guestEmail: activeConnection.destination }
              : { guestPhone: activeConnection.destination },
        });
      }
      await upsertRsvpContact(tx, {
        rsvpId: current.id,
        eventId: current.eventId,
        channel: activeConnection.channel as Channel,
        destination: activeConnection.destination,
      });
      await tx.notificationBinding.upsert({
        where: { rsvpId_channel: { rsvpId: current.id, channel: activeConnection.channel } },
        update: binding,
        create: { rsvpId: current.id, channel: activeConnection.channel, ...binding },
      });
    });
    return readManagement(scope);
  });
}
