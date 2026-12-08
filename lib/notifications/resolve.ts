import { db } from "@/lib/db";
import { getActiveTelegramBotId, resolveFreshTelegramBotConfig } from "@/lib/apprise/telegram";
import { resolveLocale, type Locale } from "@/i18n/config";
import { eventFallbackLocales } from "@/i18n/event-locale";
import {
  CHANNELS,
  legacySettings,
  resolvePreference,
  normalizeDestination,
  type Category,
  type Channel,
  type Policy,
  type Settings,
} from "./preferences";
import type { NotificationRecipient } from "./types";

export type RecipientRow = {
  id: string;
  /** The RSVP's event, whose language applies below the guest's own choice. */
  eventId?: string;
  guestEmail: string | null;
  guestPhone: string | null;
  contacts?: { channel: string; destination: string }[];
  userId: string | null;
  user: {
    notificationChannel: "EMAIL" | "SMS" | "BOTH";
    emailNotifications: boolean;
    smsNotifications: boolean;
    preferredLocale: string | null;
  } | null;
};

export const recipientSelect = {
  id: true,
  eventId: true,
  guestEmail: true,
  guestPhone: true,
  contacts: { select: { channel: true, destination: true } },
  userId: true,
  user: {
    select: {
      notificationChannel: true,
      emailNotifications: true,
      smsNotifications: true,
      preferredLocale: true,
    },
  },
} as const;

/**
 * ready: deliverable now (`proved` says whether it gets its own copy). missing: no contact.
 * paused: an earlier proof for this contact was revoked or superseded, so it waits for fresh
 * verification. unverified: an organizer account contact nothing vouches for.
 */
export type RouteState = "ready" | "missing" | "paused" | "unverified";
export type RouteStates = Record<
  Channel,
  {
    state: RouteState;
    destination?: string;
    proved?: boolean;
    botId?: string | null;
    connectionGeneration?: number | null;
  }
>;

type BindingRow = {
  rsvpId: string | null;
  channel: string;
  destination: string;
  botId?: string | null;
  revokedAt: Date | null;
  connectionId: string | null;
  connectionGeneration: number | null;
  connection: { revokedAt: Date | null; generation: number; botId?: string | null } | null;
};
type ConnectionRow = {
  userId: string;
  channel: string;
  destination: string;
  botId?: string | null;
  generation?: number;
};

export function bindingUsable(
  binding: BindingRow,
  destination: string,
  activeTelegramBotId?: string | null
) {
  if (
    binding.revokedAt ||
    binding.destination !== destination ||
    (binding.connectionId &&
      (!binding.connection ||
        binding.connection.revokedAt ||
        binding.connection.generation !== binding.connectionGeneration))
  ) {
    return false;
  }
  if (binding.channel === "telegram") {
    return (
      !!activeTelegramBotId &&
      binding.botId === activeTelegramBotId &&
      (!binding.connectionId || binding.connection?.botId === activeTelegramBotId)
    );
  }
  return true;
}

function rsvpDestinationForChannel(row: RecipientRow, channel: Channel): string | null {
  if (channel === "email") {
    return row.guestEmail ?? row.contacts?.find((c) => c.channel === "email")?.destination ?? null;
  }
  if (channel === "sms") {
    return row.guestPhone ?? row.contacts?.find((c) => c.channel === "sms")?.destination ?? null;
  }
  return row.contacts?.find((c) => c.channel === channel)?.destination ?? null;
}

/** Event contacts are eligible because the event holds them; proof decides separate copies. */
export function rsvpRouteStates(
  row: RecipientRow,
  bindings: BindingRow[],
  connections: ConnectionRow[],
  activeTelegramBotId?: string | null
): RouteStates {
  const states = {} as RouteStates;
  for (const channel of CHANNELS) {
    const destination = rsvpDestinationForChannel(row, channel);
    if (!destination) {
      states[channel] = { state: "missing" };
      continue;
    }
    const binding = bindings.find((item) => item.rsvpId === row.id && item.channel === channel);
    if (binding && !bindingUsable(binding, destination, activeTelegramBotId)) {
      states[channel] = { state: "paused", destination };
      continue;
    }
    const matchingConnectionRow = connections.find(
      (connection) =>
        connection.userId === row.userId &&
        connection.channel === channel &&
        connection.destination === normalizeDestination(channel, destination) &&
        (channel !== "telegram" ||
          (!!activeTelegramBotId && connection.botId === activeTelegramBotId))
    );
    const usableBinding =
      binding && bindingUsable(binding, destination, activeTelegramBotId) ? binding : undefined;
    const proved = !!usableBinding || !!matchingConnectionRow;
    if (channel === "telegram" && !proved) {
      states[channel] = { state: "paused", destination };
      continue;
    }
    const botId =
      channel === "telegram"
        ? (usableBinding?.botId ?? matchingConnectionRow?.botId ?? null)
        : null;
    const connectionGeneration = usableBinding?.connectionId
      ? (usableBinding.connection?.generation ?? usableBinding.connectionGeneration ?? null)
      : (matchingConnectionRow?.generation ?? null);
    states[channel] = {
      state: "ready",
      destination,
      proved,
      ...(botId != null ? { botId } : {}),
      ...(connectionGeneration != null ? { connectionGeneration } : {}),
    };
  }
  return states;
}

