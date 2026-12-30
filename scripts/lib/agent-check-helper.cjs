#!/usr/bin/env node
/* eslint-disable @typescript-eslint/no-require-imports -- Plain Node CLI, matching the other CJS scripts. */
"use strict";

/**
 * Zero-dependency helper for scripts/agent-check.sh.
 *
 * Subcommands:
 *   plan-targets [--base <ref>]        Compute git-diff test targeting & escalation plan (JSON)
 *   parse-vitest <json-file>           Extract exact counts & failures from Vitest JSON output
 *   parse-playwright <json-file>       Extract exact counts & failures from Playwright JSON output
 *   format-failure <step> <exit> <log> [json] [kind]
 *                                      Emit concise, ANSI-stripped failure diagnostics (~60-80 lines)
 */

const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

// eslint-disable-next-line no-control-regex
const ANSI_REGEX = /\x1B(?:[@-Z\\-_]|\[[0-?]*[ -/]*[@-~])/g;

function stripAnsi(text) {
  return String(text || "").replace(ANSI_REGEX, "");
}

function runGit(args, cwd) {
  try {
    return execFileSync("git", args, {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch {
    return "";
  }
}

function gitRefExists(ref, cwd) {
  try {
    execFileSync("git", ["rev-parse", "--verify", "--quiet", ref], {
      cwd,
      stdio: ["ignore", "ignore", "ignore"],
    });
    return true;
  } catch {
    return false;
  }
}

function resolveBaseRef(explicitBase, cwd) {
  if (explicitBase && gitRefExists(explicitBase, cwd)) {
    return explicitBase;
  }
  for (const candidate of ["origin/main", "main", "origin/master", "master"]) {
    if (gitRefExists(candidate, cwd)) {
      return candidate;
    }
  }
  return "";
}

function parseNullLines(raw) {
  if (!raw) return [];
  return raw
    .split("\0")
    .map((s) => s.trim())
    .filter(Boolean);
}

function collectChangedFiles(cwd, explicitBase) {
  const baseRef = resolveBaseRef(explicitBase, cwd);
  const files = new Set();

  // Committed branch changes relative to merge-base with baseRef
  if (baseRef) {
    const mergeBase = runGit(["merge-base", "HEAD", baseRef], cwd).trim();
    if (mergeBase) {
      for (const f of parseNullLines(
        runGit(["diff", "--name-only", "-z", `${mergeBase}...HEAD`], cwd)
      )) {
        files.add(f);
      }
    }
  }

  // Staged changes
  for (const f of parseNullLines(runGit(["diff", "--cached", "--name-only", "-z"], cwd))) {
    files.add(f);
  }

  // Unstaged working tree changes
  for (const f of parseNullLines(runGit(["diff", "--name-only", "-z"], cwd))) {
    files.add(f);
  }

  // Untracked non-ignored files
  for (const f of parseNullLines(
    runGit(["ls-files", "--others", "--exclude-standard", "-z"], cwd)
  )) {
    files.add(f);
  }

  return {
    baseRef,
    changedFiles: Array.from(files).sort(),
  };
}

function listFilesRecursive(rootDir, relDir) {
  const start = path.join(rootDir, relDir);
  if (!fs.existsSync(start)) return [];
  const results = [];
  const stack = [start];
  while (stack.length > 0) {
    const current = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === "node_modules" || entry.name === ".git") continue;
        stack.push(full);
      } else if (entry.isFile()) {
        results.push(path.relative(rootDir, full).split(path.sep).join("/"));
      }
    }
  }
  return results.sort();
}

const UNIT_TEST_RE = /^tests\/(actions|api|auth|lib|regression|scripts)\/.*\.test\.tsx?$/;
const COMPONENT_TEST_RE = /^tests\/components\/.*\.test\.tsx?$/;
const INTEGRATION_TEST_RE = /^tests\/integration\/.*\.test\.tsx?$/;
const E2E_TEST_RE = /^tests\/(e2e|regression)\/.*\.e2e\.ts$/;

const SHARED_ESCALATION_PATTERNS = [
  /^package\.json$/,
  /^package-lock\.json$/,
  /^\.nvmrc$/,
  /^tsconfig\.json$/,
  /^next\.config\.ts$/,
  /^eslint\.config\.mjs$/,
  /^vitest(\.[^/]+)?\.config\.ts$/,
  /^prisma\//,
  /^prisma\.config\.ts$/,
  /^proxy\.ts$/,
  /^instrumentation\.ts$/,
  /^app\/layout\.tsx$/,
  /^app\/globals\.css$/,
  /^i18n\//,
  /^messages\//,
  /^tests\/setup\.ts$/,
  /^tests\/unit-.*\.ts$/,
  /^tests\/helpers\//,
  /^scripts\/agent-check\.sh$/,
  /^scripts\/lib\/agent-check-helper\.cjs$/,
  /^scripts\/check-format\.sh$/,
  /^scripts\/preflight\.sh$/,
];

const E2E_ESCALATION_PATTERNS = [
  /^prisma\//,
  /^prisma\.config\.ts$/,
  /^proxy\.ts$/,
  /^next\.config\.ts$/,
  /^app\/layout\.tsx$/,
  /^app\/auth\//,
  /^app\/setup\//,
  /^app\/e\//,
  /^app\/actions\/auth\.ts$/,
  /^app\/actions\/passkeys\.ts$/,
  /^app\/actions\/event\/rsvp/,
  /^components\/auth\//,
  /^components\/rsvp\//,
  /^lib\/auth/,
  /^lib\/session/,
  /^lib\/eventAccess\.ts$/,
  /^lib\/rsvp/,
  /^lib\/csp\.ts$/,
  /^lib\/captcha/,
  /^package\.json$/,
  /^package-lock\.json$/,
  /^playwright(\.[^/]+)?\.config\.ts$/,
  /^tests\/e2e\//,
  /^scripts\/check-first-run-setup\.sh$/,
  /^scripts\/check-turnstile-csp\.sh$/,
];

const COMPONENT_CHANGE_PATTERNS = [
  /^components\//,
  /^app\/.*\.tsx$/,
  /^app\/globals\.css$/,
  /^tests\/components\//,
  /^vitest\.components\.config\.ts$/,
];

function matchesAny(file, patterns) {
  return patterns.some((re) => re.test(file));
}

function fileExists(cwd, relPath) {
  try {
    return fs.statSync(path.join(cwd, relPath)).isFile();
  } catch {
    return false;
  }
}

function stripExt(filePath) {
  return filePath.replace(/\.(?:[cm]?[jt]sx?|sh)$/, "");
}

function buildImportNeedle(relPath) {
  const noExt = stripExt(relPath);
  const needles = new Set();
  needles.add(relPath);
  if (noExt !== relPath) {
    needles.add(`@/${noExt}`);
    needles.add(noExt);
  }
  if (noExt.endsWith("/index")) {
    const dir = noExt.slice(0, -"/index".length);
    needles.add(`@/${dir}`);
  }
  return Array.from(needles);
}

function findMatchingTests(cwd, changedFiles, allTests) {
  const matched = new Set();
  const sourceNeedles = [];

  for (const file of changedFiles) {
    if (allTests.includes(file) && fileExists(cwd, file)) {
      matched.add(file);
      continue;
    }
    if (
      /^(app|components|lib|emails|i18n|scripts)\//.test(file) &&
      /\.(?:[cm]?[jt]sx?|sh)$/.test(file)
    ) {
      const base = path.basename(stripExt(file));
      sourceNeedles.push({
        file,
        base,
        needles: buildImportNeedle(file),
      });
    }
  }

  if (sourceNeedles.length === 0) {
    return Array.from(matched).sort();
  }

  for (const testFile of allTests) {
    if (matched.has(testFile)) continue;
    const testBase = path.basename(testFile).replace(/\.test\.tsx?$/, "");
    let hit = false;
    for (const src of sourceNeedles) {
      if (src.base.length >= 3 && testBase === src.base) {
        hit = true;
        break;
      }
    }
    if (!hit) {
      let content = "";
      try {
        content = fs.readFileSync(path.join(cwd, testFile), "utf8");
      } catch {
        continue;
      }
      for (const src of sourceNeedles) {
        if (src.needles.some((needle) => content.includes(needle))) {
          hit = true;
          break;
        }
      }
    }
    if (hit) {
      matched.add(testFile);
    }
  }

  return Array.from(matched).sort();
}

function planTargets(cwd, explicitBase) {
  const { baseRef, changedFiles } = collectChangedFiles(cwd, explicitBase);
  const diffEmpty = changedFiles.length === 0;
  const sharedReasons = changedFiles.filter((f) => matchesAny(f, SHARED_ESCALATION_PATTERNS));
  const sharedEscalation = sharedReasons.length > 0;
  const e2eReasons = changedFiles.filter((f) => matchesAny(f, E2E_ESCALATION_PATTERNS));
  const e2eEscalation = e2eReasons.length > 0;
  const componentFilesChanged = changedFiles.some((f) => matchesAny(f, COMPONENT_CHANGE_PATTERNS));

  const allTests = listFilesRecursive(cwd, "tests");
  const allUnitTests = allTests.filter((f) => UNIT_TEST_RE.test(f));
  const allComponentTests = allTests.filter((f) => COMPONENT_TEST_RE.test(f));
  const allIntegrationTests = allTests.filter((f) => INTEGRATION_TEST_RE.test(f));
  const allE2eTests = allTests.filter((f) => E2E_TEST_RE.test(f));

  const unitTests = diffEmpty ? [] : findMatchingTests(cwd, changedFiles, allUnitTests);
  const componentTests = diffEmpty ? [] : findMatchingTests(cwd, changedFiles, allComponentTests);
  const changedE2eTests = changedFiles.filter((f) => E2E_TEST_RE.test(f) && fileExists(cwd, f));

  const allShellScripts = listFilesRecursive(cwd, "scripts").filter((f) => f.endsWith(".sh"));

  let unitMode = "targeted";
  let fallbackReason = "";
  if (diffEmpty) {
    unitMode = "full";
    fallbackReason = "git diff is empty";
  } else if (sharedEscalation) {
    unitMode = "full";
    fallbackReason = `shared/config changes (${sharedReasons.slice(0, 3).join(", ")})`;
  } else if (unitTests.length === 0) {
    unitMode = "full";
    fallbackReason = "no direct unit tests matched diff";
  }

  let componentMode = "skip";
  let componentReason = "no component changes";
  if (sharedEscalation) {
    componentMode = "full";
    componentReason = "shared/config changes";
  } else if (componentTests.length > 0) {
    componentMode = "targeted";
    componentReason = `targeted (${componentTests.length} files)`;
  } else if (componentFilesChanged) {
    componentMode = "full";
    componentReason = "UI files changed with no direct component test match";
  }

  return {
    baseRef,
    changedFiles,
    diffEmpty,
    sharedEscalation,
    sharedReasons,
    e2eEscalation,
    e2eReasons,
    unitMode,
    fallbackReason,
    unitTests,
    componentMode,
    componentReason,
    componentTests,
    changedE2eTests,
    shellScripts: allShellScripts,
    counts: {
      allUnit: allUnitTests.length,
      allComponents: allComponentTests.length,
      allIntegration: allIntegrationTests.length,
      allE2e: allE2eTests.length,
    },
  };
}

function parseVitest(jsonFile) {
  if (!jsonFile || !fs.existsSync(jsonFile)) {
    return { parsed: false };
  }
  let data;
  try {
    data = JSON.parse(fs.readFileSync(jsonFile, "utf8"));
  } catch {
    return { parsed: false };
  }

  const total = Number(data.numTotalTests || 0);
  const passed = Number(data.numPassedTests || 0);
  const failed = Number(data.numFailedTests || 0);
  const pending = Number(data.numPendingTests || 0);
  const todo = Number(data.numTodoTests || 0);
  const skipped = pending + todo;
  const filesTotal = Number(data.numTotalTestSuites || 0);
  const filesFailed = Number(data.numFailedTestSuites || 0);

  const failures = [];
  const results = Array.isArray(data.testResults) ? data.testResults : [];
  for (const suite of results) {
    const file = suite.name ? path.relative(process.cwd(), suite.name) : "unknown";
    if (suite.status === "failed" && suite.message) {
      failures.push({
        file,
        line: null,
        name: "(suite error)",
        message: stripAnsi(suite.message).trim(),
      });
    }
    const assertions = Array.isArray(suite.assertionResults) ? suite.assertionResults : [];
    for (const test of assertions) {
      if (test.status !== "failed") continue;
      const line = test.location && test.location.line ? test.location.line : null;
      const name = test.fullName || test.title || "unnamed test";
      const msgs = Array.isArray(test.failureMessages) ? test.failureMessages : [];
      failures.push({
        file,
        line,
        name,
        message: stripAnsi(msgs.join("\n")).trim(),
      });
    }
  }

  return {
    parsed: true,
    success: Boolean(data.success),
    total,
    passed,
    failed,
    skipped,
    filesTotal,
    filesFailed,
    failures,
  };
}

function collectPlaywrightSuites(suites, parentTitles, out) {
  if (!Array.isArray(suites)) return;
  for (const suite of suites) {
    const titles = suite.title ? [...parentTitles, suite.title] : parentTitles;
    if (Array.isArray(suite.specs)) {
      for (const spec of suite.specs) {
        const specFile = spec.file || suite.file || "unknown";
        const specLine = spec.line || null;
        const tests = Array.isArray(spec.tests) ? spec.tests : [];
        for (const t of tests) {
          out.total += 1;
          const status = t.status;
          if (status === "expected") {
            out.passed += 1;
          } else if (status === "skipped") {
            out.skipped += 1;
          } else if (status === "flaky") {
            out.flaky += 1;
            out.passed += 1;
          } else {
            out.failed += 1;
            const results = Array.isArray(t.results) ? t.results : [];
            const errMessages = [];
            let errLine = specLine;
            for (const r of results) {
              const errs = Array.isArray(r.errors) ? r.errors : r.error ? [r.error] : [];
              for (const err of errs) {
                if (err.location && err.location.line && !errLine) {
                  errLine = err.location.line;
                }
                const msg = err.stack || err.message || err.value || "";
                if (msg) errMessages.push(stripAnsi(msg).trim());
              }
            }
            const fullName = [...titles, spec.title].filter(Boolean).join(" > ");
            out.failures.push({
              file: specFile,
              line: errLine,
              name: fullName || "unnamed spec",
              message: errMessages.join("\n"),
            });
          }
        }
      }
    }
    if (Array.isArray(suite.suites)) {
      collectPlaywrightSuites(suite.suites, titles, out);
    }
  }
}

function parsePlaywright(jsonFile) {
  if (!jsonFile || !fs.existsSync(jsonFile)) {
    return { parsed: false };
  }
  let data;
  try {
    data = JSON.parse(fs.readFileSync(jsonFile, "utf8"));
  } catch {
    return { parsed: false };
  }
  const out = {
    parsed: true,
    total: 0,
    passed: 0,
    failed: 0,
    skipped: 0,
    flaky: 0,
    failures: [],
  };
  collectPlaywrightSuites(data.suites, [], out);
  if (Array.isArray(data.errors)) {
    for (const err of data.errors) {
      out.failures.push({
        file: (err.location && err.location.file) || "playwright",
        line: (err.location && err.location.line) || null,
        name: "(global error)",
        message: stripAnsi(err.stack || err.message || String(err)).trim(),
      });
    }
  }
  return out;
}

function clipLines(text, maxLines) {
  const lines = stripAnsi(text)
    .replace(/\r\n/g, "\n")
    .split("\n")
    .filter((line, idx, arr) => !(idx === arr.length - 1 && line === ""));
  if (lines.length <= maxLines) return lines;
  return [
    `... (${lines.length - maxLines} earlier lines omitted; see full log) ...`,
    ...lines.slice(lines.length - maxLines),
  ];
}

function formatFailure(stepName, exitCode, logFile, jsonFile, kind) {
  const lines = [];
  const suffix = Number(exitCode) === 124 ? " (TIMEOUT)" : "";
  lines.push(`--- FAIL: ${stepName} (exit ${exitCode}${suffix}) ---`);

  let parsed = null;
  if (jsonFile && kind === "vitest") {
    parsed = parseVitest(jsonFile);
  } else if (jsonFile && kind === "playwright") {
    parsed = parsePlaywright(jsonFile);
  }

  let budget = 70;
  if (parsed && parsed.parsed && parsed.failures && parsed.failures.length > 0) {
    const shown = parsed.failures.slice(0, 8);
    for (const fail of shown) {
      const loc = fail.line ? `${fail.file}:${fail.line}` : fail.file;
      lines.push(`  x ${fail.name} (${loc})`);
      budget -= 1;
      if (fail.message) {
        const msgLines = fail.message.split("\n").slice(0, 14);
        for (const ml of msgLines) {
          if (budget <= 15) break;
          lines.push(`    ${ml}`);
          budget -= 1;
        }
      }
      if (budget <= 15) break;
    }
    if (parsed.failures.length > shown.length) {
      lines.push(`  ... and ${parsed.failures.length - shown.length} more failures in ${logFile}`);
    }
  }

  if (logFile && fs.existsSync(logFile) && budget > 5) {
    const raw = fs.readFileSync(logFile, "utf8");
    const stripped = stripAnsi(raw).trim();
    if (stripped) {
      const tailBudget =
        parsed && parsed.parsed && parsed.failures.length > 0
          ? Math.min(budget, 20)
          : Math.min(budget, 65);
      const contextLines = clipLines(stripped, tailBudget);
      lines.push(`  [log tail: ${logFile}]`);
      for (const cl of contextLines) {
        lines.push(`  ${cl}`);
      }
    }
  }

  return lines.join("\n");
}

function main() {
  const args = process.argv.slice(2);
  const cmd = args[0];

  if (cmd === "plan-targets") {
    let base = "";
    let cwd = process.cwd();
    for (let i = 1; i < args.length; i += 1) {
      if (args[i] === "--base" && args[i + 1]) {
        base = args[++i];
      } else if (args[i] === "--repo" && args[i + 1]) {
        cwd = args[++i];
      }
    }
    process.stdout.write(`${JSON.stringify(planTargets(cwd, base))}\n`);
    return;
  }

  if (cmd === "parse-vitest") {
    process.stdout.write(`${JSON.stringify(parseVitest(args[1]))}\n`);
    return;
  }

  if (cmd === "parse-playwright") {
    process.stdout.write(`${JSON.stringify(parsePlaywright(args[1]))}\n`);
    return;
  }

  if (cmd === "format-failure") {
    const [, stepName, exitCode, logFile, jsonFile, kind] = args;
    process.stdout.write(
      `${formatFailure(stepName || "step", exitCode || 1, logFile || "", jsonFile || "", kind || "")}\n`
    );
    return;
  }

  console.error(`Unknown subcommand: ${cmd || "(none)"}`);
  process.exit(2);
}

if (require.main === module) {
  main();
}

module.exports = {
  stripAnsi,
  planTargets,
  parseVitest,
  parsePlaywright,
  formatFailure,
};
