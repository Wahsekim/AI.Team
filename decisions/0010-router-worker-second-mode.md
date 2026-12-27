# ADR 0010: Router/Worker as the kit's second mode

Date: 2026-11-16
Status: Accepted (owner decisions given in session on 2026-11-16; ratified by the owner merging the pull request that adds this record)

## Context

[ADR 0008](0008-router-worker-topology.md) accepted the Router/Worker topology
on paper: three workers (execute, check, guard) instead of one role per
speciality, with live activation left gated. Between 2026-11-13 and 2026-11-16
five disposable smoke runs on the test project exercised it with real
agents, each in a throwaway copy of the team and a clone of the product:

| Run | What it showed |
|---|---|
| E-01, E-02 | The count engine runs a Router/Worker batch; a ticket that fails its check halts the batch |
| E-03 | The write-boundary hook fires inside engine-started agents and refuses a write outside the ticket's paths |
| E-04 | The engine's retry with fresh agents works; the retry cost about 34,000 input-side tokens for a one-line fix |
| E-05 | Dispatch by the main session through a gate hook works; the same worker fixed its work and the same checker re-checked it |

Two probes on Claude Code 2.1.323 fixed a limit that no design removes: an
agent started by a workflow cannot be resumed; an agent started with the Agent
tool can. One path therefore cannot offer a background batch, a whole-run
ceiling and "the worker that executed fixes its own work" together.

Until now the working assumption, set on 2026-11-14, was that the mode "stays
in disposable copies". The owner has withdrawn that: it described the tests,
not the goal.

## Decision

### What the mode is

1. **Two modes, one team.** A deployed team works in specialist mode or in
   Router/Worker mode, at the owner's choice. Router/Worker is a feature of the
   kit; the test project is only its test ground.
2. **Same way of working as the specialist team.** The team works under the
   owner's "run N rounds" directive, without the owner attending, in the
   project's real product repository. No sandbox is required: the mode runs
   under the same trust as specialist mode.
3. **Two-root layout only** ([ADR 0009](0009-kit-instance-separation.md)). A
   deployment in the older single-root layout is refused at the switch and
   pointed to the existing migration.

### Choosing and switching

4. **Chosen at bootstrap, or by a switch command** on a deployed team.
5. **The inactive mode goes on holiday.** The switch moves the live mode's own
   files into a dormant folder named `holiday/` and moves the other mode's files
   out of it (or creates them the first time). A mode's own files are its
   roster, its delivery role files, its wrappers and its mode profile. Shared
   history is never packed: charter, decisions, ledgers, lessons, memory, the PM
   and the governance roles. Nothing in `holiday/` is visible to the runtime.
   A packed folder is not edited by hand; after a kit upgrade it is brought up
   to date when it is next unpacked.
6. **A switch is refused** while a batch is open or the product repository has
   uncommitted changes.
7. **One approval, at the switch.** At bootstrap and at the switch the kit
   proposes the staffing and the limits below and the owner confirms or changes
   them. There is no approval per batch.

   | Setting | Proposed default |
   |---|---|
   | Worker that executes | Opus, high effort, 120 turns; read, search, run commands, write, edit |
   | Worker that checks | Opus, medium effort, 80 turns; read, search, run commands; no writing |
   | Guardian | Opus, high effort, 40 turns; read-only |
   | Output allowance per ticket | 15,000 tokens |
   | Guardian's share of the ceiling | 6,000 tokens |
   | Token authorization per ticket, checked at settlement | 200,000 tokens |
   | Attempts per ticket | 1 |

   Models are stored in the roster only, as for specialist roles. Running
   without the owner means nobody answers permission prompts: the workers use
   an allow-list for the project's verification commands. Changed by the
   amendments of 2026-11-18: the workers' shell in a batch, 2026-11-20: who
   changes the limits, 2026-11-24: a worker moves and deletes the files
   its ticket declares, and 2026-12-10: turn limits of the two workers.

### Running a batch

8. **The PM prepares the N tickets** from the project's backlog with one kit
   command: goal, acceptance, allowed paths and estimate per ticket. The kit
   checks and freezes; it refuses a batch with an incomplete ticket or with two
   tickets that claim the same file. Ticket fields and refusals are added by
   the amendments of 2026-11-24, 2026-11-25 and 2026-11-27.
