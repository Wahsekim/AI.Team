# A batch in a standing Router/Worker team

The PM's runbook for one batch. Detail: [batch-reference.md](batch-reference.md).

Run every command from the team's root. A `next` in its result says what to
do in the case at hand: do it. Each line below stands for
`node kit/scripts/rw-batch.mjs <line> --instance .`:

```text
before BATCH.json [--start-as-is] --receipt
after RESULT.json --receipt
close RESULT.json --observer "<who>" --coverage <coverage> [--past <stop>]
finish --run <run id> --session <session-dir> --review R=<agent id> [--past <stop>]
settle METER.json [--run <run id>] --receipt
settle --not-metered "<reason>" [--run <run id>]
review-brief --reviewer R [--ticket <id> ...]
review --reviewer R --transcript <agent-*.jsonl> [REPORT.json]
review --no-answer "<reason>" --reviewer R
resolve
commit [--not-verified "<reason>"]
abort
left [--run <run id>]
monitoring
periodic-brief --reviewer R
periodic --reviewer R --transcript <agent-*.jsonl> [--meter METER.json] [REPORT.json]
periodic --no-answer "<reason>" --reviewer R
outside-brief --reviewer R [--commit <sha> ...]
outside --reviewer R --transcript <agent-*.jsonl> [--meter METER.json] [REPORT.json]
```

R is `security`, `architect` or `code`; no periodic review for `code`.
Exit 0 done, 1 usage, 2 refused, or: a batch in review (`after`, `settle`), a
report refused or a review not obtained (`review`, `periodic`, `outside`), a
ticket's work still in the tree (`left`), a stop (`close`, `finish`). No model, no network.

## The order of a batch

