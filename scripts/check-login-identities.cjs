/* eslint-disable @typescript-eslint/no-require-imports */
require("dotenv/config");
const { V3_UPGRADE } = require("./v3-migrations.cjs");
const fs = require("node:fs");
const path = require("node:path");
const { Client } = require("pg");
const { z } = require("zod");

// Prints record IDs and commands only, never an address or a phone number.
function repairSteps(issues) {
  const quote = (id) => `'${id.replaceAll("'", "''")}'`;
  const ids = [...new Set(issues.map((issue) => issue.id))].map(quote).join(", ");
  const steps = [
    "Back up the database, stop the app and open a private database session, for example:",
    "  docker compose -f docker-compose.release.yml exec postgres psql -U postgres -d rsvp_db",
    "Inspect the records:",
    `  SELECT id, role, name, email, phone FROM "User" WHERE id IN (${ids});`,
  ];
  const malformed = issues.filter((issue) => issue.reason.startsWith("malformed_"));
  if (malformed.length)
    steps.push(
      "Confirm the right contact with its owner, replace the example value, then run:",
      ...malformed.map(({ id, reason }) =>
        reason === "malformed_email"
          ? `  UPDATE "User" SET email = 'name@example.com' WHERE id = ${quote(id)};`
          : `  UPDATE "User" SET phone = '+15551234567' WHERE id = ${quote(id)};`
      )
    );
  steps.push(
    "Run this check again. See docs/admin/upgrading.md#correct-a-sign-in-contact before changing duplicate, contactless or conflicting records."
  );
  return steps;
}

const emailSchema = z.string().trim().email().max(100);
const legacyPhoneRegex = /^\+?\d{7,15}$/;

