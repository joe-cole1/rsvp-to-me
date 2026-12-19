#!/usr/bin/env node
/* eslint-disable @typescript-eslint/no-require-imports */
require("dotenv/config");
const fs = require("node:fs");
const path = require("node:path");
const { Client } = require("pg");
const { checkLoginIdentities } = require("./check-login-identities.cjs");
const {
  CONFIG_SECRET_KEYS,
  decodePreConversionSecret,
  detectLegacyTransportStatus,
  evaluateAdminEligibility,
  getConfigEncryptionSecret,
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
const V3_REQUIRED_FLOOR_MIGRATION = "20261206120000_rsvp_linked_vote_claim_foreign_keys";
const V3_MARKER_MIGRATION = "20261214180000_v3_upgrade_readiness_marker";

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

async function countLegacySmsOnly(client, schema, hasMethods) {
  if (!schema.hasTable("User")) return 0;
  const contactFilter = hasMethods
    ? `
   EXISTS (SELECT 1 FROM "SignInMethod" m
     LEFT JOIN "AccountLoginIdentity" d ON d.id=m.id
     WHERE m."userId"=u.id AND m."revokedAt" IS NULL
       AND (m.service <> 'sms' OR d."revokedAt" IS NULL)
     GROUP BY m."userId"
     HAVING bool_and(m.service='sms' AND d.destination IS NOT NULL AND d.destination !~ $1))`
    : "u.email IS NULL AND u.phone IS NOT NULL AND u.phone !~ $1";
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
  if (!admins.length) return [];

  const hasMethods = schema.hasTable("SignInMethod") && schema.hasTable("AccountLoginIdentity");
  if (!hasMethods) {
    return admins.map((u) => ({ ...u, methods: [] }));
  }

  const adminIds = admins.map((u) => u.id);
  const { rows: methodRows } = await client.query(
    `SELECT id, "userId", kind, service, "verifiedAt", "revokedAt"
     FROM "SignInMethod"
     WHERE "userId" = ANY($1::text[]) AND "revokedAt" IS NULL`,
    [adminIds]
  );

  const methodIds = methodRows.map((m) => m.id);
  const deliveryMap = new Map();
  const passkeyMap = new Map();
  const federatedMap = new Map();
  const connectionMap = new Map();

  if (methodIds.length) {
    const { rows: deliveryRows } = await client.query(
      `SELECT id, channel, destination, "botId", "connectionId", "connectionGeneration", "revokedAt"
       FROM "AccountLoginIdentity"
       WHERE id = ANY($1::text[])`,
      [methodIds]
    );
    for (const row of deliveryRows) deliveryMap.set(row.id, row);

    const connectionIds = deliveryRows
      .map((r) => r.connectionId)
      .filter((id) => typeof id === "string" && id.length > 0);
    if (connectionIds.length && schema.hasTable("NotificationConnection")) {
      const { rows: connRows } = await client.query(
        `SELECT id, "userId", channel, destination, "botId", generation, "verifiedAt", status,
                "endpointKind", "providerKey", "revokedAt"
         FROM "NotificationConnection"
         WHERE id = ANY($1::text[])`,
        [connectionIds]
      );
      for (const row of connRows) connectionMap.set(row.id, row);
    }

    if (schema.hasTable("Passkey")) {
      const { rows: passkeyRows } = await client.query(
        `SELECT id, "rpId" FROM "Passkey" WHERE id = ANY($1::text[])`,
        [methodIds]
      );
      for (const row of passkeyRows) passkeyMap.set(row.id, row);
    }

    if (schema.hasTable("FederatedIdentity")) {
      const { rows: federatedRows } = await client.query(
        `SELECT id, provider, issuer, subject, "botId"
         FROM "FederatedIdentity"
         WHERE id = ANY($1::text[])`,
        [methodIds]
      );
      for (const row of federatedRows) federatedMap.set(row.id, row);
    }
  }

  const methodsByUser = new Map();
  for (const method of methodRows) {
    const d = deliveryMap.get(method.id) || null;
    const enriched = {
      ...method,
      delivery: d
        ? {
            ...d,
            connection: d.connectionId ? connectionMap.get(d.connectionId) || null : null,
          }
        : null,
      passkey: passkeyMap.get(method.id) || null,
      federated: federatedMap.get(method.id) || null,
    };
    if (!methodsByUser.has(method.userId)) methodsByUser.set(method.userId, []);
    methodsByUser.get(method.userId).push(enriched);
  }

  return admins.map((admin) => ({
    ...admin,
    methods: methodsByUser.get(admin.id) || [],
  }));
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
    log.error(
      "[v3-readiness] Inspect partial changes, restore your pre-upgrade backup if needed, or after confirming rollback run:"
    );
    log.error(`[v3-readiness]   prisma migrate resolve --rolled-back ${unresolved[0]}`);
    return { ok: false, outcome: 2, reason: "unresolved_migration", migrations: unresolved };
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

  // Outcome 3: Phase 6 marker already completed -> ordinary v3 restart.
  if (finished.has(V3_MARKER_MIGRATION)) {
    log.log("[v3-readiness] v3 upgrade readiness marker already completed — passed.");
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

  // Outcome 6: Required floor completed and Phase 6 marker absent.
  // Step 6a: Run read-only Phase 5 identity precheck (never bypassed by override).
  const identityIssues = await checkLoginIdentities(client);
  if (identityIssues.length > 0) {
    const reasonCounts = {};
    for (const issue of identityIssues) {
      reasonCounts[issue.reason] = (reasonCounts[issue.reason] || 0) + 1;
    }
    const summary = Object.entries(reasonCounts)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([reason, count]) => `${reason}=${count}`)
      .join(", ");
    log.error(
      `[v3-readiness] BLOCKED: login identity precheck failed (${identityIssues.length} issue(s): ${summary}).`
    );
    log.error(
      "[v3-readiness] Run `node scripts/check-login-identities.cjs` in a private maintenance session and resolve conflicting accounts before upgrading."
    );
    return { ok: false, outcome: 6, reason: "identity_check_failed", counts: reasonCounts };
  }

  // Step 6b: Inspect SystemConfig and verify encrypted secrets integrity.
  const schema = await getSchemaInventory(client);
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
  const hasPhase4Schema =
    finished.has("20261212121000_notification_endpoints") ||
    schema.hasColumn("NotificationConnection", "endpointKind");
  const hasPhase5Methods =
    schema.hasTable("SignInMethod") && schema.hasTable("AccountLoginIdentity");

  const legacyNonE164SmsOnlyUsers = await countLegacySmsOnly(client, schema, hasPhase5Methods);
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
  log.error(
    "[v3-readiness] Cloudflare Email Worker and direct Twilio do not satisfy v3 sign-in readiness. Remediate using one of:"
  );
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
  checkV3Readiness,
  evaluateReadinessInTransaction,
  listImageMigrations,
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
