import { createTransportContext } from "./transport";
import { createPersonalAppriseAdapter } from "./push";
import { db } from "@/lib/db";
import { getFreshSystemConfigMap, getSystemConfigMap } from "@/lib/config";
import { allowedProviders } from "@/lib/apprise/personal-providers";
import { resolveNotificationRuntimeConfig } from "./runtime";
import { createEmailNotificationAdapter } from "@/lib/email";
import { createSmsNotificationAdapter } from "@/lib/sms";
import {
  createSignalNotificationAdapter,
  createTelegramNotificationAdapter,
  createWhatsAppNotificationAdapter,
} from "./apprise-adapter";
import { resolveLocale, type Locale } from "@/i18n/config";
import { getEventFallbackLocale } from "@/i18n/event-locale";
import { getChannelDescriptor } from "./channels";
import { dispatchNotification } from "./dispatch";
import {
  CHANNELS,
  VERIFIABLE_CHANNELS,
  defaultSettings,
  normalizeDestination,
  resolvePreference,
  type Channel,
  type Policy,
  type Settings,
} from "./preferences";
import {
  bindingUsable,
  originFilter,
  readyRoutes,
  recipientSelect,
  resolveRecipients,
  type RouteStates,
} from "./resolve";
import type {
  ApprovalMessage,
  ConfirmationMessage,
  HostAlertMessage,
  NotificationMessage,
  NotificationRecipient,
} from "./types";

export async function deliver(
  message: NotificationMessage,
  recipients: NotificationRecipient[],
  context = createTransportContext()
) {
  const needsTelegram = recipients.some(
    (recipient) =>
      recipient.policy.channels.includes("telegram") && !!recipient.destinations.telegram
  );
  const needsWhatsApp = recipients.some(
    (recipient) =>
      recipient.policy.channels.includes("whatsapp") && !!recipient.destinations.whatsapp
  );
  const needsApprise = recipients.some(
    (recipient) => recipient.policy.channels.includes("apprise") && !!recipient.destinations.apprise
  );
  const adapters = await Promise.all([
    createEmailNotificationAdapter({ hostAlerts: message.kind === "host_alert" }),
    createSmsNotificationAdapter(),
    ...(recipients.some((r) => r.policy.channels.includes("signal"))
      ? [createSignalNotificationAdapter()]
      : []),
    ...(needsWhatsApp
      ? [createWhatsAppNotificationAdapter({ hostAlerts: message.kind === "host_alert" })]
      : []),
    ...(needsApprise ? [createPersonalAppriseAdapter()] : []),
    needsTelegram
      ? createTelegramNotificationAdapter()
      : Promise.resolve({
          channel: "telegram" as const,
          available: false,
          kinds: getChannelDescriptor("telegram").adapterKinds,
          deliver: async (_msg: NotificationMessage, targets: { length: number }) =>
            Array.from({ length: targets.length }, () => ({
              status: "skipped" as const,
              reason: "unavailable" as const,
            })),
        }),
  ]);
  return dispatchNotification(message, recipients, adapters, context);
}

/** Channels the site actually offers: enabled by an administrator and configured. */
export async function offeredChannels(
  options: {
    hostAlerts?: boolean;
    includeHostAlerts?: boolean;
    role?: string;
    linked?: boolean;
  } = {}
): Promise<Channel[]> {
  const [adapters, runtime] = await Promise.all([
    Promise.all([
      createEmailNotificationAdapter(options),
      createSmsNotificationAdapter(),
      createTelegramNotificationAdapter(),
      createSignalNotificationAdapter(),
      createWhatsAppNotificationAdapter(options),
    ]),
    resolveNotificationRuntimeConfig(),
  ]);
  const appriseOffered =
    runtime.appriseConfigured &&
    options.linked !== false &&
    allowedProviders(runtime.map, options.role ?? "GUEST").length > 0;
  return CHANNELS.filter((channel) =>
    channel === "apprise"
      ? appriseOffered
      : adapters.some((adapter) => adapter.channel === channel && adapter.available)
  );
}

export async function notifyRsvp(
  rsvpId: string,
  message: ConfirmationMessage | ApprovalMessage,
  browserLocale?: Locale | null
) {
  const row = await db.rSVP.findUnique({
    where: { id: rsvpId },
    select: { ...recipientSelect, event: { select: { status: true } } },
  });
  if (!row || row.event.status !== "PUBLISHED") return;
  return deliver(
    message,
    await resolveRecipients("confirmations", [row], undefined, true, browserLocale)
  );
}

