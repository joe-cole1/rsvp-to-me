---
title: Notifications & Apprise
description: Configure notification gateways, diagnostics and organizer push.
category: Configuration
audience: admin
order: 45
---

# Notifications & Apprise Setup

RSVP to Me supports optional Telegram, Signal, email, SMS and personal alerts delivered through a stateless, digest-pinned Apprise API v2.2.0 sidecar (`caronc/apprise:2.2.0`).

---

## Apprise Sidecar

The Apprise container is opt-in and runs under the `apprise` Compose profile on a dedicated `notify` Docker network with no route to PostgreSQL:

```bash
docker compose --profile apprise up -d
```

- **Sidecar URL (`apprise_api_url` / `APPRISE_API_URL`):** Use `http://apprise:8000` when running the bundled Compose sidecar. External servers must use `https://` unless their literal hostname is `localhost`, `apprise`, a private IP literal (loopback / RFC 1918 / ULA), or a single-label service name listed in `APPRISE_TRUSTED_PLAINTEXT_HOSTS`.
- **Sidecar Basic Auth (`apprise_api_auth` / `APPRISE_API_AUTH`):** Optional `username:password` credentials stored encrypted at rest (`v2:...`) and bound to the normalized server URL. Changing `apprise_api_url` in **Admin → Notifications** atomically clears saved database credentials so secrets never follow a changed endpoint.
- **Health checks:** **Check server health** probes `GET /status` (`degraded: false`, `stateless_enabled: true`, all `status.details` equal to `"OK"`) and `GET /details` (`version` and `schemas`) with `Accept: application/json`.

---

## Telegram Bot Configuration

1. Create a bot with `@BotFather` on Telegram and copy the bot token (`<bot_id>:<secret>`).
2. Open **Admin → Notifications** and paste the token into **Telegram bot token**.
3. On save, RSVP to Me calls Telegram `getMe`, verifies the token, encrypts it at rest, and locks the immutable numeric `telegram_bot_id` and `telegram_bot_username`.

The **Telegram notifications** switch defaults to on. Recipients can use Telegram once a verified bot and a valid Apprise server are configured. Turn the switch off to keep Telegram unavailable while you set up or test the bot.

### Token Rotation vs. Bot Replacement

- **Rotating the token for the same bot (`botId` unchanged):** Preserves all active account Telegram connections, RSVP bindings, and preferences.
- **Replacing the token with a different bot (`botId` changed):** Transactionally revokes all active Telegram connections and event bindings (incrementing `generation`) and expires open Telegram verification challenges. Users must re-verify against the new bot.

### Private-Chat Enforcement & Onboarding

- Only positive numeric private user chat IDs (`^[1-9]\d{4,19}$`) are accepted. Group, supergroup, and channel IDs are rejected.
- Recipients open `https://t.me/<bot_username>` and tap **Start**, enter their numeric chat ID, and confirm an 8-digit verification code bound to `(chatId, botId)`.
- Verification request limits apply before Telegram checks the chat, including when the chat has not started the bot.
- Before delivering verification codes or private RSVP confirmation links, the Telegram sender re-verifies `getChat` (`chat.type === "private"`).

### Testing & Diagnostics

- Use **Send a test message** in **Admin → Notifications** to verify private-chat onboarding and end-to-end Apprise submission.
- **Recent delivery attempts** shows the last 24 hours of bounded PostgreSQL diagnostics by channel, provider, category and outcome. It excludes recipients, credentials and content.

## Gateways and personal push

Open **Admin → Notifications**. Old email and SMS bookmarks open this page too. Configure the sidecar first. Pick a gateway, save its base URL and test with a destination you control. Use [the configuration reference](configuration.md#apprise-notification-sidecar) for email and SMS bootstrap. Only the direct Twilio route includes reply instructions. Signal requires a compatible Signal REST service and a registered sender. Use `signals://HOST/+SENDER` for HTTPS. Plain HTTP is limited to trusted internal origins. WhatsApp uses `whatsapp://TOKEN@NUMBER_ID` and sends a fixed administrator test notice only.

Enable individual personal providers for organizer alerts. Hosts can use Discord Webhook, Pushover, ntfy.sh, Slack, Pushbullet and Telegram Bot. Only admins can use the self-hosted options `barks://HOST/DEVICE_KEY` and `ntfys://HOST/TOPIC`. Restrict sidecar network access to trusted services. Private destinations are reachable from the sidecar's own network. Use restricted topics and devices. Pushover may fan out to other account devices if a verified device is later removed.

Gateway and personal endpoint secrets use authenticated encryption. Changing the API server pauses old credentials. Re-enter the bot token and gateway secrets for the new server, and have organizers re-enroll personal endpoints. A pre-upgrade bot using an environment-only sidecar URL needs the same confirmation. Removing a database override can restore an environment default. Test each selected provider before relying on it. Save and protect the encryption key separately for restores.

## Sign-in delivery

Signal and Telegram allow sign-in by default with a working, enabled gateway. Personal notification apps default to allowed for approved private recipients when their provider is enabled. Each user must explicitly prove a method. Review the account impact before disabling delivery or changing the bot. If an account would lose its only route, have the owner enroll another first. Rotation on the same Telegram bot preserves methods. Replacement or clearing invalidates site-bot login methods, affected challenges and sessions.

An administrator can also configure [Telegram sign-in through OpenID Connect](admin.md#sign-in-methods). Replacing or clearing the site bot removes identities linked to that bot. Signing in through Telegram does not enroll a user for notifications.

The server checks the effective delivery route again when you save settings. Removing a saved gateway can restore an environment default. If the route stays the same, pending codes and links still work. For example, removing an unused Apprise SMS gateway while Twilio handles SMS preserves pending text codes. If you replace an active route, people with pending codes or links for that route need to request new ones. Test the replacement with an address or number you control.

WhatsApp sign-in is deferred. An approved Meta authentication template must name the language and expiry and supply the same code in the body and copy button. The pinned Apprise plugin lacks the required button support. Authentication pricing depends on destination and Meta's current rates. Do not substitute a utility template.

Check **Recent delivery attempts** and sanitized server logs for failures. A restart can interrupt a queued send. Ask the user to resend. Requests are limited to five per ten minutes, verification to ten per ten minutes and registration to three per hour. Trusted IP limits apply separately. SMS and Signal share phone budgets. Thirty failed codes in 24 hours impose a rolling cooldown per account and destination. At 100 consecutive failures a successful link proof is required before further codes. Resends do not reset counters.
