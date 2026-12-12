import type { NotificationMessage } from "./types";

export const NOTIFICATION_OPERATIONS = [
  "login",
  "rsvp_proof",
  "connection_verification",
  "invitation",
  "confirmation",
  "approval",
  "updates",
  "reminders",
  "host_alerts",
] as const;

export type NotificationOperation = (typeof NOTIFICATION_OPERATIONS)[number];

export const PAYLOAD_FIELDS = [
  "event_title",
  "event_slug",
  "event_details",
  "guest_name",
  "guest_note",
  "rsvp_status_counts",
  "update_body",
  "private_rsvp_link",
  "manage_notifications_link",
  "dashboard_link",
  "magic_link",
  "one_time_code",
  "next_step_hint",
] as const;

export type PayloadField = (typeof PAYLOAD_FIELDS)[number];

export type ChannelDescriptor<Id extends string = string> = {
  readonly id: Id;
  readonly loginCredential: "code" | "link+code";
  readonly selfStarting: boolean;
  readonly phoneBudgetGroup: boolean;
  readonly recipientTier: "private" | "shared";
  readonly operations: readonly NotificationOperation[];
  readonly adapterKinds: readonly NotificationMessage["kind"][];
  readonly payloadFields: Readonly<Partial<Record<NotificationOperation, readonly PayloadField[]>>>;
  readonly normalizeDestination: (destination: string) => string;
  readonly maskDestination: (destination: string) => string;
};

const ACTIVE_ADAPTER_KINDS = [
  "event_update",
  "confirmation",
  "approval",
  "host_alert",
  "connection_verification",
] as const satisfies readonly NotificationMessage["kind"][];

/**
 * Single source of truth for registered notification channels, capabilities,
 * permitted rendered payload fields, normalization, and destination masking.
 * Kept client-safe so preference UI and server resolvers share one registry.
 */
export const CHANNEL_REGISTRY = {
  email: {
    id: "email",
    loginCredential: "link+code",
    selfStarting: true,
    phoneBudgetGroup: false,
    recipientTier: "private",
    operations: NOTIFICATION_OPERATIONS,
    adapterKinds: ACTIVE_ADAPTER_KINDS,
    payloadFields: {
      login: ["magic_link", "one_time_code"],
      rsvp_proof: ["one_time_code"],
      connection_verification: ["one_time_code"],
      invitation: ["event_title", "event_slug", "event_details", "guest_name", "private_rsvp_link"],
      confirmation: [
        "event_title",
        "event_slug",
        "event_details",
        "guest_name",
        "private_rsvp_link",
        "manage_notifications_link",
      ],
      approval: ["event_title", "event_slug", "guest_name", "update_body"],
      updates: ["event_title", "event_slug", "update_body"],
      reminders: ["event_title", "event_slug", "event_details", "update_body"],
      host_alerts: [
        "event_title",
        "event_slug",
        "guest_name",
        "guest_note",
        "rsvp_status_counts",
        "dashboard_link",
      ],
    },
    normalizeDestination: (destination) => destination.toLowerCase().trim(),
    maskDestination: (destination) => {
      const atIndex = destination.indexOf("@");
      if (atIndex === -1) return "••••";
      const name = destination.slice(0, atIndex);
      const domain = destination.slice(atIndex + 1);
      if (!domain) return "••••";
      // Keep the last character too, so two addresses with the same initial stay distinct.
      return `${name.slice(0, 1)}•••${name.length > 2 ? name.slice(-1) : ""}@${domain}`;
    },
  },
  sms: {
    id: "sms",
    loginCredential: "link+code",
    selfStarting: true,
    phoneBudgetGroup: true,
    recipientTier: "private",
    operations: NOTIFICATION_OPERATIONS,
    adapterKinds: ACTIVE_ADAPTER_KINDS,
    payloadFields: {
      login: ["magic_link", "one_time_code"],
      rsvp_proof: ["one_time_code"],
      connection_verification: ["one_time_code"],
      invitation: ["event_title", "event_slug", "guest_name", "private_rsvp_link"],
      confirmation: [
        "event_title",
        "event_slug",
        "guest_name",
        "private_rsvp_link",
        "manage_notifications_link",
      ],
      approval: ["event_title", "guest_name", "update_body"],
      updates: ["event_title", "event_slug", "update_body"],
      reminders: ["event_title", "event_slug", "update_body"],
      host_alerts: ["event_title", "event_slug", "guest_name", "guest_note", "rsvp_status_counts"],
    },
    normalizeDestination: (destination) => destination.trim().replace(/[\s\-().]/g, ""),
    maskDestination: (destination) => `•••• ${destination.slice(-4)}`,
  },
  telegram: {
    id: "telegram",
    loginCredential: "code",
    selfStarting: true,
    phoneBudgetGroup: false,
    recipientTier: "private",
    operations: NOTIFICATION_OPERATIONS.filter((op) => op !== "invitation"),
    adapterKinds: ACTIVE_ADAPTER_KINDS,
    payloadFields: {
      login: ["one_time_code"],
      rsvp_proof: ["one_time_code"],
      connection_verification: ["one_time_code"],
      confirmation: [
        "event_title",
        "event_slug",
        "guest_name",
        "private_rsvp_link",
        "manage_notifications_link",
      ],
      approval: ["event_title", "guest_name", "update_body"],
      updates: ["event_title", "event_slug", "update_body"],
      reminders: ["event_title", "event_slug", "update_body"],
      host_alerts: ["event_title", "event_slug", "guest_name", "guest_note", "rsvp_status_counts"],
    },
    normalizeDestination: (destination) => destination.trim(),
    maskDestination: (destination) => {
      const trimmed = destination.trim();
      return trimmed.length > 4 ? `•••• ${trimmed.slice(-4)}` : "••••";
    },
  },
  signal: {
    id: "signal",
    loginCredential: "code",
    selfStarting: true,
    phoneBudgetGroup: true,
    recipientTier: "private",
    operations: NOTIFICATION_OPERATIONS.filter((op) => op !== "invitation"),
    adapterKinds: ACTIVE_ADAPTER_KINDS,
    payloadFields: {
      login: ["one_time_code"],
      rsvp_proof: ["one_time_code"],
      connection_verification: ["one_time_code"],

      confirmation: [
        "event_title",
        "event_slug",
        "guest_name",
        "private_rsvp_link",
        "manage_notifications_link",
      ],
      approval: ["event_title", "guest_name", "update_body"],
      updates: ["event_title", "event_slug", "update_body"],
      reminders: ["event_title", "event_slug", "update_body"],
      host_alerts: ["event_title", "event_slug", "guest_name", "guest_note", "rsvp_status_counts"],
    },
    normalizeDestination: (destination: string) => destination.trim().replace(/[\s().-]/g, ""),
    maskDestination: (destination: string) => "•••• " + destination.slice(-4),
  },
} as const satisfies Record<string, ChannelDescriptor>;

