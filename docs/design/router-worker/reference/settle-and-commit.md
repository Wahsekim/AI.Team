# Settle, commit and delivery

## Settle

`settle METER.json` sets each ticket's measured usage against its
authorization. `METER.json` is what `scripts/measure-spawn.mjs` reads from the
session's transcripts: one row per agent, with its tokens.

Each entry of the record's `calls`, and each `CALL_ABANDONED` finding, keeps
beside its `tokens` what the meter read of the call, in fields of their own
that no authorization is compared with: `cacheReadTokens` (the meter's
`cacheRead`), `turns` (its `uniqueMessages`) and `firstTurn` (the `input`, `cacheCreate`,
`cacheRead` and `output` of the first message of the call's transcript, in
file order). A reading the meter row does not hold, as in a meter from an
older `measure-spawn.mjs`, is `null`. These fields add no refusal: `settle`
refuses the rows it refused before.
`scripts/kit-measures.mjs` reads them (docs/kit-measures.md).

With `--receipt`, as its last word, either form of `settle` keeps the same
record and prints it without `ticketRecords` (each ticket's retry journal,
usage ledger and settlement), with `record`, the absolute path of the
settlement: in the batch's archive folder once the batch is archived.

1. The engine's return, kept by `after` (`rw-batch-return.json`), must still
   be the return the batch was closed with: its digest is in the record of
   `after`.
2. A session holds the engine runs of every batch it ran. The engine names
   the run in the Guardian's brief (`Loop config: runId=<run id>`): the run
   settled is the one whose Guardian transcript names this batch's run id. A
   meter in which no run is named so, or two are, is refused. Two batches of
   the same tickets have the same briefs; the id is what tells them apart.
3. The metered agents of that run must be the calls of the batch, in the
   engine's order: execute and check for each ticket that ran, then the
   Guardian. A run stopped during a call and resumed (`resumeFromRunId`)
   runs that call again with a new agent, started right after the one that
   never finished. When the agents are not the calls as they stand, each
   agent that did not finish (`finished: false`) and is followed by an agent
   of the same wrapper is set aside as the finding `CALL_ABANDONED`. When the
   rest are still not the calls, the same rule runs once more without the
   agents the meter marks `refused`, and those are set aside too. This second
   pass needs, for each refused agent, a later agent of the same wrapper that
   made a call. It also needs every Guardian of the workflow to name this
   batch's run id, and a transcript for every agent the workflow journal
   started. `refused` (`error`, `status`) means that every answer in
   the transcript is the runtime's usage-limit refusal (`rate_limit`, 429)
   with no usage and no tool call, so the agent did no work. The finding holds the
   ticket (`null` for the Guardian), duty and attempt of the call run again,
   the stopped agent's `agentId` and its `tokens`, and `rerun`: `completed`
   when the next agent of that wrapper finished, `not-completed` when it did
   not, `unknown` when the meter does not say. After two cuts in a row the
   first one's next agent is the second cut agent, so it says `not-completed`. `startedBefore`
   names the call that ran next when that is another call. Those tokens are in no
   ticket's usage and no `input+cache_creation` total of the run. Any other
   difference is refused.
4. A call whose transcript does not carry the brief frozen for it is a
   finding (`BRIEF_NOT_FOUND`).
5. When the engine's gate did not measure the whole run (`budgetStatus.unmeasured`
   in the return, a `CALL_ABANDONED`, or an agent that the workflow journal
   started and the meter does not hold), the output tokens of every agent of the
   run, the stopped ones included, are added up from the transcripts and set
   against the frozen stop line. `run.wholeOutput` holds `unit`, `spentTokens`,
   `stopLine` and `reached`. At or over the stop line the run gate is `blocked`
   (`output-stop-line-reached`) and the finding `OUTPUT_STOP_LINE_REACHED` gives
   both figures. The gate is clear only when every agent's reading is whole.
   A reading is `partial` when the agent did not finish, its transcript has no
   assistant entry, or the meter does not give its output. It is `missing` when
   the meter holds no row for an agent the journal started. With either,
   `spentTokens` is `null` and `measuredTokens` holds the part that was read, a
   lower bound. The finding `OUTPUT_NOT_MEASURED` lists those agents in
   `readings` (`agentId`, `reading`). The run gate is still `blocked` when that
   part alone reaches the stop line. Otherwise `reached` is `null` and the run
   gate is `unknown` (`output-not-measured`). So a run with a `CALL_ABANDONED`
   never settles with a clear gate. Commits already made are not undone, so settle a
   resumed batch before `commit` when the whole spend is to be known first. What
   the PM does next: "A batch in review after a resumed run" in
   [stopping-and-resuming.md](stopping-and-resuming.md).
