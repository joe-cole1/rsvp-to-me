---
title: Notifications & Apprise
description: Configure notification gateways, diagnostics and organizer push.
category: Configuration
audience: admin
order: 45
---

# Notifications & Apprise Setup

RSVP to Me supports optional Telegram, Signal, email, SMS and personal alerts delivered through a stateless, digest-pinned Apprise API sidecar (`caronc/apprise:2.4.0`).

---

## Apprise Sidecar

The Apprise container is opt-in and runs under the `apprise` Compose profile on a dedicated `notify` Docker network with no route to PostgreSQL:

```bash
docker compose -f docker-compose.release.yml --profile apprise up -d
```

### Start the sidecar without a command line

1. Add `COMPOSE_PROFILES=apprise` to the stack's environment, or to the `.env` file beside the Compose file.
2. Redeploy the stack. An `apprise` container should now be running next to the app and PostgreSQL.
3. Set the server URL below to `http://apprise:8000` and choose **Check server health** in **Admin → Notifications**.

`COMPOSE_PROFILES` is a standard Docker Compose setting. We checked it with Docker Compose itself, but **not in Dockhand, Portainer or another manager**, which may handle it differently. If no `apprise` container appears, edit the stack's Compose file instead: delete the two lines `profiles:` and `- apprise` under the `apprise` service and redeploy. A service without a profile always starts. Repeat that edit when you replace the Compose file in a later update.

To turn the sidecar off again, undo the change, redeploy, and remove the `apprise` container if it is still listed.

### Sidecar settings

- **Apprise API URL (`apprise_api_url` / `APPRISE_API_URL`):** Use `http://apprise:8000` when running the bundled Compose sidecar. External servers must use `https://` unless their literal hostname is `localhost`, `apprise`, a private IP literal (loopback / RFC 1918 / ULA), or a single-label service name listed in `APPRISE_TRUSTED_PLAINTEXT_HOSTS`.
- **Apprise Basic Auth (`apprise_api_auth` / `APPRISE_API_AUTH`):** Optional `username:password` credentials stored encrypted at rest (`v2:...`) and bound to the normalized server URL. Changing `apprise_api_url` in **Admin → Notifications** atomically clears saved database credentials so secrets never follow a changed endpoint.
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

- Under **Send a test message** in **Admin → Notifications**, choose **Send test message** to verify private-chat onboarding and end-to-end Apprise submission.
- **Recent delivery attempts** shows the last 24 hours of bounded PostgreSQL diagnostics by channel, provider, category and outcome. It excludes recipients, credentials and content.

## Gateways and personal push

