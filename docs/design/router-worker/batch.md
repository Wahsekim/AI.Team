# A batch in a standing Router/Worker team

The PM's runbook for one batch: the commands, their order, and what to do
with what they print. The detail of each step is in
[batch-reference.md](batch-reference.md), under the section this runbook
names. [ADR 0010](../../../decisions/0010-router-worker-second-mode.md),
decisions 8 to 12; [ADR 0011](../../../decisions/0011-router-worker-batch-review.md)
for the review.

Run every command from the team's root. A `next` in its result says what to
do in the case at hand. Do what it says: this runbook does not repeat it.

```sh
node kit/scripts/rw-batch.mjs before BATCH.json --instance . [--start-as-is] --receipt
node kit/scripts/rw-batch.mjs after RESULT.json --instance . --receipt
node kit/scripts/rw-batch.mjs settle METER.json --instance . [--run <run id>] --receipt
node kit/scripts/rw-batch.mjs settle --not-metered "<reason>" --instance . [--run <run id>]
node kit/scripts/rw-batch.mjs review-brief --reviewer <security|architect> --instance . [--ticket <id> ...]
node kit/scripts/rw-batch.mjs review --reviewer <security|architect> --transcript <agent-*.jsonl> --instance . [REPORT.json]
node kit/scripts/rw-batch.mjs review --no-answer "<reason>" --reviewer <security|architect> --instance .
node kit/scripts/rw-batch.mjs resolve --instance .
node kit/scripts/rw-batch.mjs commit --instance .
node kit/scripts/rw-batch.mjs abort --instance .
node kit/scripts/rw-batch.mjs left --instance . [--run <run id>]
node kit/scripts/rw-batch.mjs monitoring --instance .
node kit/scripts/rw-batch.mjs periodic-brief --reviewer <security|architect> --instance .
node kit/scripts/rw-batch.mjs periodic --reviewer <security|architect> --transcript <agent-*.jsonl> --instance . [--meter METER.json] [REPORT.json]
node kit/scripts/rw-batch.mjs periodic --no-answer "<reason>" --reviewer <security|architect> --instance .
node kit/scripts/rw-batch.mjs outside-brief --reviewer <security|architect> --instance . [--commit <sha> ...]
node kit/scripts/rw-batch.mjs outside --reviewer <security|architect> --transcript <agent-*.jsonl> --instance . [--meter METER.json] [REPORT.json]
node kit/scripts/rw-batch.mjs outside --no-answer "<reason>" --reviewer <security|architect> --instance .
```

Exit 0 done, 2 refused or (for `after` and `settle`) a batch in review, or (for
`review`, `periodic` and `outside`) a report refused or a review not obtained, or (for
`left`) a ticket's work still in the work tree, 1 usage. No model, no network.

## The order of a batch

