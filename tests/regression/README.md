# Regression Tests

## Safeguard coverage (v3.0.0 audit F-29, F-30)

Removing these safeguards used to leave every test passing. The cases run on PostgreSQL and live beside the suites that own the behavior.

- `tests/integration/actions/captcha-enforcement.test.ts` calls every server action that checks captcha, and the upload route, without a token and then with an accepted one. The first call must fail the captcha check and change no table, cookie or file. The second must succeed and save what it is meant to save. A new captcha check without a row fails the suite.
- `tests/integration/lib/reminder-reliability.test.ts` also checks that unapproved guests get no reminder or nudge, and that a run which outlives its job lease cannot send an occurrence twice.
- `tests/integration/actions/checkins.test.ts` covers first, repeated and conflicting check-in, undo, walk-ins, simultaneous walk-ins and access.
- `issue-986-backup-scheduler.test.ts` sometimes saw an eleventh failure because the Apprise probe loads its module on demand and failed against the fake database. The probe is now controlled and expected.
- `v3-scrypt-key-cache.test.ts` ran over 500 real derivations against a 30-second limit. The eviction case now uses a cheap stand-in derivation.

## F-02 · Malformed contacts during the v3 upgrade

v2.2.1 accepted loosely checked contacts, and one mistyped guest address stopped the whole upgrade.

- `issue-996-migration.integration.ts` (loaded by `tests/integration/auth/phase-five.test.ts`) runs one set of contacts through the application validator, readiness query, provisioning, row count and account trigger, and requires them to agree. The one known difference is an address wrapped in tabs or line breaks: the app would trim it, while the upgrade warns. It also covers administrators, later corrections and the printed commands.
- `issue-997-v3-readiness.integration.ts` covers the warning, the administrator block and private log output.
- `issue-998-phase7-rollback.integration.ts` refuses duplicates, including two malformed ones, with no v3 schema applied.

## #1059 · Reminder intervals over 8,760 hours

No v2.x release can hold such a value: its own `NotificationSchedule_hours_check` stops the v2.0.0 migration. The automatic cap was removed. `issue-998-phase7-rollback.integration.ts` proves that the upgrade stops with a named error and keeps the data if one appears.

## #1056 · v3 upgrade boundary

`issue-1056-migration-history.test.ts` pins the v2.2.1 files and consolidated upgrade. Once v3.0.0 is published, never change the upgrade digest. Append migrations instead. The #997 and #998 PostgreSQL suites exercise rejection, backup eligibility, identity failure and late rollback. The former #995 stale dual-write mirror and #1018 development-only Apprise backfill fixtures have no intervening deployment on this path. Contact normalization and runtime host routing remain covered.

- `admin-recovery.test.ts` and `admin-recovery.integration.ts` cover server and mailbox proof, expiry, replay, cross-origin submissions, delivery failure, address conflicts, role checks and stale configuration during administrator recovery.
- `admin-recovery-root-shell.test.ts` covers recovery commands run from a container manager's root terminal. The command never creates recovery storage, adopts the app user's identity from a root shell, and names the right account to any other user. Storage the app cannot use is reported as unavailable instead of "Code invalid or expired".
- `saved-recovery-codes.test.tsx` and `saved-recovery-codes.integration.ts` cover saved recovery codes (#1050). A lost confirmation response keeps the codes on screen and a retry settles it, unwritable storage never spends a code, and deleting a code's owner keeps the record that it was used.

## v3.0.0 regression baseline (#1056)

Every bug fix gets a regression case here. Add it to the suite that owns the behavior, include the root cause and issue, and record the case below. Keep separate assertions for different actors, failures and recovery paths. Verify the affected runner collects each case exactly once.

- **Unit and DOM** — Vitest discovers `*.test.ts` and `*.test.tsx` here. Use the existing DOM environment for rendered interactions.
- **PostgreSQL** — `npm run test:integration` collects wrappers under `tests/integration/`. Import each `*.integration.ts` module once. Keep #997, #998 and #1000 independently runnable for the v2.2.1 upgrade.
- **First installation** — `scripts/check-first-run-setup.sh` runs #877 separately with a migrations-only database.
- **History** — the [source inventory](../../docs/engineering/testing/v3-regression-sources.csv) records each original issue, cause, runner and rationale. The [case inventory](../../docs/engineering/testing/v3-regression-cases.csv) maps every original case to its disposition and replacement. Both capture `ae41abde` before either #1056 PR. Within-file ordinals distinguish repeated parameterized titles. PR 1 owns migration changes. PR 2 owns the consolidations and behavioral rewrites.

### What changed in the test suites

- SEC-31 combines the API and privacy tests. Anonymous, incorrect-token and unconfigured callers receive exact minimal bodies. Authorized responses distinguish healthy, pending and unreachable databases.
- BUG-03 opens and closes the real admin drawer. #847 checks PostgreSQL deadlines on allowed and blocked hits, while the unit matrix checks one query per hit.
- #340 and #566 share one ESLint instance. Generated workspace exclusions, Docker installation inputs and #851 CAPTCHA validation live beside the corresponding tool checks.
- The #1056 audit covers 237 original sources and 1,925 cases. PR 2 consolidates 13 regression cases and rewrites three. It retires none. The changed unit suites ran in a median 2.47 seconds versus 3.79 seconds over three two-worker runs. See the PRs for full validation and coverage results.

## #1035 · Canadian time zones

- `issue-1035-canadian-timezones.test.tsx` checks that the new-event timezone menu offers British Columbia, Alberta and Manitoba with each locale's own labels, and that their zones store 7 PM at one UTC offset in winter and summer while the US zones still fall back.

## #1017 · Passkeys and sign-in methods

- `issue-1017-auth.integration.ts` exercises anonymous workload limits, passkey cookies and origins, Telegram bot lifecycle and administrator session binding.

- `issue-1017-security-methods.integration.ts` covers session-bound identity checks, passkey management, sole-method protection, the one-time offer, export and deletion.
- `issue-1017-delivery-routes.test.ts` checks effective transport selection and presence-only route checks. The #1019 gateway cases exercise confirmation races, and the #996 login cases cover activation and switching delivery without carrying registration intent.

## #996 · Service-qualified sign-in

- `issue-1019-auth-controls.test.tsx` checks labels, theme focus styling and selection behavior on the sign-in, registration and contact forms in all four locales.
- `issue-1019-gateway.integration.ts` exercises selected and unused Apprise gateways, including provider changes after preview, lockout protection and pending proofs.

- `issue-996-migration.integration.ts` exercises the read-only collision check and migration in a disposable schema.

- `issue-996-login.integration.ts` runs through `tests/integration/auth/phase-five.test.ts`. It covers scanner prefetch, single consumption, notification isolation, long-window caps, session-bound recovery, alternate-only accounts, deletion, personal endpoint removal and generations, source-channel pauses, and protected RSVP claims with an ambiguity recheck. The first-run browser test also checks localized client guidance.
- `sec-48-initial-admin-login-only.test.ts` checks that a verified SMS login cannot bootstrap a matching email. `issue-1003-rsvp-cross-account-guard.integration.ts` checks recycled addresses after session-bound changes.
- `profile-notification-contact-change.test.ts` checks the matching connection and binding retirement. `notification-challenge-retention.test.ts` covers the one-day purge.

Issue #850 adds regressions for:

- `issue-850-public-feed.test.tsx`: publication/count query and rendered ICU labels.
- `issue-850-uploads.test.ts`: quota, filesystem reclamation, shared/legacy/pending files and failures.
- `issue-850-admin-search.test.ts`: server-side pagination/search/filter bounds.
- `issue-850-admin-ui.test.tsx`: page/filter resets, stale reads and retry.
- `issue-850-comment-ui.test.tsx`: moderation confirmation, replies, themes and errors.
- `issue-850-upload-ui.test.tsx`: visible quota failures and preserving the confirmed avatar after failed assignment.
- `issue-850-moderation-payload.test.ts`: exclusion of retained activity previews.
- `issue-850-qc.integration.ts`: actual PostgreSQL feed/search gates, concurrent
  quota/assignment behavior, image/account lifecycle, comment authority and subtree
  deletion, and complete event tombstoning. Runs through
  `tests/integration/qc/issue-850.test.ts`.

Task: `01a1df16`.

Tests that reproduce specific bugs found in production or staging. Each file corresponds to a specific bug fix.

Issue #848 adds `issue-848-rsvp-rules.test.ts` (server settings, deadlines, companion
clearing, phone normalization and lock failure) and
`issue-848-rsvp-concurrency.integration.ts` (real PostgreSQL contention and
exactly-once first-response dispatch). The integration regression
runs through `tests/integration/actions/rsvp-concurrency.test.ts` in full preflight.

## Convention

For every bug fix merged to main:

1. Create a test file named after the bug: `tests/regression/issue-123-slug-collision.test.ts`
2. The test must **fail** before the fix is applied and **pass** after
3. Add a comment at the top explaining the original bug, when it was found, and what caused it
4. Update the index table below
5. These run as part of `npm test` — use the standard Vitest unit test setup (mocking, factories)

October 2026 (`8a8fb7bf`) extends `dependency-security-baseline.test.ts` with updated security floors and package-group synchronization checks. PR #775 (`01a19bc3`) adds stable minimum floors for the Cloudflare worker toolchain so compatible lockfile upgrades do not fail exact-version assertions. #779/#603 (`01a19ceb`) extend this policy to runtime `tsx`, reject reintroduced deepmerge-ts overrides, and require Joi 18.3.1 for GHSA-4528-x5fx-h6hg.

PR #818 (`01a1b35c`) originally required identical Vitest manifest ranges. Task
`d4ae35f3` replaces that administrative constraint with compatible resolved
versions: overlapping ranges that resolve together pass, while mismatched root
packages still fail. Nested independent toolchains may select their own versions.

Task `d4ae35f3` audits all dependency and test infrastructure after #831/#832.
`dependency-update-contracts.test.ts` covers newer patched versions, removal of
transitive dependencies, missing required packages, vulnerable nested versions,
and equivalent CSS ratios. `playwright-docker-parity.test.ts` exercises both
Docker entry points against installed-package fixtures across releases and keeps
browser failures blocking. `docker-runtime-hardening.test.ts` accepts supported
Node/Alpine image updates while requiring an exact tag and digest. The esbuild
and Sharp regressions enforce patched resolutions in both projects without
requiring an old override or identical independent toolchains. EventHero's
component tests cover landscape, portrait and square images; DOM/style tests
check semantics and the font-build test checks emitted assets.

The same task validates Prisma configuration and builds the font fixture through
the installed public CLIs. `notification-stale-client.test.tsx` stubs the public
Next.js classifier for UI tests, verifies generic errors stay generic, and no
longer imports a private framework constructor or depends on its message.

`generated-test-workspaces.test.ts` checks effective ESLint and TypeScript
discovery: `.vitest/` build fixtures and `.claude/` worktrees stay outside
application checks while real source remains checked. The unit discovery guard
also excludes generated fixture tests.

## Index

