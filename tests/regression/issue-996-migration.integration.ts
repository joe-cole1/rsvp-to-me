// Root cause: case-sensitive mirrors could collide during backfill. A legacy
// notification proof must not authorize a dashboard, even for an exact match.
import { upgradeSection } from "@/tests/integration/helpers/v3-upgrade";
import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { expect, it } from "vitest";
import { loginServices, LOGIN_SERVICES } from "@/lib/notifications/channels";
import { normalizeLoginSource } from "@/lib/delivery-policy.cjs";
const { checkLoginIdentities, repairSteps } = createRequire(import.meta.url)(
  "../../scripts/check-login-identities.cjs"
);
it("rejects case collisions before DDL, then migrates proof and deletion boundaries", async () => {
  const client = new Client({ connectionString: process.env.DATABASE_URL });
  const schema = "phase5_" + randomUUID().replaceAll("-", "");
  await client.connect();
  try {
    await client.query("BEGIN");
    await client.query("CREATE SCHEMA " + schema + "; SET LOCAL search_path TO " + schema);
    await client.query(`CREATE TABLE "User"(id text PRIMARY KEY,name text,email text UNIQUE,phone text UNIQUE,role text NOT NULL DEFAULT 'GUEST');
 CREATE TABLE "NotificationConnection"(id text PRIMARY KEY,generation int,status text,"revokedAt" timestamp,"verifiedAt" timestamp);
 CREATE TABLE "Session"(id text PRIMARY KEY);
 CREATE TABLE "MagicToken"(id text PRIMARY KEY);
 INSERT INTO "Session" VALUES('legacy');
 INSERT INTO "MagicToken" VALUES('legacy');
 INSERT INTO "NotificationConnection" VALUES('active',1,'ACTIVE',NULL,now());
 INSERT INTO "User" VALUES('a','Owner','Case@example.test','+1 (555) 111-1234'),('b','Guest','case@example.test',NULL),('system','System',NULL,NULL),('gone','Deleted User',NULL,NULL);`);
    expect(
      (await checkLoginIdentities(client)).sort((a: { id: string }, b: { id: string }) =>
        a.id.localeCompare(b.id)
      )
    ).toEqual([
      { id: "a", role: "GUEST", reason: "ambiguous_email", blocking: true },
      { id: "b", role: "GUEST", reason: "ambiguous_email", blocking: true },
    ]);
    await client.query(`UPDATE "User" SET email='other@example.test' WHERE id='b'`);
    await client.query(`INSERT INTO "User" VALUES('bad','Import','bad..dots@example.test',NULL)`);
    expect(await checkLoginIdentities(client)).toEqual([
      { id: "bad", role: "GUEST", reason: "malformed_email", blocking: false },
    ]);
    await client.query(`DELETE FROM "User" WHERE id='bad'`);
    expect(await checkLoginIdentities(client)).toEqual([]);
    const sql = upgradeSection("Account sign-in methods", "Passkeys");
    await client.query(sql);
    expect(await checkLoginIdentities(client)).toEqual([]);
    expect(
      (await client.query('SELECT id FROM "User" WHERE "deletedAt" IS NOT NULL')).rows
    ).toEqual([{ id: "gone" }]);
    expect((await client.query('SELECT "verifiedAt" FROM "SignInMethod"')).rows).toEqual(
      Array.from({ length: 3 }, () => ({ verifiedAt: null }))
    );
    for (const name of ["Session", "MagicToken"])
      expect((await client.query('SELECT id FROM "' + name + '"')).rows).toEqual([]);
    expect(
      (await client.query('SELECT id FROM "NotificationConnection" WHERE "verifiedAt" IS NOT NULL'))
        .rowCount
    ).toBe(1);
    const clauses = [...sql.matchAll(/channel IN \(([^)]*)\)/g)].map((m) =>
      m[1].replaceAll("'", "").split(",").sort()
    );
    expect(clauses).toEqual(
      [true, false].map((flag) =>
        loginServices.filter((key) => LOGIN_SERVICES[key].selfStarting === flag).sort()
      )
    );
  } finally {
    await client.query("ROLLBACK");
    await client.end();
  }
});

