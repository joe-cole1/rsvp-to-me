# ADR 0008: Apprise Notifications and v3.0.0 Channel Boundaries

- **Status:** Accepted
- **Date:** 2026-12-07
- **Related:** #767, #989, #992, #993, #994, #995, #996, #997, #998, [ADR 0001](0001-invitation-recipient-identity.md), [ADR 0003](0003-unified-notifications.md), [ADR 0004](0004-account-proof-and-participation.md), [ADR 0007](0007-postgresql-only-runtime.md)

## Context

Through `v2.2.1`, outbound notifications used direct provider code for email (SMTP, Cloudflare Email Worker, Cloudflare Email REST API) and SMS (direct Twilio REST plus an inbound Twilio reply webhook), built on the unified routing, consent, and destination-proof model of [ADR 0003](0003-unified-notifications.md) and the PostgreSQL-only runtime of [ADR 0007](0007-postgresql-only-runtime.md).

> **Historical note.** The Compose files later advanced the Apprise API image to `caronc/apprise:2.4.0`. They remain the canonical source for the digest pin. Versions below describe the original decision.

`v3.0.0` introduces multi-channel messaging via an opt-in, digest-pinned Apprise API v2.2.0 sidecar (`caronc/apprise:2.2.0`), adds Telegram, Signal, WhatsApp, Apprise Email, and Host/Admin personal push (`apprise`), migrates event contacts to `RsvpContact`, introduces service-qualified account login (`AccountLoginIdentity`), and retires the Cloudflare Email Worker and direct Twilio integration while keeping native SMTP and `cloudflare_api`.

Every `v3.0.0` notification, identity, and contact workflow obeys one core identity invariant:

> Legacy contact data preserves eligibility to request proof; only successful proof establishes verified identity.

## Decision

### 1. Single-source capability and payload registry (`lib/notifications/channels.ts`)

`lib/notifications/channels.ts` is the single source of truth for registered channels (`CHANNELS`), supported operations, `NotificationAdapter.kinds`, permitted rendered payload fields, destination normalization, and destination masking.

- No placeholder union members are added to `NotificationAdapter.kinds` before a channel has a concrete adapter, authorization model, and lifecycle.
- `web_push` and `guest_message` remain excluded until each has its own lifecycle and authorization model (`v3.1+`).

#### Capability and rendered-payload matrix

The table below defines the target `v3.0.0` capability and permitted rendered-payload boundary per channel and operation. A cell marked **—** is unsupported and must be rejected/skipped without delivery.

| Channel / Gateway                                 | `login`                       | `rsvp_proof`    | `connection_verification`       | `invitation`                                                                    | `confirmation`                                                                                               | `approval`                                               | `updates`                                      | `reminders`                                                 | `host_alerts`                                                                                   |
| ------------------------------------------------- | ----------------------------- | --------------- | ------------------------------- | ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------- | ---------------------------------------------- | ----------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `email` (SMTP / `cloudflare_api` / Apprise Email) | `magic_link`, `one_time_code` | `one_time_code` | `one_time_code`                 | `event_title`, `event_slug`, `event_details`, `guest_name`, `private_rsvp_link` | `event_title`, `event_slug`, `event_details`, `guest_name`, `private_rsvp_link`, `manage_notifications_link` | `event_title`, `event_slug`, `guest_name`, `update_body` | `event_title`, `event_slug`, `update_body`     | `event_title`, `event_slug`, `event_details`, `update_body` | `event_title`, `event_slug`, `guest_name`, `guest_note`, `rsvp_status_counts`, `dashboard_link` |
| `sms` (Apprise SMS)                               | `magic_link`, `one_time_code` | `one_time_code` | `one_time_code`                 | `event_title`, `event_slug`, `guest_name`, `private_rsvp_link`                  | `event_title`, `event_slug`, `guest_name`, `private_rsvp_link`, `manage_notifications_link`                  | `event_title`, `guest_name`, `update_body`               | `event_title`, `event_slug`, `update_body`     | `event_title`, `event_slug`, `update_body`                  | `event_title`, `event_slug`, `guest_name`, `guest_note`, `rsvp_status_counts`                   |
| `signal`                                          | `one_time_code`               | `one_time_code` | `one_time_code`                 | `event_title`, `event_slug`, `guest_name`, `private_rsvp_link`                  | `event_title`, `event_slug`, `guest_name`, `private_rsvp_link`, `manage_notifications_link`                  | `event_title`, `guest_name`, `update_body`               | `event_title`, `event_slug`, `update_body`     | `event_title`, `event_slug`, `update_body`                  | `event_title`, `event_slug`, `guest_name`, `guest_note`, `rsvp_status_counts`                   |
| `whatsapp` (authentication deferred)              | —                             | —               | —                               | `event_title`, `guest_name`, `next_step_hint`                                   | `event_title`, `guest_name`, `next_step_hint`                                                                | `event_title`, `guest_name`, `next_step_hint`            | `event_title`, `update_body`, `next_step_hint` | `event_title`, `next_step_hint`                             | `event_title`, `rsvp_status_counts`, `next_step_hint`                                           |
| `telegram` (bot gateway)                          | `one_time_code`               | `one_time_code` | `one_time_code`                 | `event_title`, `event_slug`, `guest_name`, `private_rsvp_link`                  | `event_title`, `event_slug`, `guest_name`, `private_rsvp_link`, `manage_notifications_link`                  | `event_title`, `guest_name`, `update_body`               | `event_title`, `event_slug`, `update_body`     | `event_title`, `event_slug`, `update_body`                  | `event_title`, `event_slug`, `guest_name`, `guest_note`, `rsvp_status_counts`                   |
| `apprise` (personal push)                         | Private only, `one_time_code` | —               | `one_time_code` (test / verify) | —                                                                               | —                                                                                                            | —                                                        | —                                              | —                                                           | `isEventTitlePublic()` gated (see below)                                                        |

