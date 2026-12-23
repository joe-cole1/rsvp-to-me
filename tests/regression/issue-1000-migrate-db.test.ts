// A failed snapshot used to allow destructive v3 deployment.
// #1000: inherited Prisma stdio left no output for the runner to inspect.
// Stuck migrations retried without recovery guidance, and the startup banner
// could print connection details from a malformed URL or its query string.
// v3.0.0 audit F-09: only the v3 upgrade took a snapshot, so every later migration
// ran without one, and a failed snapshot gave no reason.
// F-14: a busy table made the v3 upgrade time out, which left a failed migration to
// repair by hand. The runner now probes the same locks first.
// v3.0.0 QC: the runner recommended --rolled-back for every failure, although PostgreSQL may
// have finished the v3 upgrade. It now points to the check that looks at the database.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const { V3_UPGRADE } = createRequire(import.meta.url)("../../scripts/v3-migrations.cjs");
let root: string;
const hint = "node scripts/check-v3-readiness.cjs";

beforeEach(() => {
  root = fs.mkdtempSync(path.join(tmpdir(), "rsvp-migrate-db-"));
  fs.mkdirSync(path.join(root, "scripts"));
  for (const name of ["migrate-db.js", "pre-migration-backups.cjs", "v3-migrations.cjs"]) {
    fs.copyFileSync(path.join("scripts", name), path.join(root, "scripts", name));
  }
  fs.mkdirSync(path.join(root, "node_modules/.bin"), { recursive: true });
  fs.mkdirSync(path.join(root, "bin"));
  for (const name of ["floor", V3_UPGRADE, "later"])
    fs.mkdirSync(path.join(root, "prisma/postgres-migrations", name), { recursive: true });
  fs.writeFileSync(
    path.join(root, "prisma/postgres-migrations", V3_UPGRADE, "migration.sql"),
    'LOCK TABLE "User"\n  IN ACCESS EXCLUSIVE MODE;\n'
  );
  fs.writeFileSync(
    path.join(root, "node_modules/pg.js"),
    `
    exports.Client = class {
      async connect() {}
      async end() {}
      async query(sql) {
        const mode = process.env.HISTORY;
        if (mode === "error") throw new Error("private");
        if (sql.startsWith("LOCK TABLE")) {
          const fs = require("node:fs");
          fs.appendFileSync("locks", "x");
          if (fs.statSync("locks").size <= Number(process.env.BUSY))
            throw Object.assign(new Error("private"), {code: "55P03"});
        }
        if (sql.includes("to_regclass")) return {rows: [{history: mode !== "fresh"}]};
        const row = (name, finished = true) => ({name, finished, rolled_back: false});
        const v3 = require(process.cwd() + "/scripts/v3-migrations.cjs").V3_UPGRADE;
        return {rows: {
          pending: [row("floor")],
          ordinary: [row("floor"), row(v3)],
          unresolved: [row("floor"), row(v3), row("later", false)],
          finished: [row("floor"), row(v3), row("later")],
        }[mode]};
      }
    };`
  );
  for (const tool of ["prisma", "npx", "npm"]) {
    executable("bin/" + tool, "echo unexpected-path-tool >&2; exit 90");
  }
  executable("bin/pg_dump", "echo backup >> backups; exit 0");
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

function executable(name: string, body: string) {
  fs.writeFileSync(path.join(root, name), "#!/bin/bash\nset -eu\n" + body + "\n", { mode: 0o755 });
}

async function run(
  body: string | null,
  url = "",
  history = "fresh",
  systemPath = ":/usr/bin:/bin",
  busy = 0
) {
  if (body !== null) {
    executable(
      "node_modules/.bin/prisma",
      `
echo "$@" >> calls
test "$#" = 2
attempt=$(wc -l < calls)
${body}`
    );
  }
  const args = busy
    ? ["-e", 'require("./scripts/migrate-db.js").main({ attempts: 3, delayMs: 10 })']
    : ["scripts/migrate-db.js"];
  const child = spawn(process.execPath, args, {
    cwd: root,
    env: {
      NODE_ENV: "test",
      PATH: path.join(root, "bin") + systemPath,
      NODE_PATH: path.resolve("node_modules"),
      DATABASE_URL: url,
      HISTORY: history,
      BUSY: String(busy),
    },
    timeout: 20000,
  });
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8").on("data", (data) => {
    stdout += data;
    if (stdout.endsWith("P30")) fs.writeFileSync(path.join(root, "seen"), "");
  });
  child.stderr.setEncoding("utf8").on("data", (data) => {
    stderr += data;
  });
  const [code, signal] = await once(child, "close");
  expect(signal).toBeNull();
  expect(stderr).not.toContain("unexpected-path-tool");
  const calls = path.join(root, "calls");
  const deploys = fs.existsSync(calls) ? fs.readFileSync(calls, "utf8").trim().split("\n") : [];
  for (const invocation of deploys) expect(invocation).toBe("migrate deploy");
  return { code, stdout, stderr, attempts: deploys.length };
}