// Root cause (F-02): v2.2.1 kept loosely checked contacts, and one mistyped guest
// address stopped the whole upgrade. The guard, provisioning, row count, trigger and
// app validator must agree on which contacts can sign in.
it("upgrades past malformed contacts of non-administrators without creating methods", async () => {
  const contacts = [
    ["dots", "jane..doe@example.test", null],
    ["accent", "josé@example.test", null],
    ["trailing", "bob.@example.test", null],
    ["tab", "\ttab@example.test", null],
    ["blank", "", null],
    ["bare", "nobody@localhost", null],
    ["long", "a".repeat(88) + "@example.test", null],
    ["limit", "a".repeat(87) + "@example.test", null],
    ["quote", "o'brien+party@example.test", null],
    ["digits", null, "+1234567890123456"],
    ["letters", null, "call me"],
    ["mixed", "mixed..up@example.test", "+1 (555) 111-1234"],
    ["fine", " Fine@Example.test ", "5551234567"],
  ] as const;
  const client = new Client({ connectionString: process.env.DATABASE_URL });
  const schema = "contacts_" + randomUUID().replaceAll("-", "");
  await client.connect();
  try {
    await client.query("BEGIN");
    await client.query("CREATE SCHEMA " + schema + "; SET LOCAL search_path TO " + schema);
    await client.query(`CREATE TABLE "User"(id text PRIMARY KEY,name text,email text UNIQUE,phone text UNIQUE,role text NOT NULL DEFAULT 'GUEST');
 CREATE TABLE "NotificationConnection"(id text PRIMARY KEY,generation int,status text,"revokedAt" timestamp,"verifiedAt" timestamp);
 CREATE TABLE "Session"(id text PRIMARY KEY);
 CREATE TABLE "MagicToken"(id text PRIMARY KEY);`);
    for (const row of contacts)
      await client.query('INSERT INTO "User"(id,email,phone) VALUES($1,$2,$3)', [...row]);

    // The app trims tabs and line breaks, but the upgrade trims only spaces. It
    // therefore warns about "tab" instead of silently rewriting the address.
    const usable = contacts.flatMap(([id, email, phone]) => [
      ...(email !== null && normalizeLoginSource("email", email) && id !== "tab"
        ? [id + ":email"]
        : []),
      ...(phone !== null && normalizeLoginSource("sms", phone) ? [id + ":sms"] : []),
    ]);
    expect(usable).toEqual(["limit:email", "quote:email", "mixed:sms", "fine:email", "fine:sms"]);
    const malformed = contacts.flatMap(([id, email, phone]) => [
      ...(email !== null && !usable.includes(id + ":email") ? [id + ":malformed_email"] : []),
      ...(phone !== null && !usable.includes(id + ":sms") ? [id + ":malformed_sms"] : []),
    ]);
    type Issue = { id: string; reason: string; blocking: boolean };
    const warnings = async () => {
      const issues: Issue[] = await checkLoginIdentities(client);
      expect(issues.filter((issue) => issue.blocking)).toEqual([]);
      return issues.map((issue) => issue.id + ":" + issue.reason).sort();
    };
    expect(await warnings()).toEqual([...malformed].sort());

    // The same contact blocks the upgrade when an administrator holds it.
    await client.query(`UPDATE "User" SET role='ADMIN' WHERE id='mixed'`);
    expect((await checkLoginIdentities(client)).filter((issue: Issue) => issue.blocking)).toEqual([
      { id: "mixed", role: "ADMIN", reason: "malformed_email", blocking: true },
    ]);
    await client.query(`UPDATE "User" SET role='GUEST' WHERE id='mixed'`);

    await client.query(upgradeSection("Account sign-in methods", "Passkeys"));
    const methods = async () =>
      (
        await client.query(
          `SELECT m."userId"||':'||d.channel AS key FROM "SignInMethod" m JOIN "AccountLoginIdentity" d ON d.id=m.id ORDER BY 1`
        )
      ).rows.map((row) => row.key);
    expect(await methods()).toEqual([...usable].sort());
    expect(await warnings()).toEqual([...malformed].sort());
    await client.query(upgradeSection("Passkeys", "Administrator recovery codes"));
    expect(await warnings()).toEqual([...malformed].sort());

    // Later writers follow the same rule, and a correction creates the method.
    await client.query(`INSERT INTO "User"(id,email) VALUES('later','later..on@example.test')`);
    expect(await methods()).toEqual([...usable].sort());
    await client.query(`UPDATE "User" SET email='later@example.test' WHERE id='later'`);
    await client.query(`UPDATE "User" SET email='jane.doe@example.test' WHERE id='dots'`);
    expect(await methods()).toEqual([...usable, "dots:email", "later:email"].sort());
  } finally {
    await client.query("ROLLBACK");
    await client.end();
  }
});
it("prints correction commands without exposing contacts", () => {
  const steps = repairSteps([
    { id: "it's", role: "GUEST", reason: "malformed_email", blocking: false },
    { id: "b", role: "HOST", reason: "ambiguous_sms", blocking: true },
  ]).join("\n");
  expect(steps).toContain(`WHERE id IN ('it''s', 'b')`);
  expect(steps).toContain(`UPDATE "User" SET email = 'name@example.com' WHERE id = 'it''s';`);
  expect(steps).not.toContain("WHERE id = 'b'");
});