- WhatsApp authentication requires an approved Meta authentication template with a matching OTP button. The pinned plugin cannot supply that button. Keep it disabled for sign-in until compatible Apprise support is approved. Never include magic links, edit tokens or private URLs.
- **Personal Apprise (`apprise`) is limited to host alerts** (plus explicit endpoint verification) and reuses `isEventTitlePublic()` from `lib/event-social.ts` (`status === "PUBLISHED"`, `visibility !== "PRIVATE"`, and `!passwordHash`):
  - **`PRIVATE` or password-protected (`passwordHash !== null`) events:** Send generic alert text plus a `/dashboard` link only. Never include the event title, event slug, guest display name, guest note, or guest contact.
  - **Published `PUBLIC` and `UNLISTED` events without a password:** Send event title, RSVP status/counts, and a `/dashboard` link. Never include the event slug (`UNLISTED` slugs are capability URLs), and never include guest display name, note, or contact.

### 2. Endpoint trust boundary and Apprise sidecar SSRF hardening

1. **Opt-in digest-pinned sidecar:**
   - Compose files (`docker-compose.yml`, `docker-compose.release.yml`, `docker-compose.dev.yml`) define an optional `apprise` service under `profiles: ["apprise"]`, pinned to the immutable multi-arch manifest digest of `caronc/apprise:2.2.0` (which bundles the Apprise `2.3.0` Python library; the Compose files are the canonical digest pin source of truth, initially `sha256:8a7654c329ce3821848b8052ba915bcf5a3e02dd3ce817c8fa1427fb60bdeae7`), with a local healthcheck on `http://127.0.0.1:8000/status`.
   - Production Compose files never publish an Apprise host port (`http://apprise:8000` on the private network only). `docker-compose.override.yml` exposes `127.0.0.1:8000:8000` under `profiles: ["apprise"]` for local development only.
2. **Network isolation:**
   - A dedicated `notify` Docker network isolates the sidecar: `apprise` joins only `notify`; `app` joins both the default network and `notify`; `postgres` never joins `notify`. A user-supplied notification URL cannot reach PostgreSQL or internal default-network services by Compose service name.
3. **Stateless and SSRF sidecar configuration:**
   - `APPRISE_STATEFUL_MODE=disabled`
   - `APPRISE_API_ONLY=yes`
   - `APPRISE_REMINDER_ENABLED=no`
   - `APPRISE_HTTP_REDIRECTS=no` (prevents 3xx redirect SSRF)
   - `APPRISE_PLUGIN_PATHS=""`
   - `APPRISE_WORKER_COUNT=${APPRISE_WORKER_COUNT:-1}`
   - `APPRISE_ATTACH_SIZE=0`
   - `APPRISE_RECURSION_MAX=0`
   - `APPRISE_DENY_SERVICES=${APPRISE_DENY_SERVICES:-dbus,gnome,kde,macosx,windows,syslog,growl,lametric,xbmc,kodi,enigma2,json,xml,form}`
   - `LOG_LEVEL=ERROR` (pinned in Compose with no env override, suppressing Apprise plugin warning logs that can interpolate rejected credentials)
