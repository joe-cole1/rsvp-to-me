import { pushView } from "./push";
import { eventContact, lockEventContacts } from "@/lib/rsvp-contacts";
import "server-only";
import type { Prisma } from "@/app/generated/prisma/client";
import { randomInt, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/session-user";
import { getClientIp, isTrustedIpConfigured } from "@/lib/clientIp";
import { rateLimit } from "@/lib/rateLimit";
import { hashToken } from "@/lib/hash";
import { AddRsvpSchema } from "@/lib/schemas";
import { resolveLocale } from "@/i18n/config";
import { getInstallationLocale } from "@/i18n/installation";
import { getEventFallbackLocale } from "@/i18n/event-locale";
import { getBrowserLocale } from "@/i18n/server";
import { TELEGRAM_PRIVATE_CHAT_ID_PATTERN, WHATSAPP_PHONE_PATTERN } from "@/lib/apprise/builders";
import {
  getActiveTelegramBotId,
  resolveFreshTelegramBotConfig,
  resolveTelegramBotConfig,
  verifyTelegramPrivateChat,
} from "@/lib/apprise/telegram";
import { upsertRsvpContact } from "@/lib/rsvp-contacts";
import { deliver, describeOrganizerRoutes, offeredChannels, organizerEligibility } from "./service";
import { describeRsvpRoutes, type RouteStates } from "./resolve";
import {
  CATEGORIES,
  CHANNELS,
  VERIFIABLE_CHANNELS,
  PreferenceInput,
  applyTableRow,
  isVerifiableChannel,
  legacySettings,
  maskDestination,
  normalizeDestination,
  resolvePreference,
  type Category,
  type Channel,
  type VerifiableChannel,
  type Settings,
} from "./preferences";

export const ScopeInput = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("profile") }).strict(),
  z
    .object({
      kind: z.literal("rsvp"),
      slug: z.string().min(1).max(200),
      token: z.string().min(1).max(128).optional(),
      rsvpId: z.string().min(1).max(128).optional(),
    })
    .strict(),
  z.object({ kind: z.literal("organizer"), eventId: z.string().min(1).max(128) }).strict(),
]);
export type ManagementScope = z.infer<typeof ScopeInput>;

export async function authorizeManagement(raw: unknown) {
  const scope = ScopeInput.parse(raw);
  const user = await getSessionUser();
  if (scope.kind === "profile") {
    if (!user) throw new Error("unauthorized");
    const account = await db.user.findUniqueOrThrow({ where: { id: user.id } });
    return {
      id: `profile:${user.id}`,
      scope,
      user: account,
      rsvp: null,
      event: null,
      title: null,
    };
  }
  if (scope.kind === "organizer") {
    if (!user) throw new Error("unauthorized");
    const event = await db.event.findFirst({
      where: {
        id: scope.eventId,
        status: { not: "DELETED" },
        OR: [{ hostId: user.id }, { coHosts: { some: { userId: user.id } } }],
      },
      select: { id: true, title: true, hostAlertEmail: true, hostAlertSms: true },
    });
    if (!event) throw new Error("unauthorized");
    const account = await db.user.findUniqueOrThrow({ where: { id: user.id } });
    return {
      id: `organizer:${event.id}:${user.id}`,
      scope,
      user: account,
      rsvp: null,
      event,
      title: event.title,
    };
  }
  if (!scope.token && (!user || !scope.rsvpId)) throw new Error("unauthorized");
  const rsvp = await db.rSVP.findFirst({
    where: {
      ...(scope.token ? { editToken: scope.token } : { id: scope.rsvpId, userId: user!.id }),
      event: { slug: scope.slug, status: { not: "DELETED" }, rsvpEnabled: true },
    },
    include: { event: { select: { id: true, title: true } }, user: true, contacts: true },
  });
  if (!rsvp) throw new Error("unauthorized");
  if (!scope.token) {
    const connections = await db.notificationConnection.findMany({
      where: {
        userId: user!.id,
        status: "ACTIVE",
        revokedAt: null,
        channel: { in: [...VERIFIABLE_CHANNELS] },
      },
    });
    const activeTelegramBotId = connections.some((c) => c.channel === "telegram")
      ? await getActiveTelegramBotId()
      : null;
    const proof = connections.find((connection) => {
      if (
        connection.channel === "telegram" &&
        (!activeTelegramBotId || connection.botId !== activeTelegramBotId)
      ) {
        return false;
      }
      const contact = eventContact(rsvp, connection.channel);
      return (
        contact && normalizeDestination(connection.channel, contact) === connection.destination
      );
    });
    if (!proof) throw new Error("proofRequired");
  }
  return {
    id: `rsvp:${rsvp.id}`,
    scope,
    user: rsvp.user,
    rsvp,
    event: null,
    title: rsvp.event.title,
  };
}

