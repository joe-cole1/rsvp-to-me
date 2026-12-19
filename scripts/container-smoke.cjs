/* eslint-disable @typescript-eslint/no-require-imports */
// Runs inside the candidate image, after its normal entrypoint/startup succeeds.
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const sharp = require("sharp");
const { Client } = require("pg");
const {
  createCipheriv,
  createDecipheriv,
  randomBytes,
  randomUUID,
  scryptSync,
} = require("node:crypto");
const { sealData } = require("iron-session");

function credential(value, modern) {
  const salt = modern ? randomBytes(16) : "rsvp-to-me-salt";
  const iv = randomBytes(12);
  const cipher = createCipheriv(
    "aes-256-gcm",
    scryptSync(process.env.SESSION_SECRET, salt, 32),
    iv
  );
  if (modern) cipher.setAAD(Buffer.from("rsvp-to-me:config:v2"));
  const ciphertext = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  const legacy = `${iv.toString("hex")}:${cipher.getAuthTag().toString("hex")}:${ciphertext.toString("hex")}`;
  return modern ? `v2:${salt.toString("hex")}:${legacy}` : legacy;
}

async function prepareConfigUpgrade() {
  // This fixture is destructive only to this smoke test's disposable database.
  const target = new URL(process.env.DATABASE_URL);
  assert.equal(target.hostname, "postgres");
  assert.equal(target.pathname, "/rsvp_qc");
  const client = new Client({ connectionString: target.toString() });
  await client.connect();
  try {
    const empty = await client.query('SELECT COUNT(*)::int AS count FROM "User"');
    assert.equal(empty.rows[0].count, 0, "Normal startup must not seed accounts");
    const presets = await client.query('SELECT COUNT(*)::int AS count FROM "ThemePreset"');
    assert.ok(presets.rows[0].count > 0, "Migrations must install production presets");
    await client.query(
      `INSERT INTO "HostInviteCode" (id,code,note,"createdAt") VALUES ('qc-existing-invite','qc-existing-code','Explicit upgrade fixture',now())`
    );
    await client.query(`UPDATE "ThemePreset" SET name='QC custom preset' WHERE id='dark-night'`);
    await client.query('DELETE FROM "SystemConfig" WHERE key = $1', ["config_encryption_version"]);
    for (const [key, value] of [
      ["smtp_pass", credential("qc-smtp-fixture", false)],
      ["apprise_sms_url", credential("msgbird://0123456789abcdef012345678/+15551234567", false)],
      ["cloudflare_api_token", "qc-cf-api-plaintext"],
      ["apprise_api_auth", ""],
      ["telegram_bot_token", credential("123456789:qc-telegram-fixture-token-000", true)],
    ]) {
      await client.query(
        'INSERT INTO "SystemConfig" (key,value) VALUES ($1,$2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value',
        [key, value]
      );
    }
  } finally {
    await client.end();
  }
  console.log("Prepared disposable legacy configuration upgrade fixture");
}

