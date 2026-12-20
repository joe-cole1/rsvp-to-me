import { isCustom, originAllowed } from "@/lib/apprise/provider-registry.cjs";
import { decryptConfigStrict } from "@/lib/crypto";
import { resolveAppriseConfig } from "@/lib/apprise/config";
import { db } from "@/lib/db";
import { getFreshSystemConfigMap, getSystemConfigMap } from "@/lib/config";
import { allowedProviders } from "@/lib/apprise/personal-providers";
import { resolveNotificationRuntimeConfig } from "./runtime";
import { resolveLocale, type Locale } from "@/i18n/config";
import { eventFallbackLocales } from "@/i18n/event-locale";
import {
  CHANNELS,
  VERIFIABLE_CHANNELS,
  defaultSettings,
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
  guestEmail?: string | null;
  guestPhone?: string | null;
  contacts?: { channel: string; destination: string }[];
  userId: string | null;
  user: {
    role?: string;
    preferredLocale: string | null;
  } | null;
};

export const recipientSelect = {
  id: true,
  eventId: true,
  contacts: { select: { channel: true, destination: true } },
  userId: true,
  user: {
    select: {
      role: true,
      preferredLocale: true,
    },
  },
} as const;

/**
 * ready: deliverable now (`proved` says whether it gets its own copy). missing: no contact.
 * paused: an earlier proof for this contact was revoked or superseded, so it waits for fresh
 * verification. unverified: an organizer account contact nothing vouches for.
 */
type RouteState = "ready" | "missing" | "paused" | "unverified";
export type RouteStates = Record<
  Channel,
  {
    state: RouteState;
    destination?: string;
    proved?: boolean;
    explicit?: boolean;
    botId?: string | null;
    connectionGeneration?: number | null;
  }
>;

type BindingRow = {
  rsvpId: string | null;
  settingsId?: string | null;
  channel: string;
  destination: string | null;
  botId?: string | null;
  revokedAt: Date | null;
  connectionId: string | null;
  connectionGeneration: number | null;
  connection: {
    userId?: string;
    revokedAt: Date | null;
    verifiedAt?: Date | null;
    generation: number;
    botId?: string | null;
    providerKey?: string | null;
    status?: string;
  } | null;
};
type ConnectionRow = {
  userId: string;
  channel: string;
  destination: string;
  botId?: string | null;
  generation?: number;
  selected?: boolean;
  providerKey?: string | null;
};

