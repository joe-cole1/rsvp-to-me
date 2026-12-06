/* eslint-disable @typescript-eslint/no-require-imports */
// Release candidates are OCI archives: Container QC loads, smoke-tests and scans
// one archive per architecture, and the Release workflow pushes those same bytes
// by digest. This module describes an extracted archive, checks that a loaded
// image and a downloaded archive are the ones that were tested, and applies the
// image CVE gate to a Trivy report (#978).
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const GATED_SEVERITIES = new Set(["HIGH", "CRITICAL"]);
const DIGEST = /^sha256:[a-f0-9]{64}$/;

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

function blobPath(layoutDir, digest) {
  if (!DIGEST.test(digest)) throw new Error(`Unexpected digest: ${digest}`);
  return path.join(layoutDir, "blobs", "sha256", digest.slice("sha256:".length));
}

function readBlob(layoutDir, digest) {
  const bytes = fs.readFileSync(blobPath(layoutDir, digest));
  const actual = `sha256:${crypto.createHash("sha256").update(bytes).digest("hex")}`;
  if (actual !== digest) throw new Error(`Blob ${digest} does not match its content (${actual})`);
  return JSON.parse(bytes.toString("utf8"));
}

function sha256File(file) {
  return `sha256:${crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex")}`;
}

// A candidate holds exactly one platform image: no attestation or second
// platform can ride along into the published index.
function describeLayout(layoutDir) {
  const index = readJson(path.join(layoutDir, "index.json"));
  const manifests = index.manifests ?? [];
  if (manifests.length !== 1) {
    throw new Error(`Expected exactly one image manifest, found ${manifests.length}`);
  }
  const [descriptor] = manifests;
  if (descriptor.mediaType !== "application/vnd.oci.image.manifest.v1+json") {
    throw new Error(`Expected an OCI image manifest, found ${descriptor.mediaType}`);
  }
  const manifest = readBlob(layoutDir, descriptor.digest);
  const config = readBlob(layoutDir, manifest.config.digest);
  if (config.os !== "linux" || !config.architecture) {
    throw new Error("The candidate image must declare linux and an architecture");
  }
  return {
    architecture: config.architecture,
    manifestDigest: descriptor.digest,
    configDigest: manifest.config.digest,
    diffIds: config.rootfs?.diff_ids ?? [],
  };
}

// docker load may store the image differently, but its uncompressed layers
// must be the archive's layers in the same order.
function assertLoadedLayers(candidate, loadedLayers) {
  if (JSON.stringify(loadedLayers) !== JSON.stringify(candidate.diffIds)) {
    throw new Error("The loaded image's layers differ from the candidate archive");
  }
}

// The archive downloaded for publication must be the one that was scanned.
function assertSameCandidate(recorded, archiveSha256, described) {
  for (const [field, actual] of [
    ["archiveSha256", archiveSha256],
    ["manifestDigest", described.manifestDigest],
    ["configDigest", described.configDigest],
    ["architecture", described.architecture],
  ]) {
    if (recorded[field] !== actual) {
      throw new Error(`Candidate ${field} changed: scanned ${recorded[field]}, received ${actual}`);
    }
  }
}

// Accepted findings live in .trivyignore.yaml, which Trivy applies; with
// --show-suppressed they stay in the report with their recorded statement.
function gateFindings(report) {
  const blocking = [];
  const accepted = [];
  for (const result of report.Results ?? []) {
    for (const vulnerability of result.Vulnerabilities ?? []) {
      if (!GATED_SEVERITIES.has(vulnerability.Severity)) continue;
      blocking.push({
        id: vulnerability.VulnerabilityID,
        severity: vulnerability.Severity,
        package: `${vulnerability.PkgName}@${vulnerability.InstalledVersion}`,
        target: result.Target,
        fixedVersion: vulnerability.FixedVersion || "",
      });
    }
    for (const finding of result.ExperimentalModifiedFindings ?? []) {
      const severity = finding.Finding?.Severity;
      if (!GATED_SEVERITIES.has(severity)) continue;
      accepted.push({
        id: finding.Finding?.VulnerabilityID,
        severity,
        package: `${finding.Finding?.PkgName}@${finding.Finding?.InstalledVersion}`,
        statement: finding.Statement ?? "",
      });
    }
  }
  return { blocking, accepted };
}

function main(argv) {
  const [command, ...args] = argv;
  if (command === "describe") {
    const [layoutDir, archive] = args;
    const described = describeLayout(layoutDir);
    const { diffIds, ...summary } = described;
    process.stdout.write(
      `${JSON.stringify({ ...summary, layers: diffIds.length, archiveSha256: sha256File(archive) }, null, 2)}\n`
    );
    return 0;
  }
  if (command === "check-loaded") {
    const [layoutDir, loadedLayersJson] = args;
    assertLoadedLayers(describeLayout(layoutDir), JSON.parse(loadedLayersJson));
    return 0;
  }
  if (command === "verify") {
    const [layoutDir, archive, candidateJson] = args;
    assertSameCandidate(readJson(candidateJson), sha256File(archive), describeLayout(layoutDir));
    return 0;
  }
  if (command === "gate") {
    const [reportJson] = args;
    const { blocking, accepted } = gateFindings(readJson(reportJson));
    for (const item of accepted) {
      console.log(`Accepted ${item.severity} ${item.id} in ${item.package}: ${item.statement}`);
    }
    for (const item of blocking) {
      const fix = item.fixedVersion ? `fixed in ${item.fixedVersion}` : "no fix released";
      console.log(
        `Blocking ${item.severity} ${item.id} in ${item.package} (${item.target}; ${fix})`
      );
    }
    console.log(
      `${blocking.length} blocking and ${accepted.length} accepted high/critical findings.`
    );
    return blocking.length === 0 ? 0 : 1;
  }
  throw new Error("Usage: container-candidate.cjs describe|check-loaded|verify|gate <arguments>");
}

if (require.main === module) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    console.error(`[container-candidate] ${error.message}`);
    process.exitCode = 2;
  }
}

module.exports = { assertLoadedLayers, assertSameCandidate, describeLayout, gateFindings };
