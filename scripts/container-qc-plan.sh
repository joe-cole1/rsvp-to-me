#!/usr/bin/env bash
# Select native builds for the checked-out PR test merge.
set -euo pipefail

git rev-parse --verify HEAD^2 >/dev/null

# Compare the tested tree with its base parent. Treat renames as separate
# additions and deletions so moving a container input into docs still builds.
git diff --name-only --no-renames -z HEAD^1 HEAD -- | {
  build=false
  arm64=false
  while IFS= read -r -d '' path; do
    case "$path" in
      docs/*|tests/*|*.md) continue ;;
    esac

    build=true
    case "$path" in
      Dockerfile|.dockerignore|.trivyignore.yaml|.env.example|docker-compose*.yml|package*.json|prisma/*|prisma.config.ts|\
      .github/workflows/container-qc.yml|.github/workflows/release.yml|\
      scripts/container-*|scripts/docker-*|scripts/upgrade-rehearsal*|scripts/promote-candidates.sh|\
      scripts/v3-migrations.cjs|scripts/check-v3-readiness.cjs|scripts/check-login-identities.cjs|lib/delivery-policy.cjs|\
      lib/network-policy.cjs|lib/gateway-policy.cjs|lib/apprise/provider-registry.cjs|\
      scripts/migrate-db.js|scripts/migrate-config-secrets.ts|scripts/pre-migration-backups.cjs)
        arm64=true
        ;;
    esac
  done

  architectures='[]'
  if [[ "$arm64" == true ]]; then
    architectures='["amd64","arm64"]'
  elif [[ "$build" == true ]]; then
    architectures='["amd64"]'
  fi

  printf 'build=%s\narchitectures=%s\n' "$build" "$architectures"
}