async function main() {
  assert.equal(process.arch, process.env.EXPECTED_NODE_ARCH);
  assert.equal(process.getuid(), 10001);
  const processStatus = await fs.readFile("/proc/1/status", "utf8");
  assert.match(processStatus, /^Uid:\s+10001\s+10001\s+10001\s+10001$/m);

  const health = await fetch("http://127.0.0.1:3000/api/health", {
    headers: { "x-health-token": process.env.HEALTH_CHECK_TOKEN },
    signal: AbortSignal.timeout(10000),
  });
  assert.equal(health.status, 200);
  const details = await health.json();
  assert.equal(details.status, "ok");
  assert.equal(details.migrations, "ok");
  const anonymous = await fetch("http://127.0.0.1:3000/api/health", {
    signal: AbortSignal.timeout(10000),
  });
  assert.deepEqual(await anonymous.json(), { status: "ok" });
  const homepage = await fetch("http://127.0.0.1:3000", {
    signal: AbortSignal.timeout(10000),
  });
  assert.equal(homepage.status, 200);
  assert.match(homepage.headers.get("content-type"), /text\/html/);

  for (const directory of ["/app/data/uploads", "/app/data/backups/pre-migration"]) {
    const stat = await fs.stat(directory);
    assert.equal(stat.uid, 10001);
    assert.equal(stat.gid, 10001);
    const probe = path.join(directory, ".container-qc");
    await fs.writeFile(probe, "writable", { flag: "wx" });
    await fs.unlink(probe);
  }
  const backupDir = "/app/data/backups/pre-migration";
  // Fresh installation and ordinary restart have no pending schema upgrade.
  // Only the intervening legacy credential conversion needs a snapshot.
  const backups = (await fs.readdir(backupDir)).filter((file) => file.endsWith(".sql"));
  assert.equal(backups.length, 1, "Expected only the pre-conversion credential snapshot");
  const [snapshot] = backups;
  assert.match(snapshot, /^pre-migration-secrets_/);
  const snapshotPath = path.join(backupDir, snapshot);
  const stat = await fs.stat(snapshotPath);
  assert.ok(stat.size > 0);
  assert.equal(stat.mode & 0o077, 0, "Credential snapshots must be private");

  const db = new Client({
    connectionString: process.env.DATABASE_URL,
    connectionTimeoutMillis: 5000,
  });
  await db.connect();
  try {
    const secrets = await db.query(
      'SELECT key,value FROM "SystemConfig" WHERE key = ANY($1::text[])',
      [
        [
          "smtp_pass",
          "apprise_sms_url",
          "cloudflare_api_token",
          "apprise_api_auth",
          "telegram_bot_token",
          "config_encryption_version",
        ],
      ]
    );
    const config = Object.fromEntries(secrets.rows.map((row) => [row.key, row.value]));
    assert.equal(config.config_encryption_version, "2");
    assert.equal(config.apprise_api_auth, "");
    for (const [name, expected] of [
      ["smtp_pass", "qc-smtp-fixture"],
      ["apprise_sms_url", "msgbird://0123456789abcdef012345678/+15551234567"],
      ["cloudflare_api_token", "qc-cf-api-plaintext"],
      ["telegram_bot_token", "123456789:qc-telegram-fixture-token-000"],
    ]) {
      const [version, salt, iv, tag, text] = config[name].split(":");
      assert.equal(version, "v2");
      const decipher = createDecipheriv(
        "aes-256-gcm",
        scryptSync(process.env.SESSION_SECRET, Buffer.from(salt, "hex"), 32),
        Buffer.from(iv, "hex")
      );
      decipher.setAAD(Buffer.from("rsvp-to-me:config:v2"));
      decipher.setAuthTag(Buffer.from(tag, "hex"));
      assert.equal(
        Buffer.concat([decipher.update(Buffer.from(text, "hex")), decipher.final()]).toString(),
        expected
      );
    }
    console.log("Automatic legacy configuration upgrade and repeat startup passed");
    const seed = await db.query('SELECT code FROM "HostInviteCode" WHERE code = $1', [
      "qc-existing-code",
    ]);
    assert.equal(seed.rowCount, 1, "Restart must preserve existing invite codes");

    assert.equal(
      (await db.query(`SELECT name FROM "ThemePreset" WHERE id='dark-night'`)).rows[0].name,
      "QC custom preset",
      "Restart must preserve preset edits"
    );
    assert.equal((await db.query('SELECT COUNT(*)::int AS count FROM "User"')).rows[0].count, 0);
    const migrations = await db.query(
      "SELECT migration_name FROM _prisma_migrations WHERE finished_at IS NOT NULL ORDER BY migration_name"
    );
    assert.ok(migrations.rowCount > 0, "Startup must apply migrations");
    const restoreUrl = new URL(process.env.DATABASE_URL);
    assert.equal(restoreUrl.hostname, "postgres");
    assert.equal(restoreUrl.pathname, "/rsvp_qc");
    restoreUrl.pathname = "/rsvp_qc_restore";
    execFileSync(
      "psql",
      [
        "--no-psqlrc",
        "--set=ON_ERROR_STOP=1",
        "--dbname",
        restoreUrl.toString(),
        "--file",
        snapshotPath,
      ],
      { stdio: ["ignore", "ignore", "pipe"], timeout: 60000 }
    );
    const restored = new Client({
      connectionString: restoreUrl.toString(),
      connectionTimeoutMillis: 5000,
    });
    await restored.connect();
    try {
      const beforeConversion = await restored.query(
        `SELECT EXISTS (SELECT FROM "SystemConfig" WHERE key = 'cloudflare_api_token' AND value = $1)
           AND NOT EXISTS (SELECT FROM "SystemConfig" WHERE key = 'config_encryption_version')
           AS original`,
        ["qc-cf-api-plaintext"]
      );
      assert.equal(beforeConversion.rows[0].original, true, "Snapshot must precede conversion");
      const restoredSeed = await restored.query(
        'SELECT code FROM "HostInviteCode" WHERE code = $1',
        ["qc-existing-code"]
      );
      assert.deepEqual(restoredSeed.rows, seed.rows, "Backup must preserve the existing invite");
      const restoredMigrations = await restored.query(
        "SELECT migration_name FROM _prisma_migrations WHERE finished_at IS NOT NULL ORDER BY migration_name"
      );
      assert.deepEqual(restoredMigrations.rows, migrations.rows);
      console.log("Backup restore QC passed: existing invite and migration history preserved");
    } finally {
      await restored.end();
    }

    // Verify /help documentation rendering and effect catalog loading in the running container.
    const smokeUserId = `qc-smoke-user-${randomUUID()}`;
    const smokeSessionId = randomUUID();
    const smokeEmail = `qc-smoke-${smokeSessionId}@example.invalid`;
    await db.query('INSERT INTO "User" (id, email, name, role) VALUES ($1, $2, $3, $4)', [
      smokeUserId,
      smokeEmail,
      "QC Smoke Admin",
      "ADMIN",
    ]);
    try {
      await db.query(
        'INSERT INTO "Session" (id, "userId", token, "expiresAt") VALUES ($1, $2, $3, $4)',
        [smokeSessionId, smokeUserId, smokeSessionId, new Date(Date.now() + 3600_000)]
      );
      const sealedCookie = await sealData(
        { userId: smokeUserId, email: smokeEmail, role: "ADMIN", sessionId: smokeSessionId },
        { password: process.env.SESSION_SECRET, ttl: 60 * 60 * 24 * 7 }
      );
      const cookieHeader = `rsvp-session=${sealedCookie}`;

      const helpResponse = await fetch("http://127.0.0.1:3000/help", {
        headers: { cookie: cookieHeader },
        signal: AbortSignal.timeout(10000),
      });
      assert.equal(helpResponse.status, 200, "/help must render for authenticated hosts/admins");
      assert.match(helpResponse.headers.get("content-type") ?? "", /text\/html/);
      const helpHtml = await helpResponse.text();
      assert.match(helpHtml, /Getting Started as a Host/);

      const effectsResponse = await fetch(
        "http://127.0.0.1:3000/api/effects/search?eventId=admin&q=star&locale=en-US",
        {
          headers: { cookie: cookieHeader },
          signal: AbortSignal.timeout(10000),
        }
      );
      assert.equal(effectsResponse.status, 200, "Effect catalog search must succeed");
      const effectsBody = await effectsResponse.json();
      assert.ok(Array.isArray(effectsBody.items) && effectsBody.items.length > 0);
      const assetResponse = await fetch(`http://127.0.0.1:3000${effectsBody.items[0].src}`, {
        signal: AbortSignal.timeout(10000),
      });
      assert.equal(assetResponse.status, 200, "Effect catalog sprite asset must be served");
      const webhookResponse = await fetch("http://127.0.0.1:3000/api/webhooks/twilio", {
        method: "POST",
        signal: AbortSignal.timeout(10000),
      });
      assert.equal(webhookResponse.status, 404, "Retired direct Twilio webhook must return 404");

      console.log(
        "Standalone docs (/help), effect catalog, and webhook retirement smoke checks passed"
      );
    } finally {
      await db.query('DELETE FROM "User" WHERE id = $1', [smokeUserId]);
    }
  } finally {
    await db.end();
  }
  const backupOutput = execFileSync(
    "tsx",
    [
      "-e",
      'import { runBackup } from "./lib/backup"; import { db } from "./lib/db"; runBackup().then(async (f) => { console.log("BACKUP_FILE=" + f.trim()); await db.$disconnect(); });',
    ],
    { encoding: "utf8", timeout: 60000 }
  );
  const backupMatch = /^BACKUP_FILE=(backup_.+\.sql)$/m.exec(backupOutput);
  assert.ok(backupMatch, `Expected runBackup() output filename, got: ${backupOutput}`);
  const createdBackupPath = path.join("/app/data/backups", backupMatch[1]);
  try {
    const stat = await fs.stat(createdBackupPath);
    assert.ok(stat.size > 0, "Manual backup dump must be non-empty");
    assert.equal(stat.mode & 0o777, 0o600, "Manual backup dump must be mode 0600");
  } finally {
    await fs.rm(createdBackupPath, { force: true });
  }
  // Exercise native Sharp/libvips on each Alpine architecture, including the
  // WebP conversion used for responsive uploads, rather than only importing it.
  const input = await sharp({
    create: { width: 32, height: 32, channels: 3, background: "#457b9d" },
  })
    .png()
    .toBuffer();
  for (const format of ["jpeg", "webp", "avif"]) {
    const output = await sharp(input).resize(16, 16).toFormat(format).toBuffer();
    const metadata = await sharp(output).metadata();
    assert.equal(metadata.width, 16);
    assert.equal(metadata.height, 16);
  }
  console.log(
    `Container QC passed: ${process.arch}, Node ${process.version}, Sharp ${sharp.versions.sharp}`
  );
}

(process.argv.includes("--prepare-config-upgrade") ? prepareConfigUpgrade() : main()).catch(
  (error) => {
    console.error(error);
    process.exitCode = 1;
  }
);
