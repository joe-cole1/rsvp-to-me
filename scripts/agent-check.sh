#!/usr/bin/env bash
#
# agent-check.sh — deterministic, quiet 3-tier verification wrapper for AI coding agents.
#
# Tiers:
#   scripts/agent-check.sh                       Tier 1: parallel static gates (incl. Prettier) + git-diff targeted tests
#   scripts/agent-check.sh --e2e <specs...>      Tier 2: static gates + unit tests + targeted Playwright specs (--max-failures=3)
#   scripts/agent-check.sh --integration <f...>  Tier 2: static gates + unit tests + targeted integration tests (--bail=3)
#   scripts/agent-check.sh --preflight           Tier 3: git diff --check, static gates, coverage, components, build, tsc, DB/E2E
#   scripts/agent-check.sh --preflight --full-e2e  Tier 3 with forced full E2E suite (same as --full)
#
# Options:
#   --timeout <seconds>   Per-step timeout override (default varies by step; exits 124 on timeout)
#   --base <git-ref>      Base ref for diff targeting (default: origin/main or main)
#   -h, --help            Show usage
#
set -Eeuo pipefail

usage() {
  cat <<'EOF'
Usage: scripts/agent-check.sh [options]

Tiers:
  (default)                   Parallel static gates (format, lint, typecheck, shell-syntax) + git-diff targeted tests
  --e2e <specs...>            Static gates + unit tests + targeted Playwright specs (--max-failures=3)
  --integration <files...>    Static gates + unit tests + targeted Postgres integration tests (--bail=3)
  --preflight                 Full preflight (diff --check, format, lint, coverage, components, build, tsc, DB/E2E)
  --full, --full-e2e          Preflight with forced full E2E suite (first-run setup + E2E + Turnstile CSP)

Options:
  --timeout <seconds>         Override bounded timeout for every step (exits 124 on timeout)
  --base <git-ref>            Base git ref for diff targeting (default: auto origin/main or main)
  -h, --help                  Show this help
EOF
}

# ---- Parse CLI arguments before changing directory so relative paths resolve cleanly ----
TIER="iteration"
FORCE_FULL_E2E=0
EXPLICIT_TIMEOUT=""
BASE_REF=""
E2E_SPECS=()
INTEGRATION_FILES=()

while [ $# -gt 0 ]; do
  case "$1" in
    -h|--help)
      usage
      exit 0
      ;;
    --preflight)
      TIER="preflight"
      shift
      ;;
    --full|--full-e2e)
      TIER="preflight"
      FORCE_FULL_E2E=1
      shift
      ;;
    --e2e)
      if [ "$TIER" = "preflight" ]; then
        echo "Error: --e2e cannot be combined with --preflight/--full-e2e." >&2
        exit 2
      fi
      TIER="e2e"
      shift
      spec_count=0
      while [ $# -gt 0 ] && [[ "$1" != -* ]]; do
        E2E_SPECS+=("$1")
        spec_count=$((spec_count + 1))
        shift
      done
      if [ "$spec_count" -eq 0 ]; then
        echo "Error: --e2e requires at least one spec file path." >&2
        exit 2
      fi
      ;;
    --integration)
      if [ "$TIER" = "preflight" ]; then
        echo "Error: --integration cannot be combined with --preflight/--full-e2e." >&2
        exit 2
      fi
      [ "$TIER" = "iteration" ] && TIER="integration"
      shift
      int_count=0
      while [ $# -gt 0 ] && [[ "$1" != -* ]]; do
        INTEGRATION_FILES+=("$1")
        int_count=$((int_count + 1))
        shift
      done
      if [ "$int_count" -eq 0 ]; then
        echo "Error: --integration requires at least one test file path." >&2
        exit 2
      fi
      ;;
    --timeout)
      if [ $# -lt 2 ] || ! [[ "$2" =~ ^[1-9][0-9]*$ ]]; then
        echo "Error: --timeout requires a positive integer number of seconds." >&2
        exit 2
      fi
      EXPLICIT_TIMEOUT="$2"
      shift 2
      ;;
    --base)
      if [ $# -lt 2 ] || [ -z "$2" ]; then
        echo "Error: --base requires a git ref." >&2
        exit 2
      fi
      BASE_REF="$2"
      shift 2
      ;;
    *)
      echo "Error: unknown argument '$1'. Run 'scripts/agent-check.sh --help' for usage." >&2
      exit 2
      ;;
  esac
done

REPO_ROOT="$(git rev-parse --show-toplevel)"
cd "$REPO_ROOT"

