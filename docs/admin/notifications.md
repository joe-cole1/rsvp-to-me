---
title: Notifications & Apprise
description: Configure the optional Apprise API sidecar and Telegram bot notifications.
category: Configuration
audience: admin
order: 45
---

# Notifications & Apprise Setup

RSVP to Me supports optional Telegram notifications delivered through a stateless, digest-pinned Apprise API v2.2.0 sidecar (`caronc/apprise:2.2.0`).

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
- **Recent Telegram delivery attempts** displays bounded PostgreSQL diagnostics (`channel = "telegram"`, `provider = "apprise"`) for the last 24 hours without recipient identifiers or tokens.