describe("#1000 migration startup", () => {
  it.each(["echo P3009 >&2", "echo P3009", "echo 'failed migrations in the target database' >&2"])(
    "stops after one failed deploy for %s",
    async (output) => {
      const { code, attempts, stdout, stderr } = await run(output + "; exit 1");
      expect([code, attempts]).toEqual([1, 1]);
      expect(stderr.split(hint)).toHaveLength(2);
      expect(stderr).toContain("docs/admin/upgrading.md");
      expect(stderr).not.toContain("migrate resolve");
      expect(stderr).not.toMatch(/retrying|All 3 migration attempts failed/);
      expect(stdout).not.toContain("deployed successfully");
    }
  );

  it("streams before exit and recognizes a split marker despite interleaved stderr", async () => {
    const { code, attempts, stdout, stderr } = await run(`
printf P30
for i in {1..500}; do
  if [ -f seen ]; then break; fi
  sleep 0.01
done
test -f seen
echo progress >&2
printf '09\\n'
exit 1`);
    expect([code, attempts]).toEqual([1, 1]);
    expect(stdout).toContain("P3009\n");
    expect(stderr).toContain("progress");
    expect(stderr).toContain(hint);
  });

  it("forwards large output once and ignores markers on successful exits", async () => {
    const { code, attempts, stdout, stderr } = await run(`
echo P3009 >&2
head -c 1500000 /dev/zero | tr '\\0' X
echo finished`);
    expect([code, attempts]).toEqual([0, 1]);
    expect(stdout.match(/X+/g)?.map((run) => run.length)).toContain(1500000);
    expect(stdout.split("finished")).toHaveLength(2);
    expect(stdout).toContain("DATABASE_URL: unset");
    expect(stderr.split("P3009")).toHaveLength(2);
    expect(stderr).not.toContain(hint);
  });

  it("takes one snapshot before an ordinary migration", async () => {
    const { code, attempts } = await run("exit 0", "postgresql://localhost/db", "ordinary");
    expect([code, attempts]).toEqual([0, 1]);
    expect(fs.readFileSync(path.join(root, "backups"), "utf8")).toBe("backup\n");
  });
  it.each(["fresh", "finished", "unresolved"])(
    "skips pg_dump for %s databases",
    async (history) => {
      const { code, attempts } = await run("exit 0", "postgresql://localhost/db", history);
      expect([code, attempts]).toEqual([0, 1]);
      expect(fs.existsSync(path.join(root, "backups"))).toBe(false);
    }
  );
  it("retries transient failures without repeating the backup or printing URL details", async () => {
    const { code, attempts, stdout, stderr } = await run(
      'if [ "$attempt" = 1 ]; then echo transient >&2; exit 1; fi',
      "postgresql://fixture:private-password@private-host/private-db?option=private-query",
      "pending"
    );
    expect([code, attempts]).toEqual([0, 2]);
    expect(fs.readFileSync(path.join(root, "backups"), "utf8")).toBe("backup\n");
    expect(stdout).toContain("DATABASE_URL: set");
    expect(stdout + stderr).not.toContain("private-");
    expect(stderr.split("transient")).toHaveLength(2);
    expect(stderr).not.toContain(hint);
  });

  it("never echoes malformed connection strings", async () => {
    const { stdout, stderr, code } = await run("exit 0", "private-malformed-url");
    expect(code).toBe(0);
    expect(stdout).toContain("DATABASE_URL: set");
    expect(stdout + stderr).not.toContain("private-malformed-url");
  });

  it("retries a terminated child and stops immediately if the retry encounters P3009", async () => {
    const { code, attempts, stderr } = await run(`
if [ "$attempt" = 1 ]; then kill -TERM $$; fi
echo P3009 >&2
exit 1`);
    expect([code, attempts]).toEqual([1, 2]);
    expect(stderr.split(hint)).toHaveLength(2);
  });

  it("exhausts three ordinary failures without combining streams into a marker", async () => {
    const { code, attempts, stderr } = await run("printf P30; printf 09 >&2; exit 2");
    expect([code, attempts]).toEqual([1, 3]);
    expect(stderr).not.toContain(hint);
    expect(stderr).toContain("All 3 migration attempts failed");
  });

  it("handles a missing local executable without invoking a PATH fallback", async () => {
    const { code, attempts, stderr } = await run(null);
    expect([code, attempts]).toEqual([1, 0]);
    expect(stderr).toContain("ENOENT");
    expect(stderr).not.toContain(hint);
  });
});
it.each([
  ["fresh", 0, 1],
  ["finished", 0, 1],
  ["pending", 1, 0],
  ["ordinary", 0, 1],
  ["error", 1, 0],
] as const)(
  "checks %s history before deploying with a failed dump",
  async (history, expected, deploys) => {
    executable("bin/pg_dump", "exit 1");
    const { code, attempts, stderr } = await run("exit 0", "postgresql://localhost/db", history);
    expect([code, attempts]).toEqual([expected, deploys]);
    if (history === "pending") expect(stderr).toContain("permanently drops");
    if (history === "ordinary") expect(stderr).toContain("Continuing without a snapshot");
  }
);
it.each([
  ["connection to server at private-host failed: FATAL: password authentication failed", "refused"],
  ["connection to server at private-host failed: Connection refused", "could not connect"],
  ["aborting because of server version mismatch; private-version", "older than"],
  ["permission denied for table private-table", "may not read"],
  ["could not write: No space left on device private-path", "disk is full"],
  ["something else about private-table", "Run it by hand"],
])("explains a failed snapshot without repeating pg_dump: %s", async (output, reason) => {
  executable("bin/pg_dump", `echo "${output}" >&2; exit 1`);
  const { stdout, stderr } = await run("exit 0", "postgresql://private-user@h/db", "pending");
  expect(stderr).toMatch(new RegExp("Pre-migration backup failed: .*" + reason));
  expect(stdout + stderr).not.toContain("private-");
});
it("waits for busy tables, and stops before the snapshot and Prisma if they stay busy", async () => {
  const url = "postgresql://localhost/db";
  const waited = await run("exit 0", url, "pending", undefined, 2);
  expect([waited.code, waited.attempts]).toEqual([0, 1]);
  expect(waited.stderr).toContain("Tables are in use (2/3)");
  for (const name of ["locks", "backups", "calls"]) fs.rmSync(path.join(root, name));
  const busy = await run("exit 0", url, "pending", undefined, 9);
  expect([busy.code, busy.attempts]).toEqual([1, 0]);
  expect(busy.stderr).toContain("Nothing was changed");
  expect(busy.stdout + busy.stderr).not.toContain("private");
  expect(fs.existsSync(path.join(root, "backups"))).toBe(false);
  // Free before the snapshot but busy after it: Prisma still does not start.
  fs.rmSync(path.join(root, "locks"));
  executable("bin/pg_dump", "rm -f locks; exit 0");
  const later = await run("exit 0", url, "pending", undefined, 3);
  expect([later.code, later.attempts]).toEqual([1, 0]);
  // Only the v3 upgrade needs these locks.
  expect((await run("exit 0", url, "ordinary", undefined, 9)).code).toBe(0);
});
it("says when pg_dump is missing or the folder is unusable", async () => {
  fs.rmSync(path.join(root, "bin/pg_dump"));
  fs.symlinkSync("/nonexistent", path.join(root, "bin/pg_dump"));
  const missing = await run("exit 0", "postgresql://localhost/db", "pending", "");
  expect(missing.stderr).toContain("pg_dump is not installed");
  fs.rmSync(path.join(root, "data"), { recursive: true });
  fs.writeFileSync(path.join(root, "data"), "");
  const blocked = await run("exit 0", "postgresql://localhost/db", "pending");
  expect(blocked.stderr).toContain("The backup folder is not usable");
});
