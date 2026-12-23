#!/usr/bin/env node
/* eslint-disable @typescript-eslint/no-require-imports */
require("dotenv/config");
const fs = require("node:fs");
const net = require("node:net");
const path = require("node:path");
const { Client } = require("pg");
const { checkLoginIdentities } = require("./check-login-identities.cjs");
const {
  CONFIG_SECRET_KEYS,
  decodePreConversionSecret,
  detectLegacyTransportStatus,
  evaluateAdminEligibility,
  getConfigEncryptionSecret,
  smtpPasswordHostMismatch,
} = require("../lib/delivery-policy.cjs");

// Commit 8f7a584aa squashed these PostgreSQL migrations into 20260623000000_init.
// Older installations retain their finished rows. Unresolved attempts still block.
const LEGACY_SQUASHED_MIGRATIONS = new Set([
  "20260620000000_init",
  "20260622213459_add_gradient_colors",
  "20260623000001_add_theme_presets",
  "20260623000002_theme_preset_month",
  "20260623100001_add_deletion_fields",
]);

const V2_FIRST_MIGRATION = "20261103120000_notification_preferences";
const {
  V3_UPGRADE: V3_MARKER_MIGRATION,
  V3_FLOOR: V3_REQUIRED_FLOOR_MIGRATION,
  RETIRED_V3,
} = require("./v3-migrations.cjs");

// PostgreSQL applies the v3 upgrade completely or not at all, but Prisma records the
// result afterwards. An unfinished history row can therefore belong to a database that is
// fully upgraded. docs/admin/upgrading.md#if-a-migration-fails quotes every `says` text,
// and tests/regression/v3-upgrade-guide.test.ts compares them.
const V3_UNFINISHED = {
  running: {
    says: "A database migration is still running.",
    advice: [
      "It may belong to a stopped container. Wait until it ends, then run this check again. Do not restore a backup and do not run prisma migrate resolve.",
    ],
  },
  complete: {
    says: "The v3 upgrade is complete, but it was not recorded.",
    advice: [
      "No data is missing. Do not restore a backup and do not use --rolled-back. Run this command, then start the app again:",
      `  prisma migrate resolve --applied ${V3_MARKER_MIGRATION}`,
      "(In a source checkout, prefix it with npx.)",
    ],
  },
  absent: {
    says: "Nothing from the v3 upgrade is in the database.",
    advice: [
      "If the earlier log shows an error, fix its cause first. Then run this command and start the app again:",
      `  prisma migrate resolve --rolled-back ${V3_MARKER_MIGRATION}`,
      "(In a source checkout, prefix it with npx.) Or restore your verified v2.2.1 backup instead.",
    ],
  },
  unclear: {
    says: "The database matches neither v2.2.1 nor a complete v3 upgrade.",
    advice: [
      "Do not run prisma migrate resolve. Keep the app stopped and restore your verified v2.2.1 backup.",
    ],
  },
};

// The key of the advisory lock that Prisma holds while it migrates.
const PRISMA_MIGRATE_LOCK = 72707369;

const MAX_RETRIES = 3;
const RETRY_DELAYS_MS = [2000, 5000];
const MIGRATION_DIR_PATTERN = /^\d{14}_[A-Za-z0-9_]+$/;
const TRANSIENT_CODES = new Set([
  "ECONNREFUSED",
  "ECONNRESET",
  "ETIMEDOUT",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "ENOTFOUND",
  "EAI_AGAIN",
  "57P03",
  "08000",
  "08001",
  "08004",
  "08006",
]);

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isTransientConnectionError(error) {
  if (!error || typeof error !== "object") return false;
  const code = error.code || error.cause?.code;
  if (typeof code === "string" && TRANSIENT_CODES.has(code)) return true;
  const msg = String(error.message || "").toLowerCase();
  return msg.includes("connection terminated") || msg.includes("timeout");
}

function listImageMigrations(migrationsDir) {
  const entries = fs.readdirSync(migrationsDir, { withFileTypes: true });
  return new Set(
    entries
      .filter((entry) => entry.isDirectory() && MIGRATION_DIR_PATTERN.test(entry.name))
      .map((entry) => entry.name)
  );
}

/**
 * Asks an SMTP server whether it offers TLS: "yes", "no" or "unknown".
 * Sends no user name, password or message.
 */
