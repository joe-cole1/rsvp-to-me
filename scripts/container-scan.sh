#!/usr/bin/env bash
# Scan one release-candidate OCI archive and apply the image CVE gate (#978).
# The archive is the exact image Container QC loads and smoke-tests and that a
# release publishes unchanged, so the scan covers the published bytes.
#
# Usage: bash scripts/container-scan.sh <candidate.tar> <loaded-image> <report-dir> [gate|--report-only]
#   gate (default)  fail on any high or critical finding not accepted in
#                   .trivyignore.yaml
#   --report-only   write the same reports and warn instead of failing
#
# Writes <report-dir>/candidate.json (digests and archive checksum),
# trivy.json (all severities, accepted findings included) and trivy.txt.
set -Eeuo pipefail

# Update the release tag and its multi-architecture index digest together.
TRIVY_IMAGE=aquasec/trivy:0.77.0@sha256:6c905f47039ccead7e05e9c452b9a880e02d5a410d7eb6b70fa71fd9f7f54a36

archive=${1:?Pass the candidate OCI archive}
loaded_image=${2:?Pass the image loaded from that archive}
report_dir=${3:?Pass the report directory}
mode=${4:-gate}
case "$mode" in
  gate | --report-only) ;;
  *)
    echo "Unknown mode: $mode (use gate or --report-only)" >&2
    exit 2
    ;;
esac

script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
repo_root=$(cd -- "$script_dir/.." && pwd)
layout=$(mktemp -d)
trap 'rm -rf "$layout"' EXIT

mkdir -p "$report_dir"
report_dir=$(cd -- "$report_dir" && pwd)
tar -xf "$archive" -C "$layout"

# The image under test must be the archive's image, layer for layer.
node "$script_dir/container-candidate.cjs" check-loaded "$layout" \
  "$(docker image inspect --format '{{json .RootFS.Layers}}' "$loaded_image")"
node "$script_dir/container-candidate.cjs" describe "$layout" "$archive" >"$report_dir/candidate.json"

# Trivy reads the extracted layout read-only and needs only its vulnerability
# database download. Accepted findings stay in the report with their statement.
docker run --rm \
  -v "$layout:/candidate:ro" \
  -v "$repo_root/.trivyignore.yaml:/policy/trivyignore.yaml:ro" \
  -v rsvp-trivy-cache:/root/.cache \
  "$TRIVY_IMAGE" image --quiet --input /candidate --scanners vuln \
  --ignorefile /policy/trivyignore.yaml --show-suppressed \
  --format json >"$report_dir/trivy.json"
docker run --rm -v "$report_dir:/reports:ro" "$TRIVY_IMAGE" \
  convert --quiet --format table /reports/trivy.json >"$report_dir/trivy.txt"

set +e
node "$script_dir/container-candidate.cjs" gate "$report_dir/trivy.json" | tee "$report_dir/gate.txt"
status=${PIPESTATUS[0]}
set -e

if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then
  {
    echo "### Image scan ($(node -p 'require(process.argv[1]).architecture' "$report_dir/candidate.json"))"
    echo
    echo '```'
    cat "$report_dir/candidate.json" "$report_dir/gate.txt"
    echo '```'
  } >>"$GITHUB_STEP_SUMMARY"
fi

case "$status:$mode" in
  0:*) echo "Image CVE gate passed." ;;
  1:--report-only) echo "::warning::High or critical image findings; see the scan report artifact." ;;
  1:gate)
    echo "Image CVE gate failed. Fix the image, or record an accepted finding in .trivyignore.yaml." >&2
    exit 1
    ;;
  *) exit "$status" ;;
esac
