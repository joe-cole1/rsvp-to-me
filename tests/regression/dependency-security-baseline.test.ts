// September 2026 dependency backlog: npm audit stopped CI before application
// tests, and the override-cleanup proposal reintroduced unsupported transitive
// versions. Guard the installed dependency tree and exercise Prisma's real
// config loader with the patched deepmerge-ts dependency.
// October 2026: independent Next.js/ESLint updates broke the exact-patch guard.
// Keep a security floor while allowing coordinated future patches; also check
// the lockfile so a manifest-only update cannot leave the old toolchain installed.
// The consolidated October batch includes Next's 16.4.1 security fixes and
// Nodemailer's 10.1.2 hardening. Vitest 5.0.5 preserves Vite's default file-deny
// rules; its coverage provider requires the exact same runner patch.
// PR #775 (01a19bc3): exact worker pins rejected newer compatible patched
// lockfile versions. Enforce stable minimums and exercise both the original
// baseline and the PR's upgrades so the guard remains a real regression check.
// #983 (v2.2.0 QC, b6894a79): the full audits found dev-only ws
// (GHSA-37g9-w4hg-h9qr), Engine.IO (GHSA-v775-f652-7rv6, GHSA-c8pq-854x-25q2)
// and minimatch 11 (GHSA-3924-r96c-gp9w) in the app tree, and ws pinned by
// miniflare under wrangler in the Worker. Floors and affected bands follow
// those advisories; other ws and minimatch majors stay allowed.

// #779/#603 (01a19ceb): tsx exact pins rejected compatible security patches;
// upstream now supplies patched deepmerge-ts without overrides. Joi 18.3.1
// closes GHSA-4528-x5fx-h6hg in the development wait-on dependency tree.
// November 2026 (d4ae35f3): literal manifest-range equality and requiring old
// transitive packages to remain installed rejected otherwise valid upgrades.
// npm ci validates declarations; this guard checks safe, compatible resolutions.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import {
  assertDependencyFloor,
  assertResolvedFloor,
  assertResolvedOutsideRange,
  atLeast,
  outsideAffectedRange,
  resolutions,
  type LockedPackages,
} from "@/tests/helpers/dependency-versions";

const ROOT = join(__dirname, "..", "..");
type Lock = { packages: Record<string, { version?: string; dev?: boolean }> };
const lock = JSON.parse(readFileSync(join(ROOT, "package-lock.json"), "utf8")) as Lock;
const workerLock = JSON.parse(
  readFileSync(join(ROOT, "worker", "package-lock.json"), "utf8")
) as Lock;
const manifest = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as {
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  overrides?: Record<string, unknown>;
};

const workerManifest = JSON.parse(
  readFileSync(join(ROOT, "worker/package.json"), "utf8")
) as typeof manifest;

function assertSynchronizedGroup(
  names: readonly string[],
  declared: Record<string, string>,
  packages: Lock["packages"]
): void {
  const version = packages[`node_modules/${names[0]}`]?.version;
  expect(version).toMatch(/^\d+\.\d+\.\d+$/);
  for (const name of names) {
    expect(declared[name], `${name} must be declared`).toBeTruthy();
    expect(packages[`node_modules/${name}`], `${name} is required`).toBeDefined();
    expect(packages[`node_modules/${name}`]?.version, name).toBe(version);
  }
}

function assertRuntimeTsx(entry: Lock["packages"][string] | undefined): void {
  expect(
    atLeast(entry?.version ?? "", "4.23.15"),
    `tsx: expected stable runtime version at least 4.23.15; received ${entry?.version ?? "<missing>"}`
  ).toBe(true);
  expect(entry?.dev, "tsx: production database seeding requires a runtime dependency").not.toBe(
    true
  );
}

