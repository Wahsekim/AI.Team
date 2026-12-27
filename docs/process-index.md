# Process Index

Single-page map for cold-start sessions and owner audit. This is an index, not
a duplicate of the authoritative files.

## By Task

| If you want to... | Read | Edit authority |
|---|---|---|
| Start the team | `CLAUDE.md`, `agents/pm.md` | PM |
| Understand templates vs instantiated files | `CLAUDE.md` -> Templates vs Deployed Instance; the table of seeds below | PM |
| Read the constitution | `charter.md` (seed: `charter.template.md`) | human owner |
| Configure project facts (incl. tracker adapter, workflow status) | `profiles/project.md` | PM + owner |
| Configure stack facts (incl. gates) | `profiles/stack.md` | Architect + PM |
| Bootstrap blank project | `docs/bootstrap-empty-project.md` | PM |
| Validate a bootstrap before the first dispatch | `docs/bootstrap-validation.md` | PM |
| Attach existing project | `docs/bootstrap-existing-project.md` | PM |
| Map logical Kanban states onto the tracker | `methodologies/kanban.md` -> Tracker Adapters | PM |
| See preserved portable workflows | `docs/workflow-catalog.md` | PM + Auditor |
| See team roles + models (single source) | `agents/roster.md` | owner + PM |
| See one role's base agent and overlay | `agents/<role_id>.md` | PM + Coach |
| Read the standing meta-rules (M1-M6) | `agents/_shared/meta-rules.md` | Coach |
| Check the single-source (anti-drift) map | `agents/_shared/README.md` | PM |
| Follow stack verification discipline | `agents/_shared/verify-discipline.md` (seed: `.template.md`) | Architect + PM |
| Follow browser-verification rules | `agents/_shared/browser-access.md` (seed: `.template.md`) | PM + owner |
| Build a worker brief (incl. Mandatory Brief Lines) | `agents/templates.md`; method: `docs/role-skills.md` | PM, maintained by Coach |
| See tier bands (single source) | `agents/pm.md` -> Rules | PM + Coach |
| See budget/halt axes (single source) | `charter.md` -> Canonical Budget/Halt Table | owner-ratified |
| Run a count-directed loop mechanically | `docs/engine.md`, `.claude/workflows/run-n-rounds.js` | PM |
| See dispatch history | `agents/lifecycle.md` | PM |
| See PM decisions | `pm-decisions.md` | PM |
| See PM state | `memory/pm.md` | PM |
| See lessons and coaching | `agents/lessons.md` (index) + `agents/archive/` | Coach |
| Understand self-improvement loops | `agents/self-improvement.md` | Coach + Auditor |
| Read the failure-class catalog (single source) | `docs/failure-classes.md` | Coach + Auditor |
| Run the mechanical integrity check | `scripts/validate-team.sh <root>` (PM wake step 0) | PM |
| Hire or retire a role (triggers) | `docs/staffing.md` | Coach proposes, owner ratifies |
| Check runtime assumptions / deployment hooks | `docs/harness-assumptions.md` | PM |
| Know the owner's duties + SAFE-MODE | `docs/owner-contract.md` | human owner |
| Port an instance lesson to the template | `docs/backport-ritual.md` | human owner |
| Check doc completeness | `docs/doc-completeness.md` | PM |
| Record an ADR | `decisions/0000-template.md` | owner-ratified |
| Wire Claude project agents, workflows and watchdog hooks | `docs/claude-integration.md`, `.claude/agents/README.md` | PM/owner |

## Authority Map

Instantiated names; pre-bootstrap, the `.template.md` seed stands in.
Conflicts resolve upward in the order `CLAUDE.md` gives.

