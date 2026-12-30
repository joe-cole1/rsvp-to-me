import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const REPO_ROOT = resolve(__dirname, "../..");

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("check-script speed optimizations", () => {
  it("scripts/check-format.sh skips .prettierignore-excluded public/ and migration paths while checking source files", () => {
    const fixture = mkdtempSync(join(tmpdir(), "rsvp-format-speed-"));
    try {
      mkdirSync(join(fixture, "bin"));
      mkdirSync(join(fixture, "public/effects"), { recursive: true });
      mkdirSync(join(fixture, "prisma/postgres-migrations/001"), { recursive: true });
      writeFileSync(join(fixture, "app.ts"), "export const a = 1;\n");
      writeFileSync(join(fixture, "public/effects/icon.svg"), "<svg/>\n");
      writeFileSync(join(fixture, "prisma/postgres-migrations/001/migration.sql"), "SELECT 1;\n");

      writeFileSync(
        join(fixture, "bin/git"),
        String.raw`#!/bin/bash
if [ "$1" = rev-parse ]; then
  echo "$FIXTURE_ROOT"
else
  printf '%s\0' 'app.ts' 'public/effects/icon.svg' 'prisma/postgres-migrations/001/migration.sql'
fi
`,
        { mode: 0o755 }
      );
      writeFileSync(
        join(fixture, "bin/npx"),
        String.raw`#!/bin/bash
printf '%s\0' "$@" > "$FIXTURE_ROOT/args"
exit 0
`,
        { mode: 0o755 }
      );

      const res = spawnSync("bash", [join(REPO_ROOT, "scripts/check-format.sh")], {
        encoding: "utf8",
        env: {
          ...process.env,
          PATH: `${join(fixture, "bin")}:${process.env.PATH}`,
          FIXTURE_ROOT: fixture,
        },
      });

      expect(res.status, res.stderr).toBe(0);
      const args = readFileSync(join(fixture, "args"), "utf8").split("\0").filter(Boolean);
      expect(args).toContain("--check");
      expect(args).toContain("app.ts");
      expect(args).not.toContain("public/effects/icon.svg");
      expect(args).not.toContain("prisma/postgres-migrations/001/migration.sql");
    } finally {
      rmSync(fixture, { recursive: true, force: true });
    }
  });

  it("scripts/preflight.sh installs Playwright Chromium once and avoids duplicate integration Prisma setup", () => {
    const preflight = readFileSync(join(REPO_ROOT, "scripts/preflight.sh"), "utf8");
    const pwInstallMatches = preflight.match(/npx playwright install chromium/g) ?? [];
    expect(pwInstallMatches).toHaveLength(1);
    expect(preflight).toContain("SKIP_INTEGRATION_PRISMA_SETUP=1 npm run test:integration");
  });

  it("scripts/check-migration-parity.sh cleans up rsvp_parity_shadow idempotently and keeps URL guard", () => {
    const script = readFileSync(join(REPO_ROOT, "scripts/check-migration-parity.sh"), "utf8");
    expect(script).toContain("DROP DATABASE IF EXISTS rsvp_parity_shadow WITH (FORCE)");
    expect(script).toContain("trap 'drop_shadow_db");

    const res = spawnSync("bash", [join(REPO_ROOT, "scripts/check-migration-parity.sh")], {
      encoding: "utf8",
      env: { ...process.env, DATABASE_URL: "postgresql://user:pass@prod.example:5432/prod_db" },
    });
    expect(res.status).toBe(1);
    expect(res.stderr).toContain("rsvp_test");
  });

  it("tests/integration/global-setup.ts honors opt-in SKIP_INTEGRATION_PRISMA_SETUP=1", async () => {
    vi.stubEnv("DATABASE_URL", "postgresql://postgres:postgres@127.0.0.1:5432/rsvp_test");
    vi.stubEnv("SKIP_INTEGRATION_PRISMA_SETUP", "1");
    const { setup } = await import("@/tests/integration/global-setup");
    await expect(setup()).resolves.toBeUndefined();
  });
});
