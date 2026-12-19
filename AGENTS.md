# RSVP to Me — Agent Guide

This file contains only RSVP to Me-specific requirements.

## Repository and Task Identity

Work in:

`~/projects/rsvp-to-me`

Run Git, Node, npm, Prisma, and tests natively in WSL.

Every editing task uses one stable eight-character lowercase hexadecimal task tag.

Prefer the first eight characters of the Codex task UUID. If unavailable:

`openssl rand -hex 4`

Rename the Codex task to begin with `[<tag>]`.

Preserve the same tag through task title, branch, commit, and PR title.

## Task Start and Branching

Before write-capable work:

- `git status --short --branch`
- `git fetch --prune origin`

If unexplained changes exist:

`BLOCKED — PRE-EXISTING WORKTREE CHANGES`

Do not stash, discard, reset, clean, restore away, or absorb them without an explicit decision on how to preserve them.

After the user approves the plan and a clean baseline is confirmed, branch from current `origin/main`:

`codex/<label>-<tag>-<short-topic>`

Never commit directly to `main`.

Read-only planning/review does not require a branch.

Before editing source/scripts/docs/config/tests, present the implementation plan and wait for user approval.

## Architecture

`ARCHITECTURE.md` is the canonical repository map.

Read the relevant section before broad reconnaissance and update it when a PR changes an entry point, architectural boundary, ownership boundary, or documented source of truth.

If applicable ADRs exist, read them before consequential architecture/trust-boundary changes and update/add/supersede them when required by the plan.

## UI and Design Language

Every UI change follows:

`docs/engineering/design-language.md`

Read it before building or changing a screen. Use its tokens, shared components and patterns; prefer fewer options over more configurability.

If a change needs a pattern the document doesn't cover, propose it in the plan and add it to the document in the same PR.

## UI Compliance Review

Before shipping any UI change, complete these checks.

- Inspect the actual diff for newly introduced native inputs, selects, buttons, checkboxes and radios.
- Use existing `components/ui` primitives wherever available.
- Verify themed appearance, keyboard navigation, focus treatment, accessible names and localization.
- Justify any exception in the implementation plan and document it in `docs/engineering/design-language.md`.

## Configuration and Dependency Impact

Apply these checks when changing configuration, provider selection, authorization or availability.

- Trace the effective runtime configuration from its source through the actual consumer.
- Distinguish configured, selected, enabled and operational providers.
- Apply lockout protection, invalidation and other destructive effects only to affected routes.
- Ensure previews and mutations share the same eligibility logic.
- Recheck mutable configuration inside the transaction under the appropriate lock.
- Test active and inactive providers, environment fallbacks, stale previews, concurrent changes and preservation of unaffected state.

## Development Environment

Native Next.js dev server:

`http://localhost:3000`

After switching branches, pulling, or a full preflight (which reinstalls `node_modules` under a running server), restart it with:

`scripts/dev-restart.sh`

It stops the previous Next.js server on :3000 and its npm wrappers, syncs services, clears the Turbopack dev cache, and runs `next dev` in the foreground. Keep it in a terminal or a background task. A copy detached with `setsid nohup` from a one-off `wsl.exe` call dies when that call returns. Don't free the port with `lsof`: in WSL it does not list Node's listening sockets, so use `ss -ltnp` or `scripts/dev-restart.sh --stop-only`. The script reinstalls locked dependencies only when `package-lock.json` is newer than the last install; that installs exactly what the branch locks and changes no dependency.

`docker-compose.override.yml` disables the Compose app and exposes:

- Postgres `127.0.0.1:5432`

Use:

`scripts/dev-sync.sh`

Use:

`scripts/dev-sync.sh --deps`

only after cloning or when the approved plan explicitly authorizes dependency refresh/change.

Repository scripts load nvm and `.nvmrc`.

For raw noninteractive Node/npm/npx/Prisma commands, load:

