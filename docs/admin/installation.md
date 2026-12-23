---
title: Installation
description: Docker setup, deployment, HTTPS, and troubleshooting.
category: Getting Started
audience: admin
order: 10
---

# Installation Guide

This guide walks you through deploying **RSVP to Me** on any machine that can run Docker. You do not need to know how to program, compile code, or manage a database beyond the steps described here.

---

## Table of Contents

1. [Prerequisites](#prerequisites)
2. [What You Are Installing](#what-you-are-installing)
3. [Step 1 — Install Docker](#step-1--install-docker)
4. [Step 2 — Get the Files](#step-2--get-the-files)
5. [Step 3 — Configure Your Environment](#step-3--configure-your-environment)
6. [Step 4 — Start the Application](#step-4--start-the-application)
7. [Step 5 — First Login and Admin Setup](#step-5--first-login-and-admin-setup)
8. [Understanding Your Data & Backups](#understanding-your-data--backups)
9. [Connecting Database Tools](#connecting-database-tools)
10. [Stopping, Starting, and Restarting](#stopping-starting-and-restarting)
11. [Container Managers and Other Setups](#container-managers-and-other-setups)
12. [HTTPS and Custom Domains](#https-and-custom-domains)
13. [License and Source Code](#license-and-source-code)
14. [Troubleshooting](#troubleshooting)

---

## Prerequisites

Before you begin, you need:

- **A machine to run the app on.** This can be a local server, a continuously running desktop/laptop, a Raspberry Pi (4 or 5), a virtual private server (VPS), or a NAS (e.g. Synology, Unraid) supporting Docker.
- **Docker and Docker Compose** installed on that machine.
- **A stable URL or IP address** where guests can reach the application, preferably with HTTPS (e.g. `https://rsvp.yourdomain.com`). A plain-HTTP address such as `http://192.168.1.50:3000` is only for a private network. It needs [`DISABLE_HSTS`](configuration.md#disable_hsts) and has limits.
- **An email account** to send invitation blasts, magic links, and reminders (e.g. Gmail, Outlook, or Amazon SES).

---

## What You Are Installing

RSVP to Me runs as a set of Docker containers defined in `docker-compose.release.yml`:

| Container  | Purpose                                                                                                                                                                                                                                     |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `app`      | The main web server. It handles webpage rendering, responsive image optimization, guest RSVPs, comment boards, and admin actions. It also runs the in-process cron scheduler for reminders and backups. Runs on port `3000`.                |
| `postgres` | PostgreSQL 18 database — stores all users, events, RSVPs, application data, rate limits, cron locks, and delivery diagnostics. Reachable only by the `app` container on the internal Docker network — it is **not** exposed on a host port. |
| `apprise`  | Optional notification sidecar (`--profile apprise`, digest-pinned `caronc/apprise`). Runs stateless on an isolated `notify` network with no host port published in production and no network path to `postgres`.                            |

---

## Step 1 — Install Docker

If Docker and Docker Compose are already installed, skip to [Step 2](#step-2--get-the-files).

### Linux (Ubuntu/Debian)

Open your terminal and run the following commands to install Docker:

```bash
curl -fsSL https://get.docker.com -o get-docker.sh
sh get-docker.sh
```

To run Docker commands without needing `sudo` every time, add your current user to the `docker` group:

```bash
sudo usermod -aG docker $USER
```

Log out of your Linux session and log back in to apply this change.

### Mac

Download and install **Docker Desktop** from the [Official macOS Install Page](https://docs.docker.com/desktop/install/mac-install/).

### Windows

Download and install **Docker Desktop** from the [Official Windows Install Page](https://docs.docker.com/desktop/install/windows-install/). Ensure WSL 2 (Windows Subsystem for Linux) is selected during installation.

### Verify the Installation

Verify that Docker is running by printing the versions:

```bash
docker --version
docker compose version
```

---

## Step 2 — Get the Files

You need the `docker-compose.release.yml` and `.env.example` files to deploy.
Use the explicit `-f docker-compose.release.yml` commands below for either option.
The root `docker-compose.yml` builds from source, and the automatically loaded
`docker-compose.override.yml` is for native development and disables the app service.

### Option A: Clone the Repository (recommended)

If you have Git installed, clone the repository:

```bash
git clone https://github.com/joe-cole1/rsvp-to-me.git
cd rsvp-to-me
```

### Option B: Download the Files Directly

Alternatively, create a directory and download the setup files:

```bash
mkdir rsvp-to-me
cd rsvp-to-me
curl -fLO https://raw.githubusercontent.com/joe-cole1/rsvp-to-me/main/docker-compose.release.yml
curl -fLO https://raw.githubusercontent.com/joe-cole1/rsvp-to-me/main/.env.example
```

---

## Step 3 — Configure Your Environment

All configuration is done in a file named `.env` in the same directory as your `docker-compose.release.yml`.

### Create the .env File

Copy the example configuration:

- **Linux/Mac:**
  ```bash
  cp .env.example .env
  ```
- **Windows (PowerShell):**
  ```powershell
  Copy-Item .env.example .env
  ```

Open the `.env` file in a text editor.

### Minimum Required Variables

You must set at least these variables before launching:

1. **`POSTGRES_PASSWORD`**: A secure password for the PostgreSQL database container.
   > **Enforced.** The compose files ship **no default password** — if this variable is missing or empty, `docker compose -f docker-compose.release.yml up` refuses to start and prints an error (`POSTGRES_PASSWORD is required - set a strong value in .env`). The database is also not published on a host port, so it is only reachable by the app container on the internal Docker network.
2. **`SESSION_SECRET`**: A secure, random string (at least 32 characters) used to encrypt user session cookies.
   - _CLI (Linux/Mac):_ Run `openssl rand -base64 32` to generate a key.
   - _CLI (Windows PowerShell):_ Run `[Convert]::ToBase64String((1..32 | ForEach-Object { [byte](Get-Random -Max 256) }))`.
   - _Web:_ Generate it via [generate-secret.vercel.app/32](https://generate-secret.vercel.app/32).
3. **`NEXT_PUBLIC_APP_URL`**: The public URL that users and guests will visit (e.g. `https://rsvp.yourdomain.com`). No trailing slash.
4. **`INITIAL_ADMIN_EMAIL`**: Your email address. Successfully verifying a sign-in magic link or its paired 6-digit code for
   this email promotes the account to Administrator only when no administrator exists. Registration,
   existing sessions, profile links, and co-host invitations cannot trigger bootstrap promotion.

> **Warning:** Your `.env` file contains sensitive passwords and secrets. Never commit it to a public repository. Ensure it is added to your `.gitignore` file.

### Recommended: Enable Bot Protection

For an internet-facing installation, create a **Managed** widget under Cloudflare Turnstile, add the
hostname from `NEXT_PUBLIC_APP_URL`, and copy both credentials into `.env`:

```env
TURNSTILE_SITE_KEY="your-site-key"
TURNSTILE_SECRET_KEY="your-secret-key"
```

Turnstile is optional so local and private installations can run without Cloudflare. Leaving both
values empty disables it. Setting only one value causes protected submissions to fail, so always
configure or remove the pair together. See the
[Configuration Reference](./configuration.md#cloudflare-turnstile) for the protected operations and
administrator bypass behavior.

---

## Step 4 — Start the Application

The application process runs as the fixed non-root user and group `10001:10001`.
No host-side ownership setup is required. On startup, the container creates the
required `./data/uploads` and `./data/backups` folders, repairs ownership left by
older images within those two application-owned bind mounts, and drops
privileges before running migrations or any application code.

From inside your `rsvp-to-me` directory, start the containers. Using Dockhand, Portainer or another container manager instead? See [Container Managers and Other Setups](#container-managers-and-other-setups).

```bash
docker compose -f docker-compose.release.yml up -d
```

To also start the optional Apprise notification sidecar (isolated on the `notify` network with `APPRISE_API_URL="http://apprise:8000"`):

```bash
docker compose -f docker-compose.release.yml --profile apprise up -d
```

Without a command line, use the [`COMPOSE_PROFILES` setting](notifications.md#start-the-sidecar-without-a-command-line) instead.

_What this command does:_

- Downloads and starts the PostgreSQL 18 and web server containers.
- Runs database migrations automatically on first startup.
- Launches all containers in the background.

> **Production data:** Keep `SEED_TEST_DATA="false"` in `.env`, as in the example. Both release and source-build Compose files honor this setting and do not force sample data on. First-administrator setup uses `/setup` and requires no seed or host invite code.

Verify the container status:

```bash
docker compose -f docker-compose.release.yml ps
```

Verify that the web app started successfully by checking the logs:

```bash
docker compose -f docker-compose.release.yml logs -f app
```

Press `Ctrl+C` to stop watching the logs (the containers will remain running).

You can also test the health check endpoint:

```bash
curl http://localhost:3000/api/health
```

It should return: `{"status":"ok"}`.

> The health endpoint is intentionally minimal for anonymous callers — `200` `{"status":"ok"}` when healthy, `503` `{"status":"unavailable"}` when not. To see the detailed body (database migration state and timestamp), set the optional `HEALTH_CHECK_TOKEN` variable in `.env` and pass it in the `x-health-token` header — see the [Configuration Reference](./configuration.md#health_check_token).

---

## Deploying from GitHub (No Local Clone Required)

If you want to run the latest code directly from GitHub without cloning the repository locally, use `docker-compose.dev.yml`. This is useful for running RSVP to Me on any server with just Docker installed.

### Usage

```bash
# Download just the two files you need
mkdir rsvp-to-me && cd rsvp-to-me
curl -fLO https://raw.githubusercontent.com/joe-cole1/rsvp-to-me/main/docker-compose.dev.yml
curl -fLO https://raw.githubusercontent.com/joe-cole1/rsvp-to-me/main/.env.example
cp .env.example .env   # fill in your secrets

docker compose -f docker-compose.dev.yml up --build -d
```

To update to the latest code:

```bash
docker compose -f docker-compose.dev.yml up --build -d
```

---

## Step 5 — First Login and Admin Setup

1. Configure SMTP, Cloudflare Email REST API, or Apprise using the [Email Setup Guide](email.md), and set `INITIAL_ADMIN_EMAIL` to your email address before starting the app. Production images never print login links or codes in logs.
2. Open the configured site URL. With no real administrator, it opens `/setup`.
3. Enter your name and the configured email address, choose the **Site language** for people who have not picked one (it starts at the page's language), then select **Send setup link and code**. No invite code, open registration, or sample data is required. The site language is saved only after verification; change it later in **Admin Panel → Defaults**.
4. Open the emailed link or enter the paired 6-digit code. Both expire after 15 minutes and using one invalidates both. Your role becomes ADMIN only after verification, and the Admin Panel opens.
5. Create host invite codes in **Admin Panel → Host settings** if registration will remain closed. `HOST_INVITE_CODE` is retired; existing database codes are preserved.

If the setup page says configuration is missing, set `INITIAL_ADMIN_EMAIL`,
configure email delivery, recreate the app container to load the new environment,
and reload. A plain restart (`docker compose restart`, `docker restart` or a
container manager's restart button) does not load changed settings.

---

## Understanding Your Data & Backups

By default, the application uses **bind mounts** — a Docker feature that links
folders on your host machine to folders inside the container so data survives
restarts and upgrades. The samples map `./data/uploads` and `./data/backups` to
the corresponding application paths. PostgreSQL keeps its own
separate bind mount.

The startup entrypoint automatically keeps only the mapped uploads and backups
directories writable by the application account. It never recursively changes
arbitrary siblings under `/app/data`, so a custom layout can safely keep
`pg_data`, uploads, and backups beneath one host parent. The
entrypoint permanently drops to UID/GID `10001:10001` before migrations,
uploads, backups, or the web server run.

Your data is stored in these paths:

- **`./pg_data/`**: PostgreSQL data directory containing all users, events, RSVPs, comments, polls, and potlucks.
- **`./data/uploads/`**: Uploaded cover images and profile avatars.
- **`./data/backups/`**: Database backup files (`.sql` dumps from `pg_dump`).

### Built-in Backups Manager (Recommended)

**RSVP to Me** features a database backup manager located in the **Database backups** tab in the **Admin Panel**.

With this panel, you can:

- **Configure automated backups:** Input a cron schedule (e.g. `0 0 * * *` for daily backups at midnight) to run backups automatically.
- **Adjust rotation limits:** Configure how many backups to keep (e.g. 7) before older files are deleted.
- **Trigger manual backups:** Immediately execute `pg_dump` to create a backup.
- **Download & Delete backups:** Download or delete ordinary scheduled/manual archives.
- **Migration snapshots:** View read-only metadata for startup and secret-recovery
  snapshots. These use separate fixed retention pools of seven files each and
  can contain legacy plaintext credentials. See [Database Backups](admin.md#database-backups).

### Manual Backups

Use `pg_dump` via the postgres container to create a backup at any time. Run these commands in the deployment folder. They save the backup in a new folder in your home directory, because `./data/backups` belongs to the app's own user.

**Backup commands (Linux, macOS and PowerShell 7):**

```bash
mkdir "$HOME/rsvp-backup" &&
docker compose -f docker-compose.release.yml exec -T postgres pg_dump -U postgres -f /tmp/rsvp-backup.sql rsvp_db &&
docker compose -f docker-compose.release.yml cp postgres:/tmp/rsvp-backup.sql "$HOME/rsvp-backup/manual-backup.sql" &&
docker compose -f docker-compose.release.yml exec -T postgres rm /tmp/rsvp-backup.sql
```

- **The folder already exists?** The commands stop, so an earlier backup is never overwritten. Choose another folder name and use it in both places.
- **Windows PowerShell 5.1** does not know `&&`. Leave it out and run the lines one at a time. Stop if one reports an error.
- Near the end of `manual-backup.sql` there must be a line that says `PostgreSQL database dump complete`.
- The file contains guests' contact details. Keep it private, and copy it to another machine.
- It holds the database only. Copy `./data/uploads` and `.env` as well.

With plain Docker, run the same steps on the Docker host with the PostgreSQL container's name:

```bash
mkdir "$HOME/rsvp-backup" &&
docker exec <postgres-container> pg_dump -U postgres -f /tmp/rsvp-backup.sql rsvp_db &&
docker cp <postgres-container>:/tmp/rsvp-backup.sql "$HOME/rsvp-backup/manual-backup.sql" &&
docker exec <postgres-container> rm /tmp/rsvp-backup.sql
```

In a container manager without a host shell, use the [Built-in Backups Manager](#built-in-backups-manager-recommended). It writes to the host folder mounted at `/app/data/backups`.

> **Caution:** Running `docker compose -f docker-compose.release.yml down -v` deletes all Docker volumes. While RSVP to Me uses a local directory bind mount, running this with custom setups might lead to permanent data loss. Always omit the `-v` flag to protect your data.

---

## Connecting Database Tools

For security, PostgreSQL is **not published on a host port** — it is only reachable on the stack's internal Docker network. If you previously connected tools to `localhost:5432`, use one of these patterns instead.

### Option A: Run the client inside the container (simplest)

No network exposure at all — the client runs where the database lives:

```bash
docker compose -f docker-compose.release.yml exec postgres psql -U postgres -d rsvp_db
```

With plain Docker, run `docker exec -it <postgres-container> psql -U postgres -d rsvp_db`. In a container manager, open the PostgreSQL container's terminal and run `psql -U postgres -d rsvp_db`.

This is also how the backup commands in this guide work.

### Option B: Loopback-only host port (desktop GUI clients)

If you need a host-reachable port for a GUI client (DBeaver, pgAdmin, TablePlus) on the **same machine**, create a local `docker-compose.tools.yml` next to your `docker-compose.release.yml`:

```yaml
services:
  postgres:
    ports:
      - "127.0.0.1:5432:5432"
```

Then run `docker compose -f docker-compose.release.yml -f docker-compose.tools.yml up -d` to apply it. Explicit release-file commands do not automatically load an override; keep both `-f` arguments when using this optional configuration. Binding to `127.0.0.1` restores `localhost:5432` for tools on that machine only — the database is still **not** exposed to the network. Never use a bare `"5432:5432"` mapping in production; that publishes the database on all interfaces.

### Option C: Join the stack's Docker network (tools in other containers/stacks)

Containers from other Docker stacks can talk to the database directly by joining this stack's network — no host port needed. The network is named `<project>_default`, where `<project>` is the folder containing your `docker-compose.release.yml` (confirm with `docker network ls`).

In the other stack's compose file, declare the network as external and attach your tool to it:

```yaml
services:
  my-db-tool:
    # ...
    networks:
      - rsvp
networks:
  rsvp:
    external: true
    name: rsvp-to-me_default # adjust to your actual network name
```

Or attach an already-running container ad hoc:

```bash
docker network connect rsvp-to-me_default my-db-tool
```

The tool can then connect with `postgresql://postgres:<POSTGRES_PASSWORD>@postgres:5432/rsvp_db`. If the other stack has its own service named `postgres`, use this stack's full container name instead (e.g. `rsvp-to-me-postgres-1`, from `docker compose -f docker-compose.release.yml ps`) to avoid an ambiguous hostname.

---

## Stopping, Starting, and Restarting

Manage your containers using these CLI commands:

- **`docker compose -f docker-compose.release.yml stop`**: Stops the stack and gives the app 30 seconds to shut down gracefully.
- **`docker compose -f docker-compose.release.yml start`**: Starts the stopped application.
- **`docker compose -f docker-compose.release.yml restart`**: Restarts the containers. It does not load changed `.env` values; recreate the app with `docker compose -f docker-compose.release.yml up -d --force-recreate app` for that.
- **`docker compose -f docker-compose.release.yml down`**: Stops and removes the application container. The `./data` directory on the host remains intact.

In a container manager, use its stop, start, restart and redeploy controls. See [Container Managers and Other Setups](#container-managers-and-other-setups).

---

## Container Managers and Other Setups

The commands in these guides use Docker Compose from the folder that holds `docker-compose.release.yml`. Web container managers such as Dockhand, Portainer, Unraid and Synology Container Manager run the same containers through their own screens. The application behaves the same on all of them.

### Deploy with a container manager

- If your manager can deploy a Compose file (often called a stack or project), deploy `docker-compose.release.yml` and keep both services together.
- The Compose file reads settings from `.env` and builds `DATABASE_URL` from `POSTGRES_PASSWORD`. Give the stack the same values in whatever way your manager supports. After deploying, check the app container's environment.
- Make sure `./data/uploads`, `./data/backups` and `./pg_data` point at persistent host folders. Some managers resolve relative paths from their own data folder, so absolute host paths are safer.

### Equivalent actions

| Task                    | Docker Compose                                                                           | Container manager                                                                                              | Plain Docker                                                                  |
| ----------------------- | ---------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| Apply changed settings  | `docker compose -f docker-compose.release.yml up -d --force-recreate app`                | Edit the environment and redeploy                                                                              | Recreate the container with the new values                                    |
| Read the app's logs     | `docker compose -f docker-compose.release.yml logs app`                                  | The app container's log view                                                                                   | `docker logs <app-container>`                                                 |
| Open a shell in the app | `docker compose -f docker-compose.release.yml exec app sh`                               | The app container's terminal, with `sh`                                                                        | `docker exec -it <app-container> sh`                                          |
| Open the database       | `docker compose -f docker-compose.release.yml exec postgres psql -U postgres -d rsvp_db` | The PostgreSQL container's terminal: `psql -U postgres -d rsvp_db`                                             | `docker exec -it <postgres-container> psql -U postgres -d rsvp_db`            |
| Back up the database    | [Manual Backups](#manual-backups)                                                        | **Admin → Database backups → Create Backup Now**. Copy the uploads folder and the environment settings as well | [Manual Backups](#manual-backups)                                             |
| Stop only the app       | `docker compose -f docker-compose.release.yml stop app`                                  | Stop the app container                                                                                         | `docker stop <app-container>`                                                 |
| Update the image        | `docker compose -f docker-compose.release.yml pull`, then `up -d`                        | Change or re-pull the image tag and redeploy                                                                   | Pull the new tag and recreate the container with the same settings and mounts |

- A restart keeps the old settings. Changed settings take effect only when the container is recreated, which is what redeploying does.
- Container terminals open in `/app`, often as root. The image has `sh`, not `bash`. The [commands inside the app container](upgrading.md#commands-inside-the-app-container) change only the database, so they work from that terminal.
- `docker compose run --rm --no-deps app <command>` runs a command in a new container from the image, for example to check a new image before it starts. Managers may not offer this. Use a [temporary service](upgrading.md#check-before-upgrading-with-a-container-manager) instead.
- [Administrator recovery](admin.md#administrator-recovery) works on every setup. See [Get a server code on your setup](admin.md#get-a-server-code-on-your-setup).
- Source installations run the npm scripts from the checkout instead.

---

## HTTPS and Custom Domains

Browsers accept the app's sign-in cookies only over HTTPS or on `localhost`. **HTTPS is required for internet-facing installations.** For a private network without HTTPS, see [`DISABLE_HSTS`](configuration.md#disable_hsts).

You do not configure HTTPS inside RSVP to Me. Instead, run a **reverse proxy** in front of port `3000` to handle SSL certificates (like Let's Encrypt) and forward traffic.

Recommended reverse proxies:

- **Caddy** (Automatic HTTPS, simple single-line reverse proxies): [Caddy Reverse Proxy Quick Start](https://caddyserver.com/docs/quick-starts/reverse-proxy)
- **Nginx Proxy Manager** (Web-based GUI for managing Let's Encrypt certificates): [Nginx Proxy Manager Homepage](https://nginxproxymanager.com/)
- **Traefik** (A cloud-native proxy that integrates directly with Docker labels): [Traefik Docker Documentation](https://doc.traefik.io/traefik/)

---

## License and Source Code

RSVP to Me is licensed under the GNU Affero General Public License, version 3 only
(`AGPL-3.0-only`). Personal use, business use, self-hosting, paid hosting, and paid
support are permitted subject to the license. The production image includes the
full license at `/app/LICENSE`.

The project source is available at
[github.com/joe-cole1/rsvp-to-me](https://github.com/joe-cole1/rsvp-to-me).
If you run a modified version for users over a network, prominently offer those
users access to the complete corresponding source for the version they are using
under the AGPL. That offer must include your modifications and the source and
build materials required by the license; linking to an unchanged upstream version
is insufficient when your deployed version differs. Distribution of covered
versions also carries license, notice, and source obligations.

Keep credentials, private configuration values, guest data, and uploaded personal
content out of source-code releases. Third-party components retain their own
licenses. This is a summary; the
[full license](https://github.com/joe-cole1/rsvp-to-me/blob/main/LICENSE) governs.

---

## Troubleshooting

### The app won't start

Run `docker compose -f docker-compose.release.yml logs app` to inspect the logs, or open the app container's log view in your container manager.

- If you see `SESSION_SECRET must be at least 32 characters`, make sure you generated a long random string.
- If you see `DATABASE_URL is required`, ensure `DATABASE_URL` (and `POSTGRES_PASSWORD`) is set in your `.env` file.
- If you see connection errors to Postgres, ensure the database container is healthy: `docker compose -f docker-compose.release.yml ps`, or its status in your container manager.
- If port `3000` is already in use by another app, open `docker-compose.release.yml` and change `"3000:3000"` to `"3001:3000"` (or another available port).

### I didn't receive a magic link email

1. Configure SMTP, Cloudflare Email REST API, or Apprise using the [Email Setup Guide](./email.md). Production images do not print sign-in links or codes in logs; check provider credentials and delivery logs if a sign-in email is missing.
2. Check your spam folder.
3. If configured, go to **Admin → Notifications → Email Setup → Send test email** to check for configuration errors.

### I lost my administrator access

If an administrator account still exists but nobody can sign in, for example after losing a mailbox or breaking email delivery, use [Administrator recovery](admin.md#administrator-recovery). It works on every setup.

If no administrator remains, ensure `INITIAL_ADMIN_EMAIL="your-email@domain.com"` is set in `.env`, then recreate the app container. In a container manager, edit the environment and redeploy. With Compose, run:

```bash
docker compose -f docker-compose.release.yml up -d --force-recreate app
```

If no real administrator remains, open `/setup` or request a fresh sign-in link for that email address and verify it
to re-trigger the Admin promotion logic. Merely restoring or browsing with an existing session does
not trigger bootstrap promotion.
