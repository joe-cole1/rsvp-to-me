#!/usr/bin/env bash
#
# setup-cloud-env.sh — shared idempotent cloud environment bootstrap for
# Codex Cloud, Claude Code Cloud, and Antigravity.
#
# Responsibilities:
#   1. Activate/install the Node.js runtime specified by .nvmrc.
#   2. Detect preinstalled Chromium / Playwright browser binaries (persisting CHROMIUM_PATH).
#   3. Persist runtime PATH & env vars at profile/filesystem level (/usr/local/bin symlinks,
#      /etc/profile.d/rsvp-to-me-env.sh, /etc/environment, and idempotent managed blocks in
#      ~/.bashrc, ~/.profile, and $CLAUDE_ENV_FILE) so Codex Cloud's published image retains
#      them and repeated Claude SessionStart hooks never append duplicate lines.
#   4. Run a lockfile+Node-stamped `npm ci` (skipping reinstall when unchanged) and regenerate
#      the Prisma client when missing or stale.
#
# Usage:
#   bash scripts/setup-cloud-env.sh [--force] [--skip-install] [--install-browser]
#
set -Eeuo pipefail

FORCE_INSTALL=0
SKIP_INSTALL=0
INSTALL_BROWSER=0

while [ $# -gt 0 ]; do
  case "$1" in
    --force)
      FORCE_INSTALL=1
      shift
      ;;
    --skip-install)
      SKIP_INSTALL=1
      shift
      ;;
    --install-browser)
      INSTALL_BROWSER=1
      shift
      ;;
    -h|--help)
      cat <<'EOF'
Usage: bash scripts/setup-cloud-env.sh [options]

Options:
  --force            Re-run npm ci even when the lockfile stamp matches
  --skip-install     Persist runtime/browser env only; skip npm ci and prisma generate
  --install-browser  Install Playwright Chromium if no preinstalled browser is detected
  -h, --help         Show this help
EOF
      exit 0
      ;;
    *)
      echo "Error: unknown option '$1'" >&2
      exit 2
      ;;
  esac
done

REPO_ROOT="$(git rev-parse --show-toplevel 2>/dev/null || pwd)"
cd "$REPO_ROOT"

if [ -r "scripts/lib/net-retry.sh" ]; then
  # shellcheck source=scripts/lib/net-retry.sh
  . scripts/lib/net-retry.sh
fi

export TMPDIR=/tmp
export TMP=/tmp
export TEMP=/tmp

# ---- 1. Resolve and activate the .nvmrc Node runtime ----
REQUIRED_NODE=""
if [ -r ".nvmrc" ]; then
  REQUIRED_NODE="$(tr -d '[:space:]' < .nvmrc)"
  REQUIRED_NODE="v${REQUIRED_NODE#v}"
fi

RESOLVED_NVM_DIR=""
for candidate in "${NVM_DIR:-}" "$HOME/.nvm" "/opt/nvm" "/usr/local/nvm"; do
  if [ -n "$candidate" ] && [ -s "$candidate/nvm.sh" ]; then
    RESOLVED_NVM_DIR="$candidate"
    break
  fi
done

ACTIVE_NODE="$(node --version 2>/dev/null || true)"
if [ -n "$REQUIRED_NODE" ] && [ "$ACTIVE_NODE" != "$REQUIRED_NODE" ]; then
  if [ -n "$RESOLVED_NVM_DIR" ]; then
    export NVM_DIR="$RESOLVED_NVM_DIR"
    # shellcheck disable=SC1091
    . "$NVM_DIR/nvm.sh" --no-use >/dev/null 2>&1 || true
    if command -v nvm >/dev/null 2>&1; then
      if ! nvm use --silent "$REQUIRED_NODE" >/dev/null 2>&1; then
        echo "[setup-cloud-env] Installing Node ${REQUIRED_NODE} via nvm..."
        if nvm install "$REQUIRED_NODE" >/dev/null 2>&1; then
          nvm use --silent "$REQUIRED_NODE" >/dev/null 2>&1 || true
        else
          echo "[setup-cloud-env] Warning: could not install Node ${REQUIRED_NODE} (offline?); continuing with ${ACTIVE_NODE:-none}." >&2
        fi
      fi
      if [ "$(node --version 2>/dev/null || true)" = "$REQUIRED_NODE" ]; then
        nvm alias default "$REQUIRED_NODE" >/dev/null 2>&1 || true
      fi
    fi
  else
    echo "[setup-cloud-env] Warning: active Node is ${ACTIVE_NODE:-missing}, expected ${REQUIRED_NODE}, and nvm was not found." >&2
  fi
