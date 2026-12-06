// #978 (v2.2.0 QC, 2026-12): the Release workflow's `docker` job rebuilt the
// image after Container QC had tested a different local build, and no workflow
// scanned images, so both published v2.2.0 digests shipped 35 high/critical CVE
// IDs. Container QC now builds one OCI archive per architecture, loads and
// smoke-tests it, scans it with a gate, and the Release job pushes that archive
// by digest. These tests exercise the candidate checks, the gate, the accepted-
// finding policy and the publishing script against fixture OCI archives.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const ROOT = join(__dirname, "..", "..");
const CANDIDATE_CLI = join(ROOT, "scripts", "container-candidate.cjs");
const { load } = require("js-yaml") as { load: (yaml: string) => unknown };
const candidate = require(CANDIDATE_CLI) as {
  describeLayout: (dir: string) => {
    architecture: string;
    manifestDigest: string;
    configDigest: string;
    diffIds: string[];
  };
  assertLoadedLayers: (candidate: { diffIds: string[] }, loaded: string[]) => void;
  gateFindings: (report: unknown) => {
    blocking: { id: string }[];
    accepted: { id: string; statement: string }[];
  };
};

const temps: string[] = [];
afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function tempDir(prefix: string) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  temps.push(dir);
  return dir;
}

function writeBlob(layout: string, content: string) {
  const hex = createHash("sha256").update(content).digest("hex");
  writeFileSync(join(layout, "blobs", "sha256", hex), content);
  return { digest: `sha256:${hex}`, size: Buffer.byteLength(content) };
}

// A minimal OCI image layout of the shape buildx writes with
// type=docker,oci-mediatypes=true: index.json plus the manifest.json that
// docker load needs on the classic image store.
function makeCandidate(root: string, arch: string, extraManifest = false) {
  const layout = join(root, `layout-${arch}`);
  mkdirSync(join(layout, "blobs", "sha256"), { recursive: true });
  const diffIds = [
    `sha256:${"1".repeat(64)}`,
    `sha256:${(arch === "amd64" ? "2" : "3").repeat(64)}`,
  ];
  const config = writeBlob(
    layout,
    JSON.stringify({
      architecture: arch,
      os: "linux",
      rootfs: { type: "layers", diff_ids: diffIds },
    })
  );
  const manifest = writeBlob(
    layout,
    JSON.stringify({
      schemaVersion: 2,
      mediaType: "application/vnd.oci.image.manifest.v1+json",
      config: { mediaType: "application/vnd.oci.image.config.v1+json", ...config },
      layers: [],
    })
  );
  const descriptor = { mediaType: "application/vnd.oci.image.manifest.v1+json", ...manifest };
  writeFileSync(
    join(layout, "index.json"),
    JSON.stringify({
      schemaVersion: 2,
      mediaType: "application/vnd.oci.image.index.v1+json",
      manifests: extraManifest ? [descriptor, { ...descriptor }] : [descriptor],
    })
  );
  writeFileSync(
    join(layout, "manifest.json"),
    JSON.stringify([
      { Config: `blobs/sha256/${config.digest.slice(7)}`, RepoTags: ["rsvp:local"], Layers: [] },
    ])
  );
  writeFileSync(join(layout, "oci-layout"), '{"imageLayoutVersion":"1.0.0"}');
  const dir = join(root, `candidate-${arch}`);
  mkdirSync(dir);
  const archive = join(dir, "candidate.tar");
  const tar = spawnSync("tar", ["-cf", archive, "-C", layout, "."]);
  expect(tar.status, tar.stderr?.toString()).toBe(0);
  return {
    layout,
    dir,
    archive,
    manifestDigest: manifest.digest,
    configDigest: config.digest,
    diffIds,
  };
}

function runNode(args: string[]) {
  return spawnSync(process.execPath, [CANDIDATE_CLI, ...args], { encoding: "utf8" });
}

function record(fixture: ReturnType<typeof makeCandidate>) {
  const described = runNode(["describe", fixture.layout, fixture.archive]);
  expect(described.status, described.stderr).toBe(0);
  writeFileSync(join(fixture.dir, "candidate.json"), described.stdout);
  return JSON.parse(described.stdout) as Record<string, string>;
}

