# Before: what the PM writes and what the command does

## What the PM writes

```json
{
  "tickets": [
    { "id": "US-08", "title": "Retry failed tag-list loading",
      "goal": "Recover the list after a failed request",
      "acceptance": ["Failed loading shows Retry", "Retry reissues the request"],
      "paths": ["src/tag-list/**", "src/api/tags.ts"],
      "estimate": { "execTokens": 12000, "checkTokens": 6000, "reworkTokens": 6000, "outputTokens": 8000 }, "size": "S" }
  ],
  "verificationCommands": ["npm run test:tag-list"],
  "sensitivePaths": ["src/auth/**"]
}
```

| Field | Meaning |
|---|---|
| `id` | 1 to 40 letters, digits, dots, dashes, underscores or `#`, not starting with a dot or dash; unique in the batch, whatever the case. Write it in the profile's `ticket_id_form` (`TRK#12`, `#12`): the kit's ledger lines, patch names and commits then carry the same form as the PM's |
| `title`, `goal`, `acceptance` | `title`: one line of at most 120 characters, no space at either end. `goal` and each of the 1 to 100 `acceptance` items: one line of at most 4000 characters with no control character; an item is listed once |
| `paths` | What the ticket's worker may write: a file, or a folder grant ending in `/**`, each once, as a literal path (no other pattern, no `.` or `..`, no leading `/`, at most 512 characters). Never under `.git` or `.claude`. At most 100 paths over the whole batch |
| `expectedPaths` | The files the worker is expected to touch; by default the `paths` that are files. Required when a ticket grants only folders. Each a literal path inside the ticket's `paths`, in the same case, named once |
| `estimate` | Input-side tokens for execution, check and rework; their sum may not exceed the authorization per ticket. `outputTokens`, required: the PM's estimate of the output tokens of exec and check together, thinking included, the unit the engine's gate meters; a whole number above 0, kept out of the compiler's input-side estimate. "before" refuses a ticket whose `outputTokens` reaches the output allowance of its `size` (`TICKET_OUTPUT_OVER_ALLOWANCE`), and a batch whose summed `outputTokens` plus `guardianOutputShare` reaches the engine's stop line, 80% of the computed ceiling (`BATCH_OUTPUT_OVER_STOP_LINE`); it checks both before it takes the lock and again under it. The remedy is the first larger size whose allowance is above the estimate, when there is one, a split (by document section or by component, with `dependsOn` for order) or a later batch; a higher limit is the owner's decision through `team-mode.mjs limits`. The engine's gate judges the ceiling it is given |
| `size` | Required: `"S"`, `"M"` or `"L"`, which the PM gives with the output estimate. It picks the ticket's output allowance from `outputAllowanceBySize` in the team's limits. A ticket in a record written before sizes existed reads as `L` |
| `sensitivePaths` | Paths whose tickets Security always reviews ([ADR 0011](../../../../decisions/0011-router-worker-batch-review.md), decision 6). They are judged against `paths`, which is what bounds the worker, not against the plan: a ticket whose grant covers a sensitive path, or lies under one, is declared sensitive (`sensitivePath:<entry>`). An entry written as a bare folder (`src/auth`) guards everything under it. At least one entry |
| `riskFlags` (optional) | 1 to 10 plain names (`auth`, `payments`), each named once. Each declares the ticket sensitive (`riskFlag:<name>`). What a ticket declares is frozen in the record as its `declared` list. A declared-sensitive ticket that passed and changed something is flagged for Security on every changed path, even when no trigger matches, and is not committed without a passed Security verdict; one that changed nothing is not committed, so it is not flagged |
| `lessons` (optional) | 1 to 10 lesson ids of `agents/lessons.md` (`L07`), each named once: the lessons the PM applied when planning the ticket. "before" refuses an id the instance's index does not hold, naming it, and freezes the list in the ticket's entry of the record. Planning data only: it grants nothing and is not put in the briefs. `scripts/lessons-stats.sh` counts it as a citation once the kit committed the ticket (see `agents/coach.md`, Lessons Regime) |
| `readFirst` (optional) | 1 to 20 files of the product the exec worker reads before anything else, each once, as literal repository-relative paths (no pattern, no folder grant, no `..`). Reading is not writing: a file need not be in the ticket's `paths`, and the field grants no write. Only the exec brief carries it, with a note saying so; the check brief does not. A file the resumed patch of the ticket changes is named in the brief's `resumedPaths`, which the worker also reads first, and not a second time here. Frozen in the ticket's entry of the record when given; absent, the record, the compiler's input and the briefs are what they are without it. A ticket of a package may name outside the package's folder only a file its interfaces match (see "Packages of one repository"). The plan check `read-first-missing` hints at a file that does not exist (see "Plan checks") |
| `commitMessage` (optional) | The message of the ticket's commit, one line; by default `<id>: <title>` |
| `dependsOn` (optional) | Ids of tickets this one builds on: an earlier ticket of the batch, or a ticket of an archived batch. Frozen in the record (`[]` when absent); an escalated ticket blocks every ticket that depends on it, directly or through others (see "Review verdict, commit gate and escalation"). Inside the batch it is a delivery dependency: the kit commits a ticket only when every ticket of the batch it depends on, directly or through others, is committed, or passed and changed nothing (see "After", step 8, and "Resolve"). A dependency on a ticket of an archived batch is not checked at commit (see "Not covered") |
| `sharedPaths` (optional) | Exact files of the ticket's own `paths` (no folder grant) that one earlier ticket of the batch also claims: the owner, which this ticket lists in `dependsOn`. A ticket that drops a database column can then fix the seeder another ticket owns. Each file has one owner and this one follower: "before" refuses a file no other ticket claims, a third ticket on it (split the batch), an owner that runs later or is not in `dependsOn`, an owner that writes the file in another case, and a shared file either ticket moves or deletes; every other path stays disjoint. The kit sees only the final tree, so the file goes whole into the follower's commit, with the owner's edit in it; the owner's commit holds its other files. While the follower did not run, the file is the owner's. The file counts for both tickets' review triggers: an owner whose only change is the shared file is still reviewed, and its brief holds the file's diff, which carries the follower's edit too; the follower is flagged on the file for the owner's declared reasons (`riskFlags`, `setupCommands`, sensitive paths) as well as its own. When the follower does not pass, or a review or the file check holds it, its owner is held with it (`waitsOn` names the follower; the owner's edit cannot be split out of the file), and both are set aside; the file check judges the tree without an owner its follower holds. `after` records each shared file that changed as `shared: [{path, owner, follower}]`. Limit: the follower's patch holds the shared file with both edits and the owner's patch does not, so a held pair is replanned together; a replan of the owner alone loses its edit of the file. Frozen in the record when given |
| `moves` (optional) | Tracked files the worker renames: `[{ "from": "src/a.js", "to": "lib/a.js" }]`. Each gives the exec worker one exact command, `mkdir -p -- "<folder>" && git --literal-pathspecs mv -- "<from>" "<to>"`, where `<folder>` is the folder of `to` (Git does not create it, and an earlier `git rm` may have removed it); a `to` at the top of the product gives the `git mv` alone. An empty list declares nothing, as an absent one. Frozen in the record (`[]` when absent). See "Moves and deletions" |
| `deletes` (optional) | Tracked files the worker deletes: `["src/old.js"]`. Each gives the exec worker one exact command, `git --literal-pathspecs rm -q -- "<path>"`. An empty list declares nothing, as an absent one. Frozen in the record (`[]` when absent) |
| `setupCommands` (optional) | 1 to 10 distinct one-off commands (a project generator, a dependency addition), each printable ASCII on one line. Makes the ticket a setup ticket. See "Setup tickets" |
| `verificationCommands` (optional, per ticket) | 1 or more of the batch's `verificationCommands`, each once. The ticket's exec and check briefs list only these, so a ticket that changes a document need not run the product's test suite. Absent, the ticket runs the batch's whole list. The hook still accepts the batch's whole list from any worker, and the review's re-verification runs the whole list. Frozen in the ticket's entry of the record when given |
| `resume` (optional) | A patch in the team's folder that holds the work an earlier batch left for this ticket, as `left` prints it: `"left/<run id>/US-08.patch"`. "before" applies it to the product, so what it changes is the ticket's. See "Resuming left work" |
| `checkOnly` (optional) | `true`, beside `resume`, on a ticket whose resumed work passed its check in the archived batch the patch comes from: the engine runs its checker alone, with no exec call. `left` prints it for the tickets that qualify; "before" refuses it when a condition does not hold. Not for a ticket with `moves`, `deletes` or `setupCommands`. See "Check-only resume" |
| `continues` (optional) | The id of the earlier ticket whose work this one takes up under a new id, when it resumes no saved patch of it: a new attempt from nothing, or one part of a split. That ticket's earlier runs count as this one's (see "Earlier runs of a ticket"). Refused when it names the ticket itself or an id no archived batch holds. Frozen in the batch record and named in the ledger line. |
| `replan` (optional) | Required on a ticket that ran before and was not committed (see "Earlier runs of a ticket"), refused on any other: `{ "cause": "<why the earlier run was not committed>", "feasible": "<why the ticket can be done as it is now written>", "change": "<what is different this time>" }`, exactly these three, each one line of at most 200 characters with no space at either end. Frozen in the ticket's entry of the record, logged for the owner, and put in the ticket's exec and check briefs |
| `nextLifecycleNumber` (optional) | Default: the number on the "Next NNN to assign" line of `agents/lifecycle.md` when `before` runs, so a plan drafted earlier needs no edit after other entries were written. `before` refuses a batch that gives another number than that line holds, one that gives none when the ledger has no such line, and any batch when it has two. A number given without the line opens the batch; `reconcile-run.mjs` still needs the line back before it writes the entries |
| `runId`, `date` (optional) | Default: `rw-<commit>-L<nextLifecycleNumber>-<time>`, new at every `before`, and today |

