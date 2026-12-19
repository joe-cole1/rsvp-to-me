// A failed snapshot used to allow destructive v3 deployment.
// #1000: inherited Prisma stdio left no output for the runner to inspect.
// Stuck migrations retried without recovery guidance, and the startup banner
// could print connection details from a malformed URL or its query string.
import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import path from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

let root: string;
const hint = "prisma migrate resolve --rolled-back <migration_name>";

beforeEach(() => {
  root = fs.mkdtempSync(path.join(tmpdir(), "rsvp-migrate-db-"));
  fs.mkdirSync(path.join(root, "scripts"));
  for (const name of ["migrate-db.js", "pre-migration-backups.cjs", "v3-migrations.cjs"]) {
    fs.copyFileSync(path.join("scripts", name), path.join(root, "scripts", name));
  }
  fs.mkdirSync(path.join(root, "node_modules/.bin"), { recursive: true });
  fs.mkdirSync(path.join(root, "bin"));
  fs.writeFileSync(
    path.join(root, "node_modules/pg.js"),
    `
    exports.Client = class {
      async connect() {}
      async end() {}
      async query(sql) {
        const mode = process.env.HISTORY;
        if (mode === "error") throw new Error("private");
        return {rows:[sql.includes("to_regclass") ? {history: mode !== "fresh"} : {pending: mode === "pending"}]};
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

async function run(body: string | null, url = "", history = "fresh") {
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
  const child = spawn(process.execPath, ["scripts/migrate-db.js"], {
    cwd: root,
    env: {
      NODE_ENV: "test",
      PATH: path.join(root, "bin") + ":/usr/bin:/bin",
      NODE_PATH: path.resolve("node_modules"),
      DATABASE_URL: url,
      HISTORY: history,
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
  const args = fs.existsSync(calls) ? fs.readFileSync(calls, "utf8").trim().split("\n") : [];
  for (const invocation of args) expect(invocation).toBe("migrate deploy");
  return { code, stdout, stderr, attempts: args.length };
}

describe("#1000 migration startup", () => {
  it.each(["echo P3009 >&2", "echo P3009", "echo 'failed migrations in the target database' >&2"])(
    "stops after one failed deploy for %s",
    async (output) => {
      const { code, attempts, stdout, stderr } = await run(output + "; exit 1");
      expect([code, attempts]).toEqual([1, 1]);
      expect(stderr.split(hint)).toHaveLength(2);
      expect(stderr).toContain("docs/admin/upgrading.md");
      expect(stderr.split(hint)[0]).toMatch(/only after .*rolled back/i);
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

  it.each(["fresh", "finished"])("skips pg_dump for %s databases", async (history) => {
    const { code, attempts } = await run("exit 0", "postgresql://localhost/db", history);
    expect([code, attempts]).toEqual([0, 1]);
    expect(fs.existsSync(path.join(root, "backups"))).toBe(false);
  });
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
  ["error", 1, 0],
] as const)(
  "checks %s history before deploying with a failed dump",
  async (history, expected, deploys) => {
    executable("bin/pg_dump", "exit 1");
    const { code, attempts, stderr } = await run("exit 0", "postgresql://localhost/db", history);
    expect([code, attempts]).toEqual([expected, deploys]);
    if (history === "pending") expect(stderr).toContain("permanently drops");
  }
);