| Step | Who | What |
|---|---|---|
| 1 | PM | `before BATCH.json --receipt`: the batch is checked, frozen and opened. The receipt holds the run id, the record's digest, what to tell the owner (`startedAsIs`, `runsAgain`, `resumes`, `triggerChanges` cut to its first five changes and their counts, `outsideCommits`) and `scriptPath`, the launch script `rw-batch-launch.js`; the whole record is in `rw-batch.json` |
| 2 | PM | calls the Workflow tool with `{"scriptPath": <the receipt's scriptPath>}` and no `args`, as the receipt's `next` prints it. Do not read the script or the record's `args`. `after` refuses a launch script that was changed. See "Launch script" |
| 3 | PM | `after RESULT.json`, where `RESULT.json` is the task output file the harness wrote for the Workflow call, or the engine's return alone: the run is checked, the work of each ticket that did not pass is set aside as a patch, the kit runs the passed tickets' verification commands on a tree that holds only the planned commits, the write limits close, the lock is released. See "How long after takes". The completion notice cuts the return short: it is whole under `result` in the harness's task output file, which `after` takes as is; `after` keeps the bare return in `rw-batch-return.json`, the file for step 4 |
| 4 | PM | `node kit/scripts/reconcile-run.mjs RESULT.json . --monitoring ATTESTATION.json`, with the same file as step 3: lifecycle and message ledgers, as in specialist mode, and the PM's attestation of the run (`docs/engine.md`): who watched, over which interval, and each owner stop or hardware halt it saw. A headless PM attests `"coverage": "partial"` and says in `notes` that no owner channel existed. `settle` and `monitoring` show the run as `complete`, `partial` or `missing`; `missing` means no one attested it, not that no stop occurred |
| 5 | PM | a flagged batch only: the review steps below, then `resolve` |
| 6 | PM | `commit`: one commit per ticket that passed, or per ticket the resolution kept; the batch is archived. `commit` refuses a batch whose commits are all held: archive it with `abort`. A batch in which no ticket passed and nothing is held is archived by `commit` with `commits: []`, exit 0. A failed [push-gate check](batch-reference.md#the-push-gate-check) refuses `PUSH_GATE_FAILED` |
| 7 | PM | `node kit/scripts/measure-spawn.mjs <session-dir> --json > METER.json`, then `settle METER.json --run <run id>`: usage per ticket. The next `before` is refused until this is done |
| 8 | PM | when the batch left work in the product work tree: `left` (below); the next batch names each patch it prints as a ticket's `resume` |
| 9 | PM | what `settle`'s `upkeep.next` says: one Coach dispatch for every coaching trigger it lists, the Auditor's light recon at the hardening interval, the counters to write in `memory/pm.md`. [Coaching and hardening](batch-reference.md#coaching-and-hardening-after-settle) |
| 10 | PM | once the commits are pushed: `deliver --run <run id> --state <state>` for each step until `merged`, or `abandoned --note`; the next `before` waits for it. [Delivery](batch-reference.md#delivery-after-settle) |

A first deployment, a kit upgrade or a new Claude Code is proven by one live
smoke batch: [smoke.md](smoke.md); the receipt's `smoke` says if one is on record.

After the last step the PM writes its next-wake notes in `memory/pm.md`, as in
specialist mode: no command of the batch writes that file, and the validator
warns when it is older than 14 days.

`abort` replaces steps 2 to 7 for a batch that will not be run. `settle`
refuses while a batch is in review; an unflagged batch may settle before
`commit`, and an archived one settles with `--run <run id>`.

**A PM with no owner present** runs a batch from a headless session started in
the team's root (`claude -p "<instructions>"`), which has the Workflow tool,
the team's hook and its wrappers:

- It does not end its turn while the engine runs: it waits for the workflow's
  completion notice.
- It leaves no background shell running when it finishes: `claude -p` waits
  for it to exit.
- It stops only processes it started. A `pkill` by name also ends the owner's
  own, `caffeinate` among them.
- On a Mac it is started with `caffeinate -i`, or the machine can sleep.
- The owner's user settings apply to it too (`docs/claude-integration.md`,
  "Your Own Claude Code Settings").

## What the PM writes in BATCH.json

```json
{
  "tickets": [
    { "id": "US-08", "title": "Retry failed tag-list loading",
      "goal": "Recover the list after a failed request",
      "acceptance": ["Failed loading shows Retry", "Retry reissues the request"],
      "paths": ["src/tag-list/**", "src/api/tags.ts"],
      "estimate": { "execTokens": 12000, "checkTokens": 6000, "reworkTokens": 6000, "outputTokens": 8000 },
      "methods": { "check": "none" } }
  ],
  "verificationCommands": ["npm run test:tag-list"],
  "sensitivePaths": ["src/auth/**"],
  "nextLifecycleNumber": 41
}
```

| Field | What to write |
|---|---|
| `id`, `title`, `goal`, `acceptance` | The ticket. `id`: the profile's `ticket_id_form` (`TRK#12`), 1 to 40 letters, digits, dots, dashes, underscores or `#`, unique in the batch |
| `paths` | What the ticket's worker may write: files, or folders ending in `/**`. Never under `.git` or `.claude`. No two tickets claim one file, but a later ticket may share one (`sharedPaths`); a folder grant claims every file under it. At most 100 over the batch |
| `expectedPaths` | The files the worker is expected to touch. Required when a ticket grants only folders |
| `estimate` | Execution, check and rework tokens (input side). Their sum stays within the authorization per ticket. `outputTokens`: the output of exec and check together, thinking included (`agents/pm.md`, output column). `before` refuses a ticket whose `outputTokens` reaches `outputAllowancePerTicket` (`TICKET_OUTPUT_OVER_ALLOWANCE`): split it by document section or by component, with `dependsOn`. It refuses a batch whose sum plus the Guardian's share reaches the stop line, 80% of the ceiling (`BATCH_OUTPUT_OVER_STOP_LINE`): move tickets to a later batch or split them. Raising a limit is the owner's call, not the remedy |
| `methods` | Required. Per duty that has a kit method, its id or `"none"`; today `{"check": "pstack-blast-radius"}` or `{"check": "none"}`. `none` is a normal answer and needs no reason. `before` renders the method into the frozen brief and records it; `settle` counts the tickets with one ([docs/role-skills.md](../../role-skills.md)) |
| `verificationCommands` | For the batch: commands the owner confirmed for the team (`allowedCommands`). Per ticket, optional: the ones that ticket needs |
| `sensitivePaths` | At least one. A ticket whose `paths` cover one is always reviewed by Security |
| `riskFlags` | Optional names (`auth`, `payments`) that make a ticket sensitive |
| `dependsOn` | Optional ids of tickets this one builds on |
| `moves`, `deletes` | Optional tracked files the worker renames or deletes; the worker gets the exact Git command for each. A worker has no other way to rename or delete a file: declare every file the ticket removes |
| `resume` | Optional patch that holds earlier work of this ticket, as `left`, `after`, `abort` or `resolve` printed it |
| `continues` | Optional id of the earlier ticket whose work this one takes up under a new id (a new attempt from nothing, a split); its runs count as this ticket's |
| `replan` | For a ticket that ran before and was not committed, only then: `{"cause", "feasible", "change"}`, one line each (below) |
| `setupCommands` | Optional one-off commands (a generator, a dependency addition). The owner confirms them for one batch at a terminal: `team-mode.mjs setup SETUP.json`; Security reviews the ticket. [Setup tickets](batch-reference.md#setup-tickets) |
| `package` | Optional name of a package in `profiles/packages.json`. Its `paths`, `moves` and `deletes` stay in the package's folder (below) |
| `commitMessage` | Optional, one line. Default `<id>: <title>` |
| `nextLifecycleNumber` | The next lifecycle entry number |
| `runId`, `date` | Optional. Default: a new run id, and today |

The PM does not write a ceiling, a number of rounds, a wrapper name or a
budget per ticket: those come from the team. The rules of each field:
[What the PM writes](batch-reference.md#what-the-pm-writes),
[Moves and deletions](batch-reference.md#moves-and-deletions) and
[Resuming left work](batch-reference.md#resuming-left-work).

**A ticket that runs again.** A ticket ran before when an archived batch ran
it, under its id, as the ticket it names in `continues` or as the ticket whose
saved patch it resumes, and the kit did not commit it. File earlier work under
a new id only with `continues` or `resume`, so its runs stay on one count. `before` refuses it until it carries a `replan`, and names
where the evidence of its latest run is. Read it: `after.json` and
`return.json` in `batches/<run id>/`, and the saved patch. Decide whether the
ticket can be done; if it can, write why that run was not committed (`cause`),
why it can be done as now written (`feasible`) and what is different
(`change`: the plan, the paths, the estimate, a split, a resumed patch). The
same replan as last time is refused. `before` logs the replan for the owner
and lists it under `runsAgain`: report it to the owner. A ticket gets the
initial run and two retries: after its third run without a commit, whatever
kept each from it (a failed check, a rejection, a batch held or aborted after `after`),
`before` refuses it with `TICKET_ATTEMPTS_EXHAUSTED` and escalates it to the
owner. Detail:
[Earlier runs of a ticket](batch-reference.md#what-before-does-in-order).

**Packages of one repository** are listed in the team's
`profiles/packages.json`. A ticket that names its `package` writes only in the
package's folder, verifies with the package's commands when it lists none, and
gets the package's conventions inlined in its briefs. What two packages share
goes through an interface file, with a ticket of its own and `dependsOn`.
`after` logs each interface file a ticket changed, with the packages that read
it, for the PM to file their follow-up tickets. Detail:
[Packages of one repository](batch-reference.md#packages-of-one-repository).

A ticket's worker runs only the batch's verification commands and the Git
commands of its moves and deletions, each typed exactly as given, and reads
files with its file tools: [The workers' shell](batch-reference.md#the-workers-shell).
A command a ticket needs and the team's list lacks is the owner's to add with
`team-mode.mjs limits`, before the batch.

## When `before` refuses

`before` refuses with `BATCH_REFUSED` and the reason. Most reasons name what to
change in `BATCH.json` or in the product repository. Some name someone else's
step:

| Refusal | What to do |
|---|---|
| uncommitted or untracked paths in the product | commit or discard them, run `left` if they are a ticket's work, or start the batch with `--start-as-is` ([Start as is](batch-reference.md#start-as-is)) |
| an earlier batch not settled | `settle` it, with `--run <run id>`, or mark it `--not-metered` |
| `PERIODIC_REVIEW_DUE` | the periodic review below, then `before` again |
| `LIMITS_NOT_BOUND`, a verification command not confirmed | the owner, with `team-mode.mjs limits` at a terminal |
| `BASE_TREE_NOT_VERIFIED`: a verification command failed or wrote on the base tree | fix the product or its environment, make Git ignore what the command writes, or have the owner confirm other commands. `before` runs each command once per HEAD; this costs wall-clock time, no tokens ([Base tree](batch-reference.md#what-before-does-in-order)) |
| `TICKET_ESCALATED` | the owner acknowledges the escalation, or the batch leaves out the blocked tickets |
| `TICKET_ATTEMPTS_EXHAUSTED` | report the escalation to the owner and leave the ticket out; once the owner acknowledges it, it may run again with a replan |
| this team's lock with no batch open | `abort` |

The list: [Refusals](batch-reference.md#refusals-batch_refused) and
[What decides the limits](batch-reference.md#what-decides-the-limits).

## How long `after` takes

`after` runs the passed tickets' verification commands, up to 15 minutes
each, and runs once more each one that failed. It runs them in the product's
own work tree, from its root, so the folders Git ignores there (installed
dependencies, vendor folders) are present. Start it with a timeout as long
as those commands need, or in the background, and wait for it to end. Do not
start a second `after` while the first is alive: it is refused. If the first
one died, run `after` again: it takes over and runs the commands again. Detail:
[After](batch-reference.md#after).

## What `after` found

`status` is `clean` when nothing was found and no ticket is flagged for a
reviewer: go on to `commit`. Otherwise it is `review`, and the record lists
findings, the tickets flagged for a reviewer, and `next`.
`status` is also `review` when `account.blockers` is not empty: a ticket that
did not pass gives `not-safe-to-continue`. Nothing is held for that alone, so
go on to `commit`; the patch `next` names for that ticket is its `resume` in
a later batch.

| Finding | Commits |
|---|---|
| `WRITE_OUTSIDE_PATHS` | the paths no ticket covers stay uncommitted; the tickets are committed |
| `VERIFICATION_NOT_RUN` | not held: the tree held more than the planned commits, so the kit did not run the commands and the commits rest on the checkers |
| `VERIFICATION_CHANGED_TREE` | not held: the commands passed but changed the tree again on a second complete pass, so the committed tree is `not-verified` and `commit --verified-only` refuses |
| `VERIFICATION_WROTE_OUTSIDE`, `VERIFICATION_PASSED_ON_RETRY` | not held: the pass may rest on a write outside the commits, or passed only on a retry, so as above |
| `NESTED_REPOSITORY` | the folder stays uncommitted |
| `PREEXISTING_PATH_CHANGED` | not held; that path is never committed |
| `TICKET_FILES_FAILED` | a passed ticket's planned file was never written or a relative link in its changed Markdown does not resolve: it and the tickets that build on it are not committed |
| `GUARDIAN_ATTENTION`, `LEDGER_NOT_WRITTEN`, `BOUNDARY_NOT_RESTORED`, `LOCK_TAKEN_AGAIN`, `LOCK_RELEASE_FAILED`, `LOCK_NOT_HELD_BY_THIS_BATCH` | not held |
| `HOOK_SAW_NO_WORKER`, `VERIFICATION_FAILED`, `TICKET_FILES_CHANGED_BY_COMMANDS`, `ENTRIES_NOT_READ`, `CHECK_RUNS_MISSING`, `HOOKS_CHANGED`, `HOOKS_WRITTEN`, `BOUNDARY_CHANGED`, `PRODUCT_HEAD_MOVED`, `PRODUCT_BRANCH_CHANGED`, `GUARDIAN_NOT_CLEAN` | all held |

**All held**: the kit commits nothing of the batch, and the batch is not put
in review. Run `abort`, then `left`, then `settle METER.json --run <run id>`:
the next `before` waits for that settlement. Only what belongs to no ticket
may then be committed by hand. After `HOOKS_CHANGED` or `HOOKS_WRITTEN`, inspect the
folder Git runs hooks from and remove every hook the batch added or changed
before any commit by hand.

**Not held**: review the flagged tickets if there are any, then `commit`.
Paths left uncommitted are dealt with by `left` once the batch is committed
or archived.

What each finding means: the findings table of
[After](batch-reference.md#after).

## The review

A batch is in review when a ticket that passed is flagged for a reviewer:
[Review triggers](batch-reference.md#review-triggers). Until the review is
over no batch, mode switch or change of limits starts. For each reviewer R
that `after` names:

1. `review-brief --reviewer R` keeps R's brief under `reviews/briefs/` and
   prints a short dispatch prompt naming that file and its size. The brief
   holds R's wrapper reading list whole, so R's budget starts from that size. When it warns on standard
   error that a verification command failed, and the failure is flaky or its
   cause is gone, brief again before dispatching.
2. Dispatch R's wrapper from the PM's own session as a new agent, with the
   printed prompt unchanged as its prompt. The reviewer Reads the brief file
   whole; do not retype the brief. A reviewer started inside an engine
   workflow is refused.
3. `review --reviewer R --transcript <path>`, with the reviewer's transcript,
   `<projects>/<project>/<session>/subagents/agent-<id>.jsonl`. The kit
   judges R's report from it and records the verdict.
4. A dispatch that left no transcript is recorded with
   `review --no-answer "<reason>"`; while a transcript carries the brief, it
   is judged instead.
5. After a refused report or a recorded no-answer, `review-brief --reviewer R`
   makes attempt 2 with the reasons. Dispatch it to a new agent, never by
   resuming or messaging the earlier one. A second failed attempt records the
   review as not obtained.

A failed rule rejects the ticket. `AMBER` does not: the ticket is committed
and the PM files the concern as a backlog ticket. `--ticket <id>` (quote
an id with `#` for the shell: `--ticket '#12'`) adds an elective review of
a ticket that passed with changes; it binds like a required one.

Once every reviewer has a final verdict, `resolve`. It saves each ticket a
review rejected, or could not judge, and each ticket that depends on one, as a
patch under `reviews/held/<run id>/`,
takes it out of the work tree, and runs the verification commands again when a
later ticket is still to be committed. Exit 2 when a ticket is held. Then
`commit`, which commits what the resolution kept; or `abort` when every commit
is held.

A ticket rejected, or not obtained, in two batches is escalated to the owner.
"before" then refuses the tickets it blocks until the owner runs
`node kit/scripts/team-mode.mjs acknowledge <escalation id> --instance .` at a
terminal.

Detail: [Review state and brief](batch-reference.md#review-state-and-brief),
[Review verdict, commit gate and escalation](batch-reference.md#review-verdict-commit-gate-and-escalation),
[Resolve](batch-reference.md#resolve).

## Settle

In step 7, `<session-dir>` is the folder of the session that ran the engine and the
reviewers, under `~/.claude/projects/`. Exit 2 means `review`: read its
findings and `limits`, which lists each limit a ticket or a reviewer call came
near or passed, with a proposal for the owner. Settlement holds and undoes nothing. A batch whose
usage cannot be measured (its transcripts are gone) is marked with
`settle --not-metered "<reason>"` instead. Detail:
[Settle](batch-reference.md#settle).

## Periodic review

When `before` refuses with `PERIODIC_REVIEW_DUE`, a reviewer's count of
committed tickets reached the interval set in the charter. Between batches,
for that reviewer R:

1. `periodic-brief --reviewer R` prints the dispatch prompt, or records
   `nothing-to-review`.
2. Dispatch R's wrapper with it, as in a batch review.
3. `periodic --reviewer R --transcript <path> --meter METER.json`.
4. A refused report is briefed once more and dispatched to a new agent;
   `periodic --no-answer "<reason>"` for a dispatch with no transcript.

It holds no commit. Each RED or AMBER ticket of an accepted report is a
finding for the PM to file as a ticket. Detail:
[Periodic review](batch-reference.md#periodic-review).

**Commits made outside a batch** (attended work, a receipt's
`outsideCommits`) are reviewed between batches, once, before the push, over
all of them: `outside-brief --reviewer R` for each reviewer, then `outside`,
as `periodic` above. One brief holds every commit that triggers R, each with
its diff; when none does, the kit records `not-triggered`: dispatch nothing.
A commit made before the first batch is named with `--commit <sha>`. They
count toward the periodic review. Detail:
[Outside review](batch-reference.md#outside-review).

## `left` and `abort`

**`left`** runs after a batch is committed or archived, when work is still in
the product work tree: a held batch, a batch in which no ticket passed, a
ticket `after` could not set aside. It saves each ticket's work as a patch at
`left/<run id>/<ticket>.patch` and takes it out of the tree. For each it
prints the `resume` value to put in that ticket of the next `BATCH.json`, or
why `before` would refuse the patch as it stands. Paths that are no ticket's
work are named and left: commit or discard them by hand. Exit 2 while a
ticket's work is still in the tree. It can run any number of times. Detail:
[Resuming left work](batch-reference.md#resuming-left-work).

**`abort`** commits nothing. On a batch that `after` has not closed, it closes
the write boundary, releases the lock and removes the batch record. On a batch
`after` closed, in review or not, it archives the batch, and takes out of the
work tree, as a patch under `reviews/held/<run id>/`, each ticket a review
needed and did not pass. Then run `left` for the rest. `abort` refuses while a
command of this team or the batch's `after` is still running, and names the
process. It does not know whether the engine is running: aborting a batch
mid-run takes its lock and write paths away. Detail:
[Abort](batch-reference.md#abort) and
[When the kit will not commit a batch](batch-reference.md#when-the-kit-will-not-commit-a-batch).

A command that died holding the lock (a tool timeout, a closed terminal) needs
no `abort`: run it again, and it takes the lock over and goes on.
[The lock of a command](batch-reference.md#the-lock-of-a-command).

## What the kit does not check

Read [What these commands trust](batch-reference.md#what-these-commands-trust)
and [Not covered](batch-reference.md#not-covered) before relying on a
finding's absence.