- [F-07 / V3-QC-05 recovery shell, redirects & anonymous SMTP](admin-recovery.test.ts)
  (PostgreSQL + `EHLO AUTH`-advertising TCP SMTP capture integration
  [`v3-anonymous-smtp-recovery.integration.ts`](v3-anonymous-smtp-recovery.integration.ts),
  loaded by `tests/integration/lib/anonymous-smtp-recovery.test.ts`, and E2E
  [`tests/e2e/admin-recovery.e2e.ts`](../e2e/admin-recovery.e2e.ts)) —
  `/auth/recover` lacked the dark `AppShell` wrapper, `InlineAlert` status
  banners, and readable sidecar hint; `POST /auth/recover/submit` and
  `scripts/recovery-server.tsx` rejected `application/x-www-form-urlencoded;
charset=UTF-8` and dropped `?provider=` on failed redirects; and recovery SMTP
  rejected anonymous relays. Recovery and gateway saves now enforce a 3-state
  `smtp_auth_mode` (`"none"`, `"credentials"`, or unmarked legacy `.env`
  fallback) under `lockLoginConfig(tx)`, add an explicit **SMTP authentication**
  toggle in `EmailTab`, surface inherited `.env` credentials in
  `getSystemConfig()` for unmarked legacy empty rows, bind inherited SMTP credentials
  to `SMTP_HOST` across saving, Test Email, readiness and delivery, and persist the
  confirmed host with new or retained database passwords. The integration suite
  covers environment host rotation and rejects a mismatched relay or either incomplete
  credential pair before opening a connection. The app validates the requested `smtpAuthMode` and
  credential pair before connecting, enforce TLS plus an advertised
  password-compatible `AUTH` mechanism (`PLAIN`, `LOGIN`, or `CRAM-MD5` —
  rejecting `XOAUTH2`-only relays) and completed login via shared
  `lib/smtp-transport.ts` across Test Email, saved mail delivery, and recovery
  (sending zero `AUTH` or credential bytes over plaintext or when no password
  mechanism is advertised, while keeping anonymous mode working on plaintext
  relays), extract pure `components/ui/InlineAlert.tsx` (no `next-intl` dependency) and copy it into the Docker runtime image and
  verify `scripts/recovery-server.tsx` imports in `scripts/container-smoke.sh`,
  enable `STARTTLS` in the upgrade rehearsal SMTP capture fixture with SANs for
  `smtp-capture`, preserve leading/trailing
  whitespace in `smtp_pass` on Test Email and Save, reject moving masked DB or
  `.env` passwords to a changed host, scope email saves strictly to the selected
  provider so stale SMTP/Cloudflare payloads cannot overwrite the other
  provider's settings, reject blank Cloudflare token account changes when
  `CLOUDFLARE_API_TOKEN` is set, require a complete pair across readiness,
  `deliveryRoutes()`, `verifySavedSmtp()`, `sendMagicLinkEmail()`, and
  `createEmailNotificationAdapter()` for authenticated SMTP, including unmarked legacy settings,
  skip decoding dormant `smtp_pass` values in anonymous mode, use non-optional
  localized labels for required SMTP credentials when authentication is on,
  prove zero `AUTH` commands against an `AUTH`-advertising relay (with a
  negative control for leaked credentials), and render in the dark `AppShell`
  with `InlineAlert`. Task `69209847`.
- [V3-QC-11 Create-user welcome email delivery feedback](v3-create-user-delivery-feedback.test.tsx) —
  `CreateUserModal` always closed with a success toast claiming the welcome
  email was sent even when `sendWelcomeEmail()` failed or fulfilled with
  `status: "skipped"` (e.g. dev console transport) or `welcomeReference.create`
  failed after user creation. `createAdminUser()` now keeps
  `welcomeReference` creation inside the non-blocking welcome `try/catch` and
  sets `welcomeEmailSent` only when `outcome.status === "accepted"` while
  keeping the account created, and `CreateUserModal` stays open with a localized warning
  `InlineAlert` (all 4 locales), moves focus to the warning **Close** button,
  keeps in-flight tracking across dismissal so pending drafts cannot be
  resubmitted, catches rejected actions with localized error feedback while
  preserving the draft, tracks submission sessions so dismissed requests route
  to a persistent warning/success `Toast` without overwriting a reopened second
  draft, refreshes the list, and points to **Admin → Notifications** or direct
  sign-in at `/auth/sign-in`. Task `69209847`.
