import type { Locale } from "@/i18n/config";
import type { EmailThemeInput } from "@/lib/email-theme";

type DeliveryStatus = "accepted" | "skipped" | "failed" | "uncertain";
export type DeliverySummary = Record<DeliveryStatus, number>;
export type NotificationFeedback =
  { status: "completed"; summary: DeliverySummary } | { status: "failed" } | null;

export type AttemptOutcome = {
  status: DeliveryStatus;
  reason?: "unavailable" | "unsupported" | "invalid_destination" | "rejected" | "unconfirmed";
};

export type EventUpdateMessage = {
  kind: "event_update";
  id: string;
  eventId?: string;
  eventSlug: string;
  eventTitle: string;
  body: string;
  /** Shorter text-message copy for the same occurrence, when the producer has one. */
  smsBody?: string;
  /** Explicit operation for capability/payload projection ("updates" vs "reminders"). */
  operation?: "updates" | "reminders";
  /** Expected event start timestamp (ms) for post-queue reminder rechecks. */
  expectedStartAt?: number;
  hostName: string | null;
  replyTo?: string;
  theme?: EmailThemeInput | null;
};

export type EventEmailContext = {
  theme?: EmailThemeInput | null;
  eventId?: string;
  endAt?: Date | null;
  timezone?: string;
  locationAddress?: string | null;
  locationType?: "PHYSICAL" | "VIRTUAL" | "TBD";
  virtualUrl?: string | null;
};

export type RsvpConfirmationOptions = {
  locale: Locale;
  guestName: string;
  eventTitle: string;
  eventSlug: string;
  status: "GOING" | "MAYBE" | "NO";
  editToken: string;
  startAt: Date;
  locationName?: string | null;
  replyTo?: string;
} & EventEmailContext;

export type RsvpApprovalOptions = {
  locale: Locale;
  guestName: string;
  eventTitle: string;
  eventSlug: string;
  approved: boolean;
  message?: string;
  replyTo?: string;
  theme?: EmailThemeInput | null;
};

export type HostRsvpAlertOptions = {
  locale: Locale;
  guestName: string;
  status: "GOING" | "MAYBE" | "NO";
  plusOneCount: number;
  note?: string | null;
  eventTitle: string;
  eventSlug: string;
  goingCount: number;
  maybeCount: number;
  noCount: number;
  theme?: EmailThemeInput | null;
};

export type ConfirmationMessage = {
  kind: "confirmation";
  id: string;
  options: Omit<RsvpConfirmationOptions, "locale">;
};
export type ApprovalMessage = {
  kind: "approval";
  id: string;
  options: Omit<RsvpApprovalOptions, "locale">;
};
export type HostAlertMessage = {
  kind: "host_alert";
  id: string;
  options: Omit<HostRsvpAlertOptions, "locale">;
};
export type VerificationMessage = {
  kind: "connection_verification";
  id: string;
  code: string;
  purpose?: "rsvp";
};
export type NotificationMessage =
  | EventUpdateMessage
  | ConfirmationMessage
  | ApprovalMessage
  | HostAlertMessage
  | VerificationMessage;

export type NotificationRecipient = {
  id: string;
  locale: Locale;
  destinations: Readonly<Record<string, string>>;
  policy: { channels: readonly string[] };
  /** Channels whose destination is proved: each gets its own copy. The rest share one. */
  proved?: readonly string[];
  /** Channels explicitly opted in without proof (e.g. WhatsApp): each gets its own copy. */
  explicit?: readonly string[];
  canSend?: (
    channel: string,
    destination: string,
    runtime?: { botId?: string }
  ) => Promise<boolean>;
};

export type DeliveryTarget = {
  recipientId: string;
  destination: string;
  locale: Locale;
  authorize?: (runtime?: { botId?: string }) => Promise<boolean>;
};

export interface TransportContext {
  // Adapters perform every provider request through this shared gate/deadline.
  run<T>(
    operation: (signal: AbortSignal) => Promise<T>,
    uncertain: () => T,
    cancel?: () => void
  ): Promise<T>;
}

export interface NotificationAdapter {
  channel: string;
  available: boolean;
  kinds: readonly NotificationMessage["kind"][];
  deliver(
    message: NotificationMessage,
    targets: DeliveryTarget[],
    context: TransportContext
  ): Promise<AttemptOutcome[]>;
}

export type DeliveryResult = {
  recipientId: string;
  status: DeliveryStatus;
  attempts: { channel: string; outcome: AttemptOutcome }[];
};

export type DispatchReport = { deliveries: DeliveryResult[]; summary: DeliverySummary };
