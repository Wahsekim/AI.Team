# Locks, refused commits, abort, limits and resuming

## The lock of a command

The lock on the product repository has two kinds of holder. A batch holds it
across commands, from `before` to `after`; so does a disposable launch. A
command holds it for its own length: `review-brief`, `review`, `commit`, `resolve`, `left`, `abort`'s
removals, a change of limits and a mode switch. A command's lock names its
process (`commandPid` in the lease file). A command that asks for the lock and
finds a command's lock of this team whose process is gone takes it over, under
the same lock file that serializes releases, so of two commands that find one
dead lock exactly one takes it. A lock held by a command that still runs, by a
batch, or by another team is refused, and the refusal says which, with the
process id for a running command. `review-brief`, `review`, `resolve` and
`commit` first wait up to 45 seconds for a running command of this team to
release the lock, and their refusal says how long they waited. `commit` and `resolve` read
the records again once they hold the lock, and refuse when a verdict, a brief, the
resolution, a held patch or the open batch changed while they waited. `review-brief`
runs the verification commands outside the lock. It compares that reviewer's
briefs and verdicts, the files and the limits again right before it records the
brief, and makes no brief when one of them changed. The other commands are refused at once:
what they checked before the lock may no longer hold after a wait. `before` takes over a dead command's lock
too; the lock it takes is the batch's. A command that died holding the lock
needs no `abort`: running a command again is the way on.

## When the kit will not commit a batch