function smtpOffersTls({ host, port }, limitMs = 5000) {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port });
    const finish = (answer) => {
      clearTimeout(timer);
      socket.destroy();
      resolve(answer);
    };
    const timer = setTimeout(finish, limitMs, "unknown");
    let reply = "";
    let asked = false;
    socket.setEncoding("latin1");
    socket.on("error", () => finish("unknown"));
    socket.on("close", () => finish("unknown"));
    socket.on("data", (chunk) => {
      reply += chunk;
      if (reply.length > 65536) return finish("unknown");
      // The last line of a reply has a space, or nothing, after its code.
      const code = /^(\d{3})(?: .*)?\r?\n/m.exec(reply)?.[1];
      if (!code) return;
      if (asked) {
        const offered = /^250[- ]STARTTLS\s*$/im.test(reply);
        return finish(code !== "250" ? "unknown" : offered ? "yes" : "no");
      }
      if (code !== "220") return finish("unknown");
      asked = true;
      reply = "";
      socket.write("EHLO [127.0.0.1]\r\n");
    });
  });
}

async function getSchemaInventory(client) {
  const { rows: tables } = await client.query(
    `SELECT table_name
     FROM information_schema.tables
     WHERE table_schema = current_schema() AND table_type = 'BASE TABLE'`
  );
  const tableSet = new Set(tables.map((r) => r.table_name));
  const { rows: cols } = await client.query(
    `SELECT table_name, column_name
     FROM information_schema.columns
     WHERE table_schema = current_schema()`
  );
  const columnsByTable = new Map();
  for (const row of cols) {
    if (!columnsByTable.has(row.table_name)) columnsByTable.set(row.table_name, new Set());
    columnsByTable.get(row.table_name).add(row.column_name);
  }
  return {
    hasTable: (name) => tableSet.has(name),
    hasColumn: (table, col) => columnsByTable.get(table)?.has(col) ?? false,
  };
}

/** What an unfinished v3 upgrade left behind, as a key of V3_UNFINISHED. */
async function v3UpgradeState(client, migrationsDir, migRows) {
  // First, because the schema can still change while the upgrade runs. The server finishes
  // the statement and keeps its locks even if the app that sent it is gone. "CronLock" is
  // the first table the upgrade locks.
  const { rows: running } = await client.query(
    `SELECT 1 FROM pg_locks
     WHERE pid <> pg_backend_pid()
       AND database = (SELECT oid FROM pg_database WHERE datname = current_database())
       AND ((locktype = 'advisory' AND classid = 0 AND objid = $1 AND objsubid = 1)
         OR (mode = 'AccessExclusiveLock' AND relation = to_regclass('"CronLock"')))
     LIMIT 1`,
    [PRISMA_MIGRATE_LOCK]
  );
  if (running.length > 0) return "running";
  if (migRows.some((row) => RETIRED_V3.has(row.migration_name))) return "unclear";

  // Read from the migration itself, so the two can't differ.
  const sql = fs.readFileSync(
    path.join(migrationsDir, V3_MARKER_MIGRATION, "migration.sql"),
    "utf8"
  );
  const created = [...sql.matchAll(/^\s*CREATE TABLE "(\w+)"/gm)].map((match) => match[1]);
  const dropped = [...sql.matchAll(/^\s*DROP TABLE "(\w+)"/gm)].map((match) => match[1]);
  if (created.length === 0 || dropped.length === 0) return "unclear";
  const { hasTable } = await getSchemaInventory(client);
  if (created.every(hasTable) && !dropped.some(hasTable)) return "complete";
  if (!created.some(hasTable) && dropped.every(hasTable)) return "absent";
  return "unclear";
}

function reportUnfinishedV3(log, state) {
  const { says, advice } = V3_UNFINISHED[state];
  for (const line of [says, ...advice, "See docs/admin/upgrading.md#if-a-migration-fails."])
    log.error(`[v3-readiness] ${line}`);
  return {
    ok: false,
    outcome: 2,
    reason: state === "running" ? "migration_running" : "unresolved_migration",
    migrations: [V3_MARKER_MIGRATION],
    v3Schema: state,
  };
}