4. **Personal endpoint trust levels (`endpointKind`):**
   - **`endpointKind = "reviewed_provider"` (Hosts and Admins):** Providers whose HTTPS network origin is fixed by the application from structured form fields (never raw user URLs): Discord, Pushover, ntfy (**`ntfys://ntfy.sh/{topic}` only — never `ntfy://`, which transmits over cleartext HTTP**), Slack, Pushbullet, and Telegram. Bark and any provider whose server hostname is chosen by the user are disallowed for non-admin Hosts. Pushover requires a validated `device` (rejecting `ALL_DEVICES`) and Phase 3 enrollment validates the user key and device via Pushover's `/1/users/validate.json` endpoint; note that Pushover's server silently falls back to all active devices on that account if a previously validated device is later disabled or deleted.
   - **`endpointKind = "admin_custom"` (Admins only):** Covers arbitrary URLs, LAN URLs, and self-hosted server providers such as Bark or self-hosted ntfy. Generic HTTP webhook schemes (`json://`, `xml://`, `form://`) are denied by default via parameterized `${APPRISE_DENY_SERVICES:-...}` in Compose; operators who explicitly want Admin generic webhooks override `APPRISE_DENY_SERVICES` in `.env` (documented in `docs/admin/configuration.md`).
5. **External `apprise_api_url` transport policy:**
   - `apprise_api_url` (DB over `APPRISE_API_URL` env) requires `https://` whenever the URL host is not loopback, RFC 1918 / ULA, the built-in `apprise` Compose service name, or a single-label hostname explicitly listed in `APPRISE_TRUSTED_PLAINTEXT_HOSTS`. Hostnames are classified strictly by their literal string value, never via DNS resolution, eliminating DNS-rebinding ambiguity. Both DB `apprise_api_auth` (paired via `apprise_api_auth_url`) and env `APPRISE_API_AUTH` (paired via `APPRISE_API_URL`) are bound to the normalized endpoint URL; changing `apprise_api_url` in the DB atomically clears stored DB credentials so secrets never follow a changed endpoint.
6. **Post-queue dispatch recheck:**
   - Every target's `authorize()` callback runs after leaving the `TransportContext` concurrency queue and immediately prior to provider submission. For personal Apprise, this rechecks current `role === "ADMIN"` (for `admin_custom`) or `HOST | ADMIN` (for `reviewed_provider`), current organizer membership (`Event.hostId` or existing `EventCoHost` row), active binding/selection state, and exact `connection.generation`.

### 3. Structural builders, Apprise HTTP client, and outcome mapping

- **Typed structural builders (`lib/apprise/builders.ts`):** Gateway and reviewed-provider URLs are constructed structurally using `URL` and `URLSearchParams` from validated typed fields. Builders enforce a single effective recipient (including mandatory `device` on Pushover and `deviceId` on Pushbullet while rejecting `ALL_DEVICES`, and `tk_`-prefixed bearer tokens on `ntfys://ntfy.sh`), pin fixed HTTPS origins for every `reviewed_provider` scheme, and reject `cc`, `bcc`, `to`, `redirect`, `verify`, and provider retry query overrides.
- **Client transport (`lib/apprise/client.ts`):**
  - Health checks call `GET /status` (requiring JSON with `degraded === false`, `stateless_enabled === true`, and non-empty `status.details` entries all `"OK"`) and `GET /details` (requiring non-whitespace string `version` and array `schemas`) with `Accept: application/json` (`APPRISE_API_ONLY=yes` returns `421` without `Accept: application/json`).
  - Deliveries call single-URL `POST /notify` with `Accept: application/json`, `X-Apprise-Log-Level: error`, `redirect: "error"`, a 64 KiB response read limit, and the shared `TransportContext` (10 concurrent requests, 30 s deadline). Accepted 2xx acknowledgements require the strict Apprise JSON envelope (`error === null` and `Array.isArray(details)`).
  - Sidecar authentication (`apprise_api_auth` / `APPRISE_API_AUTH`) is stored as `"username:password"` and encoded into an HTTP Basic `Authorization` header by the client.
