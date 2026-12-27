READY AFTER FIXES — `93bea1db3c5c47ca2771f67db49411957aec0251`

> **Review method note:** This remote Linux VM has outbound network access only to GitHub (`github.com` / `api.github.com`); npm, Node downloads, Docker Hub, and GHCR are unreachable, and no `node_modules` or container cache is present. Every finding below was **Traced** end-to-end in code at `93bea1db3c5c47ca2771f67db49411957aec0251` and checked against GitHub Actions runs on that SHA. Unexecuted live checks are listed under **Gaps**.

## Findings

| # | Problem | Who is affected | Likelihood | Reproduced / Traced | Blocks release |
| - | ------- | --------------- | ---------- | ------------------- | -------------- |
| 1 | Unapproved guests on a private event with approval required and guest invites enabled can invite strangers and send them working private-event access links. | Hosts and guests of private events using both host approval and guest invites | Medium | Traced | **Yes** |
| 2 | `inviteFriendAsGuest` and `updateRSVP` still pass unvalidated non-string `editToken` values straight to Prisma `findUnique`, throwing an unhandled error instead of returning a clean failure (missed by `#1078`). | Any site receiving malformed Server Action payloads | Low | Traced | No |
| 3 | Four screens and exports crash if a referenced event or questionnaire field is deleted between Prisma's two queries (same pattern fixed in `getAdminEvents`). | Guests viewing `/dashboard`, users exporting data at `/api/account/export`, hosts viewing `/e/[slug]/guests` | Low | Traced | No |
| 4 | Two administrators deleting each other (or deleting while demoting) can leave zero active administrators (companion to known F-33). | Multi-admin sites | Very low | Traced | No |
| 5 | Concurrent `approveRsvp` and `declineRsvp` calls can send contradictory approval/decline notifications and delete the approved RSVP. | Events with multiple hosts/co-hosts moderating pending RSVPs | Low | Traced | No |
| 6 | `sendBlast` uses `skip` offset pagination across 500-guest batches, which can skip or double-send to a guest if RSVPs change mid-blast. | Events with >500 recipients while guests are actively RSVPing | Low | Traced | No |
| 7 | Phone-only hosts and administrators get a broken "Send test email" because `session.email` stores their phone number when they have no email address. | Phone-only hosts and administrators | Low | Traced | No |
| 8 | An administrator whose account is scheduled for deletion still passes `assertAdmin()` on read pages, inconsistent with `lockAndRecheckAdmin` and the revocation alert sent when deletion was scheduled. | Admins who scheduled account deletion and kept an open session | Very low | Traced | No |
| 9 | Legacy reminder `consumedAt` backfill in the v3 upgrade SQL compares `TIMESTAMP(3)` directly against `TIMESTAMPTZ` `CURRENT_TIMESTAMP` without `AT TIME ZONE 'UTC'`, skewing reminders on non-UTC Postgres sessions. | Upgraded sites running PostgreSQL with a non-UTC session `TimeZone` and legacy reminder settings | Low | Traced | No |
| 10 | Apprise gateway sends omit the `detail` callback, so `424`/`429`/`503`/timeout/malformed-ack failures are logged generically as `"unconfirmed"` in delivery diagnostics. | Administrators troubleshooting SMS or Apprise email delivery failures | Medium | Traced | No |
| 11 | `getChannelConfig().signal` reports Signal as enabled whenever `apprise_signal_url` is set, even if `apprise_api_url` is missing or changed, unlike the Signal adapter. | Sites with a saved Signal target and a missing or changed Apprise server URL | Low | Traced | No |
| 12 | Minor doc/comment leftovers: `.github/release-notes/v3.0.0.md` line 80 omits `-f docker-compose.release.yml` on `docker compose exec app sh`; `POSTGRES_PASSWORD` is absent from `docs/admin/configuration.md`; two SEC comments still mention "Twilio". | Administrators following the release notes shell-recovery example or reading configuration docs | Low | Traced | No |

---

## Blocker Details

### Blocker 1 — Unapproved guests can invite strangers to private events and bypass host approval