# Validate every explicit file argument upfront (exit 2 on missing path).
if [ "${#E2E_SPECS[@]}" -gt 0 ]; then
  for spec in "${E2E_SPECS[@]}"; do
    if [ ! -e "$spec" ]; then
      echo "Error: E2E spec not found: $spec" >&2
      exit 2
    fi
  done
fi
if [ "${#INTEGRATION_FILES[@]}" -gt 0 ]; then
  for file in "${INTEGRATION_FILES[@]}"; do
    if [ ! -e "$file" ]; then
      echo "Error: integration test file not found: $file" >&2
      exit 2
    fi
  done
fi

# ---- Runtime & temp-dir hygiene ----
export TMPDIR=/tmp
export TMP=/tmp
export TEMP=/tmp

# Keep an active Node runtime that already matches .nvmrc (or when nvm is absent);
# otherwise load nvm with --no-use and select .nvmrc.
select_node_runtime() {
  local required_node="" active_node="" nvm_candidate=""
  if [ -r ".nvmrc" ]; then
    required_node="$(tr -d '[:space:]' < .nvmrc)"
    required_node="v${required_node#v}"
  fi
  active_node="$(node --version 2>/dev/null || true)"
  if [ -n "$required_node" ] && [ "$active_node" != "$required_node" ]; then
    for nvm_candidate in "${NVM_DIR:-}" "$HOME/.nvm" "/opt/nvm" "/usr/local/nvm"; do
      if [ -n "$nvm_candidate" ] && [ -s "$nvm_candidate/nvm.sh" ]; then
        export NVM_DIR="$nvm_candidate"
        # shellcheck disable=SC1091
        . "$NVM_DIR/nvm.sh" --no-use >/dev/null 2>&1 || true
        if command -v nvm >/dev/null 2>&1; then
          nvm use --silent >/dev/null 2>&1 || true
        fi
        break
      fi
    done
  fi
  command -v node >/dev/null 2>&1 || {
    echo "Error: node not found on PATH. Run 'bash scripts/setup-cloud-env.sh' first." >&2
    exit 1
  }
}

select_node_runtime

HELPER="scripts/lib/agent-check-helper.cjs"
[ -r "$HELPER" ] || { echo "Error: missing helper $HELPER" >&2; exit 1; }

# ---- Logging & ephemeral resource cleanup ----
LOG_DIR="$(mktemp -d /tmp/rsvp-to-me-check-XXXXXX)"
START_MS="$(node -e 'process.stdout.write(String(Date.now()))')"

PG_CONTAINER=""
SERVER_PID=""
SERVER_PGID=""

cleanup() {
  local ec=$?
  trap - EXIT INT TERM
  if [ -n "$SERVER_PID" ] && [ -n "$SERVER_PGID" ] && [ -r "scripts/lib/preflight-process-group.sh" ]; then
    # shellcheck source=scripts/lib/preflight-process-group.sh
    . scripts/lib/preflight-process-group.sh
    preflight_terminate_process_group "$SERVER_PID" "$SERVER_PGID" >/dev/null 2>&1 || true
  fi
  if [ -n "$PG_CONTAINER" ]; then
    docker rm -f "$PG_CONTAINER" >/dev/null 2>&1 || true
  fi
  exit "$ec"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

# Default bounded timeouts (seconds); overridden by --timeout or AGENT_CHECK_STEP_TIMEOUT.
step_timeout_for() {
  local kind="$1"
  if [ -n "$EXPLICIT_TIMEOUT" ]; then
    printf '%s' "$EXPLICIT_TIMEOUT"
    return
  fi
  if [ -n "${AGENT_CHECK_STEP_TIMEOUT:-}" ]; then
    printf '%s' "$AGENT_CHECK_STEP_TIMEOUT"
    return
  fi
  case "$kind" in
    static)      printf '180' ;;
    unit)        printf '300' ;;
    build)       printf '360' ;;
    integration) printf '600' ;;
    e2e)         printf '600' ;;
    *)           printf '300' ;;
  esac
}

now_ms() {
  node -e 'process.stdout.write(String(Date.now()))'
}

format_duration() {
  local ms="$1"
  node -e 'process.stdout.write((Number(process.argv[1]) / 1000).toFixed(1) + "s")' "$ms"
}

