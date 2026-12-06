---
title: Email Setup
description: SMTP and Cloudflare email provider configuration.
category: Configuration
audience: admin
order: 30
---

# Email Setup Guide

RSVP to Me sends email notifications for passwordless logins (magic links), guest invitations, RSVP confirmations, event updates, and automated reminders. This guide explains how to configure each supported email provider.

---

## Table of Contents

1. [How Email Works in the App](#how-email-works-in-the-app)
2. [What Happens Without Email Configured](#what-happens-without-email-configured)
3. [Choosing a Provider](#choosing-a-provider)
4. [Option A: SMTP](#option-a-smtp)
   - [Gmail Setup](#gmail-setup)
   - [Outlook / Hotmail Setup](#outlook--hotmail-setup)
   - [Fastmail Setup](#fastmail-setup)
   - [Mailgun Setup](#mailgun-setup)
   - [Amazon SES Setup](#amazon-ses-setup)
5. [Option B: Cloudflare Workers (Full Setup)](#option-b-cloudflare-workers-full-setup)
6. [Option C: Cloudflare REST API (Outbound Only)](#option-c-cloudflare-rest-api-outbound-only)
7. [Testing Your Email Configuration](#testing-your-email-configuration)
8. [Themed Email Templates](#themed-email-templates)
9. [Editing Template Copy & Content Blocks](#editing-template-copy--content-blocks)
10. [Troubleshooting](#troubleshooting)
11. [SPF, DKIM, and DMARC Explained](#spf-dkim-and-dmarc-explained)

---

## How Email Works in the App

Email dispatches are triggered by the following application events:

| Trigger                                            | Recipients                                                     |
| -------------------------------------------------- | -------------------------------------------------------------- |
| User requests login link                           | The requesting user (magic link)                               |
| Host invites guests                                | The invited guests                                             |
| Guest submits an RSVP or first answers an invite   | The guest (confirmation)                                       |
| Guest submits an RSVP or first answers an invite   | The host and co-hosts (when the host-alert email toggle is on) |
| Host approves/declines a pending RSVP              | The approved/declined guest                                    |
| Host sends an event update blast                   | All Going and Maybe guests (if notify is selected)             |
| Automated reminder (7 days, 1 day, N hours before) | All Going and Maybe guests with notifications enabled          |
| Nudge for unresponded guests                       | Invited guests who have not responded yet                      |
| Profile email change verification                  | The user's new email address                                   |

### Sign-in, invitation, and manual email delivery (#849)

These email helpers require a positive provider acknowledgement. Cloudflare
rejection, missing configuration, SMTP rejection, and uncertain submissions now
reach the calling action's failure handling instead of appearing sent. Configured
SMTP fallback is allowed after a definitive Cloudflare rejection, but never after
a timeout, server error, network exception, or missing acknowledgement. Every
provider request has a thirty-second deadline. Partial SMTP acceptance is uncertain;
retrying may duplicate accepted copies. No automatic retry is added.

Console-only handling remains available for local development and tests. Production
without a transport reports failure and never logs private message contents.
Swallowed best-effort failures now emit warnings with context and error type,
without raw error messages or provider payloads. Account-deletion job logs retain
only the internal user ID, not the erased name or email address.

The scheduler queries due schedules before loading event recipients. Its PostgreSQL
`CronLock` leases use unique ownership tokens (`owner`) and ownership-checked release
(`WHERE "jobName" = ... AND "owner" = ...`). Expired owners
cannot release a replacement lock. On SIGTERM/SIGINT, instrumentation stops cron
and lets Next.js drain in-flight requests and control process termination.

The inbound Cloudflare Worker still forwards replies, but suppresses acknowledgements
for automated/list/bulk mail and null/self senders. Its acknowledgements carry
`Auto-Submitted: auto-replied` and `X-Auto-Response-Suppress: All`. Redeploy the
worker (or replace the copied Admin → Email template) to enable these guards.
This change does not deploy a live worker automatically.

### Event-update delivery results (#335)

Posting an activity update with **Notify guests of update** uses the shared
notification dispatcher. It honors linked guests' email/SMS opt-outs and their
current Email, SMS, or Both preference. Both prefers email and falls back to
eligible SMS; a phone-only RSVP can receive SMS using the default Both preference.
The existing update audience and site-wide channel switches are unchanged.

The host receives aggregate accepted/skipped/failed/uncertain counts. Acceptance
is a provider acknowledgement, not a delivery receipt. Missing transport
configuration and console-only development handling never count as accepted.
SMTP acceptance/rejection is resolved per RSVP destination; Cloudflare and
Twilio require a positive acknowledgement. Ambiguous responses, server errors,
and timeouts remain uncertain and stop fallback. Explicit rejection permits a
configured alternative. The dispatcher never surfaces raw provider responses or
recipient contacts in host feedback.

Provider requests are limited to ten concurrent requests per update dispatch
and a thirty-second deadline each. HTTP requests are aborted and timed-out SMTP
transports are closed. Notification preparation or delivery failure does not
undo the saved update. Results are not persisted and do not automatically retry.

Recipient preferences add database migrations and profile/event settings, with no new dependencies, sender credentials, environment variables or Cloudflare Worker deployment. Current email templates, locale, themes, reply-to and BCC privacy remain in use. Automatic reminders, RSVP confirmations/decisions and organizer alerts also enforce recipient preferences. Initial invitations and authentication remain separate. See [Notification Preferences](../host/notification-preferences.md).

Manual host blasts also use the shared dispatcher. They apply the **Event updates**
preference for the current RSVP contact, including event overrides and paused contacts,
limited to the channel the host selected. They retain the existing audience filters,
500-row pages, CAPTCHA and per-event/channel quotas. Email keeps locale grouping,
theme, reply-to and BCC privacy. The host sees accepted/skipped/failed/uncertain counts;
disabled or unconfigured services and development console handling are skipped, never
accepted. Completed processing counts survive a later preparation error. No new
migration, dependency, credential, environment variable or worker deployment is needed
for this adoption.

_Note on Reminders:_ The scheduler consumes each logical occurrence before submission. It does not automatically retry partial or uncertain acceptance; a crash after claiming can lose the occurrence. This is not an exactly-once delivery guarantee.

_Note on Host RSVP Alerts:_ Event settings control whether organizers are notified of new RSVPs. Each organizer checks their own alert channels, in their profile or for one event. Email is the new-event default. Host-alert email remains independent of the guest-email toggle; SMS respects the site SMS toggle. Verified reusable destinations require explicit event selection. See [Notification Preferences](../host/notification-preferences.md).

Personalized guest invitations keep the recipient’s RSVP context in the **View event details** link, just like the response buttons. This applies to newly sent and resent invitations; previously delivered emails are unchanged.

Invitation personalization uses the recipient's name on this event's RSVP. Hosts can supply a
name for a new recipient; otherwise a generic guest label is used. Resends retain the existing
event name, and host-supplied names never update account profiles. Guests and organizers can
correct the event RSVP name later.

An invited guest's first answer through their invitation link is treated like a new public RSVP:
the confirmation goes to the email or phone already on that RSVP and hosts get the alert. The
first answer is claimed in the same database transaction that saves the RSVP and its plus-ones,
answers, and check-in change, so repeated or concurrent submits notify once, and a save that
fails leaves the answer unclaimed for the guest's retry. Notifications start only after that
transaction commits and remain best-effort: a failed send does not undo the RSVP or cause a
second first-response notification. Later edits send nothing.

Hosts add invitation recipients as editable rows, by typing, pasting lists (`Name <email>`,
`Name email`, `Name, email`, separated by new lines, commas, or semicolons), or importing CSV/TSV
files and pasted spreadsheet cells. Imports suggest name and contact columns from headers and
values; the host confirms the mapping. The first row is suggested as a header only when one of
its cells is made of known name or contact label words (English, German, Spanish, or Dutch);
otherwise it is imported as a recipient, flagged if invalid, rather than silently dropped. A
pasted list that starts with a contact and ends with a name (`a@x, Alice, b@y, Bob`) pairs each
name with the contact before it; a name between two contacts that could belong to either becomes
its own row to fix. Paste parsing and imports run in the browser only; the
server still validates every reviewed recipient. The composer applies the server's
200-recipient batch cap to pastes, imports, and typing a new row alike, so it never offers a
review the server would reject for size.

The invitation composer can preview an individual recipient's email using the same rendering
path as the event email preview. It uses the current event theme, saved template overrides and
content toggles, and the event's host display-name override when set. Preview copy uses the
viewer's language; delivered copy uses the recipient's resolved language.

_Note on Themed Templates:_ Every event email (invite, RSVP confirmation, approval, update/reminder) is styled from that event's theme — see [Themed Email Templates](#themed-email-templates) below.

---

## What Happens Without Email Configured

If no email settings are configured in `.env` or the Admin Panel, the application falls back to **console logging** instead of sending.

**In development** (`NODE_ENV` not `production`), the full message — recipient, subject, and body, including magic links — is written to standard output so you can grab a sign-in link locally. Sign-in and sign-up requests also print a dedicated `[auth:magic-link-fallback]` line with both the link and 6-digit code in development.

For a container-based test setup, read the **app container logs**. For example, if your test app uses the source-build Compose file:

```bash
docker compose -f docker-compose.yml logs --since 10m app
```

Use the same Compose file selection as the running test stack, then look for `Magic link for` and the test account's email address. The [sample-data guide](sample-data.md) describes `host@test.com` and the populated demo events.

If you use the optional [native WSL development workflow](local-development.md), the app runs outside Docker: read the terminal running `npm run dev` instead. PostgreSQL logs do not contain application sign-in links.

**In production**, the fallback deliberately does **not** write recipients, message bodies, or magic-link/RSVP tokens to the logs — codes are also live credentials and must not sit in log storage. Instead it logs only a generic warning that no transport is configured:

```
[email:dev] No email transport configured — message not sent. Configure SMTP or a Cloudflare provider.
```

_Note:_ The console fallback is for local development only. A production deployment **must** configure a real email provider (SMTP or Cloudflare) — otherwise link/code sign-in and all notifications silently fail to send.

The published image and the repository's Dockerfile both run in production mode. `SEED_TEST_DATA=true` loads sample content; it does not enable development logging or make production magic links appear in container logs.

---

## Choosing a Provider

We support three email delivery channels. Select the option that best fits your hosting setup:

| Provider                | Best for                                                                                        | Inbound replies       | Setup Complexity |
| ----------------------- | ----------------------------------------------------------------------------------------------- | --------------------- | ---------------- |
| **SMTP**                | Most users (uses existing personal or business email accounts).                                 | No                    | Low              |
| **Cloudflare Workers**  | Custom domain owners using Cloudflare DNS who want guests to be able to reply to update emails. | Yes (Auto-forwarding) | Medium           |
| **Cloudflare REST API** | Cloudflare DNS users who want a quick outbound setup without deploying serverless worker code.  | No                    | Low-Medium       |

---

## Option A: SMTP

SMTP is the simplest option. Add these variables to your `.env`:

```env
SMTP_HOST="smtp.provider.com"
SMTP_PORT="587"
SMTP_SECURE="false"
SMTP_USER="username@domain.com"
SMTP_PASS="your-password"
EMAIL_FROM="RSVP to Me <username@domain.com>"
```

---

### Gmail Setup

Gmail requires using an **App Password** instead of your main Google password.

1. **Enable 2-Step Verification:**
   - Go to [Google Account Security](https://myaccount.google.com/security).
   - Under "How you sign in to Google", click **2-Step Verification** and follow the prompts to activate it.
2. **Create an App Password:**
   - Go to [Google App Passwords](https://myaccount.google.com/apppasswords).
   - In the **App name** field, type `rsvp-to-me` and click **Create**.
   - Copy the 16-character code (e.g. `abcd efgh ijkl mnop`) shown on screen.
3. **Configure your `.env`:**
   ```env
   SMTP_HOST="smtp.gmail.com"
   SMTP_PORT="587"
   SMTP_SECURE="false"
   SMTP_USER="youraddress@gmail.com"
   SMTP_PASS="abcdefghijklmnop"
   EMAIL_FROM="RSVP to Me <youraddress@gmail.com>"
   ```
   _Note: Free Gmail accounts are subject to a sending limit of ~500 emails per day._

---

### Outlook / Hotmail Setup

1. **Create an App Password (if 2FA is active):**
   - Go to [Microsoft Account Security](https://account.microsoft.com/security) and click **Advanced security options**.
   - Under the "App passwords" header, click **Create a new app password** and copy the code.
2. **Configure your `.env`:**
   ```env
   SMTP_HOST="smtp-mail.outlook.com"
   SMTP_PORT="587"
   SMTP_SECURE="false"
   SMTP_USER="youraddress@outlook.com"
   SMTP_PASS="your-app-password"
   EMAIL_FROM="RSVP to Me <youraddress@outlook.com>"
   ```

---

### Fastmail Setup

1. **Create an App Password:**
   - Go to Fastmail **Settings** > **Developer keys** > [New App Password](https://www.fastmail.com/settings/security/devicekeys/new).
   - Set the name to `rsvp-to-me` and access level to `Mail (IMAP/POP/SMTP)`.
   - Click **Generate password** and copy the key.
2. **Configure your `.env`:**
   ```env
   SMTP_HOST="smtp.fastmail.com"
   SMTP_PORT="587"
   SMTP_SECURE="false"
   SMTP_USER="youraddress@fastmail.com"
   SMTP_PASS="your-app-password"
   EMAIL_FROM="RSVP to Me <youraddress@fastmail.com>"
   ```

---

### Mailgun Setup

1. **Add and Verify your Domain:**
   - Sign up at [Mailgun](https://www.mailgun.com).
   - Go to **Sending** > **Domains** > **Add New Domain** and enter your custom domain.
   - Add the TXT/MX records shown by Mailgun to your DNS registrar to verify ownership.
2. **Get SMTP Credentials:**
   - Go to your domain settings in the Mailgun dashboard and click **SMTP credentials**.
   - Click **Create new SMTP user** and note the username and generated password.
3. **Configure your `.env`:**
   ```env
   SMTP_HOST="smtp.mailgun.org" # Use "smtp.eu.mailgun.org" if your domain is in the EU region
   SMTP_PORT="587"
   SMTP_SECURE="false"
   SMTP_USER="postmaster@yourdomain.com"
   SMTP_PASS="your-mailgun-smtp-password"
   EMAIL_FROM="RSVP to Me <noreply@yourdomain.com>"
   ```

---

### Amazon SES Setup

1. **Verify your Identity:**
   - Open the AWS Console and go to **Amazon SES**.
   - Click **Verified identities** > **Create identity**. Choose "Email address" or "Domain" and complete the verification steps.
2. **Create SMTP Credentials:**
   - In the SES console, navigate to **Account dashboard** > **SMTP settings** > **Create SMTP credentials**.
   - Generate the credentials and download the CSV file containing your SMTP username and password.
3. **Configure your `.env`:**
   ```env
   SMTP_HOST="email-smtp.us-east-1.amazonaws.com" # Replace with your active AWS region
   SMTP_PORT="587"
   SMTP_SECURE="false"
   SMTP_USER="YOUR_SES_SMTP_USERNAME"
   SMTP_PASS="YOUR_SES_SMTP_PASSWORD"
   EMAIL_FROM="RSVP to Me <noreply@yourverifieddomain.com>"
   ```
   _Note: Newly created AWS SES accounts are placed in sandbox mode. You must request sandbox removal from AWS to email unverified guest addresses._

---

## Option B: Cloudflare Workers (Full Setup)

This option deploys a small serverless script to your Cloudflare account. It handles outbound email delivery and forwards inbound guest replies back to your personal email address.

### Prerequisites

- A domain managed by Cloudflare DNS.
- Cloudflare Email Routing enabled on that domain (navigate to **Email** > **Email Routing** > **Get Started** to insert the default MX records automatically).

---

### 1. Configure SPF and DKIM

To authorize Cloudflare to send emails on behalf of your domain:

1. Under **Email Routing**, go to the **Email Sending** tab.
2. Follow the setup wizard to add the required SPF (TXT), DKIM (TXT), and tracking (MX) records to your DNS list.
3. Wait for the Domain Status to show as **Active** or **Verified**.

---

### 2. Deploy the Worker

We use Wrangler CLI to compile and push the worker:

1. Install [Node.js](https://nodejs.org) (LTS version) on your machine.
2. Open a terminal, navigate to the `worker/` directory inside the repository, and install wrangler:
   ```bash
   npm install -g wrangler
   ```
3. Log in to your Cloudflare account:
   ```bash
   wrangler login
   ```
4. Deploy the worker script:
   ```bash
   wrangler deploy
   ```
5. Copy the deployed worker URL (e.g. `https://rsvp-email-worker.yourname.workers.dev`).

You can also use a public HTTPS custom domain for the deployed Worker. Attach
the hostname to that Worker in Cloudflare under **Settings → Domains & Routes**
using **Custom Domain**. Use the base URL (for example,
`https://mail-worker.example.com`) as the Worker URL in **Admin → Email** or
`CLOUDFLARE_WORKER_EMAIL_URL`. RSVP to Me adds `/send` and uses the same Worker
API secret. Run **Send test email** to check the configured endpoint.
See [Cloudflare's Custom Domains guide](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/).

Use standard HTTPS (port 443). The hostname must resolve only to public IP
addresses, and its TLS certificate must cover the configured hostname. The app
rejects URLs with embedded credentials, query strings, or fragments. It does
not follow redirects, so use the Worker hostname that serves the endpoint
directly.

---

### 3. Bind Secrets & Variables in Cloudflare

1. Generate a strong API secret token:
   ```bash
   openssl rand -hex 32
   ```
2. Bind this secret key to your deployed Worker:
   ```bash
   wrangler secret put API_SECRET
   # Paste your generated hex string when prompted
   ```
3. In the Cloudflare Dashboard:
   - Navigate to **Workers & Pages** > click on your worker (`rsvp-email-worker`) > **Settings** > **Variables**.
   - Under **Environment Variables**, click **Edit variables** and add `INBOUND_FORWARD_TO` (Text type) with your admin/fallback email address (e.g. `you@domain.com`) as the value. _Note: Guest replies go dynamically to each host's email by default using the Reply-To header; this address is only a fallback for direct replies._
   - Scroll down to **Bindings** > click **Add binding** > select **Email Service** > set Variable Name to `EMAIL` (all uppercase) and save.

---

### 4. Create the Inbound Email Route

1. Go back to your domain's **Email Routing** > **Routes** tab.
2. Under **Destination addresses**, make sure your forwarding email address is verified.
3. Under **Routing Rules**, click **Add route**:
   - _Custom Address:_ The email address you want to send invites from (e.g., `rsvps@yourdomain.com`).
   - _Action:_ Select **Send to Worker**.
   - _Destination Worker:_ Select your deployed worker (`rsvp-email-worker`).
4. Click **Save**.

---

### 5. Configure your `.env`

Enable the Worker integration in your app:

```env
CLOUDFLARE_WORKER_EMAIL_URL="https://rsvp-email-worker.yourname.workers.dev"
CLOUDFLARE_WORKER_API_SECRET="your-generated-hex-secret"
EMAIL_FROM="RSVP to Me <rsvps@yourdomain.com>"
INBOUND_FORWARD_TO="you@domain.com" # Admin fallback email address
```

Leave all `SMTP_*` fields blank.

---

## Option C: Cloudflare REST API (Outbound Only)

If you do not need inbound guest replies forwarded to you, you can call Cloudflare's Email Routing API directly without setting up Wrangler or deploying a Worker.

1. **Enable Email Routing:** Ensure Email Routing is active on your domain in Cloudflare.
2. **Find your Account ID:** Select your domain in the Cloudflare Dashboard and copy the **Account ID** from the right sidebar. It is 32 hexadecimal characters; the app rejects any other value.
3. **Create an API Token:**
   - Go to [dash.cloudflare.com/profile/api-tokens](https://dash.cloudflare.com/profile/api-tokens).
   - Click **Create Token** > select the **Send Email** template (or create a custom token granting **Account** | **Email Sending** | **Edit**).
   - Scope it to your account and copy the generated token.
4. **Provide your credentials.** Set both the Account ID and API token — either in the Admin Panel (**Admin → Email**) or in your `.env`:
   ```env
   CLOUDFLARE_ACCOUNT_ID="your-cloudflare-account-id"
   CLOUDFLARE_API_TOKEN="your-api-token"
   EMAIL_FROM="RSVP to Me <rsvps@yourdomain.com>"
   ```
   Leave all `SMTP_*` and `CLOUDFLARE_WORKER_*` fields blank.
5. **Select the provider.** In **Admin → Email**, set the Email Provider to **Cloudflare REST API**. This is required — unlike SMTP and the Cloudflare Worker, the REST API provider is never auto-detected from environment variables alone, so without this selection the app falls back to console logging.

---

## Testing Your Email Configuration

Open **Admin → Email**:

- **Email Setup** — choose a provider and click **Send test email** to send a styled message to your administrator address. Check the inbox and spam folder to confirm delivery and rendering. Like every other send, the test stops after 30 seconds if the provider or SMTP server does not answer, and reports a connection failure.
- **Verify saved SMTP settings** — with SMTP selected, save the settings first, then run this check. It uses the effective saved SMTP configuration, including environment defaults. It requires implicit TLS or STARTTLS and verifies authentication when configured. The check sends no message and reports connection, TLS, authentication, or timeout failures.
- **Email diagnostics** — open the section or click **Refresh** to see up to 200 provider attempts from the past 24 hours. Each row shows the time, provider, broad email category, outcome, safe reason when available, and duration. Fallback providers get their own rows. The viewer includes sign-in and verification attempts and labels admin and host test sends.
- **Email Templates** — see [Editing Template Copy & Content Blocks](#editing-template-copy--content-blocks).

Acceptance means that the provider acknowledged the send. Check the receiving
mailbox for delivery. Diagnostic rows exclude addresses, message content,
credentials, and raw provider responses. The history is stored in PostgreSQL
(`DeliveryDiagnostic`) for 24 hours (up to 200 rows) and survives container
restarts; email sending continues even if diagnostics recording fails.

For other operational details, inspect your container logs:

```bash
docker compose logs app | grep -i email
```

---

## Themed Email Templates

All event-related emails are rendered from the event's own theme, so an invite for a Halloween-themed party looks like that party and a Soft & Dreamy wedding shower looks like that shower. Emails are built with [React Email](https://react.email/) into table-based HTML that renders reliably across Gmail, Apple Mail, and Outlook.

**How theming flows into email:**

- The email palette is **derived from the same `resolveTheme()`** engine that styles the event page (`lib/email-theme.ts` → `resolveEmailTheme()`), so it always tracks the event page. There is no separate email palette to maintain.
- Theme is resolved **at send time** from the event's current theme row. If a host changes their theme, every subsequent email — including automated reminders — uses the new look. Already-sent emails are unchanged.
- New theme presets (built-in or admin-created) work in email automatically, with no email-code changes.
- Emails use a **light canvas with a themed gradient hero** (plus the cover image when set). This is the most reliable choice across clients: Apple Mail/Outlook honor the `prefers-color-scheme` dark tweaks we ship, while Gmail applies its own dark treatment to the light canvas gracefully.
- **Readable text is automatic**, measured on the email's own surfaces (the white body, the details card, the light canvas, the dark-mode surfaces, and the hero gradient plus the solid color Outlook shows instead):
  - **Links** such as "Update your RSVP" use a deeper or lighter shade of the event accent (same hue) that reads at 4.5:1; the underline keeps the accent itself wherever it shows up on white. Buttons keep the accent fill.
  - **Hero text** is white or a dark ink, chosen like the event page: the title reads at 3:1 and the small line above it (and the date line on invites) at 4.5:1. While the event page keeps white hero text directly on mid-tone bold gradients with no added shade, email switches those gradients to dark ink so email headers stay readable. On a few mid-tone gradients no single ink reaches 4.5:1 everywhere for the small line (Tropical Punch, St. Patrick's and Blue Raspberry read 4.1–4.35:1); the email then uses the ink that reads best and never alters the gradient.
  - **Gray text** (timestamps, "Hosted by", the footer) reads at 4.5:1.

  This covers built-in presets, admin-created presets and custom colors, and `tests/lib/email-preset-sweep.test.tsx` checks every built-in preset.

> **Degradation contract (for developers):** email clients cannot run modern CSS, so `resolveEmailTheme()` is the single place where web-theme capabilities are mapped to email-safe equivalents. Every new `ResolvedTheme` capability must declare its email mapping or explicitly degrade (e.g. a future background image → a bulletproof hero background with a solid-color fallback; animation → a static equivalent). Anything undeclared is ignored — email rendering must never break because a web-only token was added. See the module docblock in `lib/email-theme.ts` and the rule in `AGENTS.md`.

> **Self-hosting note:** cover images and the `.ics` calendar link are absolute URLs built from `NEXT_PUBLIC_APP_URL`. Set it to your real public URL so guests' mail clients can load the cover image and download calendar files.

---

## Editing Template Copy & Content Blocks

Under **Admin Panel → Email → Email Templates**, admins can customize each email without touching code. Pick a template from the dropdown to edit it; a **live preview** renders beside the editor, and **Send test to me** delivers a sample to your admin address. For event emails, the **Sample theme** list above the preview picks the theme both use: the Dark, Soft or Bold defaults, or any active preset (built-in or one you created), with its heading font.

**What you can edit per template:**

- **Subject line** — with `{placeholder}` variables (see below).
- **Body copy** — for templates whose body is editable (invite, RSVP confirmation, sign-in link, welcome, test). The host-written blast/reminder and the approval/host-alert bodies are generated, so only their subjects are editable.
- **Content blocks** — toggle optional pieces on/off: cover image, "Hosted by" flourish, Google Maps link, and add-to-calendar links (only the toggles relevant to each template are shown).
- **Reset to default** — clears the current template's overrides and restores its shipped copy.
- **Reset all to default** — clears the saved overrides for **every** template at once and restores all shipped defaults (asks for confirmation first). Use this if a template's subject or body is showing leftover text from earlier testing.

**Placeholders** are written in curly braces and substituted at send time. Available variables depend on the template (shown as clickable chips in the editor), e.g. `{guestName}`, `{hostName}`, `{eventTitle}`, `{eventDate}`, `{location}`, `{status}`. Unknown placeholders are left as-is so typos are visible. Copy is inserted as plain text — any HTML you type appears literally and cannot break the layout.

Template overrides are stored per-template in system configuration and apply site-wide; when a template has no override, the shipped default is used as-is (generated on the fly, no database row required). Hosts do not edit template copy; they can only preview their event's emails (see the host guide).

---

## Troubleshooting

### "Connection refused" or "Network Error"

- Ensure that `SMTP_HOST` is spelled correctly.
- Check that `SMTP_PORT` matches your provider's requirements.
- Some home internet service providers block port `25` or `587` outbound. Try configuring port `465` with `SMTP_SECURE="true"`.

### "Authentication failed" / "535 Invalid credentials"

- **Gmail:** Double-check that you created a 16-character App Password, and that you are not entering your regular Google login password.
- **Outlook:** Ensure that App Passwords are created if 2FA is active on your Microsoft account.
- Check that `SMTP_USER` is your full email address.

### Emails are going straight to spam

This indicates that the receiving mail server is rejecting your emails due to authentication failure.

- Ensure your `EMAIL_FROM` matches the domain you are authorized to send from.
- Check that your DNS registrar contains active SPF, DKIM, and DMARC records (see below).

### The Cloudflare Worker returns 401 Unauthorized

The `CLOUDFLARE_WORKER_API_SECRET` defined in your `.env` file does not match the secret bound to your Cloudflare Worker. Run `wrangler secret put API_SECRET` again to overwrite it with the matching value.

---

## SPF, DKIM, and DMARC Explained

These three DNS records verify to receiving email servers that email sent from your domain is authorized.

### SPF (Sender Policy Framework)

An SPF record lists the mail servers that are allowed to send emails on behalf of your domain. It is added as a **TXT** record at your domain registrar.

- _For Gmail SMTP:_
  ```
  v=spf1 include:_spf.google.com ~all
  ```
- _For Cloudflare Email Routing:_
  ```
  v=spf1 include:_spf.mx.cloudflare.net ~all
  ```

### DKIM (DomainKeys Identified Mail)

DKIM signs outgoing emails with a cryptographic key. The public key is published in your domain's DNS records, allowing mail servers to verify that the message wasn't altered in transit. Your email provider will generate the specific TXT/CNAME records for you to add.

### DMARC (Domain-based Message Authentication)

DMARC instructs receiving mail servers on what to do if an email fails SPF or DKIM checks.
Add a **TXT** record with the Host/Name set to `_dmarc.yourdomain.com`:

```
v=DMARC1; p=quarantine; pct=100; rua=mailto:dmarc-reports@yourdomain.com
```

- `p=quarantine` tells servers to put failing emails into the spam folder.
- `p=none` is a safe testing option that just monitors without filtering.

### Where to Add Records

Log in to the dashboard of the company where you purchased your domain (e.g. Cloudflare, GoDaddy, Namecheap, Name.com) and navigate to **DNS Settings** > **DNS Records** to add these TXT and CNAME values.

## Sign-in links and codes

Sign-in and host registration emails include both a magic link and a 6-digit code. The code appears in a themed box and in the plain-text part, even when an administrator overrides the email body. Both expire together after 15 minutes; using either invalidates both. Five incorrect code attempts retire the pair. **Resend** issues a new pair and invalidates earlier tokens. SMS sign-in includes the same link and code.

Administrator-created accounts retain the link-only **Account welcome** email and its 48-hour expiry. Profile contact-change verification also remains link-only. The `magicLink` default subject, preview and body mention both sign-in methods; existing administrator overrides stay as written. Development fallback logging includes both credentials only outside production. Code-verification limits are documented under [TRUSTED_IP_HEADER](configuration.md#trusted_ip_header).