- **Files and lines:**
  - `app/actions/event/invites.ts:364-374` (`inviteFriendAsGuest`)
  - `components/event/EventPage.tsx:186-197` (`EventPage` renders `<GuestInviteFriendCard>` without checking `guestRsvp?.approved`)
  - Downstream private-gate behavior: `lib/eventAccess.ts:110-116` (`resolveEventAccess` grants full private-event access to any valid `editToken`, even when `approved: false`)
- **How to reproduce:**
  1. Create a published event with `visibility = "PRIVATE"`, `approvalRequired = true`, and `guestsCanInvite = true` (plus a location address or virtual URL).
  2. Have Guest A submit an RSVP (`status = "GOING"`) — either via a host invite (`lib/rsvp-service.ts:481`) or via the event password (`lib/rsvp-service.ts:371`). Guest A's RSVP is saved with `approved: false`.
  3. Before the host approves Guest A, open the event page as Guest A: `<GuestInviteFriendCard>` is rendered immediately (`EventPage.tsx:186-197`), and calling `inviteFriendAsGuest(eventId, guestA.editToken, "stranger@example.com")` succeeds (`invites.ts:364-387` checks only `eventId` and `status`, never `invitingRsvp.approved`).
  4. The app creates an `RSVP` row for `stranger@example.com` with a fresh `editToken` and emails/texts the private event details (including `locationAddress` and `virtualUrl`) plus `/e/<slug>/rsvp?token=<newToken>`.
  5. Opening `/e/<slug>?token=<newToken>` passes `resolveEventAccess` (`hasValidToken: true`), exposing the full private event. The stranger can then RSVP `GOING` (`approved: false`) and invite up to 20 more people per day in a chain.
- **Smallest fix:**
  1. In `app/actions/event/invites.ts:364-374`, validate `typeof editToken === "string" && editToken` before querying Prisma (returning `invalidGuestToken` if not), and reject when `!invitingRsvp.approved` (returning `forbidden` or an approval-required message, matching `findApprovedGuestByToken` in `app/actions/event/shared.ts:48-54`).
  2. In `components/event/EventPage.tsx:186-197`, add `guestRsvp?.approved === true` to the render condition for `<GuestInviteFriendCard>`.
- **Regression test needed:**
  - Add an integration test in `tests/regression/` creating a `PRIVATE` + `approvalRequired: true` + `guestsCanInvite: true` event and asserting that `inviteFriendAsGuest` rejects an unapproved `GOING` and `MAYBE` guest (zero new `RSVP` rows created, zero emails/SMS sent), then succeeds after the host approves that guest.

---

## Non-Blockers (`v3.1.0`)

