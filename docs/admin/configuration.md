---
title: Configuration
description: Environment variable reference for every subsystem.
category: Configuration
audience: admin
order: 20
---

# Configuration Reference

Set deployment variables in the `.env` file alongside your Compose file, usually `docker-compose.release.yml`. Configure passkeys in the [Admin Panel](admin.md#sign-in-methods).

---

## Table of Contents

1. [How Configuration Works](#how-configuration-works)
2. [Core Application Settings](#core-application-settings)
   - [DATABASE_URL](#database_url)
   - [SESSION_SECRET](#session_secret)
   - [ENCRYPTION_KEY](#encryption_key)
   - [NEXT_PUBLIC_APP_URL](#next_public_app_url)
   - [DISABLE_HSTS](#disable_hsts)
   - [Cloudflare Turnstile](#cloudflare-turnstile)
   - [INITIAL_ADMIN_EMAIL](#initial_admin_email)
   - [ADMIN_RECOVERY](#admin_recovery)
   - [OPEN_REGISTRATION](#open_registration)
   - [HOST_INVITE_CODE](#host_invite_code)
   - [SEED_TEST_DATA](#seed_test_data)
   - [LOG_LEVEL](#log_level)
3. [Email Configuration](#email-configuration)
   - [EMAIL_PROVIDER](#email_provider)
   - [EMAIL_FROM](#email_from)
   - [SMTP Settings](#smtp-settings)
   - [Cloudflare REST API Email](#cloudflare-rest-api-email)
4. [SMS Configuration (Apprise)](#sms-configuration-apprise)
5. [Apprise Notification Sidecar](#apprise-notification-sidecar)
6. [Upgrade Readiness Override](#rsvp_v3_accept_no_admin_route)
7. [PostgreSQL Configuration](#postgresql-configuration)
8. [Database Backup Configuration](#database-backup-configuration)
9. [Quick Reference Table](#quick-reference-table)

---

## How Configuration Works

When Docker Compose starts your containers, it loads the `.env` file and passes the variables to the `app` service. Container managers pass the stack's environment settings instead.

A restart, including `docker compose restart`, does not reload settings. Recreate the app after changing these values. In a container manager, edit the environment and redeploy. With Compose:

```bash
docker compose -f docker-compose.release.yml up -d --force-recreate app
```

> **Security:** Your `.env` file contains sensitive secrets. Never check it into a git repository.

### Environment loading for commands

Prisma commands, database seeding, startup migrations, and tests use dotenv
18.0.4 to load `.env` from the project directory. With the default loader
options, values already supplied by Docker Compose or the shell take precedence
over values in that file. The existing `.env` and Compose setup needs no changes.

The `dotenv/config` import used by Prisma and seeding still loads the file and
is quiet by default. Direct `dotenv.config()` calls, including startup
migrations, write an informational `◇ injected env` message to stderr. Set
`DOTENV_QUIET=true` in the shell to suppress it, or `DOTENV_QUIET=false` to enable
the message for imports. The legacy `DOTENV_CONFIG_QUIET` environment variable
also works.

For custom commands, dotenv 18 removes encrypted `.env.vault` loading through
`DOTENV_KEY` and the old `dotenv_config_*` command-line arguments. Use the
documented plain `.env` setup; select a custom file with `DOTENV_PATH` (or
`DOTENV_CONFIG_PATH`) in the shell or an explicit `config({ path: ... })` call.
Explicit configuration options take precedence over environment options, and
`DOTENV_*` names take precedence over their `DOTENV_CONFIG_*` aliases. The
classic parser remains the default; this project does not enable the optional
fast parser.

### Settings Priority

Some configuration fields (email provider settings, registration mode) can also be changed at runtime via the Admin Panel. When a value is set in **both** the `.env` file and the database via the Admin Panel, **the Admin Panel database value takes precedence**.

### Content Security Policy and request rendering

Each document request receives a fresh, unpredictable script nonce. The
application puts that same nonce in the request policy used by Next.js and in
the `Content-Security-Policy` response header, so framework scripts and
approved inline scripts can run while an injected inline script is rejected.
Cloudflare Turnstile remains an allowed script source when it is enabled.
The document base URL is pinned to the app origin so a hostile `<base>` element
cannot retarget nonce-authorized relative scripts.
Server-rendered wrappers pass the request nonce through `CaptchaProvider` to the
Turnstile script so optional bot protection uses the same document nonce.
Full-page responses use their request nonce; during client navigation, Next's
trusted loader may load Turnstile using the new response nonce, which
`strict-dynamic` permits without requiring it to match the original page nonce.

Because HTML and React Server Component responses contain a nonce for one
request, do not cache or replay those responses in a reverse proxy or CDN.
Static assets such as files under `public/` and `/_next/` can still use normal
asset caching.

Dynamic guest CSV (`/e/:slug/guests.csv`), calendar ICS
(`/e/:slug/calendar.ics`), and admin backup (`/api/admin/backups/:filename`)
downloads send `Cache-Control: private, no-store`, including denied and missing
responses. Configure reverse proxies and CDNs to honor these origin headers and
never store these downloads. Purge any copies already stored by a proxy or CDN
when applying this policy.

---

## Core Application Settings

### DATABASE_URL

- **Required**: Yes
- **Type**: String (PostgreSQL connection URL)

**What it does:** Connection string for the PostgreSQL 18 database. All user profiles, events, RSVPs, comments, polls, and potluck lists are stored here.

**Format:**

```env
DATABASE_URL="postgresql://username:password@hostname:5432/database_name"
```

**Docker Context:** When using `docker-compose.yml`, the app connects to the bundled `postgres` container. The `pg_data/` directory on your host persists the database across restarts.

> **Caution:** PostgreSQL 18 is required. The application will not start without a valid Postgres connection URL.

---

### SESSION_SECRET

- **Required**: Yes (the app will crash on startup if missing or too short)
- **Default**: _(none)_
- **Type**: Random string (at least 32 characters)

**What it does:** The master key used to sign and encrypt cookies generated by `iron-session`. Without it, cookies cannot be verified, preventing session hijacking.

**How to generate:**

- **Linux/Mac (Terminal):**
  ```bash
  openssl rand -base64 32
  ```
  Generates a cryptographically secure random 32-byte Base64 string.
- **Windows (PowerShell):**
  ```powershell
  [Convert]::ToBase64String((1..32 | ForEach-Object { [byte](Get-Random -Max 256) }))
  ```
- **Web alternative:** Generate via [generate-secret.vercel.app/32](https://generate-secret.vercel.app/32) or [random.org/passwords](https://www.random.org/passwords/?num=1&len=44&format=html).

> **Warning:** Changing this value will invalidate all active sessions immediately, logging out all currently signed-in users.

---

### TRUSTED_IP_HEADER

- **Required**: No
- **Default**: _(none)_
- **Type**: String (Header Name)

**What it does:** Names the one HTTP request header RSVP to Me trusts as the
client IP for abuse controls. It is a header name, not an IP address, CIDR list,
or proxy-hop count. Header names are case-insensitive. For a comma-separated
value the app uses the **last nonempty entry**, never the first. The app does not
automatically walk a chain of trusted proxies.

**When and why to set it:** Configure this for a public installation behind a
trusted HTTP reverse proxy, including Cloudflare or self-hosted Pangolin, after
verifying that the proxy sets the selected header from the visitor's connection
and that clients cannot bypass the proxy to reach the app. This enables IP limits
that catch one caller rotating email addresses, phone numbers or guest tokens.
A shared proxy/container address instead groups unrelated visitors into the same
quota. A client-controlled header lets an attacker invent fresh IPs to evade it.
Setting the variable alone does not authenticate a proxy or secure the origin.

Leave it unset for local development or direct access without a trusted proxy.
Forwarding headers are then ignored and **IP tiers are skipped**, rather than
turning loopback into one site-wide quota. Contact, account and token limits still
apply. Protection against callers rotating those identifiers is reduced; enable
bot protection and put a trusted proxy in front of a public installation. RSVPs
with no contact have no contact quota, so without trusted IP configuration their
anti-automation check depends on bot protection being enabled. Event password
attempts retain a deliberate **shared per-event** cap of 10 per 10 minutes in this
mode: one event's guests share it, but other events are independent. Registration
uses 3 attempts per normalized email per hour, not 3 registrations site-wide;
without the IP tier it does not bound invite-code guessing across many addresses.

Anonymous sign-in requests also share installation-wide limits, even when the IP tier is off. Passkeys allow 300 anonymous starts and 300 anonymous completions per minute, counted separately. Individual limits still apply. During a burst, wait for the limit to reset or use another sign-in method.

#### Cloudflare example

For `visitor → Cloudflare proxy or Tunnel → RSVP to Me`, put this in the app's
`.env`:

```dotenv
TRUSTED_IP_HEADER=CF-Connecting-IP
```

Use a proxied DNS record (orange cloud) or Cloudflare Tunnel; DNS-only records do
not provide Cloudflare's HTTP headers. Cloudflare supplies `CF-Connecting-IP` on
origin requests. Preserve that header through any internal proxy. Disable any
rule that removes visitor IP headers. Prevent direct origin access: for example,
use a Tunnel with no public app listener, or firewall the origin to Cloudflare
and use authenticated origin access. Do not expose port 3000 publicly alongside
the protected hostname. See [Cloudflare's header reference](https://developers.cloudflare.com/fundamentals/reference/http-headers/)
and [origin protection guidance](https://developers.cloudflare.com/fundamentals/security/protect-your-origin-server/).

#### Self-hosted Pangolin example

For `visitor → your Pangolin/Traefik HTTP resource → Newt/private network → RSVP
to Me`, use the header Pangolin sets from the observed client connection. For a
single proxy path whose final `X-Forwarded-For` entry is the visitor, set:

```dotenv
TRUSTED_IP_HEADER=X-Forwarded-For
```

Point the Pangolin HTTP/HTTPS resource at the app's private address and port;
restrict the app listener to that private path. Verify that the last entry is
the visitor, not Traefik, Newt or another internal proxy. Additional proxies may
append their own peer address; the app will use that final entry and visitors
will share a quota. For that topology, have the trusted proxy overwrite a
single-address `X-Real-IP` with its verified visitor IP, preserve it on internal
hops, and set `TRUSTED_IP_HEADER=X-Real-IP`. Do not set a static IP header on a
resource or copy a browser-supplied header verbatim.

If Cloudflare fronts Pangolin, follow [Pangolin's Cloudflare proxy guide](https://docs.pangolin.net/self-host/advanced/cloudflare-proxy)
first. Its Badger middleware can extract Cloudflare's visitor address and set
`X-Real-IP`/`X-Forwarded-For` downstream. Once verified on the resource serving
RSVP to Me, use `TRUSTED_IP_HEADER=X-Real-IP`; alternatively preserve
`CF-Connecting-IP` across the entire restricted Cloudflare/Pangolin path and use
the Cloudflare example. Pangolin's `server.trust_proxy` setting configures
Pangolin itself; it does not configure RSVP to Me or change this app's last-entry
rule. Never enable blanket trust of forwarded headers from arbitrary peers.

#### Apply and verify

After editing `.env`, recreate the app container to load the new environment
(use your deployment's normal Compose files; a container restart alone does not
reload `env_file`). In a container manager, edit the environment and redeploy. For the published-image deployment:

```bash
docker compose -f docker-compose.release.yml up -d --force-recreate app
```

For a native server, restart its process; for local development use
`scripts/dev-restart.sh`. Before relying on the limits, inspect the selected
header **at the app-side end of the proxy path**, using private proxy diagnostics
or a temporary local upstream; there is no public IP-debug endpoint in the app.
Use two devices on different networks and confirm different visitor addresses.
Send a request with a fabricated forwarding header through the public hostname
and confirm the trusted proxy overwrites it or appends the real visitor as the
last entry. Confirm direct origin connections are refused. Do not publish
request headers, session cookies or visitor addresses in diagnostics. A configured
but missing/empty header still resolves to loopback and shares the IP quota:
correct the proxy/header selection rather than raising the limits.

**Rate-limited surfaces** (windows start at the first attempt; later attempts,
including blocked retries, do not extend them in PostgreSQL):

| Surface                             | Always enforced                                                                                                  | Additional tier when `TRUSTED_IP_HEADER` is set                                             |
| ----------------------------------- | ---------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| Magic-link sign-in                  | Per normalized email/phone: 5 per 10 minutes                                                                     | Per IP: 20 per 10 minutes                                                                   |
| Host registration                   | Per normalized email: 3 per hour                                                                                 | Per IP: 3 per hour                                                                          |
| New RSVP                            | Per supplied normalized email and phone: 15 per 10 minutes overall and 8 per event per 10 minutes                | Per IP: 15 per 10 minutes overall and 8 per event per 10 minutes                            |
| Event password                      | Without trusted IP: shared per-event cap of 10 per 10 minutes                                                    | With trusted IP: 10 per event + IP per 10 minutes replaces the shared cap                   |
| Host guest invitations              | Per host + event: 10 per hour; max 200 recipients per request                                                    | Per IP: 15 per hour                                                                         |
| Guest invitations on private events | Per guest token: 10 per 10 minutes; per inviting RSVP: 20 per day                                                | Per IP: 30 per hour                                                                         |
| Notification destination proofs     | Per owner and per normalized destination: 5 per hour; minimum 60 seconds between owner requests                  | Per IP: 5 per hour                                                                          |
| Passkey sign-in and verification    | Signed-in: 30 per minute per user. Anonymous: 300 per minute per step shared cap; per browser: 30 per 10 minutes | With trusted IP: 120 per 10 minutes per IP per step checked before the shared anonymous cap |

On anonymous passkey starts, per-IP limits are evaluated ahead of the shared
site-wide anonymous quota whenever a trusted client IP is configured, so one
abusive IP cannot exhaust anonymous sign-ins for other visitors. Rejected starts
do not mint browser cookies.

For sign-in, code verification and registration, PostgreSQL stores a keyed
digest in each contact and IP bucket. Initial administrator setup shares the
registration limits. See [the upgrade guide](upgrading.md#authentication-counters-and-logs)
for deployment and key rotation effects. Other features have separate limits.

**Code verification (`signin-code`):** Always limited to 10 attempts per normalized email/phone per 10 minutes (`id:<digest>:signin-code`). The additional `ip:<digest>:signin-code` bucket allows 20 per 10 minutes only when `TRUSTED_IP_HEADER` is configured (SEC-45). Each token also allows at most five incorrect attempts, then retires both code and link. Codes and links share a 15-minute expiry and single-use state; resend invalidates previous tokens. These limits also apply to verification after registration. Administrator-created welcome links remain link-only with a 48-hour expiry.

> **No account enumeration (SEC-40):** The sign-in screen shows the same "check your inbox" confirmation whether or not the identifier has an account — it never reveals which emails or phone numbers are registered. For a missing link, check `auth.delivery_failed` and the provider’s delivery history. Only local development console delivery prints `[email:dev]` or `[sms:dev]` messages. Code format, unknown account, wrong code, expiration and lockout return the same error.

Registration returns the same confirmation for new and existing accounts. Names
and host privileges are applied only after the recipient verifies the short-lived
link or code; invite-code usage is consumed at that point. Profile contact-change
requests also use a generic confirmation and rate limits. Co-host invitations
require a separate normal sign-in and explicit acceptance by the invited account.
All authentication-link redirects use `NEXT_PUBLIC_APP_URL`, with localhost as
the development fallback; forwarded Host headers never select the destination.

---

### Cloudflare Turnstile

- **Required**: No, but strongly recommended for internet-facing installations
- **Default**: Disabled when both values are empty
- **Type**: Cloudflare Turnstile site key and secret key

```env
TURNSTILE_SITE_KEY="your-site-key"
TURNSTILE_SECRET_KEY="your-secret-key"
```

Create a **Managed** Turnstile widget in Cloudflare and restrict it to the hostname in
`NEXT_PUBLIC_APP_URL`. Set both variables together; a partial configuration fails protected
submissions closed.

When enabled, Turnstile protects user-submitted create and edit operations across public guest,
host, and co-host pathways. This includes authentication, event creation and editing, RSVPs and
comments, invitations, messages, uploads, and profile changes. Each submission requires a fresh,
single-use token. Routine state toggles such as check-in, poll voting, potluck claiming, notification
preferences, reordering, and deletes are not challenged, except that open-poll votes without an
active RSVP identity require CAPTCHA. Administrators bypass Turnstile; hosts and
co-hosts do not.

**Open participation:** Open polls (**Require RSVP (Going or Maybe) to respond** off) and anonymous
info-only comments/questionnaires rely on Turnstile and a correctly configured
`TRUSTED_IP_HEADER` for abuse resistance. Poll voting and write-ins without an
active RSVP identity share a per-event limit of 30 actions per trusted client IP
per 10 minutes; without a trusted IP header, the limit is shared across the event
at 120 actions per 10 minutes. Shared limits remain enforced when Turnstile is
disabled, but neither a browser cookie nor a display name proves a unique person.
Clearing cookies or using another browser can establish another anonymous
identity, so these responses are not tamper-proof. Hosts needing stricter
one-vote-per-guest integrity should keep RSVP collection and the poll's RSVP
requirement enabled. Old RSVP tokens on info-only events do not grant access or
exempt responses from CAPTCHA/rate limits; non-host open-poll requests always
require a published event and the normal visibility/password gate.

The widget uses Cloudflare's interaction-only Managed mode, so most legitimate users see no prompt.
The application sends each action-bound token directly with the submission that requested it, then
validates the token server-side, including its action and hostname. This keeps overlapping uploads,
comments, and other protected operations independent while preserving Cloudflare's single-use token
requirement. Never expose `TURNSTILE_SECRET_KEY` to the browser.

---

### HEALTH_CHECK_TOKEN

- **Required**: No
- **Default**: _(none)_
- **Type**: Random string

**What it does:** Unlocks the detailed response body of the `GET /api/health` endpoint. The endpoint is public (Docker healthchecks and uptime monitors probe it anonymously), so by default it returns only a minimal liveness signal — `{"status":"ok"}` with HTTP `200` when healthy, `{"status":"unavailable"}` with HTTP `503` when not — and no internal detail.

When `HEALTH_CHECK_TOKEN` is set, requests that present the same value in the `x-health-token` header receive the detailed body instead, including the database migration state (`migrations: "ok" | "pending" | "unreachable"`) and a timestamp:

```bash
curl -H "x-health-token: <your token>" http://localhost:3000/api/health
```

When the variable is unset, every caller gets the minimal body. Requests with a missing or wrong token also get the minimal body — the status code (200/503) is the same either way, so anonymous monitoring keeps working.

**How to generate:** Use the same method as `SESSION_SECRET` (e.g. `openssl rand -base64 32`).

---

### ENCRYPTION_KEY

- **Required**: No (falls back to `SESSION_SECRET` if not set)
- **Default**: _(none)_
- **Type**: Random string (at least 32 characters)

**What it does:** Used to encrypt sensitive configuration credentials (like SMTP passwords and API tokens) at rest before saving them to the database.

**How to generate:** Use the same method as `SESSION_SECRET` to generate a separate unique key.

> **Warning:** If you set this value, do not change or delete it. Changing the key after saving credentials in the Admin Panel will make them unreadable, requiring you to re-enter them in the UI.

Saved provider credentials use versioned AES-256-GCM encryption with a random
salt for each value. Salts are generated automatically and stored with the
ciphertext; no new environment variable is needed. Startup converts older
saved credentials automatically and stops with a redacted error if conversion
cannot be completed. Preserve the existing encryption-key configuration during
upgrades, including the `SESSION_SECRET` fallback. See the
[upgrade and downgrade procedure](./upgrading.md#automatic-configuration-secret-conversion-328--339)
before reverting to an older image. Key rotation is a separate operation.

---

### NEXT_PUBLIC_APP_URL

- **Required**: Yes
- **Default**: _(none)_
- **Type**: URL string (no trailing slash)

Set the public origin people use to visit the app. It supplies the base URL for invitations, confirmations, magic links, canonical event metadata and social previews. Authentication links fall back to localhost if the setting is missing.

Use HTTPS in production. Passkeys depend on the hostname and require the exact browser origin. Before changing it, review [Sign-in Methods](admin.md#sign-in-methods) and arrange independent access for anyone who relies on a passkey.

**Examples:**

- Local testing: `http://localhost:3000`
- Private network over plain HTTP: `http://192.168.1.50:3000`. This needs [`DISABLE_HSTS`](#disable_hsts) and has limits.
- Public HTTPS domain: `https://rsvp.yourdomain.com`

> **Warning:** The `NEXT_PUBLIC_` prefix means this variable is embedded into the frontend JS code and visible in the browser source. Do not put passwords or secrets in this variable.

---

### DISABLE_HSTS

- **Required**: Only for a site opened over plain HTTP at an address other than `localhost`
- **Default**: _(unset)_
- **Type**: `"true"` or unset

**What it does:** Lets browsers keep the sign-in and language cookies over plain HTTP.

Normally the app marks these cookies for HTTPS only, and browsers drop them on an address such as `http://192.168.1.50:3000`. Nobody can stay signed in there. Set `DISABLE_HSTS="true"` and recreate the app container to allow it. The source-build `docker-compose.yml` already sets it. The release file does not.

> **Warning:** Use it only on a private network you trust, never on a site that can be reached from the internet. Anyone who can read the network traffic could take over a session.

Some things still need HTTPS or `localhost`:

- **Event passwords.** The page asks for the password again after a correct one, because the browser drops the cookie that unlocks the event.
- **Open polls and questionnaires on info-only events, for visitors who aren't signed in and have no RSVP.** The browser drops the cookie that recognizes them. Each vote or submission counts as a new visitor and can't be changed or taken back.
- **Passkeys.**
- **Copy buttons**, for example for event links and recovery codes. Select and copy the text by hand.

For everything to work, put the app behind an [HTTPS reverse proxy](installation.md#https-and-custom-domains).

Despite its name, the setting does not change the `Strict-Transport-Security` header in the release image. That header is fixed when the image is built, and browsers ignore it over plain HTTP. If you build the app from source, set the variable at build time to leave the header out.

---

### INITIAL_ADMIN_EMAIL

- **Required**: Yes for first-administrator setup
- **Default**: _(none)_
- **Type**: Email address string

**What it does:** Restricts `/setup` to the server owner's email address. With no
administrator account, the homepage opens setup. Enter your name and this email,
then verify its LOGIN magic link or paired 6-digit code to become the first admin.
Configure email delivery first; production never prints credentials in logs.
No sample data, host invite code, or open registration is needed.

The SYSTEM account does not count as an existing administrator. An existing
administrator blocks new bootstrap promotion. Email matching ignores case and
surrounding whitespace; session reads, profile changes and co-host invitations
cannot promote accounts. If no administrator remains, a fresh verified LOGIN
for the configured address can recover access. Remove this setting after setup
if you do not want that recovery path.

---

### ADMIN_RECOVERY

- **Required**: No
- **Default**: `"false"`
- **Type**: Boolean string (`"true"` or `"false"`)

**What it does:** Lets you start [Administrator recovery](admin.md#administrator-recovery)
on any hosting setup. With `"true"`, every app start writes a one-time server code to the
app's own logs, on a line that starts with `[admin-recovery]`, whatever `LOG_LEVEL` says.
Enter it at `/auth/recover` within 15 minutes. Restart the app for a new code. Any other
value, including `"1"` or `"TRUE"`, leaves it off.

This is the one exception to keeping credentials out of logs. Anyone who can read the
app's logs while it is on can use the code, so remove the setting as soon as you can sign
in. **Admin → Overview** shows a reminder until you do. If your logs are copied to a
service other people can read, use the `admin-recover` shell command instead.

---

### OPEN_REGISTRATION

Compose uses `${OPEN_REGISTRATION:-false}`. It honors `.env` and defaults to `"false"` when the setting is missing or empty.

- **Required**: No
- **Default**: `"false"`
- **Type**: Boolean string (`"true"` or `"false"`)

**What it does:** Controls whether anyone can visit the register page and create a host account.

- `"false"`: Users need an active invite code created in the Admin Panel. The first-administrator setup has its own configured-email restriction.
- `"true"`: Open registration is active; no invite code is requested.

**Open Host Registration** under **Admin → Host settings** wins over this setting once an administrator has changed it. The release Compose file of v2.2.1 ignored a value in `.env` and kept registration closed. Since v3.0.0 a leftover `true` takes effect, so check it before you upgrade.

---

### HOST_INVITE_CODE

Retired. This environment variable no longer creates invite codes or gates
startup. Codes already stored in the database remain usable and manageable in
**Admin Panel → Host settings**. Create new codes there after completing `/setup`.
Remove the obsolete variable from your environment.

---

### SEED_TEST_DATA

- **Required**: No
- **Default**: `"false"`
- **Type**: Boolean string (`"true"` or `"false"`)

**What it does:** If set to `"true"` and the database has no events on startup, the application runs a seed script creating 20 test guests and 10 comprehensive sample events. The fixtures cover draft, published, cancelled, past, and upcoming events; all location and visibility modes; password protection; RSVP deadlines, approval, invited/unresponded guests, capacity, plus-ones, and all questionnaire field types; email/SMS invitation history; co-hosts and pending co-host invitations; guest-list privacy; polls, comments, potlucks, updates, reminders, activity, regular check-ins, and walk-ins; and representative theme presets, heading fonts, animated effects, and effect controls.

Both source-build and release Compose files honor this value from `.env`; they
do not force sample data on. When false or unset, the seed command performs no
database writes. Migrations install production presets, and SYSTEM is created
on demand during account deletion. No baseline-seeding flag is needed.

> **Warning:** Turn this off (`"false"`) before inviting real guests to avoid cluttering your dashboard with fake test data.

---

### LOG_LEVEL

- **Required**: No
- **Default**: `"info"`
- **Type**: Enum string (`"debug"`, `"info"`, `"warn"`, `"error"`)

The default `info` level includes warnings and errors. Use `debug` for successful
health checks or `error` to suppress warnings. Best-effort background failures
emit warnings even at the default level. Debug mode never enables full stack
traces or credential output in production. Info and debug use stdout. Warnings and
errors use stderr.

#### Request IDs and request logs

Every request gets an ID, returned to the client in the `X-Request-ID` response
header. If your reverse proxy already sends an `X-Request-ID` made only of
letters, digits and `.` `_` `:` `-` (8–128 characters), the app keeps it, so
one ID appears in both the proxy's log and the app's. Any other value is
replaced. The ID only links log lines together; it grants no access.

Configure the reverse proxy to replace client-supplied IDs with opaque values.
Even an ID that passes the format check can contain a phone number or IP address.
The JSON request records carry a top-level `requestId` field.

- **API routes** (`/api/...`) write one `http.request` line per call with
  `method`, `route` (the route pattern, such as `/api/uploads/[filename]`),
  `status` and `durationMs` (time until the response started). Server errors
  (5xx) are logged at `error` and other responses at `info`. Successful
  `/api/health` checks are logged only at `debug`. If a route fails
  unexpectedly, it answers with an empty 500 that still carries the request ID.
  Its request record includes the error category, where it happened (`frames`)
  and an approved code if available.
- **Pages and form actions** report framework failures as `http.request.error`
  with the route pattern, method, route type, error category, `frames` and a
  numeric Next.js digest when available. Use the request ID to match access logs for
  status and duration. Unknown route patterns appear as `unknown`.

**What stays out of the logs.** Production application events use a fixed set
of fields. Request records omit actual URL paths, query strings and bodies.
Caught errors contribute no messages, commands, database URLs, provider
response bodies or raw causes. `frames` holds at most five positions
(`file:line:column`) in the app's own code files, never function names or paths
to your data. The same rule covers
backups, scheduler jobs, sign-in, SMS, language fallbacks and admin actions.
No rate-limit keys are logged. The `account.export` audit event retains the
internal user ID.

Treat logs as private. Next.js, database servers, reverse proxies, providers
and startup tools can write their own output. Development email, welcome
link, sign-in and SMS previews can contain addresses, links and live codes.
Do not forward these previews into production log storage.

**Reading `frames`.** The first entry is closest to the failure. A published image
names compiled bundles such as `.next/server/chunks/ssr/_07_fhf._.js:1:2098`, not
source files. Failures with the same `frames` have the same origin. When you
report a problem, include the whole JSON line and the exact app version, because
the names change with every build.

#### Troubleshooting application events

Filter by the JSON `message` field. Check the timestamp, operation and
approved metadata together. Unknown error codes are omitted. A downstream
failure may appear under a network code from its immediate cause.

| Event or field                                     | What to check                                                                                                                                                                                            |
| -------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `P1000`, `P1001`, `P2024`                          | Verify database credentials, connectivity or connection pool availability, respectively.                                                                                                                 |
| `ENOTFOUND`, `ECONNREFUSED`, `ETIMEDOUT`           | Check DNS, the listening service or network timeouts from the application environment.                                                                                                                   |
| `backup.failed`                                    | Check `phase` and `reason`. For `configuration`, verify the database URL. For `pg_dump`, check the executable, client version and database permissions. An exit status alone cannot establish the cause. |
| `ENOENT`, `EACCES`, `ENOSPC`                       | Check executable and mount availability, app-user permissions and disk space.                                                                                                                            |
| `scheduler.job_failed`, `scheduler.backup_invalid` | Check the job, startup or scheduled phase, database availability and the configured cron expression.                                                                                                     |
| `auth.delivery_failed`, `admin.welcome_failed`     | Check the selected transport, HTTP status where available and provider history. Verify uncertain delivery before resending.                                                                              |
| `auth.setup_email_unavailable`                     | `/setup` could not use the email service. `configuration`: no usable provider is set up. `connection`, `timeout`, `tls`, `authentication`: the step that failed. Correct it, then submit the form again. |
| `apprise.gateway_failed`                           | An administrator's delivery settings change was refused. The `reason` matches the message on the screen.                                                                                                 |
| `captcha.failed`                                   | Check the reason, site keys, configured hostname and outbound connectivity.                                                                                                                              |
| `logging.invalid_event`                            | The app rejected a diagnostic. Report its timestamp and app version to the maintainer.                                                                                                                   |

```json
{
  "timestamp": "2026-12-02T10:15:04.211Z",
  "level": "info",
  "message": "http.request",
  "requestId": "6f1c2a7e-9a0d-4a8b-8f53-1a2b3c4d5e6f",
  "meta": { "method": "GET", "route": "/api/upload", "status": 200, "durationMs": 12.4 }
}
```

Example of a failed request

```json
{
  "timestamp": "2026-12-02T10:15:05.034Z",
  "level": "error",
  "message": "http.request",
  "requestId": "6f1c2a7e-9a0d-4a8b-8f53-1a2b3c4d5e6f",
  "meta": {
    "method": "POST",
    "route": "/api/upload",
    "status": 500,
    "durationMs": 8.1,
    "error": "Error",
    "code": "EACCES",
    "frames": [".next/server/chunks/_root-of-the-server__0x1f._.js:1:4210"]
  }
}
```

---

## Email Configuration

RSVP to Me uses email for magic link logins, notifications, and guest invites. When local development uses console delivery, look for `[email:dev]` for email or `[sms:dev]` for texts. Production requires working email delivery and never logs these credentials.

You configure your email provider either in the **Admin → Notifications** panel (recommended) or with environment variables. Database settings take precedence over environment defaults. When no database provider is set, explicit `EMAIL_PROVIDER` selects the transport (`smtp`, `cloudflare_api`, `apprise`, or `console`); if `EMAIL_PROVIDER` is unset, `SMTP_HOST` selects SMTP and otherwise non-production falls back to console logging. Legacy `CLOUDFLARE_WORKER_*`, `INBOUND_FORWARD_TO`, `TWILIO_*`, `email_provider="cloudflare"`, and `sms_provider="twilio"` configurations are retired and disabled in `v3.0.0` until an explicit surviving replacement is selected—never promoting dormant fallback credentials silently.

### EMAIL_PROVIDER

- **Required**: No (explicit headless selector)
- **Values**: `smtp` | `cloudflare_api` | `apprise` | `console`
- **What it does:** Explicitly selects the surviving email transport when migrating or running without database overrides (or overrides a retired database `email_provider="cloudflare"` value during headless migration).

### EMAIL_FROM

- **Required**: No
- **Default**: `"RSVP to Me <noreply@example.com>"` (set your own address — the default is a placeholder)
- **Type**: Address string

**What it does:** The address shown in the "From" header of sent emails.
_Format:_ `"Display Name <email@domain.com>"` (e.g. `"Sarah's Birthday <rsvp@sarah.com>"`).

> **Warning:** If sending via SMTP, the email address here must match or be authorized by your SMTP provider, otherwise emails will fail SPF verification and go to spam.

---

### SMTP Settings

#### SMTP_HOST

- **Required**: Yes (if using SMTP)
- **Type**: Hostname string (e.g. `smtp.gmail.com`, `smtp.mailgun.org`, `email-smtp.us-east-1.amazonaws.com`)

#### SMTP_PORT

- **Required**: No
- **Default**: `"587"`
- **Type**: Port number string (typically `"587"` for STARTTLS, or `"465"` for implicit TLS)

#### SMTP_SECURE

- **Required**: No
- **Default**: `"false"`
- **Type**: Boolean string (`"true"` or `"false"`)
- **Use case:** Set `"true"` when using port `465` (implicit TLS), or `"false"` when using port `587` (`STARTTLS`).
- **TLS requirement:** Whenever SMTP authentication is enabled (`SMTP_USER` and `SMTP_PASS` are set), RSVP to Me requires TLS before sending credentials — either implicit TLS (`SMTP_SECURE="true"`) or a successful `STARTTLS` upgrade (`SMTP_SECURE="false"`) — plus an advertised password authentication mechanism (`PLAIN`, `LOGIN`, or `CRAM-MD5`). Plaintext-only relays and relays that do not advertise one of those mechanisms are rejected without sending credentials.

#### SMTP_USER

- **Required**: Only for authenticated relays (omit together with `SMTP_PASS` for anonymous local/internal relays)
- **Type**: String (usually your email address)

#### SMTP_PASS

- **Required**: Only for authenticated relays (omit together with `SMTP_USER` for anonymous local/internal relays)
- **Type**: String (regular password or provider App Password; leading and trailing spaces are preserved verbatim)

- Set `SMTP_USER` and `SMTP_PASS` together. Leave both empty only for relays that intentionally accept unauthenticated submission. When the database overrides the SMTP host, the environment credentials apply only if the saved hostname matches `SMTP_HOST`.
- A password saved in the database requires a saved SMTP host. If an older installation inherited its host while storing the password in the database, confirm the host and save **Admin → Notifications → Email Setup** to bind the password before sending. Enter the password again when changing hosts.

- **Gmail App Passwords:** Create a 16-character App Password at [myaccount.google.com/apppasswords](https://myaccount.google.com/apppasswords) if 2-Step Verification is active.

---

### Cloudflare REST API Email

#### CLOUDFLARE_ACCOUNT_ID

- **Required**: Yes (if using Cloudflare REST API)
- **Type**: String (found in your Cloudflare Dashboard sidebar)
- **Format**: Exactly 32 hexadecimal characters. Any other value leaves the Cloudflare REST API provider unavailable, and **Send test email** reports an invalid Account ID without contacting Cloudflare.

#### CLOUDFLARE_API_TOKEN

- **Required**: Yes (if using Cloudflare REST API)
- **Type**: String (API token generated at [dash.cloudflare.com/profile/api-tokens](https://dash.cloudflare.com/profile/api-tokens) with **Account → Email Sending → Edit** permission)

---

## SMS Configuration (Apprise)

Direct Twilio REST credentials (`TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_PHONE_NUMBER`) and the inbound SMS webhook (`/api/webhooks/twilio`) are retired in `v3.0.0`. Outbound SMS, sign-in codes, and link-based invitations now run through the Apprise sidecar (`SMS_PROVIDER=apprise`, `APPRISE_API_URL`, and `APPRISE_SMS_URL`, which supports `twilio://`, `msgbird://`, `vonage://` and `telnyx://` gateways).

### SMS_PROVIDER

- **Required**: No (explicit headless selector; required when migrating from retired direct Twilio env/database config without using the UI)
- **Values**: `apprise`
- **What it does:** Explicitly enables Apprise SMS (`APPRISE_SMS_URL` or database `apprise_sms_url`), overriding a retired database `sms_provider="twilio"` selector until cleanup.

### RSVP_V3_ACCEPT_NO_ADMIN_ROUTE

- **Required**: No (emergency DR/staging override only)
- **Values**: `"1"`
- **What it does:** Allows `scripts/check-v3-readiness.cjs` (and production container startup before `v3.0.0` migration) to bypass **only** the missing-surviving-administrator-route failure during an offline restore or staging migration when delivery environment variables have been stripped. It never bypasses failed migrations, downgrades, unsupported version floors, corrupt secrets, or Phase 5 identity conflicts. **Remove this variable immediately after restoring administrator delivery and sign-in.**

---

## Apprise Notification Sidecar

An optional, digest-pinned `caronc/apprise` API sidecar can be enabled with Docker Compose profile `apprise` (`docker compose -f docker-compose.release.yml --profile apprise up -d`). The sidecar runs stateless (`APPRISE_STATEFUL_MODE=disabled`, `APPRISE_API_ONLY=yes`), disables HTTP redirects (`APPRISE_HTTP_REDIRECTS=no`), publishes no host ports in production Compose files, and is attached only to an isolated `notify` Docker network so notification URLs cannot reach `postgres`.

### Email and SMS bootstrap

Set `APPRISE_API_URL` and, when required, `APPRISE_API_AUTH` on the application. Database settings take precedence. Environment secrets apply only to the matching normalized environment server address.

| Application variable | Database key        | Purpose                                                                                                                                                                                                               |
| -------------------- | ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `EMAIL_PROVIDER`     | `email_provider`    | Explicit email transport (`smtp`, `cloudflare_api`, or `apprise`).                                                                                                                                                    |
| `SMS_PROVIDER`       | `sms_provider`      | Explicit SMS transport (`apprise`). Required to activate Apprise SMS on installations with legacy Twilio settings.                                                                                                    |
| `APPRISE_EMAIL_URL`  | `apprise_email_url` | Use `mailtos://USER:PASSWORD@smtp.example.org:587?mode=starttls` or port 465 with `mode=ssl`. Percent-encode credentials. Set the sender separately.                                                                  |
| `APPRISE_SMS_URL`    | `apprise_sms_url`   | Use `twilio://SID:TOKEN@+15551234567`, `msgbird://KEY/+15551234567`, `vonage://KEY:SECRET@+15551234567` or `telnyx://KEY@+15551234567`. Requires `SMS_PROVIDER=apprise` if legacy Twilio configuration still remains. |

Do not add recipients or custom query options. The app constructs one destination per request. Configure and test SMTP separately if you need fallback after a definitive Apprise rejection. A timeout or uncertain acknowledgement stops delivery to prevent duplicates. See [Notifications](notifications.md) for Signal, Telegram, personal notification permissions and moving a sidecar.

### APPRISE_API_URL

- **Required**: No (optional; database setting takes precedence over environment)
- **Default**: _(none)_ (e.g. `http://apprise:8000` when using the Compose `apprise` profile)
- **Type**: URL string

**Transport policy:** External Apprise URLs must use `https://`. Plaintext `http://` is accepted only when the literal hostname (without DNS lookup) is loopback (`localhost`, `127.0.0.0/8`, `::1`), RFC 1918 / IPv6 ULA (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `fc00::/7`), the built-in `apprise` Compose service name, or a single-label hostname explicitly listed in `APPRISE_TRUSTED_PLAINTEXT_HOSTS`.

### APPRISE_TRUSTED_PLAINTEXT_HOSTS

- **Required**: No
- **Default**: _(none)_
- **Type**: Comma-separated single-label hostname list (e.g. `apprise-sidecar`)

**What it does:** Allows additional single-label internal hostnames to use plaintext `http://` in `APPRISE_API_URL` / `apprise_api_url`. Multi-label domains are ignored.

### APPRISE_API_AUTH

- **Required**: No
- **Default**: _(none)_
- **Type**: `"username:password"` string (encrypted at rest with AES-256-GCM v2 when saved in the database)

**What it does:** Optional HTTP Basic Auth credentials sent by the app to the Apprise sidecar. Pair with `APPRISE_AUTH_REQUIRED="yes"`, a non-empty `APPRISE_USER`, and `APPRISE_PASSWORD` on the `apprise` container if you enable sidecar authentication. Credentials are bound to the normalized active URL: changing `apprise_api_url` in the database atomically clears stored `apprise_api_auth`, and environment `APPRISE_API_AUTH` is attached only when the active URL matches `APPRISE_API_URL`.

### Sidecar Hardening

Compose runs UID/GID 1000 with no capabilities or privilege escalation and a read-only root. Temporary writes use RAM at `/tmp`, `/config` and `/attach`. Fixed settings enable `STRICT_MODE` and `APPRISE_CONFIG_LOCK`, disable `APPRISE_ADMIN`, leave `APPRISE_STATELESS_URLS` empty and point `APPRISE_PLUGIN_PATHS` to a nonexistent directory. `APPRISE_ATTACH_REJECT_URL=internal 127.0.* localhost*` guards attachment sources only. Attachments remain disabled.

- **`COMPOSE_PROFILES`**: set to `apprise` to start the sidecar without the `--profile apprise` option. Docker Compose reads it, not the app. See [Start the sidecar without a command line](notifications.md#start-the-sidecar-without-a-command-line).
- **`APPRISE_WORKER_COUNT`**: Gunicorn worker processes (default `1`). A single gevent worker handles concurrent requests. Extra workers increase memory use.
- **`LOG_LEVEL=ERROR` (pinned)**: Hardcoded on the `apprise` container so warning-level plugin logs are suppressed and never expose rejected credentials.
- **`APPRISE_AUTH_REQUIRED`**, **`APPRISE_USER`**, **`APPRISE_PASSWORD`**: Optional HTTP Basic Auth enforcement on the sidecar container (default `APPRISE_AUTH_REQUIRED="no"`). Both `APPRISE_USER` (non-empty) and `APPRISE_PASSWORD` are required when `APPRISE_AUTH_REQUIRED="yes"` (or any truthy value such as `true` or `1`).
- **`APPRISE_DENY_SERVICES`**: Defaults to `dbus,gnome,kde,macosx,windows,syslog,growl,lametric,xbmc,kodi,enigma2,json,xml,form`, blocking local desktop schemes and generic HTTP webhook schemes (`json://`, `xml://`, `form://`) by default. Removing a scheme from the deny list cannot enable generic webhooks in the app. Only reviewed destination formats are accepted.

---

## PostgreSQL Configuration

PostgreSQL 18 is the only supported database. Managed PostgreSQL hosting (e.g., Supabase, Neon, AWS RDS) or the bundled `docker-compose.yml` Postgres container are both supported.

### DATABASE_URL (PostgreSQL)

- **Required**: Yes
- **Type**: String (Connection URL)

Your `DATABASE_URL` connection string must follow this format:

```env
DATABASE_URL="postgresql://username:password@hostname:5432/database_name"
```

Or the shorter `postgres://` protocol:

```env
DATABASE_URL="postgres://username:password@hostname:5432/database_name"
```

On container startup the application runs `prisma migrate deploy` to apply any pending schema migrations automatically.

---

## Database Backup Configuration

Automated and manual database backups use `pg_dump` to create `.sql` dump files saved in `/app/data/backups/`.

### BACKUP_SCHEDULE

- **Required**: No
- **Default**: `disabled`
- **Type**: String (Cron expression or `"disabled"`)

**What it does:** Defines the cron schedule for automated database backups run by the in-process cron scheduler.

- `"disabled"`: Automated backups are turned off.
- `"* * * * *"`: Standard 5-field cron pattern. E.g., `0 0 * * *` triggers a daily backup at midnight.

_Note: This setting can also be configured and updated dynamically at runtime via the **Database backups** tab in the Admin Panel._

### BACKUP_KEEP_COUNT

- **Required**: No
- **Default**: `7`
- **Type**: Number string

**What it does:** Sets the rotation retention limit for scheduled and manual
`backup_*.sql` files. The application deletes older ordinary backups only after
a new backup completes. This setting does not control migration snapshots:
startup keeps seven schema snapshots and seven secret-recovery snapshots in
`data/backups/pre-migration/`, independently of scheduled/manual backup rotation.
See [Database Backups](admin.md#database-backups) for recovery and visibility.

_Note: This setting can also be configured and updated dynamically at runtime via the **Database backups** tab in the Admin Panel._

### Offsite copies

The app keeps backups on the same server as the database. It doesn't upload
them anywhere else. To survive a lost disk or server, copy them elsewhere with
a backup tool you already run. See
[Keeping copies off the server](admin.md#keeping-copies-off-the-server).

---

## Quick Reference Table

| Variable                          | Required        | Default                       | Description                                                                                                                                         |
| --------------------------------- | --------------- | ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DATABASE_URL`                    | Yes             | _(none)_                      | PostgreSQL 18 connection URL (e.g. `postgresql://user:pass@host:5432/db`).                                                                          |
| `BACKUP_SCHEDULE`                 | No              | `disabled`                    | Cron expression (e.g. `0 0 * * *`) to schedule automated database backups.                                                                          |
| `BACKUP_KEEP_COUNT`               | No              | `7`                           | Maximum number of backup files to retain before rotating.                                                                                           |
| `SESSION_SECRET`                  | Yes             | _(none)_                      | Random string (32+ chars) for signing session cookies.                                                                                              |
| `TRUSTED_IP_HEADER`               | No              | _(none)_                      | Trusted proxy header for client IP (e.g. CF-Connecting-IP). Unset = headers not trusted; set it behind a proxy.                                     |
| `TURNSTILE_SITE_KEY`              | No              | _(none)_                      | Public key for a Cloudflare Turnstile Managed widget; set with the secret key to enable protection.                                                 |
| `TURNSTILE_SECRET_KEY`            | No              | _(none)_                      | Server-only Turnstile verification key; set with the site key and never expose it publicly.                                                         |
| `HEALTH_CHECK_TOKEN`              | No              | _(none)_                      | Token for the `x-health-token` header that unlocks the detailed `/api/health` body (migration state).                                               |
| `ENCRYPTION_KEY`                  | No              | _(falls back)_                | Encryption key for database-stored credentials.                                                                                                     |
| `NEXT_PUBLIC_APP_URL`             | Yes             | _(none)_                      | Base URL for accessing the application.                                                                                                             |
| `DISABLE_HSTS`                    | No              | _(unset)_                     | If `"true"`, lets browsers keep the sign-in and language cookies over plain HTTP. For private networks only.                                        |
| `INITIAL_ADMIN_EMAIL`             | No              | _(none)_                      | Email promoted after verified LOGIN link/code use if no other admins exist.                                                                         |
| `ADMIN_RECOVERY`                  | No              | `"false"`                     | If `"true"`, writes a one-time administrator recovery code to the app's logs at each start.                                                         |
| `OPEN_REGISTRATION`               | No              | `"false"`                     | If `"true"`, allows host signups without invite codes.                                                                                              |
| `HOST_INVITE_CODE`                | Retired         | Ignored                       | Manage database invite codes through the Admin Panel.                                                                                               |
| `SEED_TEST_DATA`                  | No              | `"false"`                     | If `"true"`, seeds mock test events on first run.                                                                                                   |
| `LOG_LEVEL`                       | No              | `"info"`                      | Logging verbosity (`debug`, `info`, `warn`, `error`).                                                                                               |
| `EMAIL_PROVIDER`                  | No              | _(auto)_                      | Explicit surviving email provider selector (`smtp`, `cloudflare_api`, `apprise`, `console`).                                                        |
| `EMAIL_FROM`                      | No              | _(noreply address)_           | From header display name and email address.                                                                                                         |
| `SMTP_HOST`                       | Yes (if SMTP)   | _(none)_                      | Outgoing SMTP mail server hostname.                                                                                                                 |
| `SMTP_PORT`                       | No              | `"587"`                       | Outgoing SMTP mail server port (`465` for implicit TLS / Cloudflare Email Sending SMTP).                                                            |
| `SMTP_SECURE`                     | No              | `"false"`                     | Set `"true"` for port 465 implicit TLS, `"false"` for port 587 STARTTLS.                                                                            |
| `SMTP_USER`                       | If SMTP auth    | _(none)_                      | Outgoing SMTP username (e.g. `"api_token"` for Cloudflare Email Sending SMTP).                                                                      |
| `SMTP_PASS`                       | If SMTP auth    | _(none)_                      | Outgoing SMTP password, App Password, or Cloudflare API Token.                                                                                      |
| `CLOUDFLARE_ACCOUNT_ID`           | Yes (if CF API) | _(none)_                      | Cloudflare Account ID (32-character hexadecimal).                                                                                                   |
| `CLOUDFLARE_API_TOKEN`            | Yes (if CF API) | _(none)_                      | Cloudflare API Token with Email Sending: Edit permission.                                                                                           |
| `SMS_PROVIDER`                    | No              | _(none)_                      | Explicit SMS transport selector (`apprise`).                                                                                                        |
| `APPRISE_SMS_URL`                 | No              | _(none)_                      | Single-recipient Apprise SMS gateway (`twilio://...`, `msgbird://...`, `vonage://...` or `telnyx://...`).                                           |
| `RSVP_V3_ACCEPT_NO_ADMIN_ROUTE`   | No              | _(unset)_                     | Temporary upgrade readiness override (`"1"`) only for offline DR/staging restores with zero admin routes.                                           |
| `APPRISE_API_URL`                 | No              | _(none)_                      | Apprise sidecar base URL (e.g. `http://apprise:8000`; external hosts require `https://`).                                                           |
| `APPRISE_EMAIL_URL`               | No              | _(none)_                      | Apprise email gateway for `EMAIL_PROVIDER=apprise` (e.g. `mailtos://...`).                                                                          |
| `APPRISE_TRUSTED_PLAINTEXT_HOSTS` | No              | _(none)_                      | Comma-separated single-label Compose hostnames permitted to use plaintext `http://`.                                                                |
| `APPRISE_API_AUTH`                | No              | _(none)_                      | Optional `"username:password"` Basic Auth credential for the Apprise sidecar (paired to env URL).                                                   |
| `APPRISE_ALLOWED_HOSTS`           | No              | `apprise localhost 127.0.0.1` | Space-separated server names accepted by the sidecar. Include custom service aliases here as well as in `APPRISE_TRUSTED_PLAINTEXT_HOSTS` for HTTP. |
| `APPRISE_WORKER_TIMEOUT`          | No              | `60`                          | Gunicorn watchdog in seconds. Keep above the 30-second client deadline. It cannot cancel individual provider requests.                              |
| `COMPOSE_PROFILES`                | No              | _(none)_                      | Set to `apprise` to start the optional sidecar. Read by Docker Compose, not by the app.                                                             |
| `APPRISE_WORKER_COUNT`            | No              | `"1"`                         | Worker count for the optional `apprise` sidecar container.                                                                                          |
| `APPRISE_AUTH_REQUIRED`           | No              | `"no"`                        | Set `"yes"` with non-empty `APPRISE_USER` and `APPRISE_PASSWORD` to require Basic Auth on the sidecar.                                              |
| `APPRISE_DENY_SERVICES`           | No              | _(hardened list)_             | Comma-separated schemes denied by the sidecar. App restrictions still apply.                                                                        |

## Upload storage and cleanup

New cover and avatar uploads are recorded in the database with their uploader
and byte size. Each account, including admins, has a fixed **100 MiB** quota;
the individual file limit remains **8 MiB**. Concurrent uploads share a database
lock, so they cannot exceed the quota. A quota rejection shows a full-storage message and leaves the current
image unchanged. Remove unused covers or avatars to free space; an image shared
by another event/profile stays allocated until its last reference is removed.

Replacing/removing an image, deleting an event, or anonymizing an account
reclaims files no longer used by any cover or avatar. Account deletion keeps
covers of retained past events. Failed filesystem deletions are logged safely
and retried by the daily cleanup. Cleanup runs at startup and with the existing
daily 01:00 server-time maintenance job. Unattached files are eligible after
**24 hours**, so an upload awaiting assignment is not immediately removed.
Only regular files with application-generated image names are considered.

The migration in `prisma/postgres-migrations/20261115130000_upload_accounting`
adds accounting for new uploads without guessing ownership of existing files.
Existing referenced files remain available and do not count toward the quota;
existing unreferenced files older than 24 hours are eligible for cleanup. Keep
matching database and upload backups before upgrading: a file removed from the
live uploads folder cannot be recovered by restoring the database alone.
