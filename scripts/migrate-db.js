/* eslint-disable @typescript-eslint/no-require-imports */
require("dotenv").config();
const { execFileSync, spawn } = require("child_process");
const fs = require("fs");
const path = require("path");
const { randomUUID } = require("node:crypto");
const { snapshotDirectory, rotatePreMigrationBackups } = require("./pre-migration-backups.cjs");

const MAX_RETRIES = 3;
const RETRY_DELAYS_MS = [2000, 5000];
// Call the installed Prisma command line directly: the runtime image has no
// npm or npx (#978), and npx could otherwise try to download a package.
const PRISMA_CLI = path.join(__dirname, "..", "node_modules", ".bin", "prisma");

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseDbUrl(rawUrl) {
  const url = rawUrl
    .trim()
    .replace(/^["']|["']$/g, "")
    .trim();
  try {
    const parsed = new URL(url);
    return {
      host: parsed.hostname || "localhost",
      port: parsed.port || "5432",
      user: decodeURIComponent(parsed.username || "") || "postgres",
      password: decodeURIComponent(parsed.password || ""),
      database: decodeURIComponent(parsed.pathname.slice(1) || "") || "rsvp_db",
    };
  } catch {
    return null;
  }
}

/** Why a snapshot failed, as fixed text. Tool output can name hosts, users and tables. */
function backupFailureReason(error) {
  const code = error?.code;
  const output = String(error?.stderr ?? "");
  const says = (pattern) => pattern.test(output);
  if (code === "ENOSPC" || says(/no space left/i)) return "The backup disk is full.";
  if (code === "ETIMEDOUT") return "pg_dump did not finish within nine minutes.";
  if (code === "ENOENT" && String(error?.syscall).startsWith("spawn"))
    return "pg_dump is not installed.";
  if (["EACCES", "EPERM", "EROFS"].includes(code) || says(/could not open output file/i))
    return "The backup folder is not writable.";
  if (says(/server version mismatch/i)) return "pg_dump is older than the database server.";
  if (says(/authentication failed|no password supplied/i))
    return "The database refused the user name or password.";
  if (says(/permission denied for/i)) return "The database user may not read every table.";
  if (says(/connection to server|could not connect|could not translate host/i))
    return "pg_dump could not connect to the database.";
  return "pg_dump reported an error. Run it by hand to see the details.";
}

function runPreMigrationBackup(rawUrl, purpose = "schema") {
  if (!["schema", "secrets"].includes(purpose)) throw new Error("Invalid backup purpose");
  const conn = parseDbUrl(rawUrl);
  if (!conn) {
    console.warn("[migrate-db] Could not parse DATABASE_URL — skipping pre-migration backup.");
    return;
  }

  let backupDir;
  try {
    backupDir = snapshotDirectory(true);
    fs.chmodSync(backupDir, 0o700);
  } catch (error) {
    console.warn(
      "[migrate-db] Pre-migration backup failed: %s",
      error.code === "ENOSPC" ? "The backup disk is full." : "The backup folder is not usable."
    );
    return;
  }

  const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
  const filename = `pre-migration-${purpose}_${timestamp}_${randomUUID()}.sql`;
  const outputPath = path.join(backupDir, filename);

  const partialPath = `${outputPath}.partial`;

  console.log("[migrate-db] Running pre-migration backup to %s...", filename);
  let created = false;
  try {
    // A legacy snapshot may contain plaintext provider credentials. Reserve a
    // private file before pg_dump opens it; never overwrite an existing backup.
    fs.closeSync(fs.openSync(partialPath, "wx", 0o600));
    created = true;
    execFileSync(
      "pg_dump",
      ["-h", conn.host, "-p", conn.port, "-U", conn.user, "-f", partialPath, conn.database],
      {
        // Untranslated messages, so a failure can be recognized below.
        env: { ...process.env, PGPASSWORD: conn.password, LC_ALL: "C" },
        stdio: ["ignore", "ignore", "pipe"],
        timeout: 540_000,
        killSignal: "SIGKILL",
      }
    );
    fs.renameSync(partialPath, outputPath);
    // Retention failure must not turn a successful recovery snapshot into a
    // failed backup or allow an incomplete dump to replace a prior snapshot.
    try {
      rotatePreMigrationBackups(filename);
    } catch {
      console.warn(
        "[migrate-db] Backup saved, but retention failed; check backup storage permissions."
      );
    }
    console.log("[migrate-db] Pre-migration backup complete: %s", filename);
    return outputPath;
  } catch (error) {
    console.warn("[migrate-db] Pre-migration backup failed: %s", backupFailureReason(error));
    if (created && fs.existsSync(partialPath)) fs.unlinkSync(partialPath);
  }
}

const STUCK_MARKERS = ["P3009", "failed migrations in the target database"];
const OVERLAP = Math.max(...STUCK_MARKERS.map((marker) => marker.length)) - 1;

function deployOnce() {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(PRISMA_CLI, ["migrate", "deploy"], { stdio: ["ignore", "pipe", "pipe"] });
    } catch (error) {
      // Some OS launch failures throw before there is a child to emit error/close.
      resolve({ success: false, stuck: false, reason: error.code || "spawn failed" });
      return;
    }
    let stuck = false;
    let launchError;

    function forward(source, destination) {
      // Retain only enough bytes to match a split ASCII marker on this stream.
      // Pipe the original bytes with backpressure, even after finding a match.
      let tail = "";
      source.on("data", (chunk) => {
        if (stuck) return;
        const text = tail + chunk.toString("latin1");
        stuck = STUCK_MARKERS.some((marker) => text.includes(marker));
        tail = text.slice(-OVERLAP);
      });
      source.pipe(destination, { end: false });
    }

    forward(child.stdout, process.stdout);
    forward(child.stderr, process.stderr);
    child.once("error", (error) => {
      launchError = error.code || "spawn failed";
    });
    // Unlike exit, close waits for both output streams, including on launch failure.
    child.once("close", (code, signal) => {
      resolve({
        success: !launchError && code === 0,
        stuck,
        reason: launchError || signal || code,
      });
    });
  });
}