- **#2** `app/actions/event/invites.ts:364-367` (`inviteFriendAsGuest`) and `lib/rsvp-service.ts:443` (`updateGuestRsvp`, via `app/actions/event/rsvp.ts:188`): add `if (typeof editToken !== "string" || !editToken)` before `findUnique` and extend `tests/regression/v3-guest-token-type.integration.ts` *(trivial to fold into the Blocker 1 PR to complete `#1078`'s Blocker 1 fix)*.
- **#3** `app/actions/event/dashboard.ts:111-125,57` (`/dashboard` Invited Events), `app/actions/event/dashboard.ts:155-189` (`/dashboard` Activity Feed), `lib/account-export.ts:57-305` (`/profile` → `GET /api/account/export`), and `app/e/[slug]/guests/page.tsx:44-66` + `lib/guestList.ts:346-350` (`/e/[slug]/guests`): guard or filter null required relations after Prisma's second-query hydration when an event or `RsvpField` is hard-deleted concurrently.
- **#4** `app/actions/admin/users.ts:86-129,211-226` and `lib/account-deletion.ts:7-163`: take a shared admin-role advisory lock and recheck both caller admin status and remaining active admin count before scheduling/executing admin deletion or role demotion.
- **#5** `app/actions/event/rsvp.ts:442-458`: serialize `approveRsvp` and `declineRsvp` per RSVP (or require `approved: false` inside a transaction) and send decline notifications only after the delete commits.
- **#6** `app/actions/event/blasts.ts:76-87`: switch 500-row blast batching from `skip` offset pagination to `id` cursor pagination so concurrent RSVP changes cannot skip or duplicate recipients.
- **#7** `app/actions/event/emails.ts:177,188`, `app/actions/admin/delivery.ts:87,140`, and `app/actions/admin/emailTemplates.ts:161,188`: look up the current user's verified email address (or reject clearly when the account has no email) instead of sending test emails to `session.email` (`lib/session.ts:58` falls back to phone).
- **#8** `lib/auth-guards.ts:4-10` and `lib/session.ts:53`: check `deletionScheduledAt === null` in `assertAdmin()` (and emit `alertAdminRole("grant")` in `cancelUserDeletion` at `lib/account-deletion.ts:55`) so read-only admin checks match mutation locks and admin-role alerts.
- **#9** `prisma/postgres-migrations/20261206120001_v3_0_0_upgrade/migration.sql:526`: note for documentation/v3.1.0 only (migration is pinned and immutable once released); non-UTC PostgreSQL session time zones shift the legacy `EventReminderSettings` `consumedAt` cutoff because `e."startAt"` is `TIMESTAMP(3)` while `CURRENT_TIMESTAMP` is `TIMESTAMPTZ`.
- **#10** `lib/apprise/gateways.ts:141-145` and `lib/notifications/apprise-adapter.ts:244-251`: pass a `detail` callback to `sendAppriseNotificationWithSignal` so `DeliveryDiagnostic` records `424`/`429`/`503`/`timeout`/`malformed_ack` instead of generic `"unconfirmed"`.
- **#11** `lib/config.ts:32`: require an effective `apprise_api_url` binding in `getChannelConfig().signal` so UI availability matches `createSignalNotificationAdapter()` (`lib/notifications/apprise-adapter.ts:266`).
- **#12** `.github/release-notes/v3.0.0.md:80` (use `docker compose -f docker-compose.release.yml exec app sh`, easy 1-line fix in the Blocker 1 PR), `docs/admin/configuration.md` (add `POSTGRES_PASSWORD` to the reference table), and `app/actions/event/invites.ts:350,352` / `app/actions/event/rsvp.ts:131` (update stale "Twilio" SEC comment wording).

---

## Proposed PR for Blockers

One small PR targeting `main` before tagging `v3.0.0`:
1. Fix **Blocker 1** in `app/actions/event/invites.ts:364-374` (require `typeof editToken === "string" && editToken` and `invitingRsvp.approved === true`) and `components/event/EventPage.tsx:186-197` (hide `<GuestInviteFriendCard>` unless `guestRsvp?.approved === true`), with a regression test under `tests/regression/` and entry in `tests/regression/README.md`.
2. Optional 2-line piggyback while touching the same code: add the `typeof editToken === "string" && editToken` guard in `lib/rsvp-service.ts:443` (`#2`, extending `tests/regression/v3-guest-token-type.integration.ts`) and add `-f docker-compose.release.yml` to `.github/release-notes/v3.0.0.md:80` (`#12`).
3. After merging, rerun `scripts/preflight.sh` (or CI) AND trigger a manual `Container QC` workflow dispatch on the new SHA so `Rehearse upgrade and rollback` (`scripts/upgrade-rehearsal.sh --from v2.2.1`) and Trivy `gate` mode both pass on `amd64` and `arm64`.

---

## Checks Run and Results

### Baseline & GitHub CI on `93bea1db3c5c47ca2771f67db49411957aec0251`
- Confirmed `main` = `origin/main` = `93bea1db3c5c47ca2771f67db49411957aec0251` (PR `#1078`, 82 files changed over `d4c55c81`). Working tree clean.
- `CI` run `51312071597` on `93bea1db`: **PASSED** (36/36 steps: formatting, prod audit, Prisma generate/migrate, migration parity, strict lint, unit + coverage, integration, component, build, type-check, first-run setup without demo fixtures, E2E, Turnstile CSP).
- `CodeQL` runs `51312073313` & `51968658203`: **PASSED**.
- PR `#1078` `Container QC` run `51309752619`: **PASSED** on `amd64` and `arm64` (Compose validation, image build, Trivy `--report-only`, `scripts/container-smoke.sh`, Apprise sidecar smoke). **`Rehearse upgrade and rollback` was SKIPPED** (runs only on `workflow_dispatch` or `release`).