A batch that `after` closed and `commit` refuses (all commits held, the branch
moved, a hook changed a commit, the records were edited) is not stuck:
`abort` closes the write boundary and releases the lock if `after` did not get
that far, takes out of the work tree each ticket flagged for review that no
review passed and the follower of a shared file whose owner it takes out (see
"Abort"), archives the records under `batches/<run id>/`
with a note, writes "ARCHIVED WITHOUT COMMIT" to `pm-decisions.md`, and
commits nothing. Commits the kit had already made for the batch stay on the
branch and are named. `abort` then runs `left`, which saves the work each other
ticket left in the product work tree as a patch and takes it out (see "Resuming
left work"). The PM or the owner commits by
hand on the working branch, or discards, only what belongs to no ticket. A
flagged ticket that `abort` could not take out is named as left in the work
tree with no review passed; it is never committed by hand. When `abort` saved
its patch before the removal failed, that patch is the complete one and what
is left of the ticket in the tree is discarded; otherwise `left` saves it once
the cause is gone. `abort` refuses while a command of this team that holds the
lock still runs, or while the `after` that claimed the batch does, and names
the process to wait for or stop (see "Abort"). The next "before" then
needs a clean repository or "start as is", as after any batch that left paths
behind, and it names every commit made by hand since (see "What before does,
in order").

## Commit hooks

A commit runs the repository's hooks, as the PM's user. "Before" records where
Git runs them from (links resolved) and a digest of the files there, and
refuses a ticket that would write in that folder, in the folder a link to it
points at, or beside husky's `_` stub folder. `after` holds every commit of a
batch during which a hook file appeared, changed or was moved, also in
`.git/hooks`, and `commit` checks again.

A tool that installs hooks during a batch (husky's `prepare`, lefthook,
git-lfs), or a stray file such as `.DS_Store` in the hooks folder, holds the
whole batch for the same reason. Files in subfolders of the hooks folder are
not compared.

This finds a hook that was written or moved. It does not find a hook that calls
a script a worker edited (`npm test`, a lint script): such a hook runs the
worker's code at commit time. Workers already run as the PM's user with no
sandbox ([ADR 0010](../../../../decisions/0010-router-worker-second-mode.md),
decision 3), so this adds no access they did not have during the batch.

## What these commands trust

`after` trusts the engine's return for what happened in the run; it checks that
the return fits the frozen batch and that a ticket's own record is consistent.
The tree it would commit is verified first-hand when nothing else is in it:
`after` sets aside the work of each ticket that did not pass, then runs the
passed tickets' commands on a tree that holds only the planned commits, after
the last ticket, and holds every commit when a command fails. When the tree
holds anything else (a path outside every ticket, a path changed before the
batch, a ticket it could not set aside), it runs nothing and says so
(`VERIFICATION_NOT_RUN`): the planned commits are then verified only by the
checkers. The run says nothing of the intermediate commits (the tree with the
first ticket committed and not the second), nor of each ticket alone: a ticket
that passes only with a later ticket's change is committed first all the same,
and a ticket is judged by the union of the passed tickets' commands on the
final tree, not by its own list alone. That the checker ran is checked first-hand only by count: for each verification
command, the hook must have approved at least as many runs of it by the checker
as there are passed tickets that verify with it. The count does not tell the
tickets apart, so a checker that runs a command twice for one ticket covers for
another that ran it not at all. Nor does the hook see the command's exit code:
that the checker's run passed is the checker's word. The log is a file in the team folder,
and a confirmed command runs files the exec worker may write (a test file), so
such a command can append lines that read as the checker's runs or as worker
calls; neither count can tell them from the hook's. The batch records carry digests that detect an
accidental edit, not a deliberate one: a PM session can rewrite a record and
its digest. What reaches a path, the ledger or a commit message is therefore
checked again when it is read, and the commit plan is derived again from the
tickets. A PM that edits the engine's return can still get a failed ticket
committed.

## Abort

`abort` clears a batch that will not be run, and what a "before" that died
left behind: it closes the write boundary (also from the review state), releases the lock if this team holds
it, removes the batch record and appends one line to `pm-decisions.md`. It
refuses, and changes nothing, while the lock is held by a command of this team
whose process is alive, or while `rw-batch-after.json` is the claim of an
`after` whose process is alive; the refusal names the process to wait for or
stop, and what to do if that id now belongs to another program (release the
lock with `lease-router-worker.mjs release`, or remove the claim file). A
command's lock whose process is gone, and the batch's own lock, it releases. It
checks nothing about the work; that is the "after" command. It never releases
another team's lock. It does not know whether the engine is running: aborting a
batch that is being run takes its lock and its write paths away mid-run.

**A batch `after` has not closed, with work in the tree.** `abort` refuses and
changes nothing when `after` has written no record of the batch, or died and
left only its claim, and the product work tree holds a changed path inside a
ticket's `paths`. Once the batch record is gone nothing would say whose that
work is. The refusal names the tickets, with at most three paths of each. A
path that was already changed at `before` does not count, nor does a resumed
path that still holds what `before` applied. A batch record that was changed
since `before` cannot tell whose a path is, so it is ended without this check.
There are two ways on:

- The engine returned: run `after <engine output> --instance <instance-root>
  --receipt`, then `abort` again. The batch is archived, and its run is counted
  and settled.
- The engine gave no usable output, or `after` refuses it: run `abort
  --instance <instance-root> --not-closed "<reason>"`. The reason is one line of
  at most 200 characters and goes into the ledger line.

`abort --not-closed` ends the batch without this check. The kit saves nothing
and does not touch the product work tree. The output names each ticket's changed
paths, at most three of each and a count. Save that work by hand before the
work tree is cleaned. The run is then in no ledger of runs and is not metered.
When an `after` that died left its claim, the batch is archived, and the next
`before` asks for its settlement. `--not-closed` is refused for a batch `after`
closed and for a batch record that is missing or was changed. When no ticket
path is changed it is accepted, and the output says so.

When Git cannot read the state of the product repository, `abort` refuses a
batch `after` has not closed: it cannot tell whether work is there. `abort
--not-closed` then still ends the batch, and its output says that the work is
not named.

An `abort` that died after it archived the batch and before it cleared the
team's root is finished by running `abort` again. It returns the note of the
archive, makes no second one, and runs `left`. When the batch was settled after
it was archived, `abort` and `finish` do not run `left`: you may have brought
back what is in the product work tree. It stays there, and the output names the
`left` command. When the root is already clear, `abort` finds no batch and names
`left`. It gives `--run <run id>` when the newest archive is an aborted batch and
work of its tickets is still in the product work tree. A `left` that was killed
leaves its lock: with such work in the tree, `abort` releases that lock, writes
no ledger line and names `left` in the same way.

When the write-boundary file is missing or was changed, abort still releases
the lock and removes the record, and says the boundary was not restored: every
subagent write and shell command is then refused until the owner rebuilds it
with `team-mode.mjs boundary` (mode-switch.md, "Rebuilding the write boundary").
The command that says so records it as an owner to-do and prints that in
`ownerTodo`, outside the sealed record.

A "before" that finds this team's lock with no batch record, or a boundary
that is not closed, refuses and names `abort`.

When the batch is a smoke that ran beside an open periodic review, `abort`
gives the boundary back to that review: `boundary` is `periodic-review-open`
and `next` says so. The same holds for a smoke's "before" that died. A second
`abort`, with no batch open, ends the review.

Its output's `lockReleased` is `true` when it released this team's lock,
`"already-free"` when no lock was held (`after` releases it when it closes a
batch), and `false` when the lock is held by another team or cannot be read.

**A batch `after` closed** ([ADR 0011](../../../../decisions/0011-router-worker-batch-review.md),
amendment of 2026-11-26), in review or not, resolved or not, is archived
instead (see "When the kit will not commit a batch"). The patches `after` set
aside stay where they are; the note and the ledger line name them ("Set aside
by after as patches, out of the work tree"). Before that, `abort`
holds each ticket that `after` recorded as needing a reviewer
(`tickets[].review.required`, kept when a finding holds every commit and the
batch is not put in review) and that has no passed verdict from each of those
reviewers, and each ticket `resolve` already held. The reason is `rejected`,
`review-not-obtained`, `not-reviewed` (a required reviewer has no final
verdict, or the verdicts cannot be read), or the reason `resolve` recorded
(`dependency-held` among them). It also holds, as `dependency-held`, the
follower of a shared file whose owner it holds: the follower's file carries
the owner's edit (`after`'s `shared`).
With the lock taken, each held ticket whose changed paths (as `after` recorded
them) still show as changed is saved and removed with `resolve`'s own
functions: a binary patch of those paths against the product's HEAD at
`reviews/held/<run id>/<ticket>.patch`, then each path back to HEAD. The
product's HEAD is the batch's start unless someone, or the kit, committed
since. A patch already at that place is never written over: one with the same
bytes (an `abort` that died after saving it) is used, one with other bytes
leaves the ticket in the tree. A ticket whose paths no longer show as changed
is named with the patch already saved for it, looked up under the batch's own
run id (where `resolve` saves, and the after record carries it) and then under
the archive's id, which differs when `abort` archives under `unreadable-<time>`
because `batches/<run id>` already exists (an `abort` that died inside the
archive); `resolve`'s patch is named and not touched. Unflagged tickets, and
flagged ones every required reviewer passed, are left to `left`.

**`abort` runs `left`.** Once a batch `after` closed is archived, `abort` runs
`left --run <run id>` for it (see "Resuming left work") and prints the result
under `left`, outside the sealed note. When `left` refuses, or a ticket's work is
still in the tree, `abort` exits 2. Standard error then gives the `left` command
to run and the cause. The archive stands. `abort` does not run `left` with
`--not-closed`, nor for records that cannot be traced, which `left` refuses.

`abort` takes nothing out, and names every ticket it would hold as left in the
work tree with the reason, in two cases. The after record is not the one
`after` sealed (its digest does not match): which ticket a review needed cannot
be told, so every ticket with changed paths is named, `not-reviewed`, with the
paths it records. `left` refuses such an archive too, so the note and the
ledger line say that no command of the kit can tell which ticket each changed
path belongs to, and that the work is saved by hand before the work tree is
cleaned (in the product, `git add -A`, then `git diff --cached --binary HEAD`
into a file outside the product). They say the same, and name no `left`, when
the batch record is not the one `before` sealed or the after record belongs to
another batch. A `resolve` of this batch is still running: its record is
`batch-resolving` and the process it names is alive. While that `resolve`
holds the lock `abort` refuses; a record whose process id is alive with the
lock free is still taken as running, and nothing is taken out.

When the records cannot be traced (an `after` that died part-way left only its
claim, or a record was changed), the note and the ledger line also list the
patch files already under `left/<run id>/` and `reviews/held/<run id>/`,
"Already saved as patches for this batch": an `after` that died while it set
work aside saved them, and they are not saved again by hand.

`abort` still archives the batch when a ticket cannot be taken out: when the
lock cannot be taken, a Git operation is in progress in the product, the
patch cannot be made or saved, or a patch with other bytes is already there.
It then removes nothing of that ticket, and names it as left in the work tree
with no review passed. A removal that fails part-way, after its patch was
saved, is named the same way, with the patch, and the note says that this
saved patch is the complete one: what is left of that ticket in the tree is
discarded, not saved again. Otherwise it tells the PM to run `left` once the
cause is gone, and names `left` for the rest of the batch's work.

The note `abandoned.json` lists them in `held`, one entry per ticket by where
its work is: `{ticket, reason, state: "patch", patch, by: "abort"|"resolve"}`;
`{ticket, reason, state: "in-tree", paths, problem, patch?}` for a ticket left in
the tree; `{ticket, reason, state: "not-in-tree"}` for one whose paths no longer
show as changed and that has no patch (committed or discarded by hand). The
ledger line names the same tickets, with each patch, in sentences that start
"Held as patches, out of the work tree", "LEFT IN THE WORK TREE with no review
passed" and "Flagged for review, not passed, and no longer in the work tree".
A held patch comes back through the `resume` of a ticket of a later batch (see
"Resuming left work").

## What decides the limits

The ceiling, the attempts, the authorization, the tools and the workers come
from the team's own files: `profiles/team-mode.json`, `agents/roster.md` and
the write-boundary file. `BATCH.json` cannot change any of them; an unknown
field is refused. The limits are checked for validity where they are used.

Only the owner changes them
([ADR 0010](../../../../decisions/0010-router-worker-second-mode.md), amendment of
2026-11-20): at the switch or with `team-mode.mjs limits`, by a code typed at a
terminal. Four mechanisms hold that:

- **Only a terminal confirms them.** `changeLimits`, and `switchMode` into
  Router/Worker mode, refuse a call that does not say the code was typed at a
  terminal, or whose process has none (`process.stdin.isTTY`); `node --test`
  is the one exception (`NODE_TEST_CONTEXT`). Only a ledger line that says
  "typed at an interactive terminal" binds limits.

- **The ledger binds them.** The `MODE SWITCH` line into Router/Worker mode and
  each `LIMITS CHANGED` line end with `limits <digest>`. `before` refuses
  (`LIMITS_NOT_BOUND`) when the digest of the profile's limits is not the one
  on the last such line, and names `team-mode.mjs limits`. A team that went
  live before lines carried a digest is refused the same way; the owner binds
  its limits with `team-mode.mjs limits` and `{}`, a request that changes
  nothing, which is accepted only while the limits are unbound. The proposal
  then says so (`unbound`). Bound limits that lack a limit the kit added later
  (`authorizationPerReviewerCall`) are refused with the same code, on every
  batch, since any batch may need a review; `{}` then proposes the missing
  limit at its default as a change.
- **No file tool writes them.** The hook refuses a Write, Edit, MultiEdit or
  NotebookEdit of the team's `profiles/team-mode.json` from any session, the
  PM's included, whatever path, case or link names it. A shell command that
  writes the file is not judged by the hook; the ledger digest catches it at
  the next `before`.
- **The kit reports, the owner decides.** `after` and `settle` list the limits
  that stopped or nearly stopped work, each with `limit`, `observed`, `current`
  and `proposal`: a LIMITS.json fragment the owner may confirm. A token value
  is proposed as the next thousand above 1.25 times what was observed; an
  attempts value as one more, up to 3; a refused command gets no proposal.
  A ticket with a verification command that never ended in the batch gets no
  proposal of a further attempt either: another attempt would meet the same
  limit. It stands in an `attemptsPerTicket` entry with `proposal: null` and a
  `note` that names the command. A command never ended when the hook's log holds
  at least one checker run of it, and every checker run of it in the batch lasted
  600 s or more (the limit of the checker's call, where the call returns without
  the command's result) and left no exit code or that of a killed command (124,
  137, 143). A run that a person interrupted, or one
  with no exit line, does not count as stopped at the limit, and one such run
  keeps the proposal. The checker's report is not read for this, because it can
  be wrong about the very command that was stopped. Two limits of the rule are
  known. A worker's own endless loop also never ends, so its ticket gets no
  proposal. The log does not say which ticket a run was for, so when tickets
  share a command, one checker's finished run keeps the proposal for all of them.
  When the output ceiling stopped the batch, the proposal is for the share used
  most against its limit: `guardianOutputShare` from the engine's
  `guardianTokens`, or the allowance of a size (`outputAllowanceBySize`) from the
  largest spend of a ticket of that size, all its attempts counted. Larger sizes
  below the proposed value are raised to it. The `note` names the other remedy:
  give such a ticket the first larger size whose allowance is above that spend,
  which changes no limit. It names none when no size is large enough. A
  return without `guardianTokens`, or without the spend of each ticket, gets the
  average for the largest size in the batch, with a `note` that says so; an
  average whose proposed value is not above the limit proposes nothing, and the
  entry names no size (`outputAllowanceBySize`, with all three allowances). The
  Guardian's share is proposed only when the proposed value is above it. A return with calls the engine did not
  measure (`budgetStatus.unmeasured`) gets no proposal from its spend, and the
  `note` says why.
  Nothing writes a limit from that list. A proposal is recorded as an owner
  to-do by the command that makes it: `after` and `settle` say so in
  `ownerTodo`, printed beside the sealed record (`docs/dashboard.md`, "To-dos
  the kit records"). `close` and `finish` stop with `limit` until each proposed
  value has the owner's `no`. They read the answer from `owner-todo.json` each
  time they run, and the sealed record keeps the proposal. A higher value or a
  changed limit stops them again, by the rule that opens a new to-do. When
  `owner-todo.json` or the limits in force cannot be read, or the proposed limit
  has no value in force, they stop.

A PM session that fakes a terminal (`script`, its own pseudo-terminal, or
`process.stdin.isTTY` set by a program that imports the kit) or sets
`NODE_TEST_CONTEXT`, or that forges a ledger line together with the digest of
the limits it wrote, is not detected (see "What these commands trust").

## Start as is

`--start-as-is` lets a batch start on a repository that has uncommitted or
untracked paths. It does not override the default-branch rule or a Git
operation in progress. The paths are recorded in the batch record
(`preexisting`) and one line is appended to `pm-decisions.md`. They are to be
kept out of the tickets' commits by the "after" command.

## A batch in review after a resumed run

An engine run that was stopped in a call and resumed (`resumeFromRunId`) runs
that call again with a new agent. `settle` then records `CALL_ABANDONED` for
the agent that was stopped, and ends with status `review` and exit 2. The spend
of the stopped agent is never known whole, so no command turns this status into
`clear`, and a batch is settled once.

The status holds nothing. `commit`, `deliver` and the next `before` do not read
it: `before` asks only that the batch is settled. The kit asks no decision of
the owner for it. An agent that a usage limit refused before any work is set
aside in the same way, with 0 tokens
([settle-and-commit.md](settle-and-commit.md), "Settle", step 3). The PM reads the
finding's `rerun`. It describes the agent that ran the call next. When a call was cut twice in a row, the first finding
says `not-completed`, because the next agent was cut too, and the last finding of
the call says how the call ended:

- **`completed`.** The next agent ran the call to its end. The work is judged
  as in any batch. Only the spend of the stopped agents is unknown when the
  `OUTPUT_NOT_MEASURED` finding names no other reading. Any other entry of its
  `readings` is an agent whose spend is not known whole either. The PM
  tells the owner that the settled spend is a lower bound, does what
  `upkeep.next` says, and goes on: `commit` if it was not run yet, then
  `deliver`.
- **`not-completed`.** The next agent did not finish either, so the meter does
  not show that the duty ran to its end. The PM reads the ticket's status in the
  record of `after`. A ticket that did not pass is not committed: its work is a
  patch, or `left` saves it, and a later batch takes it up with `resume` and
  `replan` (see "Resuming left work"). When the Guardian gave no answer, `after`
  already held every commit (`GUARDIAN_NOT_CLEAN`), and `abort` archives the batch.
- **`unknown`.** The meter does not say whether the next agent finished. The PM
  does as for `not-completed`.

A call that was cut and never run again gets no `CALL_ABANDONED`. When the
engine recorded it as a call with no result, it is an entry of `calls` with
`finished: false`, the run gate is `unknown` (`ticket-gate-unknown:<ticket>`)
and the status is `review`. The path is that of `not-completed`. When the
return does not hold the call, `settle` refuses the meter ("The metered agents are not
the calls of this run, in order") and writes nothing. The batch is then marked with
`settle --not-metered "<reason>"`, and the next `before` accepts that mark.

With `OUTPUT_STOP_LINE_REACHED` beside the finding, the part that was read
already reached the stop line. The commits still stand. The owner decides
whether the limits change (see "What decides the limits").

## Resuming left work

A worker can end without a verdict and leave its work in the product's work
tree: a turn limit, an output ceiling, a halt. Every ticket of a held batch, of
a batch in which no ticket passed, or of a batch the PM aborted, leaves its
work there too, and so does a ticket that did not pass and that `after` could
not set aside; `after` saves the others as `left` would (see "After").
`--start-as-is` keeps that work out of the next batch's commits, so without
this field it could only be committed by hand, unchecked.

**`left --instance <instance-root> [--run <run id>]`**
([ADR 0010](../../../../decisions/0010-router-worker-second-mode.md), amendment of
2026-11-26, "the kit saves left work and counts its runs") saves that work. It
works on an archived batch, the newest by `openedAt` unless `--run` names one
(when an archive's batch record cannot be read, which is the newest is not
known, and it asks for `--run`). It refuses, and names the reason, while a batch
is open (`rw-batch.json` or `rw-batch-after.json` in the team root, so
`after` and a review come first, then `commit` or `abort`), while the write
boundary is not closed (a batch or a periodic review not over), when the
archive's batch and after records are not the ones `before` and `after` sealed
(the refusal gives the same recipe to save the work by hand as `abort` does),
while a `resolve` of that batch is still running (its archived record is
`batch-resolving` and the process it names is alive: `abort` releases the lock
such a `resolve` holds), when the lock on the product cannot be taken (it holds the lock for its
length), when the product is not on the batch's branch, or when a Git
operation is in progress. Then, for each ticket of the batch that the kit did
not commit:

- Its work is the paths `after` recorded as its changes that still show as
  changed. It is saved as a binary patch against the product's HEAD at
  `left/<run id>/<ticket>.patch` in the team folder and taken out of the tree,
  with `resolve`'s own functions and `abort`'s rule: nothing is removed before
  the patch is on disk, and a patch already at that place is never written
  over. One with the same bytes (a `left` that died after saving it) is used;
  one with other bytes leaves the ticket whole in the tree. A removal that
  fails after its patch was saved leaves the ticket in the tree with that
  patch, which is the complete one. A later run finds what is left of the
  ticket all in that patch (each file's section of the patch of what is left
  is in it byte for byte), and names it again as the complete one: what is left
  is discarded by hand, and the next run names the patch. The path carries the run id, so a ticket's
  work from two runs never shares a file and a second run finds its own patch;
  it lies outside `reviews/held/`, so a patch there always means a review hold.
- A ticket `resolve` or `abort` already held, or `after` set aside, is named
  with its patch (looked up under the batch's run id and under the archive's
  id), with `by` naming the command that saved it, and not saved again.
  When a ticket has more than one of these patches (a held patch brought back
  to the tree and saved again by `left`), the one written last is named, and
  `also` lists the others.
  One that `abort` saved and could not take out whole is named as left in the
  tree with `abort`'s patch, the complete one; `left` saves nothing of it.
- Each patch is checked as `before` would check it as the ticket's `resume`,
  against the ticket's `paths`. A patch it would refuse (it deletes or renames a
  file, adds an executable or a link, or another reason given) is saved all the
  same; the output says that the next batch must declare the ticket's `moves`
  and `deletes` and the patch be made again from its edits and new files.
- A patch is checked against the ticket as its batch ran it. `before` refuses
  a patch that changes a path the ticket also moves or deletes. So when the
  patch changes a file the product holds, `next` says beside its `resume` value
  that it is refused once the ticket also moves or deletes a path the patch
  changes. Leave that path out of the patch, or start the ticket without it.

Every changed path that is no ticket's work (outside every ticket, already
changed when the batch started as is, or changed by hand since) is named and
left as it is. Such a path is looked up in the after records of the other
archives, newest first: when a ticket there that the kit did not commit
recorded it as its change, the path is named in `claimed` with that ticket and
batch, and `next` gives the `left --run <run id>` that saves it, in place of
the advice to commit or discard it. Only an archive whose records `left --run`
would accept counts, and those records are read once, only when such a path
exists. The output: `{stage:
"left-work-saved", runId, savedAt, tickets: [{ticket, state: "patch", patch,
by: "left"|"after"|"abort"|"resolve", also?, resume, resumeProblem?, checkOnly?} | {ticket, state:
"in-tree", paths, problem, patch?}], outside, claimed: [{path, runId,
ticket}], next, escalated?}`. `escalated` holds one line for each ticket with a
patch named here that `before` would refuse for an open escalation, as its own
check tells it. `resume` is the value to put in the ticket of the
next `BATCH.json`, or null when `before` would refuse the patch as it stands
(`resumeProblem` says why); `next` says it in words. One ledger line, `BATCH
<run> LEFT WORK SAVED by rw-batch.mjs left: <ticket> <patch>, ...; LEFT IN THE
WORK TREE: ...; <n> path(s) of no ticket left as they are (...); <n> path(s)
of tickets of other batches left as they are (...)`, is written
when it saved a patch or could not; a run that finds nothing left writes none,
so it can run any number of times. Exit 2 when a ticket's work is still in the
tree.

A patch `resolve` or `abort` held, or one `after` or `left` saved, is named in the
ticket's `resume`: `"resume": "left/<run id>/<ticket>.patch"` or
`"reviews/held/<run id>/<ticket>.patch"` brings the work back as the ticket's,
to be checked and reviewed again. It is checked like any other: the patch of a
ticket that deleted or renamed a file, or created an executable one, is
refused, and the PM makes it again from its edits and new files and declares
the moves and deletes on the ticket. "before":

- accepts `resume` only as a relative path in the team's folder, outside
  `kit/`, with no `.` or `..` part, naming a regular file (a link is not
  followed);
- reads the patch once and refuses it when it is empty, when Git cannot read
  it, when it deletes, renames, copies or changes the mode of a file, or adds
  anything but a regular non-executable file (a link, an executable, a
  submodule; declare `moves` and `deletes` instead), when it changes more than
  100 paths, a path with a control character or bytes that are not UTF-8, a
  path outside the ticket's `paths` (compared as "after" compares, with case),
  a path the ticket also moves or deletes, a path Git ignores (Git status would
  never show it to "after" or "commit"), a path with assume-unchanged or
  skip-worktree set, or when it does not apply on the product's HEAD;
- applies those same bytes to the work tree after the write boundary opens,
  records the patch's path, digest, paths and the content it left at each path
  in the ticket's entry of the batch record (`resume`), and appends one line to
  `pm-decisions.md` (`BATCH <run> RESUMES <ticket> from <patch>`). If "before"
  then fails, the patch is taken back out; when that fails too, the refusal
  says so. The launch manifest is taken before the patch is applied, so it
  describes the HEAD; the batch record names the patch;
- tells the exec worker in its brief which paths hold the earlier attempt
  (`resumedPaths`), and to finish and verify it, not start over. The checker's
  brief is unchanged: it verifies the work tree as it is;
- lists in the exec brief the review findings that held that work, when a
  review held it. Each reviewer whose finding held it is included, found by the
  walk that makes that reviewer required again
  ([review-verdict.md](review-verdict.md), decision 14). Each finding is one JSON
  line: `{reviewer, ticket, batch, id, rule, file, line, summary, closure,
  result, author}`, with `lastWord` or `noAnswer` as in the reviewer's own list.
  `author` is `accepted`, or `contested` when the PM objected to the finding or
  left it to the owner. `closure` is absent when the record has none. A
  rejection recorded before findings were kept gives its summary and result
  only. The list is data and grants nothing. The goal need not repeat a finding;
  where there is a choice of fix, one sentence of the goal says which. The list
  counts toward `maxBriefChars` and gives way to it. Lines that do not fit are
  left out from the end. The brief then says how many, and names the record with
  the ticket, run and ids of each finding left out, as
  `reviews/findings.jsonl <ticket>@<runId>: <id>, <id>`. With less room it lists
  no line, then fewer ids and a count of the rest, and last one sentence with the
  count, the record and the resumed ticket. When that sentence does not fit,
  `before` and `plan-check` refuse the brief for its length, as they do for every
  other part of a brief, and say how many characters the sentence needs. The list
  holds at most the newest 40 findings and counts the others. Text of the record
  is cut in the list: 1000 characters for the reviewer's answer, 512 for the
  file, 300 for the rest. An id, a rule or a file over its bound is left out, not
  cut. A value of the wrong type is left out. An edited copy of
  a held patch is new work and gets no list. No reviewer's input holds this
  list: a reviewer gets its own earlier findings only.

From then on the resumed work is the ticket's own: `after` counts it in the
ticket's changed paths (a resumed path that still holds what "before" applied
is not taken for a write no worker made, `HOOK_SAW_NO_WORKER`), the checker verifies it, the review triggers and the
ticket's risk flags apply to it, and `commit` commits it with what the worker
added. If the ticket does not pass, `after` sets it aside again as a patch, as
any batch's.

### Check-only resume

A batch can be held whole, or aborted, after some of its tickets passed their
checks. Resumed the usual way, such a ticket pays an exec worker to read the
ticket again and change nothing. With `"checkOnly": true` beside `resume`
([ADR 0010](../../../../decisions/0010-router-worker-second-mode.md), amendment
of 2026-12-09) the engine dispatches its checker alone. `left` prints
`checkOnly: true` in the entry of each ticket that passes the conditions it can check,
and says so in `next`. It checks the conditions below on the patch, the
archived batch, the product HEAD, `moves`, `deletes`, `setupCommands` and
shared files; it does not compare the ticket and the verification commands
of a batch not yet written, or the paths and content the patch gives, which
need the patch applied: "before" decides those. Two tickets that share a file are offered together or
not at all; an owner that changed nothing but the shared file left no patch,
so its follower is not offered.

"before" decides it from the sealed records of the archived batch the patch
names, and refuses the batch, naming the condition, when one does not hold:

- `resume` is the patch the kit saved for this ticket id:
  `left/<run id>/<ticket>.patch`, or `reviews/held/<run id>/<ticket>.patch`
  when `abort` held it;
- that batch was archived by `abort`, and its `abandoned.json` (its digest
  checked) does not list the ticket as held on a review: a hold with reason
  `not-reviewed` or `dependency-held` is accepted, since no reviewer judged
  the work, and any other reason is refused, whether abort took the work out
  of the tree or `left` saved it later. A patch held by `resolve` is not
  accepted;
- that batch is the ticket's latest run the kit did not commit. If a later
  batch ran the ticket again and it did not pass, the older patch is not
  checked alone again: the ticket resumes with the exec worker;
- that batch's `batch.json` and `after.json` are the records "before" and
  `after` sealed, and the close record gives the ticket as `passed`;
- the product HEAD is that batch's `productHead`;
- the ticket as this batch seals it equals the ticket that batch sealed
  (title, goal, acceptance, commit message, paths, expected paths,
  `dependsOn`, `sharedPaths`, declared risk, lessons, package, its
  own verification commands), and the batch's verification commands are the
  same. `resume`, `replan`, `earlierRuns` and `continues` are not compared,
  nor `readFirst`, which only an exec call reads, nor the `methods` an earlier
  kit sealed; the estimate is not sealed;
- the patch changes exactly the paths that batch recorded as the ticket's
  changes; and once every resumed patch is applied, those paths hold, as Git
  would record them, the entries that close sealed. A patch edited since it
  was saved fails here, and "before" takes every patch back out;
- the ticket has no `moves`, `deletes` or `setupCommands`: the exec worker
  runs those, and a patch carries none of them;
- a ticket and the owner of a file it shares are check-only together or not
  at all: an owner's exec worker could rewrite the file after the follower's
  work passed, and the follower's patch holds the owner's edit of it.

The batch record seals `checkOnly: {runId, batchDigest, afterDigest}` in the
ticket's entry, the plan item carries `checkOnly: true`, and one line goes to
`pm-decisions.md` (`BATCH <run> CHECKS <ticket> ONLY: ...`). The engine's
record for the ticket is `workerStatus: "check_only"` with one attempt, no
worker report and no retry; `accountRun` refuses a return that carries the
status where the frozen plan did not ask for it, or lacks it where it did
(`CHECK_ONLY_NOT_PLANNED`). Everything after the exec call is unchanged: the
checker verifies the work tree, the Guardian audits the run and is told what
the status means, `after` runs the kit's verification and the file check, the
review triggers and the commit gate apply, and `settle` meters one check call
against the ticket's authorization. A check-only ticket that does not pass is
set aside as any other; the next batch resumes it without `checkOnly`. A
`replan` is still required: the ticket ran before and was not committed.