| Surface | Purpose | Default owner |
|---|---|---|
| `charter.md` | constitution, loop modes, canonical budget/halt table | human owner |
| `profiles/project.md` | project facts and placeholders | PM + owner |
| `profiles/stack.md` | stack conventions, commands | Architect + PM |
| `agents/pm.md` | persistent PM loop + tier bands (single source) | PM |
| `agents/pm.local.md` | a two-root team's band rows and PM rules; the charter and the Rules of the kit's `agents/pm.md` win, its band row replaces the kit row of the same tier | Coach + PM |
| `agents/roster.md` | team roles; models/reasoning (single source) | owner + PM |
| `agents/_shared/meta-rules.md` | standing meta-rules M1-M6 | Coach |
| `agents/_shared/verify-discipline.md` + `browser-access.md` | verification + browser disciplines | Architect + PM |
| `agents/templates.md` | per-role brief templates | Coach |
| `agents/lifecycle.md` | append-only spawn log (counter rules) | PM |
| `pm-decisions.md` | terse PM dispatch ledger | PM |
| `memory/pm.md` | PM state, atomic counters, next-wake notes | PM |
| `agents/lessons.md` | one-line lessons index (Coach curates) | Coach |
| `agents/lessons-enforced.json` + `docs/lessons-enforced.md` | lesson clauses retired from role files because a check enforces them; the validator runs each check and prints the clause again when it no longer refuses (optional, created by the Coach) | Coach |
| `agents/self-improvement.md` | coaching/audit loops (catalog: `docs/failure-classes.md`) | Coach + Auditor |
| `docs/failure-classes.md` | canonical failure-class catalog + mechanical controls | Coach + Auditor |
| `scripts/validate-team.sh` | mechanical integrity checker (PM wake step 0, bootstrap gate; `--mode deployment` on deployed instances) | PM |
| `scripts/check-claude-compat.sh` | runtime version + wrapper-frontmatter gate (pre-bootstrap) | PM |
| `scripts/bootstrap-team.sh` | idempotent template instantiation (mechanical half of bootstrap); in a two-root instance writes only the instance root, never `kit/` (ADR 0009) | PM |
| `scripts/upgrade.mjs` + `docs/upgrade.md` | run a reviewed kit upgrade of a two-root instance step by step, stopping where someone is needed | PM |
| `scripts/pin-kit.sh` + `docs/upgrade.md` | record a reviewed kit upgrade in a two-root instance (`kit.lock`, engine copy, seeds to port) | PM |
| `scripts/migrate-to-instance.sh` | one-time move of a single-root deployment into an instance root | PM + owner |
| `scripts/preflight-run.mjs` | static launch preflight (engine dry-validation, live-wrapper registry, session freshness, product candidate) + frozen launch-bundle digest | PM |
| `scripts/reconcile-run.mjs` | atomic engine-run reconciliation (ledgers + counter, per-target idempotent; `--monitoring` Q3/Q4 attestation) | PM |
| `scripts/lifecycle-entry.mjs` | opens an attended lifecycle entry with the counter's number, closes it by number (close fields, variance); `external` writes the entry of a call the external reviewer answered, which `review-brief` does itself | PM |
| `scripts/now-utc.sh` | the only sanctioned ledger timestamp source (host UTC) | PM |
| `scripts/check-test-platform.mjs` | Fast check: no test file opens a batch on the platform of the host, unless its import says why (`// follows-host: <reason>`) | owner |
| `scripts/check-module-size.mjs` | Fast check: no module of `src/` is over the ceiling in bytes, since a reader that needs one function loads the whole file | owner |
| `scripts/check-public-data.sh` | CI gate: no tracker ids or denylisted client names in the tracked tree (names in the `PUBLIC_DATA_DENYLIST` secret) | owner |
| `scripts/owner-todo.mjs` | owner to-do list the dashboard shows: steps only the owner can run (`docs/dashboard.md`, "Owner to-do") | PM |
| `scripts/finding.mjs` + `docs/findings.md` | findings register (`findings.json`, tracked): confirmed problems, whether the owner or the system found each first, and the signal that detects each owner finding or why none can | PM |
| `scripts/pm-start.mjs` | start state of a team in one call: the slices of the logs the PM's load order names, the last batches, the open owner to-dos and the helper's unread hand-backs (`agents/pm.md`, "Pre-Cycle Load Order") | PM |
| `scripts/rotate.mjs` | rotates the logs over their byte caps into `agents/archive/` (Rotation Regime, below); prints the plan, writes with `--write` | PM |
| `scripts/helper.mjs` | starts the helper session of a team: a second session beside the PM that reads and talks, with no dispatch tool and a hook against a commit, a push or a file write outside its scratch folder; the PM starts it when the owner says `start helper` or hands a side conversation over to it (`--handoff`), the helper hands a result back through a file the PM reads on the helper's message or at its next start (`--handback`, `--read-handback`), and the team's `profiles/helper.json` names the plugins that are on in it (`docs/claude-integration.md`, "Helper Session") | owner |
| `scripts/measure-spawn.mjs` | per-subagent token meter from Claude Code transcripts (M4 fallback, lifecycle Harness Rule 9) | PM |
| `scripts/kit-measures.mjs` + `docs/kit-measures.md` | the kit's efficiency measures (tokens per committed ticket, review rate, first-pass rate, halts) from a Router/Worker team's archived batches | PM |
| `scripts/kit-signals.mjs` + `docs/kit-signals.md` | what is out of bounds in a Router/Worker team's archived batches (tokens per ticket by duty, unverified commits, unmetered runs, review and first-pass rates), each with a stable id and a state | PM |
| `scripts/lessons-stats.sh` | lesson citation counts from lifecycle `Lessons:` lines (Coach thresholds in `agents/coach.md`); the PM runs it and puts the output in the Coach's brief | PM |
| `scripts/measure-context.sh` + `docs/context-budget.md` | cold-start context ratchet | PM + Coach |
| `tests/` (`node --test tests/*.test.mjs`) | fault-injection suite for engine, validator, compat gate, watchdog | PM + Auditor |
| `docs/staffing.md` | expansion/retirement triggers | Coach proposes, owner ratifies |
| `docs/harness-assumptions.md` | runtime contract, degradation table, deployment hooks | PM |
| `docs/owner-contract.md` | owner duties + SAFE-MODE (human half of the charter) | human owner |
| `docs/backport-ritual.md` | instance-lesson → template porting ritual | human owner |
| `.claude/workflows/run-n-rounds.js` + `docs/engine.md` | count-directed loop engine + contract | PM |
| `decisions/` | ADRs and decision history | owner-ratified |
| `docs/process-index.md` | map of process surfaces + rotation regime | PM |
| `docs/workflow-catalog.md` | portable workflow inventory | PM + Auditor |

