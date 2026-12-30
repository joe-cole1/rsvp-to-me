# Agent Engineering Checklists

Detailed checklists referenced from [`AGENTS.md`](../../AGENTS.md). Apply the relevant checklist when your change touches UI, configuration/providers, dependencies, or PR review follow-up.

## UI Compliance Review

Before shipping any UI change:

- Follow [`docs/engineering/design-language.md`](./design-language.md); use its tokens, shared components, and patterns, and prefer fewer options over more configurability.
- If a change needs a pattern the design language does not cover, propose it in the plan and add it to `docs/engineering/design-language.md` in the same PR.
- Inspect the actual diff for newly introduced native inputs, selects, buttons, checkboxes, and radios.
- Use existing `components/ui` primitives wherever available.
- Verify themed appearance, keyboard navigation, focus treatment, accessible names, and localization.
- Justify any exception in the implementation plan and document it in `docs/engineering/design-language.md`.

## Configuration and Dependency Impact

Apply these checks when changing configuration, provider selection, authorization, or availability:

- Trace the effective runtime configuration from its source through the actual consumer.
- Distinguish configured, selected, enabled, and operational providers.
- Apply lockout protection, invalidation, and other destructive effects only to affected routes.
- Ensure previews and mutations share the same eligibility logic.
- Recheck mutable configuration inside the transaction under the appropriate lock.
- Test active and inactive providers, environment fallbacks, stale previews, concurrent changes, and preservation of unaffected state.

## Dependency & Test Authoring Rules

Apply these rules to every dependency update and every test:

- Derive selected tool/runtime versions from their existing source of truth. Never duplicate the current release in a test or test-environment image pin.
- Version assertions must express documented security minimums or compatibility between packages used together. Compare resolved versions; overlapping manifest ranges and isolated nested toolchains need not be identical.
- Check every present transitive resolution against its security requirement, while allowing upstream to remove that package. Require direct dependencies that the application still uses.
- Assert observable behavior and parsed DOM/CSS values. Do not freeze harmless serialization, generated class names, build log wording, or dependency error prose unless that representation is itself an application contract.
- Cover valid newer-version fixtures as well as known-bad cases when changing a dependency guard. Keep behavior, security, and coverage failures blocking.

## Automated PR Review & CI Follow-Up

When checking an open PR (on user request or post-push review):

- Check CI results and automated review feedback independently.
- Inspect review summaries, inline comments, and unresolved review threads against the current head SHA.
- Evaluate each finding against the actual code before acting.
- Report confirmed defects, disputed findings, and outstanding review status clearly.
- Do not recommend merging while confirmed defects remain unresolved.
- On CI failure, gather the failing workflow/job/check, command/test, concise logs, relevant files/lines, likely cause, and suggested fix before editing code.
- Obtain fresh `"ship it"` authorization for any substantive follow-up fix.