# Run a command with bounded timeout, cleared NODE_TEST_CONTEXT, and log capture.
# Returns exact exit code (124 on timeout).
run_bounded() {
  local timeout_sec="$1"
  local log_file="$2"
  shift 2

  local ec=0
  if command -v timeout >/dev/null 2>&1; then
    timeout -s TERM -k 5 "$timeout_sec" env -u NODE_TEST_CONTEXT "$@" >"$log_file" 2>&1 || ec=$?
  else
    env -u NODE_TEST_CONTEXT "$@" >"$log_file" 2>&1 || ec=$?
  fi
  return "$ec"
}

# Step result tracking
STEP_ORDER=()
record_step_meta() {
  local name="$1" state="$2" ec="$3" dur_ms="$4" detail="$5" json_file="$6" kind="$7"
  printf '%s\t%s\t%s\t%s\t%s\t%s\t%s\n' \
    "$name" "$state" "$ec" "$dur_ms" "$detail" "$json_file" "$kind" \
    >"$LOG_DIR/${name}.meta"
}

add_step() {
  STEP_ORDER+=("$1")
}

run_step_sync() {
  local name="$1" timeout_kind="$2" json_file="$3" parse_kind="$4" detail_note="$5"
  shift 5
  add_step "$name"
  local t0 t1 ec=0 log_file="$LOG_DIR/${name}.log" timeout_sec
  timeout_sec="$(step_timeout_for "$timeout_kind")"
  t0="$(now_ms)"
  run_bounded "$timeout_sec" "$log_file" "$@" || ec=$?
  t1="$(now_ms)"
  local dur_ms=$((t1 - t0))
  local state="PASS"
  [ "$ec" -ne 0 ] && state="FAIL"
  record_step_meta "$name" "$state" "$ec" "$dur_ms" "$detail_note" "$json_file" "$parse_kind"
  return 0
}

run_step_bg() {
  local name="$1" timeout_kind="$2" json_file="$3" parse_kind="$4" detail_note="$5"
  shift 5
  add_step "$name"
  (
    local t0 t1 ec=0 log_file="$LOG_DIR/${name}.log" timeout_sec
    timeout_sec="$(step_timeout_for "$timeout_kind")"
    t0="$(now_ms)"
    run_bounded "$timeout_sec" "$log_file" "$@" || ec=$?
    t1="$(now_ms)"
    local dur_ms=$((t1 - t0))
    local state="PASS"
    [ "$ec" -ne 0 ] && state="FAIL"
    record_step_meta "$name" "$state" "$ec" "$dur_ms" "$detail_note" "$json_file" "$parse_kind"
  ) &
  BG_PIDS+=("$!")
}

record_skip() {
  local name="$1" reason="$2"
  add_step "$name"
  record_step_meta "$name" "SKIP" "0" "0" "$reason" "" ""
}

wait_bg_steps() {
  local pid
  for pid in "${BG_PIDS[@]:-}"; do
    [ -n "$pid" ] && wait "$pid" || true
  done
  BG_PIDS=()
}

# ---- Build git-diff target plan ----
PLAN_FILE="$LOG_DIR/plan.json"
PLAN_ARGS=(plan-targets)
[ -n "$BASE_REF" ] && PLAN_ARGS+=(--base "$BASE_REF")
node "$HELPER" "${PLAN_ARGS[@]}" >"$PLAN_FILE"

plan_field() {
  node -e '
    const fs = require("node:fs");
    const data = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
    const key = process.argv[2];
    const val = data[key];
    if (Array.isArray(val)) {
      process.stdout.write(val.join("\n"));
    } else if (typeof val === "boolean") {
      process.stdout.write(val ? "1" : "0");
    } else {
      process.stdout.write(String(val ?? ""));
    }
  ' "$PLAN_FILE" "$1"
}

UNIT_MODE="$(plan_field unitMode)"
FALLBACK_REASON="$(plan_field fallbackReason)"
COMPONENT_MODE="$(plan_field componentMode)"
COMPONENT_REASON="$(plan_field componentReason)"
E2E_ESCALATION="$(plan_field e2eEscalation)"

mapfile -t UNIT_TARGETS < <(plan_field unitTests)
mapfile -t COMPONENT_TARGETS < <(plan_field componentTests)
mapfile -t SHELL_SCRIPTS < <(plan_field shellScripts)