export const CHANNELS = [
  "email",
  "sms",
  "telegram",
  "signal",
] as const satisfies readonly (keyof typeof CHANNEL_REGISTRY)[];
export type Channel = (typeof CHANNELS)[number];

export function isRegisteredChannel(channel: string): channel is Channel {
  return (CHANNELS as readonly string[]).includes(channel);
}

export function getChannelDescriptor<C extends Channel>(channel: C): (typeof CHANNEL_REGISTRY)[C] {
  return CHANNEL_REGISTRY[channel];
}

export function channelSupportsOperation(
  channel: Channel,
  operation: NotificationOperation
): boolean {
  return (CHANNEL_REGISTRY[channel].operations as readonly NotificationOperation[]).includes(
    operation
  );
}

export function channelSupportsKind(channel: Channel, kind: NotificationMessage["kind"]): boolean {
  return (
    CHANNEL_REGISTRY[channel].adapterKinds as readonly NotificationMessage["kind"][]
  ).includes(kind);
}

export function channelPermitsPayloadField(
  channel: Channel,
  operation: NotificationOperation,
  field: PayloadField
): boolean {
  const fields = (
    CHANNEL_REGISTRY[channel].payloadFields as Readonly<
      Partial<Record<NotificationOperation, readonly PayloadField[]>>
    >
  )[operation];
  return fields ? fields.includes(field) : false;
}

/**
 * Strip any payload fields not permitted for `(channel, operation)` per ADR 0008.
 */
export function projectPayloadFields<T extends Partial<Record<PayloadField, unknown>>>(
  channel: Channel,
  operation: NotificationOperation,
  payload: T
): Partial<T> {
  if (!channelSupportsOperation(channel, operation)) {
    return {};
  }
  const projected: Partial<T> = {};
  for (const key of PAYLOAD_FIELDS) {
    if (
      key in payload &&
      payload[key] !== undefined &&
      channelPermitsPayloadField(channel, operation, key)
    ) {
      projected[key] = payload[key];
    }
  }
  return projected;
}

export function normalizeDestination(channel: string, destination: string): string {
  if (isRegisteredChannel(channel)) {
    return CHANNEL_REGISTRY[channel].normalizeDestination(destination);
  }
  return destination;
}

export function maskDestination(channel: string, destination: string): string {
  if (isRegisteredChannel(channel)) {
    return CHANNEL_REGISTRY[channel].maskDestination(destination);
  }
  return `•••• ${destination.slice(-4)}`;
}

const privateCode = {
  loginCredential: "code",
  selfStarting: false,
  phoneBudgetGroup: false,
  recipientTier: "private",
} as const;
export const LOGIN_SERVICES = {
  ...CHANNEL_REGISTRY,
  pushover: privateCode,
  pushbullet: privateCode,
  personal_telegram: privateCode,
  barks: privateCode,
} as const;
export type LoginService = keyof typeof LOGIN_SERVICES;
export function isLoginService(key: string): key is LoginService {
  return Object.hasOwn(LOGIN_SERVICES, key);
}
export const loginServices = Object.keys(LOGIN_SERVICES) as LoginService[];
export const recipientTiers = {
  discord: "shared",
  slack: "shared",
  ntfy: "shared",
  ntfys: "shared",
  custom: "shared",
  pushover: "private",
  pushbullet: "private",
  telegram: "private",
  barks: "private",
} as const;