fi

command -v node >/dev/null 2>&1 || {
  echo "[setup-cloud-env] Error: node is not available on PATH." >&2
  exit 1
}

NODE_BIN_PATH="$(command -v node)"
NODE_BIN_DIR="$(dirname "$NODE_BIN_PATH")"
ACTIVE_NODE="$(node --version)"
case ":${PATH}:" in
  *":${NODE_BIN_DIR}:"*) ;;
  *) export PATH="${NODE_BIN_DIR}:${PATH}" ;;
esac

# ---- 2. Detect preinstalled Chromium / Playwright browser binary ----
detect_chromium() {
  if [ -n "${CHROMIUM_PATH:-}" ] && [ -x "${CHROMIUM_PATH}" ]; then
    printf '%s\n' "$CHROMIUM_PATH"
    return 0
  fi

  local cache_root found=""
  for cache_root in "${PLAYWRIGHT_BROWSERS_PATH:-}" "$HOME/.cache/ms-playwright" "/opt/pw-browsers" "/root/.cache/ms-playwright"; do
    if [ -n "$cache_root" ] && [ -d "$cache_root" ]; then
      found="$(find "$cache_root" -maxdepth 4 -type f \( -name 'chrome' -o -name 'headless_shell' -o -name 'chromium' \) -perm -u+x 2>/dev/null | sort -r | head -n 1 || true)"
      if [ -n "$found" ]; then
        printf '%s\n' "$found"
        return 0
      fi
    fi
  done

  local bin_candidate
  for bin_candidate in /usr/bin/chromium /usr/bin/chromium-browser /usr/bin/google-chrome /usr/bin/google-chrome-stable; do
    if [ -x "$bin_candidate" ]; then
      printf '%s\n' "$bin_candidate"
      return 0
    fi
  done

  return 1
}

DETECTED_CHROMIUM="$(detect_chromium || true)"
if [ -n "$DETECTED_CHROMIUM" ]; then
  export CHROMIUM_PATH="$DETECTED_CHROMIUM"
fi

# ---- 3. Persist runtime PATH and env vars across future shells ----
MARKER_START="# >>> rsvp-to-me-cloud-env >>>"
MARKER_END="# <<< rsvp-to-me-cloud-env <<<"

build_env_block() {
  printf '%s\n' "$MARKER_START"
  printf 'export TMPDIR=/tmp TMP=/tmp TEMP=/tmp\n'
  if [ -n "$RESOLVED_NVM_DIR" ]; then
    printf 'export NVM_DIR=%q\n' "$RESOLVED_NVM_DIR"
  fi
  printf 'case ":$PATH:" in\n'
  printf '  *:%q:*) ;;\n' "$NODE_BIN_DIR"
  printf '  *) export PATH=%q:"$PATH" ;;\n' "$NODE_BIN_DIR"
  printf 'esac\n'
  if [ -n "$DETECTED_CHROMIUM" ]; then
    printf 'export CHROMIUM_PATH=%q\n' "$DETECTED_CHROMIUM"
  fi
  printf '%s\n' "$MARKER_END"
}

