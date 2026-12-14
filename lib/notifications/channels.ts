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

const WHATSAPP_ADAPTER_KINDS = [
  "event_update",
  "confirmation",
  "approval",
  "host_alert",
] as const satisfies readonly NotificationMessage["kind"][];

const APPRISE_PRIVATE_PAYLOAD_FIELDS: Readonly<
  Partial<Record<NotificationOperation, readonly PayloadField[]>>
> = {
  login: ["one_time_code"],
  connection_verification: ["one_time_code"],
  confirmation: [
    "event_title",
    "event_slug",
    "guest_name",
    "private_rsvp_link",
    "manage_notifications_link",
  ],
  approval: ["event_title", "event_slug", "guest_name", "update_body"],
  updates: ["event_title", "event_slug", "update_body"],
  reminders: ["event_title", "event_slug", "update_body"],
  host_alerts: [
    "event_title",
    "event_slug",
    "guest_name",
    "guest_note",
    "rsvp_status_counts",
    "dashboard_link",
  ],
};

const APPRISE_SHARED_PAYLOAD_FIELDS: Readonly<
  Partial<Record<NotificationOperation, readonly PayloadField[]>>
> = {
  connection_verification: ["one_time_code"],
  confirmation: ["event_title", "dashboard_link"],
  approval: ["event_title", "dashboard_link"],
  updates: ["event_title", "dashboard_link"],
  reminders: ["event_title", "dashboard_link"],
  host_alerts: ["event_title", "rsvp_status_counts", "dashboard_link"],
};

export const APPRISE_TIER_PAYLOAD_FIELDS = {
  private: APPRISE_PRIVATE_PAYLOAD_FIELDS,
  shared: APPRISE_SHARED_PAYLOAD_FIELDS,
} as const;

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
  whatsapp: {
    id: "whatsapp",
    loginCredential: "code",
    selfStarting: false,
    phoneBudgetGroup: true,
    recipientTier: "private",
    operations: ["invitation", "confirmation", "approval", "updates", "reminders", "host_alerts"],
    adapterKinds: WHATSAPP_ADAPTER_KINDS,
    payloadFields: {
      invitation: ["event_title", "guest_name", "next_step_hint"],
      confirmation: ["event_title", "guest_name", "next_step_hint"],
      approval: ["event_title", "guest_name", "next_step_hint"],
      updates: ["event_title", "update_body", "next_step_hint"],
      reminders: ["event_title", "next_step_hint"],
      host_alerts: ["event_title", "rsvp_status_counts", "next_step_hint"],
    },
    normalizeDestination: (destination: string) => destination.trim().replace(/[\s().-]/g, ""),
    maskDestination: (destination: string) => "•••• " + destination.slice(-4),
  },
  apprise: {
    id: "apprise",
    loginCredential: "code",
    selfStarting: false,
    phoneBudgetGroup: false,
    recipientTier: "shared",
    operations: [
      "connection_verification",
      "confirmation",
      "approval",
      "updates",
      "reminders",
      "host_alerts",
    ],
    adapterKinds: ACTIVE_ADAPTER_KINDS,
    payloadFields: APPRISE_SHARED_PAYLOAD_FIELDS,
    normalizeDestination: (destination: string) => destination.trim(),
    maskDestination: (destination: string) => {
      const trimmed = destination.trim();
      return trimmed.length > 4 ? `•••• ${trimmed.slice(-4)}` : "••••";
    },
  },
} as const satisfies Record<string, ChannelDescriptor>;

export const CHANNELS = [
  "email",
  "sms",
  "telegram",
  "signal",
  "whatsapp",
  "apprise",
] as const satisfies readonly (keyof typeof CHANNEL_REGISTRY)[];
export type Channel = (typeof CHANNELS)[number];

/** Channels that support independent code-based destination proof. */
export const VERIFIABLE_CHANNELS = ["email", "sms", "telegram", "signal"] as const;
export type VerifiableChannel = (typeof VERIFIABLE_CHANNELS)[number];

export function isVerifiableChannel(channel: string): channel is VerifiableChannel {
  return (VERIFIABLE_CHANNELS as readonly string[]).includes(channel);
}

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
  email: CHANNEL_REGISTRY.email,
  sms: CHANNEL_REGISTRY.sms,
  telegram: CHANNEL_REGISTRY.telegram,
  signal: CHANNEL_REGISTRY.signal,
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
export type RecipientTier = "private" | "shared";

export function getRecipientTier(providerKey: string | null | undefined): RecipientTier {
  if (providerKey && Object.hasOwn(recipientTiers, providerKey)) {
    return recipientTiers[providerKey as keyof typeof recipientTiers];
  }
  return "shared";
}

