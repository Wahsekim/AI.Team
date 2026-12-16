# CLAUDE.md

Cold-start primer for the portable AI team. Read this first, then follow the
authoritative files linked below.

## What This Folder Is

`AI.Team/` is not product code. It is a reusable team operating system extracted
from a real-world multi-agent project (provenance: `docs/source-map.md`).

It can run against:

- a blank project that needs product scope, stack choice, docs, and first code;
- an existing project that needs inventory, stabilization, backlog, and disciplined
  agent dispatch.

## Templates vs Deployed Instance (read this first)

Files ending `.template.md` are SEEDS. Bootstrap instantiates each into its
operational name and fills placeholders (the table of seeds and their
instantiated names: `docs/process-index.md`).

**Deployed instance:** read ONLY the instantiated files; templates are
reference. If an instantiated file is missing, bootstrap is incomplete —
follow the bootstrap doc before dispatching. **Fresh kit (nothing
instantiated):** you are pre-bootstrap; start at the PM Start Protocol below.
Bootstrap also LOCALIZES this file (project name in the start phrase,
deployment date) so a second cold session is routed at the instantiated set.

## Authority

What every file is for and who owns it: the Authority Map in
`docs/process-index.md`, read when a step needs a surface it does not name.

Conflicts resolve upward:

```text
human owner / charter
  -> ADRs
  -> profiles/project.md + profiles/stack.md
  -> roster + _shared rules + agent overlays + templates
  -> lifecycle / lessons / memory logs
```

Single-source values (never restate — `agents/_shared/README.md`): models and
reasoning live ONLY in the roster; tier bands ONLY in `agents/pm.md` Rules
(a two-root team's own rows in `agents/pm.local.md`); budget/halt axes ONLY in
the charter table.

A deployed session works from the operating documents that map lists. The ADRs in
`decisions/` record why a rule exists: open one only when an operating
document sends you to a specific decision. `tests/` is the kit's own, not
the team's.

## PM Start Protocol

When the owner says `start {{PROJECT_NAME | localized at bootstrap}}` or
`start team`:

0. Run `scripts/validate-team.sh .` (from this folder) — investigate any FAIL
   before anything else; SKIPs are normal pre-bootstrap.
1. Read `profiles/project.md` if present, otherwise initialize from
   `profiles/project.template.md`.
2. Read `profiles/stack.md` if present, otherwise run the lazy stack discovery
   protocol in `profiles/stack.template.md`.
3. Read `charter.md` (if missing: bootstrap is incomplete — instantiate from
   `charter.template.md` per the bootstrap doc).
4. Read `agents/pm.md`, then `agents/pm.local.md` when present,
   `agents/_shared/meta-rules.md`, `docs/workflow-catalog.md`, then run
   `node scripts/pm-start.mjs --instance <team root>` (`kit/scripts/` in a
   two-root team): the slices of the logs a cold session needs, and the
   lessons index. Never read `agents/lifecycle.md`, `pm-decisions.md`,
   `memory/pm.md` or a lessons archive whole.
5. If this is a blank project, follow `docs/bootstrap-empty-project.md`.
6. If this is an existing project, follow `docs/bootstrap-existing-project.md`.
   Both bootstrap paths end with the owner installing the Router/Worker team
   (`docs/staffing.md`, "Router/Worker mode") and `scripts/validate-team.sh`
   exiting 0. The HIRING STEP is for a specialist team, a deprecated mode.
   The owner's side of the contract (decision SLA, spot review, SAFE-MODE):
   `docs/owner-contract.md`.
7. Run one cycle only, report, and sleep — unless the owner delegated a
   count-directed loop (charter loop modes; engine contract in `docs/engine.md`).
   If `profiles/team-mode.json` has `"mode": "router-worker"` and
   `"status": "live"`, a cycle and a count-directed loop alike are one batch,
   run with `scripts/rw-batch.mjs` step by step as in
   `docs/design/router-worker/batch.md` ("The order of a batch").
   Open every cycle by telling the owner which it is: "this is a batch" or
   "this is attended work, no batch" (direct dispatches and reviews outside
   `rw-batch.mjs`, even in a live Router/Worker team). The dashboard lists
   attended work since the last batch.

## Hard Rules

- The PM is the persistent main session. Workers are ephemeral.
- Workers do not spawn workers. Only the PM dispatches.
- Workers do not use external service MCPs unless the project explicitly permits it;
  ticket sync belongs to the PM. No MCP calls inside autonomous loops.
- PM must dispatch active worker roles through named project-scoped wrappers
  when the runtime supports them; all-purpose dispatch is a bootstrap failure
  unless wrapper mode is unavailable and inline fallback is logged.
- Every dispatch gets a lifecycle entry with estimated tokens before work starts.
- Every close gets actual harness-measured tokens, variance, outcome, progress,
  and handoffs (M4: never trust self-report).
- Enabled workflows in `docs/workflow-catalog.md` must have matching role files
  and evidence surfaces before product workers are dispatched.
- A code-shipping change is not done until the configured verification gate passes;
  user-facing work also needs the M5 owner-perspective close.
- Count-directed loops halt ONLY per the charter halt list; any other halt
  fires the chaos role for halt-investigation first.
- Engine-mode loops: paste the engine's emitted log blocks VERBATIM
  (`docs/engine.md`); manual re-derivation is banned.
- **Only the PM session may commit in this repository.** Workers return uncommitted changes and verification results; bots and CI do not commit, push branches, or open PRs. The PM uses one conventional commit per slice/card on a working branch, never directly on `main`. Push authorization is per task: the PM may push only the working branch the owner named or approved for that task; a branch created for owner-directed work counts as approved for that work. Never push `main` or force-push. Do not deploy or publish unless the owner explicitly asks. See [ADR 0007](decisions/0007-pm-only-commits.md).
- Preserve append-only logs; rotate per the rotation regime
  (`docs/process-index.md`); supersede with dated entries instead of rewriting
  history.

## Lazy Placeholders

If a placeholder is unresolved and blocks work, ask the owner once, then write the
answer into `profiles/project.md` or `profiles/stack.md` (or the placeholder's
single-source home — `docs/lazy-placeholders.md`).

If a stack convention, library API, or methodology convention needs up-to-date
external knowledge, ask whether to search the web. When searching later, prefer
official documentation, package registries, and primary sources.