export type ContactState = "verified" | "on_file" | "paused" | "missing" | "unverified";

/** The message types each scope controls. */
function scopeCategories(kind: ManagementScope["kind"]): readonly Category[] {
  return kind === "organizer"
    ? ["host_alerts"]
    : kind === "rsvp"
      ? ["updates", "reminders", "confirmations"]
      : CATEGORIES;
}

function contactState(state: RouteStates[Channel]): ContactState {
  if (state.state === "missing" || state.state === "paused") return state.state;
  if (state.state === "unverified") return "unverified";
  return state.proved ? "verified" : "on_file";
}

const include = { categories: true } as const;
/** Masked, scope-limited view. Summaries come from the same resolvers producers use. */
export async function readManagement(raw: unknown) {
  const context = await authorizeManagement(raw);
  const signedIn = await getSessionUser();
  const kind = context.scope.kind;
  const isLinkedOwner =
    kind === "rsvp"
      ? Boolean(signedIn && context.rsvp?.userId && context.rsvp.userId === signedIn.id)
      : true;
  const [stored, profile, connections, offered] = await Promise.all([
    db.notificationSettings.findUnique({ where: { id: context.id }, include }),
    context.user
      ? db.notificationSettings.findUnique({ where: { id: `profile:${context.user.id}` }, include })
      : null,
    signedIn
      ? db.notificationConnection.findMany({
          where: {
            userId: signedIn.id,
            revokedAt: null,
            status: "ACTIVE",
            channel: { in: [...VERIFIABLE_CHANNELS] },
          },
          include: { bindings: true },
        })
      : [],
    offeredChannels({
      hostAlerts: kind === "organizer",
      includeHostAlerts: kind === "profile",
      role: context.user?.role,
      linked: isLinkedOwner,
    }),
  ]);
  const telegramConfig = offered.includes("telegram") ? await resolveTelegramBotConfig() : null;
  const activeTelegramBotId = telegramConfig?.status === "configured" ? telegramConfig.botId : null;
  const telegramBotUsername =
    telegramConfig?.status === "configured" ? telegramConfig.botUsername : null;
  const base = (profile as Settings | null) ?? legacySettings(context.user);
  const scoped = kind === "profile" ? null : (stored as Settings | null);
  const categories = scopeCategories(kind);
  // The same resolver producers use, so a checked box is a channel that message may use.
  const rows = categories.map((category) => ({
    category,
    channels: resolvePreference(category, base, scoped).channels.filter(
      (channel): channel is Channel => offered.includes(channel as Channel)
    ),
  }));

  const verifiableOffered = offered.filter((channel): channel is VerifiableChannel =>
    isVerifiableChannel(channel)
  );
  let contacts: { channel: VerifiableChannel; destination: string | null; state: ContactState }[] =
    [];
  const offeredStates = (states: RouteStates) =>
    verifiableOffered.map((channel) => ({
      channel,
      destination: states[channel].destination
        ? maskDestination(channel, states[channel].destination!)
        : null,
      state: contactState(states[channel]),
    }));
  if (kind === "rsvp") {
    const described = await describeRsvpRoutes(context.rsvp!.id, categories);
    if (described) contacts = offeredStates(described.contacts);
  } else if (kind === "organizer") {
    const described = await describeOrganizerRoutes(context.event!.id, context.user!.id);
    if (described) contacts = offeredStates(described.states);
  }
  const binds = (
    bindings: { rsvpId: string | null; settingsId: string | null; revokedAt: Date | null }[]
  ) =>
    bindings.some(
      (binding) =>
        !binding.revokedAt &&
        (kind === "rsvp" ? binding.rsvpId === context.rsvp!.id : binding.settingsId === context.id)
    );

  const rawWhatsapp =
    kind === "rsvp"
      ? eventContact(context.rsvp!, "whatsapp")
      : (context.user?.whatsappNumber ?? null);
  const profileWhatsapp =
    kind === "rsvp" && isLinkedOwner ? (context.user?.whatsappNumber ?? null) : null;
  const whatsapp = offered.includes("whatsapp")
    ? {
        optedIn: Boolean(rawWhatsapp),
        number: rawWhatsapp ? maskDestination("whatsapp", rawWhatsapp) : null,
        profileNumber:
          profileWhatsapp && profileWhatsapp !== rawWhatsapp
            ? maskDestination("whatsapp", profileWhatsapp)
            : null,
        canEdit: kind !== "organizer",
      }
    : null;

  const push =
    kind === "rsvp"
      ? isLinkedOwner && signedIn
        ? await pushView(signedIn.id, { kind: "rsvp", rsvpId: context.rsvp!.id })
        : null
      : context.user
        ? await pushView(context.user.id, context.event?.id)
        : null;

  return {
    ...(push ? { push } : {}),
    ...(whatsapp ? { whatsapp } : {}),
    kind,
    title: context.title,
    revision: stored?.revision ?? 0,
    offered,
    telegramBotUsername,
    linked: kind !== "rsvp" || !!context.rsvp!.userId,
    hostAlertsEnabled: context.event
      ? context.event.hostAlertEmail || context.event.hostAlertSms
      : null,
    // An event scope either follows the profile entirely or sets every row itself.
    own:
      kind === "profile" ||
      !!scoped?.categories.some((row) => categories.includes(row.category as Category)),
    categories,
    rows,
    contacts,
    connections: connections
      .filter(
        (row) =>
          verifiableOffered.includes(row.channel as VerifiableChannel) &&
          (row.channel !== "telegram" ||
            (!!activeTelegramBotId && row.botId === activeTelegramBotId))
      )
      .map((row) => ({
        id: row.id,
        channel: row.channel as VerifiableChannel,
        destination: maskDestination(row.channel, row.destination),
        bound: kind !== "profile" && binds(row.bindings),
      })),
  };
}
export type ManagementData = Awaited<ReturnType<typeof readManagement>>;