Open **Admin → Notifications**. Old email and SMS bookmarks open this page too. Configure the sidecar first. Pick a gateway, save its base URL and test with a destination you control. Use [the configuration reference](configuration.md#apprise-notification-sidecar) for email (`EMAIL_PROVIDER=apprise`, `APPRISE_EMAIL_URL`) and SMS (`SMS_PROVIDER=apprise`, `APPRISE_SMS_URL`) bootstrap. Direct Twilio integration and Cloudflare Email Worker are retired in `v3.0.0`; Apprise SMS supports Twilio (`twilio://`), MessageBird (`msgbird://`), Vonage (`vonage://`) and Telnyx (`telnyx://`) gateways for outbound alerts, magic links, and link-based invitations (direct guest SMS replies are retired). If retired Cloudflare Worker or direct Twilio settings remain after an upgrade, the overview alert links here where separate Email and SMS panels guide configuring a replacement, running a direct test send, and clearing obsolete database keys. Signal requires a compatible Signal REST service and a registered sender. Use `signals://HOST/+SENDER` for HTTPS. Plain HTTP is limited to trusted internal origins.

### Personal notification services

Enable individual personal providers for account notifications across updates, reminders, confirmations, and organizer alerts. All accounts (guests, hosts, and administrators) can enroll reviewed fixed-origin providers: Discord Webhook, Pushover, ntfy.sh (`ntfys://ntfy.sh`), Slack, Pushbullet, Telegram Bot, Prowl and Google Chat. Self-hosted destinations use the origin rules below. Private destinations (`pushover`, `pushbullet`, `telegram`, `barks`, `prowl`, `gotifys`) receive the full authorized notification payload; shared targets (`discord`, `slack`, `ntfy`, `ntfys`, `gchat`, `mmosts`) receive only minimal notices enforced immediately before submission (never private RSVP links, codes, guest names, update bodies, or private/password-protected event titles). Restrict sidecar network access to trusted services. Private destinations are reachable from the sidecar's own network. Use restricted topics and devices. Pushover may fan out to other account devices if a verified device is later removed.

Gateway and personal endpoint secrets use authenticated encryption. Changing the API server pauses old credentials. Re-enter the bot token and gateway secrets for the new server, and have users re-enroll personal endpoints. A pre-upgrade bot using an environment-only sidecar URL needs the same confirmation. Removing a database override can restore an environment default. Test each selected provider before relying on it. Save and protect the encryption key separately for restores.

## Sign-in delivery

Signal and Telegram allow sign-in by default with a working, enabled gateway. Private personal notification apps (`pushover`, `pushbullet`, `personal_telegram`, and admin-only `barks`) default to allowed for all eligible users (including guests for reviewed providers) when enabled. Each user must explicitly prove a method. Before you turn off a service, change the bot or turn off passkeys, the app checks who would lose their only way to sign in. It refuses if that includes an administrator: add another sign-in method for them first. For everyone else it shows how many people are affected and asks you to confirm. Those guests can still open their RSVP links. If the number changes before you confirm, you are asked again. Rotation on the same Telegram bot preserves methods. Replacement or clearing invalidates site-bot login methods, affected challenges and sessions.

The server checks the effective delivery route again when you save settings. Removing a saved gateway can restore an environment default unless a retired transport is still active (retired settings never auto-promote dormant environment credentials). If the route stays the same, pending codes and links still work. If you replace an active route, people with pending codes or links for that route need to request new ones. Test the replacement with an address or number you control.

Check **Recent delivery attempts** and sanitized server logs for failures. A restart can interrupt a queued send. Ask the user to resend. Requests are limited to five per ten minutes, verification to ten per ten minutes and registration to three per hour. Trusted IP limits apply separately. SMS and Signal share phone budgets. Thirty failed codes in 24 hours impose a rolling cooldown per account and destination. At 100 consecutive failures a successful link proof is required before further codes. Resends do not reset counters.

### Sidecar isolation

The bundled service runs as a non-root user on a read-only filesystem. Keep its private network and [allowed host names](configuration.md#apprise-notification-sidecar) in sync with the server URL. Generic webhooks remain unavailable even if the sidecar permits them.

The app and its upgrade checks share a single personal provider registry. Existing provider settings, verified destinations and sign-in aliases carry over unchanged.

### Server availability

Save the server first. The card shows where the URL and credentials come from and checks health after saving. A failed check leaves the saved settings in place. A manual check refreshes the library version and service count. A service listed by the server can still fail at the provider.

The server list is cached for five minutes, and a failed check for 30 seconds. Notification settings wait at most two seconds for it and then show availability as unknown. **Check server health** always checks live. Missing schemes prevent new enrollment, enablement, and new destination selection (including copying profile selections when switching an event to custom destinations), while already-selected same-scope destinations stay retained and resume when the scheme returns. Unknown availability leaves enrollment and selection available. Existing delivery attempts use the current configuration independently of this cache. Turning a service off pauses its destinations until you enable it again; users can clear paused selections on Profile, while unrelated per-event custom saves preserve hidden disabled-service bindings so they resume on re-enable.

Personal destination tests use the enrollment owner, IP and recipient budgets and appear separately in diagnostics. Pasted links fill editable fields locally. The server validates and rebuilds each destination.

### What recipients see

Personal pushes carry localized plain-text titles and a severity. Confirmations and approvals use success, declines use warning, and routine alerts use info. Slack can color attachments. Discord and Telegram combine titles with messages. Shared destinations receive a public event name or the site name. Discord, Slack, Mattermost and Google Chat mentions are neutralized.

### Destination health

A confirmed acceptance resets the failure count. HTTP 424 counts as a sidecar-reported failure, including provider timeouts that the sidecar cannot distinguish. Application timeouts, throttling and invalid acknowledgements appear separately and leave the counter alone. Only the fifth failure in each streak triggers a best-effort email to a verified owner address. Destinations stay active. Health updates and notices do not change delivery fallback.

## System alerts

Administrators can choose verified email (default) and selected personal destinations in Profile. Scheduled backup failures and administrator grants or revocations include a generic summary, UTC time and admin link. Scheduling or immediately deleting an administrator's account counts as a revocation. Cancelling a scheduled deletion sends no alert. Each kind is limited to once per hour across replicas. Two failed five-minute Apprise checks trigger email only, and never through Apprise. Use SMTP or Cloudflare email, or configure SMTP as the fallback for Apprise email, to receive these alerts during an outage.

## Approved HTTPS origins

In **Allow personal notification services**, enter up to 32 space-separated origins such as `https://notify.example.org https://chat.example.org:8443`. Enable each provider separately. Approved names are visible to users. The sidecar may reach internal services. Approve only servers you control or trust with private data. Review DNS and restrict network egress. Removing approval pauses affected destinations. Administrators retain their previous Bark and ntfy exception.

| Provider         | Input                      | Visibility |
| ---------------- | -------------------------- | ---------- |
| Bark             | `barks://HOST/DEVICE_KEY`  | Private    |
| Self-hosted ntfy | `ntfys://HOST/TOPIC`       | Shared     |
| Gotify           | `gotifys://HOST/APP_TOKEN` | Private    |
| Mattermost       | `mmosts://HOST/WEBHOOK_ID` | Shared     |
| Google Chat      | `gchat://SPACE/KEY/TOKEN`  | Shared     |
| Prowl            | `prowl://API_KEY`          | Private    |

Use dedicated personal accounts for private destinations. Google Chat and Prowl use fixed service hosts. None of the four additions enables sign-in.

## Phone numbers without a country code

Texts are only sent to numbers that start with `+` and a country code. The app asks for it wherever a new number is entered: sign-in, registration, Profile, **Create user**, invitations, RSVPs and walk-ins. It never guesses one.

Older numbers stay as they are. Their guests can still be edited and checked in, and the guest list marks them **Needs country code**. When a message skips such numbers, the host sees how many, and **Admin → Notifications** shows one **Skipped** entry per batch without the numbers. Reminders have no host watching, so check the delivery log for those.