async function runMigrations() {
  for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
    const { success, stuck, reason } = await deployOnce();
    if (success) return true;
    if (stuck) {
      console.error(
        "[migrate-db] A previous migration failed (P3009). Preserve backups and inspect partial changes."
      );
      console.error(
        "[migrate-db] See docs/admin/upgrading.md#if-a-migration-fails for recovery steps."
      );
      console.error("[migrate-db] Only after confirming all changes were rolled back, run:");
      console.error("[migrate-db]   prisma migrate resolve --rolled-back <migration_name>");
      console.error("[migrate-db] (In a source checkout, prefix it with npx.)");
      return false;
    }
    if (attempt === MAX_RETRIES) {
      console.error(
        "[migrate-db] All %d migration attempts failed. Last result: %s",
        MAX_RETRIES,
        reason
      );
      return false;
    }
    const delay = RETRY_DELAYS_MS[attempt - 1];
    console.warn(
      "[migrate-db] Migration attempt %d/%d failed — retrying in %dms...",
      attempt,
      MAX_RETRIES,
      delay
    );
    await sleep(delay);
  }
}

const { V3_UPGRADE } = require("./v3-migrations.cjs");
const MIGRATIONS_DIR = path.join(__dirname, "..", "prisma", "postgres-migrations");

/**
 * What the next deploy would do to this database:
 * - "current": nothing, it is new or up to date
 * - "unresolved": nothing, Prisma refuses until an earlier failure is resolved
 * - "pending": apply ordinary migrations
 * - "v3": apply the v3 upgrade, which drops legacy tables and columns
 */