# Ensure Prisma client is generated when prisma CLI is installed and client is missing/stale.
ensure_prisma_client() {
  if [ ! -f "prisma/schema.prisma" ] || [ ! -x "node_modules/.bin/prisma" ]; then
    return 0
  fi
  local generated_marker=""
  for candidate in "app/generated/prisma/client.ts" "app/generated/prisma/index.js" "app/generated/prisma/default.js"; do
    if [ -f "$candidate" ]; then
      generated_marker="$candidate"
      break
    fi
  done
  if [ -z "$generated_marker" ] || [ "prisma/schema.prisma" -nt "$generated_marker" ]; then
    run_step_sync "prisma-gen" "static" "" "" "generate Prisma client" npm run db:generate
  fi
}

# Parse JSON summary & enforce anti-zero-test invariant on Vitest steps.
finalize_vitest_step() {
  local name="$1" mode_label="$2"
  local meta_file="$LOG_DIR/${name}.meta"
  local state ec dur_ms detail json_file kind
  IFS=$'\t' read -r _ state ec dur_ms detail json_file kind <"$meta_file"
  local parsed_json
  parsed_json="$(node "$HELPER" parse-vitest "$json_file")"
  local parsed total passed failed skipped
  parsed="$(node -e 'const d=JSON.parse(process.argv[1]); process.stdout.write(d.parsed?"1":"0")' "$parsed_json")"
  if [ "$parsed" = "1" ]; then
    total="$(node -e 'const d=JSON.parse(process.argv[1]); process.stdout.write(String(d.total))' "$parsed_json")"
    passed="$(node -e 'const d=JSON.parse(process.argv[1]); process.stdout.write(String(d.passed))' "$parsed_json")"
    failed="$(node -e 'const d=JSON.parse(process.argv[1]); process.stdout.write(String(d.failed))' "$parsed_json")"
    skipped="$(node -e 'const d=JSON.parse(process.argv[1]); process.stdout.write(String(d.skipped))' "$parsed_json")"
    if [ "$ec" -eq 0 ] && [ "$total" -eq 0 ]; then
      state="FAIL"
      ec=1
      detail="0 tests executed — refusing to report PASS (${mode_label})"
      printf '\nError: 0 tests executed in step %s (%s).\n' "$name" "$mode_label" >>"$LOG_DIR/${name}.log"
    else
      detail="${passed} passed, ${failed} failed, ${skipped} skipped [${mode_label}]"
    fi
    record_step_meta "$name" "$state" "$ec" "$dur_ms" "$detail" "$json_file" "$kind"
  fi
}

finalize_playwright_step() {
  local name="$1" mode_label="$2"
  local meta_file="$LOG_DIR/${name}.meta"
  local state ec dur_ms detail json_file kind
  IFS=$'\t' read -r _ state ec dur_ms detail json_file kind <"$meta_file"
  local parsed_json
  parsed_json="$(node "$HELPER" parse-playwright "$json_file")"
  local parsed total passed failed skipped
  parsed="$(node -e 'const d=JSON.parse(process.argv[1]); process.stdout.write(d.parsed?"1":"0")' "$parsed_json")"
  if [ "$parsed" = "1" ]; then
    total="$(node -e 'const d=JSON.parse(process.argv[1]); process.stdout.write(String(d.total))' "$parsed_json")"
    passed="$(node -e 'const d=JSON.parse(process.argv[1]); process.stdout.write(String(d.passed))' "$parsed_json")"
    failed="$(node -e 'const d=JSON.parse(process.argv[1]); process.stdout.write(String(d.failed))' "$parsed_json")"
    skipped="$(node -e 'const d=JSON.parse(process.argv[1]); process.stdout.write(String(d.skipped))' "$parsed_json")"
    if [ "$ec" -eq 0 ] && [ "$total" -eq 0 ]; then
      state="FAIL"
      ec=1
      detail="0 specs executed — refusing to report PASS (${mode_label})"
      printf '\nError: 0 Playwright tests executed in step %s (%s).\n' "$name" "$mode_label" >>"$LOG_DIR/${name}.log"
    else
      detail="${passed} passed, ${failed} failed, ${skipped} skipped [${mode_label}]"
    fi
    record_step_meta "$name" "$state" "$ec" "$dur_ms" "$detail" "$json_file" "$kind"
  fi
}

