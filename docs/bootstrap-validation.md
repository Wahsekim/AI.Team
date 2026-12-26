# Bootstrap Validation

The PM runs this once, before the first real dispatch on a project
(`agents/pm.md`). Verify the team deployment AGAINST THE FILESYSTEM (never
against a claim in another file):

1. `charter.md` exists (instantiated from `charter.template.md`, first-start
   placeholders resolved) and `CLAUDE.md` is localized.
2. `agents/roster.md` exists: a Router/Worker team's comes with its install
   (`docs/staffing.md`); a specialist team (deprecated) creates it from
   `agents/roster.template.md` per the hiring step.
3. Every ACTIVE roster role has one file at `agents/<role_id>.md`
   (`dormant`/`not-hired` roles need none until hired).
4. Every role file has a `Base Agent` section.
5. Every non-synthetic `base_agent_path` exists under the configured
   `base_agent_root` ON THIS MACHINE; if the library is absent, re-mark the
   affected roles `synthetic` (first-class mode) instead of blocking.
6. `agents/_shared/verify-discipline.md` and (if UI work is in scope)
   `agents/_shared/browser-access.md` exist, instantiated from their
   `.template.md` files with stack placeholders filled (env prefix recorded as
   `none` when the stack has none).
7. Workflow-triggered roles are present: `auditor`, `coach`, `chaos` when their
   workflows are enabled.
8. The dispatch path exists as real files — DEFAULT: one
   `.claude/agents/<project>-<role>.md` wrapper per ACTIVE roster row with
   model/reasoning/token budget copied from `agents/roster.md`; FALLBACK (only
   if the runtime cannot install wrappers): `.claude/agents/INLINE_BASE_AGENT_MODE.md`
   instantiated and inline mode noted in the roster. The roster's wrapper
   column must list only files that exist.
9. Enabled workflows in `docs/workflow-catalog.md` have evidence surfaces.
10. If count-directed loops are expected, the workflow runtime supports
    `.claude/workflows/run-n-rounds.js` or the hand-run loop rules are noted.
11. `scripts/validate-team.sh <deployment root>` exits 0.

If any item fails, stop bootstrap and fix the team deployment before spawning
product workers. Record the validation result in `memory/pm.md` (bootstrap
note) listing the paths actually checked — never write a "Verified" claim that
points at a nonexistent artifact.

Before product work starts, the PM can also answer:

- Which workflows of `docs/workflow-catalog.md` are enabled, deferred,
  profile-bound, or disabled?
- Which enabled workflows require `coach`, `auditor`, `security`, or `chaos`?
- Where are workflow-specific settings stored: profile, methodology file, ADR,
  or tracker?