export function bindingUsable(
  binding: BindingRow,
  destination: string,
  activeTelegramBotId?: string | null
) {
  if (
    binding.channel === "apprise" ||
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
  return row.contacts?.find((c) => c.channel === channel)?.destination ?? null;
}

/** Event contacts are eligible because the event holds them; proof decides separate copies. */
export function rsvpRouteStates(
  row: RecipientRow,
  bindings: BindingRow[],
  connections: ConnectionRow[],
  activeTelegramBotId?: string | null,
  options?: {
    appriseConfigured?: boolean;
    allowedAppriseProviders?: readonly string[];
    settingsById?: Map<string, { appriseSelectionMode?: string }>;
  }
): RouteStates {
  const states = {} as RouteStates;
  for (const channel of CHANNELS) {
    if (channel === "whatsapp") {
      const destination = rsvpDestinationForChannel(row, "whatsapp");
      states.whatsapp = destination
        ? { state: "ready", destination, proved: false, explicit: true }
        : { state: "missing" };
      continue;
    }
    if (channel === "apprise") {
      if (!row.userId || options?.appriseConfigured === false) {
        states.apprise = { state: "missing" };
        continue;
      }
      const allowed = options?.allowedAppriseProviders;
      const isAllowedProvider = (providerKey: string | null | undefined) =>
        !allowed || (!!providerKey && allowed.includes(providerKey));
      const settings = options?.settingsById?.get(`rsvp:${row.id}`);
      const customMode = settings?.appriseSelectionMode === "CUSTOM";
      const appriseConns = connections.filter(
        (c) =>
          c.userId === row.userId && c.channel === "apprise" && isAllowedProvider(c.providerKey)
      );
      if (customMode) {
        const customBindings = bindings.filter(
          (b) =>
            b.settingsId === `rsvp:${row.id}` &&
            b.channel === "apprise" &&
            !b.revokedAt &&
            b.connection &&
            b.connection.userId === row.userId &&
            b.connection.status === "ACTIVE" &&
            b.connection.verifiedAt != null &&
            !b.connection.revokedAt &&
            b.connection.generation === b.connectionGeneration &&
            isAllowedProvider(b.connection.providerKey)
        );
        states.apprise = customBindings.length
          ? { state: "ready", destination: `rsvp:${row.id}`, proved: true }
          : { state: "missing" };
      } else {
        const hasSelected = appriseConns.some((c) => c.selected);
        states.apprise = hasSelected
          ? { state: "ready", destination: `rsvp:${row.id}`, proved: true }
          : { state: "missing" };
      }
      continue;
    }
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
    if ((channel === "telegram" || channel === "signal") && !usableBinding) {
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
  const rsvpIds = rows.map((row) => row.id);
  const [settings, connections, bindings, map] = await Promise.all([
    db.notificationSettings.findMany({
      where: {
        id: {
          in: [...rsvpIds.map((id) => `rsvp:${id}`), ...userIds.map((id) => `profile:${id}`)],
        },
      },
      include: { categories: true },
    }),
    db.notificationConnection.findMany({
      where: {
        userId: { in: userIds },
        status: "ACTIVE",
        channel: { in: [...VERIFIABLE_CHANNELS, "apprise"] },
        revokedAt: null,
      },
    }),
    db.notificationBinding.findMany({
      where: {
        OR: [
          { rsvpId: { in: rsvpIds } },
          { settingsId: { in: rsvpIds.map((id) => `rsvp:${id}`) }, channel: "apprise" },
        ],
      },
      include: { connection: true },
    }),
    fresh ? getFreshSystemConfigMap() : getSystemConfigMap(),
  ]);
  const needsTelegramBotId =
    rows.some((row) => row.contacts?.some((c) => c.channel === "telegram")) ||
    connections.some((c) => c.channel === "telegram") ||
    bindings.some((b) => b.channel === "telegram");
  const { activeTelegramBotId, appriseConfigured } = await resolveNotificationRuntimeConfig({
    configMap: map,
    includeTelegramBot: needsTelegramBotId,
  });
  const roles = new Map(rows.map((r) => [r.userId, r.user?.role ?? "GUEST"]));
  const eligible = await originFilter(map, roles);
  return {
    byId: new Map(
      settings.map((row) => [row.id, row as Settings & { appriseSelectionMode?: string }])
    ),
    connections: connections.filter(eligible),
    bindings: bindings.filter((b) => eligible(b.connection)),
    activeTelegramBotId,
    appriseConfigured,
    map,
  };
}

function routeFor(
  category: Category,
  row: RecipientRow,
  context: Awaited<ReturnType<typeof loadRecipientContext>>,
  ceiling?: string[]
): { policy: Policy; states: RouteStates } {
  const profile = context.byId.get(`profile:${row.userId}`) ?? defaultSettings();
  const policy = resolvePreference(category, profile, context.byId.get(`rsvp:${row.id}`));
  if (ceiling) policy.channels = policy.channels.filter((channel) => ceiling.includes(channel));
  const role = row.user?.role ?? "GUEST";
  return {
    policy,
    states: rsvpRouteStates(
      row,
      context.bindings,
      context.connections,
      context.activeTelegramBotId,
      {
        appriseConfigured: context.appriseConfigured,
        allowedAppriseProviders: allowedProviders(context.map, role),
        settingsById: context.byId,
      }
    ),
  };
}

/** Deliverable destinations, and which of them are proved (or explicit) and so get their own copy. */
export function readyRoutes(states: RouteStates) {
  const destinations: Record<string, string> = {};
  const proved: Channel[] = [];
  const explicit: Channel[] = [];
  for (const channel of CHANNELS) {
    if (states[channel].state !== "ready") continue;
    destinations[channel] = states[channel].destination!;
    if (states[channel].proved) proved.push(channel);
    if (states[channel].explicit) explicit.push(channel);
  }
  return { destinations, proved, ...(explicit.length ? { explicit } : {}) };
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
  const role = row.user?.role ?? "GUEST";
  return {
    contacts: rsvpRouteStates(
      row,
      context.bindings,
      context.connections,
      context.activeTelegramBotId,
      {
        appriseConfigured: context.appriseConfigured,
        allowedAppriseProviders: allowedProviders(context.map, role),
        settingsById: context.byId,
      }
    ),
    routes: categories.map((category) => ({ category, ...routeFor(category, row, context) })),
  };
}

export async function originFilter(
  map: Record<string, string>,
  roles: ReadonlyMap<string | null | undefined, string>
) {
  const api = await resolveAppriseConfig(map);
  return function eligible(
    c: {
      userId: string;
      channel: string;
      providerKey: string | null;
      destination: string;
      endpointKind?: string | null;
    } | null
  ) {
    if (!c || c.channel !== "apprise") return true;
    if (!c.providerKey || api.status !== "configured") return false;
    if (c.endpointKind !== (isCustom(c.providerKey) ? "admin_custom" : "reviewed_provider")) {
      return false;
    }
    try {
      const d = JSON.parse(decryptConfigStrict(c.destination));
      if (
        d.userId !== c.userId ||
        d.provider !== c.providerKey ||
        d.server !== api.url ||
        typeof d.urls !== "string"
      ) {
        return false;
      }
      return isCustom(c.providerKey)
        ? originAllowed(map, roles.get(c.userId) ?? "GUEST", c.providerKey, d.urls)
        : true;
    } catch {
      return false;
    }
  };
}
