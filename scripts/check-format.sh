#!/usr/bin/env bash
# Check source candidates without traversing runtime volumes or modifying files.
set -Eeuo pipefail
cd "$(git rev-parse --show-toplevel)"

# Keep batches below Linux's argument limit, omit deleted tracked paths, and
# skip large .prettierignore-excluded asset/migration trees (e.g. 3,700+ effect
# icons under public/) so Prettier runs in one invocation instead of many.
while IFS= read -r -d '' file; do
  case "$file" in
    public/*|prisma/postgres-migrations/*) continue ;;
  esac
  if [ -e "$file" ]; then
    printf '%s\0' "$file"
  fi
done < <(git ls-files -co --exclude-standard -z) \
  | xargs -0 -r -s 65536 npx prettier --check --ignore-unknown