async function loadRecipientContext(rows: RecipientRow[], fresh = false) {
  const userIds = rows.flatMap((row) => (row.userId ? [row.userId] : []));
  const [settings, connections, bindings] = await Promise.all([
    db.notificationSettings.findMany({
      where: {
        id: {
          in: [...rows.map((row) => `rsvp:${row.id}`), ...userIds.map((id) => `profile:${id}`)],
        },
      },
      include: { categories: true },
    }),
    db.notificationConnection.findMany({ where: { userId: { in: userIds }, revokedAt: null } }),
    db.notificationBinding.findMany({
      where: { rsvpId: { in: rows.map((row) => row.id) } },
      include: { connection: true },
    }),
  ]);
  const needsTelegramBotId =
    rows.some((row) => row.contacts?.some((c) => c.channel === "telegram")) ||
    connections.some((c) => c.channel === "telegram") ||
    bindings.some((b) => b.channel === "telegram");
  const activeTelegramBotId = needsTelegramBotId
    ? fresh
      ? await resolveFreshTelegramBotConfig().then((cfg) =>
          cfg.status === "configured" ? cfg.botId : null
        )
      : await getActiveTelegramBotId()
    : null;
  return {
    byId: new Map(settings.map((row) => [row.id, row as Settings])),
    connections,
    bindings,
    activeTelegramBotId,
  };
}

function routeFor(
  category: Category,
  row: RecipientRow,
  context: Awaited<ReturnType<typeof loadRecipientContext>>,
  ceiling?: string[]
): { policy: Policy; states: RouteStates } {
  const profile = context.byId.get(`profile:${row.userId}`) ?? legacySettings(row.user);
  const policy = resolvePreference(category, profile, context.byId.get(`rsvp:${row.id}`));
  if (ceiling) policy.channels = policy.channels.filter((channel) => ceiling.includes(channel));
  return {
    policy,
    states: rsvpRouteStates(
      row,
      context.bindings,
      context.connections,
      context.activeTelegramBotId
    ),
  };
}

/** Deliverable destinations, and which of them are proved and so get their own copy. */
export function readyRoutes(states: RouteStates) {
  const destinations: Record<string, string> = {};
  const proved: Channel[] = [];
  for (const channel of CHANNELS) {
    if (states[channel].state !== "ready") continue;
    destinations[channel] = states[channel].destination!;
    if (states[channel].proved) proved.push(channel);
  }
  return { destinations, proved };
}

async function resolveRecipientEntries(
  category: Category,
  rows: RecipientRow[],
  ceiling?: string[],
  recheck = true,
  // The responding guest's browser choice, used only below a saved account language.
  browserLocale?: Locale | null,
  fresh = false
): Promise<{ recipient: NotificationRecipient; states: RouteStates }[]> {
  const [context, fallbackLocale] = await Promise.all([
    loadRecipientContext(rows, fresh),
    eventFallbackLocales(rows.map((row) => row.eventId)),
  ]);
  return rows.map((row) => {
    const { policy, states } = routeFor(category, row, context, ceiling);
    return {
      states,
      recipient: {
        id: row.id,
        // Account language, then the responding browser's, then the event's, then the site's.
        locale: resolveLocale(
          row.user?.preferredLocale,
          browserLocale ?? fallbackLocale(row.eventId)
        ),
        ...readyRoutes(states),
        policy,
        ...(recheck
          ? {
              canSend: async (
                channel: string,
                destination: string,
                runtime?: { botId?: string }
              ) => {
                const freshRow = await db.rSVP.findUnique({
                  where: { id: row.id },
                  select: recipientSelect,
                });
                if (!freshRow) return false;
                const [current] = await resolveRecipientEntries(
                  category,
                  [freshRow],
                  ceiling,
                  false,
                  undefined,
                  true
                );
                if (
                  !current.recipient.policy.channels.includes(channel) ||
                  current.recipient.destinations[channel] !== destination
                ) {
                  return false;
                }
                const initialState = states[channel as Channel];
                const currentState = current.states[channel as Channel];
                if (channel === "telegram") {
                  const expectedBotId = initialState?.botId ?? null;
                  const currentBotId = currentState?.botId ?? null;
                  if (!expectedBotId || currentBotId !== expectedBotId) return false;
                  if (runtime?.botId && runtime.botId !== expectedBotId) return false;
                }
                if (
                  initialState?.connectionGeneration != null &&
                  currentState?.connectionGeneration !== initialState.connectionGeneration
                ) {
                  return false;
                }
                return true;
              },
            }
          : {}),
      },
    };
  });
}

export async function resolveRecipients(
  category: Category,
  rows: RecipientRow[],
  ceiling?: string[],
  recheck = true,
  // The responding guest's browser choice, used only below a saved account language.
  browserLocale?: Locale | null
): Promise<NotificationRecipient[]> {
  const entries = await resolveRecipientEntries(category, rows, ceiling, recheck, browserLocale);
  return entries.map((entry) => entry.recipient);
}

/** The same resolution producers use, for showing a guest what would happen now. */
export async function describeRsvpRoutes(rsvpId: string, categories: readonly Category[]) {
  const row = await db.rSVP.findUnique({ where: { id: rsvpId }, select: recipientSelect });
  if (!row) return null;
  const context = await loadRecipientContext([row]);
  return {
    contacts: rsvpRouteStates(
      row,
      context.bindings,
      context.connections,
      context.activeTelegramBotId
    ),
    routes: categories.map((category) => ({ category, ...routeFor(category, row, context) })),
  };
}