async function countLegacySmsOnly(client, schema) {
  if (!schema.hasTable("User")) return 0;
  const contactFilter = "u.email IS NULL AND u.phone IS NOT NULL AND u.phone !~ $1";
  const { rows } = await client.query(
    `SELECT count(*)::int AS count FROM "User" u
 WHERE u.role <> 'ADMIN' AND u.id <> 'system'
 ${schema.hasColumn("User", "deletedAt") ? 'AND u."deletedAt" IS NULL' : ""}
 AND ${contactFilter}`,
    ["^[+][1-9][0-9]{6,14}$"]
  );
  return rows[0].count;
}

async function loadSetupBlockingAdmins(client, schema) {
  if (!schema.hasTable("User")) return [];
  const hasDeletedAt = schema.hasColumn("User", "deletedAt");
  const hasDeletionScheduledAt = schema.hasColumn("User", "deletionScheduledAt");
  const hasActivatedAt = schema.hasColumn("User", "activatedAt");

  const conditions = [
    `role = 'ADMIN'`,
    `id <> 'system'`,
    `NOT (email IS NULL AND phone IS NULL AND name IS NOT DISTINCT FROM 'Deleted User')`,
  ];
  if (hasDeletedAt) conditions.push(`"deletedAt" IS NULL`);

  const selectCols = [
    "id",
    "role",
    "name",
    "email",
    "phone",
    hasActivatedAt ? `"activatedAt"` : `NULL::timestamp AS "activatedAt"`,
    hasDeletedAt ? `"deletedAt"` : `NULL::timestamp AS "deletedAt"`,
    hasDeletionScheduledAt ? `"deletionScheduledAt"` : `NULL::timestamp AS "deletionScheduledAt"`,
  ];

  const { rows: admins } = await client.query(
    `SELECT ${selectCols.join(", ")} FROM "User" WHERE ${conditions.join(" AND ")}`
  );
  return admins.map((u) => ({ ...u, methods: [] }));
}

function defaultLogger() {
  return {
    log: (msg) => console.log(msg),
    warn: (msg) => console.warn(msg),
    error: (msg) => console.error(msg),
  };
}

