// Root cause: case-sensitive mirrors could collide during backfill. A legacy
// notification proof must not authorize a dashboard, even for an exact match.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { expect, it } from "vitest";
import { loginServices, LOGIN_SERVICES } from "@/lib/notifications/channels";
const { checkLoginIdentities } = createRequire(import.meta.url)(
  "../../scripts/check-login-identities.cjs"
);
it("rejects case collisions before DDL, then migrates proof and deletion boundaries", async () => {
  const client = new Client({ connectionString: process.env.DATABASE_URL });
  const schema = "phase5_" + randomUUID().replaceAll("-", "");
  await client.connect();
  try {
    await client.query("BEGIN");
    await client.query("CREATE SCHEMA " + schema + "; SET LOCAL search_path TO " + schema);
    await client.query(`CREATE TABLE "User"(id text PRIMARY KEY,name text,email text UNIQUE,phone text UNIQUE);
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
      { id: "a", reason: "ambiguous_email" },
      { id: "b", reason: "ambiguous_email" },
    ]);
    await client.query(`UPDATE "User" SET email='other@example.test' WHERE id='b'`);
    await client.query(`INSERT INTO "User" VALUES('bad','Import','bad..dots@example.test',NULL)`);
    expect(await checkLoginIdentities(client)).toEqual([{ id: "bad", reason: "malformed_email" }]);
    await client.query(`DELETE FROM "User" WHERE id='bad'`);
    expect(await checkLoginIdentities(client)).toEqual([]);
    const sql = readFileSync(
      "prisma/postgres-migrations/20261212131000_account_sign_in_methods/migration.sql",
      "utf8"
    );
    await client.query(sql.replace(/^BEGIN;/, "").replace(/COMMIT;\s*$/, ""));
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
