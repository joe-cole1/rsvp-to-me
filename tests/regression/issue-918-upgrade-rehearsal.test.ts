// #918: no gate ever upgraded a real database from the previous release. The
// v2 participation-identity migration drops the vote key v1.5.0 upserts on, and
// startup converts saved credentials, so an image-only rollback became unsafe
// without any check noticing. Container QC now runs scripts/upgrade-rehearsal.sh:
// it seeds the previous release through its own code, upgrades to the candidate
// and rehearses the rollback. These tests guard its planning logic, its data
// preservation rules, and that Container QC runs it only for manual runs and
// the Release gate.
// #949: unconditional dual-arch builds duplicated merged PR runs and spent
// runners on unrelated changes. Build selection must still report one required
// check that blocks on a failed plan or selected build.
// v3.0.0 audit: a rehearsal that stopped early printed "All 0 blocking checks passed",
// because the summary only looked for failures.
import { spawnSync } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

type Row = Record<string, unknown>;
type Snapshot = { tables: Record<string, { columns: string[]; rows: Record<string, Row> }> };
type Rule = Record<string, unknown>;
type Lib = {
  MINIMUM_SUPPORTED_BASELINE: string;
  isSupportedBaseline(version: string): boolean;
  normalizePgDump(sql: string): string;
  selectBaseline(tags: string[], atCandidate?: string[]): string | null;
  selectScenario(versions: string[], baseline: string): string | null;
  expectedMigrations(baseline: string[], candidate: string[]): string[];
  selectNewSnapshot(beforeFiles: string[], afterFiles: string[], prefix: string): string | null;
  parseSecretMigrationLog(logText: string): {
    converted: number;
    verified: number;
    line: string;
  } | null;
  secretMigrationExpectations(
    beforeSnapshot: Snapshot,
    secretCount: number
  ): {
    legacy: boolean;
    expectSecretsBackup: boolean;
    expectedConverted: number;
    expectedVerified: number;
  };
  compareSnapshots(
    before: Snapshot,
    after: Snapshot,
    options?: {
      rules?: Rule[];
      appliedMigrations?: string[];
      exact?: boolean;
      sweptUploadFilenames?: string[];
    }
  ): { differences: Row[]; allowed: { count: number }[] };
  validateRules(rules: Rule[], migrations: string[]): string[];
  summarizeDifferences(differences: Row[]): string[];
  markdownCell(value: unknown): string;
  reportSummary(
    results: { ok: boolean; blocking: boolean }[],
    complete: boolean
  ): { ok: boolean; text: string };
};
const require = createRequire(import.meta.url);
const lib = require("../../scripts/upgrade-rehearsal/lib.cjs") as Lib;
const { load } = require("js-yaml") as { load: (yaml: string) => unknown };

const migrationsDir = "prisma/postgres-migrations";
const migrations = readdirSync(migrationsDir).filter((name) => /^\d{14}_/.test(name));

function table(columns: string[], rows: Row[]) {
  return {
    columns,
    rows: Object.fromEntries(rows.map((row) => [JSON.stringify([row.id]), row])),
  };
}