/** Default account-contact eligibility for new or unconfigured organizers when host alerts are enabled. */
export function organizerEligibility(event: { hostAlertsEnabled: boolean }) {
  return event.hostAlertsEnabled ? (["email"] as Channel[]) : [];
}

/** Without personal choices an organizer follows their profile, limited to eligible contacts. */
function organizerBaseline(event: { hostAlertsEnabled: boolean }) {
  return {
    channels: [] as string[],
    blockedChannels: [] as string[],
    categories: [],
    legacyChannels: organizerEligibility(event),
  };
}

async function loadOrganizerContext(eventId: string, fresh = false) {
  const event = await db.event.findUnique({
    where: { id: eventId },
    include: { host: true, coHosts: { include: { user: true } } },
  });
  if (!event || event.status === "DELETED" || !event.hostAlertsEnabled) return null;
  const users = [event.host, ...event.coHosts.map((row) => row.user)];
  const ids = users.map((user) => user.id);
  const [settings, connections, bindings, map] = await Promise.all([
    db.notificationSettings.findMany({
      where: {
        id: { in: ids.flatMap((id) => [`profile:${id}`, `organizer:${eventId}:${id}`]) },
      },
      include: { categories: true },
    }),
    db.notificationConnection.findMany({
      where: {
        userId: { in: ids },
        status: "ACTIVE",
        channel: { in: [...VERIFIABLE_CHANNELS, "apprise"] },
        revokedAt: null,
      },
    }),
    db.notificationBinding.findMany({
      where: { settingsId: { in: ids.map((id) => `organizer:${eventId}:${id}`) } },
      include: { connection: true },
    }),
    fresh ? getFreshSystemConfigMap() : getSystemConfigMap(),
  ]);
  const needsTelegramBotId =
    connections.some((c) => c.channel === "telegram") ||
    bindings.some((b) => b.channel === "telegram");
  const { activeTelegramBotId, appriseConfigured } = await resolveNotificationRuntimeConfig({
    configMap: map,
    includeTelegramBot: needsTelegramBotId,
  });
  const eligible = await originFilter(map, new Map(users.map((u) => [u.id, u.role])));
  return {
    event,
    users,
    settings,
    connections: connections.filter(eligible),
    bindings: bindings.filter((b) => eligible(b.connection)),
    activeTelegramBotId,
    appriseConfigured,
    map,
  };
}

type OrganizerContext = NonNullable<Awaited<ReturnType<typeof loadOrganizerContext>>>;