async function evaluateReadinessInTransaction(client, { env, migrationsDir, log }) {
  const knownMigrations = listImageMigrations(migrationsDir);
  if (!knownMigrations.has(V3_MARKER_MIGRATION)) {
    log.error(
      `[v3-readiness] Missing expected marker migration ${V3_MARKER_MIGRATION} in image inventory.`
    );
    return { ok: false, outcome: 2, reason: "missing_marker_inventory" };
  }

  const {
    rows: [migTable],
  } = await client.query(`SELECT to_regclass('_prisma_migrations') AS name`);
  if (!migTable?.name) {
    log.log("[v3-readiness] Fresh database (no _prisma_migrations table) — passed.");
    return { ok: true, outcome: 1 };
  }

  const { rows: migRows } = await client.query(
    `SELECT migration_name, finished_at, rolled_back_at
     FROM _prisma_migrations
     ORDER BY started_at ASC, migration_name ASC`
  );
  if (migRows.length === 0) {
    log.log("[v3-readiness] Fresh database (empty _prisma_migrations table) — passed.");
    return { ok: true, outcome: 1 };
  }

  // Outcome 2: unresolved failed/interrupted migration OR finished migration unknown to this image.
  // Properly rolled-back attempts (rolled_back_at IS NOT NULL) are ignored.
  const unresolved = migRows
    .filter((r) => r.finished_at === null && r.rolled_back_at === null)
    .map((r) => r.migration_name);
  if (unresolved.length > 0) {
    log.error(
      `[v3-readiness] BLOCKED: unresolved failed or interrupted migration(s): ${unresolved.join(", ")}.`
    );
    if (unresolved.every((name) => name === V3_MARKER_MIGRATION))
      return reportUnfinishedV3(log, await v3UpgradeState(client, migrationsDir, migRows));
    log.error(
      "[v3-readiness] Inspect partial changes, restore your pre-upgrade backup if needed, or after confirming rollback run:"
    );
    log.error(`[v3-readiness]   prisma migrate resolve --rolled-back ${unresolved[0]}`);
    return { ok: false, outcome: 2, reason: "unresolved_migration", migrations: unresolved };
  }

  // A rolled-back development migration can still have left schema changes.
  if (migRows.some((row) => RETIRED_V3.has(row.migration_name))) {
    log.error(
      "[v3-readiness] BLOCKED: intermediate v3 build. Keep the matching build and preserve current data. Restore a verified v2.2.1 backup before upgrading. See docs/admin/upgrading.md."
    );
    return { ok: false, outcome: 2, reason: "intermediate_v3" };
  }
  const finished = new Set(
    migRows
      .filter((r) => r.finished_at !== null && r.rolled_back_at === null)
      .map((r) => r.migration_name)
  );
  const unknownFinished = [...finished].filter(
    (name) => !knownMigrations.has(name) && !LEGACY_SQUASHED_MIGRATIONS.has(name)
  );
  if (unknownFinished.length > 0) {
    log.error(
      `[v3-readiness] BLOCKED: database has finished migration(s) unknown to this image: ${unknownFinished.join(", ")}.`
    );
    log.error(
      "[v3-readiness] Downgrading across migrations without restoring a matching backup is unsupported. Deploy the matching image or restore your pre-upgrade backup."
    );
    return { ok: false, outcome: 2, reason: "unknown_migration", migrations: unknownFinished };
  }

  // Outcome 3: consolidated upgrade already completed -> ordinary v3 restart.
  if (finished.has(V3_MARKER_MIGRATION)) {
    log.log("[v3-readiness] v3 upgrade already completed — passed.");
    return { ok: true, outcome: 3 };
  }

  // Outcome 4: Neither v2 first migration nor required v2.2.1 floor completed.
  if (!finished.has(V2_FIRST_MIGRATION) && !finished.has(V3_REQUIRED_FLOOR_MIGRATION)) {
    log.error(
      "[v3-readiness] BLOCKED: database is on v1.5.x or older, below the v2.2.1 direct upgrade floor."
    );
    log.error(
      "[v3-readiness] Upgrade in two steps: v1.5.0 -> v2.2.1 -> v3.0.0. See docs/admin/upgrading.md."
    );
    return { ok: false, outcome: 4, reason: "unsupported_v1_floor" };
  }

  // Outcome 5: v2 first migration completed (or partial v2) without required v2.2.1 floor.
  if (!finished.has(V3_REQUIRED_FLOOR_MIGRATION)) {
    log.error(
      "[v3-readiness] BLOCKED: database is on an earlier v2 release (v2.0.x-v2.2.0) below the v2.2.1 floor."
    );
    log.error(
      "[v3-readiness] Upgrade to v2.2.1 first, then upgrade to v3.0.0. See docs/admin/upgrading.md."
    );
    return { ok: false, outcome: 5, reason: "unsupported_v2_floor" };
  }

  // The history says that the v3 upgrade was rolled back. Someone may have marked it so
  // after PostgreSQL had finished it. Only a real rollback may continue.
  if (migRows.some((row) => row.migration_name === V3_MARKER_MIGRATION)) {
    const state = await v3UpgradeState(client, migrationsDir, migRows);
    if (state !== "absent") {
      log.error(
        `[v3-readiness] BLOCKED: ${V3_MARKER_MIGRATION} is marked as rolled back, but the database does not confirm that.`
      );
      return reportUnfinishedV3(log, state);
    }
  }

  // Outcome 6: Required floor completed and consolidated upgrade absent.
  const schema = await getSchemaInventory(client);
  if (
    ["DeliveryDiagnostic", "SignInMethod", "RsvpContact"].some((name) => schema.hasTable(name)) ||
    schema.hasColumn("NotificationConnection", "endpointKind")
  ) {
    log.error(
      "[v3-readiness] BLOCKED: intermediate v3 schema. Restore a verified v2.2.1 backup before upgrading."
    );
    return { ok: false, outcome: 2, reason: "intermediate_v3" };
  }
  // Step 6a: Run read-only Phase 5 identity precheck (never bypassed by override).
  const allIdentityIssues = await checkLoginIdentities(client);
  const identityWarnings = allIdentityIssues.filter((issue) => !issue.blocking);
  const identityIssues = allIdentityIssues.filter((issue) => issue.blocking);
  const countReasons = (issues) => {
    const counts = {};
    for (const issue of issues) counts[issue.reason] = (counts[issue.reason] || 0) + 1;
    return counts;
  };
  const summarize = (counts) =>
    Object.entries(counts)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([reason, count]) => `${reason}=${count}`)
      .join(", ");
  if (identityWarnings.length > 0) {
    const hosts = new Set(
      identityWarnings.filter((issue) => issue.role === "HOST").map((issue) => issue.id)
    );
    log.warn(
      `[v3-readiness] WARN: ${identityWarnings.length} malformed contact(s) on non-administrator accounts (${summarize(countReasons(identityWarnings))}; hosts affected: ${hosts.size}). The upgrade continues and creates no sign-in method for them. RSVPs are kept.`
    );
    log.warn(
      "[v3-readiness] WARN: Run `node scripts/check-login-identities.cjs` in a private maintenance session for the record IDs and correction commands."
    );
  }
  if (identityIssues.length > 0) {
    const reasonCounts = countReasons(identityIssues);
    const summary = summarize(reasonCounts);
    log.error(
      `[v3-readiness] BLOCKED: login identity precheck failed (${identityIssues.length} issue(s): ${summary}).`
    );
    log.error(
      "[v3-readiness] Run `node scripts/check-login-identities.cjs` in a private maintenance session and resolve conflicting accounts before upgrading."
    );
    return { ok: false, outcome: 6, reason: "identity_check_failed", counts: reasonCounts };
  }

  // Step 6b: Inspect SystemConfig and verify encrypted secrets integrity.
  let map = {};
  if (schema.hasTable("SystemConfig")) {
    const { rows: configRows } = await client.query(`SELECT key, value FROM "SystemConfig"`);
    map = Object.fromEntries(configRows.map((row) => [row.key, row.value]));
  }

  if (map.config_encryption_version && map.config_encryption_version !== "2") {
    log.error("[v3-readiness] BLOCKED: unsupported config_encryption_version value.");
    return { ok: false, outcome: 6, reason: "unsupported_encryption_version" };
  }

  const nonEmptySecrets = CONFIG_SECRET_KEYS.filter((key) => Boolean(map[key]));
  if (nonEmptySecrets.length > 0) {
    let encryptionSecret;
    try {
      encryptionSecret = getConfigEncryptionSecret(env);
    } catch {
      log.error(
        "[v3-readiness] BLOCKED: encrypted configuration secrets exist, but neither ENCRYPTION_KEY nor SESSION_SECRET is set."
      );
      return { ok: false, outcome: 6, reason: "missing_encryption_key" };
    }
    for (const key of nonEmptySecrets) {
      try {
        decodePreConversionSecret(map[key], encryptionSecret, map.config_encryption_version);
      } catch {
        log.error(
          `[v3-readiness] BLOCKED: cannot verify encrypted configuration key "${key}". Keep your original ENCRYPTION_KEY (or SESSION_SECRET fallback) or restore from backup.`
        );
        return { ok: false, outcome: 6, reason: "corrupt_secret", key };
      }
    }
  }

  // Step 6c: Evaluate surviving administrator sign-in continuity and legacy transport warnings.
  const hasPhase4Schema = false;
  const hasPhase5Methods = false;
  const legacyNonE164SmsOnlyUsers = await countLegacySmsOnly(client, schema);
  if (legacyNonE164SmsOnlyUsers)
    log.warn(
      `[v3-readiness] WARN: ${legacyNonE164SmsOnlyUsers} non-admin SMS-only account(s) need an E.164 number with + country code for Apprise SMS or another sign-in method such as email. See docs/admin/upgrading.md.`
    );
  const admins = await loadSetupBlockingAdmins(client, schema);
  const eligibility = evaluateAdminEligibility(admins, map, env, {
    allowConsole: false,
    hasPhase4Schema,
    hasPhase5Methods,
    mode: "readiness",
  });
  const legacyStatus = detectLegacyTransportStatus(map, env, {
    hasPhase4Schema,
    mode: "readiness",
  });

  if (
    legacyStatus.email.state === "retired_selected" ||
    legacyStatus.email.state === "replacement_missing"
  ) {
    log.warn(
      "[v3-readiness] WARN: Cloudflare Email Worker is retired; outbound email and email notifications are disabled until a replacement provider (EMAIL_PROVIDER=smtp|cloudflare_api|apprise or Admin -> Notifications) is configured."
    );
  }
  if (
    legacyStatus.sms.state === "retired_selected" ||
    legacyStatus.sms.state === "replacement_missing"
  ) {
    log.warn(
      "[v3-readiness] WARN: Direct Twilio SMS is retired; outbound SMS and SMS notifications are disabled until Apprise SMS (SMS_PROVIDER=apprise with APPRISE_API_URL + APPRISE_SMS_URL, or Admin -> Notifications) is configured."
    );
  }

  const { emailSelection, smtpConfig } = eligibility.details;
  const passwordMismatch =
    emailSelection.provider === "smtp" && !smtpConfig && smtpPasswordHostMismatch(map, env);
  if (passwordMismatch)
    log.warn(
      "[v3-readiness] WARN: The SMTP server saved in Admin has no matching password. SMTP_PASS belongs to SMTP_HOST, and v3 does not send it to another server, so email stops after the upgrade. Set SMTP_HOST to the saved server, or save the password in Admin -> Notifications before upgrading."
    );
  // Cloudflare falls back to SMTP. With implicit TLS there is nothing to ask.
  if (
    ["smtp", "cloudflare_api"].includes(emailSelection.provider) &&
    smtpConfig?.user &&
    !smtpConfig.secure
  ) {
    const offered = await smtpOffersTls(smtpConfig);
    if (offered === "no")
      log.warn(
        "[v3-readiness] WARN: The SMTP server does not offer TLS on this port, and a user name is set. v3 never sends a password without TLS, so email through this server stops after the upgrade, including sign-in codes. Before upgrading, use a port with STARTTLS (usually 587) or TLS (usually 465 with SMTP_SECURE=true). If the server accepts mail without a login, remove the user name and password instead."
      );
    else if (offered === "unknown")
      log.warn(
        "[v3-readiness] WARN: Could not ask the SMTP server whether it offers TLS. v3 needs TLS when an SMTP user name is set. Check the server before upgrading."
      );
  }

  if (eligibility.pendingAdmins > eligibility.viablePendingAdmins)
    log.warn(
      "[v3-readiness] WARN: Some administrators scheduled for deletion have no surviving route. They still block /setup. Cancel deletion and configure a surviving provider before upgrading."
    );
  if (
    eligibility.viablePendingAdmins &&
    eligibility.viableAdmins === eligibility.viablePendingAdmins
  )
    log.warn(
      "[v3-readiness] WARN: The only administrators with sign-in access are scheduled for deletion. Sign in to cancel deletion or appoint another administrator."
    );
  if (eligibility.totalAdmins === 0) {
    log.log(
      "[v3-readiness] Zero active real administrators found — preserving first-administrator setup."
    );
    return { ok: true, outcome: 6, legacyNonE164SmsOnlyUsers, totalAdmins: 0, viableAdmins: 0 };
  }

  if (eligibility.hasViableAdmin) {
    if (eligibility.losingAdmins > 0) {
      log.warn(
        `[v3-readiness] WARN: ${eligibility.losingAdmins} of ${eligibility.totalAdmins} administrator(s) have no surviving sign-in route under current configuration.`
      );
    }
    log.log(
      `[v3-readiness] Passed (${eligibility.viableAdmins}/${eligibility.totalAdmins} administrator(s) retain a viable sign-in route).`
    );
    return {
      ok: true,
      outcome: 6,
      legacyNonE164SmsOnlyUsers,
      totalAdmins: eligibility.totalAdmins,
      viableAdmins: eligibility.viableAdmins,
      losingAdmins: eligibility.losingAdmins,
    };
  }

  // All setup-blocking admins would lose sign-in access.
  if (env.RSVP_V3_ACCEPT_NO_ADMIN_ROUTE === "1") {
    log.warn("================================================================================");
    log.warn("[v3-readiness] WARN: RSVP_V3_ACCEPT_NO_ADMIN_ROUTE=1 override active.");
    log.warn(
      `[v3-readiness] WARN: None of the ${eligibility.totalAdmins} administrator(s) retain a surviving sign-in route.`
    );
    log.warn(
      "[v3-readiness] WARN: Remove RSVP_V3_ACCEPT_NO_ADMIN_ROUTE immediately after restoring delivery/sign-in configuration."
    );
    log.warn("================================================================================");
    return {
      ok: true,
      outcome: 6,
      override: true,
      legacyNonE164SmsOnlyUsers,
      totalAdmins: eligibility.totalAdmins,
      viableAdmins: 0,
      losingAdmins: eligibility.losingAdmins,
    };
  }

  log.error(
    `[v3-readiness] BLOCKED: ${eligibility.totalAdmins} administrator(s) exist, and none retain a surviving configured sign-in route.`
  );
  const retired = [legacyStatus.email.state, legacyStatus.sms.state].some((state) =>
    ["retired_selected", "replacement_missing"].includes(state)
  );
  if (passwordMismatch)
    log.error("[v3-readiness] The SMTP server saved in Admin has no matching password.");
  if (retired)
    log.error(
      "[v3-readiness] Cloudflare Email Worker and direct Twilio do not satisfy v3 sign-in readiness."
    );
  log.error("[v3-readiness] Remediate using one of:");
  log.error(
    "[v3-readiness]   1. Back up first. Start v3 to open Administrator recovery, or verify an administrator email on v2.2.1. See docs/admin/upgrading.md."
  );
  log.error(
    "[v3-readiness]   2. Configure a surviving provider before upgrading (EMAIL_PROVIDER=smtp|cloudflare_api|apprise or SMS_PROVIDER=apprise with Apprise gateway credentials)."
  );
  log.error(
    "[v3-readiness]   3. Set RSVP_V3_ACCEPT_NO_ADMIN_ROUTE=1 temporarily for offline DR/staging restores, then remove it after recovery."
  );
  return {
    ok: false,
    outcome: 6,
    reason: "no_viable_admin_route",
    legacyNonE164SmsOnlyUsers,
    totalAdmins: eligibility.totalAdmins,
    viableAdmins: 0,
    losingAdmins: eligibility.losingAdmins,
  };
}