`$HOME/.nvm/nvm.sh`

Use `/tmp`, not inherited Windows temp paths.

Local dev Postgres, containers, and volumes are disposable.

Within the approved task scope, Codex may rebuild/restart/recreate local services and use:

`scripts/dev-reset.sh --confirm`

without an additional user gate.

## Framework Conventions

Project uses Next.js 16 and Prisma 7.

Before framework-specific changes, inspect relevant repo-local Next.js docs under:

`node_modules/next/dist/docs/`

When DB behavior is involved, inspect:

`prisma/schema.prisma`

Conventions:

- route `params` are promises
- import Prisma models from `@/app/generated/prisma`
- use singleton `@/lib/db`
- reuse established access-control, rate-limit, cron-lock, session, and other helpers
- keep TypeScript strict
- avoid `any` without compelling justification
- use shared route-group layouts for shared navigation
- use `React.cache()` for shared server fetches needed by multiple Server Components

## Bugs and Tests

Every bug fix adds a regression test under:

`tests/regression/`

Include a short root-cause header and add the case to:

`tests/regression/README.md`

Prefer an existing suite for the same behavior. Keep the original issue and
root cause traceable when consolidating cases. Verify the relevant runner
discovers the replacement and preserve distinct failure and recovery checks.

When behavior changes, update tests asserting the old behavior.

Never weaken tests merely to pass.

## Dependencies

Do not add/remove/change dependencies unless the approved plan explicitly authorizes it.

`scripts/dev-sync.sh --deps` does not itself authorize dependency changes.

Unexpected package/lockfile changes must be explained.

Apply these rules to every dependency and every test:

- Derive selected tool/runtime versions from their existing source of truth.
  Never duplicate the current release in a test or test-environment image pin.
- Version assertions must express documented security minimums or compatibility
  between packages used together. Compare resolved versions; overlapping
  manifest ranges and isolated nested toolchains need not be identical.
- Check every present transitive resolution against its security requirement,
  while allowing upstream to remove that package. Require direct dependencies
  that the application still uses.
- Assert observable behavior and parsed DOM/CSS values. Do not freeze harmless
  serialization, generated class names, build log wording, or dependency error
  prose unless that representation is itself an application contract.
- Cover valid newer-version fixtures as well as known-bad cases when changing
  a dependency guard. Keep behavior, security and coverage failures blocking.

## Documentation and Roadmap

Feature, behavior, configuration, environment-variable, or workflow changes require an appropriate:

`docs/admin/`

update.

Changes affecting operations, guest experience, or host-facing UX also require the relevant:

`docs/host/`

update.

Pure internal refactors with no user/operator/config impact are exempt; state why in the PR.

Update `ROADMAP.md` only for an already tracked item or when the user explicitly approves unrelated roadmap work.

Useful unrelated findings may become follow-on issues; do not fold them into the current task.

## Validation

Format every Prettier-supported edited file.

Syntax-check edited shell scripts with Bash.

Run targeted tests during implementation.

Canonical preflight:

Normal application behavior/tests/refactors/tooling:

`scripts/preflight.sh --fast`

Database migrations, authentication, RSVP/public-flow changes, release-critical work, or explicit request:

`scripts/preflight.sh`

These are authoritative gates.

A failing required check stops shipping unless explicitly waived by the user. A waiver is separate from `"ship it"` and must be documented.

## Shipping Preparation and Shipping

Before asking the user to ship, prepare exact reviewed paths, concise diff summary, validation results, proposed commit message, release label, PR title/body, and current branch/PR state.

Prefix every commit subject and PR title with:

`[<tag>]`

Normally use one coherent Conventional Commit per approved task.

One current `"ship it"` authorizes Codex to stage reviewed paths, commit, push the current feature branch, create/update the appropriate still-open PR, and monitor CI.

Stage only reviewed paths. Never use:

`git add -A`

Never commit `.env`, secrets, generated noise, or unrelated files.