function organizerRoute(context: OrganizerContext, user: OrganizerContext["users"][number]) {
  const id = `organizer:${context.event.id}:${user.id}`;
  const profile =
    (context.settings.find((row) => row.id === `profile:${user.id}`) as Settings | undefined) ??
    defaultSettings();
  const personalRow = context.settings.find((row) => row.id === id);
  const personal = personalRow ?? organizerBaseline(context.event);
  const policy: Policy = resolvePreference("host_alerts", profile, personal as Settings);
  const states = {} as RouteStates;
  const allowed = allowedProviders(context.map, user.role);
  for (const channel of CHANNELS) {
    if (channel === "whatsapp") {
      states.whatsapp = user.whatsappNumber
        ? { state: "ready", destination: user.whatsappNumber, proved: false, explicit: true }
        : { state: "missing" };
      continue;
    }
    if (channel === "apprise") {
      if (!context.appriseConfigured || !allowed.length) {
        states.apprise = { state: "missing" };
        continue;
      }
      const customMode = personalRow?.appriseSelectionMode === "CUSTOM";
      const allowedList: readonly string[] = allowed;
      const hasEndpoint = customMode
        ? context.bindings.some(
            (b) =>
              b.settingsId === id &&
              b.channel === "apprise" &&
              !b.revokedAt &&
              b.connection &&
              b.connection.userId === user.id &&
              b.connection.status === "ACTIVE" &&
              b.connection.verifiedAt != null &&
              !b.connection.revokedAt &&
              b.connection.generation === b.connectionGeneration &&
              !!b.connection.providerKey &&
              allowedList.includes(b.connection.providerKey)
          )
        : context.connections.some(
            (c) =>
              c.userId === user.id &&
              c.channel === "apprise" &&
              c.selected &&
              !!c.providerKey &&
              allowedList.includes(c.providerKey)
          );
      states.apprise = hasEndpoint
        ? { state: "ready", destination: id, proved: true }
        : { state: "missing" };
      continue;
    }
    const account = channel === "email" ? user.email : channel === "sms" ? user.phone : null;
    const binding = context.bindings.find(
      (row) => row.settingsId === id && row.channel === channel
    );
    if (
      binding &&
      !(
        binding.connectionId &&
        binding.destination &&
        bindingUsable(binding, binding.destination, context.activeTelegramBotId)
      )
    ) {
      states[channel] = { state: "paused", destination: binding.destination ?? undefined };
      continue;
    }
    const telegramConnection =
      channel === "signal"
        ? context.connections.find((c) => c.userId === user.id && c.channel === "signal")
        : channel === "telegram"
          ? context.connections.find(
              (row) =>
                row.userId === user.id &&
                row.channel === "telegram" &&
                !!context.activeTelegramBotId &&
                row.botId === context.activeTelegramBotId
            )
          : undefined;
    const destination = binding?.destination ?? account ?? telegramConnection?.destination ?? null;
    if (!destination) {
      states[channel] = { state: "missing" };
      continue;
    }
    const usableBinding =
      binding &&
      binding.connectionId &&
      binding.destination &&
      bindingUsable(binding, binding.destination, context.activeTelegramBotId)
        ? binding
        : undefined;
    const matchingConnection = destination
      ? context.connections.find(
          (row) =>
            row.userId === user.id &&
            row.channel === channel &&
            row.destination === normalizeDestination(channel, destination) &&
            (channel !== "telegram" ||
              (!!context.activeTelegramBotId && row.botId === context.activeTelegramBotId))
        )
      : undefined;
    const proved = !!usableBinding || !!matchingConnection;
    // Account contacts may come from unverified claims; only the event's old switches
    // vouch for them, and unproved contacts share one message (see deliveryRoutes).
    const eligible = proved || personal.legacyChannels.includes(channel);
    const botId =
      channel === "telegram" ? (usableBinding?.botId ?? matchingConnection?.botId ?? null) : null;
    const connectionGeneration = usableBinding?.connectionId
      ? (usableBinding.connection?.generation ?? usableBinding.connectionGeneration ?? null)
      : (matchingConnection?.generation ?? null);
    states[channel] = {
      state: eligible ? "ready" : "unverified",
      destination,
      proved,
      ...(botId != null ? { botId } : {}),
      ...(connectionGeneration != null ? { connectionGeneration } : {}),
    };
  }
  return { policy, states };
}

async function resolveHostRecipientEntries(
  eventId: string,
  recheck = true,
  fresh = false
): Promise<{ recipient: NotificationRecipient; states: RouteStates }[]> {
  const context = await loadOrganizerContext(eventId, fresh);
  if (!context) return [];
  const fallbackLocale = await getEventFallbackLocale(eventId);
  return context.users.map((user) => {
    const { policy, states } = organizerRoute(context, user);
    return {
      states,
      recipient: {
        id: user.id,
        locale: resolveLocale(user.preferredLocale, fallbackLocale),
        ...readyRoutes(states),
        policy,
        ...(recheck
          ? {
              canSend: async (
                channel: string,
                destination: string,
                runtime?: { botId?: string }
              ) => {
                const current = (await resolveHostRecipientEntries(eventId, false, true)).find(
                  (row) => row.recipient.id === user.id
                );
                if (
                  !current ||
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

export async function resolveHostRecipients(
  eventId: string,
  recheck = true
): Promise<NotificationRecipient[]> {
  const entries = await resolveHostRecipientEntries(eventId, recheck);
  return entries.map((entry) => entry.recipient);
}

/** What one organizer's alerts would do now; null when the event's alerts are off. */
export async function describeOrganizerRoutes(eventId: string, userId: string) {
  const context = await loadOrganizerContext(eventId);
  const user = context?.users.find((row) => row.id === userId);
  return context && user ? organizerRoute(context, user) : null;
}

export async function notifyHostAlert(eventId: string, message: HostAlertMessage) {
  const organizers = await resolveHostRecipients(eventId);
  return deliver(message, organizers, createTransportContext());
}