6. Per ticket: tokens spent, tokens authorized, and a gate that is `blocked`
   when the authorization is used up. The Guardian's usage is compared with its
   own figure.

The record is `rw-batch-settlement.json`, archived with the batch
(`settlement.json`); one line goes to `pm-decisions.md`. Its `limits` list holds
one `authorizationPerTicket` entry when a ticket used more than 80% of its
authorization: the largest usage observed, the tickets, and a proposal; a
ticket with a worker call that did not finish (an API error, a host that
slept), whose engine result is `null_result` or `error`, or whose checker
the engine dispatched and got no verdict from (`verificationStatus`
`missing`), is named in an entry of its own with no proposal, since its spend does not measure it; and
one `staffing.<duty>.maxTurns` entry when a worker call used every turn its
staffing allows (the meter's `uniqueMessages`), which is how a call that ended
without a report stopped at its turn limit. Staffing is not a limit: the entry
has no proposal and says no command changes it in a live team. Empty otherwise. `status` is `clear`
or `review`; exit 2 on review. This `review` is the settlement's own and opens
no review of the batch. When it comes with a proposed limit, the ledger line
ends by naming the limit and says that the owner's decision on it is what
waits. A batch is settled once.

**Exit notes.** For the owner's information, the record's `exitNotes` lists
each passed ticket and verification command of it whose last recorded exit
(`checkExits`, the last one that is not `null`) was not 0, counting only the
runs of the ticket's last checker call, matched by `agentId` to that call in
`calls`: `ticket`, `command`, `lastExit` and a `note`. The call that passed the
ticket then last saw that command fail. A run of another call or another
ticket, and a run the hook tied to no agent, say nothing about the ticket.
The match rests on the hook's `agent_id` being the id the meter reads for the
same agent of an engine run, which no live batch has confirmed yet: where they
differ no note is written, and an empty `exitNotes` then proves nothing. It
is a note: no finding, no limit proposal, and it does not change `status`. A
command with no recorded exit is not listed. `exitNotes` is absent when the
record of `after` carries no `checkExits` (a batch an earlier kit closed): not
recorded.

**Reviewer calls**
([ADR 0011](../../../../decisions/0011-router-worker-batch-review.md), decision 23).
`settle` refuses while the batch is in review. Each judged reviewer call (each
verdict made from a transcript) is set against `authorizationPerReviewerCall`,
frozen in the batch record's `limits` by `before`. Its usage is the meter row of
a main-session agent of that reviewer's wrapper whose transcript is the file the
verdict was judged from. The record's `reviews` list has one entry per call:
`reviewer`, `attempt`, `transcript`, `spentTokens`, `authorizedTokens`,
`overrun`. `reviewCost` is their total, apart from the tickets' usage, and the
ledger line states both. A call over its authorization puts the batch in
`review` and adds an `authorizationPerReviewerCall` entry to `limits` with a
proposal; nothing is held or undone, as the reviewer's turn limit was the brake
during the call. A judged call the meter does not hold is a finding,
`REVIEW_NOT_METERED`, with null usage. A batch flagged for review whose
verdicts are missing is refused. The exception is a batch archived by `abort`
before any verdict: it settles with an empty `reviews`, and it is still refused
when the record of the abort or a `REVIEW` line of the ledger, or of an
archive a rotation moved it to, shows that a verdict was given. A reviewer call that `abort` cut off before its verdict has
no entry in `reviews`, so its tokens are not in `reviewCost`. A call the
external reviewer answered is no kit call: its row has `provider`, and its
usage is in `external` (see "Routing of a batch review", Accounting).

`settle` prints `reviewRoutes` beside the record, one line per entry of
`reviews`: whether the external or the internal reviewer made it, and, for an
internal review in place of the external one, the recorded cause. The PM gives
these lines to the owner with the result of the batch. A batch with no entry
in `reviews` prints none. The lines are not sealed: the record holds the same facts in
`reviews[].provider` and `reviews[].fallback`.

`settle` takes no lock. With `--run` it settles an archived batch, committed
or abandoned; without it, a batch whose archive already exists is settled in
its archive. An id that no archive has is refused. When it is the id of the
batch still open in the team, the refusal says so and names the step that is
missing: `after`, `resolve`, `commit`, or `abort` when every commit is held.
While `resolve` would refuse because a reviewer has no verdict or the record of
verdicts was changed, the words of that refusal stand in place of the step.
If `commit` or `abort` archives the batch while it is being settled, the
settlement is moved into the archive. A record of an earlier
batch still in the team's root when the next batch opens (commits made,
return, settlement) belongs to no batch and is removed by `before`.