# Run unit tests (targeted with anti-zero-test fallback to full suite).
run_unit_suite() {
  local with_coverage="$1"
  local json_file="$LOG_DIR/unit.json"

  if [ "$with_coverage" = "1" ]; then
    run_step_sync "unit" "unit" "$json_file" "vitest" "full + coverage" \
      env SESSION_SECRET="${SESSION_SECRET:-agent-check-secret-must-be-at-least-32-chars}" \
      NEXT_PUBLIC_APP_URL="${NEXT_PUBLIC_APP_URL:-http://localhost:3000}" \
      npm run test:coverage -- --reporter=json --outputFile="$json_file"
    finalize_vitest_step "unit" "full + coverage"
    return
  fi

  if [ "$UNIT_MODE" = "targeted" ] && [ "${#UNIT_TARGETS[@]}" -gt 0 ]; then
    local mode_label="targeted: ${#UNIT_TARGETS[@]} files"
    run_step_sync "unit" "unit" "$json_file" "vitest" "$mode_label" \
      env SESSION_SECRET="${SESSION_SECRET:-agent-check-secret-must-be-at-least-32-chars}" \
      NEXT_PUBLIC_APP_URL="${NEXT_PUBLIC_APP_URL:-http://localhost:3000}" \
      npm run test -- --reporter=json --outputFile="$json_file" "${UNIT_TARGETS[@]}"

    # If targeted run exited 0 with 0 executed tests, automatically fall back to full suite.
    local meta_ec
    meta_ec="$(cut -f3 "$LOG_DIR/unit.meta")"
    local parsed_total
    parsed_total="$(node "$HELPER" parse-vitest "$json_file" | node -e 'const d=JSON.parse(require("node:fs").readFileSync(0,"utf8")); process.stdout.write(d.parsed ? String(d.total) : "-1")')"
    if [ "$meta_ec" -eq 0 ] && [ "$parsed_total" = "0" ]; then
      rm -f "$json_file"
      local t0 t1 ec=0 timeout_sec
      timeout_sec="$(step_timeout_for unit)"
      t0="$(now_ms)"
      run_bounded "$timeout_sec" "$LOG_DIR/unit.log" \
        env SESSION_SECRET="${SESSION_SECRET:-agent-check-secret-must-be-at-least-32-chars}" \
        NEXT_PUBLIC_APP_URL="${NEXT_PUBLIC_APP_URL:-http://localhost:3000}" \
        npm run test -- --reporter=json --outputFile="$json_file" || ec=$?
      t1="$(now_ms)"
      local state="PASS"
      [ "$ec" -ne 0 ] && state="FAIL"
      record_step_meta "unit" "$state" "$ec" "$((t1 - t0))" "full fallback: 0 targeted tests" "$json_file" "vitest"
      finalize_vitest_step "unit" "full fallback: 0 targeted tests"
      return
    fi
    finalize_vitest_step "unit" "$mode_label"
  else
    local mode_label="full: ${FALLBACK_REASON:-default}"
    run_step_sync "unit" "unit" "$json_file" "vitest" "$mode_label" \
      env SESSION_SECRET="${SESSION_SECRET:-agent-check-secret-must-be-at-least-32-chars}" \
      NEXT_PUBLIC_APP_URL="${NEXT_PUBLIC_APP_URL:-http://localhost:3000}" \
      npm run test -- --reporter=json --outputFile="$json_file"
    finalize_vitest_step "unit" "$mode_label"
  fi
}

# ---- Start execution ----
BG_PIDS=()

ensure_prisma_client

# Parallel read-only static gates (Prettier ALWAYS runs in every tier).
if [ "$TIER" = "preflight" ]; then
  run_step_bg "diff-check" "static" "" "" "whitespace/conflict markers" git diff --check
fi

run_step_bg "format" "static" "" "" "Prettier check" bash scripts/check-format.sh
run_step_bg "lint" "static" "" "" "ESLint" npm run lint

if [ "$TIER" != "preflight" ]; then
  run_step_bg "typecheck" "static" "" "" "tsc --noEmit" npx tsc --noEmit
fi

if [ "${#SHELL_SCRIPTS[@]}" -gt 0 ]; then
  run_step_bg "shell-syntax" "static" "" "" "${#SHELL_SCRIPTS[@]} scripts" \
    bash -c 'for s in "$@"; do bash -n "$s" || exit $?; done' _ "${SHELL_SCRIPTS[@]}"
else
  record_skip "shell-syntax" "no shell scripts"
fi

wait_bg_steps