9. **The count engine runs the batch**, as in specialist mode. A ticket whose
   check fails stops the batch and goes to the PM. There is no automatic retry.
10. **The whole-run ceiling is computed by the kit**: N times the approved
    output allowance, plus the Guardian's share. The PM does not choose it.
11. **The product repository must be clean when a batch starts**: nothing
    uncommitted, no merge or rebase in progress, not on the default branch.
    The refusal lists the paths. An explicit "start as is" in the directive
    overrides it and is logged; paths already changed are recorded and kept out
    of the per-ticket commits. The team's own files are never counted, and
    Git-ignored build output is tolerated.
12. **Three safeguards stay, in one command before the batch and one after**:
    the lock on the product repository; the write limits (each worker writes
    only its tickets' files, the checker and the Guardian write nothing); and
    the after-run checks (the engine's return matched against what was frozen,
    files changed outside the tickets' paths, usage settled per ticket). The
    hook that enforces the write limits is installed in the team's settings at
    the switch and judges only the three workers. Changed by the amendments
    of 2026-11-18 and 2026-11-24 on the workers' shell, of 2026-11-25 and
    2026-11-26 on what `after` checks, what holds a commit and a command's
    lock, of 2026-11-27 on the lock at the close, what a commit holds and
    packages, and of 2026-12-10 on the run judged in code.
13. **The PM commits at reconciliation**, one commit per ticket, on a working
    branch, never on the default branch
    ([ADR 0007](0007-pm-only-commits.md)). Workers do not commit.

### The gate path

14. **Kept, switched off.** Dispatch by the main session through the gate hook,
    where the same worker fixes and the same checker re-checks, stays in the
    code behind a flag. The flag is a setting of the team, stored with its mode,
    default off, changed only by the switch command, never per batch.
15. **Not part of this rollout.** Until it is completed, turning the flag on in
    a standing team is refused. Agreed for that later step: one Guardian call
    per batch that checks the claims in the log against the repository; the PM
    commits each ticket as soon as its check passes; ledger entries and
    reconciliation; safe handling of a worker that never reports back; a
    ceiling for the whole batch; a dispatcher that cannot write files itself.

### Removed

16. **The `retry` command and the `--retry-of` option** of the isolation check.
    They assume an engine-started agent can be resumed.
17. **The throwaway-copy tooling**: activation of a copy, the approval file per
    run, the single-use copy. It is removed only after the standing mode works
    and has its own tests.

## What this replaces

| Earlier | Now |
|---|---|
| "The mode stays in disposable copies" (2026-11-14) | Replaced by decisions 1 to 6 |
| "A real product repository only with a Bash sandbox" (2026-11-14) | Replaced by decision 2 |
| Approval file per run, bound to spec and draft | Replaced by decision 7 |
| Retries by the same agents as the default (2026-11-16, earlier that day) | Kept as the disabled gate path, decisions 14 and 15 |
| [ADR 0006](0006-pilot-operating-contract.md) ceilings for Router/Worker runs: owner attending, 60 minutes, half the usage window | Apply to the throwaway-copy tooling only; they end with decision 17 |
| ADR 0008 "live activation remains gated" | The gate is this record together with the proof below |

ADR 0008's topology and retry mapping stand unchanged.

## Proof of readiness

The mode is called rolled out when both have happened:

1. An automated test, in CI, with no model: bootstrap a blank fixture project
   in Router/Worker mode, prepare and run a batch with stand-in agents, run the
   after-run checks, switch to specialist mode and back, and find the same team
   and the same ledgers.
2. One run on the real test team and its real repository, on a working
   branch, with small real tickets, on the owner's go-ahead at that time.

## Order of work

1. This record. 2. Delete the `retry` path. 3. The switch and `holiday/`.
4. Bootstrap asks for the mode and the confirmation of staffing and limits.
5. The "before" command for a standing team. 6. The "after" command, its place
in reconciliation, and the allow-list. 7. The gate flag: present, off, refused
in a standing team. 8. Proof 1. 9. Proof 2. 10. Remove the throwaway-copy
tooling.

Nothing touches the real test team or repository before step 9.

## Consequences

- Specialist mode does not change. A change that would alter it goes back to the
  owner first.
- The engine's ceiling counts output tokens only. An engine batch has no brake
  on input-side usage during the run; the per-ticket authorization is judged
  afterwards, at settlement. The gate path has such a brake and is switched off.
- During an engine batch the changes of all passed tickets are uncommitted
  together. A later ticket's checker sees an earlier ticket's changes. Decision
  8 removes the case where two tickets could not be committed separately.
- A batch can be refused at its start by decision 11 for reasons the owner did
  not expect: a tool rewrote a tracked file, a verification command left a file
  Git does not ignore. The stop comes before any agent runs.
- Without a sandbox, a worker's shell can write outside its ticket's paths. The
  hook bounds its file tools; the after-run check finds other writes afterwards,
  and only inside the product repository.
- The five smoke runs are evidence for the mechanisms, not for the standing
  mode: none of them wrote into a real repository or ran in a standing team.

## Not decided here

- Completing the gate path, and when.
- A second project. The fixture test stands in for it until one exists.

## Amendments

Each amendment states its decision as it stands; the full earlier text is in
Git history. "Detail" names a section of
[batch-reference.md](../docs/design/router-worker/batch-reference.md), which
holds the rules in full, unless it names another file. The amendments of
2026-11-18 to 2026-11-25 are ratified by merging the pull request that adds
each, unless an amendment gives its own Status line. The owner decided
those of 2026-11-18 and 2026-11-20 in session, and
those of 2026-11-26 in session by accepting the recommendation of that day's
review of the kit. The owner decided those of 2026-12-10 in session.

### 2026-11-18: the workers' shell in a batch

The allow-list of decision 7 is the team limit `allowedCommands`, proposed
from the required gates of `profiles/stack.md` and confirmed by the owner like
the other limits. `before` refuses a batch that names a verification command
the list does not hold. While a batch is open, the exec worker and the checker
run those commands, exactly as confirmed and from the product root, without a
permission prompt. The hook refuses every other shell command of the three
workers, in a batch and between batches; the amendment of 2026-11-24 adds the
exec worker's declared moves and deletions. This narrows the consequence on a
worker's shell: it starts only confirmed commands. What those commands write
or run is not bounded. Detail: "The workers' shell".

### 2026-11-18: a batch is settled before the next one opens

`before` refuses a batch while an archived batch that ran has no settlement.
The PM marks a batch whose usage cannot be measured as not metered, with a
reason the kit records and does not judge. Settlement still reports cost only:
it holds and undoes no commit, and `commit` does not wait for it. Detail:
"Settle".

### 2026-11-20: who changes the limits

Only the owner changes the limits (`attemptsPerTicket`,
`outputAllowancePerTicket`, `guardianOutputShare`, `authorizationPerTicket`,
`allowedCommands`, in `profiles/team-mode.json`), by a code typed at a
terminal. The kit
reports a limit that stopped or nearly stopped work, with a proposal, and
nothing in the kit writes a limit. The last `MODE SWITCH` or `LIMITS CHANGED`
line binds the limits by digest, and `before` refuses limits it does not bind
(`LIMITS_NOT_BOUND`). The hook refuses a file-tool write of
`profiles/team-mode.json` from any session, the PM's included. A PM session
that imports the kit and calls `changeLimits`, or `switchMode` into
Router/Worker mode, changes nothing. The output allowance goes by the size of
the ticket since the amendment of 2026-12-26.

Not covered: a faked terminal or test context, and a forged ledger line with
the digest of the limits it wrote. The profile packed under `holiday/` is not
guarded; it binds at the next switch back, where the owner sees it in the
proposal. The digests of the batch records detect an accidental edit, not a
deliberate one; the
owner's spot review of `pm-decisions.md` is the check on that. Detail: "What
decides the limits";
[mode-switch.md](../docs/design/router-worker/mode-switch.md), "Changing the
limits later".

### 2026-11-24: a worker moves and deletes the files its ticket declares

Status: Accepted (owner, 2026-12-23, in session).

A ticket may declare `moves` and `deletes` of tracked files inside its
`paths`. `before` checks each path and derives one exact Git command per move
or deletion. The exec worker's shell accepts the commands of all the batch's
tickets, for that batch only; no other worker's shell accepts them. This
widens the amendment of 2026-11-18 by those commands only. The owner does not
confirm them one by one: the PM declares them in the ticket, and the owner
reads them in the batch record (`moves`, `deletes`) and in the briefs. A brief
of a standing batch does not open with the offline-preview line. Detail:
"Moves and deletions".

### 2026-11-25: a ticket resumes the work an earlier batch left

Status: Accepted (owner, 2026-12-23, in session).

A ticket may name a `resume` patch in the team's folder that holds work an
earlier batch left. `before` applies it to the work tree, and from then on it
is the ticket's own work: checked, reviewed and committed with it. The PM,
trusted with the team's folder, writes the patch; the owner reads its bytes,
digest and paths in the batch record. It grants no write beyond the ticket's
`paths` and no command. Detail: "Resuming left work".

### 2026-11-25: what of the Guardian's verdict holds a batch

Status: Accepted (owner, 2026-12-23, in session).

A batch's commits are all held for the Guardian (`GUARDIAN_NOT_CLEAN`) when
it did not answer, asked to halt and investigate, or reports a problem in the
run itself: a runaway, a budget gate that did not behave, or a failed check at
risk of being dropped. Any other verdict of its that is not `clean`, a missed
halt risk included, is recorded as `GUARDIAN_ATTENTION` and holds nothing,
since a headless batch never has an observer. The tickets are still committed
only when their own check passed and their review, if any, passed. Detail:
"After".

### 2026-11-25: a ticket names the verification commands its workers run

Status: Accepted (owner, 2026-12-23, in session).

A ticket may name `verificationCommands`, one or more of the batch's; its
briefs list only those. The hook and the review's re-verification keep the
batch's whole list. What `after` runs is set by the amendment of 2026-11-26,
"after verifies the tree it would commit". Detail: "What the PM writes".

### 2026-11-26: the Guardian of a batch can call it clean

Status: Accepted.

The engine tells the Guardian of a batch that no observer watches the run by
design, that the PM attests an owner stop or a hardware halt after it, and
that the ceiling comes from the owner's limits. Neither is then a finding.
What `clean` requires does not change, and specialist mode does not change.
The engine's blockers name the Guardian exactly when the batch's commits are
held for it; a batch frozen before this amendment keeps the blockers it was
closed with. Detail: [engine.md](../docs/engine.md), `standingBatch`;
[run-args.md](../docs/design/router-worker/run-args.md), "Call accounting".

### 2026-11-26: after counts the checker's runs and holds a batch the hook did not see

Status: Accepted.

`after` holds every commit when files changed and the hook logged no call of
the batch's three workers (`HOOK_SAW_NO_WORKER`), or when the checker's approved runs of a
verification command are fewer than the passed tickets that verify with it
(`CHECK_RUNS_MISSING`). The count does not tell tickets apart, and whether a
run passed stays the checker's word. Detail: "After"; "What these commands
trust".

### 2026-11-26: the budget gate of a batch is judged from the engine's trace

Status: Accepted.

For a standing batch the engine's return lists its gate decisions
(`budgetStatus.gateTrace`). `after` holds the batch (`GUARDIAN_NOT_CLEAN`,
`budgetGate: inconsistent`) when the trace is missing or malformed, or shows a
call dispatched at or above 80% of the ceiling, one declined below it, or
dispatched calls that differ from the exec and checker calls the return
reports. This refines the hold of 2026-11-25 for a budget gate that did not
behave. Comparing `tripped` with the final spend
could not see a late dispatch, since both come from one expression. The check
trusts the engine's return. A batch frozen without `standingBatch` keeps the
earlier rule. One frozen with it and closed before this amendment has no
trace, so it is held and its account no longer matches at settlement.
Specialist mode does not change. Detail: "After"; engine.md.

### 2026-11-26: the kit saves left work and counts its runs

Status: Accepted. Superseded in part by the amendment of 2026-11-27 below: the count now refuses, and runs are no longer matched by overlapping paths.

`rw-batch.mjs left` saves the work each ticket of an archived batch left in
the work tree as one patch per ticket, then takes it out. It removes nothing
before the patch is saved and never writes over a saved patch. The count of
earlier runs is now the amendment of 2026-11-27, "a ticket that ran before is
replanned". Detail: "Resuming left work".

### 2026-11-26: after verifies the tree it would commit

Status: Accepted.

`after` sets aside, as patches, the work of each ticket that did not pass.
When the tree then holds only the passed tickets' paths, it runs their
verification commands on it, so what is committed is what a check saw. A
command that fails twice holds every commit (`VERIFICATION_FAILED`). A tree
that holds anything else is not verified (`VERIFICATION_NOT_RUN`, which holds
nothing), and `next` says so. This narrows the amendment of 2026-11-25 on
per-ticket commands for `after` alone. The run does not verify the
intermediate commits or each ticket alone. A write grant and a snapshot per
ticket are not adopted, since the hook has no ticket identity. Detail:
"After".

### 2026-11-26: a dead command's lock, one spelling of a path, and the order of two writes

Status: Accepted.

The next command of the team takes over a command's lock whose process is
gone; no other lock is taken over. Whether a path lies inside a ticket's grant
is judged with case, as `after` and the hook judge it; whether two tickets
claim one file is judged without case. `abort` refuses while a command of the
team that holds the lock, or the `after` that claimed the batch, still runs.
`before` appends its ledger lines before it writes the batch record. The next confirmed change of limits
finishes or removes a change that died before its rename. Detail: "The lock
of a command"; "Abort"; "What "before" does, in order"; mode-switch.md,
"Changing the limits later".

### 2026-11-27: a ticket that ran before is replanned, and runs at most three times

Status: Accepted.

The owner decided in session on 2026-11-27 that after a failed run the router
re-examines whether the task can be done and why it failed before it
dispatches again, and reports to the user; and that a ticket gets at most two
retries, as in the specialist team.

`before` refuses a ticket that ran before and was not committed until it
carries a new `replan`, which the ledger line gives the owner as the report.
Earlier runs are linked by id, `continues` and resumed patch, never by shared
files. "Two retries" is read as ADR 0008 reads it: the initial run plus two.
Every run without a commit counts. A ticket with three is refused
(`TICKET_ATTEMPTS_EXHAUSTED`) and escalated until the owner acknowledges it.
The cap is a constant of the kit, not a team limit; `attemptsPerTicket` is
unchanged. This supersedes the amendment of 2026-11-26, "the kit saves left
work and counts its runs", where it says the count refuses nothing and where
it matches runs by overlapping paths. Detail: "What "before" does, in order",
the paragraphs "Earlier runs of a ticket" and "At most two retries".

**Note of 2026-12-27: the links are followed in both directions.** The kit
followed them back only, so two new ids that each continued the same ticket did
not see each other's runs, and the work of one ticket could run without end
under new ids. The runs of a ticket are now those of every ticket linked to it
by id, `continues` or resumed patch, whichever way the links lead. The token
bound of ADR 0011 (amendment of 2026-12-27) sums the same runs. The halves of a
split, filed in one batch, stay apart: neither counts the runs of the other, nor
those reached only through it. A commit closes the earlier runs of its
own ticket, as before, and the links filed until then to and from that ticket
for this wider count. The cap and the bound do not change.

### 2026-11-27: packages of one repository

Status: Accepted.

At the owner's request, a team may list the packages of its one repository in
`profiles/packages.json`; without the file nothing changes. A ticket that
names its `package` is scoped to the package's folder, verifies with its
commands unless it has its own, and gets its conventions inlined in its exec
and check briefs. `after` logs a change to another package's interface files
for the PM to file follow-up tickets; it holds nothing. The kit does not stop
a worker from reading another package's files. Detail: "Packages of one
repository".

### 2026-11-27: three findings of the review of main

Status: Accepted (they correct the kit against rules this record already
holds; no owner decision changes).

- Earlier runs follow the links the archives froze for the ticket's own id
  too, since the kit last committed it.
- `after` pins what Git would record for each path, and `commit` and
  `resolve` refuse a commit that differs. A path Git refuses to stage holds
  every commit (`ENTRIES_NOT_READ`), and the close is still written.
- `after` reads the lock before it changes anything. It takes the lock again
  when it is free or was left by a command of the team that ended, and records
  `LOCK_TAKEN_AGAIN` unless it resumes a close that died; held by anyone else,
  it refuses and changes nothing.

Detail: "What "before" does, in order"; "After"; "Commit".

### 2026-11-27: what a batch reports about itself

Status: Accepted (reports and opt-in switches; no rule of this record changes). Superseded in part by the amendment of 2026-12-15 below: `commit` refuses a tree the kit did not verify, and `--verified-only` is removed.

The owner declined to shorten the output a reviewer is given for a command
that passed: a tool can exit 0 and still warn, and no check or reviewer input
is weakened to save tokens. The kit adds `before --receipt`, the
`verification` statement of `commit.json` with `commit --verified-only`, the
record of check runs as counted by batch (they prove no single ticket's
check), and the PM's attestation status in `settle` and `rw-batch.mjs
monitoring`. Without `--verified-only` the rule of
2026-11-26 stands. `tests/router-worker-dispatch-size.test.mjs` holds the
bytes of one dispatch under ceilings. Detail: "What "before" does, in order";
"The workers' shell"; "Commit"; "Settle".

### 2026-12-01: setup tickets

Status: Accepted (owner, 2026-12-23, in session).

A real instance's first day of batches had no place for setup work: a worker
runs only the commands the owner confirmed for the team, so the project
generators and dependency additions were run by the PM, attended, outside the
kit. A ticket may now carry `setupCommands`, 1 to 10 one-off commands. The
owner confirms exactly the batch's setup commands at an interactive terminal
with `team-mode.mjs setup SETUP.json`, as for limits and switches; a PM
session cannot confirm. `before` refuses `SETUP_NOT_CONFIRMED` without a
confirmation of exactly those commands that no batch used, and writes the
ledger line that uses it up, so a confirmation covers one batch. The commands
are frozen in the ticket's record entry and the record's `setup`; only that
ticket's exec brief names them; the hook approves them for the batch's exec
workers (its approved commands carry no ticket) and refuses them to the
checkers and the Guardian. A setup command belongs to one ticket of the
batch. The ticket is verified like any other and is declared sensitive
(`setup`): Security reviews every path it changed. Kept open for the owner: a
setup ticket's review could also require Architect, or exclude generated
files the team names in `generated`, as today. Detail: "The workers' shell";
"Setup tickets".

### 2026-12-03: commit runs the product's push-gate check

Status: Accepted (owner, 2026-12-23, in session).

On a deployed instance the product's pipeline scanned every pushed commit for
secrets, and the kit committed without that scan: findings appeared at the
push, after review, and each fix was a commit outside the batch. A team may
now declare that check as the limit `pushGateCheck`, one command the owner
confirms as any limit, with `pushGatePaths`, the scanner files it reads, which
no ticket may write. `commit` builds the commits it is about to make without
moving HEAD, runs the command on them in a disposable work tree with `BASE`
and `HEAD` naming the range, and refuses `PUSH_GATE_FAILED`, committing
nothing, when it fails. The PM cannot skip it or pass it arguments. The
declared command must be the pipeline's own, with its pinned tool version.
`before` does not run it on the base, which has no range the kit knows.
Detail: "The push-gate check".

### 2026-12-03: a failed check skips only its dependents

Status: Accepted (owner, 2026-12-23, in session).

On a deployed instance the sixth ticket of a batch failed on an environment
fault and the engine halted, so the seventh, in another package with no
dependency on it, did not run. A batch's arguments now freeze the engine's
failure policy `skip-dependents` and each ticket's `dependsOn` inside the
batch. A ticket whose checker returns a failed verdict on a clean execution
no longer stops the batch: the tickets with a `dependsOn` path to it are
closed without a dispatch, naming it, and the others run. Every other case
that needs recovery (a worker error or unknown side effects, a write to a
PM-only surface, a missing verdict, a blocked or no-progress worker whose
check passed) still halts at once, as do a terminal stop and the output
ceiling; the attempts per ticket and the ceiling are unchanged. The policy is
legal only for a standing batch, because `after` verifies the passed tickets
alone, with the failed ones' work set aside. `accountRun` accepts a skipped
record only when the frozen `dependsOn` lead to a ticket that failed its
check earlier in the run. `after` records it as `not-run`; it ran in no
batch, so filed again it needs no replan. Kept open for the owner: a blocked
worker whose check failed counts as a failed check; it could instead halt the
batch. Detail: "A failed check skips its dependents".

### 2026-12-09: resumed work that already passed is checked again without an exec call

Status: Accepted (owner, 2026-12-23, in session).

On a deployed instance a batch was held whole after two of its three tickets
had passed their checks. The next batch resumed both on the same product HEAD
with unchanged ticket text. Each exec worker read its ticket again, ran the
verification commands and changed no file; the two resumes cost about three
quarters of a first run. A ticket may now carry `"checkOnly": true` beside
`resume`. "before" opens it only when the sealed records of the archived
batch prove the case: the patch is the one the kit saved for the ticket
(`left/` or `reviews/held/`), that batch was archived by `abort` and no
reviewer's verdict held the ticket, it is the ticket's latest run without a
commit, its close record gives the ticket as passed, the product HEAD is
that batch's, the ticket's sealed text and the verification commands are
unchanged, and the patch applied on HEAD gives back, path for path, the
content that close sealed. Anything else is refused with the condition that
fails; the PM cannot assert it. A ticket with moves, deletes or setup
commands is not eligible, since the exec worker runs those, and two tickets
that share a file run check-only together or not at all.

For such a ticket the engine dispatches the checker alone
(`workerStatus: "check_only"`, one attempt, no worker report, no retry). No
check is removed: the checker, the Guardian, the kit's own verification in
`after`, the review triggers and the commit gate apply as to any ticket, and
settle meters one check call. A check-only ticket whose check fails is set
aside as any other and resumes the usual way. Alternative rejected: running
the Guardian again on a closed batch whose Guardian call died. It would
reopen a sealed close record and need a second metered run; the cause seen
(the host slept) is now refused at "before", and a check-only batch recovers
the passed tickets for one checker call each. Detail: "Check-only resume".

### 2026-12-10: turn limits of the two workers

Status: Accepted (owner decision given in session on 2026-12-10).

The proposed default of decision 7 becomes 60 turns for the worker that
executes and 40 for the worker that checks, in place of 120 and 80. The
Guardian's 40 is unchanged. On a deployed instance, across 47 archived
batches, 125 exec calls used 13 turns at the median and 47 at most, and 120
checker calls 6 and 30; no settlement named a call that stopped at its limit.
A limit that far above real use stops a runaway call only after several times
the cost of the worst normal one.

A team that is already installed keeps the staffing its owner confirmed. Only
a switch into a new Router/Worker team writes staffing, from its request; a
packed team comes back with the staffing it was packed with. An installed team
therefore takes other turn limits only as a new team: switched back, with
`holiday/router-worker` moved away, and switched in again with a new request.
Settlement still names a call that used every turn its
staffing allows (`staffing.<duty>.maxTurns`). Detail:
[mode-switch.md](../docs/design/router-worker/mode-switch.md), "The request,
drafted by the kit".

### 2026-12-10: the run of a batch is judged in code

Status: Accepted (owner decision given in session on 2026-12-10).

Three of the Guardian's flags ask mechanical questions of the run:
`runawayDetected`, `droppedFixRetest` and `missedHaltRisk`. The kit now
answers them from the engine's own return, as it judges the budget gate
(amendment of 2026-11-26). Read in order, the results must show no ticket
dispatched after one at which the engine's halt rules stop the loop (a worker
error, a terminal stop, a broken checker, a failure-policy halt, a second
consecutive check failing the same way), and no retry of an attempt the engine
does not retry. The return's `haltReason` must be the halt its last result
requires, or the budget gate's, and `count-complete` must come with one result
per planned ticket. A return whose halt needs acknowledging must say so and
block the next run. Every result the engine's rules send to fix-retest or
recovery must be in that queue, the queues must hold nothing else, and a queue
that is not empty must block the next run. Whether two failed checks whose
texts differ are one failure is not judged, since the engine cleans the text
before it compares them: the engine's own answer is accepted either way.
`after` holds every commit of the batch when one fails (`RUN_FAULT`, with
`rule`); the Guardian did not say it, so it is not `GUARDIAN_NOT_CLEAN`.

In this step the Guardian keeps its questions and its flags, and what they
hold is unchanged: `GUARDIAN_NOT_CLEAN` and `GUARDIAN_ATTENTION` apply as
before. The close record of every batch opened from now on carries both
readings (`runCheck`: the code's `fault`, or null, beside the Guardian's
three flags). Removing the three flags from the Guardian's ask is a later
step, taken only once live batches show the two readings agree. A batch
opened before this amendment (no `runFaultJudged` in its record) is closed by
the earlier rule. Specialist mode does not change. Detail: "After";
[run-args.md](../docs/design/router-worker/run-args.md), "Call accounting".

### 2026-12-15: commit refuses a tree the kit did not verify

Status: Accepted (owner decision given in session on 2026-12-15).

This supersedes the amendment of 2026-11-27, "what a batch reports about
itself", where it says that without `--verified-only` the rule of 2026-11-26
stands. The kit already told a tree it verified from one it did not
(`verification.committedTree` in `commit.json`, with its `reason`), but a
plain `commit` committed both: the refusal needed `--verified-only`, which the
deployed instance never passed. There 2 of 56 committing batches were
committed `not-verified` without anyone deciding it: one after a review held
a ticket and the commands did not run again on what was left, one because the
work tree held a path no planned commit held.

`commit` now refuses a tree the kit did not verify and commits nothing. The
PM runs the tickets' verification commands on a tree that holds only the
planned commits and commits with `commit --not-verified "<reason>"`, the
reason saying what was run and what it showed, or archives the batch with
`abort`. An exception is a decision, so it is never the default and its reason
is kept: `commit.json` holds it as `verification.exception`, beside
`committedTree: "not-verified"` and the kit's own `reason`, and the ledger
line names it. The reason follows the rule of `settle --not-metered`.
`--not-verified` is refused for a tree the kit verified and for a batch that
plans no commit, so it cannot become a habit and no record holds both a
verified tree and an exception. `--verified-only` is removed; passing it is a
usage error. A batch that plans no commit is archived as before.

An instance changes no file. Its PM meets the refusal where a plain `commit`
used to go on, and drops `--verified-only` from any note or script that
passes it. Detail: "Commit"; docs/upgrade.md.

### 2026-12-16: specialist mode is deprecated

Owner decision of 2026-12-16. Router/Worker is the mode of a team; specialist
mode is deprecated, closed for new teams, and none of its code is removed.

- `bootstrap-team.sh` gives a root with no team a Router/Worker team when
  `--mode` is not given. It staffs a new specialist team only with `--mode
  specialist --allow-deprecated-specialist`. A root that has a team is run
  again as before.
- A specialist team keeps working. The validator warns (`team-mode`) and never
  fails it for its mode; the owner switches it with `team-mode.mjs switch rw
  REQUEST.json` (`docs/design/router-worker/mode-switch.md`).
- `--roles` is refused in a live Router/Worker team, and bootstrap no longer
  writes `profiles/bootstrap-mode`.
- `team-mode.mjs switch specialist` stays, as the way back and as a step of
  the write-boundary recovery.
- No new feature is built for specialist mode, and a change to the shared
  engine owes it only that a plan written by hand still runs.

This amends decision 4: the mode of a new team is no longer a choice made at
bootstrap.

**Note of 2026-12-26: specialist mode is removed.** The owner decided to delete
the mode. The wording of this note has not been ratified. It replaces what the
section above keeps of the mode, and in decisions 1, 4 and 5 the choice of the
mode and the way back to it.

- `bootstrap-team.sh` no longer takes `--mode specialist`,
  `--allow-deprecated-specialist` or `--roles`. A root that has a team is run
  again with no mode: its files are kept, missing seeds are instantiated, and
  nobody is staffed.
- `team-mode.mjs switch specialist` is removed. `switch rw` stays as the one-way
  conversion of an earlier team, which it packs under `holiday/specialist/`. A
  packed team stays on disk, and no command restores it.
- An earlier team keeps working. The validator still warns (`team-mode`) and
  never fails it for its mode.
- `switch recover` still undoes a switch in either direction that an earlier kit
  left interrupted, and `switch rw` still brings back a Router/Worker team that
  an earlier kit packed.

### 2026-12-26: the output allowance goes by the size of the ticket

Status: Accepted (owner decision given in session on 2026-12-26).

One allowance cannot fit both a small fix and a new screen. Measured on a
deployed instance over 124 tickets, the output of exec and check together had a
median of 22,000 and was below 44,000 for 90%; one new-screen ticket took
106,501.

The kit defaults are S 30,000, M 57,000 and L 135,000. Each is the lowest
thousand at which a batch of one ticket estimated at the measured figure
opens: the engine stops at 80% of the ceiling, and the Guardian's share of
6,000 counts against that line too. A batch of more tickets at those figures
opens as well.

`outputAllowanceBySize` replaces `outputAllowancePerTicket`, with one value for
each of the sizes S, M and L. A smaller size never allows more than a larger
one, and the authorization per ticket is at least the value of L. The PM gives
each ticket its size with its estimate. `before` holds the estimate to the
allowance of that size, and the engine's ceiling is the sum of the allowances of
the batch's tickets plus the Guardian's share. The engine's gate and the stop
line are unchanged. A limit proposal is for the size that used most of its
allowance.

A limit, a proposal or a to-do written before this holds one value, which counts
for each size. A ticket recorded without a size reads as L.
