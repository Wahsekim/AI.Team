# After: what the command does with the engine's return

## After

`after RESULT.json` takes the engine's return.

With `--receipt`, as its last word, `after` writes the same record and prints
a receipt in its place: `runId`, `status`, `record` and `return` (the
absolute paths of `rw-batch-after.json` and `rw-batch-return.json`), `run`
(the engine's `haltReason`, each ticket's worker and check status, the
budget's `ceiling`, `loopSpent` and `tripped`, and `unmeasured` when the
engine's meter missed calls, the Guardian's `status`,
`verdict` and its count of findings), then the record's own fields. Whole:
`findings`, `next`, `holdAll`, `account`, `reviews`, `limits`, `setAside`,
`runCheck`, and the rest not named here. Cut: a ticket loses its `content`
and `entries`, its `changedPaths` become their count and its `review` the
reviewers it needs; a planned commit's `paths` become their count; `left`
beyond 5 paths becomes `{count, first, more}`; each run of a verification
command (the second run `again` and those of `rewrittenByFirstPass` too)
loses its `outputDigest`, and one that exited 0 in time gives `tailBytes` in
the place of `tail`, while one that failed or timed out keeps its `tail`.
Left out: `schemaVersion`, `stage`, `closedAt`, the record's digests, `hook`,
`checkRuns`, `checkExits`. The exit status is that of the record, and a
refusal is printed as without the flag. What a reviewer is given does not
change.

1. **Is it this batch's return?** The return is matched against the frozen
   arguments: run id, rounds, ceiling, attempts, the plan's tickets and workers
   in order, the Guardian's record, the lifecycle count. A return that does not
   match is refused and **nothing changes**: the lock stays held and the write
   boundary stays open. So is a launch script that is missing or not the
   pinned engine with the frozen `args` (see "Launch script").

   **Whose lock is it?** Then, before the close is claimed and before anything
   changes, `after` reads the lock on the product. The batch's own lock is
   released at step 7. A lock that is free (an earlier `after` of this batch
   that died had released it, or an operator removed it), or a command's lock of
   this team whose process is gone, is taken again as a command's lock for the
   length of this `after` (see "The lock of a command") and released at step 7;
   the record says so (`lockRetaken: true`). A lock held by another team, by a
   command of this team that still runs, or that cannot be read is a refusal
   that names why and says that nothing was changed: no claim, no work set
   aside, no command run, the write boundary as it was. The PM waits for the
   holder and runs `after` again, or archives the batch with `abort` if it
   cannot be closed.
2. **What the workers did.** The findings that need no command come first:
   the boundary, the branch, the hooks, the Guardian, the run judged in code
   (`RUN_FAULT`), the hook log
   (`HOOK_SAW_NO_WORKER`, `CHECK_RUNS_MISSING`) and the paths the workers
   changed outside every ticket (`WRITE_OUTSIDE_PATHS`). They describe the run,
   so they are judged on the tree the workers left, before anything below
   changes it. Then the kit checks the files of each ticket the engine passed
   that changed a path (one that changed nothing is not committed),
   with no command, so no confirmation is needed. Each of its `expectedPaths`
   is in the tree the commits leave (the batch's commit, less what a committed
   ticket deleted, plus what it wrote), or was deleted or moved away in the
   batch: a planned file that does not exist yet must be created. Each
   relative link (inline link, image, reference definition; code blocks and
   spans are skipped) in a Markdown file (`.md`, `.markdown`) it changed
   names a file or folder of that tree, a link that starts with `/` from the
   product root; an untracked or ignored file, a path no ticket commits and a
   path beyond a symbolic link are not in it. A link with a scheme, a
   protocol-relative one and an anchor alone are not checked. A Markdown file
   over 1 MiB is not read, and fails the ticket. A ticket that fails is not
   committed, so the check runs again on what is left until none fails. The
   verdict is kept in the claim before anything is set aside, and a resumed
   `after` takes it from there. A ticket that fails is `TICKET_FILES_FAILED`: it,
   and every ticket of the batch that depends on it directly or through
   others, does not pass from here on (`status: "not-passed"`, with
   `ticketFiles: "failed"` or `waitsOn`), as a failed verification would. The
   checker's runs (`CHECK_RUNS_MISSING`) are still counted against the
   tickets the engine passed. Once step 4 is done (its commands passed, or
   did not run), the check runs again on the files of the tickets still
   passed, as the tree now holds them: a command may have rewritten a file
   the check passed (review R02-02), or an `after` that died after its run of
   the commands left it so. A failure there is
   `TICKET_FILES_CHANGED_BY_COMMANDS` and holds every commit, since the
   commands judged a tree that held those files. That second verdict is not
   kept in the claim: the first one still decides what is set aside, and a
   resumed `after` runs the commands again and checks what they leave.
