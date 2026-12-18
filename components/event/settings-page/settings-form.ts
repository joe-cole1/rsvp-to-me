import { guestRsvpDisplayFields, type GuestRsvpDisplayFields } from "@/lib/guestRsvpDisplay";
import type { EventInput, TriggerSaveSettings } from "./types";

/** Settings whose control shows exactly the value that is saved. */
export type PlainSettings = GuestRsvpDisplayFields &
  Pick<
    EventInput,
    | "plusOneAllowed"
    | "plusOneMax"
    | "plusOneNamesRequired"
    | "approvalRequired"
    | "maybeEnabled"
    | "guestsCanInvite"
    | "allowEditAfterDeadline"
    | "hostAlertsEnabled"
    | "commentsEnabled"
    | "guestSharingEnabled"
    | "guestListVis"
    | "showTimestamps"
    | "visibility"
  > & { rsvpEnabled: boolean };

/** Every simple setting as its control shows it: typed fields hold the draft text. */
export type SettingsValues = PlainSettings & {
  capacity: string;
  rsvpDeadline: string;
  hostDisplayName: string;
  /** A new password being typed; `hasPassword` is what the server holds. */
  password: string;
  hasPassword: boolean;
};

/** The page's settings and how a panel shows and saves a change to them. */
export type SettingsForm = {
  settings: SettingsValues;
  patchSettings: (patch: Partial<SettingsValues>) => void;
  triggerSaveSettings: TriggerSaveSettings;
};

export function initialSettings(event: EventInput): SettingsValues {
  return {
    ...guestRsvpDisplayFields(event),
    rsvpEnabled: event.rsvpEnabled !== false,
    plusOneAllowed: event.plusOneAllowed,
    plusOneMax: event.plusOneMax,
    plusOneNamesRequired: event.plusOneNamesRequired,
    approvalRequired: event.approvalRequired,
    maybeEnabled: event.maybeEnabled,
    guestsCanInvite: event.guestsCanInvite,
    allowEditAfterDeadline: event.allowEditAfterDeadline,
    hostAlertsEnabled: event.hostAlertsEnabled,
    commentsEnabled: event.commentsEnabled,
    guestSharingEnabled: event.guestSharingEnabled,
    guestListVis: event.guestListVis,
    showTimestamps: event.showTimestamps,
    visibility: event.visibility,
    capacity: event.capacity?.toString() ?? "",
    rsvpDeadline: event.rsvpDeadline ? new Date(event.rsvpDeadline).toISOString().slice(0, 16) : "",
    hostDisplayName: event.hostDisplayName || "",
    password: "",
    hasPassword: Boolean(event.hasPassword),
  };
}
