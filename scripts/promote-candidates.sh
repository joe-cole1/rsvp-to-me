#!/usr/bin/env bash
# Publish the release candidates that Container QC built, tested and scanned,
# without rebuilding them (#978). Each architecture's OCI archive is pushed by
# its manifest digest, then the release tags are pointed at an index of exactly
# those two digests.
#
# Usage: IMAGE_TAGS=<one full reference per line> \
#   bash scripts/promote-candidates.sh <repository> <amd64-dir> <arm64-dir>
# Each directory holds candidate.tar and the candidate.json recorded by
# scripts/container-scan.sh. Registry credentials come from `docker login`.
set -Eeuo pipefail

repository=${1:?Pass the image repository, e.g. ghcr.io/owner/name}
repository=${repository,,}
: "${IMAGE_TAGS:?Set IMAGE_TAGS to the release image references}"
script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

# Check the tags and both candidates before pushing anything.
tags=()
while IFS= read -r tag; do
  if [ -n "$tag" ]; then
    case "$tag" in
      "$repository":*) tags+=("$tag") ;;
      *)
        echo "Tag $tag is outside $repository" >&2
        exit 1
        ;;
    esac
  fi
done <<<"$IMAGE_TAGS"
if [ "${#tags[@]}" -eq 0 ]; then
  echo "No release tags to publish" >&2
  exit 1
fi

declare -A digests
for pair in "amd64=${2:?Pass the amd64 candidate directory}" "arm64=${3:?Pass the arm64 candidate directory}"; do
  arch=${pair%%=*}
  dir=${pair#*=}
  layout="$work/$arch"
  mkdir -p "$layout"
  tar -xf "$dir/candidate.tar" -C "$layout"
  # The downloaded archive must be the one that was scanned and tested.
  node "$script_dir/container-candidate.cjs" verify "$layout" "$dir/candidate.tar" "$dir/candidate.json"
  recorded_arch=$(node -p 'require(process.argv[1]).architecture' "$dir/candidate.json")
  if [ "$recorded_arch" != "$arch" ]; then
    echo "The $arch candidate is a $recorded_arch image" >&2
    exit 1
  fi
  digests[$arch]=$(node -p 'require(process.argv[1]).manifestDigest' "$dir/candidate.json")
done

sources=()
for pair in "amd64=$2" "arm64=$3"; do
  arch=${pair%%=*}
  dir=${pair#*=}
  digest=${digests[$arch]}
  skopeo copy --quiet --preserve-digests --digestfile "$work/$arch.pushed" \
    "oci-archive:$dir/candidate.tar" "docker://$repository@$digest"
  if [ "$(cat "$work/$arch.pushed")" != "$digest" ]; then
    echo "The registry stored the $arch image as $(cat "$work/$arch.pushed"), not $digest" >&2
    exit 1
  fi
  sources+=("$repository@$digest")
  echo "Pushed $arch $digest"
done

tag_args=()
for tag in "${tags[@]}"; do tag_args+=(--tag "$tag"); done
docker buildx imagetools create "${tag_args[@]}" "${sources[@]}"

# Every tag must now name an index of exactly the two tested manifests.
expected=$(printf '%s\n' "${sources[@]#*@}" | sort | paste -sd, -)
for tag in "${tags[@]}"; do
  actual=$(docker buildx imagetools inspect --raw "$tag" |
    node -e 'let s="";process.stdin.on("data",(d)=>(s+=d)).on("end",()=>console.log(JSON.parse(s).manifests.map((m)=>m.digest).sort().join(",")))')
  if [ "$actual" != "$expected" ]; then
    echo "$tag points at $actual, expected $expected" >&2
    exit 1
  fi
  echo "Published $tag -> ${sources[*]#*@}"
done

if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then
  {
    echo "### Published the tested image digests"
    echo
    for source in "${sources[@]}"; do echo "- \`$source\`"; done
    for tag in "${tags[@]}"; do echo "- tag \`$tag\`"; done
  } >>"$GITHUB_STEP_SUMMARY"
fi
