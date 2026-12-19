// #851: release publishing had no prerequisite validation for its commit.
// Reuse the actual CI/container workflows at the caller commit; checked-out
// SHA mismatches, skipped jobs and failed jobs must block publication.
// #978: publication now pushes the archives Container QC tested and scanned.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import enabled from "../../playwright.turnstile.config";
import disabled from "../../playwright.config";

const { load } = createRequire(import.meta.url)("js-yaml") as { load: (yaml: string) => unknown };
type Step = {
  name?: string;
  run?: string;
  uses?: string;
  if?: string;
  env?: Record<string, string>;
  with?: Record<string, unknown>;
  "continue-on-error"?: boolean;
};
type Job = {
  env?: Record<string, string>;
  if?: string;
  needs?: string[];
  uses?: string;
  steps?: Step[];
  permissions?: Record<string, string>;
  "continue-on-error"?: boolean;
  "runs-on"?: string;
};
type Workflow = {
  on: Record<string, unknown>;
  concurrency?: { group: string };
  permissions: Record<string, string>;
  jobs: Record<string, Job>;
};
function workflow(name: string) {
  return load(readFileSync(`.github/workflows/${name}.yml`, "utf8")) as Workflow;
}
const release = workflow("release");

describe("#851 release requires exact-commit validation", () => {
  it("requires both successful reusable workflows before the only package-write job", () => {
    expect(release.jobs.docker.needs).toEqual(["validate-ci", "validate-container"]);
    expect(release.jobs["validate-ci"].uses).toBe("./.github/workflows/ci.yml");
    expect(release.jobs["validate-container"].uses).toBe("./.github/workflows/container-qc.yml");
    expect(release.permissions).toEqual({ contents: "read" });
    for (const [name, job] of Object.entries(release.jobs)) {
      expect(job.if).toContain("github.actor == github.repository_owner");
      expect(job.if).toContain("github.triggering_actor == github.repository_owner");
      expect(job.if).not.toMatch(/always\(|failure\(|cancelled\(/);
      expect(job["continue-on-error"]).not.toBe(true);
      expect(job.permissions?.packages).toBe(name === "docker" ? "write" : undefined);
    }
  });

  it("keeps manual runs and both native architectures, with distinct concurrency groups", () => {
    const ci = workflow("ci");
    const qc = workflow("container-qc");
    for (const current of [ci, qc]) {
      expect(current.on).toHaveProperty("workflow_call");
      expect(current.on).toHaveProperty("workflow_dispatch");
    }
    // github.workflow is the caller's name for both reused workflows.
    expect(ci.concurrency?.group).not.toBe(qc.concurrency?.group);
    expect(qc.jobs.container["runs-on"]).toContain(
      "matrix.arch == 'arm64' && 'ubuntu-24.04-arm' || 'ubuntu-24.04'"
    );
  });

  // #978: the publishing job used to rebuild the image after Container QC had
  // tested a separate local build. It now pushes the tested archives unchanged.
  it("publishes the archives Container QC built, scanned and tested, without rebuilding", () => {
    const qc = workflow("container-qc");
    const qcSteps = qc.jobs.container.steps!;
    const index = (match: (step: Step) => boolean) => qcSteps.findIndex(match);
    const build = qcSteps[index((step) => !!step.uses?.startsWith("docker/build-push-action@"))];
    expect(build.with?.push).toBe(false);
    expect(build.with?.load).toBeUndefined();
    expect(build.with?.provenance).toBe(false);
    // #978: hosted runners use Docker's classic image store, which loads only
    // archives with a manifest.json; type=oci writes none and docker load failed.
    // The docker exporter with OCI media types writes the same OCI layout plus it.
    expect(build.with?.outputs).toMatch(
      /^type=docker,oci-mediatypes=true,dest=\$\{\{ runner\.temp \}\}\/candidate\/candidate\.tar,/
    );
    expect(build.with?.labels).toBe("${{ steps.meta.outputs.labels }}");

    const load = index((step) => !!step.run?.includes("docker load --input"));
    const scan = index((step) => !!step.run?.includes("scripts/container-scan.sh"));
    const smoke = index((step) => !!step.run?.includes("scripts/container-smoke.sh"));
    const rehearsal = index((step) => !!step.run?.includes("scripts/upgrade-rehearsal.sh"));
    const keepCandidate = index(
      (step) => step.with?.name === "container-candidate-${{ matrix.arch }}"
    );
    expect(load).toBeGreaterThan(index((step) => step === build));
    expect(scan).toBeGreaterThan(load);
    expect(smoke).toBeGreaterThan(load);
    expect(keepCandidate).toBeGreaterThan(Math.max(scan, smoke, rehearsal));
    expect(qcSteps[keepCandidate].if).toBe("github.event_name == 'release'");
    expect(qcSteps[keepCandidate]["continue-on-error"]).not.toBe(true);
    expect(qcSteps[scan].env?.SCAN_MODE).toBe(
      "${{ (github.event_name == 'workflow_dispatch' || github.event_name == 'release') && 'gate' || '--report-only' }}"
    );
    const report =
      qcSteps[index((step) => step.with?.name === "container-scan-${{ matrix.arch }}")];
    expect(report.if).toBe("${{ !cancelled() }}");
    expect(String(report.with?.["retention-days"])).toContain("&& 90 ||");

    const steps = release.jobs.docker.steps!;
    for (const forbidden of [
      "docker/build-push-action@",
      "docker/setup-qemu-action@",
      "docker/setup-buildx-action@",
    ]) {
      expect(steps.some((step) => step.uses?.startsWith(forbidden))).toBe(false);
    }
    const download = steps.find((step) => step.uses?.startsWith("actions/download-artifact@"));
    expect(download?.with?.pattern).toBe("container-candidate-*");
    expect(download?.with?.["run-id"]).toBeUndefined();
    const publish = steps.find((step) => step.run?.includes("scripts/promote-candidates.sh"));
    expect(publish?.env?.IMAGE_TAGS).toBe("${{ steps.meta.outputs.tags }}");
    expect(publish?.run).toContain("container-candidate-amd64");
    expect(publish?.run).toContain("container-candidate-arm64");
  });

  it.each(["ci", "container-qc", "release"])(
    "%s verifies the event SHA before any validation/publication",
    (name) => {
      const current = workflow(name);
      const job = current.jobs[name === "ci" ? "ci" : name === "release" ? "docker" : "container"];
      const steps = job.steps!;
      const checkout = steps.findIndex((step) => step.uses?.startsWith("actions/checkout@"));
      expect(steps[checkout].with?.ref).toBeUndefined();
      expect(steps[checkout].with?.["persist-credentials"]).toBe(false);
      const guard = steps[checkout + 1];
      expect(guard.env?.EXPECTED_SHA).toBe("${{ github.sha }}");
      expect(guard.if).toBeUndefined();
      expect(guard["continue-on-error"]).not.toBe(true);
      expect(guard.run).toBeTruthy();
      const fixture = mkdtempSync(join(tmpdir(), "rsvp-release-sha-"));
      try {
        writeFileSync(join(fixture, "git"), '#!/bin/sh\nprintf "%s\\n" "$FIXTURE_SHA"\n', {
          mode: 0o755,
        });
        for (const [actual, expected, passes] of [
          ["a".repeat(40), "a".repeat(40), true],
          ["b".repeat(40), "a".repeat(40), false],
          ["", "a".repeat(40), false],
        ]) {
          const result = spawnSync("bash", ["-e", "-c", guard.run!], {
            env: {
              ...process.env,
              PATH: `${fixture}:${process.env.PATH}`,
              FIXTURE_SHA: String(actual),
              EXPECTED_SHA: String(expected),
            },
          });
          expect(result.status === 0).toBe(passes);
        }
      } finally {
        rmSync(fixture, { recursive: true, force: true });
      }
    }
  );
});

// #851: enabled-Turnstile CSP coverage was optional and always skipped in the
// normal gates. Both gates must run an isolated, dummy-key production process.
describe("#851 enabled and disabled CAPTCHA gates", () => {
  it("runs the same blocking enabled check after normal E2E in CI and full preflight", () => {
    const ci = workflow("ci").jobs.ci;
    expect(ci.env).toMatchObject({ TURNSTILE_SITE_KEY: "", TURNSTILE_SECRET_KEY: "" });
    const steps = ci.steps!;
    const normal = steps.findIndex((step) => step.run === "npm run test:e2e");
    const enabledIndex = steps.findIndex(
      (step) => step.run === "bash scripts/check-turnstile-csp.sh"
    );
    expect(normal).toBeGreaterThanOrEqual(0);
    expect(enabledIndex).toBeGreaterThan(normal);
    expect(steps[enabledIndex]["continue-on-error"]).not.toBe(true);
    expect(steps[enabledIndex].if).toBeUndefined();
    const local = readFileSync("scripts/preflight.sh", "utf8");
    expect(local).toContain("npm run test:e2e");
    expect(local.indexOf("bash scripts/check-turnstile-csp.sh")).toBeGreaterThan(
      local.indexOf("npm run test:e2e")
    );
    expect(local).toContain('TURNSTILE_SITE_KEY=""');
    expect(local).toContain('TURNSTILE_SECRET_KEY=""');
    const script = readFileSync("scripts/check-turnstile-csp.sh", "utf8");
    expect(script).toContain("set -Eeuo pipefail");
    expect(script).toContain("export TURNSTILE_SITE_KEY=e2e-dummy-site-key");
    expect(script).toContain("export TURNSTILE_SECRET_KEY=e2e-dummy-secret-key");
    expect(script).toContain("playwright test --config playwright.turnstile.config.ts");
  });

  it("selects the enabled spec without retries, skips or reuse of the disabled server", () => {
    expect(disabled.testIgnore).toBe(enabled.testMatch);
    expect(enabled.testIgnore).toEqual([]);
    expect(enabled.retries).toBe(0);
    expect(enabled.webServer).toMatchObject({
      command: "npm start -- --port 3003",
      reuseExistingServer: false,
    });
    const spec = readFileSync("tests/e2e/csp-turnstile.e2e.ts", "utf8");
    expect(spec).not.toMatch(/test\.(?:skip|fixme)/);
    expect(spec).toContain("route.fulfill(");
    expect(spec).toContain("recordCspViolations(page)");
    expect(spec).toContain("readAuthCookies()");
    expect(readFileSync("tests/e2e/csp.e2e.ts", "utf8")).not.toContain("test.skip(");
  });
});
