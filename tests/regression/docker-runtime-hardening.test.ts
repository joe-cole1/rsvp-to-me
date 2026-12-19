// Docker runtime hardening — the production image ran as UID 0, used floating
// base tags, shipped an unused download client, persisted build-only connection
// placeholders, and deployed the same Prisma migration twice on every start.
//
// Root cause (found 2026-07): the Dockerfile had grown around deployment
// convenience without a regression guard for image identity, least privilege,
// build-context exclusions, or the startup command.
//
// #978 (v2.2.0 QC, 2026-12): Trivy found the same 35 high/critical CVE IDs in
// both published v2.2.0 digests. Six were in Alpine packages fixed after the
// pinned base image; the rest were in the base image's globally bundled npm,
// which the runtime kept only because migrate-db.js ran `npx prisma`. The app's
// npm audit cannot see packages outside its lockfile. The runner now upgrades
// Alpine packages, removes every bundled package manager and calls the app's
// own tools directly; container-smoke.sh checks the same in the built image.

import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { join } from "path";
import { atLeast } from "@/tests/helpers/dependency-versions";

const REPO_ROOT = join(__dirname, "..", "..");
const dockerfile = readFileSync(join(REPO_ROOT, "Dockerfile"), "utf8");
const dockerignore = readFileSync(join(REPO_ROOT, ".dockerignore"), "utf8");
const entrypoint = readFileSync(join(REPO_ROOT, "scripts", "docker-entrypoint.sh"), "utf8");
const runner = dockerfile.split(/FROM\s+\$\{NODE_IMAGE\}\s+AS\s+runner/)[1] ?? "";
const selectedNode = readFileSync(join(REPO_ROOT, ".nvmrc"), "utf8").trim();

// The contract is a reproducible image on the supported runtime, rather than
// the Node/Alpine patch selected when this regression test was first written.
function assertPinnedNodeImage(image: string, minimum: string) {
  const match = /^node:(\d+\.\d+\.\d+)-alpine\d+\.\d+(?:\.\d+)?@sha256:[a-f0-9]{64}$/.exec(image);
  expect(match, "Node image must have an exact version, Alpine tag and digest").not.toBeNull();
  if (!match) return;
  expect(match[1].split(".")[0], "Node image must use the supported runtime major").toBe(
    minimum.split(".")[0]
  );
  expect(atLeast(match[1], minimum), "Node image must meet the selected runtime minimum").toBe(
    true
  );
}

const [selectedMajor, selectedMinor, selectedPatch] = selectedNode.split(".").map(Number);
const olderSameMajorTag =
  selectedPatch > 0
    ? `${selectedMajor}.${selectedMinor}.${selectedPatch - 1}`
    : selectedMinor > 0
      ? `${selectedMajor}.${selectedMinor - 1}.0`
      : null;