/**
 * Consent changes need no destination proof: they never add a destination. Proof is
 * required where a destination is added or replaced, and decides separate copies at send time.
 *
 * The profile always writes every row. An event scope writes every row it controls, or none
 * to follow the profile again.
 */
export async function saveManagement(rawScope: unknown, rawData: unknown) {
  const context = await authorizeManagement(rawScope);
  const signedIn = await getSessionUser();
  const input = PreferenceInput.parse(rawData);
  const kind = context.scope.kind;
  const allowed = scopeCategories(kind);
  if (
    input.categories.some((row) => !allowed.includes(row.category)) ||
    (input.categories.length !== allowed.length && (kind === "profile" || input.categories.length))
  )
    throw new Error("invalidPreferences");
  const isLinkedOwner =
    kind === "rsvp"
      ? Boolean(signedIn && context.rsvp?.userId && context.rsvp.userId === signedIn.id)
      : true;
  const offered = await offeredChannels({
    hostAlerts: kind === "organizer",
    includeHostAlerts: kind === "profile",
    role: context.user?.role,
    linked: isLinkedOwner,
  });
  await db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${context.id}, 0))`;
    const previous = (await tx.notificationSettings.findUnique({
      where: { id: context.id },
      include,
    })) as (Settings & { revision: number }) | null;
    if ((previous?.revision ?? 0) !== input.revision) throw new Error("settingsChanged");
    const profile =
      kind === "profile"
        ? previous
        : context.user
          ? ((await tx.notificationSettings.findUnique({
              where: { id: `profile:${context.user.id}` },
              include,
            })) as Settings | null)
          : null;
    const base = profile ?? legacySettings(context.user);
    // Hidden channels keep what this row (or the row it inherited) already said.
    const before = (category: Category) =>
      (
        previous?.categories.find((row) => row.category === category) ??
        base.categories.find((row) => row.category === category)
      )?.channels ?? base.channels;
    const categories = input.categories.map((row) => ({
      category: row.category,
      channels: applyTableRow(before(row.category), row.channels, offered),
    }));
    // The table replaces the old hard blocks for every channel it shows.
    const blockedChannels = (
      previous?.blockedChannels ?? (kind === "profile" ? base.blockedChannels : [])
    ).filter((channel) => !offered.includes(channel as Channel));
    const data = { blockedChannels, revision: input.revision + 1 };
    await tx.notificationSettings.upsert({
      where: { id: context.id },
      update: data,
      create: {
        id: context.id,
        userId: context.rsvp ? null : context.user!.id,
        rsvpId: context.rsvp?.id,
        eventId: context.event?.id ?? null,
        channels: kind === "profile" ? base.channels : [],
        // A first organizer write keeps the eligibility the event already gave this person.
        legacyChannels: context.event ? organizerEligibility(context.event) : [],
        ...data,
      },
    });
    await tx.notificationCategoryPreference.deleteMany({ where: { settingsId: context.id } });
    await tx.notificationCategoryPreference.createMany({
      data: categories.map((row) => ({ settingsId: context.id, ...row })),
    });
    if (kind === "profile") {
      // Conservative projections for a legacy binary, which used the Email/SMS switches for
      // reminders and the channel choice for updates. The settings row stays authoritative.
      const effective = (category: Category) =>
        categories
          .find((row) => row.category === category)!
          .channels.filter((channel) => !blockedChannels.includes(channel));
      const updates = effective("updates").filter(
        (channel) => channel === "email" || channel === "sms"
      );
      const reminders = effective("reminders");
      await tx.user.update({
        where: { id: context.user!.id },
        data: {
          emailNotifications: reminders.includes("email"),
          smsNotifications: reminders.includes("sms"),
          notificationChannel:
            updates.length === 1 ? (updates[0] === "email" ? "EMAIL" : "SMS") : "BOTH",
        },
      });
    }
  });
}

const challengeInput = z
  .object({ channel: z.enum(VERIFIABLE_CHANNELS), destination: z.string().min(1).max(320) })
  .strict();
export async function requestDestinationProof(rawScope: unknown, rawInput: unknown) {
  const context = await authorizeManagement(rawScope);
  const input = challengeInput.parse(rawInput);
  if (context.scope.kind === "organizer") throw new Error("useProfileConnections");

  let destination: string;
  if (input.channel === "telegram") {
    destination = input.destination.trim();
    if (/^-\d+$/.test(destination)) throw new Error("telegramPrivateChatOnly");
    if (!TELEGRAM_PRIVATE_CHAT_ID_PATTERN.test(destination)) throw new Error("invalidDestination");
  } else {
    const parsed = (
      input.channel === "email"
        ? AddRsvpSchema.shape.guestEmail
        : input.channel === "signal"
          ? AddRsvpSchema.shape.guestSignal
          : AddRsvpSchema.shape.guestPhone
    ).safeParse(input.destination);
    if (!parsed.success || !parsed.data) throw new Error("invalidDestination");
    destination = normalizeDestination(input.channel, parsed.data);
  }
  const keys = [`owner:${context.id}`, `destination:${hashToken(destination)}`];
  if (isTrustedIpConfigured()) keys.push(`ip:${await getClientIp()}`);
  for (const key of keys) {
    if (!(await rateLimit(`notification-proof:${key}`, 5, 3600)).success)
      throw new Error("rateLimited");
  }
  const recent = await db.notificationChallenge.findFirst({
    where: {
      ...(context.rsvp ? { rsvpId: context.rsvp.id } : { userId: context.user!.id }),
      createdAt: { gt: new Date(Date.now() - 60000) },
    },
  });
  if (recent) throw new Error("rateLimited");

  let botId: string | null = null;
  if (input.channel === "telegram") {
    const telegramConfig = await resolveFreshTelegramBotConfig();
    if (telegramConfig.status !== "configured") throw new Error("verificationUnavailable");
    const chatCheck = await verifyTelegramPrivateChat(telegramConfig.botToken, destination);
    if (!chatCheck.ok) {
      if (chatCheck.reason === "not_private") throw new Error("telegramPrivateChatOnly");
      if (chatCheck.reason === "chat_not_started") throw new Error("telegramStartRequired");
      throw new Error("verificationUnavailable");
    }
    botId = telegramConfig.botId;
  }

  const code = randomInt(10000000, 100000000).toString();
  const row = await db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${context.id}, 0))`;
    if (input.channel === "telegram") {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock_shared(hashtextextended('telegram:bot-config', 0))`;
      const botRows = await tx.systemConfig.findMany({
        where: { key: { in: ["telegram_bot_id", "telegram_bot_token", "telegram_enabled"] } },
      });
      const botMap = Object.fromEntries(botRows.map((r) => [r.key, r.value]));
      const activeBotId =
        botMap.telegram_enabled !== "false" && botMap.telegram_bot_token
          ? (botMap.telegram_bot_id || "").trim()
          : null;
      if (!activeBotId || activeBotId !== botId) {
        throw new Error("verificationUnavailable");
      }
    }
    const owner = context.rsvp ? { rsvpId: context.rsvp.id } : { userId: context.user!.id };
    if (
      await tx.notificationChallenge.findFirst({
        where: { ...owner, createdAt: { gt: new Date(Date.now() - 60000) } },
      })
    )
      throw new Error("rateLimited");
    await tx.notificationChallenge.updateMany({
      where: { ...owner, channel: input.channel, usedAt: null },
      data: { usedAt: new Date() },
    });
    return tx.notificationChallenge.create({
      data: {
        ...owner,
        channel: input.channel,
        destination,
        botId,
        originalDestination: context.rsvp ? eventContact(context.rsvp, input.channel) : null,
        secretHash: hashToken(code),
        expiresAt: new Date(Date.now() + 15 * 60000),
      },
    });
  });
  // The code goes to the person asking for it, so below their saved language
  // it follows this browser's choice, then the event's language for a guest,
  // then the site default (#962 review, 6985fd04).
  const locale = resolveLocale(
    context.user?.preferredLocale,
    (await getBrowserLocale()) ??
      (context.rsvp
        ? await getEventFallbackLocale(context.rsvp.event.id)
        : await getInstallationLocale())
  );
  const report = await deliver({ kind: "connection_verification", id: row.id, code }, [
    {
      id: row.id,
      locale,
      policy: { channels: [input.channel] },
      destinations: { [input.channel]: destination },
      canSend: async (channel, _dest, runtime) => {
        if (channel !== input.channel) return false;
        if (channel === "telegram") {
          const [freshChallenge, freshBot] = await Promise.all([
            db.notificationChallenge.findUnique({ where: { id: row.id } }),
            resolveFreshTelegramBotConfig(),
          ]);
          if (
            !freshChallenge ||
            freshChallenge.usedAt !== null ||
            freshChallenge.expiresAt <= new Date() ||
            freshBot.status !== "configured" ||
            freshBot.botId !== botId ||
            freshChallenge.botId !== botId
          ) {
            return false;
          }
          if (runtime?.botId && runtime.botId !== botId) {
            return false;
          }
          return true;
        }
        if (typeof db.notificationChallenge.findUnique === "function") {
          const freshChallenge = await db.notificationChallenge.findUnique({
            where: { id: row.id },
          });
          if (
            !freshChallenge ||
            freshChallenge.usedAt !== null ||
            freshChallenge.expiresAt <= new Date()
          ) {
            return false;
          }
        }
        return true;
      },
    },
  ]);
  if (!report.summary.accepted && !report.summary.uncertain)
    throw new Error("verificationUnavailable");
  return { challengeId: row.id };
}

export async function verifyDestinationProof(rawScope: unknown, rawInput: unknown) {
  const context = await authorizeManagement(rawScope);
  const { challengeId, code } = z
    .object({ challengeId: z.string().max(128), code: z.string().regex(/^\d{8}$/) })
    .strict()
    .parse(rawInput);
  const valid = await db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${context.id}, 0))`;
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`proof:${challengeId}`}, 0))`;
    const initialRow = await tx.notificationChallenge.findUnique({ where: { id: challengeId } });
    if (!initialRow) return false;
    if (initialRow.channel === "telegram") {
      // Acquire shared bot-config lock BEFORE writing to NotificationChallenge so concurrent
      // bot replacement (exclusive bot-config -> challenge update) never deadlocks.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock_shared(hashtextextended('telegram:bot-config', 0))`;
    }
    const row =
      initialRow.channel === "telegram"
        ? await tx.notificationChallenge.findUnique({ where: { id: challengeId } })
        : initialRow;
    if (
      !row ||
      !row.destination ||
      !isVerifiableChannel(row.channel) ||
      row.usedAt ||
      row.expiresAt < new Date() ||
      row.attempts >= 5 ||
      (context.rsvp
        ? row.rsvpId !== context.rsvp.id
        : row.userId !== context.user?.id || row.rsvpId !== null)
    )
      return false;
    if (row.channel === "telegram") {
      const botRows = await tx.systemConfig.findMany({
        where: { key: { in: ["telegram_bot_id", "telegram_bot_token", "telegram_enabled"] } },
      });
      const botMap = Object.fromEntries(botRows.map((r) => [r.key, r.value]));
      const activeBotId =
        botMap.telegram_enabled !== "false" && botMap.telegram_bot_token
          ? (botMap.telegram_bot_id || "").trim()
          : null;
      if (!activeBotId || row.botId !== activeBotId) return false;
    }
    await tx.notificationChallenge.update({
      where: { id: row.id },
      data: { attempts: { increment: 1 } },
    });
    if (!timingSafeEqual(Buffer.from(row.secretHash), Buffer.from(hashToken(code)))) return false;
    await tx.notificationChallenge.update({ where: { id: row.id }, data: { usedAt: new Date() } });
    if (context.rsvp) {
      // Same lock namespace/order as invitation preparation; recheck contact authority.
      const current = await tx.rSVP.findUniqueOrThrow({
        where: { id: context.rsvp.id },
        include: { contacts: true },
      });
      const old = eventContact(current, row.channel);
      if (old !== row.originalDestination) return false;
      await lockEventContacts(
        tx,
        current.eventId,
        [...(old ? [old] : []), row.destination].map((destination) => ({
          channel: row.channel,
          destination,
        }))
      );
      await assertNotificationContactAvailable(
        tx,
        current.eventId,
        current.id,
        row.channel,
        row.destination
      );
      if (row.channel === "email" || row.channel === "sms") {
        await tx.rSVP.update({
          where: { id: current.id },
          data:
            row.channel === "email"
              ? { guestEmail: row.destination }
              : { guestPhone: row.destination },
        });
      }
      await upsertRsvpContact(tx, {
        rsvpId: current.id,
        eventId: current.eventId,
        channel: row.channel as Channel,
        destination: row.destination,
      });
      await tx.notificationBinding.upsert({
        where: { rsvpId_channel: { rsvpId: current.id, channel: row.channel } },
        create: {
          rsvpId: current.id,
          channel: row.channel,
          destination: row.destination,
          botId: row.botId ?? null,
          verifiedAt: new Date(),
        },
        update: {
          destination: row.destination,
          botId: row.botId ?? null,
          verifiedAt: new Date(),
          revokedAt: null,
          connectionId: null,
          connectionGeneration: null,
        },
      });
    } else {
      const existing = await tx.notificationConnection.findFirst({
        where: { userId: context.user!.id, channel: row.channel },
      });
      if (
        existing &&
        !existing.revokedAt &&
        existing.destination === row.destination &&
        (row.channel !== "telegram" || existing.botId === row.botId)
      ) {
        // Re-proving the same active address keeps the events already using it.
        await tx.notificationConnection.update({
          where: { id: existing.id },
          data: { verifiedAt: new Date() },
        });
        return true;
      }
      if (existing)
        await tx.notificationBinding.updateMany({
          where: { connectionId: existing.id },
          data: { revokedAt: new Date() },
        });
      const data = {
        destination: row.destination,
        botId: row.botId ?? null,
        verifiedAt: new Date(),
        status: "ACTIVE" as const,
        revokedAt: null,
      };
      if (existing)
        await tx.notificationConnection.update({
          where: { id: existing.id },
          data: { ...data, generation: { increment: 1 } },
        });
      else
        await tx.notificationConnection.create({
          data: { userId: context.user!.id, channel: row.channel, ...data },
        });
    }
    return true;
  });
  if (!valid) throw new Error("invalidProof");
}