async function migrationState(connectionString, migrationsDir = MIGRATIONS_DIR) {
  const image = fs
    .readdirSync(migrationsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name);
  const { Client } = require("pg");
  const client = new Client({ connectionString, connectionTimeoutMillis: 10000 });
  try {
    await client.connect();
    const table = await client.query("SELECT to_regclass('_prisma_migrations') AS history");
    if (!table.rows[0].history) return "current";
    const { rows } = await client.query(
      `SELECT migration_name AS name, finished_at IS NOT NULL AS finished,
         rolled_back_at IS NOT NULL AS rolled_back FROM _prisma_migrations`
    );
    if (!rows.length) return "current";
    if (rows.some((row) => !row.finished && !row.rolled_back)) return "unresolved";
    const applied = new Set(
      rows.filter((row) => row.finished && !row.rolled_back).map((row) => row.name)
    );
    if (!applied.has(V3_UPGRADE)) return "v3";
    return image.every((name) => applied.has(name)) ? "current" : "pending";
  } finally {
    await client.end();
  }
}

/**
 * Takes and releases the v3 upgrade's table locks before Prisma starts. The upgrade
 * gives up after 15 seconds without them, and Prisma then records a failed migration
 * that needs repair by hand. A failed probe leaves the database untouched.
 */
async function upgradeLocksFree(
  connectionString,
  { attempts = 6, lockTimeoutMs = 5000, delayMs = 5000 } = {}
) {
  // Read from the migration itself, so the two can't differ.
  const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, V3_UPGRADE, "migration.sql"), "utf8");
  const locks = sql.match(/^LOCK TABLE [^;]+;/gm) ?? [];
  const { Client } = require("pg");
  const client = new Client({ connectionString, connectionTimeoutMillis: 10000 });
  try {
    await client.connect();
    for (let attempt = 1; attempt <= attempts; attempt++) {
      try {
        await client.query("BEGIN");
        await client.query(`SET LOCAL lock_timeout = ${Number(lockTimeoutMs)}`);
        for (const lock of locks) await client.query(lock);
        return true;
      } catch (error) {
        // Lock timeout or deadlock. The migration reports any other problem itself.
        if (!["55P03", "40P01"].includes(error.code)) return true;
      } finally {
        await client.query("ROLLBACK");
      }
      if (attempt < attempts) {
        console.warn(
          "[migrate-db] Tables are in use (%d/%d). Waiting for the other connection...",
          attempt,
          attempts
        );
        await sleep(delayMs);
      }
    }
    return false;
  } catch {
    return true;
  } finally {
    await client.end();
  }
}

async function main(lockOptions) {
  const rawUrl = process.env.DATABASE_URL || "";
  console.log("[migrate-db] DATABASE_URL: %s", rawUrl ? "set" : "unset");

  let state;
  try {
    state = await migrationState(rawUrl);
  } catch {
    console.error(
      "[migrate-db] Cannot verify the migration history. Check database connectivity and credentials before retrying."
    );
    process.exitCode = 1;
    return;
  }
  const locked = async () => {
    if (state !== "v3" || (await upgradeLocksFree(rawUrl, lockOptions))) return false;
    console.error(
      "[migrate-db] Another connection is using tables that the v3 upgrade needs, for example a second app container, a backup or a database tool. Nothing was changed. Stop it, then restart."
    );
    process.exitCode = 1;
    return true;
  };
  // Checked before the snapshot too, so restarts don't fill the backup folder.
  if (await locked()) return;
  if (state === "unresolved") {
    // Only seven snapshots are kept. Restarting must not push out the one from
    // before the failure.
    console.warn(
      "[migrate-db] An earlier migration failed and is unresolved. Keeping the existing snapshots and taking no new one."
    );
  } else if (state !== "current" && !runPreMigrationBackup(rawUrl)) {
    if (state === "v3") {
      console.error(
        "[migrate-db] v3 upgrade permanently drops legacy tables and columns and requires a successful pre-migration backup. Fix the reason above, then restart."
      );
      process.exitCode = 1;
      return;
    }
    console.warn(
      "[migrate-db] Continuing without a snapshot. Fix the reason above before the next update."
    );
  }

  if (await locked()) return;
  console.log("[migrate-db] Deploying database migrations...");
  if (await runMigrations()) {
    console.log("[migrate-db] Database migrations deployed successfully.");
  } else {
    process.exitCode = 1;
  }
}

module.exports = { main, migrationState, runPreMigrationBackup, upgradeLocksFree };
if (require.main === module) main();
