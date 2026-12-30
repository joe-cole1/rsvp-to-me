# RSVP to Me — Codex Workflow

This is the operational runbook. `AGENTS.md` contains the durable rules;
scripts in this repository are the source of truth for repeatable commands.

## 1. Start an editing task

Assign the task one eight-character lowercase hexadecimal tag. Prefer the first
eight characters of the Codex task UUID. If the ID is unavailable, generate a
tag once, rename the Codex task to start with `[<tag>]`, and keep that same tag
for the task's branch, commits, and PR:

```bash
openssl rand -hex 4
```

Do not regenerate the tag after work begins. Its value is the searchable link
between the Codex conversation and the GitHub artifacts.

```bash
git status --short --branch
```

If the tree is dirty, stop and ask the user how to proceed. Do not stash or
reset it automatically.

```bash
git fetch --prune origin
```

Return to local main and update it without creating a merge commit:

```bash
git switch main
```

```bash
git pull --ff-only
```

From a clean, synchronized main, create one branch from the latest remote main:

```bash
git switch -c codex/<label>-<tag>-<topic> origin/main
```

Allowed labels are `feature`, `ui/ux`, `bug`, `refactor`, `performance`,
`documentation`, `tests`, and `chore`. Do not create a branch for a read-only
task.

Present the implementation plan and wait for approval before editing.

## 2. Synchronize local development services

The Next.js dev server runs natively in WSL. Docker Compose provides only the
Postgres service because `docker-compose.override.yml` disables the
app service and publishes the database port locally. The local override stores
Postgres in a Docker named volume, keeping container-owned database
files out of the repository.

```bash
scripts/dev-sync.sh
```

Use the dependency flag only after a fresh clone or a package-lock/package.json
change:

```bash
scripts/dev-sync.sh --deps
```

Start the app separately when needed:

```bash
npm run dev
```

The server watches source files. Restart it with `scripts/dev-restart.sh` after
switching branches, pulling, a dependency or environment change, a full
preflight, or when it is unhealthy. It replaces the server already on :3000. Development data is disposable,
but deleting Docker data remains an explicit user-approved action.

To discard and recreate the disposable local database:

```bash
scripts/dev-reset.sh --confirm
```

## 3. Implement

- Follow the project conventions in `AGENTS.md`.
- Add regression coverage for bugs and update tests that encode old behavior.
- Update admin documentation for behavior, feature, configuration, or workflow
  changes; update host documentation when host/guest UX or operations change.
- Report unrelated issues; do not modify `ROADMAP.md` unless the user approves
  logging the issue.

Public configuration templates named `.env.example` or `.env.<name>.example`
may be reviewed and shipped, including in subdirectories. Keep only placeholders
in them. The shipping guard still rejects actual environment files and files
such as `.env.example.local` or `.env.example.bak`.

## 4. Verify

Use the quiet 3-tier `scripts/agent-check.sh` wrapper during implementation (Prettier via `scripts/check-format.sh` always runs in every tier):

```bash
scripts/agent-check.sh                             # Tier 1: parallel static gates + git-diff targeted tests
scripts/agent-check.sh --e2e tests/e2e/rsvp.e2e.ts # Tier 2: targeted E2E iteration (--max-failures=3)
scripts/agent-check.sh --preflight                 # Tier 3: single blocking pre-ship check (add --full-e2e for high-risk flows)
```

Before shipping with `scripts/ship.sh`, select the Docker CI-parity preflight level by risk:

```bash
scripts/preflight.sh --fast
```

Use fast preflight for normal application behavior, tests, refactors, and
tooling changes. It checks formatting, linting, generated Prisma client,
migrations against an isolated database, unit/integration/component tests,
build, and type checking. Both modes perform a clean `npm ci` so branch or
lockfile changes cannot reuse an old installed tree. They derive the exact
Playwright Docker image from the installed package through
`scripts/playwright-image.cjs` and smoke-test its bundled Chromium with
`scripts/check-playwright-docker.sh`.

```bash
scripts/preflight.sh
```

