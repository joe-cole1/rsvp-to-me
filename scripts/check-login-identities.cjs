/* eslint-disable @typescript-eslint/no-require-imports */
require("dotenv/config");
const { V3_UPGRADE } = require("./v3-migrations.cjs");
const fs = require("node:fs");
const path = require("node:path");
const { Client } = require("pg");
const { z } = require("zod");

const emailSchema = z.string().trim().email().max(100);
const legacyPhoneRegex = /^\+?\d{7,15}$/;

async function checkLoginIdentities(client) {
  const {
    rows: [schema],
  } = await client.query(
    `SELECT to_regclass('"User"') AS users,to_regclass('"SignInMethod"') AS methods,
     to_regclass('"Passkey"') AS passkeys,to_regclass('"FederatedIdentity"') AS federated,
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
    const issues = (
      await client.query(
        sql.split("-- identity precheck begin")[1].split("-- identity precheck end")[0]
      )
    ).rows;
    // Match the registration validator as well as the database guard. Some
    // older imported addresses satisfy the structural check but cannot sign in.
    const rejected = new Set(issues.filter((i) => i.reason === "malformed_email").map((i) => i.id));
    const { rows } = await client.query(
      `SELECT id,email FROM "User" WHERE id<>'system' AND email IS NOT NULL`
    );
    for (const row of rows)
      if (!rejected.has(row.id) && !emailSchema.safeParse(row.email).success)
        issues.push({ id: row.id, reason: "malformed_email" });
    return issues;
  }
  // A Phase 5 database can be checked before applying the Phase 5B migration.
  // Only interpolate static SQL fragments, never account data.
  const expanded = schema.passkeys && schema.federated;
  const extensions = expanded
    ? `
 LEFT JOIN "Passkey" p ON p.id=m.id
 LEFT JOIN "FederatedIdentity" f ON f.id=m.id`
    : "";
  const invalid = expanded
    ? `
 OR (m.kind='passkey') IS DISTINCT FROM (p.id IS NOT NULL)
 OR (m.kind='federated') IS DISTINCT FROM (f.id IS NOT NULL)
 OR (m.kind='delivery') IS DISTINCT FROM (d.id IS NOT NULL)
 OR (p.id IS NOT NULL AND (m.service<>'passkey' OR p."credentialId"='' OR p."rpId"='' OR length(p."publicKey")=0))
 OR (f.id IS NOT NULL AND (m.service<>'oidc:' || f.provider OR f.issuer='' OR f.subject=''))`
    : `
 OR m.kind <> 'delivery' OR d.id IS NULL`;
  const activeFilter = schema.has_deleted_at
    ? `u.id<>'system' AND u."deletedAt" IS NULL`
    : `u.id<>'system'`;
  const issues = (
    await client.query(`SELECT DISTINCT u.id,'conflicting_identity' reason FROM "User" u
 LEFT JOIN "SignInMethod" m ON m."userId"=u.id AND m."revokedAt" IS NULL
 LEFT JOIN "AccountLoginIdentity" d ON d.id=m.id${extensions}
 WHERE ${activeFilter} AND
 (m.id IS NULL ${invalid} OR (m.kind='delivery' AND (m.service IS DISTINCT FROM d.channel OR d."revokedAt" IS NOT NULL
 OR (d.channel='signal' AND d.destination !~ '^[+][1-9][0-9]{6,14}$')
 OR (d.channel='telegram' AND (d."botId" IS NULL OR d.destination !~ '^[1-9][0-9]{4,19}$'))
 OR (d.channel='sms' AND d.destination IS DISTINCT FROM u.phone)
 OR (d.channel='email' AND d.destination IS DISTINCT FROM u.email)))
 OR EXISTS (SELECT 1 FROM (VALUES ('email',u.email),('sms',u.phone)) c(service,dest) WHERE c.dest IS NOT NULL AND NOT EXISTS
 (SELECT 1 FROM "SignInMethod" x WHERE x."userId"=u.id AND x.service=c.service AND x."revokedAt" IS NULL)))`)
  ).rows;

  const flagged = new Set(issues.map((i) => i.id));
  const { rows: deliveryRows } = await client.query(
    `SELECT u.id, d.channel, d.destination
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
      issues.push({ id: row.id, reason: "conflicting_identity" });
      flagged.add(row.id);
    } else if (
      row.channel === "sms" &&
      (!row.destination || !legacyPhoneRegex.test(row.destination))
    ) {
      issues.push({ id: row.id, reason: "conflicting_identity" });
      flagged.add(row.id);
    }
  }
  return issues;
}
module.exports = { checkLoginIdentities };
if (require.main === module) {
  const db = new Client({ connectionString: process.env.DATABASE_URL });
  (async () => {
    try {
      await db.connect();
      await db.query("BEGIN READ ONLY");
      const issues = await checkLoginIdentities(db);
      await db.query("ROLLBACK");
      for (const { id, reason } of issues) console.error(JSON.stringify({ id, reason }));
      process.exitCode = issues.length ? 1 : 0;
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