# ---- Tier-specific test execution ----
if [ "$TIER" = "iteration" ]; then
  run_unit_suite 0

  if [ "$COMPONENT_MODE" = "targeted" ] && [ "${#COMPONENT_TARGETS[@]}" -gt 0 ]; then
    comp_json="$LOG_DIR/components.json"
    run_step_sync "components" "unit" "$comp_json" "vitest" "targeted: ${#COMPONENT_TARGETS[@]} files" \
      env SESSION_SECRET="${SESSION_SECRET:-agent-check-secret-must-be-at-least-32-chars}" \
      NEXT_PUBLIC_APP_URL="${NEXT_PUBLIC_APP_URL:-http://localhost:3000}" \
      npm run test:components -- --reporter=json --outputFile="$comp_json" "${COMPONENT_TARGETS[@]}"
    finalize_vitest_step "components" "targeted: ${#COMPONENT_TARGETS[@]} files"
  elif [ "$COMPONENT_MODE" = "full" ]; then
    comp_json="$LOG_DIR/components.json"
    run_step_sync "components" "unit" "$comp_json" "vitest" "full: ${COMPONENT_REASON}" \
      env SESSION_SECRET="${SESSION_SECRET:-agent-check-secret-must-be-at-least-32-chars}" \
      NEXT_PUBLIC_APP_URL="${NEXT_PUBLIC_APP_URL:-http://localhost:3000}" \
      npm run test:components -- --reporter=json --outputFile="$comp_json"
    finalize_vitest_step "components" "full: ${COMPONENT_REASON}"
  else
    record_skip "components" "${COMPONENT_REASON}"
  fi

elif [ "$TIER" = "integration" ] || [ "$TIER" = "e2e" ]; then
  run_unit_suite 0

  if [ "${#INTEGRATION_FILES[@]}" -gt 0 ]; then
    int_json="$LOG_DIR/integration.json"
    run_step_sync "integration" "integration" "$int_json" "vitest" "targeted: ${#INTEGRATION_FILES[@]} files" \
      env SESSION_SECRET="${SESSION_SECRET:-agent-check-secret-must-be-at-least-32-chars}" \
      NEXT_PUBLIC_APP_URL="${NEXT_PUBLIC_APP_URL:-http://localhost:3000}" \
      npm run test:integration -- --bail=3 --reporter=json --outputFile="$int_json" "${INTEGRATION_FILES[@]}"
    finalize_vitest_step "integration" "targeted: ${#INTEGRATION_FILES[@]} files"
  fi

  if [ "${#E2E_SPECS[@]}" -gt 0 ]; then
    e2e_json="$LOG_DIR/e2e.json"
    run_step_sync "e2e" "e2e" "$e2e_json" "playwright" "targeted: ${#E2E_SPECS[@]} specs" \
      env PLAYWRIGHT_JSON_OUTPUT_NAME="$e2e_json" \
      SESSION_SECRET="${SESSION_SECRET:-agent-check-secret-must-be-at-least-32-chars}" \
      NEXT_PUBLIC_APP_URL="${NEXT_PUBLIC_APP_URL:-http://localhost:3000}" \
      npx playwright test --max-failures=3 --reporter=json "${E2E_SPECS[@]}"
    finalize_playwright_step "e2e" "targeted: ${#E2E_SPECS[@]} specs"
  fi

