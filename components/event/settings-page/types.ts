// ── Types ──────────────────────────────────────────────────────────────────────

import type { GuestRsvpDisplayFields } from "@/lib/guestRsvpDisplay";
import type { StoredEffectFields } from "@/lib/effects";
import type { RsvpFieldTypeValue } from "@/lib/rsvp-fields";
import type { EffectEditorState } from "./effect-state";

export type SessionUser = {
  id: string;
  email: string;
  name: string | null;
  avatarUrl: string | null;
  role: "GUEST" | "HOST" | "ADMIN";
};

export type CoHostEntry = {
  id: string;
  displayName?: string | null;
  user: { id: string; name: string | null; email: string; avatarUrl?: string | null };
};

export type RsvpFieldEntry = {
  id: string;
  label: string;
  description?: string | null;
  fieldType: RsvpFieldTypeValue;
  required: boolean;
  goingOnly?: boolean;
  options: string | null;
  order: number;
  /** #953: guests have answered, so the type is locked. */
  hasAnswers?: boolean;
};

export type PollOptionEntry = {
  id: string;
  pollId: string;
  text: string;
  creatorName: string | null;
  createdAt: Date;
  votes: { id: string; voterName: string; createdAt: Date }[];
};

export type PollEntry = {
  id: string;
  eventId: string;
  question: string;
  multiChoice: boolean;
  allowGuestsToAdd: boolean;
  locked: boolean;
  hideVoters: boolean;
  requireRsvp?: boolean;
  createdAt: Date;
  updatedAt: Date;
  options: PollOptionEntry[];
};

export type PotluckClaimEntry = {
  id: string;
  potluckItemId: string;
  guestName: string;
  quantity: number;
  createdAt: Date;
};

export type PotluckItemEntry = {
  id: string;
  eventId: string;
  label: string;
  quantity: number;
  createdAt: Date;
  claims: PotluckClaimEntry[];
};

export type QuestionnaireResponseEntry = {
  id: string;
  respondentName: string;
  submittedAt: string;
  source: "standalone" | "rsvp";
  answers: Record<string, string>;
};

export type EventInput = Partial<GuestRsvpDisplayFields> & {
  id: string;
  slug: string;
  slugRandomCode?: string | null;
  title: string;
  /** #962: the event's own language, or null to follow the site default. */
  uiLocale?: string | null;
  hostId: string;
  host: { id: string; name: string | null; email: string };
  rsvpEnabled?: boolean;
  commentsEnabled: boolean;
  plusOneAllowed: boolean;
  plusOneMax: number;
  plusOneNamesRequired: boolean;
  guestSharingEnabled: boolean;
  guestsCanInvite: boolean;
  approvalRequired: boolean;
  rsvpDeadline: Date | null;
  allowEditAfterDeadline: boolean;
  capacity: number | null;
  guestListVis: "ALL" | "GUESTS_ONLY" | "HOST_ONLY";
  visibility: "PUBLIC" | "UNLISTED" | "PRIVATE";
  maybeEnabled: boolean;
  questionnaireEnabled: boolean;
  showTimestamps: boolean;
  passwordHash: string | null;
  hostDisplayName: string | null;
  hostAlertEmail: boolean;
  hostAlertSms: boolean;
  theme:
    | ({
        baseTheme: "DARK" | "SOFT" | "BOLD";
        gradientFrom: string;
        gradientTo: string;
        accentColor: string;
        coverImageUrl: string | null;
        appliedPresetId?: string | null;
        cardOpacity?: number | null;
        fontId?: string | null;
        presentation?: unknown;
      } & StoredEffectFields)
    | null;
  reminderSettings: {
    emailWeekBefore: boolean;
    emailDayBefore: boolean;
    emailHoursBefore: number;
    smsWeekBefore: boolean;
    smsDayBefore: boolean;
    smsHoursBefore: number;
    nudgeUnresponded: boolean;
  } | null;
  coHosts: CoHostEntry[];
  coHostInvitations: { id: string; email: string; expiresAt: Date }[];
  rsvpFields: RsvpFieldEntry[];
  polls: PollEntry[];
  potluckItems: PotluckItemEntry[];
  existingRsvpCount?: number;
  dormantRsvpCount?: number;
  questionnaireResponses?: QuestionnaireResponseEntry[];
};

export interface SettingsOverrides extends Partial<GuestRsvpDisplayFields> {
  rsvpEnabled?: boolean;
  commentsEnabled?: boolean;
  plusOneAllowed?: boolean;
  plusOneMax?: number;
  plusOneNamesRequired?: boolean;
  approvalRequired?: boolean;
  rsvpDeadline?: string | null;
  allowEditAfterDeadline?: boolean;
  capacity?: number | null;
  guestListVis?: "ALL" | "GUESTS_ONLY" | "HOST_ONLY";
  visibility?: "PUBLIC" | "UNLISTED" | "PRIVATE";
  maybeEnabled?: boolean;
  questionnaireEnabled?: boolean;
  showTimestamps?: boolean;
  password?: string | null;
  guestSharingEnabled?: boolean;
  guestsCanInvite?: boolean;
  hostDisplayName?: string | null;
  hostAlertEmail?: boolean;
  hostAlertSms?: boolean;
  /** A supported language, or null to follow the site default. */
  uiLocale?: string | null;
}

/**
 * How an immediately saved control learns the outcome: `onSaved` once the server
 * accepts it; with `onFailed`, the control restores and reports itself (#964)
 * instead of the page-level error.
 */
export type SaveOutcome = { onSaved?: () => void; onFailed?: (message: string) => void };

export type TriggerSaveSettings = (overrides: SettingsOverrides, outcome?: SaveOutcome) => void;

export type ThemeSnapObj = {
  name: string;
  emoji: string;
  base: "DARK" | "SOFT" | "BOLD";
  gradientFrom: string;
  gradientTo: string;
  accentColor: string;
  seasonal: boolean;
  month?: number | null;
  cardOpacity?: number | null;
  fontId?: string | null;
  presentation?: unknown;
};

export type DbThemePreset = {
  id: string;
  name: string;
  emoji: string;
  base: "DARK" | "SOFT" | "BOLD";
  gradientFrom: string;
  gradientTo: string;
  accentColor: string;
  seasonal?: boolean | null;
  month?: number | null;
  cardOpacity?: number | null;
  fontId?: string | null;
  presentation?: unknown;
  defaultSnapshot?: unknown;
};

/**
 * Explicit values for one theme autosave. Omitted fields save their current
 * state; `effect` is always a complete snapshot of the effect editor.
 */
export interface ThemeExtrasOverrides {
  fontId?: string | null;
  presentation?: unknown;
  effect?: EffectEditorState;
}

export type SettingsSection =
  | "theme"
  | "hosts"
  | "rsvp"
  | "questionnaire"
  | "privacy"
  | "reminders"
  | "polls"
  | "potluck"
  | "emails"
  | "language";