Public `.env.example` and `.env.<name>.example` configuration templates are
allowed, including in subdirectories. They must contain placeholders only, never
real credentials or private environment values. Actual `.env`, `.env.local`,
`.env.production`, and other non-example environment files remain prohibited.

Every PR targets `main` and has exactly one release label:

- `feature`
- `ui/ux`
- `bug`
- `refactor`
- `performance`
- `documentation`
- `tests`
- `chore`

Use:

`scripts/ship.sh ... -- <reviewed paths>`

as the canonical shipping mechanism after authorization.

When the approved work is already committed on the branch (for example one commit per fix), use `scripts/ship.sh "<PR title>" --committed ...` instead; it runs the same checks on the branch's diff from `origin/main` and makes no new commit.

`ship.sh` does not rerun preflight when that exact working tree already passed it in the same or a stronger mode. Run the required preflight once and ship without changing files in between. `--rerun-preflight` forces a new run.

Use `--pr-handoff` only where `gh` cannot open PRs; check the branch's PR state
through the GitHub integration before invoking it, then create/update the
appropriate PR and monitor CI through the integration after pushing.

If the branch's prior PR is MERGED or CLOSED:

`BLOCKED — EXISTING PR IS NOT OPEN`

If an appropriate PR remains OPEN, the current `"ship it"` permits updating it.

Never merge, enable auto-merge, force-push, rewrite published history, push directly to `main`/`master`, or delete remote branches.

These prohibitions govern agent-executed Git/GitHub operations. The
repository-owned `dependabot-auto-merge.yml` workflow is explicitly authorized
to enroll and automatically squash-merge eligible Dependabot application/worker
patch and minor updates under
its documented policy. That workflow authorization does not permit agents to
merge PRs, enable auto-merge themselves, or bypass its eligibility or required
merge checks. Changes to the workflow still use the normal plan, validation,
review, and `"ship it"` gates.

## GitHub CLI Authentication in WSL

Treat `gh auth status` as diagnostic, not conclusive.

Before declaring auth broken:

1. `type -a gh`
2. `gh --version`
3. `gh api user --jq .login`
4. test the required read-only repo/PR operation
5. distinguish auth from sandbox/network/DNS/proxy/GitHub-service/stale-config failures
6. never print tokens or credential/config contents

Do not start `gh auth refresh` or `gh auth login` without explicit permission.

## CI

After push/PR creation/update, monitor CI.

On failure, gather workflow/job/check, failing command/test, concise logs, relevant files/lines, likely cause, and suggested correction; then assess the failure before changing code.

Any substantive correction requires review and another `"ship it"`.

## Automated PR Review

After every push, complete these checks.

- Monitor CI and automated review independently.
- Check review summaries, inline comments and unresolved review threads against the current head SHA.
- Evaluate each finding against the actual code.
- Report confirmed defects, disputed findings and outstanding review status.
- Do not recommend merging while confirmed defects remain unresolved.
- Obtain fresh `"ship it"` authorization for fixes.

## Post-Merge

After merge:

`git switch main`

`git pull --ff-only`

`git branch -d <merged-branch>`

`git fetch --prune origin`

Never use `git branch -D` by default.

Preserve active or intentionally retained branches.

## Project Reference

RSVP to Me uses Next.js 16, TypeScript, Tailwind CSS, PostgreSQL/Prisma, magic-link authentication, Nodemailer, and optional Apprise SMS (including Twilio and MessageBird gateways).

Important patterns:

- hosts use magic links and encrypted `iron-session` cookies
- guests use RSVP edit tokens
- use `assertHost(eventId)` or `assertHostOrCohost(eventId)` for host access
- event email call sites pass the selected event theme through `resolveEmailTheme()`
- `resolveEmailTheme()` is the sole web-to-email degradation boundary
- uploads go through `/api/upload` and `/api/uploads/[filename]`; do not bypass validation/path handling

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->
