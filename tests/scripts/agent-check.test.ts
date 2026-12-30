import { execFileSync, spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const REPO_ROOT = resolve(__dirname, "../..");
const requireScript = createRequire(import.meta.url);
const helper = requireScript(join(REPO_ROOT, "scripts/lib/agent-check-helper.cjs")) as {
  stripAnsi: (text: string) => string;
  planTargets: (
    cwd: string,
    base?: string
  ) => {
    baseRef: string;
    changedFiles: string[];
    diffEmpty: boolean;
    sharedEscalation: boolean;
    e2eEscalation: boolean;
    unitMode: string;
    fallbackReason: string;
    unitTests: string[];
    componentMode: string;
    componentTests: string[];
    shellScripts: string[];
  };
  parseVitest: (file: string) => {
    parsed: boolean;
    total?: number;
    passed?: number;
    failed?: number;
    skipped?: number;
    failures?: Array<{ file: string; line: number | null; name: string; message: string }>;
  };
  parsePlaywright: (file: string) => {
    parsed: boolean;
    total?: number;
    passed?: number;
    failed?: number;
    skipped?: number;
    flaky?: number;
    failures?: Array<{ file: string; line: number | null; name: string; message: string }>;
  };
  formatFailure: (
    step: string,
    exitCode: number | string,
    logFile: string,
    jsonFile?: string,
    kind?: string
  ) => string;
};

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function writeFile(root: string, relPath: string, content: string, mode?: number) {
  const full = join(root, relPath);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content, mode ? { mode } : undefined);
}

