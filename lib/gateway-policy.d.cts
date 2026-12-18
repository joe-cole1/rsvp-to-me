export const TELEGRAM_BOT_TOKEN_PATTERN: RegExp;
export const TELEGRAM_PRIVATE_CHAT_ID_PATTERN: RegExp;
export const TELEGRAM_BOT_ID_PATTERN: RegExp;
export const WHATSAPP_GATEWAY_PATTERN: RegExp;
export const E164_PHONE_PATTERN: RegExp;
export const LEGACY_PHONE_PATTERN: RegExp;
export function validateGateway(
  channel: "email" | "sms" | "signal" | "whatsapp",
  raw: string,
  env?: NodeJS.ProcessEnv | Record<string, string | undefined>
): boolean;
export function isValidAppriseEmailFrom(from: string): boolean;