**The next batch waits for it**
([ADR 0010](../../../../decisions/0010-router-worker-second-mode.md), second
amendment of 2026-11-18). `before` refuses while an archived batch that ran
(its archive holds the record of `after`) has no settlement, and names the
batch and the two commands. The settlement counts only when it is a sealed
settlement or mark of that run (its stage, its run id the name of the archive,
its digest). Only folders in `batches/` are read. A batch aborted before
`after` leaves no archive, and so nothing to settle, whether or not the engine
ran.

A batch whose usage cannot be measured (the session's transcripts are gone, its
records are damaged) is marked instead:

```sh
node kit/scripts/rw-batch.mjs settle --not-metered "<reason>" --instance . [--run <run id>]
```

The reason is one line of at most 200 characters, with no line separator or
bidirectional control. The mark takes the place of the settlement
(`stage: batch-not-metered`) and one line goes to `pm-decisions.md` before it,
which is where the owner sees which batch was passed over and why: a line that
cannot be written leaves no mark. Without `--run`, the run id read from the
closed batch must be the batch record's. A batch is settled or marked once.

**The PM's attestation of the run.** `settle`, in both forms, prints beside
the record, not in it, `monitoring: {runId, status, attestations, meaning}`.
`status` is read from the line `reconcile-run.mjs --monitoring` appends to
`agents/lifecycle.md` (or a rotated `agents/archive/lifecycle-*.md`) for the
run id: `complete` when its coverage is `attended`; `partial` when it is
`partial` or `unknown`, when the line cannot be read, or when one of several
lines for the run says less; `missing` when there is no line. `missing` means
no one attested the run; it says nothing about whether an owner stop or a
hardware halt occurred. The status is not sealed in the settlement, since the
PM may attest after settling. `rw-batch.mjs monitoring --instance .` prints,
read only, the newest 10 archived batches (by `openedAt`) with the same status,
and what each status means. Nothing is refused on it.

`rw-batch.mjs attest ATTESTATION.json --instance . --observer "<who>"
--coverage <attended|partial|unknown> [--q3 "<event>" ...] [--q4 "<event>" ...]
[--notes "<text>"] [--run <run id>]` writes the file `--monitoring` takes. The
run id and the interval come from the batch's records: `openedAt` of the
record `before` wrote and `closedAt` of the one `after` wrote, of the open
batch or of the archived batch `--run` names; a batch `after` has not closed is
refused. The PM gives only what it saw. It runs the reconciler's own checks
first and writes nothing they refuse: an unknown flag (it lists the flags), a
coverage other than the three, or a `#` in the observer or an event. The notes
take a `#`, so a ticket id such as `TRK#12` goes there. A refused `attest` leaves
an earlier file at that path unchanged: correct the value and run `attest` again
before reconciling.

### Coaching and hardening after settle

`agents/pm.md` steps 14 and 15 run in this mode from the settlement: `settle`
seals `upkeep: {coaching, hardening, next, signals}` in the record, prints it,
and ends its ledger line with `coaching due (<codes>)` or `coaching not due`,
`hardening <n> of <interval> committed ticket(s)`, and
`signals <n> news of <m> open`. The PM does what `next` says, after `settle`
and before the next `before`. Lifecycle numbers tie the memory counters to the
batches: a batch counts as after an entry when its `nextLifecycleNumber` is
above it.

- **`coaching.triggers`**, this batch's own: `LIMIT_REACHED` (the settlement's
  `limits` list holds an entry other than the one for a ticket whose call
  did not finish; the settlement holds no estimate, so this stands for the charter's
  variance trigger), `BATCH_FINDINGS` (a finding of `after`
  or of the settlement), `REVIEW_NOT_PASSED` (a refused report, or a ticket
  rejected or not obtained), `PM_QUEUED` (`coaching_triggers_queued`
  in `memory/pm.md` is not 0), and `SIGNALS` (a signal of `upkeep.signals`
  is news, `docs/kit-signals.md`). **`coaching.queued`**: the triggers of the
  archived batches opened after the last coaching, which no Coach has drained.
  A count of lifecycle entries makes no coaching due. An earlier kit recorded
  one as `LIFECYCLE_ENTRIES`, with an `entriesSince` count; the settlement is
  still read, and that trigger is passed over. `finish` leaves out the Coach
  step of such a settlement when nothing else called for it.
  `due` is true when either list holds one: the PM dispatches the Coach once
  with all of them and the output of `bash kit/scripts/lessons-stats.sh .`,
  of `node kit/scripts/kit-signals.mjs --instance .` and of
  `node kit/scripts/finding.mjs list --unadopted --instance .` in its brief (the Coach's
  wrapper may have no shell), then sets
  `last_coaching_lifecycle_entry` to the Coach's entry and
  `coaching_triggers_queued` to 0. That drains the queue: the next
  settle lists no batch opened before it.