async function checkLoginIdentities(client) {
  const {
    rows: [schema],
  } = await client.query(
    `SELECT to_regclass('"User"') AS users,to_regclass('"SignInMethod"') AS methods,
     to_regclass('"Passkey"') AS passkeys,
     EXISTS (
       SELECT 1 FROM information_schema.columns
       WHERE table_schema = current_schema() AND table_name = 'User' AND column_name = 'deletedAt'
     ) AS has_deleted_at`
  );
  if (!schema.users) return [];
  if (!schema.methods) {
    const sql = fs.readFileSync(
      path.join(__dirname, "../prisma/postgres-migrations", V3_UPGRADE, "migration.sql"),
      "utf8"
    );
    return (
      await client.query(
        sql.split("-- identity precheck begin")[1].split("-- identity precheck end")[0]
      )
    ).rows;
  }
  // Only interpolate static SQL fragments, never account data.
  const extensions = schema.passkeys
    ? `
 LEFT JOIN "Passkey" p ON p.id=m.id`
    : "";
  const invalid = schema.passkeys
    ? `
 OR (m.kind='passkey') IS DISTINCT FROM (p.id IS NOT NULL)
 OR (m.kind='delivery') IS DISTINCT FROM (d.id IS NOT NULL)
 OR (p.id IS NOT NULL AND (m.service<>'passkey' OR p."credentialId"='' OR p."rpId"='' OR length(p."publicKey")=0))`
    : `
 OR m.kind <> 'delivery' OR d.id IS NULL`;
  const activeFilter = schema.has_deleted_at
    ? `u.id<>'system' AND u."deletedAt" IS NULL`
    : `u.id<>'system'`;
  // Contacts the upgrade or the account trigger left without a sign-in method.
  const { rows: malformed } = await client.query(
    `SELECT u.id,u.role::text AS role,
     CASE c.service WHEN 'email' THEN 'malformed_email' ELSE 'malformed_sms' END AS reason,
     u.role::text='ADMIN' AS blocking
     FROM "User" u CROSS JOIN LATERAL (VALUES ('email',lower(btrim(u.email))),
      ('sms',regexp_replace(u.phone,'[[:space:]().-]','','g'))) c(service,dest)
     WHERE ${activeFilter} AND NOT login_contact_valid(c.service,c.dest) AND NOT EXISTS
      (SELECT 1 FROM "SignInMethod" x WHERE x."userId"=u.id AND x.service=c.service AND x."revokedAt" IS NULL)`
  );
  const issues = (
    await client.query(
      `SELECT DISTINCT u.id,u.role::text AS role,'conflicting_identity' reason,true AS blocking FROM "User" u
 LEFT JOIN "SignInMethod" m ON m."userId"=u.id AND m."revokedAt" IS NULL
 LEFT JOIN "AccountLoginIdentity" d ON d.id=m.id${extensions}
 WHERE ${activeFilter} AND
 ((m.id IS NULL AND NOT u.id=ANY($1::text[])) OR (m.id IS NOT NULL AND (false${invalid} OR (m.kind='delivery' AND (m.service IS DISTINCT FROM d.channel OR d."revokedAt" IS NOT NULL
 OR (d.channel='signal' AND d.destination !~ '^[+][1-9][0-9]{6,14}$')
 OR (d.channel='telegram' AND (d."botId" IS NULL OR d.destination !~ '^[1-9][0-9]{4,19}$'))
 OR (d.channel='sms' AND d.destination IS DISTINCT FROM u.phone)
 OR (d.channel='email' AND d.destination IS DISTINCT FROM u.email)))))
 OR EXISTS (SELECT 1 FROM (VALUES ('email',u.email),('sms',u.phone)) c(service,dest) WHERE login_contact_valid(c.service,c.dest) AND NOT EXISTS
 (SELECT 1 FROM "SignInMethod" x WHERE x."userId"=u.id AND x.service=c.service AND x."revokedAt" IS NULL)))`,
      [malformed.map((row) => row.id)]
    )
  ).rows;

  const flagged = new Set(issues.map((i) => i.id));
  const { rows: deliveryRows } = await client.query(
    `SELECT u.id, u.role::text AS role, d.channel, d.destination
     FROM "User" u
     JOIN "SignInMethod" m ON m."userId"=u.id AND m."revokedAt" IS NULL AND m.kind='delivery'
     JOIN "AccountLoginIdentity" d ON d.id=m.id AND d."revokedAt" IS NULL
     WHERE ${activeFilter} AND d.channel IN ('email', 'sms')`
  );
  for (const row of deliveryRows) {
    if (flagged.has(row.id)) continue;
    if (
      row.channel === "email" &&
      (!row.destination || !emailSchema.safeParse(row.destination).success)
    ) {
      issues.push({ id: row.id, role: row.role, reason: "conflicting_identity", blocking: true });
      flagged.add(row.id);
    } else if (
      row.channel === "sms" &&
      (!row.destination || !legacyPhoneRegex.test(row.destination))
    ) {
      issues.push({ id: row.id, role: row.role, reason: "conflicting_identity", blocking: true });
      flagged.add(row.id);
    }
  }
  return [...issues, ...malformed];
}
module.exports = { checkLoginIdentities, repairSteps };
if (require.main === module) {
  const db = new Client({ connectionString: process.env.DATABASE_URL });
  (async () => {
    try {
      await db.connect();
      await db.query("BEGIN READ ONLY");
      const issues = await checkLoginIdentities(db);
      await db.query("ROLLBACK");
      for (const { id, role, reason, blocking } of issues)
        console.error(JSON.stringify({ level: blocking ? "error" : "warning", id, role, reason }));
      if (issues.length) console.error(repairSteps(issues).join("\n"));
      // A warning does not stop the upgrade. Only blocking records fail the check.
      process.exitCode = issues.some((issue) => issue.blocking) ? 1 : 0;
    } finally {
      await db.end();
    }
  })().catch((err) => {
    console.error(
      "Unable to check login identities",
      /^[A-Z0-9]{5}$/.test(err.code) ? err.code : "unknown"
    );
    process.exitCode = 1;
  });
}
