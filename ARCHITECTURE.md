# RSVP to Me — Architecture Map

This document is the durable map of the repository. Use it to identify the
smallest relevant part of the codebase before searching broadly. It describes
stable boundaries and source-of-truth files rather than cataloging every file.

Update this map when a change moves an entry point, introduces a subsystem,
changes storage or authentication boundaries, or adds/removes a deployment
mode. Product and operator instructions belong in `docs/`; agent rules belong
in `AGENTS.md`; implementation procedures belong in `WORKFLOW.md`.

## Runtime topology

```text
Browser
  -> Next.js Proxy (`proxy.ts`) for document requests — request-time security headers
     -> Next.js 16 App Router (`app/`)
        -> Server Components and route handlers
        -> Server Actions (`app/actions/`)
           -> Prisma singleton (`lib/db.ts`) -> PostgreSQL 18
           -> Email/SMS adapters (`lib/email.ts`, `lib/sms.ts`)
           -> Optional Apprise sidecar (`lib/apprise/`) on isolated `notify` network
        -> Local uploads/backups (`data/` at runtime)
```

The development topology is different from the default deployment topology:
Next.js runs natively in WSL, while Docker Desktop runs only PostgreSQL.
See `docs/admin/local-development.md` and `WORKFLOW.md`.

## Repository map

| Path              | Responsibility                                                                                                                       |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `CONTRIBUTING.md` | Contributor setup, issue reporting, validation, and contribution licensing.                                                          |
| `app/`            | Next.js layouts, pages, route handlers, Server Actions, and generated Prisma client output.                                          |
| `proxy.ts`        | Request-time document boundary: generates the CSP nonce and request ID, names the requested event, and forwards them into rendering. |
| `app/(app)/`      | Shared authenticated application shell for dashboard, profile, help, and admin pages.                                                |
| `app/e/[slug]/`   | Public event, RSVP, guest-list, calendar, CSV, and host-settings routes.                                                             |
| `app/actions/`    | Primary mutation/query boundary for auth, profiles, administration, and event management.                                            |
| `components/`     | Client and shared UI grouped by dashboard, event, RSVP, documentation, and common shell.                                             |
| `lib/`            | Server-side domain services and cross-cutting helpers. Prefer these sources of truth over duplicating logic in routes/actions.       |
| `emails/`         | React email components, templates, registry, rendering, and template types.                                                          |
| `prisma/`         | PostgreSQL schema, migrations, and idempotent development/test seed data.                                                            |
| `tests/`          | Unit, API, action, component, integration, E2E, helper, and regression coverage.                                                     |
| `docs/admin/`     | Installation, configuration, operations, email/notifications, upgrading, and local-development documentation.                        |
| `docs/host/`      | Host-facing and guest-experience help content rendered by the application.                                                           |
| `public/`         | Static icons, event effects (incl. the pinned `effects/library/` icon art), preview artifacts, and web-manifest assets.              |
| `scripts/`        | Development sync/reset, preflight, shipping, migration, and E2E utilities.                                                           |
| `.github/`        | Community issue/PR templates, CI, releases, and dependency automation.                                                               |
| `perf/`           | Manual performance scenarios and notes.                                                                                              |

## Entry points and shared boundaries

### Application shell and pages

- `app/layout.tsx` is the root HTML/layout boundary. It resolves the site UI
  locale (`getSiteRequestLocale`: the visitor's choice, then the installation
  default) and direction and supplies that `Ui` catalog to the client. It never
  uses an event's language, because client-side navigation away from an event
  keeps the root layout. `app/e/[slug]/layout.tsx` supplies the event pages'
  own catalog, `lang` and `dir` from `getRequestLocale`.
- `components/ui/PageContent.tsx`, used by the root layout, owns the single
  `main#main-content` landmark and keyboard skip link, with the global header
  outside the main. Route and error wrappers must not add nested main landmarks.
- `lib/event-date.ts` formats event cards in the event's stored time zone with a
  zone label; dashboard query projections retain that zone. Event hero times also
  label their zone, including both ends of a range across a daylight-saving change.
- `lib/event-timezones.ts` lists the IANA zones the new-event form offers and their
  labels; the runtime's time zone data owns each zone's offsets and clock changes.
- The global header is rendered once at the root, including authentication and
  public access screens. Its language selector shares the profile preference
  action. Event settings define a default language for that event's pages and
  messages (`Event.uiLocale`, below the visitor's own choice; see
  [ADR 0006](docs/engineering/decisions/0006-event-and-site-languages.md)).
- `messages/locales.json` is the supported-language registry (native names,
  direction, and locally hosted flags); `i18n/config.ts` derives the language
  menu order from it (English first, then native names alphabetically), so file
  order is not significant. `messages/en-US.json` defines catalog keys. `i18n/` owns safe English fallback, request resolution, and explicit-locale
  translators for background work. Only UI messages cross the client boundary.
- `User.preferredLocale` stores an optional account preference. Request resolution
  uses account, then validated browser cookie, then the requested event's
  language, then the installation default, then English. Preference writes use the authenticated user's identity. Only
  successful LOGIN verification can conditionally adopt an explicit browser
  choice for an account with no setting.
- `i18n/installation.ts` owns the installation default language (`SystemConfig`
  key `default_locale`): reads fall back to English when it is missing,
  unsupported or unreadable, and writes accept only registered locales. Admins
  set it in **Admin → Defaults** (`updateSystemConfig` validates it); first-admin
  setup carries a choice in its LOGIN intent and saves it only on promotion.
  Recipient-language fallbacks pass it to `resolveLocale(value, fallback)`; a
  guest's own RSVP submission may pass its browser choice below a saved account
  language for the confirmation only, never persisting it.
- `i18n/event-locale.ts` owns event languages (`Event.uiLocale`, null = site
  default). `eventFallbackLocales`/`getEventFallbackLocale` give the fallback for
  every message about an event (the event's language, then the installation
  default). `getRequestEventLocale` reads the event a page request is for from
  the `x-event-slug` header, which only `proxy.ts` sets
  (`i18n/event-slug-header.ts`; it replaces or removes any client value), and
  ignores missing, draft, and cancelled events so their setting is never revealed. API
  routes are not proxied and do not use it. New events start with their host's
  saved language.
- `app/layout.tsx` waits for `connection()` so every document that passes
  through `proxy.ts` is rendered per request and can receive that request's
  CSP nonce.
- `proxy.ts` generates a fresh nonce for document requests, overwrites any
  client-supplied nonce or CSP request headers, and forwards one matching CSP
  policy to Next.js and the browser. API and `_next` namespaces use the
  fallback policy from `next.config.ts`.
  It also sets `x-event-slug` for `/e/<slug>/…` requests and removes it
  everywhere else, so only the proxy names the event whose language applies.
