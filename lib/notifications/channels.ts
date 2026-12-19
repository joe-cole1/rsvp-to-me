import {
  personalTiers,
  privateServices,
  type PersonalLogin,
} from "../apprise/provider-registry.cjs";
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
  "system_alerts",
] as const;

type NotificationOperation = (typeof NOTIFICATION_OPERATIONS)[number];

const PAYLOAD_FIELDS = [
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
  "alert_kind",
  "occurred_at",
  "summary",
  "admin_link",
] as const;

type PayloadField = (typeof PAYLOAD_FIELDS)[number];

type ChannelDescriptor<Id extends string = string> = {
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

const alertFields = ["alert_kind", "occurred_at", "summary", "admin_link"] as const;
const APPRISE_PRIVATE_PAYLOAD_FIELDS: Readonly<
  Partial<Record<NotificationOperation, readonly PayloadField[]>>
> = {
  system_alerts: alertFields,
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
  system_alerts: alertFields,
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
      system_alerts: alertFields,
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
    operations: NOTIFICATION_OPERATIONS.filter((op) => op !== "system_alerts"),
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
    operations: NOTIFICATION_OPERATIONS.filter(
      (op) => op !== "invitation" && op !== "system_alerts"
    ),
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
    operations: NOTIFICATION_OPERATIONS.filter(
      (op) => op !== "invitation" && op !== "system_alerts"
    ),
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
      "system_alerts",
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
  ...(Object.fromEntries(Object.keys(privateServices).map((key) => [key, privateCode])) as Record<
    PersonalLogin,
    typeof privateCode
  >),
} as const;
export type LoginService = keyof typeof LOGIN_SERVICES;
export function isLoginService(key: string): key is LoginService {
  return Object.hasOwn(LOGIN_SERVICES, key);
}
export const loginServices = Object.keys(LOGIN_SERVICES) as LoginService[];
export const recipientTiers = { ...personalTiers, custom: "shared" } as const;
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

type SharedPrivacyViolation =
  | "empty_body"
  | "encoded_payload"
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

type SharedPrivacyCheckInput = {
  isPublicTitle: boolean;
  expectedDashboardUrl?: string | null;
  allowDashboardUrl?: boolean;
  eventTitle?: string | null;
  eventSlug?: string | null;
  guestName?: string | null;
  guestNote?: string | null;
  updateBody?: string | null;
  rsvpStatusCounts?: string | null;
  editToken?: string | null;
  oneTimeCode?: string | null;
  magicLink?: string | null;
  extraFragments?: ReadonlyArray<{
    violation: SharedPrivacyViolation;
    value: string | null | undefined;
  }>;
  allowedBoilerplate?: ReadonlyArray<string | null | undefined>;
};

const MAX_PERCENT_DECODE_PASSES = 8;

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function isValidDashboardUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return (
      (parsed.protocol === "http:" || parsed.protocol === "https:") &&
      parsed.pathname === "/dashboard" &&
      !parsed.search &&
      !parsed.hash &&
      !parsed.username &&
      !parsed.password
    );
  } catch {
    return false;
  }
}

function unclosedDepth(text: string, open: string, close: string): number {
  let depth = 0;
  for (const ch of text) {
    if (ch === open) depth++;
    else if (ch === close && depth > 0) depth--;
  }
  return depth;
}

function excessCloseCount(text: string, open: string, close: string): number {
  let opens = 0;
  let closes = 0;
  for (const ch of text) {
    if (ch === open) opens++;
    else if (ch === close) closes++;
  }
  return closes - opens;
}

