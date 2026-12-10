# Frozen run arguments and call accounting (rollout gate G-05, offline part)

Status: offline. Nothing here starts the engine, calls a model or writes a file.
Every record is `launchable: false`.

The count engine (`.claude/workflows/run-n-rounds.js`, [contract](../../engine.md))
already owns the count bound, the Q5 budget gate, the failure policy and the
Guardian audit. Until now a Router/Worker preview produced one plan item, and
the rest of the engine arguments were whatever a caller typed. This step builds
the complete arguments from frozen inputs, so those controls cannot be left out
or loosened by omission. `freezeRun` in `src/router-worker/run-args.mjs` does
it; the launch host and the batch commands call it.

`RUN.json` is `{"run": {...}, "inputs": [...]}`. `inputs` are compiler inputs,
one per ticket, in run order.
`run` carries only the owner directive and the ledger position:

| Field | Meaning |
|---|---|
| `rounds` | the owner count N; must equal the number of inputs |
| `date`, `nextLifecycleNumber`, `runId` | ledger date, first lifecycle number, reconciliation key |
| `budgetCeilingTokens` | the Q5 ceiling for this invocation, in **output tokens** (see Units) |
| `estimatedOutputTokens` | expected output tokens of all execution and check calls of the run, same unit |
| `guardianEstimateTokens` | expected usage of the Guardian call in `input+cache_creation`; recorded as `record.guardian`, not passed to the engine, compared by [run settlement](settlement.md#run-settlement) |
| `launchManifestDigest` (optional) | digest from `preflight-run.mjs`, echoed by the engine |
| `budgetCeilingTokens`, `estimatedOutputTokens` | enforced only for `engine` dispatch (`record.budget.enforced`). A `main-session` run has no output meter; its limits are the attempt cap and each ticket's authorization, enforced by the dispatch gate |
| `dispatch` (optional, `engine` or `main-session`, default `engine`) | who dispatches the calls: the count engine, or the copy's main session through the [dispatch gate](main-session-dispatch.md). The run record carries it; the engine arguments do not |
| `maxAttemptsPerTicket` (optional, 1 to 3; default 1 for `engine`, 2 for `main-session`) | attempts per ticket. For `main-session` a retry resumes the same agents. For `engine`, above 1, a failed verification on a clean execution is retried by the engine with a FRESH worker and verifier, which re-read the project; `estimatedOutputTokens` must then cover the worst case |

## What is derived, not accepted from the caller

| Argument | Source |
|---|---|
| `plan` | the compiled plan item of each input; for a standing batch, with `dependsOn` (the earlier tickets of the run it builds on) when it has any |
| `guardianAgentType` | `policy.profiles.guard.wrapper` of the inputs |
| `allowedAgentTypes` | wrappers of the `active` rows of `agents/roster.md` in the team root |
| `executionMode` | always `wrappers` |
| `failurePolicy` | `skip-dependents` for a standing batch ([batch reference](batch-reference.md), "A failed check skips its dependents"), `halt-on-failure` otherwise (`continue` needs per-ticket isolation, which does not exist) |
| `standingBatch` | `true` for a [standing batch](batch.md) only, absent otherwise: the engine tells the Guardian that no observer watches the run and that the ceiling comes from the owner's limits |
| `workerRules`, `guardRules` | with `standingBatch` only: each duty's rules section, rendered once from the policy's `workerRules`; the engine appends `workerRules.exec` and `.check` to the worker and verifier prompts and places `guardRules` before the Guardian's questions. Arguments over 1048576 bytes are refused with `ARGS_TOO_LARGE`, naming the bytes of the briefs and of the rules |

## Inputs that select a method

A schema-v2 input that selects an approved method is compiled with the
loader-verified method bundle. The caller loads the pinned bundle of the kit it
runs from (`loadMethods`); in a two-root instance that is `<instance>/kit`. `freezeRun` takes the bundle as
`methodBundle`. A serialized catalog is not accepted in its place: without the
verified bundle the run is refused with `METHOD_BUNDLE_REQUIRED` and no
arguments are produced.

## Refusals

| Code | Reason |
|---|---|
| a compiler code | an input does not compile; the compiler finding is returned unchanged |
| `INVALID_RUN` | unknown or missing `run` field, wrong type, missing roster or engine |
| `COUNT_MISMATCH` | N differs from the number of frozen tickets |
| `DUPLICATE_TICKET` | one ticket twice in a run |
| `POLICY_MISMATCH` | inputs carry different policies (one run has one policy and one Guardian) |
| `DUTY_NOT_STAFFED` | the roster has no `active` `worker-exec`, `worker-check` or `worker-guard` row staffed by the policy wrapper; a dormant Guardian is a missing Guardian |
| `BUDGET_BELOW_ESTIMATE` | `estimatedOutputTokens` reaches 80% of the ceiling, the line at which the engine stops dispatching; such a run could not finish even on estimate |
| `BUDGET_CEILING_TOO_LOOSE` | the ceiling is more than three times `estimatedOutputTokens`; it would not stop a runaway |
| `ENGINE_REJECTED` | the real engine validator (dry run, aborting agent, zero dispatch) rejects the arguments |

The record binds the arguments (`argsDigest`), the engine copy, the roster, the
policy and each input and preview digest, and states the budget figures. Each
item also carries the ticket's authorization (`authorizedTokens`, from its
mandate), which the launch host's settle step settles against.

## Units

Two units exist and are never compared or converted:

| Figure | Unit | Meter |
|---|---|---|
| `record.budget` (ceiling, stop line, output estimate) | output tokens of the turn | the runtime's `budget.spent()`, which the engine's Q5 gate reads |
| `record.tickets` (ticket estimates, authorizations) and `record.guardian` (Guardian estimate) | `input+cache_creation` | `measure-spawn.mjs`, [settlement](settlement.md) |

The E-01 smoke run (2026-11-13) froze a ceiling in the ticket unit. The engine
counted 7,593 and 5,220 for calls that measured 59,717 and 29,511 in the ticket
unit, so that ceiling could not have stopped a runaway. The engine ceiling only
bounds output; the ticket authorization is enforced by settlement, after the
call. The plan items do not pass the ticket estimates to the engine, so its
`coaching` variance has no observation for a Router/Worker run; settlement
compares estimates and measured usage in the ticket unit.

Budget figures in the record: `ceiling`, `stopLine` (80% of the ceiling,
rounded down), `estimated` and `authorized`. The accepted range is
`estimated < 0.8 x ceiling` and `ceiling <= authorized`, so the ticket
authorizations must leave at least 25% above the execution and check estimates.
The Guardian call has no estimate and is not in `estimated`: it runs after the
last ticket, so it cannot stop a ticket, but its spend can still take the final
total over the stop line and block the next invocation. The rework estimate is
not counted either; a retry is a new run (G-03).

## Call accounting

`accountRun({ args, record, result })` (library) matches an engine return to the
frozen arguments: same arguments as frozen, same run identity, every result in
plan order with the planned wrapper, a Guardian record, and lifecycle entries and
the next lifecycle number equal to one entry per dispatched ticket plus one
Guardian entry. Anything else is `unaccounted`. An accounted return reports the
calls per duty and `blockers` (`guardian-unavailable`, `guardian-not-clean`,
`budget-gate`, `fix-retest-pending`, `recovery-pending`, `run-incomplete`,
`halt-requires-acknowledgement`). `accounted` is about bookkeeping, not quality.
For arguments with `standingBatch`, `guardian-not-clean` appears only when the
Guardian's answer or the engine's budget figures hold the batch's commits
(`GUARDIAN_NOT_CLEAN` in [after](batch-reference.md#after)), and a verdict that holds
nothing adds no blocker. One rule, `guardianHold(result, standing)`, decides
both; only for these arguments does it read the engine's gate trace.
Arguments frozen without it keep the earlier rule, every verdict but `clean`,
because settlement recomputes the account and compares it with the one the
batch was closed with.

`runFaultOf(result, standing)` reads an engine return against the engine's
own rules (ADR 0010, amendment of 2026-12-10), for arguments frozen with
`standingBatch` only; for others it returns null. In order: no result after
one at which the engine stops the loop (a worker error, a terminal stop, and
under the failure policy a broken checker, a recovery case that is not a
failed check on a clean execution, or a second consecutive failed check whose
failing commands, or summary when none failed, are identical), and no earlier
attempt that was not a clean execution with a failed check, on a ticket
with a check and no landing step; a `haltReason`
that names the halt the last result requires, or the budget gate's, and
`count-complete` only with one result per planned ticket; `haltRequiresAcknowledgement`
as the engine derives it, with the next run blocked when it is true; the
fix-retest and recovery queues exactly the results the engine's rules send
there, with each result's `needsFixRetest` and `needsRecovery` as those rules
give them; a queue that is not empty blocks the next run. It returns the name
of the first rule that fails, or null. The budget gate stays with
`guardianHold`. The engine compares two failed checks after cleaning their
text (redaction, whitespace, a cut at 300 characters), which the kit does
not repeat. Identical texts are the same failure. Texts that
differ are not judged: a `repeated-failure` halt the engine names for them is
accepted, and so is a run that went on. The rules read fields every return of
this kit's engine carries; a flag a result does not carry reads as false. `after` holds a batch on
it (`RUN_FAULT`) only when the batch record carries `runFaultJudged`; it is
not one of the blockers, since settlement recomputes them for batches closed
before it.

Writing the ledgers stays with `scripts/reconcile-run.mjs`, unchanged.

## Injected faults (tests, real engine, mock agents)

- Budget crosses 80% of the ceiling after the first execution: no check call,
  no second ticket, the Guardian still audits, the run is blocked.
- Guardian unavailable: all work passed and the run is still not continuable.
- A worker reports a terminal stop: the next ticket is never dispatched.
- A return altered in any of eight ways, or arguments edited after the freeze:
  `unaccounted`.
- The same return delivered twice to `reconcile-run.mjs`: lifecycle entries and
  the counter are written once.

## Not covered

- `in-run-owner-stop-observation`: the engine has no IO, so an owner stop that
  arrives mid-run is seen only by a worker (terminal stop) or by the PM after
  the run. This is the existing engine contract, unchanged.
- `guardian-runtime-prompt`: the Guardian brief is built inside the engine and
  is not part of the frozen read closure.
- `runtime-isolation-and-lease-at-launch`: the isolation gate and the ownership
  lease are separate records; nothing binds them to a launch yet, because there
  is no launch step.
- `retry-continuation` (G-03) and `real-usage-settlement` (G-04).
- Governance triggers (Coach, Auditor, Security cadence) are PM duties outside
  the engine; staffing them is covered in
  [coverage and drafts](coverage-and-drafts.md), executing them is not automated.

G-05 stays open for the live half: these stops are shown against the real
engine with mock agents, not against a real runtime.