### The Eight Checks (Static / Code-Trace Results)
1. **Upgrade from `v2.2.1`:** Traced `migration.sql`, `v3-migrations.cjs`, `check-v3-readiness.cjs`, `check-login-identities.cjs`, `migrate-db.js`, `pre-migration-backups.cjs`, `docker-entrypoint.sh`, `recovery-server.tsx`, `migrate-config-secrets.ts`, `upgrade-rehearsal.sh`, its `v2.2.1` scenario/fixtures, and `docs/admin/upgrading.md`. Confirmed 0 diff in `scripts/upgrade-rehearsal*` since `#1072` (blocking check count stays 76). Found `#9` (non-UTC Postgres `TimeZone` skew on legacy reminder `consumedAt` backfill). Recovery states (`running`, `complete`, `absent`, `unclear`), lock wait, private snapshot permissions, and restore steps match `upgrading.md`.
2. **Sign-in, sessions, recovery, and action/API authorization:** Audited all sign-in methods, lockout protection, saved recovery codes, recovery server, all `"use server"` modules, and all 6 API routes. Found `#1` (blocker: unapproved guest invite), `#2` (missed `editToken` string validation on 2 actions), `#7` (phone-only test email), `#8` (pending-deletion admin `assertAdmin()`).
3. **Messages arrive once:** Traced `lib/notifications/*`, `lib/reminders.ts`, `lib/delivery-diagnostics.ts`, `lib/email.ts`, `lib/sms.ts`, `lib/apprise/*`, and `lib/config.ts`. Reminder idempotency, provider override precedence, and `resolveEmailTheme()` usage checked out. Found `#10` (dropped Apprise gateway diagnostic details) and `#11` (`getChannelConfig().signal` ignores Apprise server URL).
4. **Guest and host flows:** Audited `/e/[slug]`, `/e/[slug]/rsvp`, `/e/[slug]/guests`, CSV/ICS exports, `lib/guestList.ts`, `lib/public-name.ts`, `lib/rsvp-service.ts`, `lib/eventAccess.ts`, and `#1078` name-masking changes. Confirmed guests cannot read other guests' contacts or edit tokens, and `#1078` masked unnamed hosts/co-hosts/commenters cleanly. Confirmed `#1` and `#2`.
5. **Concurrent mutation races:** Scanned all Prisma queries across `app/` and `lib/` that load required relations, plus paired admin/host actions. Found `#3` (4 screens/exports vulnerable to the same second-query null-relation crash fixed in `getAdminEvents`), `#4` (mutual admin deletion / delete+demote), `#5` (concurrent `approveRsvp` + `declineRsvp`), and `#6` (offset-paginated `sendBlast`).
6. **Leftovers and setting parity:** Full-repo `rg` scans for WhatsApp, OIDC/OpenID/FederatedIdentity, Cloudflare Worker, direct Twilio, and Redis, plus env-var and `SystemConfig` parity checks across code, `.env.example`, `docker-compose.release.yml`, and `docs/admin/*.md`. All remaining references are legitimate upgrade/cleanup/retirement/test code except minor doc/comment items in `#12`.
7. **Screens, design language, a11y, and 4 locales:** Audited all 31 UI `.tsx` files changed since `97a97eca` against `docs/engineering/design-language.md`. Verified all 2,431 keys in `messages/{en-US,de-DE,es-ES,nl-NL}.json` match with 0 missing/extra keys, valid ICU syntax, 0 missing static translation keys in code, and 0 stale OIDC/WhatsApp/Twilio/Worker strings in `docs/locales/`. No new defects found in static review.
8. **What we ship:** Audited `.github/release-notes/v3.0.0.md`, `docs/admin/upgrading.md`, `Dockerfile`, `scripts/container-smoke.sh`, `scripts/container-smoke.cjs`, `.github/workflows/container-qc.yml`, `.github/workflows/release.yml`, and post-audit regression tests (`v3-release-docs.test.ts`, `v3-upgrade-guide.test.ts`, `v3-guest-token-type.integration.ts`). All file links, heading anchors, and tested UI labels match `main`. Found `#12` (missing `-f docker-compose.release.yml` at `v3.0.0.md:80`) and confirmed the `Container QC` PR skip of `upgrade-rehearsal.sh`.