describe("#918 upgrade rehearsal planning", () => {
  it("rehearses from the newest earlier stable release, never the candidate's own tag", () => {
    const tags = ["v1.4.1", "v1.5.0", "v2.0.0-rc.1", "v0.9.0"];
    expect(lib.selectBaseline(tags)).toBe("v1.5.0");
    // Releasing v2.0.0 rehearses the upgrade from v1.5.0.
    expect(lib.selectBaseline([...tags, "v2.0.0"], ["v2.0.0"])).toBe("v1.5.0");
    // Valid newer versions sort numerically, not lexically.
    expect(lib.selectBaseline(["v1.9.0", "v1.10.0", "v2.0.0", "v10.0.0"])).toBe("v10.0.0");
    expect(lib.selectBaseline(["v2.0.0-rc.1", "latest", "v2.0"])).toBeNull();
  });

  it("selects the newest scenario not newer than the baseline", () => {
    expect(lib.selectScenario(["v1.5.0"], "v1.5.0")).toBe("v1.5.0");
    expect(lib.selectScenario(["v1.5.0"], "v2.3.1")).toBe("v1.5.0");
    expect(lib.selectScenario(["v1.5.0", "v2.1.0"], "v2.0.4")).toBe("v1.5.0");
    expect(lib.selectScenario(["v1.5.0", "v2.1.0"], "v2.1.0")).toBe("v2.1.0");
    expect(lib.selectScenario(["v1.5.0"], "v1.4.1")).toBeNull();
    // Every shipped scenario has a release-shaped name.
    for (const file of readdirSync("scripts/upgrade-rehearsal/scenarios")) {
      expect(file).toMatch(/^v\d+\.\d+\.\d+\.cjs$/);
    }
  });

  it("validates minimum v2.2.1 upgrade floor and normalizes pg_dump metadata", () => {
    expect(lib.MINIMUM_SUPPORTED_BASELINE).toBe("v2.2.1");
    expect(lib.isSupportedBaseline("v1.5.0")).toBe(false);
    expect(lib.isSupportedBaseline("v2.0.0")).toBe(false);
    expect(lib.isSupportedBaseline("v2.2.0")).toBe(false);
    expect(lib.isSupportedBaseline("v2.2.1")).toBe(true);
    expect(lib.isSupportedBaseline("v3.0.0")).toBe(true);

    const dumpA = [
      "-- PostgreSQL database dump",
      "-- Dumped from database version 18.1",
      "-- Dumped by pg_dump version 18.1",
      "\\restrict abc123",
      'CREATE TABLE "User" (id text PRIMARY KEY);',
      "\\unrestrict abc123",
    ].join("\n");
    const dumpB = [
      "-- PostgreSQL database dump",
      "-- Dumped from database version 18.2",
      "-- Dumped by pg_dump version 18.2",
      "\\restrict zzz999",
      'CREATE TABLE "User" (id text PRIMARY KEY);',
      "\\unrestrict zzz999",
    ].join("\n");
    expect(lib.normalizePgDump(dumpA)).toBe(lib.normalizePgDump(dumpB));
  });

  it("derives the new migrations and rejects a candidate that drops one", () => {
    expect(lib.expectedMigrations(["a", "b"], ["a", "b", "d", "c"])).toEqual(["c", "d"]);
    expect(() => lib.expectedMigrations(["a", "b"], ["a"])).toThrow(
      /removes baseline migrations: b/
    );
  });

  it("isolates newly written pre-migration snapshots and v2 secret expectations", () => {
    const baseline = ["pre-migration-schema_2026-11-21T00-00-00-000Z_old.sql"];
    const after = [
      ...baseline,
      "pre-migration-schema_2026-11-27T00-00-00-000Z_new.sql",
      "pre-migration-secrets_2026-11-27T00-00-00-000Z_sec.sql",
    ];
    expect(lib.selectNewSnapshot(baseline, after, "pre-migration-schema_")).toBe(
      "pre-migration-schema_2026-11-27T00-00-00-000Z_new.sql"
    );
    expect(lib.selectNewSnapshot(baseline, baseline, "pre-migration-schema_")).toBeNull();

    expect(
      lib.parseSecretMigrationLog("[config-secrets] migrate: 0 converted, 4 verified; v2 ready.")
    ).toEqual({
      converted: 0,
      verified: 4,
      line: "[config-secrets] migrate: 0 converted, 4 verified; v2 ready.",
    });
    expect(lib.parseSecretMigrationLog("no summary")).toBeNull();

    const legacySnapshot: Snapshot = {
      tables: {
        SystemConfig: table(
          ["id", "key", "value"],
          [{ id: "c1", key: "smtp_pass", value: "iv:tag:ct" }]
        ),
      },
    };
    const v2Snapshot: Snapshot = {
      tables: {
        SystemConfig: table(
          ["id", "key", "value"],
          [
            { id: "c1", key: "smtp_pass", value: "v2:converted" },
            { id: "c2", key: "config_encryption_version", value: "2" },
          ]
        ),
      },
    };
    expect(lib.secretMigrationExpectations(legacySnapshot, 4)).toEqual({
      legacy: true,
      expectSecretsBackup: true,
      expectedConverted: 4,
      expectedVerified: 0,
    });
    expect(lib.secretMigrationExpectations(v2Snapshot, 4)).toEqual({
      legacy: false,
      expectSecretsBackup: false,
      expectedConverted: 0,
      expectedVerified: 4,
    });
  });
});