async function checkV3Readiness(options = {}) {
  const env = options.env || process.env;
  const databaseUrl = options.databaseUrl ?? env.DATABASE_URL;
  const migrationsDir =
    options.migrationsDir || path.join(__dirname, "..", "prisma", "postgres-migrations");
  const retryDelaysMs = options.retryDelaysMs || RETRY_DELAYS_MS;
  const log = options.logger || defaultLogger();

  if (!databaseUrl) {
    log.error("[v3-readiness] DATABASE_URL is required.");
    return { ok: false, outcome: 0, reason: "missing_database_url" };
  }

  for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
    const client = new Client({
      connectionString: databaseUrl,
      connectionTimeoutMillis: 10000,
    });
    let connected = false;
    try {
      await client.connect();
      connected = true;
      await client.query("BEGIN TRANSACTION READ ONLY");
      const result = await evaluateReadinessInTransaction(client, { env, migrationsDir, log });
      await client.query("ROLLBACK");
      return result;
    } catch (error) {
      if (connected) {
        await client.query("ROLLBACK").catch(() => {});
      }
      if (isTransientConnectionError(error) && attempt < MAX_RETRIES) {
        const delay = retryDelaysMs[attempt - 1] ?? 5000;
        log.warn(
          `[v3-readiness] Database connection attempt ${attempt}/${MAX_RETRIES} failed — retrying in ${delay}ms...`
        );
        await sleep(delay);
        continue;
      }
      const sqlState =
        error && typeof error === "object" && /^[A-Z0-9]{5}$/.test(String(error.code || ""))
          ? error.code
          : error && typeof error === "object" && typeof error.code === "string"
            ? error.code
            : "unknown";
      log.error(`[v3-readiness] Unable to evaluate upgrade readiness (${sqlState}).`);
      return { ok: false, outcome: 0, reason: "connection_or_query_failed", code: sqlState };
    } finally {
      await client.end().catch(() => {});
    }
  }
  return { ok: false, outcome: 0, reason: "connection_failed" };
}

module.exports = {
  LEGACY_SQUASHED_MIGRATIONS,
  V2_FIRST_MIGRATION,
  V3_REQUIRED_FLOOR_MIGRATION,
  V3_MARKER_MIGRATION,
  V3_UNFINISHED,
  checkV3Readiness,
  evaluateReadinessInTransaction,
  listImageMigrations,
  smtpOffersTls,
};

if (require.main === module) {
  checkV3Readiness()
    .then((result) => {
      process.exitCode = result.ok ? 0 : 1;
    })
    .catch(() => {
      console.error("[v3-readiness] Unexpected readiness check failure.");
      process.exitCode = 1;
    });
}