---

## Gaps (Not Executed Live in This VM)

Because this remote VM has no npm/Docker registry access, no preinstalled `node_modules`, and Node `22.23.5` (project requires `26.14.0`):
- **Preflight locally:** Could not run `scripts/preflight.sh` locally (relied on passing GitHub `CI` run `51312071597` on `93bea1db`).
- **Live upgrade rehearsal & failure injection (Check 1):** Could not run `scripts/upgrade-rehearsal.sh --from v2.2.1`, custom unexercised fixtures (deleted/suspended users, events without a theme, half-finished settings), mid-upgrade kill / held lock / full backup folder / two-container startup tests, or manual snapshot restore from `docs/admin/upgrading.md`. **PR `#1078` Container QC also skipped the upgrade rehearsal**, so `93bea1db` has not yet run `upgrade-rehearsal.sh` in CI either.
- **Live runtime auth, delivery, guest-flow, and concurrency tests (Checks 2–5):** Executed by code trace only, not against a live Postgres + Next.js + Apprise container.
- **Live browser UI / visual / keyboard walkthrough (Check 7):** Could not render changed screens in Chromium at `375 px` and desktop across all 4 locales and 3 themes (dark, soft, bold) to catch visual clipping, overflow, focus loss, or off-screen errors.
- **Local production image build, `container-smoke.sh`, and safeguard mutation testing (Check 8):** Could not build the Docker image locally, follow fresh + upgraded public-doc installs end-to-end, or remove safeguards in a throwaway copy to prove tests fail (relied on PR `#1078` `Container QC` `51309752619` for build + `container-smoke.sh`).
- **Prior `d4c55c81` Antigravity notes:** Not present in this fresh VM; all checks were performed fresh against `93bea1db`.

---

## Not Proven

- None. (Every lead that could not be verified was disproven and dropped—for example, initial suspects around non-`"use server"` helpers, double `country_code` diagnostics, ICU plural syntax in `InvitationComposer.send`, and `checkins.ts` activity log exposure were all disproven in code.)

---

## After the QC

### Batch 2 Priority Impact
- **More important:**
  1. **Upgrade of a copy of your own site** — Most critical Batch 2 check because PR `#1078` skipped `upgrade-rehearsal.sh` in CI and this VM could not run the live upgrade, restore, or custom-data rehearsal. Also manually dispatch `Container QC` on `main` (or the post-fix SHA) before tagging.
  2. **Enabling Apprise in Dockhand & real SMS** — More important because live Apprise/SMS delivery was not exercised here and `#10` hides detailed gateway failure reasons (`424`/`429`/`503`/timeout) behind `"unconfirmed"` in diagnostics.
- **Unchanged / standard importance:**
  3. **Real SMTP send** — Code trace and `Container QC` config/secret migration passed; still verify STARTTLS/TLS enforcement on your real mail server.
  4. **Passkey on a real device** — Auth code and WebAuthn checks traced cleanly; still verify real-device ceremony over HTTPS.

### Issue `#1056` Status
- **Not finished.** Issue `#1056` (`Consolidate the v2.2.1 → v3.0.0 Prisma upgrade and re-baseline regression coverage`, open in the `v3.0.0` milestone) has two parts:
  - **PR 1** (single `v2.2.1 → v3.0.0` migration) is **complete** (`#1070` + `#1078`).
  - **PR 2** (re-baseline regression coverage and disposition mapping) is **not done** (`tests/regression/` now has **256** files, up from 232).
- PR 2 is test-suite organization, not a runtime release blocker. You can either split PR 2 into a `v3.1.0` issue and close `#1056`, or complete PR 2 before tagging `v3.0.0`.
