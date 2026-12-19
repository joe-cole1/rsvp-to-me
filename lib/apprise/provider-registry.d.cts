export type ProviderKey =
  | "discord"
  | "pushover"
  | "ntfy"
  | "slack"
  | "pushbullet"
  | "telegram"
  | "barks"
  | "ntfys"
  | "gotifys"
  | "mmosts"
  | "gchat"
  | "prowl";
export type PersonalLogin = "pushover" | "pushbullet" | "personal_telegram" | "barks";
type Tier = "private" | "shared";
export const providers: ProviderKey[];
export const registry: Record<
  ProviderKey,
  {
    displayName: string;
    schemas: string[];
    fields: string[];
    patterns: Record<string, RegExp>;
    recipientFields: string[];
    loginService: PersonalLogin | null;
    roles: string[];
    tier: Tier;
    endpointKind: "admin_custom" | "reviewed_provider";
    preflight: "pushover_validate" | "telegram_private_chat" | null;
    hintKey: string;
    helpUrl: string;
    mentions: "none" | "groups" | "names" | "google_chat";
  }
>;
export const privateServices: Record<PersonalLogin, ProviderKey>;
export const providerFields: Record<ProviderKey, string[]>;
export const providerNames: Record<ProviderKey, string>;
export const personalTiers: Record<ProviderKey, Tier>;
export function isCustom(key: string): boolean;
export function allowedProviders(map: Record<string, string>, role: string): ProviderKey[];
export function recipientParts(key: ProviderKey, fields: Record<string, string>): string[];
export const TELEGRAM_BOT_TOKEN_PATTERN: RegExp;
export const TELEGRAM_PRIVATE_CHAT_ID_PATTERN: RegExp;

export function approvedOrigins(value?: string): string[] | null;
export function invalidOrigin(value: string): string | null;
export function originAllowed(
  map: Record<string, string>,
  role: string,
  key: string | null,
  urls: string | null
): boolean;