- Request IDs (#342): `lib/request-id.ts` keeps a valid upstream `x-request-id`
  or makes a UUID. `proxy.ts` assigns it to documents and server actions;
  API routes, which Proxy doesn't match, get it from `withRequestLogging` in
  `lib/request-logging.ts`. Every route handler under `app/api/` is exported
  through that wrapper, which writes one `http.request` line (route pattern,
  status, duration) and echoes the ID. `instrumentation.ts#onRequestError`
  logs page, action, route and Proxy failures through `logRequestError`.
  Request logs never contain the URL path, query, error message or body.
  `lib/logger.ts` owns production application output (#981, #986, #999).
  Register stable event names and closed metadata schemas there. Request IDs
  are promoted after validation. Only registered operation contexts reach
  `logSafe`. Use `safeErrorFields` for caught values and `requestErrorFields`
  for the framework hook's numeric digest. No messages, stack text or
  arbitrary error properties are serialized. `lib/code-references.ts` adds only
  positions in app files that exist. The delivery and backup boundaries add
  typed HTTP and subprocess diagnostics. Development credential output and
  framework-owned logs have separate rules (see the admin configuration guide).
- `lib/csp.ts` is the shared CSP policy source of truth for the request-time
  nonce policy and the no-nonce fallback. It keeps the existing theme-safe
  inline styles and Cloudflare Turnstile source in both policies.
- Server-rendered route wrappers read the request nonce and pass it through
  `components/ui/CaptchaProvider.tsx` to the Next.js Turnstile `Script`, keeping
  the optional bot-protection script under the same document policy.
- Full-document HTML carries its request nonce. During client navigation, Next's
  trusted loader may load Turnstile using the new response nonce;
  `strict-dynamic` permits this without requiring it to match the initial
  document nonce.
- `app/(app)/layout.tsx` supplies shared navigation and the cached session user
  for authenticated application pages; `app/(app)/loading.tsx` is their card-shaped
  skeleton. Event routes have no skeleton because their look depends on the event's theme.
- `app/not-found.tsx` (every `notFound()` and unknown URL) and the `error.tsx`
  boundaries render `components/ui/StatePage.tsx`: the app shell with a title, one
  sentence and a way back.
- `components/ui/AppNav.tsx` owns the shared top-bar variants (the shell header, and
  one solid `chrome` bar over every event route, chosen by `GlobalHeader.tsx`) and
  composes the signed-in profile or signed-out viewer menu from
  `components/ui/ProfileDropdown.tsx`. App chrome over events (that bar, the settings
  bar, the host bar and its sheets) reads `APP_SHELL.chromeSurface` and `chromeTheme()`.
- `components/ui/` owns the one shared control set, each control reading the
  `ResolvedTheme` it is given (`APP_SHELL_THEME` on app pages, the event's theme on
  event pages, `chromeTheme()` in host-bar chrome): `Button.tsx` (every button
  look, plus `buttonProps()` for links), `Choice.tsx` (chips, tiles, swatches),
  `Field.tsx` (labels, inputs, selects, checkboxes, sliders, secret and color
  inputs), `Toggle.tsx`, `NavItem.tsx` and `Feedback.tsx` (inline alerts, status
  chips, the toast). Their focus and hover states live in the `.rsvp-control`,
  `.rsvp-press` and `.rsvp-field` classes in `app/globals.css`, which also holds the
  responsive layout of the choice table (`.rsvp-pref-*`) and the admin data table
  (`.rsvp-table*`).
  `AppPrimitives.tsx` keeps only the app-shell card, `Dialog.tsx` owns
  accessible modal behavior, and `ConfirmDialog.tsx` (`useConfirm()`) is the one
  confirm step for destructive actions in place of the browser's `confirm()`.
- `app/page.tsx` is the public landing page.
- `app/e/[slug]/page.tsx` is the main public event page.
- `app/(app)/dashboard/page.tsx` is the host dashboard.
- `app/(app)/admin/page.tsx` is the administrator entry point.
- `lib/docs.ts` loads English help articles as the canonical slug/order/audience
  registry and overlays complete articles from `docs/locales/<locale>/<audience>/`.
  Missing articles fall back wholly to English with their actual language and
  direction. `lib/remark-canonical-headings.ts` safely preserves explicit English
  heading IDs in translated Markdown without enabling raw HTML. The Dockerfile
  packages the complete documentation tree.
- `components/docs/DocsPanel.tsx` renders the guides on the server, so the Markdown and
  highlighting libraries never ship to the browser; `DocsBrowser.tsx` is the client
  navigation and search. `/admin` sends the guides only while `?tab=docs` is open.
- Documentation screenshots live in `public/docs/images/`. `components/docs/DocsPanel.tsx`
  maps repository-relative Markdown image paths to local `/docs/images/` URLs so
  GitHub and the in-app guides use the same assets without external image requests.

### Data and caching

- `prisma/schema.prisma` is the data-model source of truth.
- `lib/db.ts` owns the process-wide Prisma singleton. Do not construct ad hoc
  Prisma clients.
- Prisma generates into `app/generated/prisma/`; generated output is not a
  hand-edited source directory.
- `lib/capacityLock.ts`, `lib/rateLimit.ts`, `lib/cron-lock.ts`, and `lib/session.ts`
  build domain behavior on PostgreSQL primitives (see
  [ADR 0007](docs/engineering/decisions/0007-postgresql-only-runtime.md)).
  Rate limits use fixed windows on an `UNLOGGED` `RateLimit` table with one
  atomic upsert. IP tiers require `lib/clientIp.ts#isTrustedIpConfigured`;
  contact/owner/token limits remain active without it, and password attempts
  retain a shared per-event cap. `lib/auth-rate-key.ts` builds purpose-separated
  HMAC keys for authentication identifiers and trusted IPs before calling
  the shared limiter. Setup and registration use the same counters.

- `lib/crypto.ts` owns authenticated v2 configuration-secret reads/writes.
  `lib/config-secret-migration.ts` is the only legacy decryption boundary.
  `scripts/migrate-config-secrets.ts` runs before Docker/native production
  startup and during development sync; it backs up and atomically converts the
  secret `SystemConfig` settings (`CONFIG_SECRET_KEYS`), then records completion. It also owns
  read-only checking and credential-only format rollback (which is not a version downgrade path; rolling back v2.0.0 to v1.5.0 requires restoring the pre-upgrade database backup). See [ADR 0002](docs/engineering/decisions/0002-configuration-secret-migration.md).

### Authentication and access control

- `scripts/recovery-server.tsx` runs the read-only readiness guard at startup. Only a missing administrator route exposes the isolated pre-migration interface. `app/auth/recover/` hosts the same wizard during normal operation. Operators get a server code from the `admin-recover` command (`scripts/admin-recover.sh`, linked into the image's PATH) or by setting `ADMIN_RECOVERY=true`. `lib/recovery/operator.ts` owns both: the paused listener and `instrumentation.ts` call `startRecovery()` on every start. `lib/recovery/` owns authorization, storage, mailbox proof and transactional repair. See [ADR 0010](docs/engineering/decisions/0010-administrator-recovery.md). `lib/recovery/saved-codes.ts` owns recovery codes that administrators create in Profile through `app/actions/recovery-codes.ts`. It is server-only and reaches the shared wizard only through `app/auth/recover/submit/route.ts`, so the paused listener cannot accept them. Any new way to lose the administrator role must also delete that account's unused `AdminRecoveryCode` rows under `lockAccount`. See [ADR 0011](docs/engineering/decisions/0011-saved-administrator-recovery-codes.md).

- `app/setup/` owns first-administrator setup. `lib/setup-state.ts` supplies cached
  request-only discovery; `lib/admin-promotion.ts` owns configured-email matching,
  exclusion of SYSTEM, and the shared PostgreSQL bootstrap lock. Setup intent is
  stored in LOGIN challenge metadata and applied only after proof in `lib/auth.ts`.
- Production preset rows belong to migrations. `prisma/seed.ts` installs demo
  fixtures only when `SEED_TEST_DATA=true` and there are no events; disabled
  seeding performs no writes. Account deletion creates SYSTEM on demand before
  cleanup. Host invite codes are database records managed by administrators;
  `HOST_INVITE_CODE` is retired.

1. `lib/method-policy.ts` evaluates delivery and passkey sign-in methods. It handles account lockout checks and session renewal.
   `lib/delivery-config.ts` resolves provider settings. `lib/delivery-routes.ts`
   identifies effective routes for change previews and proof invalidation.
   `lib/login-controls.ts` coordinates configuration locks and affected methods.
   `app/actions/login-methods.ts` manages delivery proofs and
   `app/actions/security-methods.ts` manages passkeys in Profile.
   PostgreSQL controls revocation and current roles in `lib/session.ts`.
   See [ADR 0009](docs/engineering/decisions/0009-sign-in-methods.md).
2. Each sign-in path verifies its own proof before granting a session.
   - **Codes and links.** `app/actions/auth.ts` validates input, CAPTCHA and
     public limits. `lib/auth.ts` issues opaque flows, handles registration and
     consumes LOGIN proofs. `lib/login-methods.ts` binds identities, purposes,
     session provenance and failure counters. `lib/notifications/channels.ts`
     defines delivery capabilities. `lib/login-delivery.ts` rechecks queued
     delivery. `app/auth/verify/route.ts` displays a masked confirmation on GET.
     Same-origin POST and `app/auth/SignInCodeForm.tsx` use the same atomic verifier.
   - **Passkeys.** `app/actions/passkeys.ts` calls `lib/passkeys.ts` for WebAuthn
     sign-in, enrollment and identity checks. `components/auth/PasskeyButton.tsx`
     handles the browser prompt and conditional autofill. `lib/passkey-origin.ts`
     derives the relying party from `NEXT_PUBLIC_APP_URL`.
     `app/actions/signin-settings.ts` owns administrator configuration.
   - **Shared boundaries.** `lib/safe-redirect.ts` bounds redirects. Only email
     LOGIN proof for `INITIAL_ADMIN_EMAIL` can bootstrap. `lib/login-claims.ts`
     limits RSVP linking and dashboard claims to verified, unambiguous matches.
     Co-host acceptance requires proof of the invited email.
3. `lib/session-user.ts` wraps the current-user lookup in `React.cache()` for
   Server Component reuse. `lib/account-deletion.ts` owns account deletion;
   `lib/account-export.ts` owns the self-service data export (#346), served
   only for the session's own account by `app/api/account/export/route.ts`.
   The export selects explicit fields; a new user-linked model or column that
   belongs to the account must be added there, and credentials, other people's
   data and internal row IDs stay out.
4. Host and administrator mutations must use guards from `lib/auth-guards.ts`.
5. Public event draft/visibility/password/token decisions belong in
   `lib/eventAccess.ts` (drafts return `"not-found"` to everyone except their
   host, co-host, or moderating admin).
6. Guests edit an RSVP through its edit token; do not substitute host sessions
   or publicly visible RSVP fields for that authority.
7. User-content create/edit mutations call `assertCaptcha()` from `lib/captcha.ts`.
   Turnstile tokens are action-bound, passed directly with the protected mutation,
   and verified server-side. Never route them through shared browser state such as
   a cookie. Only administrators bypass this boundary; authenticated hosts and
   co-hosts remain protected.

### Event and RSVP flow

- Event reads begin in `app/e/[slug]/page.tsx`; the colocated `event-page-data.ts`
  reads the event and builds the client payload. Every `/e/[slug]` page must check
  access against the same read that supplies the event and its content. Checking one
  read and loading content with another lets an old permission release newer private
  data. Only short lists (invited guests, pending requests and the visitor's own RSVP)
  are read after the check.
  The two CSV routes share `csv-export.ts`.
- `components/event/EventPage.tsx` owns the optimistic event copy, the shared
  visitor name and layout. Each file in `components/event/event-page/` owns its
  section's drafts, dialogs and server calls. `GuestListFilter.tsx` coordinates the
  dedicated guest list from `components/event/guest-list/`.
- `components/event/SettingsPage.tsx` is the settings shell. Each panel file in
  `components/event/settings-page/` exports the hook that owns its state, and the
  shell calls it, because a panel unmounts when the host opens another section.
- Event link metadata is built by `lib/event-social.ts`; `app/e/[slug]/layout.tsx`
  supplies the privacy-safe fallback used by not-found routes, while the
  colocated `opengraph-image.tsx` and `twitter-image.tsx` routes render
  privacy-gated social artwork from current event data.
- Access-granted event routes share their background and animated effects through
  `components/event/EventAtmosphere.tsx`, which composes `ThemeBackground` and
  `ParticleLayer`; event routes resolve persisted effect fields through the
  server-only `lib/effect-catalog.ts#resolveEventEffect` (custom library
  mixtures) and the pure `lib/effects.ts#resolveEffectConfig`. Public event sections use
  `components/event/event-page/EventCard.tsx` as their semantic surface.
- New and existing RSVP flows use `app/e/[slug]/rsvp/page.tsx` and
  `components/rsvp/`; RSVP response labels and controls are centralized in
  `components/rsvp/status.tsx`.
- Guest-facing list/count presentation is resolved by `lib/guestRsvpDisplay.ts`
  for both the event card and the dedicated guest list, with independent names
  and count per row (Going, Maybe, Can't make it, Invited). Host/co-host views
  always resolve to full reply lists and exact counts. `GuestRsvpDisplaySettings`
  is the Display options choice table. These preferences do not change the
  access boundary in `lib/guestList.ts` or RSVP collection; the one data rule they
  add is `lib/guestList.ts#invitedGuestsForViewer`, which decides how much of the
  Invited row (names only, or a count) a guest's payload may carry, and
  `stripHostOnlyEventData` empties it whenever the guest list is not public.
- Event mutations are split by domain under `app/actions/event/`: RSVP,
  check-ins/walk-ins, settings, invitations, co-hosts, polls, potluck, comments,
  blasts, custom questions, and email previews/tests.
- `lib/slug.ts` generates readable Public addresses and opaque Unlisted/Private
  codes. `app/actions/event/urls.ts` owns host/co-host URL edits and visibility
  decisions, with database uniqueness and compare-and-set writes. Nullable
  `Event.slugRandomCode` records generated-code provenance; signed, expiring
  previews in `lib/event-url-proof.ts` establish newly generated codes without
  reserving addresses. Existing addresses are never automatically rewritten.
  `EventUrlSettings.tsx` renders the editor and explicit guessability/link-break
  decisions. Retired routes receive no redirect; event access still belongs to
  `lib/eventAccess.ts`.
- Poll votes and potluck claims use server-resolved RSVP/account identities,
  with per-parent PostgreSQL row locks for single-choice replacement and claim
  capacity. Client payloads receive only per-viewer `isMine` flags, not account
  ownership ids. Historical rows are preserved without guessed RSVP ownership.
  `PollVote.rsvpId` and `PotluckClaim.rsvpId` are nullable foreign keys that
  cascade from the RSVP, so deleting an RSVP needs no extra cleanup and a write
  for an RSVP deleted mid-request fails (#982). Anonymous, account and host rows
  keep a null `rsvpId`.
- Potluck items are visible read-only before RSVP, with non-mine claimer names redacted in `lib/guestList.ts#stripHostOnlyEventData` whenever `guestListVis` hides the guest list, and claiming strictly requires an approved `GOING` RSVP (hidden/disabled when `Event.rsvpEnabled === false`).
- Polls enforce `effectiveRequireRsvp = event.rsvpEnabled && poll.requireRsvp` (`Poll.requireRsvp` defaults to `true`, requiring an approved `GOING` or `MAYBE` RSVP); when open (`requireRsvp === false` or info-only `Event.rsvpEnabled === false`), un-RSVP'd viewers who pass `resolveEventAccess` and Turnstile CAPTCHA receive an `HttpOnly` browser voter cookie (`lib/poll-voter-token.ts`) hashed into `PollVote.voterTokenHash` (linked to their `RSVP` if they later respond).
  Every guest action that adds participation (votes and write-ins on open and
  RSVP-required polls, potluck claims, comments) passes
  `lib/eventAccess.ts#canGuestParticipate`: a published event and a granted
  `resolveEventAccess`, including for guests with active RSVPs; hosts and
  co-hosts skip it for votes, write-ins and claims (#979). `GateEvent.rsvpEnabled`
  is required, so every gate caller (including `/e/[slug]/calendar.ics`, which
  also 404s cancelled events) lets info-only events ignore dormant RSVP
  credentials; those use the open-response CAPTCHA/rate-limit path. Removing your
  own vote or claim is the exception: `app/actions/event/shared.ts#findOwnedRsvpIds`
  (edit token or linked account), the account itself or the voter cookie proves
  ownership, with no publication or gate check, on any non-DELETED event. Write-ins do
  not create a voter cookie. `lib/guestList.ts#stripHostOnlyEventData` redacts
  non-mine voter names and all creator names when `hideVoters` is set or the
  viewer cannot see the guest list; poll vote/retraction/write-in activity uses
  the same guest-list identity gate through `canViewActivity` (#952). Poll
  activity rows carry a nullable `ActivityEvent.pollId` (SetNull, no backfill),
  and `lib/guestList.ts#projectActivityForViewer` is the one typed projection both
  activity feeds (`/e/[slug]` and `getDashboardActivity`) apply: for guests it
  drops vote/retraction rows whose poll hides voters or cannot be identified and
  clears write-in actors on them, and for everyone it strips `pollId`/`poll` (#980).
- `lib/public-name.ts` is the one source of the names guests see for accounts:
  the profile name, else the part of the email address before the @, else a
  fallback, never a phone number. New rows store that name. Older rows may hold
  an address or number as the author, so `projectActivityForViewer`,
  `stripHostOnlyEventData` and `serializeGuestRsvp` mask it on read for guests.
  Text that people wrote is not changed. Hosts, co-hosts and moderating
  administrators get the stored names. Dashboard cards carry no email address
  for anyone.
- Info-only events (`Event.rsvpEnabled = false`, #843) operate as flyer pages without collecting RSVPs: `/e/[slug]/rsvp`, `/e/[slug]/guests`, `/e/[slug]/guests.csv`, RSVP mutations/contact proofs, RSVP token/account `PRIVATE` access bypasses in `lib/eventAccess.ts`, check-ins/walk-ins, invitations, blasts, reminders, and potluck are disabled/redirected while preserving any pre-existing RSVP rows if toggled off later. Hosts and co-hosts may still erase those dormant RSVPs, singly (`deleteRsvpAsHost`) or all at once from Settings (`deleteDormantRsvps`, #954; their RSVP-linked `PollVote` and `PotluckClaim` rows cascade, #982). `deleteDormantRsvps` locks the event row and re-checks `rsvpEnabled` in the deleting transaction, so turning RSVPs back on either waits for it or makes it refuse (#982). Comments (`Comment.voterTokenHash`) and custom questionnaires (`QuestionnaireSubmission` / `QuestionnaireAnswer` via `submitQuestionnaireResponse` and `/e/[slug]/questionnaire.csv`) open to viewers who pass `resolveEventAccess` (including password-unlocked `PRIVATE` events), Turnstile CAPTCHA, and rate limits; `app/e/[slug]/event-page-data.ts#buildEventPayload` strips `passwordHash` and `voterTokenHash`, and the page ships only the viewer's own questionnaire submission.
- Questionnaire fields (`RSVPField`, `lib/rsvp-fields.ts`, #786) support `PHONE`, structured international `ADDRESS`, and scrollable/linked `TERMS` alongside `TEXT`/`TEXTAREA`/`SELECT`/`CHECKBOX`, optional helper `description` blurbs, `goingOnly` RSVP filtering, and starter templates. Questionnaire `PHONE` answers stay strictly separate from `RSVP.guestPhone`, contact verification (`RsvpContactChallenge`), `User.phone`, and notification delivery (`lib/notifications/resolve.ts`). `guests.csv` and `questionnaire.csv` expand `ADDRESS` questions into six mail-merge columns with SEC-16 neutralization (`lib/csv.ts`).
- Shared validation belongs in `lib/schemas.ts`; shared authorization belongs
  in `lib/auth-guards.ts` or `lib/eventAccess.ts`. Rules a Client Component also
  needs live in zod-free modules the schemas build on (`lib/event-slug.ts`,
  `lib/http-url.ts`, `lib/terms-config.ts`), so zod never ships to the browser.
- Client submissions request fresh Turnstile tokens through
  `components/ui/CaptchaProvider.tsx` and carry each token on that same server
  action or upload request; server actions and upload routes enforce them through
  `lib/captcha.ts`. The provider serializes widget execution while allowing
  already-verified requests for different actions to remain concurrent. Deletes
  and low-risk state toggles are outside this user-content boundary.
- `lib/rsvp-contact-proof.ts` owns public RSVP contact verification. Requests use the
  same flow for new and invited contacts without looking up submitted contacts in
  guest records. Separate `RsvpContactChallenge` rows hold expiring codes and
  receipts; they grant no account or notification authority. `RsvpFlow` verifies
  every supplied contact, returns for review, and requires explicit confirmation.
  The RSVP transaction consumes the receipts and matches only current event
  contacts under the shared invitation locks; account ids and historical delivery
  addresses never authorize an invitation. Existing invitation contacts are preserved.
- `lib/rsvp-service.ts` owns guest RSVP rules and transactional saves for public
  creation and private-token edits. `lib/capacityLock.ts`
  holds a PostgreSQL transaction advisory lock per event; rule/state reads,
  capacity checks, answers and companion writes use its transaction client.
  Lock contention or transaction abort cannot bypass this boundary. The same lock
  is the event's questionnaire lock (#982): question edits (add, update, delete)
  take it, and every answer write (guest RSVPs, `updateRsvpAsHost`,
  `submitQuestionnaireResponse`) re-reads the questions and re-checks its
  answers inside it, so an answer never commits under a definition it was not
  checked against. First-response
  activity and notifications start after commit. Organizer overrides stay in the
  authenticated actions.
- `lib/phone.ts` owns phone punctuation normalization without country inference.
- `lib/invitation-draft.ts` owns the strict invitation syntax, contact
  normalization, and name validation shared by clients and server actions.
  The host composer works on editable rows: `lib/invitation-draft-rows.ts` owns
  the row reducer, structural undo, duplicate skipping, and per-row validation;
  `lib/invitation-paste.ts` (client-only, lenient) turns pasted lists into rows;
  `lib/invitation-spreadsheet.ts` parses CSV/TSV, suggests name/contact column
  mappings, and imports with the host-confirmed mapping. `HostBar` owns the draft
  so closing the Invite dialog keeps it until the page reloads;
  `components/event/InvitationComposer.tsx` and `components/event/invitations/`
  render the add → review → send steps.
- `lib/invitation-recipients.ts` validates bounded recipient inputs and resolves
  names and prior-invitation status from the current event only. `RSVP.guestName`
  is the event-scoped name authority; host invitation names never update
  `User.name`, and previews do not query account profiles.
- Invitation delivery requires a matching current same-channel RSVP contact.
  Historical `Invitation.rsvpId` links confer no credential authority: missing,
  mismatched, dangling, or cross-event links produce conflicts.
  `app/actions/event/invites.ts` serializes recipient preparation with a
  PostgreSQL transaction advisory lock shared by host and guest sends. Every
  host send (the invitation composer and guest-list Resend) carries a reviewed
  name and status from `previewGuestInvitations`.
  Resolution, reviewed-name/status checks, and record creation happen inside
  that transaction; email/SMS delivery happens after it completes. See
  [ADR 0001](docs/engineering/decisions/0001-invitation-recipient-identity.md).

### Themes, effects, and email

- `lib/notifications/` owns shared outbound notification policy and delivery
  outcomes. `channels.ts` is the single-source `ChannelDescriptor` registry for
  registered channels (`CHANNELS`: `email`, `sms`, `telegram`, `signal`, `apprise`),
  verifiable proof channels (`VERIFIABLE_CHANNELS`), supported operations,
  `adapterKinds`, permitted rendered payload fields (`projectPayloadFields()`, `projectAppriseTierPayload()`),
  post-render `shared`-tier privacy enforcement (`assertSharedPayloadSafe()`),
  destination normalization, and masking. `event-update.ts` resolves the existing
  event audience and `RsvpContact` records (including linked accounts); `dispatch.ts` routes through registered
  channel adapters.
  `transport.ts` bounds provider concurrency and deadlines. Result-bearing
  adapters in `lib/email.ts`, `lib/sms.ts`, `lib/notifications/apprise-adapter.ts`, and `lib/notifications/push.ts`
  preserve service-specific rendering, and `lib/notifications/apprise-adapter.ts`
  enforces per-operation payload-field projection for Telegram and Signal;
  all adapters stop fallback after accepted or uncertain submissions. Only aggregate
  feedback crosses the host action boundary. `lib/rsvp-contacts.ts` and `prisma/seed.ts`
  use `RsvpContact` as the event authority and mirror email and SMS to `RSVP.guestEmail`/`guestPhone` inside
  the same transaction during the compatibility period.
  `preferences.ts` resolves which channels each message type may use (event row, then
  profile row, then profile default) and `deliveryRoutes()`: every proved destination
  gets its own copy and unproved ones share one message. `resolve.ts` treats event
  RSVP contacts as eligible (requiring event bindings for `signal` and `telegram` and active bot proof for `telegram`,
  and linked account ownership + active selection/binding for `apprise`), pauses
  contacts whose proof was revoked or bound to an earlier `botId`, and reports which
  destinations are proved. `service.ts` handles RSVP confirmations/decisions,
  organizer alerts (organizer eligibility comes from the event's alert switches,
  verified connections, and selected personal Apprise endpoints), and reports which channels the site offers. `lib/reminders.ts`
  queries due channel-neutral schedules before loading recipients and consumes each
  occurrence before dispatch.
  Date edits, schedule edits and claims share a per-event advisory lock; start-time
  edits rearm future offsets and consume elapsed ones. Ordinary reminders target
  approved Going/Maybe guests; nudges retain unanswered-invitation contact rules (never routing to uninvited personal Apprise endpoints). `manage.ts` owns account/RSVP-token
  authorization, versioned preference writes, destination challenges (restricted to `VERIFIABLE_CHANNELS`, including
  stateless Telegram `/start` + `getChat` private-chat verification bound to `botId`),
  and connection removal, and builds its read model from the same resolvers producers
  use. `lifecycle.ts` retires proof on sign-in contact changes and purges old
  challenges. Connections never confer event access.
  `app/actions/notifications.ts` exposes minimal, masked management DTOs;
  `app/e/[slug]/notifications/page.tsx` is the private guest management entry
  point and seeds the editor from its authorizing server read.
  `components/notifications/` renders the choice table and contact lists from the
  shared settings `Toggle`/`Section` controls. Manual blasts in
  `app/actions/event/blasts.ts` resolve the `updates` preference for each guest, retain their filtered/paged audience, and return aggregate
  dispatcher outcomes. Invitations and authentication retain separate delivery paths.
  See [ADR 0003](docs/engineering/decisions/0003-unified-notifications.md) and
  [ADR 0008](docs/engineering/decisions/0008-apprise-notifications-and-v3-channels.md).
- `lib/theme.ts`, `lib/fonts.ts`, and `lib/effects.ts` define web theme options; `lib/theme-presets.ts` holds the built-in preset and accent data.
  `resolveTheme()` derives every readable text color (card text, `accentText`,
  `status`, and hero text) from the event's own colors using the
  pure contrast helpers in `lib/theme-contrast.ts`;
  `tests/lib/theme-contrast-sweep.test.ts` enforces the contrast contract.
  [docs/engineering/design-language.md](docs/engineering/design-language.md) is
  the source of truth for how UI uses them: principles, shared components and
  patterns every screen follows.
- Background effects (#825): `lib/effects.ts` is the pure, client-safe model —
  the 19 built-in sets, Amount (density only), Size, Speed, Up/Down/Random
  movement, the reserved `custom` source and shape checks for library ids.
  `lib/effect-particles.ts` builds the particle paths `ParticleLayer` animates.
  The local icon library is fixed application data: artwork under
  `public/effects/library/<collection>/<version>/` and its manifest,
  provenance and four-language CLDR labels/keywords in `lib/effect-catalog-data/`.
  `lib/effect-catalog.ts` (`server-only`) is its only reader: it loads the data
  once per process, checks membership, resolves stored ids to trusted sprite
  paths and runs the search; `lib/effect-catalog-shared.ts` holds the small
  client-safe types. `app/api/effects/search/route.ts` is the host editor's
  authorized, rate-limited, uncached search endpoint. No icon or translation
  service is contacted at runtime. `EventTheme.effectIconIds` and
  `effectMovement` persist a mixture and its movement through `saveEventTheme`;
  the editor is `components/event/settings-page/EffectsPanel.tsx`.
- `app/fonts.ts` builds the theme fonts. Roboto uses the licensed local asset in
  `app/font-files/`; the other families use `next/font/google` at build time.
- `lib/email-theme.ts` is the only web-theme-to-email degradation boundary.
  `resolveEmailTheme()` derives the email's readable colors (`linkColor`,
  `linkColorDark`, hero text and the avatar initial) on email surfaces with the
  same `lib/theme-contrast.ts` helpers; templates only read its fields.
  `tests/lib/email-preset-sweep.test.tsx` enforces the email contrast contract.
- `emails/registry.tsx` defines template metadata/defaults and assembles sample
  previews; `emails/templates/` contains the renderable templates.
- `lib/email-settings.ts` merges saved template overrides.
- `lib/email.ts` selects SMTP, Cloudflare, or development delivery, requires provider
  acknowledgements (throwing callers receive safe delivery errors), and renders
  through `emails/render.ts`. Notification call sites resolve recipient locales
  explicitly; background work does not depend on request cookies. Default copy
  is localized before existing administrator overrides are applied. Host-written
  content and administrator overrides remain verbatim.
- `lib/smtp-transport.ts` owns the SMTP connection boundary for delivery, admin tests and
  recovery. It requires TLS and an advertised password authentication mechanism before
  authenticating. Explicit anonymous relays can submit without authentication.
- `lib/delivery-diagnostics.ts` records bounded, best-effort provider outcomes
  in PostgreSQL (`DeliveryDiagnostic`, 24-hour / 200-row window, fire-and-forget
  `750ms`/`250ms` transaction timeouts, hourly pruning, `AT TIME ZONE 'UTC'`
  projection on reads), covering email, SMS, Telegram, Signal and personal push across direct
  sends, notification batches, and admin/host test sends.
  The admin Notifications tab reads only typed diagnostic metadata through
  admin actions. A separate admin action checks saved SMTP settings over TLS without
  sending a message.
- `lib/delivery-policy.cjs` (with `lib/delivery-policy.d.cts`) is the shared
  side-effect-free CJS boundary governing effective email/SMS provider selection,
  explicit replacement precedence, retired transport blocking, secret validation,
  and admin continuity rules across both Next.js runtime code and standalone CLI
  scripts (`scripts/check-v3-readiness.cjs`). It builds on `lib/gateway-policy.cjs`
  (Apprise gateway validation) and `lib/network-policy.cjs`, which the runtime uses too.
  Its SMTP policy validates credential pairs and limits inherited credentials to their
  configured relay. Delivery settings save the host with database credentials under the
  login configuration lock.
- `lib/network-policy.cjs` decides which Apprise hosts may use plaintext HTTP and
  validates Apprise URLs and credentials. Cloudflare Email REST API sends do not
  follow redirects.
- `lib/legacy-notification-config.ts` and `app/actions/legacy-cleanup.ts` manage
  status inspection, non-fallback test-to-unlock verification, and lock-guarded
  cleanup of retired Cloudflare Email Worker and direct Twilio database keys.
- `lib/apprise/` owns transport to the optional, digest-pinned Apprise API
  sidecar (see the canonical `caronc/apprise:2.4.0` digest in `docker-compose*.yml`)
  (`profiles: ["apprise"]`, isolated on the `notify` Docker network with
  no path to PostgreSQL, a read-only non-root runtime, strict Host checks and SSRF-hardening env defaults including pinned
  `LOG_LEVEL: ERROR`): `config.ts` enforces DB-over-env precedence, endpoint-bound
  Basic Auth credentials (bound to the normalized active URL), and
  literal-hostname `https://` policy; `client.ts` runs `GET /status`, `GET /details`
  (`Accept: application/json`), and single-URL `POST /notify` through the shared
  `TransportContext` with `X-Apprise-Log-Level: error`, `redirect: "error"`,
  a 64 KiB notify response cap, strict response envelope validation, and
  conservative ADR 0008 outcome mapping;
  `capabilities.ts` caches server schema support for configuration, enrollment, and new personal-destination selection (rechecked under the shared configuration lock against live sidecar identity; existing same-scope selections remain retained). Delivery never depends on that cache.
  `provider-registry.cjs` owns personal service schemas, fields, recipient keys, privacy tiers, roles and sign-in aliases across browser, runtime and readiness checks.
  `builders.ts` provides structural single-recipient builders for Telegram
  (`tgram://`) and the eight reviewed fixed-origin personal providers (`discord`,
  `pushover`, `ntfys://ntfy.sh/{topic}`, `slack`, `pushbullet`, `telegram`, `gchat`, `prowl`)
  while rejecting `cc`/`bcc`/`to`/`redirect`/`verify`/retry overrides;
  `telegram.ts` owns `getMe` bot identity locking (`telegram_bot_id` /
  `telegram_bot_username`), same-`botId` token rotation vs. different-`botId`
  enrollment/binding revocation, `getChat` (`chat.type === "private"`) enforcement,
  and admin test delivery (surfaced in `app/(app)/admin/tabs/NotificationsTab.tsx`).
- `lib/apprise/gateways.ts` validates server-bound Signal, SMS, and email gateway configuration and builds single-recipient requests. `app/actions/gateways.ts` and `GatewaySettings.tsx` expose admin-only configuration and tests on the unified Notifications tab. `lib/notifications/push.ts` owns all-role reviewed personal provider enrollment (including exact HTTPS origins checked by the provider registry under [ADR 0012](docs/engineering/decisions/0012-admin-approved-notification-origins.md)), verification, Profile/RSVP/organizer selection, revocation, post-queue authorization, tier payload projection, and fail-closed `assertSharedPayloadSafe()` enforcement across notification categories. `PersonalPush.tsx` receives only display metadata, tier classification, and opaque IDs. `scripts/check-migration-parity.sh` verifies the migration chain against Prisma in preflight and CI.
- `lib/sms.ts` owns Apprise SMS delivery (`SMS_PROVIDER=apprise`); direct Twilio
  REST delivery and inbound SMS reply webhooks are retired.
- `scripts/v3-migrations.cjs` owns the v2.2.1 floor, v3 upgrade name (immutable once v3.0.0 is published) and rejected development histories. Docker and npm use the same migration runner. It takes a schema snapshot whenever an existing database has a pending migration and no unresolved one. The snapshot is mandatory for this upgrade and best-effort afterwards. Before this upgrade it also probes the migration's table locks, so a busy database stops startup before Prisma records a failure. Secret conversion retains its own snapshot.
- `scripts/check-v3-readiness.cjs` runs before `migrate-db.js`
  in a read-only PostgreSQL transaction to verify migration floor boundaries,
  legacy identity integrity, encrypted secret readability, and surviving
  administrator sign-in continuity (`RSVP_V3_ACCEPT_NO_ADMIN_ROUTE=1` overrides
  only the missing-admin-route gate). When the v3 upgrade is recorded as
  unfinished, it checks whether the upgrade is still running, complete, absent or
  unclear, and prints the matching advice. It never repairs anything itself.

### Files and background work

- Uploads enter through `app/api/upload/route.ts` and are served only through
  `app/api/uploads/[filename]/route.ts`. `lib/upload-path.ts` validates stored
  image references for action schemas, `components/ui/UploadedImage.tsx` and
  social artwork; malformed historical paths never reach the image loader.
- `lib/uploads.ts` owns upload accounting, the fixed per-account quota and file
  reclamation. `Upload` tracks new files; existing disk files have no guessed
  owners. Image assignment and reclamation share a PostgreSQL advisory lock.
  Reference changes commit before files are released; current cover/avatar
  references preserve shared files. Daily cleanup reclaims unattached files
  after 24 hours. See [ADR 0005](docs/engineering/decisions/0005-upload-lifecycle.md).
- `lib/public-events.ts` owns the landing feed's future/public/published/password
  gates and anonymous count presentation. Admin user/event reads use bounded
  pages; user search and role/status filters run in PostgreSQL before pagination
  (`lib/admin-pagination.ts`). Comment moderation uses the organizer guard and
  removes a selected comment subtree in one SQL statement. Event reads exclude
  redundant comment activity previews before serialization, so moderation cannot
  leave deleted text in the client payload.
- `lib/backup.ts` and `app/api/admin/backups/[filename]/route.ts` own ordinary
  backup creation/listing/download behavior (writing `.partial` dumps with mode
  `0600` via `wx` before atomic rename and cleaning up partial files on error). Manual and scheduled callers
  own primary failure logging via `lib/backup-error.ts`. The service logs
  independent cleanup and best-effort maintenance failures. Manual actions
  return safe results to the admin client. `scripts/pre-migration-backups.cjs`
  shares startup retention and metadata listing between migration tooling and
  the admin list: seven schema snapshots and seven secret-recovery snapshots,
  rotated only after a successful dump. Migration snapshots are read-only in
  the admin UI; download/delete routes do not accept their nested identifiers.
- `instrumentation.ts` starts the in-process scheduler only in the Node runtime,
  stops cron on termination signals, and leaves request draining and exit to Next.js.
  Its `onRequestError` export is the server-error logging hook (see Request IDs).
- Backups stay on the app server; offsite copies are operator-managed (see
  `docs/admin/admin.md#keeping-copies-off-the-server`).
- `lib/cron-scheduler.ts` and `lib/cron-lock.ts` coordinate reminders, account
  deletion, rate-limit cleanup, diagnostics pruning, and scheduled backups with
  owner-scoped PostgreSQL `CronLock` leases.
- `data/uploads/` and `data/backups/` are runtime data, not source files.

## Data-model groups

The Prisma schema is organized around:

- identity and access: `User`, `SignInMethod`, `AccountLoginIdentity`, `Passkey`,
  `AuthTransaction`, `AuthFlow`, `AuthFailure`, `MagicToken`,
  `Session`, `WelcomeReference`, `HostInviteCode`, `AdminRecoveryCode`;
- events and presentation: `Event`, `EventCoHost`, `EventTheme`, `ThemePreset`,
  `EventInfoSection` (host-alert event toggle consolidated onto `Event.hostAlertsEnabled`);
- attendance: `RSVP`, `RsvpContact`, `PlusOneGuest`, `RSVPField`, `RSVPAnswer`,
  `QuestionnaireSubmission`, `QuestionnaireAnswer`, `Invitation`;
- collaboration: `EventUpdate`, `Comment`, `PotluckItem`, `PotluckClaim`,
  `Poll`, `PollOption`, `PollVote`;
- operations: `SystemConfig`, `CheckIn`, `ActivityEvent`,
  `RateLimit`, `CronLock`, `DeliveryDiagnostic`, `CoHostInvitation`, `Upload`.

Inspect `prisma/schema.prisma` before changing persistence or relations. A
schema change normally requires a migration, updated tests, documentation, and
the full preflight.

## Deployment and development files

| File                           | Intended use                                                                                                                                                                                         |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Dockerfile`                   | Multi-stage production image using Next.js `standalone` (`node server.js`), a lockfile-closure-pruned tools tree (`scripts/prune-runtime-tools.cjs`), Alpine upgrades, and no npm/npx/corepack/yarn. |
| `scripts/docker-entrypoint.sh` | Repairs only the uploads/backups bind mounts, then drops permanently to the application UID before startup.                                                                                          |
| `docker-compose.yml`           | Full locally built self-hosted stack.                                                                                                                                                                |
| `docker-compose.override.yml`  | WSL development override: disables the app service, binds service ports to loopback, and uses disposable named volumes.                                                                              |
| `docker-compose.release.yml`   | Self-hosting from the published GHCR image.                                                                                                                                                          |
| `docker-compose.dev.yml`       | Build the current `main` branch directly from GitHub.                                                                                                                                                |

`.github/workflows/release.yml` publishes GHCR images for owner-published
releases. It first requires the reusable CI and native AMD64/ARM64 container-QC
workflows from the same commit. Every checkout verifies the event SHA; unsuccessful
validation blocks publication. Both the initial actor and the rerun initiator must be the repository
owner; package-write permission is scoped to that guarded publishing job.
That job builds nothing: `scripts/promote-candidates.sh` pushes, by digest, the
per-architecture OCI archives that the same run's Container QC built, scanned
and tested, then tags an index of exactly those two digests (#978).
Repository Actions execution policies are configured separately from this YAML.
`scripts/release-image-tags.cjs` validates release names and selects exact-version
tags; only stable releases receive minor-version and `latest` aliases. The
metadata action's implicit `latest` behavior is disabled. Release-note drafts
live in `.github/release-notes/` and do not publish releases by themselves.

`.github/workflows/dependabot-auto-merge.yml` is the sole automatic dependency
merge entry point. It uses `pull_request` (GitHub blocks `pull_request_target`
on public repositories by default), explicitly checks out and verifies the PR's
base SHA, runs that trusted code with scoped repository write
permissions, verifies pinned Dependabot metadata, and delegates eligibility and
head-bound enrollment/ready merging to `scripts/dependabot-auto-merge.cjs`. It executes no PR
code or dependency installs. GitHub's required CI/container/CodeQL rules and
up-to-date branch requirement remain the merge authority; majors and Actions
updates require manual review. See `docs/admin/local-development.md`.

Document HTML and React Server Component responses contain request-specific CSP
nonces and must not be cached or replayed by a reverse proxy or CDN. Static
assets under `public/` and `_next/` may keep ordinary long-lived asset caching.
`next.config.ts` is the source of truth for the `private, no-store` response policy
on guest CSV, questionnaire CSV, event calendar ICS, and admin backup download paths, including
denied and missing responses.

`.nvmrc` is the exact local Node selection. `package.json` expresses the
compatible Node/npm range. Repository scripts normalize WSL temporary paths,
load nvm, and select `.nvmrc` so they work from noninteractive Codex shells.
The first-run browser check preserves an already-matching active runtime (including
CI's `actions/setup-node` selection), falling back to nvm without auto-selection
only when needed. `.nvmrc` remains its version authority.

## Test map

| Path/config                                                          | Scope                                                                                                                                                     |
| -------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tests/actions/`, `tests/api/`, `tests/auth/`, `tests/lib/`          | Fast Vitest unit and route/action tests.                                                                                                                  |
| `tests/unit-network-guard.ts`, `tests/unit-locale-fallback-guard.ts` | Unit setup guards: a test fails on an unmocked `fetch`, or when a language lookup falls back to English because its database mock lacks the query (#984). |
| `tests/components/`, `vitest.components.config.ts`                   | Browser-like component tests.                                                                                                                             |
| `tests/integration/`, `vitest.integration.config.ts`                 | PostgreSQL-backed integration tests.                                                                                                                      |
| `tests/e2e/`, `playwright.config.ts`                                 | End-to-end public/auth/host flows.                                                                                                                        |
| `tests/regression/`                                                  | Root-cause-specific bug and security regression guards.                                                                                                   |
| `scripts/agent-check.sh`, `scripts/lib/agent-check-helper.cjs`       | Quiet 3-tier agent verification wrapper (parallel static gates, git-diff targeted tests with fallback, JSON counts, preflight).                           |
| `scripts/setup-cloud-env.sh`                                         | Shared idempotent cloud bootstrap (`.nvmrc` Node, profile/PATH persistence, lockfile-stamped `npm ci`, Chromium detection).                               |
| `scripts/preflight.sh`                                               | Local CI orchestration with isolated PostgreSQL.                                                                                                          |
| `scripts/playwright-image.cjs`                                       | Resolves the exact Docker browser image from installed Playwright for both Docker entry points.                                                           |
| `scripts/check-playwright-docker.sh`                                 | Shared CI/preflight Chromium smoke test using the resolved browser image.                                                                                 |
| `.github/workflows/container-qc.yml`                                 | Reports the required `Container QC` summary and runs selected native image checks without publishing.                                                     |
| `scripts/container-qc-plan.sh`                                       | Classifies the PR test merge's changed paths to skip builds, run AMD64, or run both native architectures.                                                 |
| `scripts/container-smoke.sh`, `scripts/container-smoke.cjs`          | Disposable PostgreSQL startup, permissions, health, seed, backup restore, docs/effects, and native image-codec checks.                                    |
| `scripts/container-scan.sh`, `scripts/container-candidate.cjs`       | Checks the loaded image against its OCI archive, scans the archive with the digest-pinned Trivy image and applies the high/critical gate.                 |
| `scripts/promote-candidates.sh`, `.trivyignore.yaml`                 | Release publication of the tested archives by digest; accepted image findings with package, statement and review date.                                    |
| `scripts/upgrade-rehearsal.sh`, `scripts/upgrade-rehearsal/`         | Previous release → candidate upgrade and rollback rehearsal on an internal network with a capture transport.                                              |

`scripts/upgrade-rehearsal.sh` resolves the baseline release and the expected
migrations from Git, seeds the baseline through its own server actions (called
by `action-client.cjs` from a sidecar of that same image), upgrades, and
rehearses rollback paths. `expected-rewrites.json` is the source of truth for
intentional rewrites of existing data; `scenarios/` holds one seed/check module
per baseline range and `candidate.cjs` the checks versioned with the current
code. Container QC runs both native builds, QEMU checks, and the rehearsal for
manual dispatches and the Release gate. See `docs/admin/upgrading.md`.

`scripts/check-format.sh` is the shared check-only formatting entry point for CI
and preflight. `scripts/compose-service-image.cjs` resolves test service images
from `docker-compose.yml` without expanding environment values or including the
WSL override. CI has read-only repository permissions; it never rewrites or
pushes the submitted tree. CI and full preflight explicitly seed E2E fixtures
and use the same no-retry Playwright policy. Both run a CAPTCHA-disabled suite
then `scripts/check-turnstile-csp.sh`, which starts an isolated production server
on port 3003 with dummy keys for the blocking enabled nonce spec. Provider script
requests are stubbed in the browser; server-side Siteverify is never invoked.

## Common change routing

| Change                   | Start here                                 | Usually also inspect                                                                                         |
| ------------------------ | ------------------------------------------ | ------------------------------------------------------------------------------------------------------------ |
| Public event rendering   | `app/e/[slug]/page.tsx`                    | `components/event/`, `lib/eventAccess.ts`, theme helpers                                                     |
| RSVP behavior            | `lib/rsvp-service.ts`                      | RSVP actions, `components/rsvp/`, schemas/access                                                             |
| Guest check-in           | `app/actions/event/checkins.ts`            | guest-list route/component, `CheckIn`, activity/privacy helpers                                              |
| Host event settings      | `app/actions/event/settings.ts`            | `components/event/settings-page/`, `prisma/schema.prisma`                                                    |
| Background effects       | `lib/effects.ts`, `lib/effect-catalog.ts`  | `ParticleLayer`, `EffectsPanel`, effect search route, design docs                                            |
| Dashboard                | `app/actions/event/dashboard.ts`           | `components/dashboard/`, `app/(app)/dashboard/`                                                              |
| Authentication/session   | `app/actions/auth.ts`, `app/auth/`         | `lib/auth.ts`, `lib/session.ts`, `lib/session-user.ts`                                                       |
| Authorization            | `lib/auth-guards.ts`, `lib/eventAccess.ts` | relevant action/route and regression tests                                                                   |
| Bot protection           | `lib/captcha.ts`, `lib/captcha-types.ts`   | `components/ui/CaptchaProvider.tsx`, protected action/route calls                                            |
| Email templates/delivery | `emails/`, `lib/email.ts`                  | `lib/email-theme.ts`, `lib/email-settings.ts`, admin/host docs                                               |
| SMS / notifications      | `lib/sms.ts`, `lib/apprise/`               | `lib/apprise/provider-registry.cjs`, `lib/delivery-policy.cjs`, admin actions, `docs/admin/notifications.md` |
| Admin panel              | `app/(app)/admin/`                         | `app/actions/admin/`, config/backup/email services                                                           |
| Data model               | `prisma/schema.prisma`                     | migrations, seed, generated imports, full preflight                                                          |
| Uploads/backups          | upload/backup route handlers               | `lib/backup.ts`, path-validation tests, operations docs                                                      |
| Background jobs          | `lib/cron-scheduler.ts`                    | reminders, backups, account deletion, PG cron locks (`lib/cron-lock.ts`)                                     |
| Local workflow/CI        | `scripts/`, `WORKFLOW.md`                  | Compose files, `.github/workflows/`, admin local-development docs                                            |

## Maintenance rules

- Keep this map concise and boundary-oriented. Do not add a line for every
  component, test, migration, or asset.
- Prefer repository search within the mapped subsystem before a whole-tree
  search.
- Update this file in the same PR when an architectural boundary or entry point
  changes.
- Record lasting architectural decisions as short ADRs under
  `docs/engineering/decisions/` when the reasoning would otherwise be lost.
- Treat unreferenced files as review candidates, not automatically safe
  deletions; direct public URLs, deployment downloads, and external automation
  may not appear in static imports.

### Preset presentation

ThemePreset.presentation stores the category, validated Noto tile icon and optional
complete effect defaults. lib/theme-preset-presentation.ts narrows this small JSON
boundary, compares it by value (PostgreSQL JSONB reorders keys) and owns the single
category rule: a valid stored category, otherwise the preset's `seasonal` flag.
lib/theme-preset-data.json defines built-in defaults for seed creation; the one-time
PostgreSQL migration carries a literal copy that tests/lib/theme-preset-parity.test.ts
keeps identical. The seed syncs built-in names, colors and fonts but keeps existing rows'
seasonal flag and month, which follow the administrator's category.

The settings route resolves the stored and preset-default effect icons server-side into
localized summaries (lib/editor-icon-summaries.ts, which degrades to none if the catalog
cannot load) before passing them to the existing Effects editor. Administrator icon
searches use the same rate-limited route, with an explicit database-verified admin
session instead of an event guard.

For hosts, the applied preset's live settings are the single baseline: selecting a tile,
the customization check and Restore all use them. defaultSnapshot and originalSnapshot are
administrator reset points only; omitted legacy fields there inherit the current preset,
while explicit values, including null, survive.

Shared Dialog renders through a document-body portal, escaping backdrop-filter containing
blocks in event cards.

Personal notification health is recorded by `lib/notifications/endpoint-health.ts`. Generation-guarded updates return the new failure count to claim a single owner notice per streak. Only closed diagnostic reasons cross the transport boundary.

The administrator-only profile row routes through `lib/notifications/system-alerts.ts`. Scheduled jobs and committed role changes produce alerts. Delivery rechecks current administrator status and preferences after queueing.