- [#1044 / F-10 Admin Docs & Help mobile/tablet overflow](../e2e/docs-responsive.e2e.ts) —
  `.docs-panel` kept `align-items: flex-start` under `@media (max-width: 768px)`,
  letting wide markdown tables and code blocks widen the column past the
  viewport. Now stretches `.docs-panel` and bounds `.docs-panel-main`,
  `.md-body`, `pre`, `table`, and inline code; verified by Chromium geometry
  checks across every admin and host guide at `375px`, `390px`, and `768px`.
  Task `69209847`.

- [#1043 admin action authorization](issue-1043-admin-action-authz.test.ts)
  (and PostgreSQL integration
  [`issue-1043-theme-presets.integration.ts`](issue-1043-theme-presets.integration.ts),
  loaded by `tests/integration/actions/theme-presets-authz.test.ts`) —
  `getThemePresets()` in `app/actions/admin/themePresets.ts` omitted
  `assertAdmin()`, and `getActiveThemePresets()` returned admin-only
  `originalSnapshot` and `defaultSnapshot` columns. Dynamically verifies every
  exported function from all `"use server"` modules under `app/actions/admin/`
  rejects signed-out, guest, and host callers before touching the database,
  while `ADMIN` succeeds and `getActiveThemePresets()` selects only the 12
  active live preset fields without snapshots. Task `69209847`.
- [#1042 draft event access](issue-1042-draft-event-access.test.tsx)
  (and PostgreSQL integration
  [`issue-1042-draft-event-access.integration.ts`](issue-1042-draft-event-access.integration.ts),
  loaded by `tests/integration/actions/draft-event-access.test.ts`) —
  `resolveEventAccess()` never checked `event.status`, allowing non-organizers
  to view `DRAFT` events at `/e/[slug]`, `/e/[slug]/guests`, and
  `/e/[slug]/rsvp`; `/e/[slug]/settings` metadata and non-organizer draft
  redirects, guest dashboard queries (`getDashboardInvites`,
  `getDashboardActivity`), `claimable()`, `inviteFriendAsGuest()`, organizer
  sends (`sendGuestInvitations`, `deliverHostInvitation`, `sendBlast`,
  `addEventUpdate`, `notifyEventUpdate`), RSVP notification management
  (`authorizeManagement`), scheduled reminders (`processReminders`), and
  non-organizer account exports (`buildAccountExport`), and RSVP approval /
  decline / confirmation notices (`notifyRsvp`, `moderateRsvp`) also exposed
  draft details or draft-supplied labels/questions/options. Drafts now return
  `"not-found"` / `notFound()` (and empty settings metadata for non-organizers),
  are excluded from guest dashboards/claims/invites/notifications/reminders
  (selection, claim, and `canSend`), gate guest-facing organizer sends and
  `notifyRsvp()` on `PUBLISHED` while keeping organizer editing, RSVP
  moderation, and draft update creation (with the notify-guests checkbox hidden
  and the persisted `notifyGuests: false` returned) intact, and redact draft
  event metadata plus draft-supplied question/option/item text (including
  `SELECT`/`CHECKBOX` answer values) from non-organizer exports while keeping
  the guest's own free-text responses and activity records intact. Task
  `69209847`.
- [#1030 per-IP auth quotas before shared anonymous](issue-1030-ip-before-anonymous-quota.test.ts)
  (and PostgreSQL integration
  [`issue-1030-ip-before-anonymous-quota.integration.ts`](issue-1030-ip-before-anonymous-quota.integration.ts),
  loaded by `tests/integration/auth/issue-1030-ip-before-anonymous-quota.test.ts`) —
  anonymous passkey starts charged the shared site-wide anonymous quota before
  per-IP limits. With `TRUSTED_IP_HEADER` configured, per-IP limits now run
  first, without minting passkey cookies on rejection. Without it, the shared
  cap still runs before per-browser checks.
  Task `69209847`.
- [#1032 scheduled account deletion lock](issue-1032-scheduled-deletion-lock.integration.ts)
  (loaded by `tests/integration/lib/scheduled-deletion-lock.test.ts`) —
  `processExpiredDeletions()` selected due accounts up front and called
  `performImmediateUserDeletion()` without rechecking `deletionScheduledAt` or
  upcoming published events under `lockAccount()`, `saveEventDates()` /
  `createEvent()` did not serialize with the host and acting accounts' locks
  (including `removeCoHost()` and `updateUserRole()` demotion) or recheck live
  ownership/organizer authority and active session validity (`userId` and
  `expiresAt`), `removeCoHost()` checked authority outside the target account
  lock without revalidating the caller inside the transaction and deleted
  `eventCoHost` before `notificationSettings` (opposite of `deleteEvent()`'s
  lock order), `scheduleUserDeletion()` wrote a new schedule onto
  already-deleted accounts without checking `deletedAt: null` (and self-service
  deletion lost the failure notice during sign-out redirect instead of
  redirecting to `/auth/sign-in?error=account-delete-failed`, verified in
  `tests/e2e/account-deletion.e2e.ts`, while `ProfileClient` left `DELETE`
  armed after a thrown request), and `cancelUserDeletion()` cleared the schedule
  unconditionally without `deletedAt: null` or propagating the result. Verified
  with reschedule-first, deletion-first, final-deletion-first vs
  `scheduleUserDeletion()`, co-host-removal-first, delete-first concurrent
  `deleteEvent()` + `removeCoHost()`, admin-demotion-first (vs both
  `saveEventDates()` and `removeCoHost()`), and session-revocation-first
  (`scheduleUserDeletion()`) `pg_locks` barriers plus cancel-wins and
  deletion-wins concurrency tests. Task `69209847`.

- [#1003 cross-account RSVP ownership & dashboard guard](issue-1003-rsvp-cross-account-guard.test.ts)
  (and PostgreSQL integration
  [`issue-1003-rsvp-cross-account-guard.integration.ts`](issue-1003-rsvp-cross-account-guard.integration.ts),
  loaded by `tests/integration/lib/rsvp-cross-account-guard.test.ts`) —
  `linkRsvpsToUser()` matched `{ userId: { not: userId } }` and
  `getDashboardInvites()` matched `guestEmail`/`guestPhone` without
  `userId: null`, letting another account with a recycled (`EMAIL_CHANGE` /
  `PHONE_CHANGE`) or secondary dual-contact RSVP address reassign an owned
  RSVP or receive its `editToken` on `/dashboard`. Both paths now restrict
  contact matching to `userId: null`, while still linking and displaying
  unowned matching RSVPs. Task `62154a19`.
- [#952 poll privacy](issue-952-poll-privacy.test.ts) — serialized voter/creator
  names and poll activity respect voter and guest-list privacy, preserving own
  votes, totals, host access, and input data.
- [#952 poll access](issue-952-poll-access.test.ts) — dormant RSVP tokens cannot
  bypass info-only access/CAPTCHA/rate limits; all guest open-poll mutations
  enforce publication/password gates, while valid guests and organizers retain
  access. Write-ins do not create an unused voter cookie. Task `b3654028`.
- [#953 questionnaire options](issue-953-questionnaire-field-options.integration.ts)
  (loaded by `tests/integration/actions/questionnaire-field-options.test.ts`;
  the disabled type picker is in `tests/components/QuestionnairePanel.test.tsx`) —
  a type change kept the old type's options (terms JSON became a dropdown
  choice, a crafted link skipped the terms check), plain-text terms were dropped,
  and a type could change after guests answered. Options now follow the type, and
  the type is locked once an RSVP or questionnaire answer exists. Task `930b3812`.
- [#954 DB hardening and dormant RSVPs](issue-954-db-hardening-dormant-rsvps.integration.ts)
  (loaded by `tests/integration/actions/db-hardening-dormant-rsvps.test.ts`; the
  Settings button and confirm dialog are in `tests/components/DormantRsvpCleanup.test.tsx`) —
  concurrent questionnaire submits failed on the unique key (now one upsert);
  a failed anonymous poll-vote link lost the browser's duplicate votes (now one
  transaction, forced to fail with a test trigger); and hosts could not delete
  RSVPs left on an info-only event (single delete now works, and
  `deleteDormantRsvps` erases them with their RSVP-linked votes and potluck
  claims). Task `649ae468`.
- [#969 RSVP-linked votes and claims](issue-969-rsvp-linked-votes-claims.integration.ts)
  (loaded by `tests/integration/actions/rsvp-linked-votes-claims.test.ts`) —
  `PollVote.rsvpId` and `PotluckClaim.rsvpId` have no foreign key, so a host
  deleting or declining an RSVP, or account deletion, left the RSVP's votes
  (still counted, with the guest's name) and claims (slots reserved for good).
  Every path now uses `lib/rsvp-deletion.ts` (replaced by foreign keys in #982); account deletion also removes the
  user's signed-in votes and claims, and a data migration clears old orphans.
  Other guests', anonymous and host-only rows stay. Task `c42f9118`.
- [#964 settings save failures](issue-964-settings-save-failure.test.tsx) — the
  immediately saved controls in Display options, RSVP options and Hosts kept the
  unsaved value when a save failed (only a generic page error appeared), and the
  host display name saved on every keystroke. `useSettingSave` now restores the
  last accepted value, including when saves finish out of order, and shows the
  reason under the control. Covers a switch in Display options and RSVP options
  and both display names in Hosts. Task `c42f9118`.
- [#979 event access consistency](issue-979-event-access-consistency.test.ts) —
  each guest entry point kept its own copy of the event-page gate. The calendar
  file did not select `rsvpEnabled` (dormant RSVPs on a Private info-only event
  still downloaded it) and served cancelled events; RSVP-required votes,
  write-ins and potluck claims skipped publication and the gate. One
  `canGuestParticipate` rule now covers them, checked across private,
  password-protected, cancelled and info-only events for token holders, signed-in
  guests, ordinary guests, hosts and co-hosts. Removing your own vote or claim
  needs only ownership proof on any non-deleted event. Task `32b5bc8b`.
- [#980 poll activity anonymity](issue-980-poll-activity-anonymity.test.ts) —
  poll activity rows had no link to their poll, so the feeds filtered them only
  by guest-list visibility: votes logged before a poll was switched to hidden
  voters stayed visible, anonymous write-ins kept their author, and a retraction
  was logged under the submitted name even when nothing was removed. Rows now
  carry a nullable `pollId` and both feeds apply `projectActivityForViewer`
  against the poll's current setting. Drives the real actions, event page and
  dashboard, and checks the serialized feeds for mixed polls, both toggle
  directions, legacy and deleted-poll rows, empty and spoofed retractions.
  Task `32b5bc8b`.
- [#981 raw error logs](issue-981-raw-error-logs.test.ts) — a failing API route
  printed its raw error after the request ID to keep the stack, and the site and
  event language lookups printed theirs on fallback, so error messages holding
  an email address, a phone number or a token reached the logs despite the
  v2.2.0 promise. Capture every console channel and preserve correlation
  without error text. #986 supersedes the original frame retention. Task `32b5bc8b`.
- [#986/#999 logging](issue-986-logging.test.ts) — arbitrary metadata and stack
  text bypassed masking. Check hostile objects and allowlists, [server failures](issue-999-server-diagnostics.test.ts),
  [backup and scheduler ownership](issue-986-backup-scheduler.test.ts) and
  [the application output guard](issue-986-logging-boundary.test.ts).
  [Authentication counters](issue-986-auth-rate-keys.integration.ts) verify
  HMAC separation, concurrency and legacy expiry on PostgreSQL. Task `01a26846`.
- [#982 §1 RSVP-linked foreign keys](issue-982-rsvp-linked-foreign-keys.integration.ts)
  (loaded by `tests/integration/actions/rsvp-linked-foreign-keys.test.ts`) —
  `castVote` and `claimPotluckItem` proved the RSVP before their write
  transaction, and `PollVote.rsvpId` / `PotluckClaim.rsvpId` had no foreign key,
  so a vote or claim could commit after its RSVP was deleted and stay counted or
  keep its slot. Both are now foreign keys that cascade from the RSVP, and a
  write for a deleted RSVP is refused as "RSVP required". Races a write against
  the delete in both orders on real PostgreSQL, and rehearses the migration:
  orphans removed, anonymous, account and host rows kept, constraints validated.
  Task `782f0fbb`.
- [#982 §2 dormant cleanup guard](issue-982-dormant-cleanup-guard.integration.ts)
  (loaded by `tests/integration/actions/dormant-cleanup-guard.test.ts`) —
  `deleteDormantRsvps` checked Collect RSVPs before deleting by event ID, so
  turning RSVPs back on in between still deleted them. One transaction now locks
  the event row, re-checks and deletes. Covers both orders: the cleanup refuses
  after an uncommitted re-enable, and a settings save waits for a running
  cleanup. Task `782f0fbb`.
- [#982 §3 questionnaire definition lock](issue-982-questionnaire-definition-lock.integration.ts)
  (loaded by `tests/integration/actions/questionnaire-definition-lock.test.ts`) —
  answers were checked against questions read before the answer was saved, and
  question edits did not take the RSVP lock, so a type change could commit in
  between and leave a free-text answer under a dropdown. Question edits now take
  the event's RSVP lock, and the standalone questionnaire, guest RSVPs and host
  RSVP edits re-check answers inside it. Commits a type change and each answer
  path in both orders: the later write is refused either way. Task `782f0fbb`.
- [#982 §4 atomic settings save](issue-982-atomic-settings-save.integration.ts)
  (loaded by `tests/integration/actions/atomic-settings-save.test.ts`) —
  `saveEventSettings` updated the event before creating the reminder and nudge
  schedules, so a failed schedule write reported a failed save while RSVPs
  stayed on. Both now commit in one transaction and pages refresh after it. A
  test trigger fails the schedule insert, and a fresh read shows every setting
  in that save unchanged. Task `782f0fbb`.
- [#984 locale fallback guard](issue-984-locale-fallback-guard.test.ts) — 29
  unit files' Prisma doubles lacked `systemConfig.findUnique` or
  `event.findMany`, so every site or event language lookup fell back to English
  (213 warnings per run) and the English assertions hid it. The doubles now
  answer both lookups, and `tests/unit-locale-fallback-guard.ts` fails any unit
  test that logs an uncaptured `i18n.locale_fallback`. Checks that the guard
  records an accidental fallback and ignores captured outage tests. Task
  `782f0fbb`.
- [#984 notification language precedence](issue-984-notification-locale-precedence.integration.ts)
  (loaded by `tests/integration/i18n/notification-locale-precedence.test.ts`) —
  resolves real recipients with a different non-English language at each level:
  account (`nl-NL`) over event (`es-ES`) over site default (`de-DE`), English
  only when none is set, and unsupported values skipped. Task `782f0fbb`.
- [#978 runtime image without a package manager](docker-runtime-hardening.test.ts)
  — both v2.2.0 digests had the same 35 high/critical CVE IDs: Alpine packages
  fixed after the pinned base, and the base image's global npm, kept only for
  `npx prisma` in `migrate-db.js` and outside the app's npm audit. The runner
  now upgrades Alpine packages, removes npm, npx, corepack and yarn, and calls
  the app's own `prisma` and `tsx`; checks the Dockerfile, startup command,
  `PATH` order and migration call. `scripts/container-smoke.sh` repeats the
  package-manager and tool checks in the built image. Task `b6894a79`.
- [#978 scanned, tested digests are published](issue-978-image-scan.test.ts) —
  the Release job rebuilt the image after Container QC tested another build,
  and nothing scanned images. Builds fixture OCI archives: the candidate holds
  one manifest whose blobs match their digests, the loaded image has its layers,
  the gate fails high/critical findings and passes accepted ones with their
  statement, `.trivyignore.yaml` entries name a package, statement and review
  date, and `promote-candidates.sh` (with fake `skopeo`/`docker`) pushes each
  archive by digest and tags exactly those digests, pushing nothing when a
  candidate changed, the architectures are swapped or a tag is outside the
  repository. `issue-851-release-gate.test.ts` checks the workflow order: one
  OCI build, load, scan, smoke, rehearsal, then the release-only candidate
  upload; the publishing job has no build step. The build uses the docker
  exporter with OCI media types, because hosted runners' classic image store
  could not `docker load` a `type=oci` archive (it has no `manifest.json`).
  Task `b6894a79`.
- [#983 tooling advisories](dependency-security-baseline.test.ts) — the full
  audits found dev-only `ws`, Engine.IO and `minimatch` 11 advisories in the
  app lockfile and `ws` pinned by miniflare under Wrangler in the Worker
  lockfile. Raises the Engine.IO and Wrangler floors and checks every `ws` and
  `minimatch` resolution in both lockfiles against the advisory bands, with
  unaffected majors, newer releases and upstream removal accepted. Task
  `b6894a79`.
- [mysql2 advisory](dependency-security-baseline.test.ts) — the exact
  `prisma > mysql2` override held 3.24.4, which GHSA-f763-mv98-7rv9 (3.24.6 and
  earlier) flags, so the production audit blocked every PR and release. Raises
  the floor to 3.25.0, rejects 3.24.4 and 3.24.6, and accepts 3.25.0 and 3.27.0.
  Task `5f82b0fa`.
- [domutils advisories](dependency-security-baseline.test.ts) — `html-to-text`
  resolved domutils 3.2.2 through `htmlparser2`, which GHSA-42h4-gpjh-8xhf and
  five related advisories (4.0.2 and earlier) flag, so the production audit blocked
  every PR and release. Overrides it to ^4.1.2, sets a 4.1.0 floor, rejects 3.2.2
  and 4.0.2, and accepts 4.1.0 and newer. Task `af69542d`.

- [#347–#349 email operations](issue-347-349-email-operations.test.ts) — safe
  provider outcomes, PostgreSQL failure, required TLS without SMTP submission, and
  delivery through a custom Worker domain.
- Retired Worker destination validation removed in `#997` (replaced by `issue-997-transport-retirement.test.ts` and Cloudflare REST / Apprise tests).
- [#960 review fixes](issue-960-request-id-and-rsvp-export.test.ts) (`58198a6b`) —
  a throwing API handler now answers with a 500 that keeps the request ID logged
  for it, and the account export includes notification choices owned through
  the account's RSVPs (stored with `userId` null).
- [#962 review: proof-code language](issue-962-proof-code-locale.integration.ts)
  (`6985fd04`, loaded by `tests/integration/lib/notification-proof-locale.test.ts`) —
  notification contact codes ignored the requesting browser's language, so a
  profile code went out in the saved language or English and a guest code in the
  event's language. Codes now follow saved, then browser, then event (guests),
  then site default.
- [#962 review: failed event-language save](issue-962-event-language-save-failure.test.tsx)
  (`6985fd04`) — a failed save left the unsaved language in the picker, and picking
  it again retried nothing. The picker now returns to the confirmed language and
  names it in an error beside the picker.
- [Expired RSVP fixture dates](expired-rsvp-fixture-dates.test.ts) (`f3ab6680`) —
  RSVP action fixtures used a fixed 2026-12-01 start, so 23 unit tests failed
  once that time passed. Fixtures now use `tests/helpers/dates.ts#daysFromNow`;
  the guard rejects fixed start or deadline dates between 2025 and 2089 in tests
  that call `addRSVP` or `updateRSVP`.

Task `42bb7798`, follow-up to #938:

- `dependabot-auto-merge.test.ts`: genuine signed bot commits, per-dependency
  patch/minor eligibility, exact project file bounds, native merge protections,
  stale-head and API failures, owned enrollment revocation, and the trusted-base
  workflow boundary. Majors, Actions, forks, and edited PRs remain manual.
  Task `ddb80766` moved the workflow to `pull_request` with an explicit
  base-SHA checkout.
- [`pull-request-target-policy.test.ts`](pull-request-target-policy.test.ts)
  (`ddb80766`) — GitHub's default Actions policy blocks `pull_request_target`
  on public repositories, so the auto-merge workflow failed at startup on every
  PR into `main` and never enrolled Dependabot updates. No workflow may use
  that trigger.
- `dependabot-update-groups.test.ts`: parses the actual Dependabot configuration
  and requires complementary update types for routine and package-family groups.
  All six family cases fail without explicit major-only scopes, reproducing the
  overlap found in live updater logs. Also checks that each job retains a
  patch/minor batch and security coverage for all version levels.

Issue #340 (task `01a1e91b`):

- `issue-340-eslint-10.test.ts`: supported ESLint major and real React version
  detection, JSX keys, Hooks, accessibility, import, Next.js, TypeScript and
  JavaScript-global diagnostics using the repository presets. Email document
  markup keeps its intentional Next.js exceptions, and workflow tests declare
  their YAML parser independently of ESLint's transitive dependencies.

Issue #792 (task `01a1e8a5`):

- `issue-792-contact-proof.test.ts`: generic pre-proof request contract, contact
  normalization, CAPTCHA, quotas, event access/rules, code expiry/attempts, and
  receipt binding to each event/contact.
- `issue-792-verification-messages.test.ts`: real adapter rendering of code-only
  email/SMS instructions, without private invitation links or RSVP confirmation.
- `issue-792-verification-flow.test.tsx`: both-contact verification, resend and
  error feedback, retained form review, separate final confirmation, and proof
  invalidation after contact changes or expiry.
- `issue-792-invitation-proof.integration.ts` (loaded by
  `tests/integration/actions/rsvp-contact-proof.test.ts`): real database invitation
  preservation without proof, proved replies, account/contact separation,
  cross-event and mixed-contact attacks, concurrent single-use consumption,
  private-link compatibility, and final rule rechecks.
- `invited-rsvp-public-token.test.ts` and the #754/#853 form cases now assert the
  proof requirement; `notification-challenge-retention.test.ts` also covers RSVP
  proof retention.

Issue #566 follow-up (task `01a1e406`):

- `issue-340-eslint-10.test.ts`: effective repository lint rules remain warning-free
  for the already-fixed font import and the three approved follow-up components.
- `issue-566-delete-navigation.test.tsx`: confirmed deletion uses the App Router
  after success; failed or rejected deletion keeps the dialog open without navigation.
- `tests/components/LanguageSelector.test.tsx`: existing local SVG flag dimensions,
  menu appearance and selection behavior remain covered after using Next Image.

Issue #880 (task `01a1e3a7`):

- `issue-880-event-links.test.ts`: opaque defaults, bounded code growth, preview
  provenance/expiry, authorization/CAPTCHA, explicit URL decisions, collisions and
  stale writes.
- `issue-880-event-url-settings.test.tsx`: rendered URL previews, warning choices,
  cancellation, pending/failure behavior and confirmed visibility. Task `73300ac2`
  fixed preflight/CI flakes: alerts and the generated-code change dialog render
  before the async transition re-enables their controls, and dialog focus lands
  in a later effect, so retries and "Change URL" now wait for enabled controls
  and the focus check waits for focus instead of acting one render early.
- `tests/e2e/event-links.e2e.ts`: real creation/edit/privacy flows, retired event
  and invitation routes, Private access, collision errors and phone dialogs.

Issue #853 (audit #852, task `01a1e09e`):

- `issue-853-dashboard-zone.test.ts`: hosted/co-hosted and invitation query projections retain the event zone.
- `issue-853-event-times.test.tsx`: home/dashboard/hero agreement, event calendar day,
  localized times and daylight-saving range labels.
- `issue-853-rsvp-feedback.test.tsx`: visible contact labels, autocomplete, required
  fields, linked invalid state, announcements/focus, companions, questionnaires and
  action failures. Task `f96510ae` fixed a CI flake where action-failure assertions
  ran before the async `startTransition` and passive focus effect settled.
- `issue-853-page-structure.test.tsx`: shared landmark and keyboard bypass, error-page
  nesting, settings heading levels and guest disclosure target size.
- `issue-853-settings-patch.test.tsx`: stale tabs preserve unrelated stored fields.
- `issue-853-page-titles.test.ts`: RSVP/guest-list page titles and protected-title privacy.
- `tests/e2e/issue-853.e2e.ts` and `tests/e2e/rsvp.e2e.ts`: real keyboard bypass,
  route landmarks, phone target sizes and RSVP validation focus. Existing
  `admin-moderate-settings.test.tsx` covers the already-fixed administrator access finding.

Task `01a1dc08` bundles GHSA-wx7r-qqc6-2v5v, GHSA-mrf6-4xh5-7p47,
GHSA-wch3-85cq-qp5f and GHSA-8r3w-c2hj-fv38.
`private-advisory-boundaries.test.tsx` covers runtime input/image validation,
RSVP/comment access, password-cookie revocation, dashboard privacy, contact-mail
throttling and canonical/non-mutating link behavior.
`private-advisory-social-image.test.tsx` keeps arbitrary stored URLs out of
server-rendered social artwork.
`private-advisory-security.integration.ts` runs through
`tests/integration/lib/advisory-security.test.ts` under the integration config:
real PostgreSQL session revocation, proof-gated registration, concurrent
single-use tokens/acceptance, cross-parent ownership, same-name participation,
capacity races and historical-row migration preservation.

#851 follow-up (`01a1d9ed`) adds `issue-851-release-gate.test.ts` for both
blocking CSP modes, `issue-851-migration-backups.test.ts` for private atomic dumps,
retention after success, legacy recovery and path safeguards,
`issue-851-backup-visibility.test.tsx` for read-only metadata, and
`issue-851-release-gate.test.ts` for reusable validation prerequisites, event-SHA
checks, owner guards and both architectures. The enabled browser behavior is
exercised by `tests/e2e/csp-turnstile.e2e.ts` in CI and full preflight.

Task `01a1d8f5` covers the CI/sample-data portion of #851 in
`issue-851-ci-parity.test.ts` and `issue-851-seed-defaults.test.ts`: CI checks the
submitted tree with read-only permissions, both gates share format checks and
resolve PostgreSQL from deployment configuration, E2E fixtures and retry policy match,
Compose respects sample-data configuration, and seed rejects missing invite
codes before writes. `dev-restart-empty-port.test.ts` covers empty-port startup,
stop-only behavior, safe replacement, foreign listeners and socket errors.
The CodeQL follow-up in `issue-851-ci-parity.test.ts` requires event-default
checkout while retaining manual dispatch, PR/main-push validation, and npm,
Playwright and Next.js caches.

Task `01a1b4d4` addresses #825 (batch 11 of #814) in
`issue-825-amount-size-independence.test.tsx`: #811's Amount choice wrote both the
stored density and the stored size, so picking an Amount overwrote a host's size and
size couldn't be set on its own. Amount now changes particle count only, Size is its
own control again (Small 3×, Medium 5×, Large 7× and a 1–10× slider that saves from
the keyboard), and older events keep their stored size. Library search, mixtures,
movement and the migration are covered in `tests/lib/effect-*.test.ts`,
`tests/api/effects-search.test.ts`, `tests/actions/theme-effects.test.ts`,
`tests/components/EffectsPanel.test.tsx` and
`tests/integration/lib/effect-library-migration.test.ts`.

Task `8bb37ef2` addresses #810 (and #795) in `issue-810-accessibility-blockers.test.tsx`:
`app/` and `components/` never call the browser's `confirm()`, `alert()` or `prompt()`; a
guest-list removal is confirmed in the shared `useConfirm()` dialog; and the event hero's
host controls (Edit title, Edit description, Edit date and time, Edit location, the
"N others" co-host trigger) are named
buttons that work by keyboard. `orphaned-invitation-removal.test.tsx` now confirms through
the dialog.

Task `01a1ab65` addresses #793 in `issue-793-dutch-notification-feedback.test.ts`:
all four event-update feedback messages must exist in the Dutch catalog, and the
localized summary must interpolate every delivery count without English fallback.

Task `9faf9220` addresses #914 in `issue-914-dutch-catalog-completeness.test.ts`:
the Dutch catalog was missing 46 keys, so the required RSVP verification email reached
Dutch guests in English. `tests/lib/i18n-catalogs.test.ts` now derives its completeness
list from `messages/locales.json` instead of naming German and Spanish.

Task `01a1a08c` addresses #335 in `issue-335-update-routing.test.ts`: phone-only
default routing, opt-outs, explicit SMS selection, awaited delivery, safe aggregate
feedback, posted-update preservation, and authorization/CAPTCHA ordering.
`tests/lib/notifications.test.ts` and `tests/lib/notification-adapters.test.ts`
cover generic adapters, fallback, uncertain acceptance, partial provider results,
concurrency, and cancellation; component tests cover the host posting experience.
`tests/integration/lib/notification-smtp.test.ts` uses a real loopback SMTP fixture
to verify partial acceptance and destruction of a stalled socket at the deadline.

Task `01a1e8f7` addresses #789:

- `issue-789-blast-preferences.test.ts` exercises the manual actions with the real
  preference resolver, dispatcher and adapters, stubbing DB and provider boundaries:
  legacy/profile/event opt-outs, hard blocks, paused contacts, consent rechecks,
  event contact authority, channel limits, provider outcomes, locale/BCC/theme,
  authorization/CAPTCHA and completed-page counts after a preparation failure.
- `issue-789-blast-feedback.test.tsx` covers combined channel counts, skipped contacts,
  uncertain acceptance, safe partial-failure feedback and localized copy.

Task `01a19e4a` addresses #328 / SEC-8 and #339 / SEC-44 in
`issue-328-339-config-secrets.test.ts`: per-value salts, authenticated format
validation, plaintext rejection, migration checks, backup failure, repeated
startup, completion guards, and selective rollback. Real PostgreSQL concurrency,
mid-write rollback, and redacted CLI failures are covered in
`tests/integration/lib/config-secrets.test.ts`.

Task `01a197b1` (PR #777 report) adds `download-cache-policy.test.ts` for exact dynamic-download cache rules, security-header preservation, and current RSVP rows on repeated CSV requests.

#749 (`01a15e47`) adds `issue-749-invitation-names.test.ts` for event-scoped invitation names, reviewed send validation, private preview boundaries, safe resends, and token/organizer RSVP name corrections.

#754 (`cb58e723`) adds `issue-754-invited-edit-link.test.tsx`, plus the `invited-first-response-*` and `invitation-composer-qa` cases found while browser-testing #749.

| File                                                              | Bug description                                                                                                                                                                                                                                     | Fixed in                       |
| ----------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------ |
| `issue-878-event-password.test.tsx`                               | Visibility changes hid active password controls; removal required typing then clearing, and password status changed before failed saves completed. Covers removal, cancellation, setting/replacing passwords and failed/pending saves.              | #878 / `01a1e389`              |
| `issue-847-trusted-ip-limits.test.ts`                             | Missing trusted IP configuration shared quotas across unrelated visitors; contact/owner/token quotas and an explicit password cap now survive skipping IP tiers                                                                                     | #847 / `01a1dc53`              |
| `../lib/rateLimit.test.ts`, `issue-847-rate-limit.integration.ts` | Non-atomic DB updates reset or over-admitted windows and extended lockouts on active hits. Unit/integration coverage verifies atomic PostgreSQL `ON CONFLICT` creation, reset, contention and fixed expiry                                          | #847 / `01a1dc53`              |
| `dev-restart-port.test.ts`                                        | Restarting the dev server failed with EADDRINUSE because `lsof` cannot see WSL listeners, so the old server on :3000 was never stopped. Its fixture now binds port 0, because a random port could already be in use (#971)                          | 34eafcdf, #971                 |
| `admin-moderate-settings.test.tsx`                                | Moderating admins were sent out of event settings and host-only guest lists to the guest view, and RSVP options showed them an organizer-alerts error; `?admin=1` stays inert for non-admins                                                        | 79c90196                       |
| `language-selector-focus.test.tsx`                                | Closed language menus stole focus on Escape, including from the other selector on profile pages                                                                                                                                                     | 01a150ee                       |
| `ship-pr-title-subject.test.ts`                                   | `scripts/ship.sh` used the whole commit message, including its body and Co-Authored-By trailer, as the PR title                                                                                                                                     | abad2cf6                       |
| `issue-712-invite-details-token.test.ts`                          | Invitation details links dropped recipient RSVP tokens in rendered HTML and plain text                                                                                                                                                              | #712                           |
| `issue-606-docs-images.test.tsx`                                  | Repository-relative screenshot URLs did not resolve to local assets in the in-app guides                                                                                                                                                            | #606                           |
| [removed in #997]                                                 | Direct Twilio TwiML regression retired with Twilio REST/webhook removal                                                                                                                                                                             | SEC-11                         |
| `sec-16-csv-formula-injection.test.ts`                            | CSV formula injection via attacker-controlled guest name/email in export                                                                                                                                                                            | SEC-16                         |
| `sec-19-event-password-rate-limit.test.ts`                        | Unbounded brute-force of password-gated events (no attempt cap)                                                                                                                                                                                     | SEC-19                         |
| `sec-20-save-event-settings-mass-assignment.test.ts`              | Mass assignment of arbitrary Event columns via `saveEventSettings`                                                                                                                                                                                  | SEC-20                         |
| `sec-13-cross-event-parent-comment.test.ts`                       | Reply threaded under a parent comment from a different event                                                                                                                                                                                        | SEC-13                         |
| `sec-17-comment-authz-spoofing.test.ts`                           | Authenticated comment authZ bypass + free-form `guestName` impersonation                                                                                                                                                                            | SEC-17                         |
| `sec-12-rsvp-capacity-race.test.ts`                               | Non-atomic count-then-create capacity check lets concurrent RSVPs overbook                                                                                                                                                                          | SEC-12                         |
| `sec-21b-updaterspv-capacity-deadline.test.ts`                    | `updateRSVP` skipped deadline/capacity re-check (capacity-bypass via token)                                                                                                                                                                         | SEC-21b                        |
| `sec-18-guest-invite-rate-limit.test.ts`                          | Uncapped outbound email/SMS via guest invite and plaintext `editToken` in per-token rate-limit key (#1029)                                                                                                                                          | SEC-18                         |
| `sec-22-client-ip-spoofing.test.ts`                               | Spoofable `X-Forwarded-For` defeated every IP-keyed rate limiter                                                                                                                                                                                    | SEC-22                         |
| `sec-23-addrsvp-rate-limit.test.ts`                               | Unauthenticated `addRSVP` fan-out to arbitrary email/SMS with no rate limit                                                                                                                                                                         | SEC-23                         |
| `sec-24-guest-identity-token.test.ts`                             | Guest comment/vote/potluck identity spoofable via public `rsvpId` + name                                                                                                                                                                            | SEC-24                         |
| `sec-29-invite-guest-rate-limit.test.ts`                          | Host `inviteGuest` fan-out had no batch cap or rate limit                                                                                                                                                                                           | SEC-29                         |
| [removed in #997]                                                 | Direct Twilio DB-token and webhook regressions retired with Twilio REST/webhook removal                                                                                                                                                             | SEC-26/27                      |
| `sec-25-docker-default-creds.test.ts`                             | Compose files shipped weak default DB/Redis passwords + host-exposed 5432, and must keep Postgres secrets fail-fast with Redis removed                                                                                                              | SEC-25                         |
| `sec-31-health-info-leak.test.ts`                                 | `/api/health` leaked migration/DB state + timestamp to anonymous callers                                                                                                                                                                            | SEC-31                         |
| `sec-30-cohost-authz.test.ts`                                     | Inconsistent host/co-host authz: co-hosts blocked from documented actions                                                                                                                                                                           | SEC-30                         |
| `l7-slug-collision-bound.test.ts`                                 | `generateUniqueSlug` scanned sequential suffixes in an unbounded query loop                                                                                                                                                                         | L-7                            |
| `issue-850-admin-ui.test.tsx`                                     | BUG-03 left mobile admins without a way to open navigation                                                                                                                                                                                          | BUG-03                         |
| `l4b-invite-friend-swallowed-error.test.ts`                       | `inviteFriendAsGuest` activity-log failure swallowed by bare `.catch()`                                                                                                                                                                             | L-4b                           |
| `sec-34-event-access-gates.test.ts`                               | PRIVATE/password gate bypass on calendar.ics / guests / rsvp routes + guest RSVP editToken/PII leak in RSC payload                                                                                                                                  | SEC-34                         |
| `cohost-invite-reorder.test.ts`                                   | Test co-host invitation flow and event info section widget reordering actions                                                                                                                                                                       | CH-REORD                       |
| `sec-14-admin-error-sanitization.test.ts`                         | Surfacing raw SMTP/Twilio configuration errors to the admin UI (information disclosure)                                                                                                                                                             | SEC-14                         |
| `sec-32-33-host-only-event-data-leak.test.ts`                     | Host/co-host emails + hidden guest list shipped in event-page RSC payload; GUESTS_ONLY guest list reachable by anyone                                                                                                                               | SEC-32/33                      |
| `sec-35-email-console-fallback-prod-leak.test.ts`                 | Email console fallback logged magic-link/edit tokens + recipient in production                                                                                                                                                                      | SEC-35                         |
| `sec-40-45-signin-enumeration-shared-ip.test.ts`                  | Sign-in leaked account existence (success vs. auth_failed) + shared loopback IP bucket locked out all sign-ins                                                                                                                                      | SEC-40/45                      |
| `sec-46-invite-guest-activity-log.test.ts`                        | Host/co-host `inviteGuest` issuance wrote no ActivityEvent — invite blasts were unattributable                                                                                                                                                      | SEC-46                         |
| `sec-36-url-protocol-validation.test.ts`                          | Host-supplied virtual link / info-section URLs stored a `javascript:`/`data:` URI rendered into guest `<a href>`                                                                                                                                    | SEC-36                         |
| `issue-973-smtp-test-timeout.test.ts`                             | Admin SMTP **Send test email** ran outside the shared transport context, so a server that went quiet after its greeting held it for Nodemailer's 10-minute socket timeout; it now stops at the 30-second transport limit and closes the connection  | #973                           |
| `issue-916-cloudflare-account-id.test.ts`                         | Admin test email built the Cloudflare REST URL from an unvalidated account ID (CodeQL js/request-forgery #10); every REST URL now requires a 32-hex ID                                                                                              | #916 / 1ca273df                |
| `sec-37-rsvp-contact-format.test.ts`                              | `guestEmail`/`guestPhone` accepted as any string — junk User upserts + skewed `linkRsvpsToUser` matching                                                                                                                                            | SEC-37                         |
| `sec-38-answers-validation.test.ts`                               | RSVP questionnaire answers had no length cap and keys weren't verified against the event's own questions                                                                                                                                            | SEC-38                         |
| `zod-string-length-compat.test.ts`                                | Zod's Unicode length change widened text caps and tightened the sign-in minimum                                                                                                                                                                     | bab32486                       |
| `release-prerelease-tags.test.ts`                                 | Prerelease publication could overwrite stable image aliases through explicit or implicit latest tags                                                                                                                                                | f073ceaa                       |
| `sec-41-verify-host-header-origin.test.ts`                        | Magic-link verify built redirect origin from the request Host header (redirect/link-poisoning behind proxies)                                                                                                                                       | SEC-41                         |
| `sec-42-rsvp-existence-oracle.test.ts`                            | Host RSVP actions threw "Not found" before authz, letting any caller probe which RSVP ids exist                                                                                                                                                     | SEC-42                         |
| `ghsa-g7r4-m6w7-qqqr-esbuild-traversal.test.ts`                   | GHSA-g7r4-m6w7-qqqr: vulnerable esbuild dev servers allowed arbitrary reads through Windows backslash traversal                                                                                                                                     | GHSA                           |
| `ghsa-mh99-v99m-4gvg-brace-expansion.test.ts`                     | GHSA-mh99-v99m-4gvg: verify native brace expansion across both ESLint (`minimatch` 11) and `eslint-config-next` (`minimatch` 3) paths without a shim (#546)                                                                                         | GHSA                           |
| `sec-39-activity-feed-guest-privacy.test.ts`                      | Hidden guest names and RSVP note/detail text leaked through activity rows in the event-page RSC payload                                                                                                                                             | SEC-39                         |
| `sec-48-initial-admin-login-only.test.ts`                         | INITIAL_ADMIN_EMAIL promotion ran from ordinary sessions and non-LOGIN authentication paths                                                                                                                                                         | SEC-48                         |
| `../components/RsvpFlow.test.tsx` (race describe)                 | New-RSVP success screen transiently swapped to "RSVP updated!" after the Server Action RSC refresh                                                                                                                                                  | RSVP race                      |
| `host-rsvp-alert-wiring.test.ts`                                  | `sendHostRsvpAlertEmail`/`sendHostRsvpAlertSms` had no call site — hosts never got "New RSVP" alerts despite the docs                                                                                                                               | [de9262]                       |
| `guest-list-host-empty-visibility.test.tsx`                       | Empty events hid the main-page Guests card and its management shortcuts from hosts                                                                                                                                                                  | 113b4f76                       |
| `preflight-e2e-process-group-cleanup.test.ts`                     | Full preflight killed only npm, leaving an orphaned Next.js server listening on port 3001                                                                                                                                                           | 019f61f9                       |
| `guest-list-all-includes-invited.test.tsx`                        | Guest-list All filter counted invited guests but rendered only guests who had responded                                                                                                                                                             | 019f6231                       |
| `guest-check-in-all-statuses.test.tsx`                            | Invited/declined guests had no check-in control, and existing-RSVP walk-ins were not checked in                                                                                                                                                     | 033460e0                       |
| `orphaned-invitation-removal.test.tsx`                            | An unlinked invitation could outlive a manual RSVP as an undeletable unanswered guest-list card                                                                                                                                                     | 019f62a4                       |
| `docker-runtime-hardening.test.ts`                                | Production image ran as root, used floating bases, included curl, and deployed migrations twice                                                                                                                                                     | 019f869e                       |
| `docker-bind-mount-bootstrap.test.ts`                             | Release and GitHub build Compose variants omitted the app shutdown grace period configured in the local build                                                                                                                                       | F-14                           |
| `../lib/i18n-catalogs.test.ts`                                    | The Apprise transport error omitted the app environment variable for trusted internal HTTP service names                                                                                                                                            | F-09 / V3-QC-10                |
| `docker-bind-mount-bootstrap.test.ts`                             | Bind-mount repair traversed sibling storage instead of only app-owned storage, and Compose files must omit removed Redis mounts/services                                                                                                            | 019f869e                       |
| `docker-runtime-hardening.test.ts`                                | Docker dependency stage must match `package.json` `file:` inputs and avoid stale `.npmrc` or deleted `vendor/` COPY entries before `npm ci`                                                                                                         | 3eb8bbf7                       |
| `ghsa-f88m-g3jw-g9cj-sharp-libvips.test.ts`                       | Next.js, React Email UI, and Miniflare constrained Sharp to vulnerable 0.34.x after the patched 0.35 release                                                                                                                                        | 019f869e                       |
| `issue-902-915-dependency-advisories.test.ts`                     | Stale typescript-eslint lock kept minimatch 10.2.6 (GHSA-g3hv-75wg-m249); Prisma 7.10.1 pins effect 3.20.0 (GHSA-7589-6fvf-x4pw) beyond a `prisma`-nested override                                                                                  | #902 / #915 / 26072437         |
| `issue-549-550-turnstile-concurrency.test.ts`                     | Shared Turnstile cookie let overlapping protected actions overwrite or consume each other's single-use token                                                                                                                                        | #549/550                       |
| `npm-deprecation-warnings.test.ts`                                | Redundant bcryptjs type stubs and the Twilio SDK's transitive scmp dependency emitted clean-install warnings                                                                                                                                        | c4ca3272                       |
| `dependency-security-baseline.test.ts`                            | Enforce patched dependency floors, including stable Cloudflare worker toolchain minimums, and synchronized Next.js, React, Prisma, and Vitest manifest/lockfile groups                                                                              | 3c3227b5 / 027a7053 / d5b679c7 |
| `roboto-font-build.test.ts`                                       | Extensionless Google Roboto URLs broke Turbopack query parsing in the AMD64 production image                                                                                                                                                        | d5b679c7                       |
| `issue-327-script-csp.test.ts`                                    | Inline scripts were permitted by `script-src 'unsafe-inline'`; request nonces were not coupled to rendered HTML                                                                                                                                     | SEC-9 / #327                   |
| `notification-locales.test.tsx`                                   | Notification copy and address-only batches lost recipient locale; preserve authored text, status IDs, and localized defaults                                                                                                                        | 01a150ee                       |
| `event-locales.test.ts`                                           | Event/RSVP validation, throttling, deadline, and capacity errors ignored the selected request language                                                                                                                                              | 01a150ee                       |
| `auth-localization-spacing.test.tsx`                              | Extracted sign-in footer prompts lost the space before the account-creation link in English and Dutch                                                                                                                                               | 01a150ee                       |
| `admin-email-localization-spacing.test.tsx`                       | Extracted email setup fragments lost spaces before inline provider labels in English and Dutch                                                                                                                                                      | 01a150ee                       |
| `playwright-docker-parity.test.ts`                                | CI-only Docker browser validation let the pinned image drift from Playwright and pass local preflight                                                                                                                                               | #733 / 01a150ee                |
| `issue-749-invitation-names.test.ts`                              | Invitations used contact-derived placeholder names, and RSVP edits through a token or by the organizer could not correct the name                                                                                                                   | #749 / 01a15e47                |
| `issue-754-invited-edit-link.test.tsx`                            | Invited guests (and hosts editing them) saw "you didn't add an email or phone" although the RSVP had a contact on file                                                                                                                              | #754 / cb58e723                |
| `invited-first-response-wording.test.tsx`                         | An invited guest's first answer through their link was framed as "Update RSVP" / "RSVP updated!"                                                                                                                                                    | cb58e723                       |
| `invited-first-response-notifications.test.ts`                    | An invited guest's first answer sent no host "New RSVP" alert or guest confirmation and was logged as an update; then a failed save left the answer claimed, so the retry sent nothing                                                              | cb58e723 / de78391d            |
| `generated-test-workspaces.test.ts`                               | Unit preflight also ran tests from agent worktrees nested under `.claude/worktrees/`, failing on another checkout's suite                                                                                                                           | cb58e723                       |
| `invitation-composer-qa.test.tsx`                                 | Invite composer dropped focus on Tab after a name edit, discarded the draft on close, and hid why disabled-channel rows failed; typing bypassed the 200-recipient cap; imports dropped an invalid first guest or moved names onto the wrong contact | cb58e723 / de78391d            |
| `guest-list-stale-resend.test.tsx`                                | Guest-list Resend used unreviewed `inviteGuest`, so a stale card resent silently after a reply, rename, or conflict; then a "responded" refusal advised a refresh that could not clear it                                                           | 8be23944 / de78391d            |
| `preflight-worker-typecheck.test.ts`                              | Local preflight skipped CI's standalone email-worker type-check, so worker type errors passed the local CI-parity gate                                                                                                                              | de78391d                       |
| `floating-rsvp-docking-loop.test.tsx`                             | The floating RSVP card placed its docking line from whichever card was on screen, so heights that straddled the line flipped it on every pass and logged "Maximum update depth exceeded" (design review B-1)                                        | d1a4521f                       |
| `issue-808-email-contrast.test.tsx`                               | Emails used web colors on email surfaces: raw-accent links on the white body (Winter 1.33:1), white BOLD hero text where the web needs a scrim (Sunset 2.8:1), faded small hero text, and a 3.1:1 muted gray                                        | #808 / 46ded135                |
| `host-bar-active-tint.test.ts`                                    | The host bar built its active-tab tint as `rgba(${accent},0.2)` from a hex accent, which is invalid CSS the browser drops; the branch was also unreachable. The guard rejects any hex color interpolated into `rgb()`/`rgba()` (design review B-2)  | #806 / 4f84f787                |

### Recipient notification preferences (`01a1a105`)

- `notification-event-authority.test.ts`: claimed account links and unrelated
  profile destinations cannot authorize event routes; event-level opt-outs survive
  profile changes; separate copies need proof of each destination; revoked or stale
  bindings, binding generations and submission rechecks.
- `profile-notification-contact-change.test.ts`: profile verification changes
  account identity without silently rewriting event RSVP contacts; matching
  notification proof is retired separately.
- `notification-management-surface.test.tsx`: the real guest editor keeps readable
  contrast against every ancestor surface of the private page.
- `notification-preferences-load.test.tsx`: the guest editor is seeded by its
  authorizing server read, so no later client read can overwrite a new choice.
- `notification-contact-collision.test.ts`: normalized same-channel contact
  collisions are rejected before event destination changes, without cross-service inference.

QC follow-up within `01a1a105` (2026-11-05). The retired legacy writers were removed
outright, so `notification-legacy-writer.test.ts` was deleted with them.

- `notification-organizer-alerts.test.ts`: a first organizer save stored no eligibility
  and stopped alerts to the account email while the page claimed email; migrated rows for
  events with both alert switches off suppressed alerts forever; a revoked connection
  dropped the account contact. (Migration SQL cases: `tests/integration/lib/notification-migration.test.ts`.)
- `notification-legacy-optout-scope.test.ts`: the upgrade widened "Blasts & Reminders"
  opt-outs and the update-channel choice into hard blocks, losing confirmations,
  decisions and host alerts that were always sent before.
- `notification-consent-and-proof.test.ts`: re-enabling a category demanded a code;
  disconnecting or a sign-in change hard-blocked the channel everywhere; a paused
  contact was still shown as delivering.
- `invited-rsvp-public-token.test.ts` and the D3 case in `issue-754-invited-edit-link.test.tsx`:
  the public form returned an invited guest's private link to whoever typed their email.
- `notification-settings-surface.test.tsx`: a failed load stayed on "Loading" forever;
  organizers saw guest copy and indistinguishable masked addresses; the shared switch had
  no accessible name or state.
- `notification-reminder-schedule.test.ts`: reminders read "starts in 168 hours";
  sent or passed times looked pending; a load failure said "Could not save".
- `notification-challenge-retention.test.ts`: used and expired verification challenges
  kept private destinations forever.
- `notification-stale-client.test.tsx`: a page loaded before a deployment said "Could not
  save" when its server actions no longer existed; it now says the page is out of date and
  offers a reload.
- `notification-unexpected-error-logging.test.ts`: unexpected notification action failures
  left no trace in the server log; they now log the error's kind and code, never its message.

Task 01a1baab: theme-preset-defaults.test.tsx covers Noto tile assets, full preset effect application, overwrite cancellation, and broad Soft & Dreamy motion.

Task 01a1baab: theme-autosave-order.test.tsx verifies rapid effect edits queue behind the current CAPTCHA-protected save and preserve the complete latest selection.

Task 01a1baab: dialog-viewport-portal.test.tsx covers viewport placement outside filtered cards; theme-preset-defaults.test.tsx also covers legacy missing fonts without false customization and preserves explicit administrator defaults.

Task 01a1baab (review): theme-preset-defaults.test.tsx also covers the live preset baseline, so an administrator's plain Save no longer makes a freshly applied preset show Restore, and the Restore-specific confirmation and Cancel. theme-autosave-order.test.tsx also covers newest-only failure rollback and a saved None staying None on a preset-linked event (replacing a tautological integration case).

Task 01a1baab (review): settings-icon-summaries-fallback.test.ts covers the settings page surviving an unavailable icon catalog, which had dropped its fallback. preset-admin-category.test.tsx covers legacy seasonal presets keeping their category in the admin editor and presentation comparison that ignores JSONB key order.

Task ed4ddceb (#812, design review batch 9):

- `issue-812-app-shell.test.tsx`: the header over event pages was a hard-coded 45% black
  wash (a gray slab on SOFT, a brown band on BOLD) and the host bar used literal surfaces,
  11px labels and JS hover; both now read the solid chrome surface and shared controls. It
  also covers the app-shell 404 that replaced Next's unstyled default, the dashboard's one
  row of filter chips without zero-result chips, the users table that forced 700px inside a
  phone card, and admin headings whose gradient-clipped text hid their emoji.
- `issue-812-guest-list-title.test.tsx`: the guest list drew its own title in the card's
  text color and the body font; it now shares the event hero's title block (heading font,
  hero ink), and its document title names the event only where the link preview would.

Issue #844 extends `sec-40-45-signin-enumeration-shared-ip.test.ts` to cover uniform code-verification failures and normalized identifier limits without a shared loopback bucket.

`signin-code-session-cookie.test.ts` covers action-created sessions honoring `DISABLE_HSTS` like link verification, allowing code sign-in on HTTP installations (#844).

Issue #844 also extends `sec-48-initial-admin-login-only.test.ts`: a link that loses atomic consumption to its paired code must not promote the initial administrator or create another session.

`sec-49-signin-code-open-redirect.test.tsx` (PR #862): `isSafeRedirect` accepted `/\t/evil.example` because URL parsing strips tab/CR/LF, and code sign-in navigated to that relative path, so a crafted sign-in link redirected off-site after a genuine sign-in. The validator now lives in `lib/safe-redirect.ts`, rejects control characters and backslashes and confirms the path resolves to the same origin; the code action no longer echoes the redirect.

### Issue #849 — reminder and delivery reliability (`01a1ddc4`)

- `issue-849-reminders.test.ts`: ordinary reminder recipients, nudge boundaries,
  due-only recipient loading, stale claims and date changes before submission.
- `issue-849-delivery.test.ts`: positive email acknowledgements, failures,
  production no-transport handling, bounded requests and no uncertain fallback.
- `issue-849-blasts.test.ts`: message limits, event/channel quotas and no invitation
  writes for manual email/SMS blasts.
- `issue-849-worker-replies.test.ts`: automated/list/bulk/null/self mail guards and
  acknowledgement headers in both the deployed worker and copied admin template.
  Loads worker source at test runtime so application container type checking does
  not require the independently deployed, Docker-excluded worker.
- `issue-849-scheduler-safety.test.ts`: lock ownership, deletion-log privacy,
  warning visibility and shutdown without premature exit.
- PostgreSQL companion: `tests/integration/lib/reminder-reliability.test.ts`
  exercises actual reschedule SQL, end-only preservation and due-only consumption.
- PostgreSQL lock companion: `tests/integration/lib/cron-lock-ownership.test.ts`
  exercises actual lease expiry and ownership-checked release against PostgreSQL
  `CronLock`.
- Browser delivery companion: `tests/e2e/email-fixture.ts` provides a local SMTP
  acknowledgement for sign-in and invitation success flows instead of relying on
  production console fallback.
- `issue-849-no-transport-preferences.test.tsx`: preserve guest/profile zero-channel
  rendering and read-only behavior independently of the browser SMTP fixture.

Issue #877 (`23f88724`): `issue-877-setup.test.ts` and
`issue-877-setup.integration.ts` cover SYSTEM exclusion, configured-email setup,
verified-only role changes, stale claims, resend/expiry, concurrent proof and
on-demand SYSTEM creation. `issue-877-presets.integration.ts` covers production
catalog initialization without demo data and preservation of preset edits.
`issue-877-first-run.e2e.ts` runs in a separate migrations-only browser fixture
through `scripts/check-first-run-setup.sh`. The #851 seed guards now assert demo-only
seeding and no writes when disabled.

`ship-example-envs.test.ts` covers the #877 shipping blocker: public
`.env.example` / `.env.<name>.example` templates must ship in normal and committed
modes, while real environment files and trailing backup/local suffixes remain
blocking even when an allowed example is present.

`issue-877-ci-runtime.test.ts` covers the first-run helper exiting 3 when CI's
correct Node was outside nvm's version cache. It drives the real shell entrypoint
with CI-style, missing and mismatched runtimes, checks nvm fallback without
automatic selection, and requires failure before database operations if the
`.nvmrc` version cannot be selected. Fixture versions are derived from `.nvmrc`.

`issue-918-upgrade-rehearsal.test.ts` covers #918: no gate upgraded a real
database from the previous release, so the v2 vote-key change and credential
conversion made an image-only rollback unsafe without any failing check. It
guards the rehearsal's baseline and scenario selection (including `v2.0.0`
baselines, `saveNotificationSchedule` usage, and newer-version/prerelease
fixtures), the Git-derived migration list, new pre-migration snapshot isolation,
legacy vs. v2 secret-verification expectations, the data-preservation rules
(declared rewrites, JSON extensions, legacy-secret scope, scoped `upload-sweep`
stale-row deletion, and exact restore equality), `--plan-only` on a fixture
repository, baseline per-probe Redis resets (when baseline uses Redis), candidate
rejection of stale `REDIS_*` configuration, and network isolation. It also requires the
Container QC rehearsal steps to run only for manual runs and the Release gate.
Tags are fetched only for the rehearsal, with no registry login. The same
suite covers #949: unconditional Docker builds ran on unrelated PRs and
repeated PR work after merge. It tests the PR merge diff, architecture
selection, QEMU conditions, and the required summary's failure and skip
handling.

Issue #879 (`9b502818`): `issue-879-potluck-poll-rsvp.test.ts` and
`tests/components/PotluckAndOpenPolls.test.tsx` cover read-only pre-RSVP
potluck visibility, Going-only potluck claiming (`claimPotluckItem` /
`unclaimPotluckItem`), `stripHostOnlyEventData` RSC redaction of potluck
claimer names and potluck activity per `guestListVis`, `lib/poll-voter-token.ts`
`HttpOnly` browser voter cookies, per-poll `requireRsvp: false` open voting
gated by `resolveEventAccess`, Turnstile CAPTCHA, and rate limiting, `addRSVP`
vote linking, and UI behavior across `PotluckSection`, `PollsSection`,
`PollsPanel`, and `RsvpFlow`.

Issue #843 (`6d5da989`): `issue-843-info-only-events.test.ts`,
`tests/components/InfoOnlyEvent.test.tsx`, and `tests/e2e/info-only-events.e2e.ts`
cover info-only events (`Event.rsvpEnabled = false`): creation and Settings
lifecycle (including schedule seeding on re-enable and confirmation when dormant
RSVPs exist), ignoring RSVP tokens/accounts on `PRIVATE` events without a
password, blocking RSVP/check-in/invite/blast/reminder/potluck/guests.csv paths,
standalone `QuestionnaireSubmission` validation, `HttpOnly` token continuity,
`/e/[slug]/questionnaire.csv` `SEC-16` export & `private, no-store` caching,
open polls and comments across `PUBLIC`, `UNLISTED`, and password-unlocked
`PRIVATE` events, and HostBar/Dashboard/Settings UI behavior.

Issue #991 (`f31c1e60`): `issue-991-postgresql-runtime.integration.ts` (loaded by
`tests/integration/lib/postgresql-runtime.test.ts`) covers the PostgreSQL-only
runtime replacement for Redis: `RateLimit` `UNLOGGED` table persistence (`pg_class`),
`DeliveryDiagnostic` 24h/200-row retention and pruning (`pruneDeliveryDiagnostics`),
fire-and-forget bounded `lock_timeout` under `ACCESS EXCLUSIVE` contention, and
`pg_dump`/`psql` schema-plus-data round-trip fidelity (preserving `RateLimit`
`relpersistence = 'u'` and `DeliveryDiagnostic` rows).

Issue #991 (`3cf8c20e`): `issue-991-rate-limit-timezone.integration.ts` (loaded by
`tests/integration/lib/rate-limit-timezone.test.ts`) verifies that `RateLimit`
and `CronLock` `TIMESTAMPTZ(3)` timestamps, SQL `CURRENT_TIMESTAMP` cleanup,
`AT TIME ZONE 'UTC'` projection (`rateLimit()` and `recentDeliveryDiagnostics()`),
and the `20261206120001_v3_0_0_upgrade` migration SQL
preserve active rate-limit windows, accurate `Retry-After` / diagnostic
timestamps, `UNLOGGED` persistence, and cross-zone cron lock exclusion under
non-UTC PostgreSQL session `TimeZone` values (`America/New_York` and `Asia/Seoul`).

Issue #1000 (`01a26803`) uses a disposable Prisma CLI in `issue-1000-migrate-db.test.ts`
to verify direct local CLI execution, live output, P3009 detection across chunks,
conditional recovery guidance, transient retries, and database URL privacy.

## #995 expanded Apprise delivery

- `issue-995-gateways.test.ts` covers route injection, server binding, environment precedence, real React mail rendering, rejection-only fallback, test-notice content, masking, proof isolation and private per-recipient limits across credential rotation.
- `issue-995-push.integration.ts` runs through `tests/integration/lib/phase-four.test.ts` against PostgreSQL. It exercises the SQL-only constraints, concurrent limits, revocation order, encrypted storage, export, mixed outcomes, event privacy and queued authorization changes.
- `issue-792-invitation-proof.integration.ts` separates SMS and Signal receipts. `rsvp-contact-migration.test.ts` checks drift refusal. `apprise-sidecar.test.ts` captures final request and MIME envelopes inside the pinned image. The #789, #849 and SEC-34 regressions cover audience-only sending, quota and guest capability isolation.

## #997 Phase 6 — Upgrade readiness and legacy transport retirement

- `issue-997-v3-readiness.integration.ts` (loaded by `tests/integration/lib/v3-readiness.test.ts`) exercises `scripts/check-v3-readiness.cjs` inside real PostgreSQL `READ ONLY` transactions against disposable databases: all six migration-history outcomes (`v1.5.0 → v2.2.1 → v3.0.0`, v2 floor, failed/rolled-back/unknown-future migrations, completed upgrade, rejected intermediate histories), legacy identity precheck failures, encryption-key/corrupt-secret blocking, administrator continuity across zero/partial/total loss, and the narrow `RSVP_V3_ACCEPT_NO_ADMIN_ROUTE=1` scope.
- `issue-997-transport-retirement.test.ts` verifies complete deletion of `worker/`, `lib/worker-email.ts`, and `app/api/webhooks/twilio/`, zero remaining `api.twilio.com` references in application code/messages, and fail-closed blocking of retired Worker/direct-Twilio configurations without SMTP fallback or dormant credential promotion.
- Companion suites in `tests/lib/delivery-policy.test.ts`, `tests/actions/legacy-cleanup.test.ts`, and `tests/components/LegacyTransportMigration.test.tsx` cover shared provider selection/admin eligibility policy, single-use session-bound cleanup confirmations, and the Admin Notifications remediation UI.

## #1018 Phase 5C — Any Apprise channel

- `issue-1018-apprise-channels.test.ts` verifies `GUEST` fixed-origin personal provider permissions (`barks`/`ntfys` remain `ADMIN`-only), shared-vs-private Apprise payload projection and fail-closed `assertSharedPayloadSafe` across all event privacy modes and categories.
- `issue-1018-apprise-channels.integration.ts` runs through `tests/integration/lib/apprise-phase-5c.test.ts` against PostgreSQL. It exercises `GUEST` endpoint enrollment and all-category delivery, per-RSVP `INHERIT`/`CUSTOM` scoping, unauthenticated edit-token isolation, private-tier personal login, and post-queue cancellation.

## #998 Phase 7 — Legacy schema drop & Phase 5–6 hardening

- `issue-998-verify-locale.test.ts` renders `GET /auth/verify` across all supported locales (`en-US`, `de-DE`, `es-ES`, `nl-NL`) to ensure `<html lang="...">` matches the active translator locale.
- `issue-998-hardening.test.ts` verifies shared-tier Apprise payload leak checks (`NFKC`, nested & >8-layer percent-decoding fail-closed `encoded_payload`, case-insensitive tokens, exact bounded `expectedDashboardUrl` stripping rejecting unexpected/duplicate `/dashboard` URLs, `allowedBoilerplate` exemption for documented `rsvp.*` hostnames and private `"Event"` titles), trimmed `EMAIL_FROM`, and `KEYS_TO_MASK` secret redaction across Phase 5B/legacy credentials.
- `issue-998-backup-permissions.test.ts` verifies `runBackup()` pre-creates `.partial` SQL dumps with mode `0600` (`wx`), enforces `0600` after `pg_dump`, atomically renames to UUID-suffixed `.sql` names on success, cleans up `.partial` files on failure, and preserves pre-existing completed backups under fixed clocks.
- `issue-998-auth-and-cleanup.integration.ts` (loaded by `tests/integration/lib/phase7-auth-and-cleanup.test.ts`) exercises PostgreSQL transactional `registerHost` disabled-SMS refusal, decoy `AuthFlow` creation when `INITIAL_ADMIN_EMAIL` mismatches, atomic `IDENTITY_CHECK` + `METHOD_CHANGE` issuance and `AuthTransaction` rollback on post-`consume()` failure or throttling, concurrent two-connection placeholder reclamation lock-ordering without deadlocks, lockout preservation of real unactivated `HOST`s while reclaiming empty `GUEST` placeholders, and `clearLegacyNotificationConfigAction` TOCTOU/token failure handling.
- `issue-998-route-equivalence.integration.ts` (loaded by `tests/integration/lib/phase7-route-equivalence.test.ts`) executes `20261206120001_v3_0_0_upgrade` against a pre-drop schema across all 4 `(hostAlertEmail, hostAlertSms)` combinations, missing/existing `profile:<id>` rows, existing `organizer:<eventId>:<userId>` overrides, and `SentReminder` `consumedAt` markers, then verifies runtime route equivalence across legacy combinations, `CUSTOM` personal Apprise overrides, revoked bindings, disabled channels, and newly added post-upgrade co-hosts across `evt-tt`, `evt-tf`, `evt-ft`, and `evt-ff`.
- `issue-998-phase7-rollback.integration.ts` (loaded by `tests/integration/lib/phase7-rollback.test.ts`) injects a backfill ID collision for an in-range legacy reminder and noncanonical organizer/profile `NotificationSettings` rows and verifies the atomic `DO $$` Phase 7 migration rolls back cleanly (recording `'v3 upgrade invariant failed'` in `_prisma_migrations.logs`, leaving `Event.hostAlertsEnabled` absent and legacy tables/columns/enum intact), followed by readiness Outcome 2 blocking and `migrate-db.js` `P3009` abort.

## v3.0.0 release preparation (01a27e40)

- `v3-sms.test.ts`, `issue-749-invitation-names.test.ts` and `issue-998-hardening.test.ts` cover unavailable and accepted SMS, guest send failures, and activity recorded only for confirmed activity.
- `issue-998-route-equivalence.integration.ts` preserves re-armed v2 reminders while backfilling missing sent and future slots.
- `issue-997-v3-readiness.integration.ts` accepts the five finished June 2026 migrations squashed in `8f7a584aa` only on supported upgrade histories. It rejects unresolved attempts, unknown future migrations and older floors. It also covers pending-deletion recovery, aggregate legacy SMS warnings and Docker identity diagnostics.
- `issue-1000-migrate-db.test.ts` and `issue-998-phase7-rollback.integration.ts` block destructive upgrades without a snapshot while retaining ordinary startup and direct P3009 coverage.
- `issue-851-migration-backups.test.ts` checks the nine-minute timeout, decoded PostgreSQL arguments and regular-file restrictions.
- `v3-legacy-actions.test.ts` checks that the cleanup module exports only administrator-guarded actions.

## Codebase simplification & audit fixes (d2b41b29)

- `settings-password-hash-strip.test.tsx`: `/e/[slug]/settings` strips `passwordHash` before passing event props to `SettingsPage` and sends `hasPassword` instead.
- `event-page-stale-guest-identity.test.tsx`: after `router.refresh()` the event page uses the new RSVP's guest name and edit token. `EventPage` used to copy both into state on first render and never updated them.
- `event-access-read-race.integration.ts` (loaded by `tests/integration/actions/event-access-read-race.test.ts`): the event, guest-list, RSVP and settings pages never send content added after the viewer lost access mid-request. They used to check access on one read and load the content with another.
- `poll-activity-actor-failure.test.ts`: locking or creating a poll, or deleting an option, reports success when only the activity log's name lookup fails.
- `sms-config-read-failure.test.ts`: one failed settings read makes SMS unavailable for that message instead of stopping the email and other channels sent with it.

## Apprise availability and gateway feedback

- `apprise-operational.test.ts` covers B6, rejecting a known unsupported enrollment before allocating a pending slot.
- `gateway-test-copy.test.tsx` covers B1 and B2, distinguishing test failures and asking a localized question before disabling a service.

- `apprise-mentions.test.ts` covers B7, neutralizing webhook mentions in titles and messages.
- `apprise-operational.test.ts` also covers #1055: settings pages wait at most two seconds for a hung Apprise server, and a failed check is cached for 30 seconds.
- `apprise-credential-shapes.test.ts` (#1055): real Telnyx, Gotify and Google Chat credential shapes and origins with a trailing slash are accepted. The patterns had only been tested with made-up values.
- `apprise-outage-alert-fallback.test.ts` (#1055): an Apprise outage alert uses the configured SMTP fallback instead of being skipped.
- `personal-push-form.test.tsx` (#1055): a bad paste or a test of another destination keeps typed credentials, paused destinations stay in the selection, and an invalid approved origin is named.
- `apprise-review-fixes.integration.ts` (loaded by `tests/integration/lib/apprise-review-fixes.test.ts`, #1055): paused destinations keep their selection, enrollment doesn't block sign-ins, and deleting an administrator sends one revocation alert.

## v3.0.0 pre-release remediation (69209847)

- `v3-system-alerts-and-test-email.test.ts` (Batch 1.1: `F-01`, `F-02`, `F-03`): `assertSharedPayloadSafe()` allows `rsvp.*`, `notifications.*`, and port-qualified IPv6 hostnames in admin alert links while keeping them in the full privacy scan (no admin-URL exemption, `allowDashboardUrl: false` for system alerts), checks canonical URL paths (including backslash separators, scheme-relative links, and root-relative traversal paths), preserves benign `//` prose (including `(//)`) and links wrapped inside paired prose delimiters (`(...)`/`[...]`), rejects malformed extra-bracket IPv6 authorities, and still fails closed on `/e/`, `/rsvp`, `/notifications`, traversal/encoded paths, `token=`, userinfo URLs, and `/dashboard`; `sendSystemEmail()` delivers when `email_enabled = "false"` across SMTP, Cloudflare REST API, Apprise email gateway, and Apprise-outage SMTP fallback while requiring `resolveEffectiveDeliveryDetails` `emailOperational` for ordinary guarded sends (distinguishing local Apprise validation failure from provider rejection) and `smtpValid` across every guarded SMTP entry point, and keeping guest invitations blocked by fresh Apprise and SMTP fallback toggle checks; `testEmailConfigAction()` reads only the selected provider's secret/destination pair in one `findMany` query, distinguishes absent rows from empty overrides, refuses DB secrets lacking a matching DB destination row (no `.env` rebinding), fails closed on corrupt ciphertext, and returns localized errors.
- `tests/integration/lib/system-alerts.test.ts` (Batch 1.1: `F-01`, `F-02`): verifies end-to-end PostgreSQL `dispatchSystemAlert("backup")` delivers to a shared-tier Discord endpoint when `NEXT_PUBLIC_APP_URL` is `https://rsvp.yourdomain.com` or `https://notifications.example.com`, and confirms `backup`, `grant`, `revoke`, and `degraded` emails still deliver with `email_enabled = "false"` while honoring per-admin `system_alerts` preferences.
- `tests/integration/actions/test-email-config.test.ts` (Batch 1.1: `F-03`): verifies PostgreSQL paired `SystemConfig` reads, case-insensitive DB-over-env precedence, provider isolation across `smtp`/`cloudflare_api`/`apprise` switching, refusal of DB secrets with missing or empty DB destination rows, and pure `.env` fallback/rejection.
- `v3-scrypt-key-cache.test.ts` (Batch 1.2: `#1031` / `F-08`): spies on `crypto.scryptSync` to verify zero derivations on warm `resolveEffectiveAuthRoutesSync()` calls, immediate secret-rotation misses, failed-decrypt immunity, exact 256-entry LRU eviction/recency (with a stand-in derivation), and shared caching with `lib/crypto.ts#decryptConfigStrict`.
- `issue-1031-signin-service-resolution.integration.ts` (loaded by `tests/integration/auth/issue-1031-signin-service-resolution.test.ts`, Batch 1.2: `#1031`): verifies `requestLogin()` resolves `deliveryRoutes()` exactly once for known same-channel, cross-channel, unknown, and decoy requests, and reflects live provider changes immediately between requests.
- `personal-push-form.test.tsx` (Batch 1.2: `V3-QC-02` / `F-06`): verifies toggling Event `INHERIT -> CUSTOM` copies only usable destinations (excluding origin-paused and sidecar-unavailable items), Profile allows unchecking paused disabled-provider items while keeping unselected ones disabled, and Event `CUSTOM` preserves visible origin-paused bindings across unrelated saves.
- `v3-paused-push-and-custom-routes.integration.ts` (loaded by `tests/integration/lib/paused-push-and-custom-routes.test.ts`, Batch 1.2: `V3-QC-02` / `F-06`, `F-05`): verifies PostgreSQL paused-selection scoping across Profile/Organizer/RSVP scopes (positive send control + zero sends while paused + send resume, sidecar-unavailable scheme blocking on new selections with same-scope retention, explicit rejection of non-empty `ids` on Event `INHERIT`, Profile deselection + preserved omitted event bindings across disabled-provider toggle, and origin remove/restore) and `CUSTOM` route resolution (exact owner, `ACTIVE`, non-nullish `verifiedAt`, exact `endpointKind`, and server match across all personal Apprise providers with origin checks scoped to custom providers only).

## v3.0.0 release fixes (2f660817)

- `v3-email-failures.integration.ts` (loaded by `tests/integration/auth/email-failures.test.ts`, `F-04`): `/setup` reported success even without a usable email service, and nothing useful was logged. With no provider, an unreachable server and a working one, setup gives every address the same truthful answer and logs a reason category without private data. Ordinary sign-in answers stay identical for known and unknown addresses.
- `v3-delivery-settings-reasons.test.tsx` (`F-12`): every refused email or gateway change showed "Could not save". Each reason in the closed list has a text in every language, and unexpected errors stay generic.
- `v3-lockout-guard.integration.ts` (loaded by `tests/integration/auth/lockout-guard.test.ts`, `F-05`): one text-only guest made SMS impossible to turn off. Only an administrator losing access refuses a change to delivery, passkeys, the Telegram bot or legacy credentials. Others are counted and confirmed, and a changed count or a promoted guest makes the confirmation stale.
- `v3-country-codes.integration.ts` (loaded by `tests/integration/actions/country-codes.test.ts`) and `v3-country-codes.test.tsx` (`F-07`): phone numbers without a country code were accepted and then never texted, without a word. RSVPs, invitations and new walk-ins need the code, while a guest saved with an old number stays editable and is found at the door. The guest list marks old numbers, a posted update says how many texts were skipped and why, and each batch adds one delivery-log row.
- `issue-1000-migrate-db.test.ts`, `issue-997-v3-readiness.integration.ts` and `issue-998-phase7-rollback.integration.ts` (`F-09`): only the v3 upgrade took a snapshot, so later migrations ran without one, and a failure gave no reason. Every pending migration on an existing database now gets a snapshot. It stays mandatory for v3, a failure prints one of a fixed set of reasons, and no snapshot is taken while an earlier failure is unresolved, because restarts would rotate out the good one.
- `issue-1000-migrate-db.test.ts` and `issue-998-phase7-rollback.integration.ts` (`F-14`): another connection holding a table for 15 seconds left the v3 upgrade as a failed migration to repair by hand. The runner takes and releases the migration's own locks first, waits for them, and stops with the database untouched if they stay busy.
- `v3-log-references.test.ts` (`F-10`): logs named neither the file and line of a failure nor the recovery pages. A position is logged again when that file really exists in the app, without function names or message text, and every page and route must be in the list of known routes.
- `issue-918-upgrade-rehearsal.test.ts`: a rehearsal that stopped early reported "All 0 blocking checks passed". Only a finished run with at least one check can report a pass.
- `issue-997-v3-readiness.integration.ts` (`F-03`, `F-11`): SMTP with a user name but no TLS stopped sending after the upgrade without a warning, and a saved SMTP host without its own password was blamed on Cloudflare Worker and Twilio. The readiness check asks the server whether it offers TLS, sends no credentials, never blocks because of it, and names the missing password. The rehearsal has a relay without TLS (`F-16`).
- `v3-upgrade-guide.test.ts` (`F-08`, `F-13`): the guides had repair commands for a migration that is not in the image and a button label that does not exist. Retired migration names and the old label must not appear, and the new cross-links must resolve.

## v3.0.0 pre-release fixes (c49f54b0)

- `v3-admin-events-deleted-host.test.ts`: `/admin` showed "Something went wrong" when an event and its host were deleted while the list loaded, because Prisma reads the two in separate queries. The deleted event is left out, the others stay, and paging still follows the rows the database returned.
- `tests/e2e/auth.e2e.ts`: two sign-out steps clicked the profile menu as soon as it was visible, sometimes before the page's scripts had run, so the menu never opened and a full preflight failed. `openProfileMenu` (`tests/e2e/profile-menu.ts`) waits until the button has its click handler and clicks once. A case that holds the scripts back proves both the lost click and the fix.
- `v3-sms-off-label.test.tsx`: the button that confirms turning SMS off was labelled "disabled", the word meant for the success message. It names the action in every language, and the success message is unchanged.
- `tests/components/ContactErrors.test.tsx` and `tests/e2e/notification-preferences.e2e.ts`: contact errors were shown below the whole contact list, off screen on a phone. A refused address or code shows in the form above its buttons, a failed removal under that contact, and a refused profile address next to its button. Each is announced, takes the focus and clears on the next attempt. The browser case runs at 375 px with only the keyboard.

## v3.0.0 release fixes (686dadd8)

- `v3-guest-token-type.integration.ts` (loaded by `tests/integration/actions/guest-token-type.test.ts`) and "repeated query parameters" in `issue-1042-draft-event-access.test.tsx`: RSVP edit links are validated before they are looked up. Normal links and signed-in guests work as before.
- `v3-public-names.integration.ts` (loaded by `tests/integration/actions/public-names.test.ts`) and `v3-public-names.test.ts`: `session.email`, which holds the full address or a phone number, was stored as the host's name in the activity feed; comments fell back to the address, and dashboard cards sent it to guests. Named, unnamed and phone-only accounts appear by name, by the part before the @, or as "Host" or "Guest". Entries stored by older releases are masked for guests, while hosts and the text people wrote are unchanged. New lines about a guest whose saved name is a contact say "Guest".
- `tests/components/NamelessHost.test.tsx` and `tests/components/NamelessHostSettings.test.tsx`: the event page read the first letter of the host's name or address, and visitors receive neither for a host without a profile name, so every visitor got an error page. The hosts section of the settings had the same fault with a phone-only co-host. Both render with a translated fallback, the host's photo appears only beside the host's exact name, and guests shown as "Guest" don't share a photo.
- `tests/actions/auth.test.ts` ("asks for the country code"): removing the country-code check from sign-in or host registration went unnoticed. Without it a person waits for a text that is never sent.
- `issue-998-phase7-rollback.integration.ts`, `issue-997-v3-readiness.integration.ts` and `issue-1000-migrate-db.test.ts`: PostgreSQL can finish the v3 upgrade after the app was killed, but the readiness check told people to mark it as rolled back, and the next start refused the database. The check now looks at the schema and answers running, complete, nothing applied or unclear. The real migration is made unfinished and recovered with `--applied`, also after `--rolled-back`, and a second connection proves the running case. `migrate-db.js` points to the check.
- `v3-upgrade-guide.test.ts`: the guide said an interrupted upgrade leaves nothing behind, its backup command failed for ordinary users, and a refused upgrade needed more than the old image. The guide must use the readiness check's words for the four states, keep backups out of the app's folders and never over an earlier one, and keep the upgrade and rollback steps in a working order.
- `v3-dashboard-deadline-text.test.tsx`: dashboard cards with an RSVP deadline showed the names of two message keys that no catalog had, because next-intl only logs a missing key and every card fixture had no deadline. The card shows its text in every language before and after the deadline, and every literal message key in the code must exist in the English catalog.
- `v3-release-docs.test.ts`: the guides named labels that the app does not have, said that co-hosts can delete an event, told people to restart a container to load settings, and gave a backup command that ends in "Permission denied". The release notes listed the upgrade steps in an order that cannot be followed. Labels are compared with the English catalog, the manual backup must stop if its folder exists, and every release-note link must resolve.