## Seeds And Their Instantiated Names

Bootstrap instantiates each `.template.md` seed into its operational name and
fills placeholders (`scripts/bootstrap-team.sh` is the mechanical half).

| Seed | Instantiated as (what deployed sessions read) |
|---|---|
| `charter.template.md` | `charter.md` |
| `profiles/project.template.md` | `profiles/project.md` |
| `profiles/stack.template.md` | `profiles/stack.md` |
| `profiles/review.template.json` | `profiles/review.json` (Router/Worker review triggers, project part) |
| `agents/pm.local.template.md` | `agents/pm.local.md` (two-root only: the team's band rows and PM rules beside the kit's `agents/pm.md`) |
| `agents/_shared/verify-discipline.template.md` | `agents/_shared/verify-discipline.md` |
| `agents/lifecycle.template.md`, `agents/lessons.template.md`, `memory/pm.template.md`, `pm-decisions.template.md` | the same names without `.template` (ledgers; never tracked in the kit) |
| `agents/_shared/browser-access.template.md` | `agents/_shared/browser-access.md` (UI projects) |
| `agents/_seeds/INLINE_BASE_AGENT_MODE.template.md` | `.claude/agents/INLINE_BASE_AGENT_MODE.md` (seeds live OUTSIDE the runtime agent registry: the runtime registers every frontmatter file under `.claude/agents/` as a live agent type) |

## Rotation Regime (THE standing rule for append-only surfaces)

Every append-only surface runs **slim-active + archive**:

- Applies to: `agents/lifecycle.md`, `agents/lessons.md` (index + archive),
  `pm-decisions.md`, `memory/pm.md`, `messages/` (engine-emitted blocks
  included).
- The ACTIVE file stays small enough to read every cycle. Byte caps:
  `agents/lifecycle.md` 100,000, `pm-decisions.md` 100,000, `memory/pm.md`
  40,000 (`src/rotate/caps.mjs`). Indicative cap: lessons index ~150 lines.