Use full preflight for migrations, authentication, public RSVP flows, or
release-critical work. It additionally starts an isolated app on port 3001 and
runs Playwright E2E tests. Both full preflight and CI first run
`scripts/check-first-run-setup.sh` on a separate migrations-only database; its
first admin uses configured-email LOGIN proof with registration closed. CI and full preflight explicitly seed the same rich
fixtures before starting the E2E server.
Playwright uses zero retries locally and in CI so a failed first attempt fails
the gate. Both modes use an ephemeral PostgreSQL container on port 55432 and never
touch the dev database.

CI checks the submitted tree without formatting, lint fixes, commits, or pushes.
It has read-only repository permissions. Checkout uses the triggering event's
default revision: the temporary PR merge with `main`, the pushed commit, or the
branch/tag selected for a manual run. Keep that default instead of overriding
it with a PR-controlled branch name in this mixed-trigger workflow. Manual
runs and the npm, Playwright, and Next.js caches remain enabled; GitHub scopes
PR-created caches to that PR's merge ref. Both gates run
`bash scripts/check-format.sh` and strict lint checks. They resolve the PostgreSQL
image from `docker-compose.yml` through `scripts/compose-service-image.cjs`,
without loading local environment values or the development override; update
the deployment image there rather than adding a separate test image pin.
Both gates first run E2E with CAPTCHA explicitly disabled, then run
`bash scripts/check-turnstile-csp.sh`. This blocking second pass starts a fresh
production server on port 3003 with dummy keys and runs only the enabled nonce
spec. Browser requests to Turnstile are intercepted locally; no provider keys
or live Siteverify calls are needed. An occupied port fails instead of reusing
another server. Fast preflight skips both E2E passes.

Release publication calls these same CI and container-QC workflows as required
jobs, using the release event's commit. Every validation checkout and the
publishing checkout must match `github.sha`. Failed, skipped or missing
validation blocks image publication. Both native architectures must pass before
the package-write job can run; manual validation runs and caches remain enabled.

## 5. Review and ship

Show the user the files, diff summary, validation results, proposed commit
message, label, and PR summary. Wait for one explicit approval such as
`ship it`. Prefix the commit message and PR title with the task's `[<tag>]`.

Use `scripts/ship.sh` with only the reviewed files after `--`:

```bash
scripts/ship.sh "chore: improve workflow guardrails" --label chore --fast --pr-body-file /tmp/rsvp-pr.md -- AGENTS.md WORKFLOW.md scripts/dev-sync.sh scripts/ship.sh
```

The script first runs Prettier only on reviewed paths that still exist, then
runs the chosen preflight, stages only those paths, rejects secrets, focused
tests, and debug artifacts, commits, pushes, and opens a PR to `main` with the
specified label. New PRs require a body file containing `## Summary`,
`## Verification`, and `## Documentation` sections. The script stops if the
branch has an open PR unless the user has explicitly authorized an update.

The PR title is the commit message's first line. If the preflight from step 4
already passed on the exact files being shipped, `ship.sh` does not run it
again. Pass `--rerun-preflight` to force a run. Network steps retry transient
DNS failures on their own. For work that is already committed on the branch,
use `scripts/ship.sh "<PR title>" --committed ...` without a file list.

Use `--pr-handoff` only where `gh` cannot open PRs. Check the branch's open,
closed, and merged PR state through the GitHub integration first, then use the
printed handoff to create or update the appropriate PR after pushing.

## 6. CI follow-up

Do not watch remote GitHub Actions runs unless the user explicitly asks. When
asked to inspect an open PR's checks (or follow up on automated review), run:

```bash
gh pr checks <pr-number>
```

When using PR handoff, inspect the same checks through the GitHub integration.
See `docs/engineering/agent-checklists.md` for the PR review and CI failure
checklist. If a check fails, reproduce it locally when practical, make a focused
fix, re-run the relevant preflight, and obtain fresh `"ship it"` approval before
shipping the update.

## 7. Clean up after merge

After the PR merges, return the single clone to a clean, synchronized `main`:

```bash
git switch main
```

```bash
git pull --ff-only
```

Delete the merged local feature branch with Git's safe deletion mode:

```bash
git branch -d codex/<label>-<tag>-<topic>
```

Never use `git branch -D` by default. If `-d` refuses deletion, preserve the
branch until its work is merged or the user deliberately decides how to retain
or discard it. Keep other local branches only when they contain active or
deliberately preserved work.

Finally, remove stale remote-tracking references:

```bash
git fetch --prune origin
```