describe("#918 data preservation", () => {
  const before: Snapshot = {
    tables: {
      PollVote: table(
        ["id", "userId", "voterName"],
        [{ id: "v1", userId: "u1", voterName: "Sam" }]
      ),
      SystemConfig: table(
        ["id", "key", "value"],
        [{ id: "c1", key: "smtp_pass", value: "legacy" }]
      ),
    },
  };
  const after: Snapshot = {
    tables: {
      PollVote: table(
        ["id", "userId", "voterName", "rsvpId"],
        [{ id: "v1", userId: null, voterName: "Sam", rsvpId: null }]
      ),
      SystemConfig: table(
        ["id", "key", "value"],
        [
          { id: "c1", key: "smtp_pass", value: "v2:converted" },
          { id: "c2", key: "config_encryption_version", value: "2" },
        ]
      ),
      Upload: table(["id"], []),
    },
  };
  const rules = [
    {
      migration: "m_identity",
      table: "PollVote",
      column: "userId",
      change: "rewrite",
      reason: "Legacy links are cleared by this migration.",
    },
    {
      startup: "config-secrets-v2",
      table: "SystemConfig",
      column: "value",
      change: "rewrite",
      rows: { key: ["smtp_pass"] },
      reason: "Startup converts saved secrets to v2.",
    },
  ];

  it("allows additions and only the declared rewrites of migrations in this upgrade", () => {
    const result = lib.compareSnapshots(before, after, {
      rules,
      appliedMigrations: ["m_identity"],
    });
    expect(result.differences).toEqual([]);
    expect(result.allowed.map((entry) => entry.count)).toEqual([1, 1]);
  });

  it("reports undeclared rewrites, rules of migrations outside the upgrade, and removals", () => {
    const outside = lib.compareSnapshots(before, after, { rules, appliedMigrations: [] });
    expect(outside.differences).toEqual([
      expect.objectContaining({ table: "PollVote", column: "userId", change: "value changed" }),
    ]);
    const removed = structuredClone(after);
    removed.tables.SystemConfig.rows = {};
    delete removed.tables.PollVote;
    expect(
      lib.compareSnapshots(before, removed, { rules, appliedMigrations: ["m_identity"] })
        .differences
    ).toEqual([
      { table: "PollVote", change: "table removed" },
      expect.objectContaining({ table: "SystemConfig", change: "row removed" }),
    ]);
    // A row outside the declared filter is never covered by it.
    const other = structuredClone(before);
    other.tables.SystemConfig.rows['["c1"]'].key = "smtp_user";
    const otherAfter = structuredClone(after);
    otherAfter.tables.SystemConfig.rows['["c1"]'].key = "smtp_user";
    expect(
      lib.compareSnapshots(other, otherAfter, { rules, appliedMigrations: ["m_identity"] })
        .differences
    ).toHaveLength(1);
  });

  it("applies the secret conversion rule only to a legacy baseline", () => {
    const modern = structuredClone(before);
    modern.tables.SystemConfig.rows['["c2"]'] = {
      id: "c2",
      key: "config_encryption_version",
      value: "2",
    };
    const result = lib.compareSnapshots(modern, after, {
      rules,
      appliedMigrations: ["m_identity"],
    });
    expect(result.differences).toEqual([
      expect.objectContaining({ table: "SystemConfig", change: "value changed" }),
    ]);
  });

  it("accepts a declared JSON extension only when every existing key is unchanged", () => {
    const preset = (snapshot: Row) => ({
      tables: {
        ThemePreset: table(["id", "originalSnapshot"], [{ id: "p1", originalSnapshot: snapshot }]),
      },
    });
    const extend = [
      {
        migration: "m_presets",
        table: "ThemePreset",
        column: "originalSnapshot",
        change: "extend-json",
        reason: "Snapshots gain a presentation key.",
      },
    ];
    const original = preset({ name: "Disco", base: "DARK" });
    const compare = (after: Row) =>
      lib.compareSnapshots(original, preset(after), {
        rules: extend,
        appliedMigrations: ["m_presets"],
      }).differences;
    expect(compare({ name: "Disco", base: "DARK", presentation: { category: "general" } })).toEqual(
      []
    );
    expect(compare({ name: "Renamed", base: "DARK", presentation: {} })).toHaveLength(1);
    expect(compare({ name: "Disco" })).toHaveLength(1);
    const summary = lib.summarizeDifferences(compare({ name: "Renamed", base: "DARK" }));
    expect(summary).toEqual([
      expect.stringMatching(/^ThemePreset\.originalSnapshot value changed ×1 \(e\.g\. /),
    ]);
  });

  it("requires restores to match exactly, including additions", () => {
    const result = lib.compareSnapshots(before, after, {
      rules,
      appliedMigrations: ["m_identity"],
      exact: true,
    });
    expect(result.differences.map((entry) => entry.change)).toEqual(
      expect.arrayContaining(["value changed", "column added", "row added", "table added"])
    );
    expect(
      lib.compareSnapshots(before, structuredClone(before), { exact: true }).differences
    ).toEqual([]);
  });

  it("declares every shipped rewrite against a real migration with a reason", () => {
    const shipped = JSON.parse(
      readFileSync("scripts/upgrade-rehearsal/expected-rewrites.json", "utf8")
    ) as Rule[];
    expect(lib.validateRules(shipped, migrations)).toEqual([]);
    expect(
      lib.validateRules(
        [{ table: "Event", change: "rewrite", migration: "missing", reason: "x" }],
        migrations
      )
    ).toHaveLength(2);
  });

  it("allows deleting only the swept stale Upload row when upgrading from v2.0.0+", () => {
    const uploadTable = (filenames: string[]) => ({
      tables: {
        Upload: {
          columns: ["filename", "bytes"],
          rows: Object.fromEntries(
            filenames.map((filename) => [JSON.stringify([filename]), { filename, bytes: 123 }])
          ),
        },
      },
    });
    const shipped = JSON.parse(
      readFileSync("scripts/upgrade-rehearsal/expected-rewrites.json", "utf8")
    ) as Rule[];
    const initial = uploadTable(["kept.png", "stale.png"]);
    expect(
      lib.compareSnapshots(initial, uploadTable(["kept.png"]), {
        rules: shipped,
        sweptUploadFilenames: ["stale.png"],
      }).differences
    ).toEqual([]);
    expect(
      lib.compareSnapshots(initial, uploadTable(["stale.png"]), {
        rules: shipped,
        sweptUploadFilenames: ["stale.png"],
      }).differences
    ).toHaveLength(1);
    expect(
      lib.compareSnapshots(initial, uploadTable(["kept.png"]), {
        rules: shipped,
      }).differences
    ).toHaveLength(1);
  });
});

describe("#918 job summary table", () => {
  // GitHub table cells end at a pipe that an odd run of backslashes does not escape.
  function cells(row: string) {
    const result: string[] = [];
    let current = "";
    let slashes = 0;
    for (const char of row.slice(1, -1)) {
      if (char === "|" && slashes % 2 === 0) {
        result.push(current);
        current = "";
      } else current += char;
      slashes = char === "\\" ? slashes + 1 : 0;
    }
    return [...result, current].map((cell) => cell.trim());
  }

  it.each([
    ["plain detail"],
    ["a | b"],
    ["path ends with a backslash \\"],
    ["already escaped \\| pipe"],
    ["C:\\temp\\|\\\\|x"],
    ["two\nlines\r\nand\rmore"],
  ])("keeps every check on one four-cell row: %j", (detail) => {
    const row = `| upgrade | check | **FAIL** | ${lib.markdownCell(detail)} |`;
    expect(row).not.toMatch(/[\r\n]/);
    expect(cells(row)).toHaveLength(4);
    expect(cells(row)[3].replace(/\\([\\|])/g, "$1")).toBe(detail.replace(/\r?\n|\r/g, " "));
  });
});

describe("#918 rehearsal entry point", () => {
  const fixture = mkdtempSync(join(tmpdir(), "rsvp-rehearsal-plan-"));
  afterAll(() => rmSync(fixture, { recursive: true, force: true }));

  function git(...args: string[]) {
    const result = spawnSync("git", args, { cwd: fixture, encoding: "utf8" });
    expect(result.status, result.stderr).toBe(0);
    return result.stdout.trim();
  }
  function migration(name: string) {
    mkdirSync(join(fixture, "db/migrations", name), { recursive: true });
    writeFileSync(join(fixture, "db/migrations", name, "migration.sql"), "SELECT 1;\n");
  }
  function plan(...args: string[]) {
    return spawnSync("bash", ["scripts/upgrade-rehearsal.sh", "--plan-only", ...args], {
      cwd: fixture,
      encoding: "utf8",
    });
  }

  it("resolves baseline, image, scenario and migrations from Git alone", () => {
    cpSync("scripts/upgrade-rehearsal.sh", join(fixture, "scripts/upgrade-rehearsal.sh"));
    cpSync("scripts/upgrade-rehearsal", join(fixture, "scripts/upgrade-rehearsal"), {
      recursive: true,
    });
    writeFileSync(
      join(fixture, "prisma.config.ts"),
      'export default { migrations: { path: "db/migrations" } };\n'
    );
    writeFileSync(
      join(fixture, "docker-compose.release.yml"),
      "services:\n  app:\n    image: ghcr.io/example/app:latest\n"
    );
    git("init", "-q");
    git("config", "user.email", "rehearsal@example.invalid");
    git("config", "user.name", "Rehearsal");
    migration("20260101000000_initial");
    git("add", ".");
    git("commit", "-qm", "v1.5.0");
    git("tag", "v1.5.0");
    migration("20260201000000_added");
    git("add", ".");
    git("commit", "-qm", "candidate");
    git("tag", "v1.6.0-rc.1");
    git("tag", "v1.6.0");

    const release = plan();
    expect(release.status, release.stderr).toBe(0);
    expect(release.stdout).toContain("baseline:   v1.5.0");
    expect(release.stdout).toContain("image:      ghcr.io/example/app:1.5.0");
    expect(release.stdout).toContain("scenario:   scenarios/v1.5.0.cjs");
    expect(release.stdout).toMatch(
      /migrations: 1 added since the baseline\n\s+20260201000000_added/
    );

    // Work after the release rehearses the upgrade from it.
    migration("20260301000000_later");
    git("add", ".");
    git("commit", "-qm", "later");
    const later = plan();
    expect(later.stdout).toContain("baseline:   v1.6.0");
    expect(later.stdout).toMatch(/migrations: 1 added since the baseline\n\s+20260301000000_later/);
    expect(plan("--from", "v1.5.0").stdout).toMatch(/migrations: 2 added/);

    // Work after v2.0.0 rehearses from v2.0.0 with the v2.0.0 scenario.
    git("tag", "v2.0.0");
    migration("20260401000000_v2_1_addition");
    git("add", ".");
    git("commit", "-qm", "v2.1.0");
    const postV2 = plan();
    expect(postV2.status, postV2.stderr).toBe(0);
    expect(postV2.stdout).toContain("baseline:   v2.0.0");
    expect(postV2.stdout).toContain("image:      ghcr.io/example/app:2.0.0");
    expect(postV2.stdout).toContain("scenario:   scenarios/v2.0.0.cjs");
    expect(postV2.stdout).toMatch(
      /migrations: 1 added since the baseline\n\s+20260401000000_v2_1_addition/
    );

    const unknown = plan("--from", "v9.9.9");
    expect(unknown.status).toBe(2);
    expect(unknown.stderr).toContain("Unknown release tag: v9.9.9");
  });

  it("uses v2.0.0 notification-schedule actions and isolates probe rate limits", () => {
    const scenario = readFileSync("scripts/upgrade-rehearsal/scenarios/v2.0.0.cjs", "utf8");
    expect(scenario).toContain("app/actions/notification-schedule.ts#getNotificationSchedule");
    expect(scenario).toContain("app/actions/notification-schedule.ts#saveNotificationSchedule");
    expect(scenario).not.toContain("saveReminderSettings");

    const script = readFileSync("scripts/upgrade-rehearsal.sh", "utf8");
    expect(script).toMatch(/probe\(\)\s*\{[\s\S]*?redis-cli FLUSHDB/);
    expect(script).toContain("stale-rehearsal-password@removed-redis");
    expect(script).toMatch(/baseline_compose_image\(\)/);
  });

  it("isolates every container from real providers and published ports", () => {
    const script = readFileSync("scripts/upgrade-rehearsal.sh", "utf8");
    expect(script).toContain('docker network create --internal "$prefix"');
    expect(script).not.toMatch(/\s(-p|--publish)\s/);
    expect(script).not.toMatch(/docker login|GITHUB_TOKEN/);
    const apps = script.match(/docker run[^\n]*\\\n(?:[^\n]*\\\n)*[^\n]*/g) ?? [];
    for (const command of apps.filter((entry) => entry.includes("docker run -d"))) {
      expect(command).toContain('--network "$network"');
    }
  });
});

describe("#918 the upgrade check runs only before releases", () => {
  type Step = {
    id?: string;
    name?: string;
    if?: string;
    run?: string;
    uses?: string;
    with?: Record<string, unknown>;
    "timeout-minutes"?: number;
  };
  type Job = {
    name: string;
    if?: string;
    needs?: string | string[];
    "timeout-minutes": string | number;
    steps: Step[];
    strategy?: { matrix: { arch: string } };
  };
  const workflow = load(readFileSync(".github/workflows/container-qc.yml", "utf8")) as {
    on: Record<string, unknown>;
    permissions: Record<string, string>;
    jobs: Record<string, Job>;
  };
  const release = load(readFileSync(".github/workflows/release.yml", "utf8")) as {
    on: Record<string, { types?: string[] }>;
    jobs: Record<string, { needs?: string[]; uses?: string }>;
  };
  const job = workflow.jobs.container;
  const rehearsalSteps = job.steps.filter(
    (step) => step.run?.includes("scripts/upgrade-rehearsal.sh") || step.run?.includes("--tags")
  );
  // A called workflow sees its caller's event, so the Release gate is "release".
  const runsFor = (condition: string | undefined, event: string) =>
    (condition ?? "")
      .split("||")
      .map((part) => part.trim())
      .includes(`github.event_name == '${event}'`);

  it("scopes the rehearsal and QEMU checks to manual and Release runs", () => {
    expect(rehearsalSteps).toHaveLength(2);
    const emulationSteps = job.steps.filter(
      (step) =>
        step.uses?.startsWith("docker/setup-qemu-action@") ||
        step.run?.includes("docker run --rm --network none --platform")
    );
    expect(emulationSteps).toHaveLength(2);
    for (const step of [...rehearsalSteps, ...emulationSteps]) {
      expect(step.if?.split("||")).toHaveLength(2);
      expect(runsFor(step.if, "workflow_dispatch")).toBe(true);
      expect(runsFor(step.if, "release")).toBe(true);
      expect(runsFor(step.if, "pull_request")).toBe(false);
      expect(runsFor(step.if, "push")).toBe(false);
    }
    expect(release.on.release.types).toEqual(["published"]);
    expect(release.jobs["validate-container"].uses).toBe("./.github/workflows/container-qc.yml");
    expect(release.jobs.docker.needs).toContain("validate-container");
    expect(Object.keys(workflow.on).sort()).toEqual([
      "pull_request",
      "workflow_call",
      "workflow_dispatch",
    ]);
    expect(workflow.on.pull_request).toEqual({ branches: ["main"] });
  });

  it("keeps builds native with shallow checkout and the existing time limits", () => {
    expect(job.name).toBe("Container (${{ matrix.arch }})");
    expect(job.needs).toBe("plan");
    expect(job.if).toContain("needs.plan.outputs.build == 'true'");
    expect(job.strategy?.matrix.arch).toContain("fromJSON(needs.plan.outputs.architectures)");
    const checkout = job.steps.find((step) => step.uses?.startsWith("actions/checkout@"));
    expect(checkout?.with).toEqual({ "persist-credentials": false });
    expect(String(job["timeout-minutes"])).toMatch(/&& 60 \|\| 35 }}$/);
    expect(String(job["timeout-minutes"])).toContain(rehearsalSteps[1].if);
  });

  it.each(["workflow_dispatch", "release"])("selects both architectures for %s", (event) => {
    const fixture = mkdtempSync(join(tmpdir(), "rsvp-container-manual-"));
    try {
      const output = join(fixture, "output");
      const select = workflow.jobs.plan.steps.find((step) => step.id === "select");
      expect(select?.run).toBeDefined();
      const result = spawnSync("bash", ["-ec", select!.run!], {
        encoding: "utf8",
        env: { ...process.env, GITHUB_EVENT_NAME: event, GITHUB_OUTPUT: output },
      });
      expect(result.status, result.stderr).toBe(0);
      expect(readFileSync(output, "utf8").trim().split("\n")).toEqual([
        "build=true",
        'architectures=["amd64","arm64"]',
      ]);
    } finally {
      rmSync(fixture, { recursive: true, force: true });
    }
  });

  it.each([
    ["success", "false", "skipped", 0],
    ["success", "true", "success", 0],
    ["success", "true", "failure", 1],
    ["success", "true", "cancelled", 1],
    ["success", "true", "skipped", 1],
    ["failure", "", "skipped", 1],
    ["cancelled", "", "skipped", 1],
    ["success", "", "skipped", 1],
  ])(
    "reports the required summary for plan=%s, build=%s, container=%s",
    (plan, build, container, status) => {
      const summary = workflow.jobs.summary;
      expect(summary.name).toBe("Container QC");
      expect(summary.needs).toEqual(["plan", "container"]);
      expect(summary.if).toContain("always()");
      const result = spawnSync("bash", ["-ec", summary.steps[0].run!], {
        encoding: "utf8",
        env: { ...process.env, PLAN: plan, BUILD: build, CONTAINER: container },
      });
      expect(result.status, result.stderr).toBe(status);
    }
  );

  it("fetches tags, then rehearses the built image, without registry login", () => {
    const [fetch, rehearsal] = rehearsalSteps;
    const steps = job.steps;
    expect(steps.indexOf(fetch)).toBeGreaterThan(
      steps.findIndex((step) => step.name === "Build candidate image")
    );
    expect(steps.indexOf(rehearsal)).toBe(steps.indexOf(fetch) + 1);
    expect(fetch.run).toContain("--unshallow --tags origin");
    expect(rehearsal.run).toContain("--to-image rsvp-container-qc:local");
    expect(rehearsal["timeout-minutes"]).toBeGreaterThan(0);
    expect(workflow.permissions).toEqual({ contents: "read" });
    expect(steps.some((step) => step.uses?.startsWith("docker/login-action"))).toBe(false);
  });
});