3. **The work of each ticket that did not pass is set aside.** When none of
   those findings holds every commit and at least one ticket passed, each
   ticket that did not pass, or was not run, and whose paths show as changed is
   saved as a binary patch at `left/<run id>/<ticket>.patch` in the team folder
   and taken out of the product tree, with the step `left` uses (see "Resuming
   left work"): nothing is removed before the patch is on disk, and a patch
   already at that place is never written over. A failed ticket's code stays in
   the tree while the engine runs the tickets that do not depend on it, and
   would otherwise fail the commands of the passed ones. The record lists each in
   `setAside`: `{ticket, state: "patch", patch, paths, resume, resumeProblem?}`,
   where `paths` are the paths taken out, which `left` counts as that ticket's
   once the PM has applied the patch back, and `resume` is the value a ticket
   of a later batch names to take the work back, or null with `resumeProblem`
   when `before` would refuse the patch as it stands; or `{ticket, state: "in-tree", paths, problem, patch?}` for a ticket
   that could not be set aside (a Git operation in progress, a patch with other
   bytes already there, a removal that failed), of which nothing was removed,
   or, after a removal that failed part-way, whose saved patch is the complete
   one. `next` names each patch and its `resume` value, and the ledger line
   names each ticket set aside with its patch. An `after` that takes over from
   one that died between two set-asides finds the patch the dead one saved for
   a ticket no longer in the tree and lists that ticket the same way, its
   `paths` read from the patch.
4. **The kit verifies the tree it would commit.** Only when every changed path
   in the tree is a path of a passed ticket (no path outside every ticket, no
   path changed before the batch, no ticket left in the tree by a failed
   set-aside, no nested repository) does `after` run the commands. It runs the
   union of the passed tickets' own `verificationCommands` (a ticket without
   its own list uses the batch's list), in the batch's order: a command every
   passed ticket left out is one the PM said they do not need. It runs them on
   the product as it stands, from the product root, under the lock the batch
   still holds or that `after` took again, as `review-brief` runs its commands: only those that are both
   frozen in the batch and still in the team's confirmed `allowedCommands`
   (`/bin/sh -c`, 15 minutes each, output truncated and digested). A command
   that failed or timed out is run once more, after the others: `after` cannot
   be run again once it closed the batch, so one flaky run must not hold it for
   good. The record keeps the run in `verification`: `{ran, failed, commands:
   [{command, exit, timedOut, overflowed?, groupLeft?, outputDigest, tail, again?}],
   dropped, changed, outside, outsideTracked}`, where `again` is the second run of that command (`{exit,
   timedOut, overflowed?, groupLeft?, outputDigest, tail}`) and `overflowed` is true when
   the output passed the runner's buffer limit (64 MiB), which also stops the
   command. `groupLeft` is true when the process group of a stopped command was
   still there two seconds after the kit killed it. `outside` lists the paths outside the planned commits whose state
   in Git (bytes, mode, type, absence) the commands changed, from before the
   first pass to after the last; `outsideTracked` the part a commit would
   carry in another state than the commands left it: a path of the batch's
   start commit they modified or deleted, or a path already changed that
   they changed. A file they created is in `outside` only (review R02-01). A command whose second run failed too, or no confirmed command
   left to run, is the finding `VERIFICATION_FAILED`: the kit cannot tell which ticket broke the tree, so
   it commits none. Then the hooks are judged again on the tree as the
   commands left it: a command that writes into the folder Git runs hooks from
   (`HOOKS_CHANGED`) or beside husky's stub folder (`HOOKS_WRITTEN`) holds every
   commit, as a worker's write does. When something else is in the tree,
   `after` runs no command: `verification` is `{ran: false, failed: false,
   commands: [], dropped: [], reason, paths}`, with the paths in the way, the
   finding `VERIFICATION_NOT_RUN` carries the same `reason` and `paths`, `next`
   says that the kit did not verify the tree it will commit and why, and the
   passed tickets are planned as before. A batch another finding holds, or one
   with no ticket passed, sets nothing aside and runs no command
   (`ran: false`, no `reason`). A batch an earlier kit opened is verified the
   same way, from the commands its record froze.
5. **What the batch changed**, read again after the commands ran, since they
   may write files (a generator, a formatter): every path the work tree holds
   now that was not already there when the batch opened. Each path belongs to
   the ticket whose `paths` cover it, or to none. What `after` pins is what the
   commands left, a path one of them wrote outside every ticket is added to
   `WRITE_OUTSIDE_PATHS`, and `commit` compares the tree with that.
6. **Findings**:

   | Finding | Meaning | Commits |
   |---|---|---|
   | `WRITE_OUTSIDE_PATHS` | paths changed that no ticket covers, through a worker's shell (judged at step 2) or written by the kit's run of the commands (step 5) | the paths are left uncommitted; the tickets are still committed |
   | `HOOK_SAW_NO_WORKER` | files changed and the hook logged no call of the batch's three workers since the batch opened (a call of another agent of the team does not count): the session did not load it, so the write limits were not enforced during the run, or the hook ran and could not append to its log. A resumed path that still holds what `before` applied is not such a change | all held |
   | `VERIFICATION_FAILED` | the kit's own run of the passed tickets' verification commands on the tree of the planned commits (step 4) had a command that failed or timed out, and again when run a second time (`commands`: each with the second run's `exit`, `timedOut`, `overflowed` when its output passed the buffer limit, and `groupLeft` when its process group outlived the kill), or no confirmed command left to run (`commands` empty, `dropped` the ones the passed tickets need). `next` names the commands, then `abort` and `left` | all held |
   | `VERIFICATION_CHANGED_TREE` | the kit's run of the commands passed, but changed what a commit would record of the planned commits (a formatter, a generator; a write outside every ticket, such as a report or a cache, decides nothing and is named by `WRITE_OUTSIDE_PATHS`), so the kit ran every command once more on the tree the first pass left, and that pass passed and changed `paths` again: no pass judged the bytes to be committed. The first pass is kept in `verification.rewrittenByFirstPass`. A pass after a rewrite runs once, never more. When the second pass leaves the tree as it was, it alone judges the tree and nothing is found; when it fails, `VERIFICATION_FAILED` holds every commit | not held; the committed tree is `not-verified` |
   | `VERIFICATION_WROTE_OUTSIDE` | the kit's run of the commands passed, but it changed a tracked path outside the planned commits (`tracked`, from `verification.outsideTracked`), or a second complete pass ran on a tree that held files the first created outside them (`created`). The pass may rest on what no commit carries, so it says nothing of the commits. `next` names the paths: put such a file in a ticket's paths, ignore a generated output in `.gitignore`, or make the commands leave the tree as they found it. What the commands wrote stays in the work tree | not held; the committed tree is `not-verified` |
   | `VERIFICATION_PASSED_ON_RETRY` | the kit's run of the commands passed, but `commands` passed only on their second run, in either complete pass. A retry can pass on a write Git does not show at the end (an ignored file, a file a command restored), so it does not show that the commit passes. `next` says to fix the command or its inputs, or to commit with `--not-verified` once the PM has run the commands on the commits | not held; the committed tree is `not-verified` |
   | `TICKET_FILES_CHANGED_BY_COMMANDS` | the second file check (step 2), on the tree the commands left, failed for a ticket still passed: `tickets` as in `TICKET_FILES_FAILED`. `next` says to replan them | all held |
   | `ENTRIES_NOT_READ` | Git refused to stage a changed path of a passed ticket (a repository with no commit where a file was, a path beyond a symbolic link, a line-ending rule), so the kit cannot pin what a commit would hold; `tickets` names them | all held |
   | `VERIFICATION_NOT_RUN` | the kit did not run the commands, since the tree held more than the planned commits after step 3 (`reason`, and `paths`: each path in the way, changed before the batch, outside every planned commit, or of a ticket that could not be set aside). `next` says the kit did not verify the tree it will commit, and why | not held; the committed tree is `not-verified` |
   | `WRITTEN_BESIDE_FAILED` | the kit did not run the commands, and a passed ticket ran after a ticket whose check failed, so it was written and checked beside that work (`tickets`: each with the failed tickets it ran `after`). `next` says to abort, save the work with `left`, and file the passed tickets again | all held |
   | `CHECK_RUNS_MISSING` | for a verification command of the batch, the hook logged fewer approved runs of it by the checker since the batch opened than there are passed tickets that verify with it (a ticket without its own `verificationCommands` verifies with the batch's whole list). Lists each such command with `needed` and `seen`. A run by the exec worker does not count. The log does not say which ticket's checker skipped its run, so no ticket is told apart. Not checked for a batch an earlier kit opened, whose hook did not log approved commands | all held |
   | `NESTED_REPOSITORY` | a worker created a Git repository inside the product; Git would commit a link to it, not its files | the folder is left uncommitted |
   | `PREEXISTING_PATH_CHANGED` | a path that was already changed when the batch started as is was changed again | not held; the path is never committed |
   | `TICKET_FILES_FAILED` | the kit's file check (step 2) failed for a ticket the engine passed: `tickets` lists each with `missing` (planned files the batch neither wrote nor deleted), `brokenLinks` (`{file, link}`) and, when any, `tooLarge` (Markdown files over 1 MiB, not read). `next` names them and the tickets that depend on them | those tickets, and the tickets that depend on them, are not committed; their work is set aside at step 3 |
   | `LEDGER_NOT_WRITTEN` | `pm-decisions.md` could not be appended | not held |
   | `HOOKS_CHANGED` | the folder Git runs commit hooks from was moved, or a file in it was added, removed or changed since the batch opened, judged before the kit's run of the commands and again after it. A commit by hand runs the hooks as the PM, so `next`, the refusal of `commit` and `abort` tell the PM to inspect that folder and remove every hook the batch added or changed before any commit by hand | all held |
   | `HOOKS_WRITTEN` | a path was changed where the hooks live or beside husky's stub folder, through a worker's shell, or by the kit's run of the commands (judged again after it) | all held |
   | `BOUNDARY_CHANGED` | the write-boundary file is not the one the batch opened | all held |
   | `PRODUCT_HEAD_MOVED`, `PRODUCT_BRANCH_CHANGED` | someone committed or changed branch during the batch | all held |
   | `GUARDIAN_NOT_CLEAN` | the Guardian did not answer, asked to halt and investigate, or found a runaway or a failed check at risk of being dropped; or the engine's own figures show a budget gate that did not behave (`budgetGate: inconsistent`): `tripped` does not match the final spend against 80% of the ceiling, or, for a standing batch, the engine's trace of its gate decisions (`budgetStatus.gateTrace`) is missing or malformed, shows a call dispatched at or above that line or one declined below it, or shows fewer or more dispatched exec and checker calls than the return reports. Only then do the engine's blockers name the Guardian (`guardian-unavailable` or `guardian-not-clean`) | all held |
   | `GUARDIAN_ATTENTION` | the Guardian found no such problem but did not call the run clean (`missedHaltRisk`, or `budgetGateCorrect: false` with consistent engine figures). The engine tells the Guardian of a batch that no observer watches the run by design, that the PM attests an owner stop or a hardware halt after it (`reconcile-run.mjs --monitoring`), and that the ceiling comes from the owner's limits, so neither the missing observer nor a ceiling far above the spend is a finding, and a Guardian that finds nothing wrong answers `clean`. Its findings are in the engine's return for the PM to read; one that starts with `budget-gate-unverified:resumed-run:` says the gate could not be verified because the run was resumed, and `settle` then judges the stop line from the transcripts. When the return holds `budgetStatus.unmeasured`, the finding carries its cause as `budgetGateUnverified` (`resumed-run` or `unknown`). With `budget-gate-unverified:unknown:` the meter missed calls for another reason; no blocker names the Guardian. A batch held by another finding is not put in review | not held |
   | `RUN_FAULT` | ADR 0010, amendment of 2026-12-10. The kit's own reading of the engine's return, by the engine's rules (`runFaultOf` in run-args.md, "Call accounting"), found a fault in the run, whatever the Guardian answered; `rule` names the first rule that failed: a ticket dispatched after a result at which the engine stops the loop (`dispatched-after-worker-error`, `-terminal-stop`, `-broken-checker`, `-failure-policy-halt`, `-repeated-failure`), a retry of an attempt the engine does not retry (`retry-not-retryable`), a `haltReason` the results do not explain (`halt-reason-not-the-halt`, `halt-reason-without-cause`, `count-complete-not-complete`), a halt that does not block the next run (`halt-not-acknowledged`), a fix-retest or recovery queue that is not the results the engine's rules send there (`fix-retest-queue-mismatch`, `recovery-queue-mismatch`), or a queue that is not empty and does not block the next run (`queue-not-blocking`); `results-unreadable` when the results are not a list of records. `next` names the rule. It holds beside the Guardian's own hold, which does not change. Every batch opened with `runFaultJudged` in its record carries `runCheck`: the code's `fault`, or null, beside the Guardian's `runawayDetected`, `droppedFixRetest` and `missedHaltRisk`, so that later batches show whether the two agree. A batch an earlier kit opened is not judged so | all held |
   | `LOCK_TAKEN_AGAIN` | a first `after` of the batch found the batch's lock gone (free, or a dead command's lock of this team) and took the lock again for its own length (`lockRetaken: true`). A resumed `after` that takes it again records `lockRetaken` with no finding, since the `after` that died may have released it | not held |
   | `BOUNDARY_NOT_RESTORED`, `LOCK_RELEASE_FAILED`, `LOCK_NOT_HELD_BY_THIS_BATCH` | the batch could not be closed completely. `LOCK_NOT_HELD_BY_THIS_BATCH`: the lock `after` held (the batch's, or the one it took again) changed hands while it ran, so it is not released | not held |

7. **The write boundary closes and the lock is released**, whatever the
   findings: a lock must not outlive its batch. Only the lock `after` holds is
   released: the batch's, or the one it took again. When a ticket is flagged for a
   reviewer the boundary goes to the review state instead of closed (see
   "Review state and brief").
8. **The commit plan**: one commit for each ticket that passed and changed
   something, of that ticket's own paths. A ticket that did not pass, or was not
   run because the batch halted or the engine skipped it, is not in the plan. A
   ticket passed when the engine's record says it is done and nothing else in
   that record says otherwise (a failed verification, a pending fix or
   recovery). A ticket whose dependency in the batch failed its check never
   runs: it is `not-run` with `skippedBecauseOf`, the failed tickets, and `next`
   says to file it again in a later batch. It ran in no batch, so it needs no
   `replan` (see "A failed check skips its dependents").
9. **The record** `rw-batch-after.json` and one line in `pm-decisions.md`.
   `status` is `clean` when there is no finding, the engine reports no
   blocker and no ticket is flagged for a reviewer, otherwise `review`. Every
   ticket to commit is flagged for `code`, so `review`, exit 2, is the normal
   result of a batch that commits. `next` says what the PM must do when something
   is left or held. `limits` lists each limit that stopped work, for the owner
   (see "What decides the limits"): the engine halted on its output ceiling
   (`outputAllowanceBySize.S`, `.M` or `.L`, observed as the output of the ticket
   that used most of the allowance of its size, or `outputAllowanceBySize` when no size is known; when the engine did not measure every call, `observed` and
   `proposal` are `null` and `note` says why); a ticket whose clean execution failed its check on the last
   attempt allowed (`attemptsPerTicket`, with the tickets; without a proposal
   when the hook's log shows that a verification command of the ticket never
   ended in the batch, whatever the checker's report says, which can be wrong
   about that command; see "What decides the limits"); a worker's shell
   command the hook refused during the batch (`allowedCommands`, observed as the
   command's text, at most 20). Empty when none applies.

The close is claimed before anything is changed, and the claim names the
process that made it (`pid`). Since `after` runs the verification commands, it
can run for as long as the product's checks take: a second `after` on the same
batch is refused while the claim's process is alive, however old the claim.
The refusal names `abort` as the way out when that process is not an `after`
of this batch any more (the system gave its id to another program). An
`after` whose process is gone is taken up by the next call, which
recognises the boundary it already closed (the batch's own three workers, no
write path), takes the lock again if the dead one had released it, and runs the
commands again. A
claim that names no process, written by an earlier kit, is taken to be running
while it is under a minute old; one with no readable time, or one from the
future, counts as dead.

"All held" means the kit commits nothing of that batch: what ran is not what
was frozen, or the tree fails its verification and no ticket can be told
apart, and the PM or the owner judges it by hand. Such a batch is not put
in review. Each ticket still keeps the reviewers it needs (`tickets[].review`).
`next` names `abort`, which archives the batch and takes each ticket flagged for
review out of the work tree as a patch (see "Abort"), then runs `left`, which
does the same for every other ticket's work (see "Resuming left work"): only what
belongs to no ticket may then be committed by hand. When a batch that is not
held leaves paths behind, `next` names `left` too, to run once the batch is
committed or archived.

### A failed check skips its dependents

ADR 0010, amendment of 2026-12-03. A batch's arguments freeze the failure
policy `skip-dependents` and, on each ticket that has them, its `dependsOn`
inside the batch. When a ticket's checker returns a failed verdict on a clean
execution (the worker's report is valid, it wrote no PM-only surface, and no
landing step is pending), the engine does not stop: every later ticket with a
`dependsOn` path to it, directly or through others, is closed without a
dispatch (`workerStatus: "skipped"`, `attempts: 0`, `skippedBecauseOf`: the
failed tickets), and the other tickets run. A blocked or no-progress worker
counts as such a failure only when its checker returned that verdict.

Every other case halts at once, as before: a worker error, a report that is
missing or invalid (side effects unknown), a write to a PM-only surface, a
missing or budget-blocked check, a blocked or no-progress worker whose check
passed, a terminal stop, and the output ceiling. Two halts belong to this
policy: a checker's pass rejected for its grounding (a broken checker), and
two consecutive dispatched tickets whose checks failed with the same failing
commands, or the same summary when none is named. The per-ticket attempts and
the ceiling are unchanged. The Guardian is told that one isolated failed check
is not a runaway, and an identical failure repeated still is.

`accountRun` accepts a skipped record only under this policy, with no call,
and only when every ticket it names failed its check earlier in the run and
the frozen `dependsOn` lead to it (`SKIP_NOT_A_DEPENDENT` otherwise). `after`
records it as `not-run` with `skippedBecauseOf`; nothing of it is committed,
and since it never ran it is no run of the ticket: filed again in a later batch it needs no `replan`. `after` still verifies the
passed tickets alone, on a tree from which the failed tickets' work is set
aside, so a passed ticket that only passed beside a failed one's code is
caught there. When that run cannot happen (`VERIFICATION_NOT_RUN`, such as a
failed ticket's work that could not be set aside), each passed ticket that ran
after a failed one gets `WRITTEN_BESIDE_FAILED` and every commit is held. The
run settlement reports a skipped ticket in `skippedTickets`, not as
dispatched. Arguments frozen without a standing batch keep
`halt-on-failure` and carry no `dependsOn`.

### One verdict per acceptance clause

`ticket.acceptance` stays a list of strings. Each plan item carries
`acceptanceCount`, the number of its items, and the checker's report, in both
dispatch modes, adds `clauses`: one entry per item, `{ "clause": <1-based
position in ticket.acceptance>, "verdict": "pass" | "fail" | "unproven",
"evidence": "<one line: a command run, or file:line>" }`, with `unproven` when
the checker could not prove the item either way. The rule is one function,
`clauseVerdict` in `src/router-worker/clauses.mjs`, mirrored in the engine:
the list must hold exactly one entry per item, each index once, each verdict
one of the three and each evidence a non-empty single line of at most 300
characters. Evidence is checked for presence only, never against
`commandsRun`. A list that is not well formed rejects the report, a failing
one too: the engine reads it as a grounding failure (a broken checker under
`skip-dependents`), the main-session gate as `check-report-invalid`, and
neither retries it. `pass: true` with any clause not `pass` is rejected the
same way.

A `fail` clause fails the check, retried as before. No `fail` and at least one
`unproven` gives `verificationStatus: "unproven"` in the engine and the status
`check-unproven` in a main-session run. It is not retried, not passed and not
committed: the engine keeps it out of the fix-retest queue and in the recovery
queue, skips its dependents and runs the independent tickets as after a failed
check, and does not count it toward a repeated failure. Settlement journals it
as `blocked` with the outcome key `check-<k>-unproven`, which authorizes no
repair. `after` sets its work aside as for any ticket that did not pass and
adds a next step per unproven clause, naming the ticket, the clause number and
text and the checker's evidence: replan the clause so that it can be proved.
There is no override.

A code-shipping item of a standing batch that has no `acceptanceCount` was
frozen by an older kit (a plan that is not a standing batch may leave it out,
`docs/engine.md`): the engine's validator refuses it, and the main-session gate
refuses to dispatch it, with a message to finish the launch with that kit or
to abandon it and open it again. The gate still reads such a launch's
dispatch log as before, and an archived batch whose reports have no `clauses`
reads as before in `after`, the measures, the signals and `status`.

### The chained commands

```text
node kit/scripts/rw-batch.mjs close RESULT.json --instance . --observer "<who>" --coverage <attended|partial|unknown>
     [--q3 "<event>" ...] [--q4 "<event>" ...] [--notes "<text>"] [--session <session-dir>] [--pass-amber] [--past <step>:<digest8> ...]
```

`close` runs `after`, `attest`, `reconcile-run.mjs` and one `review-brief` for
each reviewer `after` names. Each is the command you would type, with its own
checks and refusals. `--observer`, `--coverage`, `--q3`, `--q4` and `--notes`
are the words of your attestation, as `attest` takes them. Once it is on
record the summary shows the recorded one, and other words end `close` with
exit 1 and the refusal of `reconcile-run.mjs`: record a dated correction, then
give `close` the words on record. Write the correction as free text: a second
line that starts with `- Monitoring attestation <run id>:` ends every later
`close` with exit 1. An attestation made by hand with an interval of its own,
whose message block is missing, ends `close` at `reconcile`: run the command it
prints, which gives no attestation file and writes what is missing. Run `close` in the background: it takes as long as the
verification commands of `after` and of each brief, and an external review.

It ends with one summary and the prompts to dispatch, each printed as
`review-brief` prints it. A brief the external reviewer answered has its
verdict there instead, and the kit wrote its lifecycle entry; the summary
names one it could not write. The entry of each internal reviewer call stays yours to open;
the summary gives its `--review` value and the estimate `before` recorded for it.

**Run it again** after any stop, failure or kill. It reads the records before
each step and runs only what they do not show as done. A prompt made by an
earlier run is printed with the time it was made: dispatch it only if you have
not.

| It stops at | What you do |
|---|---|
| `after`: `finding`, `limit` (a proposed limit the owner has not declined), `stuck` (a ticket's work still in the tree) | read the record, then the printed line with `--past`. A proposal the owner declined does not stop `close`: its line names the limit, the value and the to-do with the answer |
| `after`: `all-held` | the same; `close` then attests, reconciles and ends. Then `abort`, `settle` |
| `brief-R`: `verification-failed` | deal with the cause and brief again by hand, or go on with the brief as it stands with `--past`. After a verdict that accepts the report no other brief of R is made; after a refused report or a no-answer `close` makes the next one. If no later brief of the batch ran every command well, `resolve` refuses when the tree holds only what would be committed and no ticket is held: then only `abort` is left |
| `brief-R`: `refused`, `not-obtained` (an external answer) | `close` again; when the summary says the lifecycle entry was not written, run the command it gives first |
| `brief-R` fails: the brief file is gone or is not the one sealed | no prompt is printed, and the summary names each other prompt that waits. Record the attempt with `review --no-answer`, then `close` again makes the next brief. When a command had failed at the lost brief, `review-brief` makes it again and spends no attempt |

**`--session`** is optional and takes the folder `finish` takes. It is read only
while `after` stops with a `GUARDIAN_ATTENTION` whose `budgetGateUnverified` is
`resumed-run`. `close` then runs `measure-spawn.mjs`, matches the agents as
`settle` does, and shows one line: the output of the whole run, the stop line,
whether it was reached, and how many calls started after that. The Guardian's
call is not counted, since it consults no gate. When the output of an agent is
not known whole, as for one that was cut or refused, the figures are lower
bounds and the line names the agent. The figures are evidence: they pass no
stop and make none, and the `--past` value stays the same. A value printed
before there were figures still passes the stop, and the summary then shows the
figures beside it. Each reading is one sealed line in
`reviews/gate-evidence.jsonl` (`stage: "gate-evidence"`, `runId`, `afterDigest`,
`finding`, `gate`, `at`). A later `close` with `--session` reads the transcripts
again and shows nothing from that file; a reading equal to one on record is not
written twice. When the session cannot be read or is not that of the
run, the line gives the reason, nothing is recorded and the stop is as without
the flag.

At the end it exits 2 for each verdict that needs you, with
`before resolve, decide on review-R` and the reason:

| Reason | What you do |
|---|---|
| `high-finding` | contest it once with `review --object`, or accept it: `resolve` then holds the ticket |
| `amber` | nothing to contest and nothing held: the ticket is committed. Decide what to do with the concern. With `--pass-amber`, only a ticket with a rule not checked or with no text of its concern on record |
| `objected` | your one objection is made: get the second answer and judge it, with `--accept <id>` for each finding kept or unanswered that you accept; any other goes to the owner. `resolve` refuses until then |
| `not-obtained` | nothing to contest: `resolve` holds the review's tickets |
| `verification-failed` | the brief was made with a failed command, as above. `resolve` refuses, with only `abort` left, when the tree holds only what would be committed and no ticket is held |

`--past` names the step and the first 8 characters of the digest of the record
that holds the stop. A `stuck` stop of a record that also proposes a limit has a
value of its own: once the owner declined the limit, the line printed for `limit`
stops at `stuck`, and the summary prints the line for that stop. Another digest
is refused, and `--past` never passes a refusal. A value that `close` or `finish`
passed earlier in the same run and that names no stop now is ignored by that
command, and the summary says so. It passes no other stop. Each stop passed is one
line (`runId`, `chain`, `past`, `why`, `at`) in `reviews/passed-stops.jsonl`. A
stop passed with an earlier kit has no line there, so its old value is still
refused. Give it once per stop: the line the summary prints keeps those you gave
before while they are needed. A ticket that did not pass is no stop when its work was set aside.
The summary prints the run's blockers: act on the cause of a halt. When
`after` was done earlier, its line says that a stop was passed, counts the
`next` lines not shown and names the record that holds them.

| Exit | Meaning |
|---|---|
| 0 | the planned end |
| 1 | wrong arguments, nothing ran; another attestation is on record, or `reconcile-run.mjs` refused; or a fault that is no refusal, which standard error says |
| 2 | a stop, a refusal, or a verdict that needs you |
| other | the code of the step that failed; 128 and the signal's number after a signal |

The summary holds at most 40 lines and 6,000 characters, prompts not counted.
A longer one is cut, and its last line says how many lines are left out and
names `SUMMARY.txt` in the folder of the logs, which holds all of them. The
lines to run next are kept. When they are over the bound themselves, the last
line says that they are in that file too.
A refusal is on standard error in the step's own words. The whole output of
each step is in `.rw-chain/<run id>/<n>/`, which Git ignores: each `close` that
runs a step takes the next number, so none writes over the logs of another. The
`.command` file of a step holds its command line in full.
Those files are logs: no command reads them, except `ATTESTATION.json`, which
`attest` writes there for `reconcile-run.mjs`. You can delete the folder.

`review-brief` names no run. For an archived batch whose reviews cannot be
read, `close` refuses to run it, and names the batch the root holds.

```text
node kit/scripts/rw-batch.mjs finish --run <run id> --instance . --session <session-dir>
     [--review <reviewer>=<agent id> ...] [--not-verified "<reason>"] [--pass-amber] [--past <step>:<digest8> ...]
     [--pushed <remote>/<branch>] [--pipeline passed|failed] [--merged [<ref>] [--note "<text>"]]
```

`finish` runs `review` for each reviewer you name, then `resolve`, `commit`,
`measure-spawn.mjs` and `settle`. `<agent id>` is what the Agent tool returned
for the reviewer, and `<session-dir>` the folder `measure-spawn.mjs` takes. It
judges every review you name before it stops, so one stop shows each verdict
that needs you. It commits with no turn of yours in between when no verdict
holds or contests anything: each reviewer passed every ticket, with no `AMBER`
(or one that `--pass-amber` passes),
and every verification command passed. That includes a ticket that passed with
a rule `not-checked`: the summary names the rule beside the ticket. `resolve`
can run the verification commands again: allow for their time, or run it in the
background.

**`--pass-amber`**, on `finish` and `close`, is for a count-directed run: an
`AMBER` is no stop, also beside a HIGH the second answer withdrew or lowered.
An `AMBER` ticket still stops when a rule is `not-checked` or its verdict holds
no text of the concern, and the summary says which. Every other stop stays. Each
concern the flag passed is one sealed line (`stage: "amber-concern"`, `runId`,
`reviewer`, `ticket`, `finding`, `outcome: "passed"`, `at`) in
`reviews/amber-concerns.jsonl`, written before `resolve` and once per batch,
reviewer and ticket. `finding` holds the LOW concerns of the ticket when the
reviewer gave no finding text. An `AMBER` beside a HIGH is recorded once you
passed the HIGH with `--past`, unless it has a rule not checked or no text. An `AMBER` whose own stop you passed so is not
recorded. The end of the summary, `settle`'s `upkeep.next` and the
dashboard name the open ones until you decide:

```sh
node kit/scripts/rw-batch.mjs amber-decide --instance . --list
node kit/scripts/rw-batch.mjs amber-decide --instance . --run <run id> --reviewer R --ticket <id> --outcome <acted|declined> --reason "<why>"
```

The decision is another line on the same concern, with `reason`; the latest
counts. The ledger gets `AMBER CONCERN <run id> <ticket> (R) <OUTCOME>: <reason>`.
A concern the record does not hold is refused (`AMBER_DECISION_REFUSED`).

**The lifecycle entry of an internal reviewer.** Once the verdict is on record,
also when it stops `finish`, `finish` closes the open entry whose `- Review:`
line names the call. An accepted report gives `completed` and progress `yes`, a
refused one `failed` and `no`. `Tokens:` is the `harness_eq` that
`measure-spawn.mjs` reads from the agent's record, the figure `settle` counts.
The usage of a later second answer is in the settlement only. A closed entry is
left as it is, and `finish` opens none. It leaves the entry open, and the line of
`review-R` gives the reason and the `lifecycle-entry.mjs close` command, when:

- the agent has not finished, or the runtime does not say that it did;
- the record is not the one the verdict was judged from, was not written under
  the wrapper of the reviewer, no longer begins as it did when it was judged,
  or also holds an earlier attempt;
- `measure-spawn.mjs` does not end within two minutes;
- more than one open entry names the call;
- the entry or the ledger cannot be written.

The verdict stands and `finish` goes on. The same `--review` given again tries
the entry again. After a refused verdict it does not: `finish` then refuses to
start, because the next brief is not made. Run the printed command instead.

It runs no step of `close`: when one is not done, it names it and runs nothing.
Run it again as you run `close`: what the records show as done is skipped, one
commit is made per ticket and one settlement per batch. Its logs, its bound and
its exits are those of `close`. Exit 2 is a stop or a refusal; 1 is wrong
arguments, a fault, or `measure-spawn.mjs` that found no transcript.

| It stops at | What you do |
|---|---|
| `review-R`: `no-verdict` | dispatch the brief and give the agent's id with `--review`, or `review --no-answer`, then `close` |
| `review-R`: `refused` | `close` makes the next brief; give the new agent's id |
| `review-R`: `not-obtained` | `--past`: `resolve` then holds the review's tickets |
| `review-R`: `high-finding`, `amber` | read the finding. Contest a HIGH once with `review --object`, or go on with `--past`. An `AMBER` beside a HIGH the second answer withdrew or lowered stops again, with a digest of its own |
| `review-R`: `objected` | get the second answer and judge it with `review`, with `--accept <id>` for each finding kept or unanswered that you accept, then `finish` |
| `review-R`: `verification-failed` | `--past` lets `resolve` judge it: it refuses as said above |
| `resolve`: `held` | read the record, then `--past`: `commit` commits what is left |
| `resolve`: `none-left` | every commit is held. The stop names each held ticket with the reason, and the id of its open escalation. Read the record, then `--past`: `finish` runs `abort`, which saves the work each ticket left, then measures and settles. It runs no `commit` and no verification command |
| `measure`: `unfinished` | an agent that can be the batch's own has not finished: wait and run `finish` again, or `--past` when it ended without a result or belongs to other work. An agent shown with `refused by a usage limit, no work done` ended without a result. When the summary cannot show every agent, the line with `--past` is only in the file it names, below the whole list. The same holds for the line that goes on after a failure, a signal or a fault. When that run read no such agent, the line leaves the `--past` out |
| `settle`: `review`, `limit` (a proposed limit the owner has not declined) | read the settlement, then `--past`. A proposed limit is the owner's to decide, from the to-do `settle` recorded. Once the owner declined it, `limit` no longer stops `finish`: the line of `settle` names the limit, the value and the to-do with the answer |
| `pipeline`: `pipeline-failed` | fix the cause, push, `git fetch`, then `finish` with `--pushed`. When the pipeline passed on a second run of the same push, `--pipeline passed`. To give the batch up, `deliver --state abandoned --note` by hand |

A stop ends with your answer to it, never because a later step is done: a batch
settled early, or delivered, still stops. Right before `resolve`, `finish` reads
every verdict again, so it also stops at a reviewer briefed while it ran, and
goes on when a verdict that was missing has come and needs nothing from you.
A verdict recorded after that read makes `resolve` refuse, with exit 2: run the
printed line, which reads it.

`--past` is given once per stop, and the summary prints the line that holds
them all, those you gave before included while they are needed. Each is
compared with its record before anything runs, and nothing runs when one names
another stop, unless `finish` passed it earlier in the run, as said above. The line given at `none-left` can be run again after a failure or a
kill. `finish` then ends the `abort` that did not finish, makes no second
archive, and runs `left` when an `abort` ended before it had saved the work. It
settles only once that work is out of the product work tree. The meter leaves no record: its stop is compared by the ids of
the agents once it has run, and `settle` waits. An unfinished agent of another
workflow of the session does not count when every agent of that workflow has a
type and none has one of the engine's, or when every agent of it that has a
start time started before the batch was opened, as those of an earlier batch
did. The summary says how many were left out. When not exactly one workflow can
be told to be the batch's, every agent counts. A stop with no `--past` above
cannot be passed. An agent that has not finished, or that gave no answer, stops
`finish`. One the runtime says nothing of is a warning that names its id, and
`finish` settles. The
[joined line](joined-commands.md#joined-commands) for the steps by hand stops at
both.

When `commit` refuses a tree the kit did not verify, the summary gives the same
line with `--not-verified "<reason>"`. No printed line repeats a reason you
gave: it is in the `.command` file of `commit`. A reason given with
`--not-verified` must fit what `resolve` left: when it held a ticket, say what
you ran on the commits that are left. No record tells that a reason was written
before the hold, so `finish` does not check this. `review`, `resolve` and
`commit` name no run: `finish` refuses them for an archived batch.

When the path of the instance is long and you run `finish` from another folder,
the summary gives one `cd` line, and its other lines are run in the instance.

At the end it names what is yours: the reviewer calls whose lifecycle entry is
missing or open, the paths `left` deals with, the upkeep the settlement asks
for, and the push with the `finish --pushed` line that records it. A ticket escalated
to the owner is named there and where `resolve` holds it. When `commit` could
not write its ledger line, or left a review place undisposed, the first line
says `DONE with a warning of commit`, with exit 0. The dispatch of a reviewer,
an objection, `abort` of a batch with a ticket still to commit, the push and the
merge stay turns of yours.

**The delivery.** `finish` never pushes, waits for a pipeline or merges. Once
you have done it, say so, and `finish` records it with
[`deliver`](settle-and-commit.md#delivery-after-settle), which checks it:

| Argument | When you give it |
|---|---|
| `--pushed <remote>/<branch>` | after your push and `git fetch` |
| `--pipeline passed`, `--pipeline failed` | when you saw the result |
| `--merged [<ref>]` | after the merge and `git fetch`. `<ref>` and `--note` are those of `deliver --state merged` |

Give them one run at a time, or together when all have happened. The end of
each run prints the next line. What is on record is skipped, so the same line
twice records nothing new. While an earlier step stops, nothing is recorded,
and the printed line keeps the arguments. A pipeline result with no push on
record is not recorded, with exit 0, and the summary says so.

After a failed pipeline every `finish` stops with exit 2, whatever it is given,
until a new push or a pass is recorded. A push is new when the branch you name
holds another commit than the push on record. The same commit under another
name, or a branch moved back to it, is not new. When Git cannot resolve the
branch, `finish` refuses with exit 2: run `git fetch`. `--pipeline failed` after
a recorded pass ends with exit 1, and the summary prints the `deliver` line that
records the failure.

A branch name Git does not accept is a usage error, exit 1, and nothing runs.
When another command records a delivery step while `finish` runs, its own
`deliver` refuses with exit 2. Run the same `finish` again: it skips what is on
record.