describe("Docker production image hardening", () => {
  it("pins every build stage to one exact multi-architecture Node image", () => {
    assertPinnedNodeImage(dockerfile.match(/^ARG NODE_IMAGE=(\S+)$/m)?.[1] ?? "", selectedNode);
    expect(dockerfile.match(/^FROM \$\{NODE_IMAGE\} AS [\w-]+$/gm)).toHaveLength(4);
    expect(dockerfile).not.toMatch(/^FROM\s+node:[^@\s]+\s/m);
  });

  it.each([
    `${selectedNode}-alpine3.24`,
    `${selectedMajor}.${selectedMinor}.${selectedPatch + 1}-alpine3.24`,
    `${selectedMajor}.${selectedMinor + 1}.0-alpine3.25`,
    `${selectedMajor}.99.1-alpine4.0`,
  ])("accepts supported pinned image updates: %s", (tag) => {
    expect(() =>
      assertPinnedNodeImage(`node:${tag}@sha256:${"a".repeat(64)}`, selectedNode)
    ).not.toThrow();
  });

  it.each([
    `node:${selectedMajor}-alpine`,
    `node:${selectedNode}-alpine3.24`,
    ...(olderSameMajorTag ? [`node:${olderSameMajorTag}-alpine3.24@sha256:${"a".repeat(64)}`] : []),
    `node:${selectedMajor - 2}.0.0-alpine3.24@sha256:${"a".repeat(64)}`,
    `node:${selectedMajor + 2}.0.0-alpine3.24@sha256:${"a".repeat(64)}`,
  ])("rejects unpinned or unsupported runtimes: %s", (image) => {
    expect(() => assertPinnedNodeImage(image, selectedNode)).toThrow();
  });

  it("rejects an image patch below the required minimum", () => {
    expect(() =>
      assertPinnedNodeImage(
        `node:${selectedMajor}.0.0-alpine3.24@sha256:${"a".repeat(64)}`,
        `${selectedMajor}.0.1`
      )
    ).toThrow();
  });

  it("drops the final application to the fixed non-root account", () => {
    expect(runner).toMatch(/addgroup --system --gid 10001 nodejs/);
    expect(runner).toMatch(/adduser --system --uid 10001 --ingroup nodejs nextjs/);
    expect(runner).toMatch(/^USER 0:0$/m);
    expect(runner).toMatch(/^ENTRYPOINT \["\/app\/scripts\/docker-entrypoint\.sh"\]$/m);
    expect(entrypoint).toMatch(/exec su-exec "\$app_user:\$app_group" "\$@"/);
    expect(runner).toMatch(
      /CMD \["su-exec", "nextjs:nodejs", "node", "-e", "fetch\('http:\/\/127\.0\.0\.1:3000\/api\/health'/
    );
  });

  it("keeps required backup tooling but removes the unused download client", () => {
    const apkInstruction = runner.match(/apk add --no-cache[^\n]*/)?.[0] ?? "";
    expect(apkInstruction).toContain("postgresql-client");
    expect(apkInstruction).toContain("su-exec");
    expect(apkInstruction).not.toMatch(/\bcurl\b/);
  });

  it("scopes build placeholders to the build instruction", () => {
    expect(dockerfile).not.toMatch(/^ENV (DATABASE_URL|REDIS_URL)=/m);
    expect(dockerfile).not.toContain("REDIS_URL");
    expect(dockerfile).toMatch(/RUN DATABASE_URL=postgresql:\/\/build-placeholder/);
  });

  it("ships Next.js standalone output with a pruned tools tree instead of build dependencies", () => {
    expect(dockerfile).toContain("FROM ${NODE_IMAGE} AS prod-deps");
    expect(dockerfile).toContain("npm ci --omit=dev");
    expect(dockerfile).toContain("node scripts/prune-runtime-tools.cjs");
    expect(runner).toContain("COPY --from=prod-deps /app/node_modules ./node_modules");
    expect(runner).toContain("COPY --from=builder /app/.next/standalone ./");
    expect(runner).toContain("COPY --from=builder /app/.next/static ./.next/static");
    expect(runner).not.toContain("COPY --from=builder /app/node_modules ./node_modules");
    expect(runner).not.toMatch(/COPY\s+--from=builder\s+\/app\/\.next\s+\.\/\.next/);
    expect(runner).not.toContain(".next/cache ./");
    expect(runner).toMatch(/^ENV HOSTNAME=0\.0\.0\.0$/m);
  });

  it("deploys migrations once and execs the standalone server", () => {
    const command = runner.match(/^CMD \[.*$/m)?.[0] ?? "";
    expect(command).toContain("node scripts/migrate-db.js");
    expect(command).not.toContain("prisma migrate deploy");
    expect(command).toContain("./node_modules/.bin/tsx scripts/migrate-config-secrets.ts");
    expect(command).toContain("./node_modules/.bin/tsx prisma/seed.ts");
    expect(command).toContain("exec node server.js");
  });

  it("upgrades Alpine packages and ships no package manager (#978)", () => {
    const install = runner.match(/^RUN apk upgrade --no-cache && \\\n(?:.*\\\n)*.*$/m)?.[0] ?? "";
    expect(install, "the runtime package step must start with apk upgrade").not.toBe("");
    for (const path of [
      "/usr/local/lib/node_modules",
      "/usr/local/bin/npm",
      "/usr/local/bin/npx",
      "/usr/local/bin/corepack",
      "/usr/local/bin/yarn",
      "/usr/local/bin/yarnpkg",
      "/opt/yarn-v*",
    ]) {
      expect(install.split(/\s+/), `${path} must be removed`).toContain(path);
    }
    const command = runner.match(/^CMD \[.*$/m)?.[0] ?? "";
    expect(command).not.toMatch(/\b(npm|npx|corepack|yarn)\b/);
  });

  // issue-1000-migrate-db.test.ts executes the runner against a local CLI
  // with a decoy on PATH to verify the executable and arguments (#978).
  it("avoids npx and keeps app tools last on PATH (#978)", () => {
    const migrate = readFileSync(join(REPO_ROOT, "scripts", "migrate-db.js"), "utf8");
    expect(migrate).not.toMatch(/["'`]npx\b/);
    const toolDir = "/app/node_modules/.bin";
    const imagePath = runner.match(/^ENV PATH=(\S+)$/m)?.[1] ?? "";
    const entrypointPath = entrypoint.match(/^PATH=(\S+)$/m)?.[1] ?? "";
    for (const path of [imagePath, entrypointPath]) {
      const entries = path.split(":");
      expect(entries.at(-1), "app tools must not shadow system commands").toBe(toolDir);
      expect(entries).toContain("/usr/local/bin");
      expect(entries).toContain("/bin");
    }
  });

  it("excludes local secrets, generated output, and persistent data from builds", () => {
    for (const path of [
      ".env*",
      ".next*",
      "node_modules",
      "data/",
      "pg_data/",
      "redis_data/",
      "coverage/",
      "playwright-report/",
    ]) {
      expect(dockerignore.split("\n"), `.dockerignore must contain ${path}`).toContain(path);
    }
  });
});

// Docker vendored dependency context — production image builds failed at
// `npm ci` with repeated "Missing: brace-expansion@ from lock file" errors.
//
// Root cause (found 2026-07): a temporary file-based override and install-links
// npm setting were added without copying those inputs into the Docker
// dependency stages before `npm ci`. Even after #546 removed that shim, keep
// verifying that every local `file:` dependency or `.npmrc` needed by
// `package.json` is copied into both Docker install stages and that stale
// references to deleted files cannot linger in `Dockerfile`.

const manifest = JSON.parse(readFileSync(join(REPO_ROOT, "package.json"), "utf8")) as {
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  overrides?: Record<string, unknown>;
};

function collectFileDeps(value: unknown, out: string[] = []): string[] {
  if (typeof value === "string") {
    if (value.startsWith("file:")) {
      out.push(value.slice("file:".length).replace(/^\.\//, ""));
    }
    return out;
  }
  if (value && typeof value === "object") {
    for (const child of Object.values(value as Record<string, unknown>)) {
      collectFileDeps(child, out);
    }
  }
  return out;
}

function extractStage(name: string): string {
  const match = dockerfile.match(
    new RegExp(`FROM\\s+\\$\\{NODE_IMAGE\\}\\s+AS\\s+${name}[\\s\\S]*?(?=\\nFROM\\s+|$)`)
  );
  if (!match) throw new Error(`Missing Dockerfile stage: ${name}`);
  return match[0];
}

function extractCopySourcesBeforeNpmCi(stage: string): string[] {
  const npmCiIndex = stage.indexOf("RUN npm");
  expect(npmCiIndex).toBeGreaterThan(-1);
  const preamble = stage.slice(0, npmCiIndex);
  const sources: string[] = [];
  for (const line of preamble.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("COPY ")) continue;
    const tokens = trimmed.slice("COPY ".length).trim().split(/\s+/);
    // Drop destination (last token) and any flags like --from=...
    for (const token of tokens.slice(0, -1)) {
      if (!token.startsWith("--")) sources.push(token.replace(/^\.\//, ""));
    }
  }
  return sources;
}

describe("Docker vendored dependency context", () => {
  it("copies every local npm install input before npm ci and keeps no stale vendor COPY lines", () => {
    const fileDeps = [
      ...collectFileDeps(manifest.dependencies),
      ...collectFileDeps(manifest.devDependencies),
      ...collectFileDeps(manifest.overrides),
    ];

    for (const stageName of ["deps", "prod-deps"]) {
      const stage = extractStage(stageName);
      const sources = extractCopySourcesBeforeNpmCi(stage);

      expect(stage).toContain("npm ci");
      expect(sources).toContain("package*.json");

      for (const localDep of fileDeps) {
        expect(sources).toContain(localDep);
      }

      if (fileDeps.length > 0 && existsSync(join(REPO_ROOT, ".npmrc"))) {
        expect(sources).toContain(".npmrc");
      } else {
        expect(sources).not.toContain(".npmrc");
        expect(sources).not.toContain("vendor/brace-expansion-compat");
      }

      for (const source of sources) {
        if (!source.includes("*")) {
          expect(existsSync(join(REPO_ROOT, source)), `${stageName}: missing ${source}`).toBe(true);
        }
      }
    }
  });
});