- **Conservative Apprise API v2.2.0 outcome mapping:**

  | Situation                                                                                                                        | `AttemptOutcome`                                 | Fallback behavior       |
  | -------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ | ----------------------- |
  | Local pre-submission validation/build error, or Apprise API `401` / `403` rejecting server auth                                  | `{ status: "failed", reason: "rejected" }`       | Fallback allowed        |
  | Disabled, unconfigured, or opted out                                                                                             | `{ status: "skipped", reason: "unavailable" }`   | Never triggers fallback |
  | HTTP `200–299` with a valid JSON acknowledgement                                                                                 | `{ status: "accepted" }`                         | Stops fallback          |
  | Any other non-2xx (`400`, `406`, `408`, `413`, `414`, `424`, `429`, `431`, `5xx`), malformed ack, timeout, or interrupted stream | `{ status: "uncertain", reason: "unconfirmed" }` | Stops fallback          |

  Because provider-level failures (`400`, `424`, `5xx`) map conservatively to `uncertain`, a misconfigured gateway URL never triggers automatic fallback to another channel.

### 4. Telegram bot identity and private-chat enforcement

- **Immutable bot identity (`botId`):** Admin bot-token setup calls Telegram `getMe` and persists the numeric `telegram_bot_id` alongside `telegram_bot_username`.
  - Rotating the token for the **same `botId`** revalidates credentials and **preserves** existing Telegram enrollments and bindings.
  - Replacing the token with one from a **different `botId`** transactionally **revokes** all Telegram enrollments and bindings (incrementing `generation`) and expires open Telegram verification challenges.
- **Private chats only:**
  - Reject negative group/channel IDs; accept only positive numeric user IDs matching `^[1-9]\d{4,19}$`.
  - Onboarding is stateless: the UI links to `t.me/<botUsername>` for `/start`, the user supplies their numeric Chat ID, and the server calls Telegram `getChat` requiring `chat.type === "private"` before delivering an 8-digit expiring challenge bound to `(chatId, botId)`.
  - Before delivering sensitive payloads (`connection_verification`, `confirmation`, and later `login`), the Telegram sender rechecks `getChat` (`chat.type === "private"`).

### 5. Event contacts (`RsvpContact`) and pending `NotificationConnection` lifecycle

- **`RsvpContact` additive dual-write and cutover:**
  - Phase 3 (`#994`) adds `RsvpContact(id, rsvpId, eventId, channel, destination, createdAt)` with composite FK `(rsvpId, eventId) REFERENCES "RSVP"(id, eventId) ON DELETE CASCADE`, `@@unique([rsvpId, channel])`, and non-unique `@@index([eventId, channel, destination])`, backfilled from `RSVP.guestEmail` (`email`, lower-cased and trimmed) and `RSVP.guestPhone` (`sms`, normalized) and kept synchronized in the same transaction.
  - Phase 4 (`#995`) switches all readers and writers to `RsvpContact` as the authoritative event-contact store (while mirroring `email`/`sms` back to `RSVP.guestEmail`/`guestPhone`; those mirrors are intentionally retained in v3.0.0 alongside `RsvpContact` compatibility reads), serializes multi-contact writes in lexicographic lock order (`invitation:${eventId}:${channel}:${normalizedDestination}`), surfaces duplicate `(eventId, channel, destination)` rows as conflicts, and never lets proof on one channel (`sms`, `signal`, `whatsapp`) authorize another.
- **Pending `NotificationConnection` lifecycle (single secret location):**
  - Personal Apprise URLs and destination secrets live **only** on `NotificationConnection` (never duplicated on `NotificationChallenge`, which references `pendingConnectionId` with `onDelete: Cascade`).
  - Enrollment enforces at most 3 `PENDING` and 5 `ACTIVE` personal Apprise connections transactionally under `pg_advisory_xact_lock`, starts new connections with `selected: false`, enforces `CHECK (("status" = 'PENDING') = ("verifiedAt" IS NULL))`, and requires revoking referencing `NotificationBinding` rows in the same transaction before deleting a personal Apprise connection.
  - For `apprise`, a `NotificationBinding` with `connectionId === null` is never usable.

### 6. Secrets at rest and redaction