elif [ "$TIER" = "preflight" ]; then
  # Full unit + coverage and full component tests
  run_unit_suite 1

  comp_json="$LOG_DIR/components.json"
  run_step_sync "components" "unit" "$comp_json" "vitest" "full" \
    env SESSION_SECRET="${SESSION_SECRET:-agent-check-secret-must-be-at-least-32-chars}" \
    NEXT_PUBLIC_APP_URL="${NEXT_PUBLIC_APP_URL:-http://localhost:3000}" \
    npm run test:components -- --reporter=json --outputFile="$comp_json"
  finalize_vitest_step "components" "full"

  # Database setup (reuse DATABASE_URL if reachable, otherwise start ephemeral Docker Postgres)
  DB_AVAILABLE=0
  if [ -n "${DATABASE_URL:-}" ]; then
    if node -e '
      const net = require("node:net");
      const u = new URL(process.env.DATABASE_URL);
      const s = net.connect(Number(u.port || 5432), u.hostname);
      s.setTimeout(2000);
      s.on("connect", () => { s.destroy(); process.exit(0); });
      s.on("error", () => process.exit(1));
      s.on("timeout", () => { s.destroy(); process.exit(1); });
    ' 2>/dev/null; then
      DB_AVAILABLE=1
    fi
  fi

  if [ "$DB_AVAILABLE" -eq 0 ] && command -v docker >/dev/null 2>&1 && docker info >/dev/null 2>&1; then
    PG_PORT="${AGENT_CHECK_PG_PORT:-55433}"
    PG_CONTAINER="agent-check-pg-$$"
    PG_IMAGE="$(node scripts/compose-service-image.cjs postgres 2>/dev/null || echo 'postgres:18-alpine')"
    if docker run -d --name "$PG_CONTAINER" \
      -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=rsvp_test -e POSTGRES_USER=postgres \
      -p "${PG_PORT}:5432" "$PG_IMAGE" >"$LOG_DIR/pg-start.log" 2>&1; then
      for _ in $(seq 1 30); do
        if docker exec "$PG_CONTAINER" pg_isready -U postgres >/dev/null 2>&1; then
          export DATABASE_URL="postgresql://postgres:postgres@127.0.0.1:${PG_PORT}/rsvp_test"
          DB_AVAILABLE=1
          break
        fi
        sleep 1
      done
    fi
  fi

  if [ "$DB_AVAILABLE" -eq 1 ]; then
    run_step_sync "db-migrate" "static" "" "" "prisma migrate deploy" npx prisma migrate deploy
    run_step_sync "migration-parity" "static" "" "" "check-migration-parity.sh" bash scripts/check-migration-parity.sh
    int_json="$LOG_DIR/integration.json"
    run_step_sync "integration" "integration" "$int_json" "vitest" "full" \
      env SKIP_INTEGRATION_PRISMA_SETUP=1 \
      SESSION_SECRET="${SESSION_SECRET:-agent-check-secret-must-be-at-least-32-chars}" \
      NEXT_PUBLIC_APP_URL="${NEXT_PUBLIC_APP_URL:-http://localhost:3000}" \
      npm run test:integration -- --reporter=json --outputFile="$int_json"
    finalize_vitest_step "integration" "full"
  else
    record_skip "db-migrate" "no reachable Postgres or Docker"
    record_skip "migration-parity" "no reachable Postgres or Docker"
    record_skip "integration" "no reachable Postgres or Docker"
  fi

  # Production build + post-build typecheck (matching CI & preflight.sh)
  E2E_PORT="${AGENT_CHECK_E2E_PORT:-3001}"
  export PORT="$E2E_PORT"
  export NEXT_PUBLIC_APP_URL="http://localhost:${E2E_PORT}"
  export SESSION_SECRET="${SESSION_SECRET:-agent-check-secret-must-be-at-least-32-chars}"
  export EMAIL_FROM="${EMAIL_FROM:-ci@example.com}"
  export OPEN_REGISTRATION="true"
  export TURNSTILE_SITE_KEY=""
  export TURNSTILE_SECRET_KEY=""

  run_step_sync "build" "build" "" "" "next build" \
    env DATABASE_URL="${DATABASE_URL:-postgresql://postgres:postgres@127.0.0.1:5432/rsvp_test}" \
    npm run build

  run_step_sync "typecheck" "static" "" "" "tsc --noEmit (post-build)" npx tsc --noEmit

  # E2E escalation check (zero retries, preserving #851 CI parity)
  RUN_E2E=0
  E2E_REASON="no E2E-triggering changes; pass --full-e2e to force"
  if [ "$FORCE_FULL_E2E" -eq 1 ]; then
    RUN_E2E=1
    E2E_REASON="forced via --full-e2e"
  elif [ "$E2E_ESCALATION" = "1" ]; then
    RUN_E2E=1
    E2E_REASON="auto-escalated from diff"
  fi

  if [ "$RUN_E2E" -eq 0 ]; then
    record_skip "e2e" "$E2E_REASON"
  elif [ "$DB_AVAILABLE" -eq 0 ]; then
    if [ "$FORCE_FULL_E2E" -eq 1 ]; then
      add_step "e2e"
      printf 'Error: --full-e2e requires a reachable Postgres database or Docker.\n' >"$LOG_DIR/e2e.log"
      record_step_meta "e2e" "FAIL" "1" "0" "no Postgres or Docker available" "" ""
    else
      record_skip "e2e" "escalated (${E2E_REASON}) but no Postgres or Docker available"
    fi
  else
    run_step_sync "e2e-setup" "e2e" "" "" "check-first-run-setup.sh" bash scripts/check-first-run-setup.sh
    run_step_sync "e2e-seed" "static" "" "" "SEED_TEST_DATA=true db:seed" \
      env SEED_TEST_DATA=true npm run db:seed

    # Start isolated server on $E2E_PORT reusing preflight process-group helpers
    # shellcheck source=scripts/lib/preflight-process-group.sh
    . scripts/lib/preflight-process-group.sh
    if preflight_assert_port_available "$E2E_PORT" >"$LOG_DIR/e2e-server.log" 2>&1; then
      setsid npm start >>"$LOG_DIR/e2e-server.log" 2>&1 &
      SERVER_PID=$!
      SERVER_PGID="$(preflight_capture_process_group "$SERVER_PID" 2>>"$LOG_DIR/e2e-server.log" || true)"
      if [ -n "$SERVER_PGID" ] && npx wait-on "http://localhost:${E2E_PORT}/api/health" --timeout 120000 >>"$LOG_DIR/e2e-server.log" 2>&1; then
        e2e_json="$LOG_DIR/e2e.json"
        run_step_sync "e2e" "e2e" "$e2e_json" "playwright" "${E2E_REASON}" \
          env PLAYWRIGHT_BASE_URL="http://localhost:${E2E_PORT}" \
          PLAYWRIGHT_JSON_OUTPUT_NAME="$e2e_json" \
          npm run test:e2e -- --reporter=json --output "${TMPDIR}/rsvp-agent-check-playwright"
        finalize_playwright_step "e2e" "${E2E_REASON}"

        run_step_sync "e2e-turnstile" "e2e" "" "" "check-turnstile-csp.sh" bash scripts/check-turnstile-csp.sh
      else
        add_step "e2e"
        cp "$LOG_DIR/e2e-server.log" "$LOG_DIR/e2e.log"
        record_step_meta "e2e" "FAIL" "1" "0" "E2E server failed to start" "" ""
      fi
      if [ -n "$SERVER_PID" ] && [ -n "$SERVER_PGID" ]; then
        preflight_terminate_process_group "$SERVER_PID" "$SERVER_PGID" >/dev/null 2>&1 || true
        SERVER_PID=""
        SERVER_PGID=""
      fi
    else
      add_step "e2e"
      cp "$LOG_DIR/e2e-server.log" "$LOG_DIR/e2e.log"
      record_step_meta "e2e" "FAIL" "1" "0" "port ${E2E_PORT} occupied" "" ""
    fi
  fi