function git(cwd: string, args: string[]) {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

function createRepoFixture() {
  const root = makeTempDir("rsvp-agent-check-");
  git(root, ["init", "-b", "main"]);
  git(root, ["config", "user.name", "Test"]);
  git(root, ["config", "user.email", "test@example.test"]);

  writeFile(root, ".nvmrc", `${process.version.replace(/^v/, "")}\n`);
  writeFile(root, "package.json", JSON.stringify({ name: "fixture", scripts: {} }));
  writeFile(root, "lib/slug.ts", "export const slug = () => 'ok';\n");
  writeFile(root, "lib/orphan.ts", "export const orphan = () => 'ok';\n");
  writeFile(root, "components/ui/Button.tsx", "export const Button = () => null;\n");
  writeFile(
    root,
    "tests/lib/slug.test.ts",
    'import { slug } from "@/lib/slug";\nexport default slug;\n'
  );
  writeFile(
    root,
    "tests/components/button.test.tsx",
    'import { Button } from "@/components/ui/Button";\nexport default Button;\n'
  );
  writeFile(root, "tests/e2e/rsvp.e2e.ts", "export {};\n");
  writeFile(root, "tests/integration/api/health.test.ts", "export {};\n");
  mkdirSync(join(root, "scripts/lib"), { recursive: true });
  copyFileSync(join(REPO_ROOT, "scripts/agent-check.sh"), join(root, "scripts/agent-check.sh"));
  copyFileSync(
    join(REPO_ROOT, "scripts/lib/agent-check-helper.cjs"),
    join(root, "scripts/lib/agent-check-helper.cjs")
  );
  writeFile(
    root,
    "scripts/check-format.sh",
    '#!/usr/bin/env bash\necho "format-ran" >> "${FIXTURE_LOG_DIR}/calls.log"\nexit "${FIXTURE_FORMAT_EXIT:-0}"\n',
    0o755
  );

  git(root, ["add", "."]);
  git(root, ["commit", "-m", "initial"]);

  const auxDir = makeTempDir("rsvp-agent-check-aux-");
  const binDir = join(auxDir, "fake-bin");
  const callLogDir = join(auxDir, "call-logs");
  mkdirSync(binDir, { recursive: true });
  mkdirSync(callLogDir, { recursive: true });

  // Stub npm and npx so tests exercise scripts/agent-check.sh end-to-end deterministically.
  writeFile(
    auxDir,
    "fake-bin/npm",
    `#!/usr/bin/env bash
set -euo pipefail
printf 'npm %s\\n' "$*" >> "$FIXTURE_LOG_DIR/calls.log"
printf 'NODE_TEST_CONTEXT=%s\\n' "\${NODE_TEST_CONTEXT:-}" >> "$FIXTURE_LOG_DIR/env.log"
if [ "\${1:-}" = "run" ] && [ "\${2:-}" = "lint" ]; then
  if [ "\${FIXTURE_LINT_SLEEP:-0}" != "0" ]; then
    sleep 60 &
    echo "$!" > "$FIXTURE_LOG_DIR/grandchild.pid"
    wait
  fi
  if [ -n "\${FIXTURE_LINT_MSG:-}" ]; then
    printf '%b\\n' "$FIXTURE_LINT_MSG"
  fi
  exit "\${FIXTURE_LINT_EXIT:-0}"
fi
if [ "\${1:-}" = "run" ] && [ "\${2:-}" = "test" ]; then
  out=""
  for arg in "$@"; do
    case "$arg" in
      --outputFile=*) out="\${arg#--outputFile=}" ;;
    esac
  done
  if [ -n "$out" ]; then
    printf '%s' "\${FIXTURE_VITEST_JSON:-}" > "$out"
  fi
  if [ -n "\${FIXTURE_UNIT_MSG:-}" ]; then
    printf '%b\\n' "$FIXTURE_UNIT_MSG"
  fi
  exit "\${FIXTURE_UNIT_EXIT:-0}"
fi
if [ "\${1:-}" = "run" ] && [ "\${2:-}" = "test:components" ]; then
  out=""
  for arg in "$@"; do
    case "$arg" in
      --outputFile=*) out="\${arg#--outputFile=}" ;;
    esac
  done
  [ -n "$out" ] && printf '%s' "\${FIXTURE_COMP_JSON:-}" > "$out"
  exit "\${FIXTURE_COMP_EXIT:-0}"
fi
exit 0
`,
    0o755
  );

  writeFile(
    auxDir,
    "fake-bin/npx",
    `#!/usr/bin/env bash
set -euo pipefail
printf 'npx %s\\n' "$*" >> "$FIXTURE_LOG_DIR/calls.log"
if [ "\${1:-}" = "tsc" ]; then
  exit "\${FIXTURE_TSC_EXIT:-0}"
fi
if [ "\${1:-}" = "playwright" ]; then
  if [ -n "\${PLAYWRIGHT_JSON_OUTPUT_NAME:-}" ]; then
    printf '%s' "\${FIXTURE_PW_JSON:-}" > "$PLAYWRIGHT_JSON_OUTPUT_NAME"
  fi
  exit "\${FIXTURE_E2E_EXIT:-0}"
fi
exit 0
`,
    0o755
  );

  return { root, binDir, callLogDir };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("agent-check-helper.cjs", () => {
  it("falls back to full unit suite on empty git diff and never reports 0 targeted tests", () => {
    const { root } = createRepoFixture();
    const plan = helper.planTargets(root, "main");
    expect(plan.diffEmpty).toBe(true);
    expect(plan.unitMode).toBe("full");
    expect(plan.fallbackReason).toContain("empty");
    expect(plan.componentMode).toBe("skip");
  });

  it("targets matched unit tests for changed source files and falls back when 0 tests match", () => {
    const { root } = createRepoFixture();
    writeFile(root, "lib/slug.ts", "export const slug = () => 'changed';\n");
    const targeted = helper.planTargets(root, "main");
    expect(targeted.unitMode).toBe("targeted");
    expect(targeted.unitTests).toEqual(["tests/lib/slug.test.ts"]);
    expect(targeted.componentMode).toBe("skip");

    git(root, ["checkout", "--", "lib/slug.ts"]);
    writeFile(root, "lib/orphan.ts", "export const orphan = () => 'changed';\n");
    const fallback = helper.planTargets(root, "main");
    expect(fallback.unitMode).toBe("full");
    expect(fallback.unitTests).toEqual([]);
    expect(fallback.fallbackReason).toContain("no direct unit tests");
  });

  it("escalates to full unit + components + E2E when shared/auth/schema files change", () => {
    const { root } = createRepoFixture();
    writeFile(root, "prisma/schema.prisma", "// changed\n");
    const plan = helper.planTargets(root, "main");
    expect(plan.sharedEscalation).toBe(true);
    expect(plan.e2eEscalation).toBe(true);
    expect(plan.unitMode).toBe("full");
    expect(plan.componentMode).toBe("full");
  });

  it("includes committed branch changes, staged, unstaged, and untracked test files", () => {
    const { root } = createRepoFixture();
    git(root, ["switch", "-c", "feature/test"]);
    writeFile(root, "lib/slug.ts", "export const slug = () => 'branch';\n");
    git(root, ["add", "lib/slug.ts"]);
    git(root, ["commit", "-m", "branch edit"]);
    writeFile(root, "tests/lib/extra.test.ts", "export {};\n");
    const plan = helper.planTargets(root, "main");
    expect(plan.unitMode).toBe("targeted");
    expect(plan.unitTests).toEqual(["tests/lib/extra.test.ts", "tests/lib/slug.test.ts"]);
  });

  it("parses Vitest and Playwright JSON reports and strips ANSI from failure diagnostics", () => {
    const dir = makeTempDir("rsvp-parse-");
    const vitestJson = join(dir, "vitest.json");
    writeFileSync(
      vitestJson,
      JSON.stringify({
        success: false,
        numTotalTests: 3,
        numPassedTests: 2,
        numFailedTests: 1,
        numPendingTests: 0,
        numTodoTests: 0,
        numTotalTestSuites: 1,
        numFailedTestSuites: 1,
        testResults: [
          {
            name: join(process.cwd(), "tests/lib/sample.test.ts"),
            status: "failed",
            assertionResults: [
              {
                fullName: "sample suite > rejects bad value",
                status: "failed",
                location: { line: 42 },
                failureMessages: ["\x1b[31mAssertionError: expected 1 to be 2\x1b[39m"],
              },
            ],
          },
        ],
      })
    );

    const vParsed = helper.parseVitest(vitestJson);
    expect(vParsed.parsed).toBe(true);
    expect(vParsed.passed).toBe(2);
    expect(vParsed.failed).toBe(1);
    expect(vParsed.failures?.[0]).toMatchObject({
      line: 42,
      name: "sample suite > rejects bad value",
      message: "AssertionError: expected 1 to be 2",
    });

    const pwJson = join(dir, "pw.json");
    writeFileSync(
      pwJson,
      JSON.stringify({
        suites: [
          {
            title: "rsvp.e2e.ts",
            file: "tests/e2e/rsvp.e2e.ts",
            specs: [
              {
                title: "submits rsvp",
                file: "tests/e2e/rsvp.e2e.ts",
                line: 18,
                tests: [{ status: "expected", results: [] }],
              },
              {
                title: "blocks invalid email",
                file: "tests/e2e/rsvp.e2e.ts",
                line: 35,
                tests: [
                  {
                    status: "unexpected",
                    results: [
                      {
                        errors: [{ message: "\x1b[31mExpected visible error\x1b[0m" }],
                      },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      })
    );
    const pwParsed = helper.parsePlaywright(pwJson);
    expect(pwParsed.parsed).toBe(true);
    expect(pwParsed.total).toBe(2);
    expect(pwParsed.passed).toBe(1);
    expect(pwParsed.failed).toBe(1);
    expect(pwParsed.failures?.[0]?.line).toBe(35);

    const logFile = join(dir, "unit.log");
    writeFileSync(logFile, "\x1b[33mnoisy log line\x1b[0m\n");
    const formatted = helper.formatFailure("unit", 1, logFile, vitestJson, "vitest");
    expect(formatted).toContain("FAIL: unit (exit 1)");
    expect(formatted).toContain("tests/lib/sample.test.ts:42");
    expect(formatted).toContain("AssertionError: expected 1 to be 2");
    expect(formatted).not.toContain("\x1b[");
  });
});

describe("scripts/agent-check.sh", () => {
  const PASSING_VITEST_JSON = JSON.stringify({
    success: true,
    numTotalTests: 2,
    numPassedTests: 2,
    numFailedTests: 0,
    numPendingTests: 0,
    numTodoTests: 0,
    testResults: [],
  });

  const PASSING_PW_JSON = JSON.stringify({
    suites: [
      {
        title: "rsvp.e2e.ts",
        file: "tests/e2e/rsvp.e2e.ts",
        specs: [
          {
            title: "loads event",
            file: "tests/e2e/rsvp.e2e.ts",
            line: 10,
            tests: [{ status: "expected", results: [] }],
          },
        ],
      },
    ],
  });

  it("validates CLI arguments and missing explicit file paths with exit code 2", () => {
    const { root, binDir, callLogDir } = createRepoFixture();
    const env = {
      ...process.env,
      PATH: `${binDir}:${process.env.PATH}`,
      FIXTURE_LOG_DIR: callLogDir,
    };

    for (const args of [
      ["--unknown-flag"],
      ["--e2e"],
      ["--e2e", "tests/e2e/does-not-exist.e2e.ts"],
      ["--integration", "tests/integration/missing.test.ts"],
      ["--timeout", "0"],
      ["--timeout", "abc"],
    ]) {
      const res = spawnSync("bash", ["scripts/agent-check.sh", ...args], {
        cwd: root,
        env,
        encoding: "utf8",
      });
      expect(res.status, `args=${args.join(" ")}`).toBe(2);
    }
  });

  it("runs Prettier in every tier, prints concise structured output, and clears NODE_TEST_CONTEXT", () => {
    const { root, binDir, callLogDir } = createRepoFixture();
    writeFile(root, "lib/slug.ts", "export const slug = () => 'edited';\n");

    const res = spawnSync("bash", ["scripts/agent-check.sh"], {
      cwd: root,
      env: {
        ...process.env,
        NODE_TEST_CONTEXT: "child-v8",
        PATH: `${binDir}:${process.env.PATH}`,
        FIXTURE_LOG_DIR: callLogDir,
        FIXTURE_VITEST_JSON: PASSING_VITEST_JSON,
      },
      encoding: "utf8",
    });

    expect(res.status, res.stdout + res.stderr).toBe(0);
    const lines = res.stdout.trim().split("\n");
    expect(lines.length).toBeLessThanOrEqual(16);
    expect(res.stdout).toMatch(/logs: \/tmp\/rsvp-to-me-check-/);
    expect(res.stdout).toContain("PASS  format");
    expect(res.stdout).toContain("2 passed, 0 failed, 0 skipped [targeted: 1 files]");
    expect(res.stdout).toContain("RESULT: PASS");

    const calls = readFileSync(join(callLogDir, "calls.log"), "utf8");
    expect(calls).toContain("format-ran");
    const envLog = readFileSync(join(callLogDir, "env.log"), "utf8");
    expect(envLog).not.toContain("child-v8");
  });

  it("refuses to report PASS if 0 tests executed even after fallback", () => {
    const { root, binDir, callLogDir } = createRepoFixture();
    const zeroVitestJson = JSON.stringify({
      success: true,
      numTotalTests: 0,
      numPassedTests: 0,
      numFailedTests: 0,
      numPendingTests: 0,
      numTodoTests: 0,
      testResults: [],
    });

    const res = spawnSync("bash", ["scripts/agent-check.sh"], {
      cwd: root,
      env: {
        ...process.env,
        PATH: `${binDir}:${process.env.PATH}`,
        FIXTURE_LOG_DIR: callLogDir,
        FIXTURE_VITEST_JSON: zeroVitestJson,
      },
      encoding: "utf8",
    });

    expect(res.status).toBe(1);
    expect(res.stdout).toContain("0 tests executed");
    expect(res.stdout).toContain("RESULT: FAIL");
  });

  it("propagates exact non-zero exit codes and prints ANSI-stripped diagnostics directly to stdout", () => {
    const { root, binDir, callLogDir } = createRepoFixture();
    const res = spawnSync("bash", ["scripts/agent-check.sh"], {
      cwd: root,
      env: {
        ...process.env,
        PATH: `${binDir}:${process.env.PATH}`,
        FIXTURE_LOG_DIR: callLogDir,
        FIXTURE_LINT_EXIT: "17",
        FIXTURE_LINT_MSG: "\\033[31mlib/slug.ts:1:1 error no-unused-vars\\033[0m",
        FIXTURE_VITEST_JSON: PASSING_VITEST_JSON,
      },
      encoding: "utf8",
    });

    expect(res.status).toBe(17);
    expect(res.stdout).toContain("RESULT: FAIL");
    expect(res.stdout).toContain("FAIL: lint (exit 17)");
    expect(res.stdout).toContain("lib/slug.ts:1:1 error no-unused-vars");
    expect(res.stdout).not.toContain("\x1b[");
  });

  it("enforces bounded per-step timeout with exit 124 and cleans up grandchild processes", () => {
    const { root, binDir, callLogDir } = createRepoFixture();
    const res = spawnSync("bash", ["scripts/agent-check.sh", "--timeout", "1"], {
      cwd: root,
      env: {
        ...process.env,
        PATH: `${binDir}:${process.env.PATH}`,
        FIXTURE_LOG_DIR: callLogDir,
        FIXTURE_LINT_SLEEP: "1",
        FIXTURE_VITEST_JSON: PASSING_VITEST_JSON,
      },
      encoding: "utf8",
      timeout: 20_000,
    });

    expect(res.status, res.stdout + res.stderr).toBe(124);
    expect(res.stdout).toContain("(TIMEOUT)");

    const pidFile = join(callLogDir, "grandchild.pid");
    if (existsSync(pidFile)) {
      const pid = Number(readFileSync(pidFile, "utf8").trim());
      if (Number.isInteger(pid) && pid > 1) {
        let alive = true;
        try {
          process.kill(pid, 0);
        } catch {
          alive = false;
        }
        expect(alive).toBe(false);
      }
    }
  });

  it("runs Tier 2 --e2e with --max-failures=3, JSON output parsing, and Prettier always active", () => {
    const { root, binDir, callLogDir } = createRepoFixture();
    const res = spawnSync("bash", ["scripts/agent-check.sh", "--e2e", "tests/e2e/rsvp.e2e.ts"], {
      cwd: root,
      env: {
        ...process.env,
        PATH: `${binDir}:${process.env.PATH}`,
        FIXTURE_LOG_DIR: callLogDir,
        FIXTURE_VITEST_JSON: PASSING_VITEST_JSON,
        FIXTURE_PW_JSON: PASSING_PW_JSON,
      },
      encoding: "utf8",
    });

    expect(res.status, res.stdout + res.stderr).toBe(0);
    expect(res.stdout).toContain("PASS  format");
    expect(res.stdout).toContain("PASS  e2e");
    expect(res.stdout).toContain("1 passed, 0 failed, 0 skipped [targeted: 1 specs]");
    const calls = readFileSync(join(callLogDir, "calls.log"), "utf8");
    expect(calls).toContain("format-ran");
    expect(calls).toContain(
      "npx playwright test --max-failures=3 --reporter=json tests/e2e/rsvp.e2e.ts"
    );
  });
});