- `apprise_api_auth` (`username:password`), `telegram_bot_token`, Phase 4 gateway credentials/URLs, and personal Apprise URLs on `NotificationConnection` are AES-256-GCM v2 encrypted via `lib/crypto.ts` (`v2:...`).
- Track A registers `apprise_api_auth` and `telegram_bot_token` in `CONFIG_SECRET_KEYS` (`lib/config-secret-migration.ts`) in Phase 2 (`#993`); Phase 4 (`#995`) registers its gateway keys.
- All encrypted secrets and provider URLs/tokens are redacted from:
  - application logs (`logSafe`, `X-Apprise-Log-Level: error`),
  - `DeliveryDiagnostic` rows (`lib/delivery-diagnostics.ts`, closed Zod allowlists only, generalized to non-email channels in `#994`),
  - self-service export (`lib/account-export.ts`, exposing only provider, label and delivery health for personal push), and
  - `scripts/migrate-config-secrets.ts --check` output.

### 7. PostgreSQL migration transaction and enum rules

- `ALTER TYPE … ADD VALUE` always executes in its own standalone migration file and is never referenced in the same migration file where it is added.
- Any multi-statement migration requiring atomic rollback on PostgreSQL wraps its SQL body in explicit `BEGIN; … COMMIT;` (Prisma Migrate executes migration files in autocommit mode). Where a destructive migration raises invariant exceptions before `DROP`, wrap backfill + checks + drops inside one single-statement atomic `DO $$ … END $$;` block so PostgreSQL rolls back atomically on failure and returns the connection cleanly to idle for Prisma to record `_prisma_migrations.logs`.
- `prisma migrate diff --from-migrations prisma/postgres-migrations --to-schema prisma/schema.prisma --exit-code` and explicit SQL checks for partial unique indexes and `CHECK` constraints guard schema parity.

### 8. Upgrade floor and pre-migration readiness guard (`#997`)

**Amendment #1056.** This supersedes the earlier decision to accept intermediate `main` databases in Outcome 6. The published line ends at v2.2.1. Release publication pushes the official images, while container QC uses `push: false`. No v3 release or prerelease shipped the 13 development migrations. Even a rolled-back attempt can leave incompatible objects. Reject those names before the unknown-history check and require a matching build or a verified restore. Never mark the consolidated upgrade applied on their behalf.

`20261206120001_v3_0_0_upgrade` is immutable at merge. Append new migrations even before release. Its single PostgreSQL DO statement lets Prisma record the original error and rolls back all changes. The RSVP mirror and contact rows are created under one lock. There is no intervening dual-write deployment. Released inputs have neither selected Apprise endpoints nor custom selection mode or Telegram configuration to transfer.

The direct `v3.0.0` upgrade floor is **`v2.2.1`** (`v1.5.0 → v2.2.1 → v3.0.0` two-step). Before `prisma migrate deploy`, `scripts/check-v3-readiness.cjs` runs strictly read-only (no DB writes, no outbound network calls) using migration history and schema inventory (never `config_encryption_version`):

| #   | Database state                                                                                                                             | Result                                                                                                                                                                                                                                   |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | `_prisma_migrations` absent or empty (fresh database)                                                                                      | **PASS**                                                                                                                                                                                                                                 |
| 2   | Any intermediate build record, any row with `finished_at IS NULL AND rolled_back_at IS NULL`, or a finished migration unknown to the image | **FAIL CLOSED** (exit 1, DB untouched). Finished rows for the five June 2026 migrations squashed into `20260623000000_init` (`LEGACY_SQUASHED_MIGRATIONS`) count as known                                                                |
| 3   | `V3_MARKER_MIGRATION` finished (already on v3 line)                                                                                        | **PASS**                                                                                                                                                                                                                                 |
| 4   | `V3_REQUIRED_FLOOR_MIGRATION` not finished and `V2_FIRST_MIGRATION` not finished (`v1.5.x` or older)                                       | **FAIL CLOSED** (`v1.5.0 → v2.2.1 → v3.0.0` instructions)                                                                                                                                                                                |
| 5   | `V3_REQUIRED_FLOOR_MIGRATION` not finished (`v2.0.x`, `v2.1.x`, `v2.2.0`)                                                                  | **FAIL CLOSED** (`v2.2.1` upgrade instructions)                                                                                                                                                                                          |
| 6   | Floor finished, consolidated upgrade pending (`v2.2.1`)                                                                                    | **Operator readiness check** (pass if no real `ADMIN` exists, or if at least one, including any scheduled for deletion, has a configured non-retired login route using DB-over-env precedence, excluding retired Worker & direct Twilio) |