/**
 * Removing a verified address withdraws its proof everywhere it was used. It never blocks
 * the channel: consent belongs to the channel switches. Events that used this connection
 * pause that contact until it is verified again.
 */
export async function removeConnection(rawScope: unknown, rawChannel: unknown) {
  const context = await authorizeManagement(rawScope);
  if (context.scope.kind !== "profile") throw new Error("unauthorized");
  const channel = z.enum(VERIFIABLE_CHANNELS).parse(rawChannel);
  await db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${context.id}, 0))`;
    const connection = await tx.notificationConnection.findFirst({
      where: { userId: context.user!.id, channel },
    });
    if (connection && !connection.revokedAt) {
      await tx.notificationConnection.update({
        where: { id: connection.id },
        data: { status: "REVOKED", revokedAt: new Date(), generation: { increment: 1 } },
      });
      await tx.notificationBinding.updateMany({
        where: { connectionId: connection.id },
        data: { revokedAt: new Date() },
      });
    }
    await tx.notificationChallenge.updateMany({
      where: { userId: context.user!.id, channel, usedAt: null },
      data: { usedAt: new Date() },
    });
  });
}

/** Call while holding the normalized event/contact invitation locks. */
export async function assertNotificationContactAvailable(
  client: Pick<Prisma.TransactionClient, "rSVP" | "rsvpContact">,
  eventId: string,
  rsvpId: string,
  channel: string,
  destination: string
) {
  const supported = z.enum(CHANNELS).parse(channel);
  const normalizedTarget = normalizeDestination(supported, destination);

  const conflict = await client.rsvpContact.findFirst({
    where: {
      eventId,
      rsvpId: { not: rsvpId },
      channel: supported,
      destination: normalizedTarget,
    },
    select: { id: true },
  });
  if (conflict) throw new Error("contactConflict");
}

export const WhatsAppOptInInput = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("save"), phone: z.string().min(1).max(32) }),
  z.strictObject({ action: z.literal("useProfile") }),
  z.strictObject({ action: z.literal("remove") }),
]);

/**
 * Explicit WhatsApp opt-in for Profile or authorized RSVP Notifications.
 * Never grants account/sign-in proof and never mirrors to RSVP.guestPhone or User.phone.
 */
export async function updateWhatsAppOptIn(rawScope: unknown, rawInput: unknown) {
  const context = await authorizeManagement(rawScope);
  if (context.scope.kind === "organizer") throw new Error("useProfileConnections");
  const input = WhatsAppOptInInput.parse(rawInput);

  let destination: string | null = null;
  if (input.action === "save") {
    const parsed = AddRsvpSchema.shape.guestPhone.safeParse(input.phone);
    if (!parsed.success || !parsed.data) throw new Error("invalidDestination");
    const normalized = normalizeDestination("whatsapp", parsed.data);
    if (!WHATSAPP_PHONE_PATTERN.test(normalized)) throw new Error("invalidDestination");
    destination = normalized;
  } else if (input.action === "useProfile") {
    const signedIn = await getSessionUser();
    if (
      context.scope.kind !== "rsvp" ||
      !signedIn ||
      context.rsvp?.userId !== signedIn.id ||
      !context.user?.whatsappNumber
    ) {
      throw new Error("unauthorized");
    }
    destination = context.user.whatsappNumber;
  }

  if (destination !== null) {
    const offered = await offeredChannels({
      hostAlerts: false,
      includeHostAlerts: context.scope.kind === "profile",
      role: context.user?.role,
    });
    if (!offered.includes("whatsapp")) throw new Error("verificationUnavailable");
    const keys = [`owner:${context.id}`, `destination:${hashToken(destination)}`];
    if (isTrustedIpConfigured()) keys.push(`ip:${await getClientIp()}`);
    for (const key of keys) {
      if (!(await rateLimit(`whatsapp-optin:${key}`, 5, 3600)).success) {
        throw new Error("rateLimited");
      }
    }
  }

  await db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${context.id}, 0))`;
    if (context.scope.kind === "profile") {
      await tx.user.update({
        where: { id: context.user!.id },
        data: { whatsappNumber: destination },
      });
      return;
    }

    const current = await tx.rSVP.findUniqueOrThrow({
      where: { id: context.rsvp!.id },
      include: { contacts: true },
    });
    const old = eventContact(current, "whatsapp");
    if (destination === null) {
      await lockEventContacts(
        tx,
        current.eventId,
        old ? [{ channel: "whatsapp", destination: old }] : []
      );
      await tx.rsvpContact.deleteMany({
        where: { rsvpId: current.id, channel: "whatsapp" },
      });
      return;
    }
    await lockEventContacts(
      tx,
      current.eventId,
      [...(old ? [old] : []), destination].map((dest) => ({
        channel: "whatsapp",
        destination: dest,
      }))
    );
    await assertNotificationContactAvailable(
      tx,
      current.eventId,
      current.id,
      "whatsapp",
      destination
    );
    await upsertRsvpContact(tx, {
      rsvpId: current.id,
      eventId: current.eventId,
      channel: "whatsapp",
      destination,
    });
  });
}
