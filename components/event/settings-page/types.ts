// ── Types ──────────────────────────────────────────────────────────────────────

import type { saveEventSettings } from "@/app/actions/event/settings";
import type { ThemePresetFields } from "@/lib/theme-preset-presentation";
import type { GuestRsvpDisplayFields } from "@/lib/guestRsvpDisplay";
import type { StoredEffectFields } from "@/lib/effects";
import type { RsvpFieldTypeValue } from "@/lib/rsvp-fields";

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

type PollOptionEntry = {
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

type PotluckClaimEntry = {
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
  hasPassword?: boolean;
  hostDisplayName: string | null;
  hostAlertsEnabled: boolean;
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
  coHosts: CoHostEntry[];
  coHostInvitations: { id: string; email: string; expiresAt: Date }[];
  rsvpFields: RsvpFieldEntry[];
  polls: PollEntry[];
  potluckItems: PotluckItemEntry[];
  existingRsvpCount?: number;
  dormantRsvpCount?: number;
  questionnaireResponses?: QuestionnaireResponseEntry[];
};

/** A partial settings save: exactly what the action accepts. */
export type SettingsOverrides = Parameters<typeof saveEventSettings>[1];

/**
 * How an immediately saved control learns the outcome: `onSaved` once the server
 * accepts it; with `onFailed`, the control restores and reports itself (#964)
 * instead of the page-level error.
 */
export type SaveOutcome = { onSaved?: () => void; onFailed?: (message: string) => void };

export type TriggerSaveSettings = (overrides: SettingsOverrides, outcome?: SaveOutcome) => void;

/**
 * Runs one save under the page's save indicator and shared pending state. Resolve
 * `true` when it saved, `false` when it failed (a rejection counts as a failure),
 * or `null` to leave the indicator to a newer save.
 */
export type RunSave = (operation: () => Promise<boolean | null>) => void;

export type DbThemePreset = Omit<ThemePresetFields, "seasonal"> & {
  id: string;
  seasonal?: boolean | null;
  defaultSnapshot?: unknown;
};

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