- **Escape hatch (`RSVP_V3_ACCEPT_NO_ADMIN_ROUTE=1`):** Logs a prominent `WARN` banner and passes **Outcome 6's admin-route check only** (for offline DR/staging restores with delivery env vars stripped). It **never** bypasses Outcomes 2, 4, or 5.

### 9. Phase 6 transport retirement, cleanup, and Phase 7 rehearsal handoff (`#997`, `#998`)

- **Retired transports removed:** Cloudflare Email Worker (`worker/`, `lib/worker-email.ts`, inbound Worker forwarding) and direct Twilio REST/webhook (`app/api/webhooks/twilio`, `api.twilio.com` runtime sends, inbound SMS `YES`/`NO`/`MAYBE` replies) are removed. Shared effective provider selection and admin eligibility live in pure side-effect-free `lib/delivery-policy.cjs`, imported by both Next.js runtime services (`lib/delivery-config.ts`, `lib/delivery-routes.ts`, `lib/email.ts`, `lib/sms.ts`, `lib/apprise/gateways.ts`, `lib/config.ts`, `lib/login-controls.ts`) and standalone `scripts/check-v3-readiness.cjs`.
- **No silent promotion / no console auth fallback:** Retired selections never fall through to dormant `SMTP_HOST`, dormant `APPRISE_SMS_URL`, or development console logging. Headless replacements require explicit `EMAIL_PROVIDER=smtp|cloudflare_api|apprise` or `SMS_PROVIDER=apprise`.
- **Two-step admin cleanup:** Administrators clear remaining retired DB keys only after passing a direct, non-fallback test send on the surviving channel provider (`testLegacyReplacementAction` -> 15-minute session/revision/key-state-bound `AuthTransaction` -> `clearLegacyNotificationConfigAction` under `lockLoginConfig` + `applyAuthChange`). Environment variables are reported read-only and removed by the operator.
- **Phase 7 (`#998`) completion and rehearsal handoff:** Phase 7 adds unified `Event.hostAlertsEnabled`, verifies canonical organizers (`organizer:<eventId>:<userId>` `legacyChannels` across all 4 `(hostAlertEmail, hostAlertSms)` combinations), canonical `profile:<id>` rows (failing closed on noncanonical settings rows before dropping legacy columns), and one `NotificationSchedule` row per enabled legacy reminder slot inside one atomic `DO $$ … END $$;` migration (`20261206120001_v3_0_0_upgrade`). Historical `SentReminder` markers set `consumedAt` only on missing slots that it backfills. Existing schedules keep their state, so reminders rearmed after a postponement still send. These steps run before dropping `EventReminderSettings`, `SentReminder`, `Event.hostAlertEmail`, `Event.hostAlertSms`, `User.emailNotifications`, `User.smsNotifications`, `User.notificationChannel`, and `enum NotificationChannel` (`RSVP.guestEmail`/`guestPhone` remain as intentional mirrors). Existing hosts and co-hosts present at upgrade retain their exact backfilled `legacyChannels`, whereas organizers added _after_ v3.0.0 without personal organizer rows default to email-only unproved account contact eligibility (`["email"]`) whenever `Event.hostAlertsEnabled` is true (`organizerEligibility`). Phase 7 also tightens `lib/backup.ts` dump creation to mode `0600` with UUID-suffixed names, adds route-equivalence and failing-invariant rollback integration tests, and adds Phase 7 schema assertions plus the failed-invariant rollback probe (`P7`) to `scripts/upgrade-rehearsal.sh`.

## Consequences