- `scripts/validate-team.sh` (`log-caps`) WARNs when one of the three logs is
  over its byte cap. Rotate them between batches with
  `node scripts/rotate.mjs --instance <team root>` (`kit/scripts/` in a
  two-root team): it prints the plan, and `--write` does it. It leaves a log
  under its cap alone and refuses while a batch is open.
- Rotation moves history byte-identical to an immutable archive file
  (`agents/archive/` for the three logs, `messages/archive/`), keeping a short
  verbatim tail in the active file for continuity.
- Archives are immutable evidence — never rewritten, opened only when an index
  line or investigation needs them, NEVER read in full during normal cycles.
- Counters derived from a rotated log (hardening counter) are RECONCILED at
  rotation time; the structured counter block in `memory/pm.md` is canonical.
  The command changes no counter and prints each one that names an entry now
  only in an archive.
- Lifecycle-specific: monotonic `[NNN]`, one header per entry ever, no
  duplicate numbers, no second "close" headers (`agents/lifecycle.md` counter
  rules). The active file keeps every entry from the oldest open one on, the
  last `### BATCH` block, the block of a run not yet attested and reconciled,
  and the last ten entries.
- Engine-emitted blocks are pasted verbatim, then rotate like everything else.
- Router/Worker team: the kit reads only the active `pm-decisions.md` and
  `memory/pm.md`. Only the rotation command reads their archives, to finish a
  rotation that was cut off, and `settle` of a batch aborted without its
  record of verdicts, to find a `REVIEW` line of that run. Rotate `pm-decisions.md` only while no
  batch is open, and keep in the active file, verbatim, the newest
  `MODE SWITCH` or `LIMITS CHANGED` line that ends in `limits sha256:...` and
  every `SETUP COMMANDS CONFIRMED` line that no later `RUNS SETUP COMMANDS`
  line has used: without them the next `before` refuses until the owner
  confirms again. Keep too the `ESCALATED` lines of open escalations, the
  `ESCALATED` and `REVIEW ... FINAL` lines of a batch whose review is not
  finished, and the `OUTSIDE REVIEW` lines of the open outside review, or the
  kit writes them a second time; and the last `MODE SWITCH` line of a team that
  is not live. The command keeps all of these, and
  the tail of the file: the last 30,000 bytes, cut at a line start, and never
  fewer than the last 20 lines that are not blank. In `memory/pm.md` the `## Counters` block stays in the active
  file; only dated blocks move. A rotation of `pm-decisions.md` or
  `memory/pm.md` leaves one `Rotated ...` line that names its archive. Leave
  that line in place: it shows that the rotation finished.

Supersede with dated entries instead of rewriting history, everywhere.

## Drift Detection

Watch for:

1. profile drift: local repo changed but `profiles/stack.md` still says old commands;
2. docs drift: product behavior changed but user/technical docs did not;
3. lessons drift: `agents/lessons.md` index says one behavior, overlays/templates say another;
4. charter drift: new owner instruction changes non-negotiables without ADR;
5. token drift: repeated variance but the `agents/pm.md` band table not updated;
6. dispatch drift: workflow mentions reviewer/chaos role but no matching role file;
7. workflow drift: enabled workflow lacks evidence surface or profile status;
8. single-source drift: a model, band, or budget value restated outside its home
   (`agents/_shared/README.md`);
9. counter drift: structured counter vs close-line increments diverging;
10. primer drift: `CLAUDE.md`/`README` no longer match charter + ADR state
    (Auditor checklist item);
11. dangling-reference drift: citing an ADR number, wrapper file, log, or
    example profile that does not exist on disk — verification claims must
    point at real artifacts;
12. instantiation drift: an operational file referencing a `.template.md` as
    if it were the deployed instance (or vice versa);
13. staffing drift: a non-active roster row with a live wrapper, or a hired
    role without role file/wrapper (`docs/staffing.md`).

**Mechanical coverage:** `scripts/validate-team.sh` re-derives items 8
(partially: caps/bands/models), 9 (lifecycle side), 11 (wrapper existence),
12 (template-as-instance) and 13 (active-row wrappers) — run it at PM wake
step 0 instead of eyeballing. The remaining items stay human/Auditor checks.

## Update Triggers

Update this file only when a new process surface appears or a surface moves.
Do not centralize rule text here.