The PM does not write a ceiling, a number of rounds, a wrapper name or a
budget per ticket. Those come from the team.

## What "before" does, in order

1. **The team**: two-root layout, live in Router/Worker mode, dispatch by the
   engine, the gate path off (`gatePath` false or absent in
   `profiles/team-mode.json`; anything else is refused with
   `GATE_PATH_REFUSED`, ADR 0010 decision 15), no interrupted mode switch, no batch already open, every archived
   batch that ran settled or marked as not metered, the newest one that
   committed merged or abandoned (see "Delivery after settle"), limits that are
   valid and are the ones the last ledger line binds (see "What decides the
   limits"), a valid review trigger list (see "Review triggers"), no batch in
   review, and every reviewer staffed: the roster names a wrapper for
   `security`, for `architect` and for `code` whose file declares that same
   name (owner decision of 2026-11-20). A team installed before the kit had
   the `code` reviewer gets it with `node kit/scripts/install-code-reviewer.mjs
   <instance-root>` ([upgrade.md](../../../upgrade.md)). No ticket of the batch is blocked by an escalation
   the owner has not acknowledged (see "Review verdict, commit gate and
   escalation"; refused with `TICKET_ESCALATED`).

   On a Mac, something must keep the host awake for the whole batch: a sleep
   mid-run ends the workers' calls and the Guardian's, and the batch is held
   whole. The CLI reads `pmset -g assertions` and needs a `caffeinate` that
   holds `PreventUserIdleSystemSleep` (`-i`) for ever, or for as long as the
   session: a process the command runs under, outside the command's own
   process group, that the `caffeinate` waits on (`-w`) or was started
   around. The system-wide flags are not read: `powerd` holds one while the
   display is on and the desktop app while it is busy. Not counted: a
   `caffeinate -t`; one that waits on some other process; one wrapped around
   the `before` command or waiting on the shell that runs it (`$$`), since it
   ends when `before` returns; `-s` alone, which holds on mains power only.
   The refusal names the command, `caffeinate -i -w $PPID &` in a Bash call
   of the PM session (`$PPID` is the session there, so the hold lasts as long
   as it does); a headless PM started as `caffeinate -i claude -p ...` passes
   too. With the lid closed on battery a Mac sleeps whatever is held: keep it
   open or on power. Other hosts are not checked.
2. **The tickets**: each is complete, and no two tickets claim the same file,
   except a file the later one lists in `sharedPaths` (see the field). A
   folder grant claims every file under it; for this question alone paths are
   compared without case, since on a case-insensitive file system `src/A.js`
   and `src/a.js` are one file. Each file a ticket moves or deletes is one
   plain path inside its `paths` (see "Moves and deletions"), compared with
   case, as `after` and the hook compare: a path that its grant covers only in
   another case is refused with the spelling to use. Every verification command of the batch is one
   of the commands the owner confirmed for the team (`allowedCommands` in its
   limits); this is checked right after the tickets, before the escalations and
   the product, and again under the lock.

   A draft refused for what the PM wrote gets every such problem in one answer:
   `errors` lists them, each naming its ticket, and its first entry is the one
   a refusal at the first problem would give. The form of each ticket is
   checked whole (a ticket that is not an object, is incomplete, or has a bad
   or repeated id reports only that); the checks across tickets run once no
   ticket has a problem of its own. The refusals the form check gave before
   the text limits moved to it come first, in ticket order; the text limits
   (title length, one-line texts, list sizes, entries named twice) follow, in
   ticket order. A text limit is now refused by the form check naming its
   ticket, no longer as `The batch cannot be frozen: ticket.title: …`. A check
   that reads a value runs only when that value passed its own check, and a
   ticket whose id is not valid is named by its position. With the form
   clean, the plan checks' refusal, an unconfirmed verification command and
   each ticket's package scope (its `readFirst` included) come in one answer,
   with any refusal found between them, each ticket over its output allowance
   among them; the product checks of each ticket under the lock (spelling,
   then moves and deletes) come together in another.
   A refusal of the team, the kit or the product stays one refusal, at once.
3. **The product repository**: on a branch that is not a default branch, no Git
   operation in progress, nothing uncommitted or untracked. Under the lock
   (step 4), a ticket's path, folder grant, expected path, move or delete that
   names a tracked file, or an existing file or folder, in another case than
   Git gives it, or, for a part Git does not track, the file system, is
   refused where the file system folds case (an exact name always wins), and
   the refusal gives the spelling to use and which of the two gave it: Git reports the work in its own spelling, and `after`
   would find it outside the ticket. Git-ignored files
   are not counted. The team's own files are never counted: the team lives
   outside the product.
4. **The lock** on the product repository is taken. The team and the product
   are then read again: with the lock held, no mode switch and no change of
   limits can run. Each ticket's `resume` patch is checked, and its earlier
   runs are counted (below): a ticket at the cap is escalated and refused with
   `TICKET_ATTEMPTS_EXHAUSTED`, one over the token bound with
   `TICKET_TOKENS_EXHAUSTED`, and a ticket that ran before needs a `replan`.
5. **The engine's arguments are built and frozen**:

   | Argument | Value |
   |---|---|
   | rounds | the number of tickets |
   | output ceiling | the output allowances of the tickets, each by its `size`, plus the Guardian's share |
   | failure policy | skip dependents (`skip-dependents`, see "A failed check skips its dependents") |
   | attempts per ticket | the team's limit (1 by default) |
   | authorization per ticket | the team's limit, the same for every ticket |
   | workers | the three wrappers the closed write boundary names |
   | baseline | the product's HEAD commit |
   | workers' rules (`workerRules`, `guardRules`) | each duty's rules files, once per batch (see "The workers' rules") |

   The engine's own validator judges them in a dry run with no dispatch, and
   the static launch preflight's digest is chained into them.

   Each ticket's exec and check brief may hold 20000 characters
   (`maxBriefChars`). `before` refuses the first ticket whose brief is longer:
   `The batch cannot be frozen: renderedBriefs.exec: Brief exceeds policy: the
   exec brief of ticket T-01 is 20133 characters and maxBriefChars is 20000`.
   Shorten the ticket's own text or split the ticket: no rule is left out of a
   brief to make it fit. A ticket that runs again renders more than its first
   run: `ranBefore` with the replan in both briefs, and `resumedPaths` in the
   exec brief when it resumes a patch. `plan-check` counts all of it on a draft
   ([packages-checks-and-gaps.md](packages-checks-and-gaps.md), "What
   `plan-check` reports").
6. **The isolation check** runs on the team and the product. Two findings are
   accepted by decision in a standing team: no sandbox around the workers'
   shell, and Git-ignored paths present. A caller cannot make it accept any
   other finding.
   **The base tree** is then verified, last of the checks as the slowest:
   each verification command of the batch runs as `after` runs it (same
   runner, from the product root, same timeout), one at a time. A command
   that exits other than 0 or times out refuses with
   `BASE_TREE_NOT_VERIFIED`, naming it, its exit code and the end of its
   output. When the command names, as an argument, a path that lies in a
   ticket's `paths` and does not exist in the product's work tree, the refusal
   names the path and the ticket, and the two ways out: the owner confirms a
   command that passes on the base tree, or the PM commits what the path names
   outside the batch first and briefs each reviewer on that commit with
   `outside-brief --reviewer <reviewer> --commit <sha>`; the reviewers its
   triggers call for read it. While that review is open, the refusal of `before`
   lists each reviewer's `outside-brief` with and without `--commit <sha>`. Name
   the same commit for each reviewer, since the review was started with it. A
   path the kit cannot look up is not named, nor is an argument that holds a
   space. The command still ran, and it still refuses. So does a command that passes but changes what Git reports in the
   work tree (bytes, or a mode, a type, a link's target), or the commit
   hooks: the refusal names the paths and leaves them, since `after` would
   find them in the way of its own run. On a clean start a pass is kept in
   the instance root's `rw-baseline.json` under the command and the
   product's HEAD; a later clean `before` at that HEAD does not run it
   again, and only the current HEAD's passes are kept. A batch started as is
   runs every command each time and keeps no pass. The lock is released and
   nothing else is written.
7. **The product is read once more**: what is there must be what step 3 found.
8. **The write boundary opens**, last: the exec worker may write the tickets'
   paths, the checker and the Guardian nothing. The exec worker and the checker
   may run the batch's verification commands, and the exec worker the Git
   commands of the tickets' moves and deletions; see "The workers' shell".
   Each ticket's `resume` patch is then applied to the work tree (see
   "Resuming left work").
9. **The batch record** `rw-batch.json` is written in the team's folder, last,
   and printed. The ledger lines of the batch (started as is, commits made
   outside the kit, runs again, resumes, review triggers) are appended just
   before it: a `before` that dies between leaves lines of a batch that never
   opened (no record, no archive under that run id), and the next `before`
   writes them again under its own run id. Its `args` are the arguments of `run-n-rounds`; the launch script
   `rw-batch-launch.js` is written beside it just before (see "Launch script"), and `launch: {script, digest}` names it. It
   also holds what "after" will need: the branch and commit, the paths that
   were already changed, each ticket's paths, the sensitive paths, the
   verification commands, the limits. It holds `outsideCommits`, the commits
   made outside the kit (below): `{since: {runId, commit}, commits: [id,
   ...], count}`, every id, oldest first, and how many there are, with a
   `reason` when the end of the newest batch could not be told and they were
   counted another way (below; its `commit` is null when the newest archive on
   the branch cannot be read), or `{since, commits: null, reason}` when they
   could not be listed (`since` is null when no batch was archived on the
   branch). Each ticket's entry holds
   `earlierRuns` (below): `{runs: [{runId, ticket, status}], count}`, the
   newest 20 runs, oldest batch first, and how many there are (`runs` is
   empty and `count` 0 when there are none), and its `replan` when it has one.
   The record lists the tickets that run again as `runsAgain: [{ticket, count,
   replan}]`, for the PM to relay to the owner; it is absent when there are none.
   It holds `readings: {context, dispatches, adoptions}`, taken under the lock: the
   context reading (`{sets: [{key, tokens, budget}]}`, or `{problem}` when
   none could be taken), the dispatch reading (`{coach: [{entry, tokens}],
   auditor: [{entry, tokens}]}` from the lifecycle log and its archives, or
   `{problem}`) and the adoption reading (`{items: [{id, finding, signal}]}`
   from `findings.json`, empty without it, or `{problem}`). None refuses the
   batch; the kit's signals read the first two and the effects of adoptions
   the third ([kit-signals.md](../../../kit-signals.md), "The context reading",
   "The dispatch reading" and "Effect of an adoption").
   It holds `planChecks`, each plan check's mode, whether it applied and its
   findings (see "Plan checks"), kept apart from the arguments and the briefs.

   With `--receipt`, `before` prints a receipt in the place of the record, and
   writes the same record. The receipt holds `runId`, the record's `digest`,
   `record` (the absolute path of `rw-batch.json`), `ceiling`, `startedAsIs`
   and `preexisting` when the batch started as is, `runsAgain` when present,
   `resumes: [{ticket, patch}]` when a ticket resumes a patch,
   `planHints` (each finding of a plan check in `hint` mode, one line each) when there is one,
   `reviewEstimate` (below), `triggerChanges` (the counts and the first 5 added and removed entries, with
   `more` naming how many more the record holds), `outsideCommits`, `smoke`
   (whether a passing live smoke is on record for the pinned kit and the
   installed Claude Code: [smoke.md](../smoke.md)), `scriptPath` (the absolute path of
   `rw-batch-launch.js`) and `next`. It holds no `args`: they stay in the record
   and in the launch script. A refusal prints the same with or without it.

**Reviewer call estimate** ([ADR 0011](../../../../decisions/0011-router-worker-batch-review.md),
decision 23). A reviewer call past `authorizationPerReviewerCall` is otherwise
found only at `settle`, after the work. `before` flags each ticket by its
granted `paths`, its `expectedPaths` and its declared reasons with the frozen
trigger list (`flagPaths`, as `after` does with the changed paths), and
estimates each flagged reviewer's call as a fixed part plus a part per flagged
ticket. The parts come from the team's own settled reviewer calls: every
archived `settlement.json` entry with metered `spentTokens`, paired with the
number of tickets in that attempt's verdict in `reviews.json` (an attempt the
judge refused holds no tickets, so its tokens are left out). Only the
reviewer's last 10 calls by `settledAt` are fitted (`RECENT_CALLS`). The part
per ticket is the least-squares slope of those calls when they span two ticket
counts or more, and never below the default. Two figures come from it, and
they differ in the fixed part. **The bound** is `estimate`. Its fixed part is
the least that puts each of those calls on or under the line, so it never falls
below a recent call. The bound alone is compared with the authorization: it
decides the refusal, the warning and how many flagged tickets fit. One heavy
call therefore lifts the bound until 10 later
calls push it out: 290000 tokens on one ticket sets the fixed part to 260000,
and the reviewer fits one flagged ticket per batch meanwhile. The remedy is
moving tickets, or the owner raising the authorization. **The typical figure**
is `typical`. It is the median of those calls that held as many tickets as the
batch flags, so among three or more calls of that size the heaviest one alone
does not set it, and calls of other sizes do not pull it. A single call of that size is the
figure itself. With no call of that size it is read off
the line, with the median of what each call spent less the part per ticket as
the fixed part, and never below the default part per ticket for each flagged
ticket; a single call of a size is then all the evidence there is, heavy or
not. The warning names it beside the bound. It is the estimate given for the lifecycle entry of
the call, from which `close` computes the variance. A batch record of an
earlier kit holds no typical figure, and its `estimate` is given. With history the line
can also lie under the default at ticket counts above those observed, as the
part per ticket is only held to the default. With no settled call the kit's
default applies to both figures: 60000 + 30000 per ticket, from a real instance's first
reviews (a first ticket 45000 to 110000 tokens, each further one 20000 to
30000). An estimate that reaches the authorization with two
flagged tickets or more refuses the batch, `REVIEW_OVER_AUTHORIZATION`, naming
the reviewer, the tickets, the estimate, its basis, the authorization and how
many flagged tickets fit: move the others to a later batch. One flagged ticket
is never refused, as no move splits it. No review is lowered or skipped to make
a batch fit; raising the authorization is the owner's decision. An estimate at
80% of the authorization or more opens with a line in `warnings`. The record
and the receipt hold `reviewEstimate: {authorization, reviewers: [{reviewer,
tickets, estimate, typical, fixed, perTicket, basis, observations}], warnings}`, the
reviewers with at least one flagged ticket. `plan-check` prints the same
estimate for a draft
([packages-checks-and-gaps.md](packages-checks-and-gaps.md), "What `plan-check`
reports"). It is checked before the lock and
again under it. Not counted: a changed file that neither the grants nor
`expectedPaths` name, an elective review the PM names later, and periodic and
outside reviews. The size of the brief would predict better, but it is built
from the changed files, which do not exist at `before`.

Any refusal after step 4 releases the lock, and closes the boundary if it was
opened. A patch already applied in step 8 is taken back out of the work tree.

**Commits made outside the kit** ([ADR 0011](../../../../decisions/0011-router-worker-batch-review.md),
amendment of 2026-11-26) are read with the lock held. The newest archived
batch on the same branch (by `openedAt`) ended at its last kit commit
(`commit.json`, or `commits.json` for a batch aborted part-way through
`commit`), or at its start commit when the kit committed nothing. When that end
is an ancestor of HEAD, every commit between them was made outside `commit`:
by hand, by a merge, or during the batch itself. Every id and their count are
frozen in the record: none is cut, since each one counts toward the periodic
review. When that end cannot be told (the newest batch record cannot be read,
the branch was rebuilt, or Git cannot tell the ancestry), they are the commits
of HEAD that no archived batch holds (none of its kit commits or start
commits), and `reason` says why. Once the record is written one ledger line
names them for the owner's spot review: `BATCH <run> COMMITS MADE OUTSIDE THE
KIT (owner spot review): <n> commit(s) on <branch> since batch <run> ended at
<commit> (<the first ten ids>, ...)`, with the reason in the place of `ended
at <commit>` when they were counted the other way. There is no line when there
are none. With no archived batch on the branch, the count starts at the commit
the team went live at (`reviewsFrom`), and the line says `since the team went
live`; a team with no such record has no count and no line.
When Git cannot list the commits (a command that failed or ran past a minute),
or the recorded start is damaged or shares no history with the branch, `before`
refuses with the reason: a batch opened without the count would move the point
the next count starts from. An archive whose
batch record cannot be read is placed by the times its other records carry
(`after.json`, `abandoned.json`, `commit.json`) and by the branch `commit.json`
names; with no time it counts as the newest, and with no branch as one on this
branch, since otherwise its own commits would be counted as made outside the
kit against an older batch. A batch aborted
before `after` is not archived, so the next batch names the same commits again.

**Earlier runs of a ticket** ([ADR 0010](../../../../decisions/0010-router-worker-second-mode.md),
amendments of 2026-11-26 and 2026-11-27). For each ticket, the archived
batches in which the engine ran it and the kit did not commit it. "It" is a
ticket of the same id (compared without case), the ticket it names in
`continues`, and the ticket whose saved patch it resumes: a `resume` at `left/<run id>/<ticket>.patch` or
`reviews/held/<run id>/<ticket>.patch`, or a copy elsewhere in the team folder
whose digest is that of a file under one of those folders (the same
recognition as a rejection's `resumedFrom`). The `continues` and `resume` that
the archives froze for the ticket's own id and for each ticket so reached,
since the kit last committed that id, are followed in turn, back to the first
filing: a ticket filed again under its id need not repeat the `continues` an
archived filing of it carried. The links are followed the other way too: a ticket that
took up the work of any ticket so reached counts, and so on through the whole
tree. Tickets that took up the same ticket in one batch are the halves of a
split: the other half, and what is reached only through it, is not reached, and
its runs are its own. A ticket filed again beside one that takes it up is a
half of that split too. A half filed in a later batch than the other is reached
and counts. A link counts in this direction only while the kit has committed
neither of its two tickets since it was filed. `continues` is for
work done again from nothing or split under a new id; `before` refuses one that
names the ticket itself or an id no archived batch holds. Tickets that
only share a file are not one piece of work: paths count for nothing (owner
rule of 2026-11-26). The engine ran a ticket when `after` recorded an outcome
for it (`passed` or `not-passed`; a ticket the engine never reached or skipped,
`not-run`, is not a run). The kit committed it when the archive's `commit.json` or
`commits.json` lists a commit for it. Runs before the latest archived batch
that committed the ticket do not count: committed work is done, and the id
filed again is new work. The same holds for a linked ticket: its runs before
the kit last committed it are closed with that commit. Each entry is `{runId, ticket, status}`: the archived
batch, the ticket's id there, and its status.

A ticket with at least one earlier run is replanned, not handed out again:
- **No `replan`**: refused with `BATCH_REFUSED`. The reason names the latest
  earlier run and where its evidence is: the archive's `after.json` (the
  ticket's status), the engine's return kept beside it as `return.json` (the
  worker's and the checker's reports), and the saved patch under `left/` or
  `reviews/held/` when there is one; and the three texts to write.
- **The `replan` of the latest earlier run, unchanged**: refused. The runs of
  another continuation of the same work are left out of this comparison. A `replan`
  on a ticket with no earlier run is refused too.
- **Opened**: once the record is written, one ledger line per such ticket names
  the runs and the replan for the owner's spot review, and is the report to
  the owner: `BATCH <run> RUNS <ticket> AGAIN (owner spot review): <n> earlier
  run(s) by the engine that the kit did not commit: ..., <run> as <ticket>
  (<status>). Replanned by the PM: cause: <cause>; feasible: <feasible>; change:
  <change>.` (the newest ten runs, after `...,` when there are more). The exec
  and check briefs carry `ranBefore: {runs, count, replan}` and a note that
  what failed before must not fail again; the brief of a ticket that never ran
  is unchanged.

**At most two retries** (decisions/0008: the initial run and two retries).
Every earlier run counts, whatever kept it from being committed (owner rule of
2026-11-27): a check that did not pass, a rejection, a batch held, or one
aborted after `after` closed it (a batch aborted before `after` is not
archived, and is no run).
A ticket with three earlier runs is refused with `TICKET_ATTEMPTS_EXHAUSTED`,
which names each run with its status and, for a run that passed, the findings
of its batch, and escalated: `{id: "ESC-<ticket>-exhausted-<latest run>", kind:
"attempts-exhausted", ticket, tickets, runIds, paths: [], at}` in
`reviews/escalations.jsonl` and an `ESCALATED` ledger line, where `<ticket>` is
the ticket's id in its latest run and `tickets` every id its runs were filed
under. Until the owner runs `team-mode.mjs acknowledge <id>` the ticket is
refused under each of those ids, and so is a ticket that depends on one of
them, a new id that resumes its saved patch, and a new id that names one of
them in `continues`, directly or through other tickets (`TICKET_ESCALATED`). A
link an id froze before the kit committed it is not followed. The escalation
is written when the spent ticket is next filed, not when its third run ends. The
escalation names no paths: a ticket that only shares a file goes on, unlike a
review escalation. Once it is acknowledged the ticket may be filed again, with
a `replan`, and its next run without a commit escalates it again under a new
id.
The cap is a constant of the kit, not a limit of `profiles/team-mode.json`;
the attempts inside one engine run (`attemptsPerTicket`) are another count.

**The token bound** (owner rule of 2026-12-27). The same earlier runs are summed
by the `spentTokens` their settlements hold for the ticket. A sum over twice the
`authorizationPerTicket` in force is refused with `TICKET_TOKENS_EXHAUSTED` and
escalated as the cap is, with the id `ESC-<ticket>-tokens-<latest run>`, the kind
`tokens-exhausted`, and the sum and the bound as `spentTokens` and
`boundTokens`. A run marked not metered counts for nothing and is named as such.
Reviewer calls are not in the sum. A ticket at both limits gets both
escalations at once. The factor of two is a constant of the kit.

Each archive's batch record is read once, its `after.json`, `commit.json` and
`commits.json` once each, with no Git call; each saved patch is hashed once when
the ticket or an archived one has a `resume`.

### Running with no owner present

A PM with no owner present runs a batch from a headless session started in the
team's root (`claude -p "<instructions>"`), which has the Workflow tool, the
team's hook and its wrappers:

- It does not end its turn while the engine runs: it waits for the workflow's
  completion notice.
- It leaves no background shell running when it finishes: `claude -p` waits
  for it to exit.
- It stops only processes it started. A `pkill` by name also ends the owner's
  own, `caffeinate` among them.
- On a Mac it is started with `caffeinate -i`, or the machine can sleep.
- The owner's user settings apply to it too (`docs/claude-integration.md`,
  "Your Own Claude Code Settings").

### Launch script

`rw-batch-launch.js` is the pinned engine (`.claude/workflows/run-n-rounds.js`
of the team, the bytes whose digest the run record holds as `engineDigest`)
with its one read of the runtime's arguments,
`(typeof args === 'string' ? JSON.parse(args) : args) || {}`, replaced by the
frozen `args` as a JSON literal. Nothing else changes: `meta` comes first, as
the Workflow tool requires of a script launched by path. `before` refuses,
and opens nothing, when the engine reads its arguments in other than exactly
one place, or changed while the batch was frozen.

The PM calls the Workflow tool with `{"scriptPath": "<instance>/rw-batch-launch.js"}`
and no `args`. It never reads or retypes the arguments: a real instance's
first day of batches printed 22 to 42 KB of them per launch, read once and
typed once. A launch with `args` as well would be ignored by the script.

`after` checks the script first-hand, before it claims the close: its digest
is the record's `launch.digest`, and taking the record's `args` out of it
gives back the bytes of `engineDigest`. A script that is missing or fails
either check is refused, and nothing changes (as for a return that is not the
batch's). `commit` and `abort` archive it as `launch.js`. A batch opened by an
earlier kit has no `launch` and is not checked.

If the runtime refuses `scriptPath`, the fallback is the earlier launch: run
`run-n-rounds` by name with the `args` of `rw-batch.json`, unchanged. The
launch digest and `after`'s checks of the return are the same; only the
retyping cost comes back.