upsert_managed_block() {
  local target="$1"
  local parent
  parent="$(dirname "$target")"
  [ -d "$parent" ] || mkdir -p "$parent" 2>/dev/null || return 0
  if [ -e "$target" ] && [ ! -w "$target" ]; then
    return 0
  fi
  if [ ! -e "$target" ] && [ ! -w "$parent" ]; then
    return 0
  fi

  local block_file tmp_file
  block_file="$(mktemp)"
  tmp_file="$(mktemp)"
  build_env_block >"$block_file"

  if [ -f "$target" ]; then
    awk -v start="$MARKER_START" -v end="$MARKER_END" '
      $0 == start { in_block = 1; next }
      $0 == end   { in_block = 0; next }
      !in_block   { print }
    ' "$target" >"$tmp_file"
  fi

  # Ensure trailing newline before appending managed block when file is non-empty
  if [ -s "$tmp_file" ] && [ -n "$(tail -c 1 "$tmp_file" 2>/dev/null || true)" ]; then
    printf '\n' >>"$tmp_file"
  fi
  cat "$block_file" >>"$tmp_file"
  mv "$tmp_file" "$target"
  rm -f "$block_file"
}

# 3a. /usr/local/bin symlinks (persists in Codex Cloud published containers even for non-login shells)
BIN_LINK_DIR="${RSVP_CLOUD_BIN_DIR:-/usr/local/bin}"
if [ -d "$BIN_LINK_DIR" ] && [ -w "$BIN_LINK_DIR" ] && [ "$NODE_BIN_DIR" != "$BIN_LINK_DIR" ]; then
  for tool in node npm npx corepack; do
    if [ -x "${NODE_BIN_DIR}/${tool}" ]; then
      ln -sf "${NODE_BIN_DIR}/${tool}" "${BIN_LINK_DIR}/${tool}" 2>/dev/null || true
    fi
  done
fi

# 3b. /etc/profile.d script (login shells)
PROFILE_D_FILE="${RSVP_CLOUD_PROFILE_D_FILE:-/etc/profile.d/rsvp-to-me-env.sh}"
PROFILE_D_DIR="$(dirname "$PROFILE_D_FILE")"
if [ -d "$PROFILE_D_DIR" ] && [ -w "$PROFILE_D_DIR" ]; then
  if [ ! -e "$PROFILE_D_FILE" ] || [ -w "$PROFILE_D_FILE" ]; then
    build_env_block >"$PROFILE_D_FILE"
    chmod 0644 "$PROFILE_D_FILE" 2>/dev/null || true
  fi
fi

# 3c. /etc/environment (PAM / non-login sessions)
ETC_ENV_FILE="${RSVP_CLOUD_ETC_ENV_FILE:-/etc/environment}"
if [ -f "$ETC_ENV_FILE" ] && [ -w "$ETC_ENV_FILE" ]; then
  node - "$ETC_ENV_FILE" "$NODE_BIN_DIR" "$DETECTED_CHROMIUM" <<'NODE'
const fs = require("node:fs");
const [envFile, nodeBinDir, chromiumPath] = process.argv.slice(2);
const lines = fs.readFileSync(envFile, "utf8").split(/\r?\n/);
const out = [];
let seenPath = false;
let seenTmp = false;
let seenChromium = false;

for (const raw of lines) {
  if (/^PATH=/.test(raw)) {
    seenPath = true;
    const stripped = raw.slice(5).replace(/^"|"$/g, "");
    const parts = stripped.split(":").filter(Boolean);
    if (!parts.includes(nodeBinDir)) {
      parts.unshift(nodeBinDir);
    }
    out.push(`PATH="${parts.join(":")}"`);
  } else if (/^TMPDIR=/.test(raw)) {
    seenTmp = true;
    out.push('TMPDIR="/tmp"');
  } else if (/^CHROMIUM_PATH=/.test(raw)) {
    seenChromium = true;
    if (chromiumPath) out.push(`CHROMIUM_PATH="${chromiumPath}"`);
  } else if (raw !== "") {
    out.push(raw);
  }
}

if (!seenPath) out.push(`PATH="${nodeBinDir}:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"`);
if (!seenTmp) out.push('TMPDIR="/tmp"');
if (chromiumPath && !seenChromium) out.push(`CHROMIUM_PATH="${chromiumPath}"`);