function assertNoDeepmergeOverride(overrides: Record<string, unknown> = {}): void {
  for (const [name, value] of Object.entries(overrides)) {
    expect(name, "deepmerge-ts must use native upstream dependencies").not.toMatch(
      /^deepmerge-ts(?:@|$)/
    );
    if (value && typeof value === "object") {
      assertNoDeepmergeOverride(value as Record<string, unknown>);
    }
  }
}

function assertNoBraceExpansionOverride(overrides: Record<string, unknown> = {}): void {
  for (const [name, value] of Object.entries(overrides)) {
    expect(name, "brace-expansion must use native upstream dependencies (#546)").not.toMatch(
      /^(?:brace-expansion|minimatch@3\b)(?:@|$)/
    );
    if (typeof value === "string") {
      expect(value, "vendored brace-expansion shim must not be referenced (#546)").not.toContain(
        "vendor/brace-expansion-compat"
      );
    } else if (value && typeof value === "object") {
      assertNoBraceExpansionOverride(value as Record<string, unknown>);
    }
  }
}

// Legacy minimatch 3 plugins resolve patched 1.x (>= 1.1.21) while modern
// minimatch 11 resolves 5.x (>= 5.0.12). 3.x and 4.x remain flagged by
// GHSA-3jxr-9vmj-r5cp.
function isSafeBraceExpansionVersion(version: string): boolean {
  if (!atLeast(version, "0.0.0")) return false;
  if (!atLeast(version, "2.0.0")) return atLeast(version, "1.1.21");
  if (!atLeast(version, "3.0.0")) return atLeast(version, "2.1.7");
  return atLeast(version, "5.0.12");
}

function assertSafeBraceExpansion(packages: LockedPackages): void {
  for (const [path, entry] of resolutions(packages, "brace-expansion")) {
    expect(
      isSafeBraceExpansionVersion(entry.version ?? ""),
      `${path}: expected patched brace-expansion (>=1.1.21 <2, >=2.1.7 <3, or >=5.0.12); received ${entry.version ?? "<missing>"}`
    ).toBe(true);
  }
}

const workerDependencyFloors = [
  // 4.171.0 is the first wrangler whose miniflare resolves patched ws (#983).
  { name: "wrangler", minimum: "4.171.0", upgraded: "4.180.0", below: "4.170.0" },
  { name: "undici", minimum: "7.29.1", upgraded: "7.30.1", below: "7.29.0" },
  {
    name: "@cloudflare/workers-types",
    minimum: "5.20261003.1",
    upgraded: "5.20261028.1",
    below: "5.20261003.0",
  },
] as const;

type WorkerDependency = (typeof workerDependencyFloors)[number]["name"];

function assertWorkerDependencyFloor(
  dependency: WorkerDependency,
  actual: string | undefined
): void {
  const requirement = workerDependencyFloors.find(({ name }) => name === dependency);
  if (!requirement) throw new Error(`Unknown worker dependency: ${dependency}`);

  expect(
    atLeast(actual ?? "", requirement.minimum),
    `${dependency}: expected stable version at least ${requirement.minimum}; received ${actual ?? "<missing>"}`
  ).toBe(true);
}

const invalidWorkerVersions = workerDependencyFloors.flatMap(({ name, minimum }) => [
  { name, label: "missing", actual: undefined },
  { name, label: "malformed", actual: "not-a-version" },
  { name, label: "prerelease", actual: `${minimum}-rc.1` },
]);