function hasPrivateCanonicalUrl(view: string): boolean {
  const urlPattern =
    /(^|[\s([<"'])((?:https?:(?:\/\/|\\\\|\\\/|\/\\)|\/\/|\/(?![/\\]))[^\s<>'"]+)|(https?:(?:\/\/|\\\\|\\\/|\/\\)[^\s<>'"]+)/gi;
  for (const match of view.matchAll(urlPattern)) {
    const lead = match[1] ?? "";
    const tokenStart = (match.index ?? 0) + lead.length;
    const before = view.slice(0, tokenStart);
    let openParens = unclosedDepth(before, "(", ")");
    let openBrackets = unclosedDepth(before, "[", "]");
    let candidate = (match[2] ?? match[3]).replace(/[.,!?;]+$/, "");
    for (;;) {
      if (candidate.endsWith(")") && openParens > 0 && excessCloseCount(candidate, "(", ")") > 0) {
        candidate = candidate.slice(0, -1).replace(/[.,!?;]+$/, "");
        openParens--;
      } else if (
        candidate.endsWith("]") &&
        openBrackets > 0 &&
        excessCloseCount(candidate, "[", "]") > 0
      ) {
        candidate = candidate.slice(0, -1).replace(/[.,!?;]+$/, "");
        openBrackets--;
      } else {
        break;
      }
    }
    if (!candidate || candidate === "//") continue;
    try {
      const parsed = new URL(candidate, "https://placeholder.invalid");
      if (parsed.username || parsed.password) return true;
      if (/\/e\/|\/rsvp\b|\/notifications\b|\/dashboard\b/i.test(parsed.pathname)) return true;
      if ([...parsed.searchParams.keys()].some((key) => key.toLowerCase() === "token")) {
        return true;
      }
    } catch {
      return true;
    }
  }
  return false;
}

function decodePercentOnce(value: string): string {
  return value
    .replace(/(?:%[0-9a-fA-F]{2})+/g, (segment) => {
      try {
        return decodeURIComponent(segment);
      } catch {
        return segment;
      }
    })
    .normalize("NFKC");
}

function expandDecodedViews(
  value: string,
  maxPasses = MAX_PERCENT_DECODE_PASSES
): { views: string[]; unresolved: boolean } {
  const initial = value.normalize("NFKC");
  const views = [initial];
  let current = initial;
  for (let pass = 0; pass < maxPasses; pass++) {
    const next = decodePercentOnce(current);
    if (next === current) {
      return { views, unresolved: false };
    }
    views.push(next);
    current = next;
  }
  const probe = decodePercentOnce(current);
  return { views, unresolved: probe !== current };
}

function containsSecretFragment(haystack: string, needle: string | null | undefined): boolean {
  const trimmed = needle?.normalize("NFKC").trim();
  if (!trimmed || trimmed.length < 2) return false;
  if (trimmed.length >= 4) {
    return haystack.toLowerCase().includes(trimmed.toLowerCase());
  }
  return new RegExp(
    `(?:^|[^\\p{L}\\p{N}_])${escapeRegExp(trimmed)}(?:$|[^\\p{L}\\p{N}_])`,
    "iu"
  ).test(haystack);
}

function containsAnyView(views: readonly string[], needle: string | null | undefined): boolean {
  return views.some((view) => containsSecretFragment(view, needle));
}

function containsTokenInAnyView(
  views: readonly string[],
  token: string | null | undefined
): boolean {
  const normalized = token?.normalize("NFKC").trim().toLowerCase();
  if (!normalized) return false;
  return views.some((view) => view.toLowerCase().includes(normalized));
}

/**
 * Post-render, pre-submission privacy check for shared-tier Apprise destinations.
 * Fails closed whenever private tokens, links, slugs, bodies, or guest details leak.
 */
export function assertSharedPayloadSafe(
  renderedBody: string,
  context: SharedPrivacyCheckInput
): { ok: true } | { ok: false; violation: SharedPrivacyViolation } {
  const normalized = renderedBody.normalize("NFKC");
  if (!normalized.trim()) {
    return { ok: false, violation: "empty_body" };
  }

  let withoutDashboard = normalized;
  if (context.expectedDashboardUrl !== undefined) {
    const expectedUrl = context.expectedDashboardUrl?.normalize("NFKC").trim();
    if (!expectedUrl || !isValidDashboardUrl(expectedUrl)) {
      return { ok: false, violation: "private_url_or_token" };
    }
    const lowerBody = withoutDashboard.toLowerCase();
    const lowerExpected = expectedUrl.toLowerCase();
    let searchFrom = 0;
    while (searchFrom < lowerBody.length) {
      const idx = lowerBody.indexOf(lowerExpected, searchFrom);
      if (idx === -1) break;
      const prevChar = idx > 0 ? withoutDashboard[idx - 1] : "";
      const nextChar =
        idx + expectedUrl.length < withoutDashboard.length
          ? withoutDashboard[idx + expectedUrl.length]
          : "";
      const boundedStart = !prevChar || /\s/.test(prevChar);
      const boundedEnd = !nextChar || /[\s.,!?:;)\]]/.test(nextChar);
      if (boundedStart && boundedEnd) {
        withoutDashboard =
          withoutDashboard.slice(0, idx) + withoutDashboard.slice(idx + expectedUrl.length);
        break;
      }
      searchFrom = idx + expectedUrl.length;
    }
  } else if (context.allowDashboardUrl !== false) {
    // Backwards-compatible single-occurrence strip for direct unit calls omitting expectedDashboardUrl.
    withoutDashboard = withoutDashboard.replace(/https?:\/\/[^\s/]+\/dashboard(?=$|\s)/i, "");
  }

  const normalizedExpanded = expandDecodedViews(normalized);
  if (normalizedExpanded.unresolved) {
    return { ok: false, violation: "encoded_payload" };
  }
  const fullExpanded = expandDecodedViews(withoutDashboard);
  if (fullExpanded.unresolved) {
    return { ok: false, violation: "encoded_payload" };
  }
  const tokenViews = [...new Set([...normalizedExpanded.views, ...fullExpanded.views])];

  if (
    fullExpanded.views.some((view) => {
      const withoutHost = view.replace(
        /(^|[\s([<"'])(https?:\/\/)(?:[a-z0-9.-]+|\[[0-9a-f:.]+\])(?::\d+)?(?=$|[/\s?#)\]>.,!?:;])/gi,
        "$1$2_"
      );
      return (
        /\btoken=/i.test(view) ||
        /(?:https?:)?(?:\/\/|\\\\|\\\/|\/\\)[^\s/?#\\]*@/i.test(view) ||
        /(?:https?:)?(?:\/\/|\\\\|\\\/|\/\\)[^\s]*[/\\]dashboard\b/i.test(view) ||
        /\/e\/|\/rsvp\b|\/notifications\b/i.test(withoutHost) ||
        hasPrivateCanonicalUrl(view)
      );
    })
  ) {
    return { ok: false, violation: "private_url_or_token" };
  }
  if (containsTokenInAnyView(tokenViews, context.editToken)) {
    return { ok: false, violation: "edit_token" };
  }
  if (containsTokenInAnyView(tokenViews, context.oneTimeCode)) {
    return { ok: false, violation: "one_time_code" };
  }
  if (containsTokenInAnyView(tokenViews, context.magicLink)) {
    return { ok: false, violation: "magic_link" };
  }

  let remainder = withoutDashboard;
  if (context.allowedBoilerplate?.length) {
    for (const chunk of context.allowedBoilerplate) {
      const clean = chunk?.normalize("NFKC");
      if (clean) {
        remainder = remainder.replace(clean, "");
      }
    }
  }
  if (context.isPublicTitle) {
    const cleanTitle = context.eventTitle?.normalize("NFKC").trim();
    if (cleanTitle) {
      remainder = remainder.replace(cleanTitle, "");
    }
    const cleanCounts = context.rsvpStatusCounts?.normalize("NFKC").trim();
    if (cleanCounts) {
      remainder = remainder.replace(cleanCounts, "");
    }
  }
  const remainderExpanded = expandDecodedViews(remainder);
  if (remainderExpanded.unresolved) {
    return { ok: false, violation: "encoded_payload" };
  }
  const remainderViews = remainderExpanded.views;

  if (!context.isPublicTitle) {
    if (containsAnyView(remainderViews, context.eventTitle)) {
      return { ok: false, violation: "non_public_event_title" };
    }
    if (containsAnyView(remainderViews, context.rsvpStatusCounts)) {
      return { ok: false, violation: "non_public_counts" };
    }
  }

  if (
    context.eventSlug?.trim() &&
    !/^(dashboard|http|https)$/i.test(context.eventSlug.trim()) &&
    containsAnyView(remainderViews, context.eventSlug)
  ) {
    return { ok: false, violation: "event_slug" };
  }
  if (containsAnyView(remainderViews, context.guestName)) {
    return { ok: false, violation: "guest_name" };
  }
  if (containsAnyView(remainderViews, context.guestNote)) {
    return { ok: false, violation: "guest_note" };
  }
  if (containsAnyView(remainderViews, context.updateBody)) {
    return { ok: false, violation: "update_body" };
  }
  if (context.extraFragments?.length) {
    for (const extra of context.extraFragments) {
      if (containsAnyView(remainderViews, extra.value)) {
        return { ok: false, violation: extra.violation };
      }
    }
  }
  return { ok: true };
}
