# Count-Directed Loop Engine (`run-n-rounds`)

Contract doc for `.claude/workflows/run-n-rounds.js` — the mechanical executor
for owner count directives ("run N rounds"). Ported from the source project,
where the maintainer used it across multi-batch loops (maintainer experience,
not independently published evidence); its deterministic behavior is verified
by the shipped fault-injection suite (`node --test tests/*.test.mjs`).

## Why an engine

A PM asked to run N rounds is structurally tempted to judgement-halt early
("diminishing returns", a worker's HALT verdict, "codebase looks solid") — the
author-identity trap: the PM authored the dispatches, so she feels she owns the
count. She does not; the count is the owner's boundary. Encoding the count as a
literal `for (i < N)` makes it a runtime fact the PM cannot re-frame. The
inverse risk appears instead — runaway / failure-to-halt — which the engine's
guardian node audits.

## When to use the engine vs single dispatches

| Situation | Use |
|---|---|
| One ticket, one worker | plain dispatch per `agents/pm.md` cycle |
| Owner count directive, PM hand-runs each cycle | hand-run loop under the charter halt rules (Q-gate at every cycle close) |
| Owner count directive, N >= ~3, plan can be pre-scoped attended | the engine |
| Work requiring tracker/MCP mid-loop, or same-session continuations mid-loop | NOT the engine — those are main-session carve-outs |

Precondition: the plan's `agentType` values are the project wrapper names from
`agents/roster.md`, and wrappers mode REQUIRES `allowedAgentTypes` — the
roster-derived wrapper-name list — because the workflow body cannot read the
roster itself; every worker/verifier/guardian type is validated against it
per dispatch (R7-03). If the deployment runs documented inline mode instead
(`.claude/agents/INLINE_BASE_AGENT_MODE.md`), `general-purpose` + inlined
persona is the sanctioned fallback — never an undocumented default.

## What the engine owns

- hard `for (i < N)` count bound — N is a **ceiling, not a quota**; board
  exhaustion is a legitimate stop, make-work to reach N is a violation;
- Q5 token-burnout gate: halt at 80% of the pre-declared per-invocation
  ceiling, measured **launch-spend-relative** (a `spent0` baseline captured at
  script start — `budget.spent()` is turn-cumulative, so gating on the raw
  value can kill the loop at iteration 0 before any worker runs).
  **Granularity:** the gate is checked before each dispatch only; one oversized
  iteration can overshoot the ceiling before the next check — the guardian
  audits `budgetGateCorrect` post-hoc;
- per-iter worker dispatch with a validated schema return, including a
  `terminalStop` field that deterministically breaks the whole loop;
- verifier gate (check worker) as an unconditional code path for code-shipping
  iters, **fail-closed** three ways: a missing/thrown verifier verdict on a
  code-shipping iter routes to `fixRetestQueue`; a `pass=true` verdict is
  REJECTED unless `commandsRun` lists actually-executed commands, all with exit
  code 0 (executable-oracle grounding — no pass by code-reading); and a
  `pass=true` with `staticPass=false` or `e2ePass=false` is rejected as an
  inconsistent verdict (sub-gates are enforced; verifiers return
  true-with-note when a sub-gate is n/a for the ticket);
- **per-spawn token attribution**: the engine records SEPARATE harness spend
  deltas for each worker (`results[i].workerTokens`), each verifier
  (`results[i].verifierTokens`), and the guardian (`guardianTokens`) — never a
  fused per-iter number, never aggregate/N;
- a guardian verify node (chaos role) auditing runaway / missed-halt risk /
  budget-gate correctness / dropped fix-retests;
- mechanical log emission: a paste-ready lifecycle block (`### BATCH` header +
  numbered entries + a numbered guardian-verdict entry) and a `messages/` log
  block, returned in `mainSessionTodo`.

## Honesty note on grounding

`commandsRun` grounding raises the bar substantially but the content is still
verifier-REPORTED: a hallucinating verifier defeats it. The guardian
cross-checks patterns and token deltas, not command transcripts. Treat the gate
as strong evidence, not proof; M4 distrust still applies.

## Main-session carve-outs (the engine MUST NOT do these)

1. **Tracker/MCP sync** — banned in-loop (hang risk is unbounded inside a
   workflow body); the PM pre-scopes the plan attended and batch-syncs after.
2. **Audit-file writes** — lifecycle / pm-decisions / lessons / memory are
   serial-PM-only; the engine only EMITS preformatted blocks.
3. **Fix-retest drain** — `agent()` is a cold spawn; see "Fix-retest drain
   rule" below.
4. **Q3 (hardware) + Q4 (owner input) halt observation** — a workflow body has
   no IO or clock; the main session watches around the run, and the guardian
   flags `missedHaltRisk` unless that watch is attested. A standing
   Router/Worker batch (`standingBatch`) has no watcher by design and is
   attested after the run instead.

## Fix-retest drain rule

Whether the main session can CONTINUE a session that a workflow spawned is a
harness capability that must be verified per deployment (chaos-gate it once).
The rule, in preference order:

1. If the harness exposes the workflow-spawned worker session — continue it
   with the verifier failure report verbatim (normal same-session fix-retest).
2. Otherwise (assume this until verified): a FRESH scoped fix spawn that
   inlines the verifier failure report + the worker's files-touched summary is
   the sanctioned path. Log `Session: resumed-fresh` in the lifecycle entry.
   This does NOT violate the PM's "never spawn fresh" anti-pattern — that rule
   applies only when continuation is actually available.

With `maxAttemptsPerTicket` above 1 the engine performs path 2 itself, inside
the loop and bounded by that number, for the one case it can judge: a real
failed verdict on a clean execution. What is left in `fixRetestQueue` after
the last attempt is drained by the main session under this rule.

## Args contract

```js
{ rounds, plan, date, nextLifecycleNumber, executionMode, budgetCeilingTokens,
  failurePolicy?, maxAttemptsPerTicket?, runId?, launchManifestDigest?,
  standingBatch?, workerRules?, guardRules? }
```

**Preflight first (review 2026-09-25, F-02 / Slice B).** Before invoking the
engine, run the static launch preflight on the exact args file:

```bash
node scripts/preflight-run.mjs <args.json> --team-root . \
  --product-root ../<product> --session-started "$(scripts/now-utc.sh)"   # session start, not launch time
```

It dry-runs the REAL engine validator (zero dispatch), proves every dispatched
`agentType` exists as a live wrapper whose frontmatter `name` matches, rejects
seeds/placeholders inside `.claude/agents/`, flags wrappers modified after the
session started (the runtime's hot reload has documented exceptions), checks the
product root is a clean git tree, and freezes the whole policy/input bundle
(wrappers, role files, charter, profiles, shared rules, ADRs, product primer,
engine, args) behind ONE `launchManifestDigest`. In a two-root instance (run it
as `node kit/scripts/preflight-run.mjs ... --team-root .`) each policy file is
read from the instance if it exists there, otherwise from `kit/`, and frozen
under that path; `kit.lock`, `kit/CLAUDE.md` and the kit ADRs are frozen too.
It fails when `agents/pm.md`, `agents/templates.md` or the meta-rules are
missing, when the instance holds its own copy of one of those three, when the
engine copy differs from the kit engine, or when a versioned `kit/` has local
changes or is not at the commit in `kit.lock`. Pass that digest as
`args.launchManifestDigest`: the engine echoes it in `results` and the `### BATCH`
header, so a mid-run policy edit is detectable at reconciliation by re-running
the preflight and comparing digests. Re-run it before the closing commit, on
the arguments the run kept (a Router/Worker batch keeps them as `args` in
`rw-batch.json`), with the same `--team-root` and `--product-root`, with
`--allow-dirty-product`, since the workers' changes are uncommitted by then,
and without `--session-started`. The digest covers the manifest's `bundle`:
the team root path, the arguments in canonical form and their counts, the
engine, each dispatched wrapper and the role files it names, the policy
files, the kit pin, and the product's root path, candidate commit and primer.
Recorded under `observed`, and not part of it: where the args file lies and
how it is spaced, the digest echoed into it, whether the product tree has
uncommitted changes, each file's modification time, the session start and
freshness, and the Claude Code and Node versions. The preflight is static:
it cannot see the runtime's live registry — a `PREFLIGHT-PASS` with
`observed.session.freshness: unknown` records that uncertainty rather than
pretending the guardian was probed.

**Policy freeze + owner directive inbox (recommendations 4, 15, 16).** From
preflight to reconciliation, every file in the frozen bundle is READ-ONLY —
wrappers, charter, ADRs, profiles, shared rules AND the product primer. Owner
instructions that arrive mid-run are queued (acknowledged in `messages/<date>.md`
with the adoption boundary "next batch") and applied at reconciliation, never
hot-patched into a running batch. The urgent exceptions take effect immediately
and are the ONLY reason to stop a batch from outside: stop, security incident,
permission revocation, exhausted budget.

**Strict validation (fail-closed):** every field is validated BEFORE any
dispatch; any violation (including a malformed JSON args string) returns
`{errorCode: 'invalid-args', validationErrors: [...], dispatchedCount: 0}`
with zero agents run. `rounds` and `nextLifecycleNumber` must be positive
safe integers (`rounds` <= 300, plan <= 300 items); `date` must be a real
`YYYY-MM-DD` calendar date; briefs are size-capped (200k chars);
ticket/agentType are length-capped and reject control characters (they land
in lifecycle headers).

- `executionMode` (REQUIRED): `'wrappers'` — every agentType (worker,
  verifier, guardian) must be an explicit roster wrapper name;
  `'general-purpose'` anywhere is a validation error. `'inline'` — the
  documented INLINE_BASE_AGENT_MODE fallback; generic types allowed with the
  persona inlined in the brief. There is NO silent fallback between modes.
- `budgetCeilingTokens` (REQUIRED): a run without a declared Q5 ceiling is an
  invalid invocation — the old silent `budget.total` fallback is gone.
- `failurePolicy` (default `'halt-on-failure'`): the loop STOPS after any
  iteration that needs recovery (unknown side effects, failed/missing
  verification, blocked/no-progress worker) — later workers never build on an
  unattested workspace. `'continue'` is legal ONLY for plans the caller
  asserts are per-ticket isolated and dependency-free. `'skip-dependents'`
  is legal ONLY with `standingBatch` (ADR 0010, amendment of 2026-12-03):
  when a code ticket's verifier returns a FAILED verdict and the iteration has
  no ownership violation, scope drift or pending delivery, the loop goes on;
  every later item with a `dependsOn` path to it is closed without a dispatch
  (`workerStatus`/`verificationStatus` `'skipped'`, `attempts: 0`,
  `skippedBecauseOf`: the failed tickets, its own lifecycle entry ending
  `not dispatched`), and the others run. Every other recovery case (worker
  error, null or invalid report, blocked or no-progress worker whose check
  passed, missing verdict, ownership violation, scope drift, pending
  delivery) halts at once, as do terminal stops and the Q5 gate. Two more
  halts belong to this policy: a `pass: true` rejected for its grounding is a
  broken checker (`broken-checker halt`), and two consecutive dispatched
  tickets whose checks failed the same way (the same failing commands, or the
  same summary when the verifier names none; a pass between them resets it)
  give `repeated-failure halt`. The Guardian is told that one isolated failed
  check is not runaway, and an identical failure repeated still is.
  Under every policy the per-iteration facts it receives carry `failure` for a
  ticket whose check failed: the value this stop rule compares, cut to 200
  characters, or the reason when the engine rejected the verifier's report.
  Beside a failing command they also carry `checkerSaid`, the checker's
  summary cut to 200 characters, so the Guardian can read the stated cause.
- `maxAttemptsPerTicket` (optional, integer 1 to 3, default 1 = no in-loop
  retry): with a higher value, a code-shipping ticket whose verification
  FAILED on a clean execution is attempted again inside the same iteration by
  a FRESH worker and a FRESH verifier. The retry worker gets the plan item's
  brief unchanged, followed by the attempt number and the verifier's report
  (summary, failures, commands) as one sanitized line of at most 4,000
  characters, marked as data. The verifier brief is the same for every
  attempt. Not retried, and routed to the main session as before: a blocked,
  no-progress, erroring or invalid worker, a terminal-stop request, an
  ownership violation, a missing or ungrounded verdict, and a ticket with
  `deliveryRequired`. No retry starts once the Q5 gate has tripped. A ticket
  still failing on its last attempt takes the normal fix-retest route and
  `failurePolicy` applies. Every attempt spends against the one ceiling, so
  size the ceiling for the retries you allow.

- `date` (YYYY-MM-DD) and `nextLifecycleNumber` are REQUIRED — the workflow
  body has no clock and cannot read `agents/lifecycle.md` to count entries.
- `runId` (optional, `[A-Za-z0-9._-]{1,64}`) — reconciliation idempotency
  key; derived as `run-<date>-<NNN>` when omitted. It appears in the
  `### BATCH` header so a re-run can be detected before pasting twice.
- `plan[]` items: `{ticket, title?, workKind?, layers?, agentType, model, brief,
  isCodeShipping, deliveryRequired?, estimatedTokens?, verifierEstimatedTokens?,
  verifierBrief, verifierAgentType, verifierModel, dependsOn?, checkOnly?}`. `dependsOn`
  (only with `failurePolicy: 'skip-dependents'`) lists tickets of earlier
  items, each once. `checkOnly: true` (only with `standingBatch`, on a
  code-shipping item with no landing step; ADR 0010, amendment of
  2026-12-09) dispatches the item's verifier alone: the kit resumed work that
  passed its check in an earlier batch. Models/agentTypes come
  from `agents/roster.md` (single source); briefs are built from
  `agents/templates.md` before the run; verifier briefs re-paste the stack's
  env/command discipline verbatim (`_shared/verify-discipline.md`).
  `isCodeShipping` is a REQUIRED EXPLICIT boolean on every item —
  verification opt-out by omission is rejected at validation.
  `acceptanceCount` (a positive integer) is the number of the ticket's
  acceptance items: the worker is told, after its brief, to go through them
  one by one before it returns, and the verifier then returns one clause
  verdict for each (`clauses`). It is REQUIRED on a code-shipping item of a standing
  Router/Worker batch, where the kit writes it. A plan the PM writes by hand
  may leave it out: its worker is told of no items, its verifier is asked for
  no clauses and judged as before.
  - **Presentation metadata (F-05):** `title` (<= 120 chars, no control
    characters), `workKind` (`feature|screen|protocol|infrastructure|test|
    documentation|maintenance|mixed|unspecified`) and `layers` (<= 8 project
    tags, multi-valued: a task can be UI *and* data). Titles come from the
    tracker/backlog snapshot the PM planned from and are frozen in the plan —
    no live tracker fetch in-loop. IDs stay identity; a title never routes,
    grants, or implies a category (`workKind` is declared, never inferred from
    a "frontend" wrapper name). Legacy plans without titles get the honest
    ID-only label; nothing is guessed. Agent labels are the compact form
    `<ticket> · <title> · <Build|Verify|Audit>` (iteration number and runtime
    slug stay in `results[]` and the ledgers), built by ONE formatter shared
    with `src/loop/display.mjs` (parity-tested).
  - **Delivery requirement (F-01):** `deliveryRequired: true` means the ticket
    is NOT done until the worker reports `delivery: {status: 'landed', ref}`;
    a denied commit is `status: 'failed'` (a permission denial is a failed
    delivery, not a note). Not every task needs a landing step — declare it
    per item; a failed OPTIONAL landing never blocks accepted work.
  - **Estimates (F-07):** `estimatedTokens` / `verifierEstimatedTokens` are the
    PM's pre-dispatch estimates in ENGINE units; the engine turns them into
    typed variance observations (below).
- `standingBatch` (optional, `true` only) — set by
  `src/router-worker/run-args.mjs` for a standing Router/Worker batch
  (ADR 0010, amendment of 2026-11-26). It changes only what the Guardian is
  asked: no observer watches the run by design and the main session attests
  Q3/Q4 after it (`reconcile-run.mjs --monitoring`), so `missedHaltRisk` is
  true only for a halt signal in the run data the loop did not honour; the
  ceiling comes from the owner's limits, so `budgetGateCorrect` judges only
  whether the gate tripped when the spend crossed 80% of it. What `clean`
  requires does not change. The return adds `budgetStatus.gateTrace` (below),
  from which the kit judges the gate (ADR 0010, amendment of 2026-11-26 on the
  gate trace). Without it the Guardian's brief and the return are unchanged.
- `workerRules` (`{ exec, check }`, each a string of at most 66726
  characters) and `guardRules` (a string of at most 66760 characters) —
  required with `standingBatch` and refused without it: each duty's rules
  files as `src/router-worker/worker-rules.mjs` renders them, once per batch.
  The engine appends `workerRules.exec` to every worker prompt and
  `workerRules.check` to every verifier prompt, after the brief, and places
  `guardRules` before the Guardian's questions; each section says what takes
  precedence over it (`docs/design/router-worker/batch-reference.md`, "The
  workers' rules").
- `launchManifestDigest` (optional, `sha256:<64 hex>`) — the frozen-bundle
  digest from `scripts/preflight-run.mjs` (above); echoed, never verified
  in-loop (no IO).
- `budgetCeilingTokens` — the Q5 ceiling. **Computable on every loop:**
  - **First loop (no history):** `sum of per-iter tier estimates
    (worker + verifier, from agents/pm.md Rules bands) x 1.3`.
  - **Subsequent loops:** `observed-per-round x N x 1.3` (observed-per-round =
    mean per-iter spend from the previous batch's `spentTrace` deltas).
  - If omitted, the invocation is REJECTED (`invalid-args`, zero dispatch) —
    there is no fallback to `budget.total`: gating against a number nobody
    declared produced vacuous ceilings, so the field is mandatory.
  - **Unit:** the gate reads the runtime's `budget.spent()`, which counts the
    OUTPUT tokens of the turn. That is not the lifecycle `Tokens:` unit
    (`input+cache_creation`). In the E-01 smoke run (2026-11-13) the engine
    counted 7,593 for a call the lifecycle meter put at 59,717. A first-loop
    ceiling built from tier bands in the lifecycle unit is therefore several
    times too loose; once one batch has run, use the `spentTrace` formula,
    which is in the gate's own unit.
  - This is a PER-INVOCATION gate — the PM tracks the cumulative cross-batch
    loop ceiling herself (charter budget/halt table). Conflating the two axes
    caused a false-halt in the source project.

## Return contract — how to read it

- **Three status axes per iteration (F-01 / Slice C)** — never collapse them:

  ```text
  executionStatus  = workerStatus: succeeded | terminal_stop | blocked | no_progress | null_result | invalid_worker_result | error | skipped (skip-dependents, no dispatch) | check_only (checkOnly item: the verifier alone)
  acceptanceStatus = pending | accepted | rejected      (code: grounded verifier PASS/FAIL; non-code: execution ok + no drift/ownership violation)
  deliveryStatus   = not_required | pending | landed | failed   (landed needs a ref; the PM verifies the ref — self-report is not a receipt)
  done             = execution ok AND accepted AND (not_required | landed)
  ```

  A green execution tick is never Done. The US-02 shape (worker `progress:true,
  blocked:false`, commit denied) is `succeeded / accepted / failed / done=false`
  and routes to `recoveryQueue` (halt under `halt-on-failure`). `doneCount` and
  `deliveryPendingCount` summarize the batch; `allPassed` requires every
  iteration `done`.
- **`coaching` (F-07)** — `{meter, varianceThresholdPct: 50, observations[],
  beyondThresholdCount}`. Each observation is `{id, kind: worker|verifier,
  estimatedTokens, measuredTokens, variancePct, beyondThreshold}` with a unique
  id (`<runId>:iter<N>:<kind>`); the count is derived mechanically with a STRICT
  `> 50%` rule (the review's five inputs yield four, not five). `meter` states
  the unit: `budget.spent()` deltas (output tokens), NOT the lifecycle `Tokens:` unit and NOT provider billing — never convert
  engine deltas with an aggregate ratio or compare across meters; the workflow
  usage summary is a different meter with different scope (cache, retries).
- **`launchManifestDigest`** — echoed from args (or `null` = no preflight
  recorded); also bound into the `### BATCH` header as `manifest: sha256:…`.
- **One truth derivation, no contradictions** (single source in the script):
  - `allPassed` — batch QUALITY only. STRICT conjunction: every worker
    `succeeded`/`terminal_stop` (a `blocked` or `no_progress` worker is NOT
    success — and a terminal-stop REQUEST from a blocked/no-progress worker
    does not upgrade it), no unknown side effects, every required
    verification `passed`, both queues empty, guardian ran AND returned a
    consistent `clean`.
  - `budgetGateTripped` / `haltRequiresAcknowledgement` — final loop spend
    crossed the Q5 threshold (including a last-iteration or guardian
    overshoot), or the loop stopped for a cause needing action
    (token-burnout / terminal-stop / failure-policy / worker error).
  - `nextInvocationBlocked` — guardian not clean, any queue non-empty, budget
    tripped, or an unacknowledged halt. NOTE: `allPassed=true` does NOT imply
    unblocked — a batch can be all-green work that still exhausted its
    budget.
  - `safeToContinue` — THE one field automation may read alone: quality
    green AND the WHOLE count directive done (a plan shorter than N sets
    `planShortfall` and kills it — grooming needs the main session, R5-04)
    AND no budget/halt condition pending.
  **Never read `haltReason` for quality**: `count-complete` means all N
  DISPATCHED, not all passed.
- Per-iteration records carry three explicit state fields (no nullable
  booleans with dual meanings):
  - `workerStatus`: `succeeded | blocked | no_progress | null_result | error
    | invalid_worker_result | terminal_stop | check_only` — `blocked`/`no_progress` route
    to `recoveryQueue` (dispatched ≠ effectively done);
    `check_only` is a `checkOnly` plan item: no worker call, `worker: null`,
    one attempt, never retried, done when its verifier passes, and one
    `verifier` entry in the gate trace with no `worker` entry;
    `null_result`/`error`/`invalid_worker_result` mean the worker vanished,
    threw, or returned a report missing required fields (the engine
    shape-checks the RAW report itself before sanitizing — runtime schema
    enforcement is not assumed, R5-02/R7-08) and its `sideEffects` are
    `unknown` (it may have half-changed files). `progress:true` with zero
    `filesTouched` AND zero `decisionsCount` is evidence-free and demotes to
    `no_progress` (R7-02);
    **Known limit:** the record's `progress` field is the worker's own
    report, so a `blocked` worker that wrote a file returns `progress: true`
    (E-02 smoke run, 2026-11-13: blocked, verification failed, `progress:
    true`). Under `halt-on-failure` this has no effect: the iteration goes to
    recovery and the loop stops. Under `continue`, and under `skip-dependents`
    for a blocked worker whose check failed, repeated blocked iterations
    would not look like no-progress iterations; read `workerStatus` and
    `blocked`, not `progress`, when judging a pile-up. Owner decision
    2026-11-13: the engine is not changed for this;
  - `ownershipViolation` (per record, EVERY ticket type): the worker reported
    writes to serial-PM/owner-only surfaces (charter, roster, lifecycle,
    pm-decisions, lessons, memory/, messages/, decisions/) — a verifier pass
    does not authorize that write; the record routes to recovery and the main
    session reads the real git diff (R7-01);
  - `verificationStatus`: `not_applicable | passed | failed | unproven |
    missing | blocked_by_worker_error` — a code-shipping iter counts ONLY on
    `passed`; `missing` (gate threw/null/budget-blocked) and
    `blocked_by_worker_error` are fail-closed into the queues; `unproven` (no
    acceptance clause failed, one the verifier could not prove either way) goes
    to recovery only and is not retried (clause verdicts:
    `docs/design/router-worker/batch-reference.md`);
  - `sideEffects`: `none_reported | known | unknown`.
  A code-shipping iteration that terminal-stops STILL gets its verifier gate
  before the loop breaks — `terminalStop` only stops FURTHER iterations.
- **Guardian consistency is enforced**: a `clean` verdict alongside any
  failure flag (`runawayDetected`, `missedHaltRisk`, `budgetGateCorrect:
  false`, `droppedFixRetest`) is demoted fail-closed to
  `main-session-action-required` with `guardianConsistencyFailure` set.
- `runIncomplete` (halted before finishing the planned iters) is distinct
  from `planShortfall`/`needsGrooming` (the plan was shorter than N) —
  early halts can never masquerade as a fully-run board.
- `budgetStatus` reports `{ceiling, loopSpent, overshootTokens, tripped}` — the Q5
  gate checks before worker AND verifier dispatches, but one oversized spawn
  can still overshoot; overshoot is visible, never silent. With
  `standingBatch` it also carries `gateTrace`: one entry
  `{spawn: 'worker'|'verifier', iter, attempt, loopSpent, dispatched}` per
  gate decision, in order, written where the gate is consulted (before each
  worker, retry and verifier dispatch, and the halt after an iteration, which
  declines the next ticket's worker). A dispatch that did not consult the gate
  leaves no entry.
  - **A resumed run (`resumeFromRunId`) is measured only in part.** The
    runtime returns the results of the calls that finished before the stop from
    its log. `budget.spent()` counts the current turn, so it does not move for
    them. The engine takes a report that came back at no spend as a call that was
    not measured: its `workerTokens`, `verifierTokens` or `guardianTokens` is
    `null`, never 0, and no variance is computed from it.
  - `budgetStatus.unmeasured` is `{calls, cause}` and is there only when a call
    was not measured. `loopSpent` and every `loopSpent` of the gate trace are
    then a lower bound, and each trace entry after such a call carries
    `unmeasuredCalls`, the count so far. The gate still trips on the part it
    measured. It cannot trip on the part it did not see.
  - `cause` is `resumed-run` when the calls that were not measured all came
    before the first one that was. That is the order in which the log replays a
    run. The engine infers it: the runtime does not tell a script that it was
    resumed. Any other order, or a meter that counted no call at all, is
    `unknown`.
  - The Guardian is told so and asked for `budgetGateCorrect: false`. When it
    does not answer `true`, or gives no answer at all (it threw or returned
    nothing), the engine adds a finding of its own to `guardian.findings` that starts with `budget-gate-unverified:resumed-run:`
    or `budget-gate-unverified:unknown:`. The verdict is left as it is.
  - For a Router/Worker batch, `settle` sets the whole output, read from the
    transcripts, against the stop line
    (`docs/design/router-worker/reference/settle-and-commit.md`).

  All engine
  outputs (haltReason, ledger lines, guardian data) pass through a
  sanitizer that strips newlines/header tokens and redacts common secret
  shapes.
- Counts are explicit: `workerSucceededCount`, `verificationRequiredCount`,
  `verificationPassedCount`, `recoveryRequiredCount` (there is no ambiguous
  `passedCount`).
- `dispatchedCount === 0` is the **DOA check**: the run died before any worker
  ran — invalid args (`errorCode: 'invalid-args'` + `validationErrors`),
  budget/ceiling semantics error, or malformed plan. Fix the invocation; do
  not count it as a loop.
- `results[i].verifierDispatched` is `true` when the ticket's last attempt
  called the verifier, even if that call failed (`verifier` is then `null`).
- `results[i].workerTokens` / `results[i].verifierTokens` are the per-spawn
  harness figures for lifecycle attribution and coaching KPIs (`null`: not
  measured, see `budgetStatus.unmeasured`);
  `selfReportTokens` is the distrusted M4 self-report (dual-record >30%
  divergence). It is optional in the worker report: a report without it is
  valid; when present it must be a non-negative integer. With retries they describe the LAST attempt of the ticket;
  `results[i].attempts` is the number of attempts made and
  `results[i].priorAttempts` lists the earlier ones (worker and verification
  status, their own worker and verifier tokens, a short verifier summary).
  The lifecycle entry of a retried ticket states the attempt and the earlier
  attempts' tokens. The guardian receives `priorAttempts` and
  `allAttemptsTokens` per ticket, the figure that matches the spend trace. There is still one record and one lifecycle entry per
  ticket. `maxAttemptsPerTicket` is echoed at the top level.
- **Guardian is fail-closed**: if the guardian throws, is skipped, or returns
  null, the engine STILL returns the full recovery package (results, queues,
  paste-ready blocks) with `guardian.status: 'unavailable'`,
  `guardianError`, and `nextInvocationBlocked: true` — the run is UNAUDITED
  and can never be `allPassed`. `guardian.status: 'ok'` +
  `guardian.verdict != 'clean'` also blocks the next invocation until the PM
  acts on `guardian.findings`.
- `needsGrooming` / `remainingRounds`: the plan was shorter than N — groom
  attended, then re-invoke with a fresh plan and an updated
  `nextLifecycleNumber`.

## Reconciliation rule (atomic, idempotent per target)

After EVERY invocation, before anything else — before tracker sync, before the
cycle report, before pulling new work — the PM applies the run with the
shipped tool:

```bash
# save the engine return object to a file, then:
node scripts/reconcile-run.mjs <result.json> .
# from a two-root instance root, where the kit is under kit/:
node kit/scripts/reconcile-run.mjs <result.json> .
```

The engine's `mainSessionTodo` names both forms; the same holds for
`--monitoring` below.

The tool checks the runId in EVERY target independently (a crash between
targets is repaired by re-running — a partial earlier write is detected and
only the missing targets are applied, never masked), appends the lifecycle
BATCH block and the messages block via atomic tmp+rename writes, and advances
the lifecycle `Next NNN to assign` counter to
`mainSessionTodo.nextLifecycleNumberAfter` (counter drift fix).

Manual fallback (tool unavailable): check that NO target already contains the
runId, paste `mainSessionTodo.lifecycleEntries` verbatim into
`agents/lifecycle.md` and `mainSessionTodo.messagesLogBlock` verbatim into
`messages/<date>.md`, then update the counter yourself. The emitted lifecycle
block already includes the `### BATCH` header (with the runId), the numbered
per-iter entries (with separate worker/verifier token figures), and the
numbered guardian entry — nothing in it is hand-derived.

**Manual re-derivation of these entries is BANNED** — re-derivation
reintroduces the transcription-drift failure class the emission exists to
prevent. The PM still: writes one `pm-decisions.md` dispatch+close line per
iter from `results[]` (using `workerTokens`/`verifierTokens`); dual-records
self-report vs harness divergence >30% (M4).

Then drain the checklist: tracker sync, fix-retest queue (per the drain rule
above), delivery-pending records, Q3/Q4 attestation, guardian findings.

**Q3/Q4 monitoring attestation (I-18 / recommendation 17).** The workflow body
cannot observe hardware or owner-input halts, and a pre-launch "I will watch"
line is not evidence that no stop arrived later. Record the attestation for the
run's actual interval with the reconciler:

```bash
node scripts/reconcile-run.mjs <result.json> . --monitoring <attestation.json>
# {"runId": "...", "observer": "Pia (PM, attended)", "intervalStartUtc": "...Z",
#  "intervalEndUtc": "...Z", "coverage": "attended|partial|unknown",
#  "q3Events": [], "q4Events": ["owner asked X at 14:30 — deferred"], "notes": "..."}
```

A Router/Worker team writes the file with `rw-batch.mjs attest`, which takes the
run id and the interval from the batch's records
(`docs/design/router-worker/batch-reference.md`).

It lands as ONE idempotent line in `agents/lifecycle.md` (`- Monitoring
attestation <runId>: …`); a differing attestation for the same run fails closed
(append a dated correction instead). Without `--monitoring` the reconciler
prints a WARN and the ledger stays silent: coverage is UNKNOWN, which is never
read as "no stop occurred" — the guardian's `missedHaltRisk` stays
action-required. A standing Router/Worker batch (`standingBatch`) differs: its
Guardian is told that the attestation follows the run, so the batch order
passes `--monitoring` at its reconciliation step
(`docs/design/router-worker/batch.md`).

**Delivery-pending records (F-01).** `deliveryStatus` `pending`/`failed` means
an accepted candidate is waiting to land. Landing it is a PM action under
explicit owner authority: verify the exact diff, run `git diff --cached --stat`
FIRST and commit unrelated staged work separately (a pathspec commit silently
drops index-only intent — I-10), run the ticket's gates, then record the receipt
ref in `pm-decisions.md`. A worker-reported `landed` ref is checked with
`git cat-file -e <ref>` before the ticket goes Done. Permission escalation for
workers is an owner decision, never an autonomous repair.

**Timestamps.** Every ledger timestamp is host-generated UTC from
`scripts/now-utc.sh` (never hand-typed, never a local time labelled `Z`);
corrections to historical timestamps are appended as dated notes, not
rewritten (I-9/I-22).

## Keeping the engine honest

Before trusting a new or changed engine script in production, run the chaos
gate (see `agents/chaos.md`): the kit SHIPS the injected-failure suite —
`node --test tests/*.test.mjs` exercises the real script through a mock runtime
(`scripts/lib/workflow-harness.mjs`) covering invalid args, worker error/null,
terminal-stop verification, null/ungrounded/inconsistent verifier verdicts,
guardian failure, budget gating, and log-injection neutralization. Run it
after ANY engine edit; all tests must pass. Also verify once per deployment
whether workflow-spawned sessions are continuable (fix-retest drain rule).
