/**
 * Why a delivery settings change was refused. This closed list is all that
 * reaches the browser; each entry is a text under Ui.Notifications.errors.
 */
export type SettingsRefusalReason =
  | "administratorLockout"
  | "incompleteSmtpAuth"
  | "invalidCredentials"
  | "invalidGateway"
  | "invalidOrigins"
  | "invalidServer"
  | "missingConfiguration"
  | "missingServer"
  | "providerUnavailable"
  | "reenterCloudflareApiToken"
  | "reenterSmtpPassword"
  | "saveFailed"
  | "settingsChanged";

export class SettingsRefusal extends Error {
  constructor(
    public readonly reason: SettingsRefusalReason,
    message: string = reason
  ) {
    super(message);
  }
}

/** Anything unexpected stays generic: its text may come from a provider or the database. */
export function refusalReason(error: unknown): SettingsRefusalReason {
  return error instanceof SettingsRefusal ? error.reason : "saveFailed";
}
