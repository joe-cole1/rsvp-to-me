# RSVP to Me

A beautiful, self-hosted, social-first event and RSVP platform for personal events (house parties, wine nights, dinners). No payments, no ticketing — just invite links, RSVPs, connection, and social coordination.

[Screenshots](#screenshots) · [Features](#core-features) · [Quick Start](#quick-start) · [Host Guide](docs/host/getting-started.md) · [Admin Guide](docs/admin/installation.md) · [Releases](https://github.com/joe-cole1/rsvp-to-me/releases) · [License](#license)

## Screenshots

### Guest event page

![Wine Night guest event page with a cover image and Going, Maybe, and Can't go RSVP choices](public/docs/images/event-guest-view.png)

Guests see a themed invitation and can respond directly from the event page.

### Host dashboard

![Host dashboard showing event filters, a New event card, and the upcoming Wine Night event](public/docs/images/host-dashboard.png)

Hosts can create events, review upcoming gatherings, and track responses from their dashboard.

Explore [guest management](docs/host/guest-list.md#guest-management-preview) and [theme customization](docs/host/customizing-your-page.md#theme-customization-preview) in the host guides.

## How It Works

1. **Create an event:** Set the title, date, time, and location.
2. **Make it yours:** Choose a theme, add a cover image, and set visibility and RSVP options.
3. **Invite your guests:** Share the event link or send email and optional SMS invitations.
4. **Manage the gathering:** Track responses, coordinate food and plans, send updates, and check guests in.

**Hosts** sign in with a magic link. **Guests** can RSVP without creating an account and use their personal edit link to update their response while changes are allowed. Private events still require the appropriate invitation or access. See the [Host Guide](docs/host/getting-started.md) for the full workflow.

## Core Features

### Make each event your own

- **Themes and covers:** Dark, Soft, and Bold base themes, seasonal presets, custom colors, and cover image uploads.
- **Fonts and effects:** Event-title fonts and optional animated backgrounds, with matching static email styling.
- **Privacy controls:** Public, unlisted, and private events, password protection, and guest-list visibility settings.

### Keep guests connected

- **Simple RSVPs:** Going, Maybe, or No responses, plus-ones, approval rules, capacity limits, and custom questionnaires.
- **Shared planning:** Threaded comments, interactive polls, and potluck claims.
- **Invitations and updates:** Email invitations, automatic reminders, host messages, and optional SMS via Apprise.

### Give hosts the tools they need

- **Passwordless access:** Email and SMS offer magic links and codes. Signal and Telegram use six-digit codes only. Hosts can also use passkeys and invite co-hosts.
- **Guest management:** Search and filter responses, check in parties, add walk-ins, and export the guest list and questionnaire answers to CSV.
- **Administration:** Manage users, events, host invite codes, and system configuration from the Admin Control Panel.

## Before You Install

| Requirement               | What to expect                                                                                                                                    |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| Docker and Docker Compose | The release Compose file runs the app with PostgreSQL; you do not need to install Node.js on the host.                                            |
| A reachable app URL       | Use localhost for a local trial, or a stable URL reachable by your guests for a shared deployment.                                                |
| Email delivery            | Configure SMTP, Cloudflare Email REST API, or Apprise before production sign-in. Production images do not print magic links in logs.              |
| SMS (optional)            | Connect an Apprise sidecar SMS gateway (`twilio://`, `msgbird://`, `vonage://` or `telnyx://`) for text-message sign-in, invitations, or updates. |

For a populated local test instance, see [Sample Data and Screenshots](docs/admin/sample-data.md). It explains the seeded accounts and development sign-in workflow.

---

## Quick Start

This section gets your **RSVP to Me** installation up and running in a few steps. For the full guide, see [docs/admin/installation.md](docs/admin/installation.md).

### Prerequisites

- [Docker and Docker Compose](https://docs.docker.com/compose/install/) installed on your machine.
- A stable URL or IP address (e.g., `http://localhost:3000` or `https://rsvp.yourdomain.com`) where you and your guests can reach the application. A plain-HTTP address other than `localhost` needs an [extra setting](docs/admin/configuration.md#disable_hsts).

### Step-by-Step Setup

1. **Get the files**
   Open a terminal and run the following command to download the required deployment files:

   ```bash
   mkdir rsvp-to-me && cd rsvp-to-me
   curl -fLO https://raw.githubusercontent.com/joe-cole1/rsvp-to-me/main/docker-compose.release.yml
   curl -fLO https://raw.githubusercontent.com/joe-cole1/rsvp-to-me/main/.env.example
   ```

   Use `docker-compose.release.yml` explicitly even if you cloned the repository.
   The root `docker-compose.yml` builds from source, and its automatic override
   is for native development.

2. **Create your configuration file**
   Create a `.env` file by copying the example template:
   - **Linux/Mac (Terminal):**
     ```bash
     cp .env.example .env
     ```
   - **Windows (PowerShell):**
     ```powershell
     Copy-Item .env.example .env
     ```

3. **Configure the minimum required values**
   Open the `.env` file in your preferred text editor (like Notepad on Windows or Nano on Linux/Mac) and configure these variables:
   - `POSTGRES_PASSWORD`: A strong password for the bundled PostgreSQL container. Docker Compose uses this to run PostgreSQL and to build the app's database URL. It is required — there is no default password, and `docker compose -f docker-compose.release.yml up` fails fast if it is unset.
   - `SESSION_SECRET`: A secure, random string (at least 32 characters) used to encrypt cookies. You can generate one with the command `openssl rand -base64 32` or via [generate-secret.vercel.app/32](https://generate-secret.vercel.app/32).
   - `NEXT_PUBLIC_APP_URL`: The URL where guests will visit your app (e.g. `http://localhost:3000` or `https://rsvp.yourdomain.com`). No trailing slash.
   - `INITIAL_ADMIN_EMAIL`: Your email address. When you log in with this email, your account is promoted to Administrator.
   - Configure SMTP, Cloudflare Email REST API, or Apprise using the [Email Setup Guide](docs/admin/email.md) before your first sign-in. Production images do not print magic links in logs.
   - Host invite codes are created in the Admin Panel after setup; no environment invite code is needed.

4. **Start the application**
   Run the following command in the same directory as your `docker-compose.release.yml` to pull images and start the services. Using Dockhand, Portainer or another container manager? See [Container Managers and Other Setups](docs/admin/installation.md#container-managers-and-other-setups).

   ```bash
   docker compose -f docker-compose.release.yml up -d
   ```

5. **Verify the container logs**
   Check the web server logs to make sure the app started successfully:

   ```bash
   docker compose -f docker-compose.release.yml logs -f app
   ```

   Press `Ctrl+C` to exit the logs view once you see a line with `Ready in`.

6. **Log in and configure Admin Access**
   - Open your browser and navigate to the URL you configured in `NEXT_PUBLIC_APP_URL`.
   - The homepage opens `/setup` when no real administrator exists. Enter your name and the address configured as `INITIAL_ADMIN_EMAIL`.
   - Configure email delivery first, then verify the setup link or code to open `/admin`. No seeding or host invite code is needed.
   - Manage subsequent host invite codes in the Admin Panel.

---

## Contributing

Bug reports, feature suggestions, questions, documentation, translations, and code
contributions are welcome. Start with the [contributing guide](CONTRIBUTING.md)
for development setup, validation, and contribution licensing, or use the
[issue chooser](https://github.com/joe-cole1/rsvp-to-me/issues/new/choose).

## Detailed Documentation Guides

For in-depth explanations of specific features, configurations, and operations, refer to the guides below:

| Guide                                                    | Description                                                                                    |
| -------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| [Installation Guide](docs/admin/installation.md)         | Full setup walkthrough, Docker setup, data backups, and HTTPS reverse proxies.                 |
| [Configuration Reference](docs/admin/configuration.md)   | Comprehensive list and explanation of every environment variable.                              |
| [Email Setup Guide](docs/admin/email.md)                 | Setting up SMTP (Gmail, Outlook, Cloudflare SMTP, SES, etc.), Cloudflare REST API, or Apprise. |
| [Notifications & Sidecar](docs/admin/notifications.md)   | Configuring the optional Apprise sidecar for SMS, email, Telegram, Signal, and push.           |
| [Admin Panel Guide](docs/admin/admin.md)                 | Managing user accounts, event moderation, custom invite codes, and system configurations.      |
| [Host Guides](docs/host/)                                | Step-by-step guides for event hosts: creating events, RSVPs, invitations, and more.            |
| [Safe Upgrading Guide](docs/admin/upgrading.md)          | Instructions on updating to new versions safely without losing any database data.              |
| [Sample Data and Screenshots](docs/admin/sample-data.md) | Seeded test accounts, local sign-in, and the desktop screenshot checklist.                     |
| [Architecture Map](ARCHITECTURE.md)                      | Developer map of runtime boundaries, subsystems, entry points, and common change locations.    |

## License

Copyright (C) 2026 Joseph Cole and contributors.

RSVP to Me is free software licensed under the **GNU Affero General Public License,
version 3 only** (`AGPL-3.0-only`). See [LICENSE](LICENSE) for the complete terms,
including the warranty disclaimer.

You may use, modify, self-host, and redistribute the application, including for
commercial purposes, subject to the license. Distributing covered versions or
providing a modified version over a network carries source-code and notice
obligations described in the license.

Contributions are welcome under the same license. Contributors retain their
copyright. Third-party dependencies and vendored components retain their own
licenses and notices.