describe("#978 candidate archives", () => {
  it("describes the single platform image the archive holds", () => {
    const fixture = makeCandidate(tempDir("rsvp-978-"), "amd64");
    expect(candidate.describeLayout(fixture.layout)).toEqual({
      architecture: "amd64",
      manifestDigest: fixture.manifestDigest,
      configDigest: fixture.configDigest,
      diffIds: fixture.diffIds,
    });
    const recorded = record(fixture);
    expect(recorded.archiveSha256).toBe(
      `sha256:${createHash("sha256").update(readFileSync(fixture.archive)).digest("hex")}`
    );
  });

  it("rejects archives with a second manifest (for example an attestation)", () => {
    const fixture = makeCandidate(tempDir("rsvp-978-"), "amd64", true);
    expect(() => candidate.describeLayout(fixture.layout)).toThrow(/exactly one image manifest/);
  });

  it("rejects a blob whose content does not match its digest", () => {
    const fixture = makeCandidate(tempDir("rsvp-978-"), "arm64");
    const blob = join(fixture.layout, "blobs", "sha256", fixture.configDigest.slice(7));
    writeFileSync(blob, readFileSync(blob, "utf8").replace("arm64", "amd64"));
    expect(() => candidate.describeLayout(fixture.layout)).toThrow(/does not match its content/);
  });

  it("accepts only a loaded image with the archive's layers in order", () => {
    const fixture = makeCandidate(tempDir("rsvp-978-"), "amd64");
    const described = candidate.describeLayout(fixture.layout);
    expect(() => candidate.assertLoadedLayers(described, fixture.diffIds)).not.toThrow();
    expect(() => candidate.assertLoadedLayers(described, [...fixture.diffIds].reverse())).toThrow(
      /layers differ/
    );
  });

  it("verifies that a downloaded archive is the scanned one", () => {
    const fixture = makeCandidate(tempDir("rsvp-978-"), "amd64");
    const recorded = record(fixture);
    const candidateJson = join(fixture.dir, "candidate.json");
    expect(runNode(["verify", fixture.layout, fixture.archive, candidateJson]).status).toBe(0);
    writeFileSync(
      candidateJson,
      JSON.stringify({ ...recorded, archiveSha256: `sha256:${"0".repeat(64)}` })
    );
    const changed = runNode(["verify", fixture.layout, fixture.archive, candidateJson]);
    expect(changed.status).toBe(2);
    expect(changed.stderr).toContain("Candidate archiveSha256 changed");
  });
});

describe("#978 image CVE gate", () => {
  const vulnerability = (id: string, severity: string) => ({
    VulnerabilityID: id,
    Severity: severity,
    PkgName: "zlib",
    InstalledVersion: "1.3.1-r0",
    FixedVersion: "1.3.2-r0",
  });

  it.each([
    ["HIGH", 1],
    ["CRITICAL", 1],
    ["MEDIUM", 0],
    ["LOW", 0],
  ])("a %s finding gives exit status %d", (severity, status) => {
    const report = join(tempDir("rsvp-978-gate-"), "trivy.json");
    writeFileSync(
      report,
      JSON.stringify({
        Results: [{ Target: "alpine", Vulnerabilities: [vulnerability("CVE-1", severity)] }],
      })
    );
    expect(runNode(["gate", report]).status).toBe(status);
  });

  it("passes accepted findings and keeps their statement in the output", () => {
    const report = {
      Results: [
        {
          Target: "alpine",
          ExperimentalModifiedFindings: [
            {
              Type: "vulnerability",
              Status: "ignored",
              Statement: "Windows-only code path",
              Finding: vulnerability("GHSA-x", "CRITICAL"),
            },
          ],
        },
      ],
    };
    expect(candidate.gateFindings(report)).toEqual({
      blocking: [],
      accepted: [
        {
          id: "GHSA-x",
          severity: "CRITICAL",
          package: "zlib@1.3.1-r0",
          statement: "Windows-only code path",
        },
      ],
    });
    const file = join(tempDir("rsvp-978-gate-"), "trivy.json");
    writeFileSync(file, JSON.stringify(report));
    const result = runNode(["gate", file]);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(
      "Accepted CRITICAL GHSA-x in zlib@1.3.1-r0: Windows-only code path"
    );
  });

  it("scans with a digest-pinned Trivy image and the accepted-finding file", () => {
    const script = readFileSync(join(ROOT, "scripts", "container-scan.sh"), "utf8");
    expect(script).toMatch(/^TRIVY_IMAGE=aquasec\/trivy:\d+\.\d+\.\d+@sha256:[a-f0-9]{64}$/m);
    expect(script).toContain("--ignorefile /policy/trivyignore.yaml --show-suppressed");
    expect(script).toContain('.trivyignore.yaml:/policy/trivyignore.yaml:ro"');
  });
});

