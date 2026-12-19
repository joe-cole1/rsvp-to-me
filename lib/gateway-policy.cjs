/* eslint-disable @typescript-eslint/no-require-imports */
// Gateway destination patterns and validation shared by Apprise builders,
// server transports, and startup/readiness checks.
// Must remain plain CommonJS using only local policy modules and zod.
const { z } = require("zod");
const { validateAppriseApiUrl } = require("./network-policy.cjs");

const {
  TELEGRAM_BOT_TOKEN_PATTERN,
  TELEGRAM_PRIVATE_CHAT_ID_PATTERN,
} = require("./apprise/provider-registry.cjs");
const TELEGRAM_BOT_ID_PATTERN = /^[1-9]\d{0,19}$/;
const WHATSAPP_GATEWAY_PATTERN = /^whatsapp:\/\/[a-zA-Z0-9]{20,1024}@[1-9]\d{4,24}$/;
const E164_PHONE_PATTERN = /^\+[1-9]\d{6,14}$/;
const LEGACY_PHONE_PATTERN = /^\+?\d{7,15}$/;

const mailGatewaySchema = z.email();

function validateGateway(channel, raw, env = process.env) {
  if (!raw || raw.length > 2048 || /[\s,;#\x00-\x1f\\]/.test(raw)) return false;
  if (channel === "sms") {
    return /^(?:twilio:\/\/AC[0-9a-fA-F]{32}:[a-zA-Z0-9]{32}@|vonage:\/\/[a-fA-F0-9]{8}:[A-Za-z0-9_-]{8,64}@|telnyx:\/\/KEY[A-Za-z0-9_-]{40,80}@|msgbird:\/\/[a-zA-Z0-9]{25}\/)[+][1-9]\d{6,14}$/.test(
      raw
    );
  }
  if (channel === "whatsapp") return WHATSAPP_GATEWAY_PATTERN.test(raw);
  const match = raw.match(
    /^(mailtos|signals?):\/\/(?:((?:[\w.~-]|%[\da-fA-F]{2})+):((?:[\w.~-]|%[\da-fA-F]{2})+)@)?([a-zA-Z0-9.-]+(?::\d{1,5})?)(.*)$/
  );
  if (!match) return false;
  const [, scheme, user, password, host, suffix] = match;
  try {
    if (user && /[\x00-\x1f\x7f]/.test(decodeURIComponent(user + password))) return false;
  } catch {
    return false;
  }
  if (!validateAppriseApiUrl(`${scheme === "signal" ? "http" : "https"}://${host}`, env).ok) {
    return false;
  }
  return channel === "signal"
    ? scheme.startsWith("signal") &&
        E164_PHONE_PATTERN.test(suffix.slice(1)) &&
        suffix.startsWith("/")
    : scheme === "mailtos" && /^\?mode=(ssl|starttls)$/.test(suffix);
}

function isValidAppriseEmailFrom(from) {
  const raw = String(from || "");
  const value = raw.match(/^[^<>\r\n,;]*<([^<>]+)>$/)?.[1] ?? raw;
  return mailGatewaySchema.safeParse(value).success && !/[\r\n]/.test(raw);
}

module.exports = {
  TELEGRAM_BOT_TOKEN_PATTERN,
  TELEGRAM_PRIVATE_CHAT_ID_PATTERN,
  TELEGRAM_BOT_ID_PATTERN,
  WHATSAPP_GATEWAY_PATTERN,
  E164_PHONE_PATTERN,
  LEGACY_PHONE_PATTERN,
  validateGateway,
  isValidAppriseEmailFrom,
};