export function projectAppriseTierPayload<T extends Partial<Record<PayloadField, unknown>>>(
  tier: RecipientTier,
  operation: NotificationOperation,
  payload: T,
  isPublicTitle: boolean
): Partial<T> {
  const allowed = APPRISE_TIER_PAYLOAD_FIELDS[tier][operation];
  if (!allowed) return {};
  const projected: Partial<T> = {};
  for (const key of PAYLOAD_FIELDS) {
    if (!(key in payload) || payload[key] === undefined) continue;
    if (!allowed.includes(key)) continue;
    if (
      tier === "shared" &&
      !isPublicTitle &&
      (key === "event_title" || key === "rsvp_status_counts")
    ) {
      continue;
    }
    projected[key] = payload[key];
  }
  return projected;
}

export type SharedPrivacyCheckInput = {
  isPublicTitle: boolean;
  eventTitle?: string | null;
  eventSlug?: string | null;
  guestName?: string | null;
  guestNote?: string | null;
  updateBody?: string | null;
  rsvpStatusCounts?: string | null;
  editToken?: string | null;
  oneTimeCode?: string | null;
  magicLink?: string | null;
};

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function containsSecretFragment(haystack: string, needle: string | null | undefined): boolean {
  const trimmed = needle?.trim();
  if (!trimmed || trimmed.length < 2) return false;
  if (trimmed.length >= 4) {
    return haystack.toLowerCase().includes(trimmed.toLowerCase());
  }
  return new RegExp(
    `(?:^|[^\\p{L}\\p{N}_])${escapeRegExp(trimmed)}(?:$|[^\\p{L}\\p{N}_])`,
    "iu"
  ).test(haystack);
}

export type SharedPrivacyViolation =
  | "empty_body"
  | "private_url_or_token"
  | "edit_token"
  | "one_time_code"
  | "magic_link"
  | "non_public_event_title"
  | "non_public_counts"
  | "event_slug"
  | "guest_name"
  | "guest_note"
  | "update_body";

/**
 * Post-render, pre-submission privacy check for shared-tier Apprise destinations.
 * Fails closed whenever private tokens, links, slugs, bodies, or guest details leak.
 */
export function assertSharedPayloadSafe(
  renderedBody: string,
  context: SharedPrivacyCheckInput
): { ok: true } | { ok: false; violation: SharedPrivacyViolation } {
  if (!renderedBody.trim()) {
    return { ok: false, violation: "empty_body" };
  }
  if (/\/e\/|\/rsvp\b|\/notifications\b|\btoken=/i.test(renderedBody)) {
    return { ok: false, violation: "private_url_or_token" };
  }
  if (context.editToken && renderedBody.includes(context.editToken)) {
    return { ok: false, violation: "edit_token" };
  }
  if (context.oneTimeCode && renderedBody.includes(context.oneTimeCode)) {
    return { ok: false, violation: "one_time_code" };
  }
  if (context.magicLink && renderedBody.includes(context.magicLink)) {
    return { ok: false, violation: "magic_link" };
  }
  if (!context.isPublicTitle) {
    if (containsSecretFragment(renderedBody, context.eventTitle)) {
      return { ok: false, violation: "non_public_event_title" };
    }
    if (containsSecretFragment(renderedBody, context.rsvpStatusCounts)) {
      return { ok: false, violation: "non_public_counts" };
    }
  }
  let remainder = renderedBody.replace(/https?:\/\/[^\s/]+\/dashboard/gi, "");
  if (context.isPublicTitle) {
    if (context.eventTitle?.trim()) {
      remainder = remainder.replaceAll(context.eventTitle.trim(), "");
    }
    if (context.rsvpStatusCounts?.trim()) {
      remainder = remainder.replaceAll(context.rsvpStatusCounts.trim(), "");
    }
  }
  if (
    context.eventSlug?.trim() &&
    !/^(dashboard|http|https)$/i.test(context.eventSlug.trim()) &&
    containsSecretFragment(remainder, context.eventSlug)
  ) {
    return { ok: false, violation: "event_slug" };
  }
  if (containsSecretFragment(remainder, context.guestName)) {
    return { ok: false, violation: "guest_name" };
  }
  if (containsSecretFragment(remainder, context.guestNote)) {
    return { ok: false, violation: "guest_note" };
  }
  if (containsSecretFragment(remainder, context.updateBody)) {
    return { ok: false, violation: "update_body" };
  }
  return { ok: true };
}