type IgnoreEntry = {
  id?: unknown;
  purls?: unknown;
  paths?: unknown;
  statement?: unknown;
  expired_at?: unknown;
};

function ignorePolicyErrors(entries: IgnoreEntry[], today: Date) {
  const latest = new Date(today.getTime() + 90 * 24 * 60 * 60 * 1000);
  const errors: string[] = [];
  for (const entry of entries) {
    const name = String(entry.id ?? "<missing id>");
    if (typeof entry.id !== "string" || !/^(CVE|GHSA)-/.test(entry.id)) errors.push(`${name}: id`);
    const packages = [entry.purls, entry.paths].filter(
      (value) => Array.isArray(value) && value.length > 0
    );
    if (packages.length === 0) errors.push(`${name}: purls or paths`);
    if (typeof entry.statement !== "string" || entry.statement.trim().length < 20) {
      errors.push(`${name}: statement`);
    }
    const expiry =
      entry.expired_at instanceof Date ? entry.expired_at : new Date(String(entry.expired_at));
    if (Number.isNaN(expiry.getTime()) || expiry > latest) errors.push(`${name}: expired_at`);
  }
  return errors;
}

describe("#978 accepted image findings", () => {
  const today = new Date("2026-12-06T00:00:00Z");
  const valid: IgnoreEntry = {
    id: "CVE-2026-0001",
    purls: ["pkg:apk/alpine/busybox"],
    statement: "The affected applet is not used by the image.",
    expired_at: "2027-02-01",
  };

  it("keeps every entry tied to a package with a statement and a review date", () => {
    const file = load(readFileSync(join(ROOT, ".trivyignore.yaml"), "utf8")) as {
      vulnerabilities?: IgnoreEntry[];
    };
    expect(Array.isArray(file.vulnerabilities)).toBe(true);
    expect(ignorePolicyErrors(file.vulnerabilities ?? [], new Date())).toEqual([]);
  });

  it.each([
    ["a valid entry", valid, []],
    ["a path instead of a purl", { ...valid, purls: undefined, paths: ["usr/lib/x"] }, []],
    ["no package", { ...valid, purls: [] }, ["CVE-2026-0001: purls or paths"]],
    ["no statement", { ...valid, statement: "" }, ["CVE-2026-0001: statement"]],
    ["a far review date", { ...valid, expired_at: "2028-01-01" }, ["CVE-2026-0001: expired_at"]],
    ["no review date", { ...valid, expired_at: undefined }, ["CVE-2026-0001: expired_at"]],
  ])("checks %s", (_name, entry, errors) => {
    expect(ignorePolicyErrors([entry], today)).toEqual(errors);
  });
});