- **`coaching.leftOut`**: the codes that only a resume caused, and the reason.
  They stay in the findings and are not counted in `BATCH_FINDINGS`. It is
  there only when the engine's return gives `budgetStatus.unmeasured.cause` as
  `resumed-run` and the rest of the evidence agrees. The return must agree with
  itself in every figure the engine derives from the calls and in what follows
  from them (the gate decisions, the totals, the halt reason, the queues, the
  counts, the log lines). All of them must show the same resume: the replayed
  calls come first, and at least one call was measured. In the meter, each
  replayed call finished, and no call was cut after the first measured one (a
  finding with `startedBefore` is placed by the call it names there).
  When one of these does not hold, or a figure is missing, nothing is left out,
  and the batch settles as it would have. A ticket's statuses and its
  verification are taken as the return gives them: they are not checked against
  what its agents reported. A
  return altered so that every one of these figures still agrees is not told
  from a real one, with the meter or without it: this rule only decides whether
  the Coach is called, and no status, gate or exit code reads it. `CALL_ABANDONED` is left out when
  they hold. `GUARDIAN_ATTENTION` is left
  out only when the unverified budget gate is its sole ground: every other flag
  is `false`, there is no new pattern candidate, and `guardian.findings` holds
  exactly the texts the engine itself writes about the gate, each once. Any other
  finding, and an empty list, keeps the code in the trigger. `OUTPUT_NOT_MEASURED`
  comes with every `CALL_ABANDONED`; it is left out only when each of its
  readings is `partial` and belongs to an agent a `CALL_ABANDONED` names. A
  missing reading, or a reading of any other agent, keeps it in the trigger.
  Every other code counts.
