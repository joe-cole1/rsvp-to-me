# RSVP to Me — Agent Guide

Durable, repository-specific rules for AI coding agents. Operational runbooks live in `WORKFLOW.md`, `scripts/README.md`, and `docs/admin/local-development.md`.

## Task Identity, Baseline & Branching

- Assign one stable 8-char lowercase hex task tag (prefer the first 8 chars of the task UUID, else `openssl rand -hex 4`). Keep `[<tag>]` across task title, branch, commit subject, and PR title.
- Before write-capable work, run `git status --short --branch` and `git fetch --prune origin`. If unexplained changes exist, stop with `BLOCKED — PRE-EXISTING WORKTREE CHANGES` (never stash, discard, reset, clean, or absorb them without an explicit user decision).
- Present the implementation plan and wait for user approval before editing source, scripts, docs, config, or tests. Read-only planning/review needs no branch.
- After approval on a clean baseline, branch from `origin/main`: `codex/<label>-<tag>-<short-topic>`. Never commit directly to `main`.

## Architecture & Project Conventions

- Read the relevant section of `ARCHITECTURE.md` before broad reconnaissance and update it when changing an entry point, boundary, or source of truth. Read/update applicable ADRs under `docs/engineering/decisions/`.
- Stack: Next.js 16 (inspect repo-local docs in `node_modules/next/dist/docs/` before framework changes), TypeScript (strict; avoid `any`), Tailwind CSS, Prisma 7 (`prisma/schema.prisma`), PostgreSQL, `iron-session`, Nodemailer, optional Apprise SMS/push.
- Core invariants:
  - Route `params` are promises; import Prisma models from `@/app/generated/prisma`; use singleton `@/lib/db`.
  - Reuse shared helpers (`assertHost`/`assertHostOrCohost`, rate-limit, cron-lock, session, `React.cache()`, route-group layouts).
  - Guests edit RSVPs via edit tokens; never substitute host sessions or public fields.
  - Event email call sites pass the selected theme through `resolveEmailTheme()`, the sole web-to-email degradation boundary.
  - Uploads go only through `/api/upload` and `/api/uploads/[filename]`.
- UI changes must follow `docs/engineering/design-language.md` and the UI Compliance Review checklist in `docs/engineering/agent-checklists.md`.
- Configuration, provider, authorization, and dependency-impact changes must follow `docs/engineering/agent-checklists.md`.

## Environments

- **Cloud (Codex Cloud, Claude Code Cloud, Antigravity):** bootstrap with `bash scripts/setup-cloud-env.sh` (persists `.nvmrc` Node, `CHROMIUM_PATH`, and lockfile-stamped `npm ci`). See `docs/admin/local-development.md#cloud-agent-environments`.
- **WSL local dev:** run Git/Node/npm/Prisma/tests natively in WSL (`~/projects/rsvp-to-me`) with `TMPDIR=/tmp`. Use `scripts/dev-sync.sh`, `scripts/dev-restart.sh`, and `scripts/dev-reset.sh --confirm` (within approved scope). See `docs/admin/local-development.md` and `scripts/README.md` for details and `gh auth` troubleshooting.

## Verification (3-Tier Workflow)

Use `scripts/agent-check.sh` for quiet, deterministic verification (Prettier via `scripts/check-format.sh` always runs in every tier):

1. **Iteration (default):** `scripts/agent-check.sh` — runs static gates (Prettier, ESLint, `tsc`, `bash -n`) in parallel + git-diff targeted tests (auto-falling back to the full unit suite on 0 matches, empty diff, or shared/config/schema changes).
2. **Targeted E2E / integration:** `scripts/agent-check.sh --e2e <specs...>` or `scripts/agent-check.sh --integration <files...>`.
3. **Pre-ship preflight:** run `scripts/agent-check.sh --preflight` (add `--full-e2e` for migrations, auth, RSVP/public flows, or release-critical work; `scripts/preflight.sh [--fast]` remains the Docker CI-parity gate used by `scripts/ship.sh`) **once as a single blocking command** before pushing or opening a PR.

Execution rules:

- Format every Prettier-supported edited file; syntax-check edited shell scripts with `bash -n`.
- Never background checks to poll in a sleep loop.
- Never rerun already-passing checks unless subsequent edits invalidate them.
- Never watch remote GitHub Actions runs unless explicitly requested.
- Never delegate routine test runs or CI monitoring to subagents.
- Always distinguish **passed**, **failed**, and **skipped** checks in reports; a failing required check stops shipping unless explicitly waived by the user (separate from `"ship it"`).

## Bugs, Tests, Dependencies & Docs

- Every bug fix adds a regression test under `tests/regression/` (short root-cause header + entry in `tests/regression/README.md`). Update tests when behavior intentionally changes; never weaken tests merely to pass.
- Do not add/remove/change dependencies unless explicitly authorized in the approved plan (`scripts/dev-sync.sh --deps` does not authorize changes). Follow dependency-test rules in `docs/engineering/agent-checklists.md` and `docs/admin/local-development.md#dependency-updates`.
- Feature, behavior, config, env-var, or workflow changes require updating `docs/admin/`; host/guest UX or operations changes also require `docs/host/` (pure internal refactors are exempt — state why in the PR).
- Update `ROADMAP.md` only for tracked items or explicit user approval. Report unrelated findings separately.

## Shipping Guardrails

- Before asking to ship, summarize reviewed paths, diff, exact validation results, commit message, release label (`feature|ui/ux|bug|refactor|performance|documentation|tests|chore`), PR title/body, and branch/PR state.
- One current `"ship it"` authorizes staging reviewed paths, committing (`[<tag>]` Conventional Commit), pushing, and opening/updating an OPEN PR via `scripts/ship.sh ... -- <reviewed paths>`.
- Stage only reviewed paths (never `git add -A`). Never commit `.env`, secrets, or generated noise (placeholder-only `.env.example` / `.env.*.example` templates are allowed).
- If the branch's prior PR is MERGED or CLOSED, stop with `BLOCKED — EXISTING PR IS NOT OPEN`.
- Never merge, enable auto-merge, force-push, rewrite published history, push to `main`/`master`, or delete remote branches (see `WORKFLOW.md` for the `dependabot-auto-merge.yml` policy, `--committed`, `--pr-handoff`, and post-merge cleanup, and `docs/engineering/agent-checklists.md` for PR review checks).

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->