describe("#978 publishing the tested digests", () => {
  const REPOSITORY = "ghcr.io/joe-cole1/rsvp-to-me";

  function fakeTools(root: string) {
    const bin = join(root, "bin");
    mkdirSync(bin);
    const log = join(root, "calls.log");
    const state = join(root, "index.txt");
    writeFileSync(
      join(bin, "skopeo"),
      `#!/usr/bin/env bash
echo "skopeo $*" >> "${log}"
digestfile=""; dest=""
while [ $# -gt 0 ]; do
  case "$1" in --digestfile) digestfile=$2; shift 2 ;; docker://*) dest=$1; shift ;; *) shift ;; esac
done
printf '%s' "\${dest##*@}" > "$digestfile"
`
    );
    writeFileSync(
      join(bin, "docker"),
      `#!/usr/bin/env bash
echo "docker $*" >> "${log}"
if [ "$3" = create ]; then
  for arg in "$@"; do case "$arg" in *@sha256:*) echo "\${arg##*@}" >> "${state}" ;; esac; done
elif [ "$3" = inspect ]; then
  node -e 'const d=require("fs").readFileSync(process.argv[1],"utf8").trim().split("\\n");console.log(JSON.stringify({manifests:d.map((digest)=>({digest}))}))' "${state}"
fi
`
    );
    chmodSync(join(bin, "skopeo"), 0o755);
    chmodSync(join(bin, "docker"), 0o755);
    return { bin, log };
  }

  function promote(root: string, amd64: string, arm64: string, tags: string) {
    const tools = fakeTools(root);
    const result = spawnSync(
      "bash",
      [join(ROOT, "scripts", "promote-candidates.sh"), REPOSITORY, amd64, arm64],
      {
        encoding: "utf8",
        env: {
          ...process.env,
          PATH: `${tools.bin}:${process.env.PATH}`,
          IMAGE_TAGS: tags,
          GITHUB_STEP_SUMMARY: "",
        },
      }
    );
    let calls = "";
    try {
      calls = readFileSync(tools.log, "utf8");
    } catch {
      calls = "";
    }
    return { result, calls };
  }

  it("pushes each scanned archive by digest and tags an index of exactly those digests", () => {
    const root = tempDir("rsvp-978-promote-");
    const amd64 = makeCandidate(root, "amd64");
    const arm64 = makeCandidate(root, "arm64");
    record(amd64);
    record(arm64);
    const { result, calls } = promote(
      root,
      amd64.dir,
      arm64.dir,
      `${REPOSITORY}:2.2.1\n${REPOSITORY}:2.2\n${REPOSITORY}:latest\n`
    );
    expect(result.status, result.stderr).toBe(0);
    expect(calls).toContain(`skopeo copy --quiet --preserve-digests --digestfile`);
    expect(calls).toContain(
      `oci-archive:${amd64.archive} docker://${REPOSITORY}@${amd64.manifestDigest}`
    );
    expect(calls).toContain(
      `oci-archive:${arm64.archive} docker://${REPOSITORY}@${arm64.manifestDigest}`
    );
    expect(calls).toContain(
      `docker buildx imagetools create --tag ${REPOSITORY}:2.2.1 --tag ${REPOSITORY}:2.2 --tag ${REPOSITORY}:latest ${REPOSITORY}@${amd64.manifestDigest} ${REPOSITORY}@${arm64.manifestDigest}`
    );
    expect(calls).not.toMatch(/docker (build|push)\b/);
  });

  it("refuses a candidate that changed after its scan, before pushing anything", () => {
    const root = tempDir("rsvp-978-promote-");
    const amd64 = makeCandidate(root, "amd64");
    const arm64 = makeCandidate(root, "arm64");
    record(amd64);
    const recorded = record(arm64);
    writeFileSync(
      join(arm64.dir, "candidate.json"),
      JSON.stringify({ ...recorded, manifestDigest: `sha256:${"9".repeat(64)}` })
    );
    const { result, calls } = promote(root, amd64.dir, arm64.dir, `${REPOSITORY}:2.2.1`);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("Candidate manifestDigest changed");
    // The amd64 candidate was valid, but nothing is pushed until both are.
    expect(calls).toBe("");
  });

  it("refuses swapped architectures and tags outside the repository", () => {
    const root = tempDir("rsvp-978-promote-");
    const amd64 = makeCandidate(root, "amd64");
    const arm64 = makeCandidate(root, "arm64");
    record(amd64);
    record(arm64);
    const swapped = promote(root, arm64.dir, amd64.dir, `${REPOSITORY}:2.2.1`);
    expect(swapped.result.status).not.toBe(0);
    expect(swapped.result.stderr).toContain("The amd64 candidate is a arm64 image");
    expect(swapped.calls).not.toContain("skopeo");

    const other = promote(
      tempDir("rsvp-978-promote-"),
      amd64.dir,
      arm64.dir,
      "docker.io/someone/else:1"
    );
    expect(other.result.status).not.toBe(0);
    expect(other.result.stderr).toContain("is outside");
    expect(other.calls).toBe("");
  });
});
