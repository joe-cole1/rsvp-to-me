import { execFileSync, spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const REPO_ROOT = resolve(__dirname, "../..");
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

function createCloudFixture() {
  const root = makeTempDir("rsvp-cloud-setup-");
  execFileSync("git", ["init", "-b", "main"], { cwd: root });

  writeFile(root, ".nvmrc", `${process.version.replace(/^v/, "")}\n`);
  writeFile(root, "package.json", '{"name":"fixture","private":true}\n');
  writeFile(root, "package-lock.json", '{"lockfileVersion":3,"name":"fixture"}\n');
  mkdirSync(join(root, "scripts/lib"), { recursive: true });
  copyFileSync(
    join(REPO_ROOT, "scripts/setup-cloud-env.sh"),
    join(root, "scripts/setup-cloud-env.sh")
  );
  copyFileSync(join(REPO_ROOT, "scripts/lib/net-retry.sh"), join(root, "scripts/lib/net-retry.sh"));

  const aux = makeTempDir("rsvp-cloud-aux-");
  const fakeHome = join(aux, "home");
  const fakeBinLinks = join(aux, "usr-local-bin");
  const fakeProfileD = join(aux, "etc/profile.d/rsvp-to-me-env.sh");
  const fakeEtcEnv = join(aux, "etc/environment");
  const claudeEnvFile = join(aux, "claude-env.sh");
  const pwCache = join(aux, "pw-cache/chromium-1200/chrome-linux");
  const stubBin = join(aux, "stub-bin");
  const npmLog = join(aux, "npm-calls.log");

  mkdirSync(fakeHome, { recursive: true });
  mkdirSync(fakeBinLinks, { recursive: true });
  mkdirSync(dirname(fakeProfileD), { recursive: true });
  mkdirSync(pwCache, { recursive: true });
  mkdirSync(stubBin, { recursive: true });

  writeFileSync(join(fakeHome, ".bashrc"), "# existing bashrc line\n");
  writeFileSync(join(fakeHome, ".profile"), "# existing profile line\n");
  writeFileSync(fakeEtcEnv, 'PATH="/usr/bin:/bin"\nEXISTING="keep"\n');
  writeFileSync(join(pwCache, "chrome"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });

  // Stub npm so we can verify lockfile-stamped installs without hitting the network.
  writeFileSync(
    join(stubBin, "npm"),
    `#!/usr/bin/env bash
printf '%s\\n' "$*" >> "$FIXTURE_NPM_LOG"
mkdir -p node_modules
exit 0
`,
    { mode: 0o755 }
  );

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: fakeHome,
    PATH: `${stubBin}:${dirname(process.execPath)}:${process.env.PATH}`,
    PLAYWRIGHT_BROWSERS_PATH: join(aux, "pw-cache"),
    CHROMIUM_PATH: "",
    CLAUDE_ENV_FILE: claudeEnvFile,
    RSVP_CLOUD_BIN_DIR: fakeBinLinks,
    RSVP_CLOUD_PROFILE_D_FILE: fakeProfileD,
    RSVP_CLOUD_ETC_ENV_FILE: fakeEtcEnv,
    FIXTURE_NPM_LOG: npmLog,
  };

  return {
    root,
    fakeHome,
    fakeBinLinks,
    fakeProfileD,
    fakeEtcEnv,
    claudeEnvFile,
    chromiumBin: join(pwCache, "chrome"),
    npmLog,
    env,
  };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("scripts/setup-cloud-env.sh", () => {
  it("persists env idempotently across repeated runs and skips unchanged lockfile installs", () => {
    const fixture = createCloudFixture();

    // Run 1: installs deps, detects Chromium, persists env everywhere
    const first = spawnSync("bash", ["scripts/setup-cloud-env.sh"], {
      cwd: fixture.root,
      env: fixture.env,
      encoding: "utf8",
    });
    expect(first.status, first.stdout + first.stderr).toBe(0);
    expect(first.stdout).toContain("deps=installed (npm ci)");
    expect(first.stdout).toContain(`chromium=${fixture.chromiumBin}`);
    expect(existsSync(join(fixture.root, "node_modules/.rsvp-cloud-setup-stamp"))).toBe(true);
    expect(lstatSync(join(fixture.fakeBinLinks, "node")).isSymbolicLink()).toBe(true);

    // Run 2: idempotent — skips npm ci and appends zero duplicate marker blocks
    const second = spawnSync("bash", ["scripts/setup-cloud-env.sh"], {
      cwd: fixture.root,
      env: fixture.env,
      encoding: "utf8",
    });
    expect(second.status, second.stdout + second.stderr).toBe(0);
    expect(second.stdout).toContain("deps=up to date (lockfile stamp matched)");

    const npmCalls = readFileSync(fixture.npmLog, "utf8").trim().split("\n");
    expect(npmCalls).toHaveLength(1);
    expect(npmCalls[0]).toContain("ci");

    for (const file of [
      join(fixture.fakeHome, ".bashrc"),
      join(fixture.fakeHome, ".profile"),
      fixture.claudeEnvFile,
    ]) {
      const text = readFileSync(file, "utf8");
      expect(text.match(/# >>> rsvp-to-me-cloud-env >>>/g)).toHaveLength(1);
      expect(text.match(/# <<< rsvp-to-me-cloud-env <<</g)).toHaveLength(1);
      expect(text).toContain("CHROMIUM_PATH=");
    }

    expect(readFileSync(join(fixture.fakeHome, ".bashrc"), "utf8")).toContain(
      "# existing bashrc line"
    );

    const etcEnv = readFileSync(fixture.fakeEtcEnv, "utf8");
    expect(etcEnv).toContain('EXISTING="keep"');
    expect(etcEnv).toContain(`CHROMIUM_PATH="${fixture.chromiumBin}"`);
    expect(etcEnv.match(/^PATH=/gm)).toHaveLength(1);
    expect(existsSync(fixture.fakeProfileD)).toBe(true);

    // Run 3: changing package-lock.json invalidates the stamp and reruns npm ci
    writeFile(fixture.root, "package-lock.json", '{"lockfileVersion":3,"name":"updated"}\n');
    const third = spawnSync("bash", ["scripts/setup-cloud-env.sh"], {
      cwd: fixture.root,
      env: fixture.env,
      encoding: "utf8",
    });
    expect(third.status, third.stdout + third.stderr).toBe(0);
    expect(third.stdout).toContain("deps=installed (npm ci)");
    expect(readFileSync(fixture.npmLog, "utf8").trim().split("\n")).toHaveLength(2);
  });

  it("rejects unknown options with exit code 2", () => {
    const fixture = createCloudFixture();
    const res = spawnSync("bash", ["scripts/setup-cloud-env.sh", "--bogus"], {
      cwd: fixture.root,
      env: fixture.env,
      encoding: "utf8",
    });
    expect(res.status).toBe(2);
  });
});