describe("#949 Container QC PR path selection", () => {
  const selector = readFileSync("scripts/container-qc-plan.sh", "utf8");

  it.each<{ paths: string[]; rename?: string; architectures: string[] }>([
    {
      paths: ["docs/guide.md", "tests/a.ts", "README.md"],
      architectures: [],
    },
    {
      paths: ["app/event.tsx", "scripts/preflight.sh"],
      architectures: ["amd64"],
    },
    {
      paths: ["scripts/check-v3-readiness.cjs"],
      architectures: ["amd64", "arm64"],
    },
    {
      paths: ["lib/delivery-policy.cjs"],
      architectures: ["amd64", "arm64"],
    },
    { paths: ["docs/guide.md", "Dockerfile", "src/event.ts"], architectures: ["amd64", "arm64"] },
    { paths: ["package-lock.json"], architectures: ["amd64", "arm64"] },
    { paths: ["prisma/migrations/new/migration.sql"], architectures: ["amd64", "arm64"] },
    { paths: ["scripts/docker-entrypoint.sh"], architectures: ["amd64", "arm64"] },
    { paths: ["docker-compose.release.yml"], architectures: ["amd64", "arm64"] },
    { paths: ["app/new\nline.ts"], architectures: ["amd64"] },
    { paths: [], rename: "docs/Dockerfile-example", architectures: ["amd64", "arm64"] },
  ])(
    "builds $architectures for paths $paths and rename $rename",
    ({ paths, rename, architectures }) => {
      const fixture = mkdtempSync(join(tmpdir(), "rsvp-container-paths-"));
      const git = (...args: string[]) => {
        const result = spawnSync("git", args, { cwd: fixture, encoding: "utf8" });
        expect(result.status, result.stderr).toBe(0);
      };
      try {
        git("init", "-qb", "main");
        git("config", "user.email", "qc@example.invalid");
        git("config", "user.name", "Container QC");
        writeFileSync(join(fixture, "Dockerfile"), "FROM scratch\n");
        git("add", "Dockerfile");
        git("commit", "-qm", "initial tree");
        const execute = () =>
          spawnSync("bash", ["-c", selector], { cwd: fixture, encoding: "utf8" });
        expect(execute().status).not.toBe(0);

        git("switch", "-qc", "pr");
        for (const path of paths) {
          const file = join(fixture, path);
          mkdirSync(dirname(file), { recursive: true });
          writeFileSync(file, "PR change\n");
        }
        if (rename) {
          mkdirSync(dirname(join(fixture, rename)), { recursive: true });
          git("mv", "Dockerfile", rename);
        }
        if (paths.length) git("add", "--", ...paths);
        git("commit", "-qm", "pull request");
        git("switch", "-q", "main");
        writeFileSync(join(fixture, "package.json"), "{}\n");
        git("add", "package.json");
        git("commit", "-qm", "unrelated base change");
        git("merge", "--no-ff", "-qm", "test merge", "pr");

        const result = execute();
        expect(result.status, result.stderr).toBe(0);
        expect(result.stdout.trim().split("\n")).toEqual([
          `build=${architectures.length > 0}`,
          `architectures=${JSON.stringify(architectures)}`,
        ]);
      } finally {
        rmSync(fixture, { recursive: true, force: true });
      }
    }
  );
});

describe("rehearsal summary", () => {
  const pass = { ok: true, blocking: true };
  const fail = { ok: false, blocking: true };
  const reported = { ok: false, blocking: false };
  it.each([
    [[pass, pass, reported], true, true, "All 2 blocking checks passed."],
    [[], false, false, "stopped early"],
    [[], true, false, "stopped early"],
    [[pass, pass], false, false, "stopped early"],
    [[pass, fail], true, false, "1 blocking check(s) failed"],
    [[pass, fail], false, false, "stopped early"],
  ])("%j, complete=%s", (results, complete, ok, text) => {
    const summary = lib.reportSummary(results, complete);
    expect(summary.ok).toBe(ok);
    expect(summary.text).toContain(text);
    if (!ok) expect(summary.text).not.toContain("All ");
  });
  it("calls the run complete only after the last step", () => {
    const script = readFileSync("scripts/upgrade-rehearsal.sh", "utf8");
    expect(script.trimEnd().endsWith("\nprint_report --complete")).toBe(true);
    expect(script).toMatch(/cleanup\(\) \{[^}]*print_report \|\| true/);
  });
});
