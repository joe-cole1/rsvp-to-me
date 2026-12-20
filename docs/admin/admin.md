---
title: Admin Panel
description: Admin walkthrough: users, system config, backups, themes.
category: Usage
audience: admin
order: 50
---

# Admin Panel Guide

The Admin Panel gives you a complete view of your RSVP to Me installation: every user account, every event page, system configuration, invite codes, themes, and backups. This guide explains what each section does and how to use it.

---

## Table of Contents

1. [Accessing the Admin Panel](#accessing-the-admin-panel)
2. [Getting Admin Access](#getting-admin-access)
3. [Overview](#overview)
4. [User Management](#user-management)
5. [Event Moderation](#event-moderation)
6. [Defaults](#defaults)
7. [Host Settings (Invite Codes & Registration)](#host-settings-invite-codes--registration)
8. [Sign-in Methods](#sign-in-methods)
9. [Email Settings](#email-settings)
10. [SMS Settings](#sms-settings)
11. [Database Backups](#database-backups)
12. [Theme Presets](#theme-presets)
13. [Admin Security Notes](#admin-security-notes)

---

## Accessing the Admin Panel

You can access the Admin Panel in two ways:

1. **Profile Dropdown**: If you are logged in with the `ADMIN` role, click your profile picture/initials in the top-right navigation header and select **🛡️ Admin Panel**.
2. **Direct URL**: Navigate directly to `/admin` in your browser:
   - Local address: `http://localhost:3000/admin`
   - Domain address: `https://rsvp.yourdomain.com/admin`

The Admin Panel is strictly gated to users with the `ADMIN` role. If you attempt to access `/admin` with a lower-privilege account, the app redirects you to the main dashboard.

The sidebar includes **Overview**, **User management**, **Event moderation**, **Defaults**, **Host settings**, **Sign-in methods**, **Notifications**, **Theme presets**, **Database backups**, and **Documentation**. On phones and small tablets the sidebar is replaced by a hamburger button (☰) in the top-left of the page — tap it to open a slide-in drawer with the same tabs. The active tab is reflected in the URL (e.g. `/admin?tab=backups`), so you can bookmark or refresh without losing your place.

> **Tip:** All of these admin guides — this one plus installation, configuration, email, SMS, and upgrading — are also readable inside the app in the **Documentation** tab at the bottom of the Admin Panel menu.

---

## Administrator recovery

Use **Administrator recovery** on the sign-in page or open `/auth/recover` at the configured site URL. If a v3 upgrade pauses because nobody can sign in, the site opens this page automatically. Other pages remain unavailable during that pause. With a running site, other users can continue working.

If you can still use another method, sign in normally and update Profile or Admin → Notifications instead.

1. If you have a [saved recovery code](#save-recovery-codes-in-advance), enter it and continue with step 3. Otherwise get a one-time server code. It proves that you run the server, so protect both ways as carefully as database access.
   - **Environment setting.** Add `ADMIN_RECOVERY=true` to the app's environment, then recreate or redeploy the app container. A plain container restart keeps the old settings. At startup the app writes the code to its logs, on a line that starts with `[admin-recovery]`. Each start writes a new code.
   - **Shell.** Open a shell in the app container and run `admin-recover`. It also works from a root shell, which most container managers open.

   [Get a server code on your setup](#get-a-server-code-on-your-setup) lists the steps for common setups.

2. Enter the server code within 15 minutes. A newer code replaces the previous one. Never put codes in tickets or URLs.
3. Select an **existing administrator**. Keep the provider for a lost mailbox or mistyped address. To fix delivery, select Cloudflare Email API, SMTP (authenticated or anonymous relay) or an email gateway on an already configured Apprise sidecar. See [email setup](email.md). This changes outgoing mail for the whole site. No dormant credentials are selected automatically.
4. Leave the new address blank to use the listed mailbox, or enter a new address you control that belongs to no other account. Request the eight-digit confirmation code. Check spam and the sender domain if it does not arrive. You can change the details and retry. Five sends or five incorrect guesses exhaust the recovery budget. Start again if the code expires or settings change.
5. Review the provider and address, enter the emailed code and confirm. This ends the selected administrator's sessions and pending sign-ins. It preserves other sign-in methods and the administrator's role. A replaced address loses its account notification verification. Event contacts stay unchanged. Sign in normally, review Profile, remove lost methods, add a backup method and check notification settings. Review the `admin.recovery.completed` log event.
6. If you used the environment setting, remove `ADMIN_RECOVERY` and recreate or redeploy the app the same way. Until then, every start writes a new code to the logs and **Admin → Overview** shows a reminder.

Anyone who can read the app's logs while `ADMIN_RECOVERY` is on can use its code. If your logs are copied to a service other people can read, use the shell command instead. Use HTTPS outside localhost and make sure `NEXT_PUBLIC_APP_URL` matches the browser origin. Run a single app replica during recovery. During upgrades stop all other writers first.

Recovery cannot create an administrator, merge accounts, fix invalid migration history or replace a lost encryption key. Use first-administrator setup only for a site without an administrator.

### Save recovery codes in advance

Recovery codes get you back in when you can't reach the server, for example on a managed host without a shell or while you travel. Create them while you can still sign in.

1. Open **Profile → Recovery codes** and select **Create recovery codes**. Confirm your identity if asked.
2. Copy or download the five codes. The site shows them once.
3. Select **I saved these codes**, then **Use these codes**. They don't work until you do. Earlier codes work until then and stop afterwards. If the site can't tell whether the new codes are on, keep them and select **Use these codes** again.

To use one, open **Administrator recovery** and enter it in place of a server code. Capital letters, spaces and dashes don't matter. You still choose an administrator, prove a mailbox and confirm. Each code works once, even if you then cancel or run out of time.

> **Protect these codes like an administrator password.** Anyone who has one can choose an administrator, enter their own mailbox and take over the site. Keep them offline or in a password manager, never in a ticket, chat or shared folder.

**Admin → Overview** shows how many codes you have left and how many administrators have some. When a code is used, every administrator gets a notice through their verified sign-in contacts, and Overview shows a warning for 30 days, even if the code's owner is deleted. The app logs `admin.recovery.codes_created` and `admin.recovery.code_used` without names or codes. If nobody expected a use, sign in, review the administrators and sign-in methods, and have every administrator create a new set.

Create a new set after any of these:

- You confirmed a recovery for your account. This ends your remaining codes.
- You restored or moved the database. Restoring a dump ends all codes. **Restoring a disk or volume snapshot can make used codes work again**, so replace them right away.
- `ENCRYPTION_KEY` changed, or `SESSION_SECRET` changed on a site without `ENCRYPTION_KEY`.
- You lost the administrator role or scheduled your account for deletion, and then got it back.

Saved codes don't work while a v3 upgrade is paused. Use a server code there. They also need a single app replica: with several, the next step can reach a replica that doesn't know your recovery, and the code is spent.

### Get a server code on your setup

A changed environment setting takes effect when the app container is recreated. Container managers recreate it when you redeploy or apply a change. A plain restart keeps the old settings.

| Setup                                      | Environment setting, then logs                                                                                                   | Shell                                                                            |
| ------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| Docker Compose                             | Add `ADMIN_RECOVERY=true` to `.env` and rerun your usual `docker compose ... up -d` command. Then run `docker compose logs app`. | `docker compose exec app admin-recover`, with your usual `-f` file               |
| Dockhand, Portainer and other web managers | Add the variable to the stack or container environment and redeploy. Open the app container's logs.                              | Open the app container's terminal or console with `sh`, then run `admin-recover` |
| Unraid, Synology and other NAS apps        | Add the variable in the container's settings and apply the change. Open the container's log.                                     | Open the container's console with `sh`, then run `admin-recover`                 |
| Plain Docker                               | Recreate the container with `-e ADMIN_RECOVERY=true`, then run `docker logs <container>`.                                        | `docker exec -it <container> admin-recover`                                      |
| Kubernetes                                 | Scale to one replica. Run `kubectl set env deployment/<name> ADMIN_RECOVERY=true`, then `kubectl logs deployment/<name>`.        | `kubectl exec -it deployment/<name> -- admin-recover`                            |
| Source installation                        | Add the line to `.env`, restart the app and read its output.                                                                     | From the checkout, as the user that runs the app: `scripts/admin-recover.sh`     |

### If recovery does not start

- **No `[admin-recovery]` line in the logs.** The setting did not reach the app. Recreate the container instead of restarting it, and check that the value is exactly `true`.
- **The command asks you to start the app first.** The app prepares recovery when it starts. Start or restart the app, then run the command again.
- **The command names a different user.** Run it as that user, or from a root shell, where it switches automatically.
- **The command asks for an interactive terminal.** Use `docker exec -it` or your manager's terminal, or use the environment setting instead.
- **"Code invalid or expired".** The code was mistyped or replaced. A server code is also older than 15 minutes, and every start with `ADMIN_RECOVERY` on and every `admin-recover` run issues a new one. A saved code was already used, or [something ended it](#save-recovery-codes-in-advance).
- **"Too many attempts. Wait 15 minutes."** Your address entered ten saved codes. A server code still works.
- **"The server can't check recovery codes".** The app cannot use its recovery folder in its temporary directory, or the disk is full. A saved code you entered is not used up. Look for `admin.recovery.unavailable` in the app's logs, then recreate the container. With a read-only root filesystem, mount a writable `/tmp`.

## Getting Admin Access

There are two ways to promote an account to Admin.

### Method 1: First-administrator setup

Configure email delivery and set `INITIAL_ADMIN_EMAIL` to your email address on
the server, then restart the app. Open the homepage or `/setup`, enter your name
and that email, choose the **Site language**, and request a setup link and code.
Verify either to finish setup and open the Admin Panel. The site language starts
at the language the page is shown in and becomes the
[default language](#defaults) only after verification. Neither sample seeding nor a host invite code is needed,
even when registration is closed.

Only a verified email LOGIN for `INITIAL_ADMIN_EMAIL` can complete setup. A
passkey or matching email reported by a provider cannot promote a user.
Until verification, any account created by setup has no admin privileges. The configured email
is not disclosed on the page. SYSTEM does not count as an existing administrator,
but another administrator blocks bootstrap. When setup is already complete,
`/setup` sends administrators to the panel and other visitors to sign-in.

If no real administrator remains, set the configured address and verify a fresh
LOGIN to recover access. Existing sessions, profile changes and co-host invitations
cannot trigger promotion.

### Method 2: Promotion via the Admin Panel

If you already have one active Admin account, you can promote other users:

1. Navigate to `/admin` > **User management**.
2. Search for the user by name or email address.
3. Click the user's row to open their details.
4. Select `ADMIN` from the **Role** dropdown.
5. Save the change.

---

## Overview

Every button, field, switch and message in the Admin Panel uses the same shared controls as the rest of the site, so a primary action, a secondary action and a delete look the same on every tab. Deletes and revokes are shown in the error color, and in-row actions (**Restore**, **Delete now**, **Download**, **Revoke**) are the compact size. On phones, the menu button at the top opens the section list.

Anything that deletes or overwrites (deleting a user, event, backup or theme preset, resetting all email templates, clearing legacy transport settings) opens a confirmation dialog first. It names the action and says what will happen; **Cancel** or Escape leaves everything unchanged.

The **Overview** tab shows how many [recovery codes](#save-recovery-codes-in-advance) you have left, warns when one was used, and gives a snapshot of your installation:

| Stat             | What it counts                                                |
| ---------------- | ------------------------------------------------------------- |
| **Total Users**  | All registered guest, host, and admin accounts.               |
| **Total Events** | Every event page created (published and cancelled).           |
| **Total RSVPs**  | The sum of all RSVPs submitted by guests across all events.   |
| **Check-ins**    | Active whole-party check-ins recorded from event guest lists. |
| **Invite Codes** | The number of active host-registration invite codes.          |

---

## User Management

Go to `/admin` > **User management** to view and manage accounts. On wide screens the users
are a table with a header row; on a phone each user is a stacked block of labeled values
(User, Contact, Role, Actions), so nothing scrolls sideways.

### Searching Users

Filter the list by entering a search query at the top. The table searches across display names, email addresses, and phone numbers.

Name and email matching is case-insensitive. User and event lists show 25 rows
per page; use **Previous** and **Next** below the list. Search and user role/status
filters apply across all matching records, and changing one returns to page 1.
If loading fails, use **Retry** below the list.

### Creating a User

Click **+ Create User** to open the creation modal and fill in:

- **Name**, **Email**, and (optionally) **Phone** — email and phone must be unique.
- **Role** — `GUEST`, `HOST`, or `ADMIN`.

The welcome email contains a link valid for 48 hours. It prefills the sign-in form so the user can request a fresh link or code. Opening the welcome link does not start a session. If email delivery fails, the account is still created — the dialog stays open with a warning directing you to check **Admin → Notifications** or tell the user to sign in directly at `/auth/sign-in`.

### User Roles

| Role    | Description               | Capabilities                                                                                                                    |
| ------- | ------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `GUEST` | Basic guest account.      | Can RSVP, reply to update blasts, post comments, claim potluck items, and vote in polls. Cannot host events.                    |
| `HOST`  | Standard event organizer. | All guest actions, plus: create event pages, manage guest lists, send blast updates, invite guests, and manage co-hosts.        |
| `ADMIN` | System administrator.     | All host actions, plus: access the Admin Panel, search and moderate all events, delete accounts, and configure system settings. |

> **Co-hosts:** a host can appoint other registered users as co-hosts of an individual event. Co-hosts are not a separate role — they get per-event management rights equivalent to the host's (edit event details, theme, cover image, settings and reminders; manage RSVPs, guest list, potluck, polls, questionnaire fields; send email/SMS blasts and updates; invite guests) with two exceptions that stay with the original host: **deleting the event** and **adding/removing co-hosts**. Server actions enforce this uniformly via a shared authorization check (SEC-30).

### Deleting and Restoring Users

You can delete and manage users from the **User management** tab.

- **Standard Deletion (Grace Period)**: By default, deleting a user schedules their account to be permanently deleted and anonymized in 30 days. During this 30-day grace period, the user's account is suspended, but an admin can click **Restore** to cancel the deletion request and re-enable the account.
- **Immediate Deletion Override**: Admins can bypass the 30-day grace period and immediately anonymize/delete a pending user by clicking **Delete Now** in the user's action column (requires confirmation).
- **Self-Service Revocation**: If a host schedules their own account for deletion from their Profile settings page, they can cancel the deletion request from the same page at any time during the 30-day window.
- **Anonymization Details**: When deletion becomes final (or is done immediately), the user's PII is permanently anonymized: their name is changed to "Deleted User", email and phone are set to `null`, and any custom avatar is removed. The role is reset to `GUEST`. Their guest RSVPs on other events, co-host slots, magic tokens, and active sessions are fully deleted.
- **Event Reassignment**: Events created by the deleted user are not deleted. Instead, they are reassigned to the `"system"` tombstone user account so that guests can still access them and view details.

### Data export requests

Signed-in users download their own data from **Profile → Your data → Download my
data**. Point anyone who asks for a copy of their data there, ideally before they
delete their account. Admins can't download another user's export.

The JSON file contains the user's profile, notification choices and verified
contacts (account-wide and for each RSVP), their RSVPs (answers, plus-one names, check-in time), questionnaire
answers, poll votes, potluck claims, comments posted through their RSVPs,
co-host roles, the details of events they host (with a response count, not the
guest list), and the names and sizes of their uploads. It leaves out other
guests' details, sign-in sessions and links, RSVP edit links, verification
codes and event passwords. Comments written without an RSVP aren't linked to an
account, so they aren't included.

Each account can download its data five times an hour. Guests without an
account can see their RSVP on its edit link but can't download a file. Each
download writes an `account.export` log line with the user ID.

### Filtering Users

The **Users** list can be filtered using the **Role** and **Status** selectors next to the search box:

- **Role Filter**: Filter users by account type (`All Roles`, `ADMIN`, `HOST`, `GUEST`).
- **Status Filter**: Filter users by account state (`All Statuses`, `Active` (default), `Pending Deletion`, `Deleted / Anonymized`).

---

## Event Moderation

Go to `/admin` > **Event moderation** to inspect event pages across your installation.

### Search and Moderation

Search for events by title, slug, or the host's email, and filter by status.

### What Admins Can Do

- View any event's details and guest list (info-only events display **Info only** in the event table instead of an RSVP count), and delete events that violate your rules.
- Admins do not edit event details from inside the Admin Panel. Instead, when an Admin opens a public event page, their permissions supersede the host checks — so they can use the inline editor, manage comments, edit potlucks, and moderate RSVPs exactly like the host.
- **Moderate** opens the event page with the host toolbar. From there, an Admin can open the event's **Settings** and **guest list**, even when the list is host-only, and the back links return to the host toolbar. In Settings an Admin gets the co-host view: owner-only controls, such as deleting the event and managing co-hosts, stay with the owner (delete events from this panel instead). Admins can switch the event's RSVP alerts on or off, but **Your RSVP alerts** is hidden, because those delivery choices belong to each organizer. Access comes from the account's Admin role; adding `?admin=1` to an event URL does nothing for any other account.
- Public event pages and their related settings and RSVP screens use a responsive, single-column layout capped at 600px; compact authentication, confirmation, and modal surfaces remain narrower by design.
- After access is granted, the public event page, RSVP form, guest list, and event settings share the host-selected background effect. Password/private gates, dashboards, exports, social images, and emails remain static and do not expose or animate event effects.
- Admins can use the host guest-list check-in, undo, walk-in, invitation resend, search, attendance summary, and CSV export controls. Check-in is available for every RSVP status, including no-reply, Can't make it, and awaiting-approval guests. These actions are attributed in the host-only activity feed.
- Invitation resend uses the same reviewed preview-and-send path as **Invite guests**, including its CAPTCHA, rate limits, and invitation lock. It sends nothing when the guest has replied, been renamed, or started conflicting with another record since the list loaded. A renamed card asks the organizer to refresh and review; a guest whose record already has a reply (which a reload may still show as unanswered, such as an invitation whose contact matches a responded RSVP) is directed to **Invite → Invite people**, where already-responded guests can be selected deliberately; a conflict must be resolved first. The older unreviewed host invite action has been removed; every host invitation is now sent through the reviewed path.
- The guest list's **All** filter includes both RSVP responses and invited guests who have not responded.
- In Settings → **Questionnaire**, Admins follow the same rules as hosts: a question's type is locked once any guest has answered it, so stored answers keep their meaning; add a new question instead. Choices carry over between dropdown and checkbox, and any other type change starts the question's settings empty. Questions are not changed on upgrade; stored settings are rechecked only when a question's type or settings are next saved.

---

## Defaults

Go to `/admin` > **Defaults** for site-wide defaults that apply to people who have not set their own.

- **Default language:** the language for pages, emails and texts when someone has no saved account language and no language selected in their browser. It saves as soon as you pick a language and confirms with a status line; if saving fails, the previous language stays selected and in effect. People who chose a language keep it, and event details such as titles and descriptions stay as written. Hosts can give an event its own language in **Event Settings → Language**, which applies to that event before this default; see [Event Language](localization.md#event-language). See [Languages and Translation Contributions](localization.md#site-default-language) for the full order.

---

## Host Settings (Invite Codes & Registration)

Go to `/admin` > **Host settings** to control how new hosts join the platform.

### Open Registration

- **Open Registration toggle:** turn on to let anyone register as a host without a code. Turn off to require a valid invite code at registration.

### Creating an Invite Code

When open registration is off, hosts need an invite code. Click **Create New Code** and configure:

- **Code:** type a custom string, or leave blank to generate a random one.
- **Note:** a description (e.g. "For Book Club").
- **Max Uses:** limit how many times the code can be redeemed.
- **Expires At:** an optional date after which the code stops working.

### Managing Codes

Toggle the status next to any code in the table to deactivate or reactivate it instantly.

### Existing environment-provisioned codes

`HOST_INVITE_CODE` no longer provisions codes or gates startup. Existing database
codes keep their status, expiry and usage limits. Manage them here and remove the
obsolete environment variable. New codes are created through this panel.

---

## Sign-in Methods

Check [NEXT_PUBLIC_APP_URL](configuration.md#next_public_app_url) before you open `/admin?tab=signin`. Use the public HTTPS address people actually visit, including any nonstandard port. Keep a second way into your administrator account while testing.

### Passkeys

Passkeys are on by default for a configured HTTPS domain or localhost. Use a fully qualified domain name. IP addresses are unsupported. The configured hostname is the WebAuthn relying-party ID. The app also checks the exact browser origin. Before changing the hostname, have people add a method that works independently of their old passkeys. After the move, register new passkeys and update the callback URLs at each provider.

### OpenID Connect

Providers start disabled. To enable one, open **Sign-in methods**.

1. Copy its callback URL and register it exactly with the provider. For example, the Google callback on `https://rsvp.example.org` is `https://rsvp.example.org/auth/oidc/google/callback`. The other providers use `telegram` or `custom` in place of `google`.
2. Enter the client ID and client secret. Re-enter the secret when changing the issuer or client ID. Keep secrets out of screenshots, logs and support requests.
3. Use **Test connection** for a fresh check of provider discovery, S256 support and the signing-key endpoint. This does not validate credentials. Enable the provider, save and verify a complete sign-in in another browser before relying on it.

Each app process caches validated discovery data for up to five minutes per provider configuration. After changes at the provider, a fresh test may see new endpoints before normal sign-ins do.

| Provider | Setup                                                                                                                                                                                                |
| -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Google   | Use a web application client and register the callback as an authorized redirect URI.                                                                                                                |
| Telegram | Enable the site bot under **Notifications** first. Register the allowed URLs with BotFather. Use the bot's numeric ID as the client ID and its login client secret. Keep the bot API token separate. |
| Custom   | Enter a recognizable label, issuer URL and scopes. Use one HTTPS origin for the issuer and endpoints. Private deployments require [OIDC_PRIVATE_ORIGIN](configuration.md#oidc_private_origin).       |

For a custom provider, use the issuer URL from discovery. The authorization, token and signing-key endpoints must share the issuer's origin. Use HTTPS on port 443 for public providers. A private provider requires an [explicitly trusted origin](configuration.md#oidc_private_origin). The provider must support `client_secret_basic` and advertise PKCE S256 for the authorization code flow. Use space-separated scopes such as `openid profile email`. Include `openid` and omit `offline_access`. Sign in with Apple remains unavailable pending verification of S256 support.

Provider registration follows the normal invitation and open-registration rules. An account can have no email or phone. If a verified email or private Telegram chat matches an existing account, the user must prove that account before linking. Keep email delivery available for first-administrator setup and recovery.

### Changing access

Review the impact before disabling or replacing a method. If a change would remove someone's last usable sign-in method, ask them to set up another one in Profile first. If settings change while you review, refresh and check the impact again. The check uses configuration and enrolled methods. It cannot detect a lost device or guarantee that a provider will respond.

Changing the custom issuer leaves the previous connections on file. They cannot sign people in while another issuer is active. Users can sign in another way and replace the old connection in Profile. Allow time for this transition before retiring the old provider.

---

## Email Settings

Go to `/admin` > **Notifications** to configure outbound email. Settings saved here are stored in the database and override the matching `.env` values immediately, without a container restart.

- **Guest Email Notifications toggle:** when off, no emails are sent to guests (RSVP confirmations, blast updates, reminders, invites). Host sign-in links and admin emails are always sent regardless of this setting.
- **Email Provider:** choose **SMTP**, **Cloudflare REST API**, **Apprise**, or (in development) **Console**.
- **Provider fields:** enter the credentials for the selected provider (SMTP host/port/secure/authentication/username/password, or the relevant Cloudflare REST API fields) plus the **From Address**. Token and secret fields are hidden as you type; the eye button inside the field shows or hides the value, and it starts hidden each time the page loads. Inherited `.env` SMTP credentials stay active when the relay matches `SMTP_HOST`. Turn off **SMTP authentication** explicitly to switch to an anonymous relay. Changing the **SMTP Host** requires re-entering the SMTP password. If an older configuration stored the password without a host, confirm the displayed host and save before sending. Saving a different primary provider leaves saved SMTP settings untouched.
- **Send Test Email:** enter an address and send a test to verify your settings.

See the [Email Setup Guide](email.md) and [Notifications & Apprise](notifications.md) for provider-by-provider walkthroughs.

---

## SMS Settings

Go to `/admin` > **Notifications** to configure [Apprise SMS](notifications.md). Apprise supports `twilio://`, `msgbird://`, `vonage://` and `telnyx://` gateways. Direct Twilio REST credentials were retired in `v3.0.0`.

- **SMS Notifications toggle:** when on, guests receive SMS confirmations, blast updates, reminders, and link-based invites once an active Apprise SMS gateway is configured.
- **Test gateway:** send a test SMS through your configured Apprise SMS gateway to verify delivery.

---

## Database Backups

Go to `/admin` > **Database backups** to manage PostgreSQL database snapshots. Backups are created with `pg_dump` and saved to the persistent `/app/data/backups` volume.

### Backup Schedule

Pick a schedule from the preset dropdown: **Disabled**, **Every hour**, **Every 6 hours**, **Daily at midnight**, **Every 3 days**, **Weekly**, or **Custom**. Choosing **Custom** reveals a field for a standard 5-field cron expression (e.g. `0 0 * * *` for daily at midnight).

- **Backups to Retain:** set how many snapshots to keep. When a new backup runs, the oldest files beyond this limit are deleted automatically to control disk usage.

### Manual Actions

- **Create Backup Now:** trigger an immediate `pg_dump` snapshot. Both manual
  and scheduled dumps pre-create `.partial` files with owner-only `0600` permissions,
  atomically rename on success, and clean up failed partial files.
  If creation or deletion fails, the panel shows a generic error. Check
  `backup.failed`, `backup.delete_failed` or `admin.backup_delete_failed` at that
  time. A `terminated` dump may have reached its nine-minute timeout. For
  `backup.cleanup_failed`, inspect the backup directory for an incomplete dump
  before using any file for recovery. A separate timestamp or rotation error
  can follow a successful dump. Verify the file and retention settings.
  See [troubleshooting](configuration.md#troubleshooting-application-events).
- **Download:** stream an ordinary backup archive to your browser via a secure, admin-authenticated route.
- **Delete:** permanently remove a backup file from disk.

### Keeping copies off the server

Backups stay in `data/backups/` on the server that runs the app. The app doesn't
send them to cloud storage. To recover from a lost disk or server, copy them
somewhere else on a schedule with a tool you already use, such as
[restic](https://restic.net/), [rclone](https://rclone.org/) or your host's
snapshot service:

- Copy both `data/backups/` and `data/uploads/`. A database backup doesn't
  contain uploaded covers or avatars.
- Run the copy after the scheduled backup finishes, so it picks up the newest
  file.
- Backups contain guests' names, emails, phone numbers and answers. Keep the
  copies encrypted and limit who can read them.
- Keep `SESSION_SECRET` and `ENCRYPTION_KEY` with your server records but
  separate from the backup copies. Saved email and SMS credentials can't be
  read after a restore without the same `ENCRYPTION_KEY`.
- Create new [recovery codes](#save-recovery-codes-in-advance) after a restore.
- Test a restore occasionally into a spare database (`psql "<database URL>" -f backup_<time>.sql`).

For example, with restic and a repository you've already set up:

```bash
restic backup /path/to/rsvp-to-me/data/backups /path/to/rsvp-to-me/data/uploads
restic forget --keep-daily 14 --keep-weekly 8 --prune
```

### Migration snapshots

Migration snapshots under `data/backups/pre-migration/` use a separate fixed
policy: keep seven startup snapshots and seven secret-recovery snapshots.
Secret conversion and selective rollback share the recovery pool; old
unclassified `pre-migration_*.sql` files also count as recovery snapshots.
Routine startups cannot rotate recovery points out of that pool. Rotation
runs only after a new dump succeeds; a failed dump leaves existing snapshots
untouched. Incomplete `.partial` files are never listed or counted as completed
backups. Retention failures log a warning and retain the successful snapshot;
check storage permissions if disk usage keeps growing.

The Admin Backups table shows their filenames, dates, sizes and type as read-only
metadata. Browser download/delete controls apply only to ordinary backups.
Migration snapshots may contain legacy plaintext credentials: protect them as
secrets, keep the original encryption key, and copy any recovery point you need
long term to protected storage before retention replaces it. Server operators
can manage those copies directly on disk after verifying recovery needs.

---

## Theme Presets

Go to `/admin` > **Theme presets** to manage the preset themes hosts can choose from in their event settings.

- **Create / Edit / Delete presets:** configure a preset's base style, accent colors, gradients, decorations, title, and description.
- **Heading font:** each preset can optionally carry a **heading font** chosen from the curated registry (`lib/fonts.ts`) — 12 Google Fonts self-hosted at build time (no runtime requests to Google, works offline/air-gapped). Hosts applying the preset get the font automatically and can override it per event. Leave it on **Theme default** to use the base style's built-in typography.
- **Active vs. inactive:** inactive presets are hidden from hosts but kept for later use.
- **Readable text is automatic:** you choose colors only. Every text color on the event page
  (body text, links, status colors, and the title and date on the page background) is derived
  from the preset's colors and card opacity so it meets WCAG AA. Bold presets use a dark title on
  light gradients and white text directly on other gradients with no background shade. Built-in presets are
  checked by `tests/lib/theme-contrast-sweep.test.ts`. If an extreme gradient leaves no readable
  text color at a very low card opacity, the card is shown slightly more opaque. Emails made
  from the preset get the same treatment on their own surfaces; see
  [Themed Email Templates](email.md#themed-email-templates). To check a preset's emails, pick
  it as the **Sample theme** under **Admin → Notifications → Email Templates**.

These presets populate the theme picker that hosts see when customizing an event page.

### Theme Typography & Effects (schema notes)

- The host-facing **Settings → Theme** section is split into three tabs — **Theme** (presets + custom colors), **Effects** (built-in sets, local icon search and mixtures, with Amount/Size/Speed/Movement controls), and **Font** — all saving to the same `EventTheme` row. The selected font is applied only to the main event title; section headings and body text retain the standard UI font.

- `EventTheme` stores these host-editable fields beyond colors: `fontId` (heading font), and `effectId` / `effectIconIds` / `effectDensity` / `effectSpeed` / `effectSize` / `effectMovement` (the animated background layer). `effectId` is a built-in set id, `custom` for a mixture of one to three library icons listed in `effectIconIds` (empty otherwise), or `NULL` for none. `effectSize` is a sprite size multiplier from `1` (each set's designed size; `NULL` on legacy rows means the same) to `10`; new effects start at `3`. `effectMovement` is `up`, `down`, `random` or `NULL` (each built-in set's own direction; random for a mixture). Amount writes `effectDensity` only. `ThemePreset` stores `fontId` only — **effects are never part of a preset**; they are purely per-event and default to off.
- Valid values are validated server-side against the registries in `lib/fonts.ts` and `lib/effects.ts` (`effectSize` against the `EFFECT_SIZE_MIN`/`EFFECT_SIZE_MAX` bounds there); library icon ids must also exist in the local catalog read by `lib/effect-catalog.ts` (see [Upgrading](upgrading.md) for its packaging and licenses). To add a font or an effect set, extend those registries (fonts also need a loader entry in `app/fonts.ts`; effect sets need SVG sprites under `public/effects/<set>/`).
- **Email degradation:** custom fonts degrade to an email-safe stack declared per font in `lib/fonts.ts`; effects are web-only and never render in email. See `lib/email-theme.ts` for the contract.
- Effects respect the guest's `prefers-reduced-motion` setting automatically (the layer is hidden via CSS). Independently of that, every viewer can choose **Hide effects** from the top-bar menu; signed-in viewers open the menu from their profile picture, while signed-out viewers use the circular hamburger button. The choice persists in the browser's `localStorage` (`rsvp:hide-effects`) — no server state is involved.

---

## Admin Security Notes

- Stored credentials (OpenID Connect client secrets, SMTP password, Cloudflare API token, Apprise auth/gateways) are AES-256-GCM encrypted in the database using the `ENCRYPTION_KEY` (falling back to `SESSION_SECRET` if it is not set), to limit exposure if the database is ever leaked.
- Sensitive values are masked (as `••••••••`) before being sent to the browser.
- Administrator recovery codes are stored only as keyed hashes. Backups and account exports never contain a usable code.
- Admins can use their enrolled sign-in methods after setup. There is no separate administrator password.
- Actions taken within the Admin Panel are not currently recorded in the public activity feed.
- **Event visibility and password gates are enforced consistently across every event sub-route.** A single access check (`resolveEventAccess` in `lib/eventAccess.ts`) backs the event page, the guest list (`/e/[slug]/guests`), the RSVP form (`/e/[slug]/rsvp`), and the calendar export (`/e/[slug]/calendar.ics`). A `PRIVATE` or password-protected event cannot be reached through any of these by guessing the URL — access requires a host/co-host session, an admin moderating with `?admin=1`, the signed unlock cookie set after entering the password, or a valid guest RSVP token.
- **Guest contact details never leave the server for non-hosts.** On the guest list, per-guest edit tokens, email addresses, phone numbers, and private questionnaire answers are stripped from the page data unless the viewer is a host, co-host, or admin — they are not merely hidden in the UI.

Administrators can choose [system alerts](notifications.md#system-alerts) in their profile.