fs.writeFileSync(envFile, `${out.join("\n")}\n`, "utf8");
NODE
fi

# 3d. User shell profiles & Claude Code SessionStart env file (idempotent marker blocks)
upsert_managed_block "${RSVP_CLOUD_BASHRC:-$HOME/.bashrc}"
upsert_managed_block "${RSVP_CLOUD_PROFILE:-$HOME/.profile}"
if [ -n "${CLAUDE_ENV_FILE:-}" ]; then
  upsert_managed_block "$CLAUDE_ENV_FILE"
fi

# ---- 4. Lockfile-stamped dependency install & Prisma generation ----
DEPS_STATUS="skipped (--skip-install)"
if [ "$SKIP_INSTALL" -eq 0 ] && [ -f "package-lock.json" ]; then
  STAMP_FILE="node_modules/.rsvp-cloud-setup-stamp"
  LOCK_HASH="$(node -e '
    const crypto = require("node:crypto");
    const fs = require("node:fs");
    const h = crypto.createHash("sha256");
    h.update(fs.readFileSync("package-lock.json"));
    h.update("\n");
    h.update(process.version);
    process.stdout.write(h.digest("hex"));
  ')"

  CURRENT_STAMP=""
  [ -r "$STAMP_FILE" ] && CURRENT_STAMP="$(tr -d '[:space:]' < "$STAMP_FILE")"

  if [ "$FORCE_INSTALL" -eq 0 ] && [ -d "node_modules" ] && [ "$CURRENT_STAMP" = "$LOCK_HASH" ]; then
    DEPS_STATUS="up to date (lockfile stamp matched)"
  else
    echo "[setup-cloud-env] Installing locked dependencies (npm ci)..."
    if declare -F net_retry >/dev/null 2>&1; then
      net_retry npm ci --no-audit --no-fund
    else
      npm ci --no-audit --no-fund
    fi
    printf '%s\n' "$LOCK_HASH" >"$STAMP_FILE"
    DEPS_STATUS="installed (npm ci)"
  fi

  # Regenerate Prisma client when missing or older than prisma/schema.prisma
  if [ -f "prisma/schema.prisma" ] && [ -x "node_modules/.bin/prisma" ]; then
    prisma_marker=""
    for candidate in "app/generated/prisma/client.ts" "app/generated/prisma/index.js" "app/generated/prisma/default.js"; do
      if [ -f "$candidate" ]; then
        prisma_marker="$candidate"
        break
      fi
    done
    if [ -z "$prisma_marker" ] || [ "prisma/schema.prisma" -nt "$prisma_marker" ]; then
      echo "[setup-cloud-env] Generating Prisma client..."
      npm run db:generate >/dev/null
    fi
  fi
fi

# ---- 5. Optional Playwright browser install when explicitly requested ----
if [ "$INSTALL_BROWSER" -eq 1 ] && [ -z "$DETECTED_CHROMIUM" ] && [ -x "node_modules/.bin/playwright" ]; then
  echo "[setup-cloud-env] Installing Playwright Chromium..."
  if declare -F net_retry >/dev/null 2>&1; then
    net_retry npx playwright install chromium
  else
    npx playwright install chromium
  fi
  DETECTED_CHROMIUM="$(detect_chromium || true)"
  if [ -n "$DETECTED_CHROMIUM" ]; then
    export CHROMIUM_PATH="$DETECTED_CHROMIUM"
    upsert_managed_block "${RSVP_CLOUD_BASHRC:-$HOME/.bashrc}"
    upsert_managed_block "${RSVP_CLOUD_PROFILE:-$HOME/.profile}"
    [ -n "${CLAUDE_ENV_FILE:-}" ] && upsert_managed_block "$CLAUDE_ENV_FILE"
  fi
fi

printf '[setup-cloud-env] node=%s (required=%s) deps=%s chromium=%s\n' \
  "$ACTIVE_NODE" "${REQUIRED_NODE:-any}" "$DEPS_STATUS" "${DETECTED_CHROMIUM:-not-found}"