describe("Dependency security baseline", () => {
  it.each([
    ["next", "16.4.1"],
    ["source-map-js", "1.2.2"],
    ["axios", "1.20.0"],
    ["engine.io", "6.6.13"],
    ["undici", "8.10.2"],
    ["wait-on", "9.4.0"],
    ["deepmerge-ts", "8.0.0"],
    ["fast-uri", "3.1.7"],
    ["mysql2", "3.24.4"],
    ["nanoid", "3.3.18"],
    ["nodemailer", "10.1.2"],
    ["js-yaml", "4.3.2"],
    ["joi", "18.3.1"],
    ["vitest", "5.0.5"],
    ["@vitest/coverage-v8", "5.0.5"],
    ["@vitest/mocker", "5.0.5"],
  ])("keeps every %s resolution at or above %s", (name, minimum) => {
    const required = !!(manifest.dependencies?.[name] || manifest.devDependencies?.[name]);
    assertResolvedFloor(lock.packages, name, minimum, required);
  });

  it("keeps the Cloudflare worker toolchain at the remediated dependency floor", () => {
    for (const { name, minimum } of workerDependencyFloors) {
      const required = !!(
        workerManifest.dependencies?.[name] || workerManifest.devDependencies?.[name]
      );
      assertResolvedFloor(workerLock.packages, name, minimum, required);
    }
  });

  it.each(workerDependencyFloors)(
    "accepts the original $name worker dependency baseline",
    ({ name, minimum }) => {
      expect(() => assertWorkerDependencyFloor(name, minimum)).not.toThrow();
    }
  );

  it.each(workerDependencyFloors)(
    "accepts a newer compatible $name worker dependency",
    ({ name, upgraded }) => {
      expect(() => assertWorkerDependencyFloor(name, upgraded)).not.toThrow();
    }
  );

  it.each(workerDependencyFloors)(
    "rejects the $name worker dependency below its security floor",
    ({ name, below }) => {
      expect(() => assertWorkerDependencyFloor(name, below)).toThrow();
    }
  );

  it.each(invalidWorkerVersions)(
    "rejects $label $name worker dependency versions",
    ({ name, actual }) => {
      expect(() => assertWorkerDependencyFloor(name, actual)).toThrow();
    }
  );

  it("reports the worker dependency and actual version when a floor fails", () => {
    expect(() => assertWorkerDependencyFloor("wrangler", "4.170.0")).toThrow(
      "wrangler: expected stable version at least 4.171.0; received 4.170.0"
    );
  });

  it("keeps Next.js and eslint-config-next on the same exact patch", () => {
    const nextVersion = lock.packages["node_modules/next"]?.version ?? "";
    expect(nextVersion).toMatch(/^\d+\.\d+\.\d+$/);
    expect(atLeast(nextVersion, "16.4.1")).toBe(true);
    expect(manifest.dependencies?.next).toBeTruthy();
    expect(manifest.devDependencies?.["eslint-config-next"]).toBeTruthy();

    for (const name of ["next", "eslint-config-next"]) {
      expect(lock.packages[`node_modules/${name}`]?.version, name).toBe(nextVersion);
    }

    const toolchain = Object.entries(lock.packages).filter(
      ([path]) =>
        path === "node_modules/@next/env" ||
        path === "node_modules/@next/eslint-plugin-next" ||
        path.startsWith("node_modules/@next/swc-")
    );
    for (const [path, entry] of toolchain) {
      expect(entry.version, path).toBe(nextVersion);
    }
  });

  it.each([
    ["React", ["react", "react-dom"]],
    ["Prisma", ["prisma", "@prisma/client", "@prisma/adapter-pg"]],
    ["Vitest", ["vitest", "@vitest/coverage-v8"]],
  ])("keeps the %s package group's resolved versions synchronized", (_, names) => {
    assertSynchronizedGroup(
      names,
      { ...manifest.dependencies, ...manifest.devDependencies },
      lock.packages
    );
  });

  it.each(["5.0.5", "5.1.0", "5.2.0"])("accepts coordinated Vitest %s upgrades", (version) => {
    const names = ["vitest", "@vitest/coverage-v8"];
    expect(() =>
      assertSynchronizedGroup(
        names,
        Object.fromEntries(names.map((name) => [name, `^${version}`])),
        Object.fromEntries(names.map((name) => [`node_modules/${name}`, { version }]))
      )
    ).not.toThrow();
  });

  it("accepts overlapping manifest ranges when installed Vitest versions match", () => {
    expect(() =>
      assertSynchronizedGroup(
        ["vitest", "@vitest/coverage-v8"],
        { vitest: "^5.0.5", "@vitest/coverage-v8": "^5.1.0" },
        {
          "node_modules/vitest": { version: "5.1.0" },
          "node_modules/@vitest/coverage-v8": { version: "5.1.0" },
        }
      )
    ).not.toThrow();
  });

  it("rejects mismatched Vitest resolutions even when declared ranges match", () => {
    expect(() =>
      assertSynchronizedGroup(
        ["vitest", "@vitest/coverage-v8"],
        { vitest: "^5.0.5", "@vitest/coverage-v8": "^5.0.5" },
        {
          "node_modules/vitest": { version: "5.0.5" },
          "node_modules/@vitest/coverage-v8": { version: "5.1.0" },
        }
      )
    ).toThrow("@vitest/coverage-v8");
  });

  it("allows an isolated tool to carry its own dependency version", () => {
    expect(() =>
      assertSynchronizedGroup(
        ["react", "react-dom"],
        { react: "^19.3.0", "react-dom": "^19.3.0" },
        {
          "node_modules/react": { version: "19.3.1" },
          "node_modules/react-dom": { version: "19.3.1" },
          "node_modules/tool/node_modules/react": { version: "20.0.0" },
        }
      )
    ).not.toThrow();
  });

  it("uses Nodemailer's bundled declarations instead of the legacy DefinitelyTyped package", () => {
    expect(manifest.dependencies?.["@types/nodemailer"]).toBeUndefined();
    expect(manifest.devDependencies?.["@types/nodemailer"]).toBeUndefined();
  });

  it("keeps tsx in the runtime dependency tree for production database seeding", () => {
    assertRuntimeTsx(lock.packages["node_modules/tsx"]);
  });

  it.each(["4.23.15", "4.24.0"])("accepts stable runtime tsx %s", (version) => {
    expect(() => assertRuntimeTsx({ version })).not.toThrow();
  });

  it.each([
    { label: "below floor", entry: { version: "4.23.14" } },
    { label: "missing entry", entry: undefined },
    { label: "missing version", entry: {} },
    { label: "malformed", entry: { version: "not-a-version" } },
    { label: "prerelease", entry: { version: "4.24.0-rc.1" } },
    { label: "dev-only", entry: { version: "4.23.15", dev: true } },
  ])("rejects $label tsx runtime resolutions", ({ entry }) => {
    expect(() => assertRuntimeTsx(entry)).toThrow(/tsx:/);
  });

  it("rejects Joi below the GHSA-4528-x5fx-h6hg patched floor", () => {
    expect(() => assertDependencyFloor("node_modules/joi", "18.2.9", "18.3.1")).toThrow(
      "node_modules/joi: expected stable version at least 18.3.1; received 18.2.9"
    );
    expect(() => assertDependencyFloor("node_modules/joi", "18.3.1", "18.3.1")).not.toThrow();
  });

  it("uses native deepmerge-ts dependencies without global or scoped overrides", () => {
    assertNoDeepmergeOverride(manifest.overrides);
  });

  it.each([
    { "deepmerge-ts": "8.0.2" },
    { "@prisma/config": { "deepmerge-ts": "8.0.2" } },
    { "@prisma/config": { "deepmerge-ts@^8.0.0": "8.0.2" } },
  ])("rejects reintroduced deepmerge-ts overrides: %j", (overrides) => {
    expect(() => assertNoDeepmergeOverride(overrides)).toThrow();
  });

  it("keeps every brace-expansion resolution on a patched release line", () => {
    assertSafeBraceExpansion(lock.packages);
  });

  it.each(["1.1.21", "1.1.22", "1.2.0", "2.1.7", "2.1.8", "5.0.12", "5.1.0", "6.0.0"])(
    "accepts patched brace-expansion %s",
    (version) => {
      expect(() =>
        assertSafeBraceExpansion({ "node_modules/brace-expansion": { version } })
      ).not.toThrow();
    }
  );

  it.each([
    "1.1.16",
    "1.1.20",
    "2.1.6",
    "3.0.10",
    "4.0.1",
    "5.0.11",
    "1.1.22-rc.1",
    "5.1.0-beta.1",
    "",
    "not-a-version",
  ])("rejects vulnerable or unreviewable brace-expansion %j", (version) => {
    expect(() =>
      assertSafeBraceExpansion({
        "node_modules/eslint-config-next/node_modules/brace-expansion": { version },
      })
    ).toThrow();
  });

  it("allows upstream to drop brace-expansion altogether", () => {
    expect(() => assertSafeBraceExpansion({})).not.toThrow();
  });

  it("uses native brace-expansion dependencies without overrides or vendored shims", () => {
    assertNoBraceExpansionOverride(manifest.overrides);
  });

  it.each([
    { "brace-expansion": "5.0.12" },
    { "minimatch@3.1.5": { "brace-expansion": "file:./vendor/brace-expansion-compat" } },
    { "eslint-plugin-import": { "brace-expansion": "1.1.22" } },
  ])("rejects reintroduced brace-expansion overrides: %j", (overrides) => {
    expect(() => assertNoBraceExpansionOverride(overrides)).toThrow();
  });

  // #983: advisory bands, checked in the app and the Worker lockfiles.
  const advisoryBands = [
    { name: "ws", introduced: "8.0.0", fixed: "8.23.0" },
    { name: "minimatch", introduced: "11.0.6", fixed: "11.0.10" },
  ] as const;

  it.each(advisoryBands)(
    "keeps every $name resolution outside its advisory band",
    ({ name, introduced, fixed }) => {
      assertResolvedOutsideRange(lock.packages, name, introduced, fixed);
      assertResolvedOutsideRange(workerLock.packages, name, introduced, fixed);
    }
  );

  it.each([
    ["ws", "7.5.10", true],
    ["ws", "8.22.2", false],
    ["ws", "8.23.0", true],
    ["ws", "8.30.1", true],
    ["minimatch", "3.1.5", true],
    ["minimatch", "11.0.9", false],
    ["minimatch", "11.0.10", true],
    ["minimatch", "12.0.0", true],
  ] as const)("judges %s %s outside the advisory band: %s", (name, version, outside) => {
    const band = advisoryBands.find((entry) => entry.name === name)!;
    expect(outsideAffectedRange(version, band.introduced, band.fixed)).toBe(outside);
  });

  it.each([
    ["6.6.12", false],
    ["6.6.13", true],
    ["6.7.0", true],
  ] as const)("judges engine.io %s against the GHSA-c8pq floor: %s", (version, passes) => {
    expect(atLeast(version, "6.6.13")).toBe(passes);
  });

  it("allows upstream to drop ws and minimatch altogether", () => {
    for (const { name, introduced, fixed } of advisoryBands) {
      expect(() => assertResolvedOutsideRange({}, name, introduced, fixed)).not.toThrow();
    }
  });

  it("excludes html-to-text 10.0.0 while allowing the unaffected 9.x renderer", () => {
    for (const [path, entry] of Object.entries(lock.packages)) {
      if (path === "node_modules/html-to-text" || path.endsWith("/node_modules/html-to-text")) {
        expect(entry.version, path).not.toBe("10.0.0");
      }
    }
  });

  it("loads and validates the actual schema/config through Prisma's public CLI", () => {
    const result = spawnSync(
      join(ROOT, "node_modules/.bin/prisma"),
      ["validate", "--config", "prisma.config.ts"],
      {
        cwd: ROOT,
        encoding: "utf8",
        env: process.env,
        timeout: 25_000,
      }
    );
    expect(result.error).toBeUndefined();
    expect(result.status, result.stdout + result.stderr).toBe(0);
  });
});