fi

# ---- Print concise summary and actionable failure diagnostics ----
END_MS="$(now_ms)"
TOTAL_DUR="$(format_duration $((END_MS - START_MS)))"

PASSED_COUNT=0
FAILED_COUNT=0
SKIPPED_COUNT=0
FINAL_EXIT=0
FAILED_STEPS=()

printf 'rsvp-to-me agent-check [tier=%s]\n' "$TIER"
printf 'logs: %s\n' "$LOG_DIR"

for step in "${STEP_ORDER[@]}"; do
  meta_file="$LOG_DIR/${step}.meta"
  [ -r "$meta_file" ] || continue
  IFS=$'\t' read -r _ state ec dur_ms detail json_file kind <"$meta_file"
  dur_str="$(format_duration "$dur_ms")"
  if [ "$state" = "PASS" ]; then
    PASSED_COUNT=$((PASSED_COUNT + 1))
  elif [ "$state" = "SKIP" ]; then
    SKIPPED_COUNT=$((SKIPPED_COUNT + 1))
  else
    FAILED_COUNT=$((FAILED_COUNT + 1))
    FAILED_STEPS+=("$step")
    if [ "$FINAL_EXIT" -eq 0 ] || [ "$ec" -eq 124 ]; then
      FINAL_EXIT="$ec"
    fi
  fi
  if [ -n "$detail" ]; then
    printf '  %-4s  %-16s (%6s)  %s\n' "$state" "$step" "$dur_str" "$detail"
  else
    printf '  %-4s  %-16s (%6s)\n' "$state" "$step" "$dur_str"
  fi
done

if [ "$FAILED_COUNT" -eq 0 ]; then
  printf 'RESULT: PASS (%d passed, %d failed, %d skipped) in %s\n' \
    "$PASSED_COUNT" "$FAILED_COUNT" "$SKIPPED_COUNT" "$TOTAL_DUR"
  exit 0
fi

printf 'RESULT: FAIL (%d passed, %d failed, %d skipped) in %s [exit %d]\n' \
  "$PASSED_COUNT" "$FAILED_COUNT" "$SKIPPED_COUNT" "$TOTAL_DUR" "$FINAL_EXIT"

for step in "${FAILED_STEPS[@]}"; do
  meta_file="$LOG_DIR/${step}.meta"
  IFS=$'\t' read -r _ state ec dur_ms detail json_file kind <"$meta_file"
  printf '\n'
  node "$HELPER" format-failure "$step" "$ec" "$LOG_DIR/${step}.log" "$json_file" "$kind"
done

exit "$FINAL_EXIT"