- **`signals`**: the kit's signals as of this batch
  ([At settle](../../../kit-signals.md#at-settle)); an empty list for a smoke
  batch or one not in the history. When they cannot be computed, `signals` is
  null and **`signalsProblem`** holds the error; the settlement is written
  all the same and the ledger line ends `signals not computed: <error>`.
- **`effects`**: the effect of each adoption this batch sealed as it opened
  ([Effect of an adoption](../../../kit-signals.md#effect-of-an-adoption)): a
  list of `{adoption, finding, signal, since, fresh, size, before, now,
  verdict, reason?}`, empty when there is none. When the adoption reading has
  a problem or is malformed, or the signals cannot be computed, `effects` is
  null and **`effectsProblem`** holds the problem. Effects fire no trigger and
  never refuse a settlement.
- **`ignored`**: a memory counter above names a lifecycle entry at or above the
  counter line, or one in neither `agents/lifecycle.md` nor
  `agents/archive/lifecycle-*.md`, or whose value names no entry at all (a
  quoted `"[064]"` reads as `[064]`). It would hide a due coaching or recon, so
  it counts as `none`, and `next` says which value to write and, for a value
  that names no entry, its line in `memory/pm.md`.
- **`hardening`**: `workflow` is WF-18's line in `profiles/project.md` (an
  unfilled `{{WF18_STATUS | default:X}}` reads as X);
  `committedTicketsSinceReset` counts the tickets the kit committed in the
  archived batches opened after `last_hardening_reset_entry` (the charter's
  Hardening Wave defines the count); `interval` is the charter's. While WF-18 is
  `enabled`, `next` names the value to write as
  `feature_cycles_since_hardening`, and at the interval the Auditor's light
  recon, after which the PM sets `last_hardening_reset_entry` to the recon's
  entry. While it is not, `next` says how many tickets were committed and asks
  for the owner's call on the status. A batch settled before `commit` is
  counted at the next settle.

A batch marked `--not-metered` records the same upkeep from its records, but
cannot judge `LIMIT_REACHED` without the meter; `coaching.notJudged` says so.
`scripts/validate-team.sh --mode deployment` warns (`rw-upkeep`) on an ignored
memory counter, when a batch settled with coaching due and `STALE_AFTER`
(`src/router-worker/upkeep.mjs`) batches were settled after it with no coaching
recorded, and when WF-18 is `deferred` while batches committed tickets.

Settlement reports cost. It does not hold or undo a commit: a ticket that went
over its authorization and passed its check is still committed. The
authorization is a limit judged afterwards, as ADR 0010 says; what a batch over
it should cost the team is the PM's and the owner's to decide.

## Commit

`commit` makes the planned commits on the batch's branch, in the order of the
tickets, then moves the batch's records to `batches/<run id>/` and appends one
line to `pm-decisions.md`. It takes the lock for its length (see "The lock of
a command"). It pushes nothing.

- **What the kit verified.** A checker's pass and the kit's own run of the
  commands on the tree it commits are different assurances. The record
  (`commit.json`) says which the batch has. `verification.committedTree` is
  `verified` when the kit's last run of the commands passed on a tree that
  held exactly what is committed: `after`'s run when no review held a ticket,
  or, once `resolve` held one, its own run, passed and changing no file to
  commit. `after`'s run counts only when its last complete pass left the tree
  as it found it (review R30-01), and a run counts only when its
  `outsideTracked` is empty, `outside` is empty when a second complete pass
  ran, and no command, in either pass, passed only on its second run: a
  retry can pass on a write Git does not show at the end, an ignored file or
  one a command restored (review R02-01); `after`'s run is held to that rule
  even once `resolve` ran again. `resolve`'s run counts only when it also
  started on a tree that held no path outside the commits (`outsideAtStart`
  empty): a path that already differed, an edit by hand or an output of an
  earlier run, is no write of the run, yet its pass may rest on it. The path
  stays in the work tree and in `left`. Otherwise it is `not-verified`, with the
  `reason`: a path stood in `after`'s way (`VERIFICATION_NOT_RUN`), the commands
  changed the tree they judged (`VERIFICATION_CHANGED_TREE`), they changed a
  tracked path outside the commits, or a second pass judged what the first
  created outside them (`VERIFICATION_WROTE_OUTSIDE`), a command passed only
  on its retry (`VERIFICATION_PASSED_ON_RETRY`; fix the command or its inputs,
  or commit with `--not-verified` once the PM has run the commands on the
  commits; each reason names the paths or commands), `resolve`'s run judged a
  tree that already held a path
  outside the commits, the batch was closed, or resolved, by an earlier kit that did
  not record one of those, or tickets were held after
  the last run and the commands did not pass on what is left, or an earlier
  kit did not run them there. The facts are beside it:
  `verification.after` (`passed` or `not-run`) and, for a reviewed batch,
  `verification.resolve` (`passed`, `failed` or `not-run`).
- **A tree the kit did not verify** is refused: `commit` commits nothing and
  archives nothing (ADR 0010, amendment of 2026-12-15). The PM runs the
  tickets' verification commands on a tree that holds only the planned
  commits, then commits with `commit --not-verified "<reason>"`, the reason
  saying what was run and what it showed; or archives the batch with
  `abort`. The reason follows the rule of `settle --not-metered`: one line,
  at most 200 characters, no space at either end. The record keeps it as
  `verification.exception`, beside `committedTree: "not-verified"` and the
  kit's `reason`, and the ledger line names it ("the kit did not verify the
  committed tree (--not-verified: <reason>)"). `--not-verified` is refused
  for a tree the kit verified and for a batch that plans no commit, so no
  record holds an exception its batch did not need. A batch that plans no
  commit is archived as before. The kit judges the tree from the records
  alone, so every run of `commit` on a batch judges it the same: one that
  died between its commits refuses again, moving nothing, until it is run
  with `--not-verified`, and then makes the commits still missing; the record
  keeps the reason of the run that finished. A commit that archived the batch
  and died is finished by the next `commit` whatever its flag; the archived
  record says what was verified and holds the reason it was given.
- When the team declares a push-gate check, it runs it on the commits it is
  about to make before the first of them, and refuses on a failure (see "The
  push-gate check").
- It refuses when the product is no longer on the batch's branch, when a Git
  operation is in progress, when the commit hooks were changed or moved, when
  an archive of this batch was already started, when the work
  tree is not exactly what `after` saw (the same paths, and for each ticket to
  commit, reviewed or not, the entry `after` recorded: see below), or when the branch is
  not the batch's starting commit plus the commits this command itself made.
- The plan is derived again from the tickets: a path is committed only inside
  the paths of a ticket that passed.
- What `after` records per path to commit (`tickets[].entries`) is what Git
  would record for it: its mode and object id (`100644`, `100755`, `120000`
  for a symbolic link, whose object is its target), or `null` for a path the
  commit removes. Git computes it, through an index of its own over the batch's
  start (`commit` reads the work tree over the branch as it then stands), so `core.fileMode`, `core.symlinks` and clean filters apply as they
  will at the commit. A file made executable, a link pointed elsewhere, a file
  replaced by a link or a deleted path brought back after `after` closed the
  batch is a change the same as an edit (review finding F2). The reviews read
  `content` (the bytes) and the links apart; `entries` binds only `commit` and
  `resolve`. An `after` record of an earlier kit has no `entries`: it is bound
  by the bytes of each file, as before, and a change of mode or a link's
  target is not seen.
- After each commit it checks that the commit landed on the branch and holds
  exactly the ticket's paths. A commit hook that adds or drops paths stops the
  batch there; the commit is left as it is.
- Paths are given to Git literally, on standard input: no pattern, no limit on
  their number. Staged deletions and renames made by a worker, through its
  ticket's `moves` and `deletes`, are committed in the ticket's commit, both
  sides of a rename included.
- A path that was changed before the batch (start as is) is never in a commit,
  staged or not.
- The repository's own commit hooks run. If one refuses a commit, the commits
  already made stay, the batch stays open, and running `commit` again makes
  only what is missing. The commits made are recorded by their ids
  (`rw-batch-commits.json`), so a hook that rewrites messages does not confuse
  the resume. Each recorded commit is checked again to hold its ticket's paths.
  Each new commit, each recorded one and a commit taken up after a `commit`
  that died must also hold, for every path, the entry `after` recorded (read
  from the commit's tree), the absence of a deleted path included: a commit
  hook that rewrites, restores or changes the mode of a path and stages it (a
  formatter, for instance) stops `commit`, which leaves that commit as it is
  and names the paths.
  A commit made just before the command died, and so never recorded, is taken
  up when it is the next planned one: its parent is the expected commit and it
  holds exactly that ticket's paths. A commit made by hand that fits the same
  description is taken up too, but only when its files are what `after` saw:
  the work tree and the commit's tree hold the entries `after` recorded and
  nothing of the ticket's paths differs from the commit. Otherwise `commit` refuses and records nothing.
  A pre-commit hook that rewrites a file (a formatter) is accepted on a normal
  `commit`, but a commit it rewrote is not what `after` saw, so if the command
  dies right after it, the take-up refuses and the batch is aborted. Whether to
  accept such a commit is open (R23-01, case 2), an owner decision.
- A commit is made with the repository's identity, or the one given in
  `GIT_AUTHOR_*` and `GIT_COMMITTER_*`. Every other `GIT_*` variable is ignored.
- A `commit` that died after archiving the batch is finished by the next call.
  One that died between two commits (a tool timeout, a closed terminal) left
  its lock and its recorded commits: the next `commit` takes the lock over and
  makes only the commits still missing, as after a hook's refusal.
- What is not committed stays in the work tree and is listed (`left`): a ticket
  that did not pass and that `after` did not set aside (a held batch, a batch
  in which no ticket passed, a set-aside that failed), a path outside every ticket (one `after`'s own run of the
  verification commands wrote included), a path written since `after` that
  `resolve` recorded (`wrote`: a cache a verification command wrote when a
  review was briefed, for instance). A ticket `resolve` held, or `after` set
  aside, is a patch, not a change in the work tree. The next "before" then refuses until the PM deals with those
  paths, or starts as is: `left` saves each ticket's work among them as a
  patch and takes it out (see "Resuming left work"), and the PM commits or
  discards by hand only what belongs to no ticket.

The commits are made by the PM's session running this command, with the
repository's Git identity ([ADR 0007](../../../../decisions/0007-pm-only-commits.md)).

## The push-gate check

A team may declare the check its product's pipeline runs on every pushed
commit, a secret scan of the commit range for instance, so that a finding
holds the batch at `commit` and not after the push, when any fix is a commit
outside the batch that needs its own outside review. `review-brief` runs it
too, before each brief, so that a review is not paid for on commits the check
refuses.

- **Declared as a limit.** `pushGateCheck` in `profiles/team-mode.json` holds one
  command (printable ASCII on one line, at most 300 characters, single spaces),
  or `null`. `pushGatePaths` goes with it: every file of the product the check
  reads (its script, configuration, allowlist), as files or folders (`ci`,
  `ci/**`). The owner sets both as any limit, at the switch or with
  `team-mode.mjs limits` and `{"pushGateCheck": "<command>", "pushGatePaths":
  ["<path>", ...]}`, by a code typed at a terminal ("What decides the
  limits"); `{"pushGateCheck": null, "pushGatePaths": null}` removes it. A team
  without one commits as before.
- **The pipeline's exact command.** Write the command the pipeline runs, with
  the tool version it pins and every option it passes: a scanner of another
  version can judge the same range differently. A local scanner one minor
  version behind a pipeline's passed a range the pipeline refused, because the
  newer version no longer loaded the repository's configuration file by
  itself and the pipeline's command named it. Keeping the declared command in
  step with the pipeline is the team's job; the kit runs only what is declared.
  The output's tail reaches the PM's session and the batch record: use the
  scanner's option that redacts what it finds.
- **The scanner's files are not a ticket's.** The check runs from the commits
  it judges, so a ticket that edits its script, configuration or allowlist
  could change what judges it. `before` refuses a ticket whose paths grant a
  path of `pushGatePaths`, and `commit` refuses planned commits that change
  one (a check the owner declared after "before" included). The scanner's
  files change through an owner-reviewed commit outside the batch.
- **What it sees.** `commit` builds the commits it is about to make, through an
  index of its own, over the branch as it stands: same paths, same messages,
  same parents, in no branch. It checks that they hold what `after` recorded,
  checks out the last one in a disposable work tree (no hook runs on that
  checkout), and runs the command there with `BASE` set to the batch's starting
  commit and `HEAD` to that last commit (`BASE` is empty when the product had
  no commit). The range `BASE..HEAD` is every commit of the batch, those a
  resumed `commit` already made included. Commits made outside the batch since
  the last push are not in that range, so this check does not scan them. The
  work tree is removed afterwards; the built commits are left to Git's garbage
  collection. HEAD, the index and the product's work tree do not move.
- **Its environment.** The command runs with `/bin/sh` and the PM's environment
  without any `GIT_*` variable, which could point Git at another repository or
  configuration, plus the team's declared verification environment ("The
  verification environment") and `BASE` and `HEAD`. `PATH` and the shell are
  trusted from the PM's environment, as for the verification commands.
- **A work tree left behind.** The work trees are named `rw-push-gate-*`,
  directly in the system's temporary folder; a work tree of that name anywhere
  else is not the kit's. A `commit` or `review-brief` killed mid-check leaves one registered,
  and `before` then refuses `PRODUCT_SHARED_METADATA` naming it and the
  `git worktree remove --force` command that clears it. The next check
  removes such work trees first, and no other; each check removes only the
  work tree it made when it ends.
- **A failure** (an exit other than 0, a time-out) refuses with
  `PUSH_GATE_FAILED`, the command's `exit`, `timedOut` and the last 2000
  characters of its output in `tail` (given once: the `reason` does not repeat
  it), and a `PUSH GATE FAILED` line in `pm-decisions.md`. Nothing is committed. The PM archives the batch with
  `abort`, which saves the tickets' work, and replans: the fix goes in a
  ticket of a later batch, or the owner decides an exception in the product's
  own scanner configuration. Run again, `commit` runs the check again.
- **A pass** is recorded in `commit.json` as `pushGate` (`command`, `base`,
  `head` of the built commits, `exit`, `outputDigest`; no output), beside
  `verification`, and the ledger line says so. The commits then made carry
  other ids (their time) but the same trees and, unless a `commit-msg` hook
  of the product rewrites them, the same messages: the check does not see
  what such a hook changes.
- **Before each review brief.** `review-brief` runs the same check, with the
  same refusals, before it writes anything: on the commits of `after`'s plan
  built over the batch's starting commit, which it checks hold what `after`
  recorded. A pass is recorded as `pushGate` in the brief record (the fields
  of `commit.json`'s). A failure refuses with `PUSH_GATE_FAILED` and the same
  fields, writes no brief and no review entry, and adds a `PUSH GATE FAILED`
  line to `pm-decisions.md` saying no brief was made; the PM acts as on a
  failure at `commit`. A refused precondition (no ledger line binds the
  limits, a frozen check the owner no longer confirms, planned commits that
  change a scanner file) also makes no brief. At `commit` and here, limits that no
  ledger line binds are recorded as an owner to-do. The run holds the lock on the
  product, as `commit`'s does: while another command of the team holds it, no
  brief is made, so the PM briefs one reviewer at a time. Every brief runs the
  check again; no earlier result stands in for it. `commit` still runs it, on what
  `resolve` kept, which can be another range than the one checked before the
  review. The check before a brief judges every planned commit, so a finding
  in one ticket stops the batch before any review: the kit no longer reaches
  the case where a review holds that ticket and the others are committed.
  The limits must be bound by a ledger line for any brief, of a team that
  declares no check too, as for `commit`.
- **Not skipped.** `commit` takes no option for it and passes no argument the
  PM gives. When no ledger line binds the limits, `commit` refuses, whether
  or not the batch froze a check. The check frozen in the batch's limits at
  "before" must still be the one the owner confirms, or `commit` refuses; one
  the owner declared after "before" runs too.
- **Not at "before".** The kit does not run the check on the base: the range a
  pipeline judges starts at the remote's tip, which the kit does not track,
  and `BASE` equal to `HEAD` is an empty range every scanner of a range passes.

## Delivery after settle

For the owner a batch ends when its commits are merged; `settle` ends only
the kit's part. The PM pushes, watches the pipeline and gets the merge request
through in attended work, as the Git rules and `merge_policy` in
`profiles/project.md` allow, and records each step on the archived batch:

```text
rw-batch.mjs deliver --instance <instance-root> --run <run id> --state <state> [--ref <branch or merge request>] [--note "<text>"] [--after <digest8|none>]
```

Each call appends one sealed line to `batches/<run id>/delivery.jsonl`
(`stage: batch-delivery`, `state`, `ref`, `note`, `commits`, `evidence`,
`recordedAt`) and a `DELIVERY` line to `pm-decisions.md`. The kit never
pushes, fetches or merges, and talks to no forge: it reads the
remote-tracking refs the PM's own `git fetch` left.

| State | What the kit checks |
|---|---|
| `pushed` | `--ref <remote>/<branch>` is a remote-tracking branch that holds every commit of the batch; `evidence` names the ref and its tip |
| `pipeline-passed`, `pipeline-failed` | nothing: the PM's statement, recorded as such (`evidence.verified: false`) |
| `merged` | a remote's default branch (the branch of that remote its `HEAD` names, or its `main`/`master` when the remote has no `HEAD` or its `HEAD` names no such branch), or the branch `--ref <remote>/<branch>` names (`origin/develop`), holds the batch: its commits (`ancestry`), each of its commits there or as the same patch among the commits the branch gained since the batch's base (`cherry`: a rebase merge, also when part of the batch was fast-forwarded), or its whole change as one commit among the branch's last 500 (`squash-patch-id`: a squash merge; a merge commit counts by its diff to its first parent). Patches compare by `git patch-id --verbatim`, whitespace included. A patch only finds the commit: one of the matched commits must also hold the batch's whole change in place, a `git merge-tree --merge-base` of the batch into it changing nothing, so the same edit in another section of a file whose lines repeat is not the batch. The merge runs in a temporary bare repository that borrows the product's objects and reads none of its config or attributes, so a merge driver of the product's own, which can keep one side, proves nothing either way. Git 2.40 or later; when Git cannot answer, the merge is not matched. `--ref` may name the merge request instead; a merge the kit cannot match is the PM's statement, with `--ref` and `--note` required |
| `abandoned` | nothing; `--note` says why the commits will not be delivered |

A verified line's `evidence` gives `method`, `remoteRef`, its `tip` and
`matched`: the batch's commits, or for a squash merge the commit that carries
them. A merge the kit cannot match (conflicts resolved in the merge request,
several batches squashed into one commit, or older than the scan) is recorded
with `evidence.verified: false` and the branches searched. `merged` and
`abandoned` are final: no line follows them. A batch that committed nothing
needs no delivery, and `deliver` refuses every state for it, `abandoned`
included. The PM records nothing: once that batch is settled, the next `before`
does not wait for it. A refused `deliver` prints `errors` on stderr and
exits 2.

`--after` names the last record the caller read: the first 8 characters of its
digest, or `none` for an empty log. `deliver` reads the log again and appends
under one lock, and refuses when another record is the last by then. With
`--after`, a push after a failed pipeline must hold another commit than the
push that failed, whatever name its branch has. `finish` always gives it. By
hand it may be left out.

**`before` waits for it.** The newest settled batch that committed (by
`openedAt`) must have a final state, or `before` refuses with
`PREVIOUS_BATCH_UNDELIVERED`, naming the batch, its last state and both
remedies. Whether a batch needs delivery is decided once, at settle: the
settlement's `delivery.remotes` lists the product's remotes then (with the
next step `settle` prints), and an empty list needs none. Removing or adding a
remote later changes nothing for a settled batch. A settlement made before the
kit recorded delivery has no `delivery` and blocks nothing.
There is no owner waiver; `abandoned` with a note is the way past a batch that
will not be merged, and its ledger line is the owner's to see.

## The status of a batch

```text
rw-batch.mjs status --instance <instance-root> [--run <run id>] [--json]
```

Read only. Prints, for the batch named or the latest (the batch still open
in the instance root, else the archived batch opened last), its run id and
four lines read
from its sealed records (`src/router-worker/batch-status.mjs`), the records'
seals and bindings checked as the kit's measures check them:

| Part | States | From |
|---|---|---|
| `tickets` | each ticket's outcome: `committed`, `held` (with the reason the commit or abort record gives), or the status `after` gave it (`passed`, `not-passed` with the worker's and verifier's status, `not-run`) | after, commit or abandoned |
| `tree` | `verified`, `not-verified` (with the reason, and the PM's exception or none), `nothing-committed`, `open` | commit; an abort after commits says nothing of the tree, so it reads `unknown` |
| `metering` | `metered`, `not-metered` (with its reason), `not-settled` | settlement |
| `delivery` | `committed` n `of` m tickets, `aborted` (with the commits made), `open`; then the last step of the batch's delivery (`pushed`, `pipeline-passed`, `pipeline-failed`, `merged`, `abandoned`, with its ref and time), or that none is recorded | commit or abandoned; `delivery.jsonl` |

A part whose record is missing, cannot be read or is not intact reads
`unknown` with that reason; the other parts still read. A `delivery.jsonl`
that cannot be read, or with a line that is not intact or not of this batch,
gives its step as unknown, never the last line that still reads. A sealed
record whose lists are not what the kit writes gives the parts read from the
batch's records as unknown; any other sealed record no kit could have written
ends the command with exit 1 and one line that says so, for that batch only. The records a close leaves in the instance
root do not make an archived batch open. `--json` prints the
data. A run id that is neither archived nor open, and an instance with no
batch at all, exit 1 with that said.