- Channel capability, message-kind, payload-field, normalization, and masking rules live in one audited registry (`lib/notifications/channels.ts`) rather than drifting across adapters, UI forms, and docs.
- Phase 1 (`#992`) wraps only the existing `email` and `sms` channels with no runtime behavior or schema change; Phases 2–7 (#993–#998) implement the Apprise sidecar, Telegram, `RsvpContact` cutover, service-qualified login, and legacy Worker/Twilio retirement under these boundaries.

## Phase 4 implemented boundaries (#995)

The earlier matrix describes the release target. The following restrictions apply to this phase.

- The public form can prove Signal separately. Signal and Telegram require verified event destinations for recurring guest delivery. Neither is offered for first invitations. Separate login proof is required for each service.
- WhatsApp is limited to a localized administrator test. The gateway discards arbitrary caller content and rejects all other categories.
- Apprise SMS uses Twilio or MessageBird with one E.164 recipient. Reply instructions belong only to direct Twilio. Apprise Email submits one address at a time, renders React Email HTML and makes linked URLs visible in the generated text alternative. Only a definitive rejection permits SMTP fallback after a fresh eligibility check.
- Hosts use the six structured providers. Administrators can also enable single-target HTTPS Bark and self-hosted ntfy, including private origins. The server rejects extra recipients, query options and general-purpose custom URLs. Every endpoint starts unselected. Three pending and five active endpoints are allowed per account. Profile selection applies unless an event chooses CUSTOM, including an empty selection.
- Role, membership, event state, privacy, current provider permission, server association, generation and selection are checked after queue admission. A removed endpoint's bindings must be revoked before its foreign keys can be cleared. The dashboard link is the only navigation target in personal alerts. Only published, password-free public or unlisted events include the title, status and counts.
- Deploy both migrations in order and coordinate the application cutover. Keep legacy mirrors until #998. Validate PostgreSQL predicates and checks in addition to the Prisma migration diff. No direct provider retirement or upgrade readiness enforcement occurs here.

## Phase 5 amendment

[ADR 0009](0009-sign-in-methods.md) supersedes the original login assumptions in #996. Signal and private Telegram use six-digit codes only. Private Pushover, Pushbullet, personal Telegram and administrator Bark may deliver codes after identification. Shared webhooks, topics and arbitrary URLs cannot. Phase 5C (#1018) targets every notification category on reviewed providers with private content restricted by recipient tier. Existing guest routing and notification categories remain in force.

## Phase 5C amendment (#1018)

1. **Registry expansion (`lib/notifications/channels.ts`):**
   - `CHANNELS` now registers `["email", "sms", "telegram", "signal", "whatsapp", "apprise"]`, while `VERIFIABLE_CHANNELS` remains `["email", "sms", "telegram", "signal"]` for independent 8-digit destination proof.
   - `LOGIN_SERVICES` explicitly excludes `whatsapp` and generic `apprise`; private personal sign-in remains restricted to `pushover`, `pushbullet`, `personal_telegram`, and (admin-only) `barks`.
2. **All-role personal providers and guest routing:**
   - Reviewed fixed-origin providers (`discord`, `pushover`, `ntfy` over `ntfys://ntfy.sh`, `slack`, `pushbullet`, `telegram`) are available to all non-system account roles (`ADMIN`, `HOST`, `GUEST`). Self-hosted/custom-origin providers (`barks`, `ntfys`) remain strictly `ADMIN`-only.
   - `GUEST` accounts inherit private-tier personal sign-in eligibility for enabled reviewed private providers (`pushover`, `pushbullet`, `personal_telegram`) through the Phase 5/5B registry and `AccountLoginIdentity` lifecycle.
   - Personal Apprise (`apprise`) routes through the unified category table (`updates`, `reminders`, `confirmations`, `host_alerts`) for signed-in users on Profile, signed-in owners on linked guest RSVPs (`settingsId = "rsvp:" + rsvpId` for `INHERIT`/`CUSTOM` endpoint selection), and organizers. Unauthenticated edit-token viewers never see or modify account personal endpoints, and unanswered-invitation nudges remain restricted to invited contacts.
   - Forward migration adds `User.whatsappNumber` and preserves `host_alerts` in `NotificationCategoryPreference` for existing Phase 4/5B organizers with selected or custom-bound personal Apprise endpoints.
3. **Registry-driven recipient-tier payload privacy:**
   - `APPRISE_TIER_PAYLOAD_FIELDS` defines per-operation allowlists for `private` (`pushover`, `pushbullet`, `telegram`, `barks`) vs. `shared` (`discord`, `slack`, `ntfy`, `ntfys`, `custom`) endpoints, defaulting unknown providers to `shared`.
   - `private` endpoints receive the full payload authorized for that operation (including `private_rsvp_link`, `manage_notifications_link`, `update_body`, `guest_name`, `guest_note`, and `event_slug`).
   - `shared` endpoints receive only strict minimal notices (`dashboard_link`, plus `event_title` and host-alert `rsvp_status_counts` solely when `isEventTitlePublic()` and `passwordHash === null`). Immediately prior to Apprise submission, `assertSharedPayloadSafe()` inspects the rendered text for any leaked token, edit/manage URL, `event_slug`, `guest_name`, `guest_note`, `update_body`, or non-public title/counts and fails closed (`skipped`) on violation.
4. **WhatsApp utility-template delivery (`lib/apprise/whatsapp.ts`):**
   - Business-initiated WhatsApp messages outside Meta's 24-hour customer-service window require approved Meta utility templates and incur per-template charges. `whatsapp` supports `invitation`, `confirmation`, `approval`, `updates`, `reminders`, and `host_alerts` via single-recipient `whatsapp://{template}:{token}@{from_phone_id}/{to}?lang={lang}&:1=...` URLs built in `lib/apprise/builders.ts`.
   - Canonical positional template variables (`{{1}}`..`{{3}}`, sanitized for Meta whitespace/length rules, with zero URLs, slugs, tokens, or OTP codes):
     - `invitation`, `confirmation`, `approval`: `{{1}}` `guest_name`, `{{2}}` `event_title`, `{{3}}` `next_step_hint`
     - `updates`: `{{1}}` `event_title`, `{{2}}` `update_body`, `{{3}}` `next_step_hint`
     - `reminders`: `{{1}}` `event_title`, `{{2}}` `next_step_hint`
     - `host_alerts`: `{{1}}` `event_title`, `{{2}}` `rsvp_status_counts`, `{{3}}` `next_step_hint`
   - `login`, `rsvp_proof`, and `connection_verification` remain unsupported on WhatsApp. Guests and organizers opt in explicitly on authenticated Profile (`User.whatsappNumber`) or authorized RSVP Notifications (`RsvpContact(channel = "whatsapp")`) without mirroring to `User.phone` or `RSVP.guestPhone` and without granting proof or sign-in authority (Profile availability includes `host_alerts` so hosts can enroll even when guest templates are blank). Host invitations support explicit `WHATSAPP` selection isolated from `User.phone`/`RSVP.guestPhone` on non-private or password-protected events; passwordless `PRIVATE` events disable WhatsApp invitations in UI, preview, and server transactions because templates omit private access links.

## 2026-12-19 · v3.1 hardening amendment

The current app accepts no generic webhook destinations, including for administrators. The pinned sidecar runs in strict mode with restricted Host headers, no default recipients, locked configuration, administration disabled and internal attachment filtering. An empty plugin path resolves to the working directory, so use a nonexistent path on a read-only root. Run without capabilities as UID 1000 with temporary storage only. One gevent worker handled concurrent requests in isolation. A 60-second worker watchdog exceeds the app deadline without promising individual cancellation. See [operator settings](../../admin/configuration.md).

## 2026-12-19 · Personal provider registry

The client-safe CommonJS provider registry owns personal service metadata and eligibility shared by the UI, delivery, sign-in and pre-migration checks. Structural URL construction remains in TypeScript.

## 2026-12-19 · Personal titles and delivery formats

Titles share the body projection and privacy guard. Neutralize Discord and Slack mentions before the final check. Keep personal bodies plain text. Omit extra titles on site Telegram, Signal, SMS and WhatsApp. Email retains its subject.

Reject arbitrary URLs, shared configuration tags, streaming results, sidecar reminders and configurable client deadlines. Keep the single-recipient stateless model. Defer rich formatting until escaping is proven and per-user priority or sound until required. WhatsApp authentication awaits button support. Attachments require tested multipart-only submission with URL downloads blocked, one private attachment of at most 1 MB, provider verification and bounded responses.

### System alerts amendment

The system_alerts operation permits email and both personal tiers to receive only kind, time, localized summary and admin link. Apprise degradation requires an independent mail route. No registration, guest data or raw error details are included.

### Approved origins amendment

[ADR 0012](0012-admin-approved-notification-origins.md) extends personal notification enrollment. Gotify and Prowl are private. Mattermost and Google Chat are shared. Existing sign-in service IDs remain unchanged. Vonage and Telnyx join the validated SMS routes for both delivery and sign-in readiness.
