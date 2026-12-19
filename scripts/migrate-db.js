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
  } catch {
    console.warn("[migrate-db] Could not create backup directory — skipping pre-migration backup.");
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
        env: { ...process.env, PGPASSWORD: conn.password },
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
  } catch {
    console.warn("[migrate-db] Pre-migration backup failed; check pg_dump and backup storage.");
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
async function upgradePending(connectionString) {
  const { Client } = require("pg");
  const client = new Client({ connectionString, connectionTimeoutMillis: 10000 });
  try {
    await client.connect();
    const table = await client.query("SELECT to_regclass('_prisma_migrations') AS history");
    if (!table.rows[0].history) return false;
    const result = await client.query(
      `
      SELECT EXISTS (SELECT FROM _prisma_migrations)
        AND NOT EXISTS (SELECT FROM _prisma_migrations
          WHERE migration_name = $1
            AND finished_at IS NOT NULL AND rolled_back_at IS NULL) AS pending`,
      [V3_UPGRADE]
    );
    return result.rows[0].pending;
  } finally {
    await client.end();
  }
}

async function main() {
  const rawUrl = process.env.DATABASE_URL || "";
  console.log("[migrate-db] DATABASE_URL: %s", rawUrl ? "set" : "unset");

  let required;
  try {
    required = await upgradePending(rawUrl);
  } catch {
    console.error(
      "[migrate-db] Cannot verify v3 upgrade migration history. Check database connectivity and credentials before retrying."
    );
    process.exitCode = 1;
    return;
  }
  if (required && !runPreMigrationBackup(rawUrl)) {
    console.error(
      "[migrate-db] v3 upgrade permanently drops legacy tables and columns and requires a successful pre-migration backup. Check pg_dump, database credentials, backup directory permissions and disk space."
    );
    process.exitCode = 1;
    return;
  }

  console.log("[migrate-db] Deploying database migrations...");
  if (await runMigrations()) {
    console.log("[migrate-db] Database migrations deployed successfully.");
  } else {
    process.exitCode = 1;
  }
}

module.exports = { upgradePending, runPreMigrationBackup };
if (require.main === module) main();