| Step | Who | What |
|---|---|---|
| 1 | PM | `before BATCH.json --receipt`: the batch is checked, frozen and opened. The receipt holds the run id, what to tell the owner (`startedAsIs`, `runsAgain`, `resumes`, `triggerChanges`, `outsideCommits`) and `scriptPath`, the launch script; the whole record is in `rw-batch.json` |
| 2 | PM | calls the Workflow tool with `{"scriptPath": <the receipt's scriptPath>}` and no `args`, as the receipt's `next` prints it. Do not read the script or the record's `args`. [Launch script](batch-reference.md#launch-script) |
| 3 | PM | `after RESULT.json`, the Workflow's output file: the run is checked, the work of each ticket that did not pass is set aside as a patch, the kit runs the passed tickets' verification commands on a tree that holds only the planned commits, the write limits close, the lock is released. See "How long `after` takes". The completion notice cuts the return short: give `after` the harness's task output file. It keeps the bare return in `rw-batch-return.json`, for step 4 |
| 4 | PM | `node kit/scripts/reconcile-run.mjs RESULT.json . --monitoring ATTESTATION.json`: lifecycle and message ledgers, and the PM's attestation of the run (`docs/engine.md`): who watched, over which interval, and each owner stop or hardware halt it saw. `missing` in `settle` or `monitoring` means no one attested the run, not that no stop occurred |
| 5 | PM | every batch with a ticket to commit (`after` exits 2, as normal): the review steps below, then `resolve` |
| 6 | PM | `commit`: one commit per ticket that passed, or per ticket the resolution kept; the batch is archived. When every commit is held, archive the batch with `abort`: `commit` refuses it after a hold by `after`. A batch in which no ticket passed and nothing is held is archived by `commit` with `commits: []`, exit 0. A failed [push-gate check](batch-reference.md#the-push-gate-check) refuses `PUSH_GATE_FAILED`. [Commit](batch-reference.md#commit) |
| 7 | PM | `node kit/scripts/measure-spawn.mjs <session-dir> --json > METER.json`, then `settle METER.json --run <run id>`: usage per ticket. The next `before` is refused until this is done |
| 8 | PM | when the batch left work in the product work tree: `left`; the next batch names each patch it prints as a ticket's `resume` |
| 9 | PM | what `settle`'s `upkeep.next` says: one Coach dispatch for every coaching trigger it lists, the Auditor's light recon at the hardening interval, the counters to write in `memory/pm.md`. [Coaching and hardening](batch-reference.md#coaching-and-hardening-after-settle) |
| 10 | PM | after push, pipeline, merge: `finish --pushed <remote>/<branch>`, `--pipeline passed` or `failed`, `--merged`; or `deliver --state abandoned --note`. `before` waits for it. [Delivery](batch-reference.md#delivery-after-settle) |

**Fewer turns.** `close` runs steps 3, 4 and step 5's briefs and ends
with the prompts. `finish` runs from the verdicts to step 7 and records step
10; a failed pipeline stops it until a new push or pass. Both stop where you
decide: [The chained commands](batch-reference.md#the-chained-commands). Join
others only by [Joined commands](batch-reference.md#joined-commands). Read
both before step 3. Nothing may follow `after` or `review` in a call.

A first deployment, a kit upgrade or a new Claude Code is proven by one live
smoke batch: [smoke.md](smoke.md); the receipt's `smoke` says if one is on record.

Last, the PM writes its next-wake notes in `memory/pm.md`;
the validator warns after 14 days.

`abort` replaces steps 2 to 7 for a batch not run. `settle`
refuses a batch in review; any other may settle before `commit`, an
archived one with `--run <run id>`.

**A PM with no owner present** (a headless `claude -p` session) first reads
[Running with no owner present](batch-reference.md#running-with-no-owner-present).

## What the PM writes in BATCH.json

```json
{
  "tickets": [
    { "id": "US-08", "title": "Retry failed tag-list loading",
      "goal": "Recover the list after a failed request",
      "acceptance": ["Failed loading shows Retry", "Retry reissues the request"],
      "paths": ["src/tag-list/**", "src/api/tags.ts"],
      "estimate": { "execTokens": 12000, "checkTokens": 6000, "reworkTokens": 6000, "outputTokens": 8000 } }
  ],
  "verificationCommands": ["npm run test:tag-list"],
  "sensitivePaths": ["src/auth/**"]
}
```

| Field | What to write |
|---|---|
| `id`, `title`, `goal`, `acceptance` | The ticket. `id`: the profile's `ticket_id_form` (`TRK#12`), 1 to 40 letters, digits, dots, dashes, underscores or `#`, unique in the batch |
| `paths` | What the ticket's worker may write: files, or folders ending in `/**`. Never under `.git` or `.claude`. No two tickets claim one file, but a later ticket may share one (`sharedPaths`); a folder grant claims every file under it. At most 100 over the batch |
| `expectedPaths` | The files the worker is expected to touch. Required when a ticket grants only folders |
| `estimate` | Execution, check and rework tokens (input side). Their sum stays within the authorization per ticket. `outputTokens`: the output of exec and check together, thinking included (`agents/pm.md`, output bands). When `before` refuses it as too large, split the ticket or move tickets to a later batch as the refusal says. Raising a limit is the owner's call, not the remedy |
| `verificationCommands` | For the batch: commands the owner confirmed for the team (`allowedCommands`). Per ticket, optional: the ones that ticket needs |
| `sensitivePaths` | At least one. A ticket whose `paths` cover one is always reviewed by Security |
| `riskFlags` | Optional names (`auth`, `payments`) that make a ticket sensitive |
| `dependsOn` | Optional ids of tickets this one builds on |
| `moves`, `deletes` | Optional tracked files the worker renames or deletes. A worker has no other way to rename or delete a file: declare every file the ticket removes |
| `resume` | Optional patch that holds earlier work of this ticket, as `left`, `after`, `abort` or `resolve` printed it |
| `continues` | Optional id of the earlier ticket whose work this one takes up under a new id (a new attempt from nothing, a split); its runs count as this ticket's |
| `replan` | For a ticket that ran before and was not committed, only then: `{"cause", "feasible", "change"}`, one line each (below) |
| `setupCommands` | Optional one-off commands (a generator, a dependency addition). The owner confirms them for one batch at a terminal: `team-mode.mjs setup SETUP.json`; Security reviews the ticket. [Setup tickets](batch-reference.md#setup-tickets) |
| `package` | Optional name of a package in `profiles/packages.json`. Its `paths`, `moves` and `deletes` stay in the package's folder |
| `commitMessage` | Optional, one line. Default `<id>: <title>` |
| `nextLifecycleNumber`, `runId`, `date` | Optional. Default: the ledger's next entry number, a new run id, and today |

The PM does not write a ceiling, a number of rounds, a wrapper name or a
budget per ticket: those come from the team. Rules:
[What the PM writes](batch-reference.md#what-the-pm-writes),
[Moves and deletions](batch-reference.md#moves-and-deletions) and
[Resuming left work](batch-reference.md#resuming-left-work).

**A ticket that runs again.** File earlier uncommitted work under a new id only
with `continues` or `resume`, so its runs stay on one count. `before` refuses a
ticket that ran before and was not committed until it carries a `replan`, and
names where the evidence of its latest run is. Read it: `after.json` and
`return.json` in `batches/<run id>/`, and the saved patch. Decide whether the
ticket can be done; if it can, write why that run was not committed (`cause`),
why it can be done as now written (`feasible`) and what is different
(`change`: the plan, the paths, the estimate, a split, a resumed patch).
Report what the receipt lists under `runsAgain` to the owner. A ticket gets the
initial run and two retries; after a third run without a commit, for whatever
reason, `before` escalates it to the owner. Detail:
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

`before` refuses with the reason and what to do: change `BATCH.json`, repair the
product or its environment, settle or `abort` an earlier batch, run the periodic
review below. Then run `before` again. What the reason leaves to you:

- Uncommitted or untracked paths in the product: commit or discard them, run
  `left` if they are a ticket's work, or start the batch with `--start-as-is`
  ([Start as is](batch-reference.md#start-as-is)).
- A step at a terminal is the owner's: limits, a verification command to
  confirm (`team-mode.mjs limits`), an escalation to acknowledge. Report it. A
  batch without the tickets an escalation blocks may still open.

The list: [Refusals](batch-reference.md#refusals-batch_refused) and
[What decides the limits](batch-reference.md#what-decides-the-limits).

## How long `after` takes

`after` runs the passed tickets' verification commands, up to 15 minutes
each, and runs once more each one that failed. Start it, or `close`, with a
timeout as long as those commands need, or in the background, and wait. If it
died, run it again: it takes over and runs the commands again.

## What `after` found

`status` is `review`, exit 2, for every batch with a ticket to commit: the
`code` reviewer judges each one. Read the findings and `next`.
`clean`: nothing found, no ticket changed anything: `commit`.
`status` is also `review` when `account.blockers` is not empty: a ticket that
did not pass gives `not-safe-to-continue`. Nothing is held for that alone: go
on; the patch `next` names for that ticket is its `resume` in
a later batch.

| Finding | Commits |
|---|---|
| `WRITE_OUTSIDE_PATHS` | the paths no ticket covers stay uncommitted; the tickets are committed |
| `VERIFICATION_NOT_RUN`, `VERIFICATION_CHANGED_TREE`, `VERIFICATION_WROTE_OUTSIDE`, `VERIFICATION_PASSED_ON_RETRY` | not held; `commit` needs `--not-verified`: the commands did not run on the planned commits alone, changed the tree again on a second pass, or may have passed on a write outside the commits or on a retry |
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

**Not held**: review and `resolve` if any, then `commit`.
`left` deals with uncommitted paths once the batch is committed or archived.

Detail: [After](batch-reference.md#after).

## The review

A batch is in review when a ticket that passed changed something: `code`
judges each, Security and the Architect those a trigger flags:
[Review triggers](batch-reference.md#review-triggers). Until the review is
over no batch, mode switch or change of limits starts. For each reviewer R
that `after` names:

1. `review-brief --reviewer R` keeps R's brief (with R's wrapper reading
   list whole) under `reviews/briefs/` and prints a dispatch prompt; a failed
   push-gate check makes none. If a verification command failed and its
   cause is gone, brief again. Routed
   [external](batch-reference.md#routing-of-a-batch-review), it may run the
   frozen `timeoutSeconds`: run it in the background and wait; stopping it
   records a fallback to internal, never a second call.
2. Dispatch R's wrapper from the PM's own session as a new agent, with the
   printed prompt unchanged as its prompt. Do not retype the brief.
3. `review --reviewer R --transcript <path>`, with the reviewer's transcript,
   `<projects>/<project>/<session>/subagents/agent-<id>.jsonl`. The kit
   judges R's report from it and records the verdict.
4. A dispatch that left no transcript is recorded with
   `review --no-answer "<reason>"`; while a transcript carries the brief, it
   is judged instead.
5. After a refused report or a recorded no-answer, `review-brief --reviewer R`
   makes attempt 2 with the reasons. Dispatch it to a new agent, never by
   resuming or messaging the earlier one. A second failed attempt records the
   review as not obtained; for `code`, that holds the batch.

A failed rule rejects the ticket. `AMBER` does not: the ticket is committed
and the PM decides what to do with the concern. `--ticket <id>` (quote
an id with `#` for the shell: `--ticket '#12'`) adds an elective review of
a ticket that passed with changes; it binds like a required one.

Once every reviewer has a final verdict, `resolve`. It saves each ticket a
review rejected, or could not judge, and each ticket that depends on one, as a
patch under `reviews/held/<run id>/`,
takes it out of the work tree, and runs the verification commands again when a
ticket is still to be committed. Exit 2 when a ticket is held. Then
`commit`, which commits what the resolution kept; or `abort` when every commit
is held.

A ticket rejected, or not obtained, in two batches is escalated to the owner,
and `before` refuses the tickets it blocks until the owner acknowledges it.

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
committed tickets reached the charter's interval. Between batches,
for that reviewer R:

1. `periodic-brief --reviewer R` prints the dispatch prompt, or records
   `nothing-to-review`.
2. Dispatch R's wrapper with it, as in a batch review.
3. `periodic --reviewer R --transcript <path> --meter METER.json`.
4. A refused report is briefed once more and dispatched to a new agent;
   `periodic --no-answer "<reason>"` when no transcript holds a report.

It holds no commit and no smoke batch. Each RED or AMBER ticket of an
accepted report is a finding for the PM to file. Detail:
[Periodic review](batch-reference.md#periodic-review).

**Commits made outside a batch** (attended work, a receipt's
`outsideCommits`) are all reviewed between batches, once, before the push:
`outside-brief --reviewer R` for one, without `--reviewer` to record those
with nothing to review. Brief and judge (`outside`, as `periodic`) every
reviewer in `toBrief`. One brief holds R's commits and diffs; with none, no
dispatch. Name one a receipt's `notVouchedFor` means with `--commit <sha>`.
They count toward the periodic review. Detail:
[Outside review](batch-reference.md#outside-review).

## `left` and `abort`

**`left`** runs after a batch is committed or archived, when work is still in
the product work tree: a held batch, a batch in which no ticket passed, a
ticket `after` could not set aside. It saves each ticket's work as a patch at
`left/<run id>/<ticket>.patch` and takes it out of the tree. For each it
prints the `resume` value to put in that ticket of the next `BATCH.json`, or
why `before` would refuse the patch as it stands. Paths that are no ticket's
work are named and left: commit or discard them by hand. Detail:
[Resuming left work](batch-reference.md#resuming-left-work).

**`abort`** commits nothing. On a batch that `after` has not closed, it closes
the write boundary, releases the lock and removes the batch record. On a batch
`after` closed, in review or not, it archives the batch, and takes out of the
work tree, as a patch under `reviews/held/<run id>/`, each ticket a review
needed and did not pass. Then run `left` for the rest. `abort` does not know
whether the engine is running: aborting a batch mid-run takes its lock and write
paths away. Detail:
[Abort](batch-reference.md#abort) and
[When the kit will not commit a batch](batch-reference.md#when-the-kit-will-not-commit-a-batch).

A command that died holding the lock (a tool timeout, a closed terminal) needs
no `abort`: run it again; it takes the lock over.
[The lock of a command](batch-reference.md#the-lock-of-a-command).

## What the kit does not check

Read [What these commands trust](batch-reference.md#what-these-commands-trust)
and [Not covered](batch-reference.md#not-covered) before relying on a
finding's absence.
