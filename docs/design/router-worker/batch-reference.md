# A batch in a standing Router/Worker team: reference

The detail behind the PM's runbook, [batch.md](batch.md): what each command
checks and records, the rules of moves, resume, reviews and limits, and what
the kit does not cover. The runbook sends you to a section here by its title.
[ADR 0010](../../../decisions/0010-router-worker-second-mode.md), decisions 8 to 12;
[ADR 0011](../../../decisions/0011-router-worker-batch-review.md) for the review.

## What the PM writes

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
  "sensitivePaths": ["src/auth/**"]
}
```

| Field | Meaning |
|---|---|
| `id` | 1 to 40 letters, digits, dots, dashes, underscores or `#`, not starting with a dot or dash; unique in the batch, whatever the case. Write it in the profile's `ticket_id_form` (`TRK#12`, `#12`): the kit's ledger lines, patch names and commits then carry the same form as the PM's |
| `title`, `goal`, `acceptance` | `title`: one line of at most 120 characters, no space at either end. `goal` and each of the 1 to 100 `acceptance` items: one line of at most 4000 characters with no control character; an item is listed once |
| `paths` | What the ticket's worker may write: a file, or a folder grant ending in `/**`, each once, as a literal path (no other pattern, no `.` or `..`, no leading `/`, at most 512 characters). Never under `.git` or `.claude`. At most 100 paths over the whole batch |
| `expectedPaths` | The files the worker is expected to touch; by default the `paths` that are files. Required when a ticket grants only folders. Each a literal path inside the ticket's `paths`, in the same case, named once |
| `estimate` | Input-side tokens for execution, check and rework; their sum may not exceed the authorization per ticket. `outputTokens`, required: the PM's estimate of the output tokens of exec and check together, thinking included, the unit the engine's gate meters; a whole number above 0, kept out of the compiler's input-side estimate. "before" refuses a ticket whose `outputTokens` reaches `outputAllowancePerTicket` (`TICKET_OUTPUT_OVER_ALLOWANCE`), and a batch whose summed `outputTokens` plus `guardianOutputShare` reaches the engine's stop line, 80% of the computed ceiling (`BATCH_OUTPUT_OVER_STOP_LINE`); it checks both before it takes the lock and again under it. The remedy is a split (by document section or by component, with `dependsOn` for order) or a later batch; a higher limit is the owner's decision through `team-mode.mjs limits`. The ceiling formula and the engine's gate are unchanged |
| `methods` | Required: for each duty that has an entry in `config/router-worker/catalog.json`, the id of one of its methods or `"none"`. A ticket without it, or with an id the catalog does not hold for that duty, is refused, and the refusal lists the valid values. "before" renders a chosen method into that duty's frozen brief (`Selected method: <id> (<digest>)`, under the 20000-character cap of a brief) and freezes its receipt in the ticket's record entry; `"none"` is frozen as is. `settle` writes `methods selected: <n> of <m> tickets` in its record and ledger line |
| `sensitivePaths` | Paths whose tickets Security always reviews ([ADR 0011](../../../decisions/0011-router-worker-batch-review.md), decision 6). They are judged against `paths`, which is what bounds the worker, not against the plan: a ticket whose grant covers a sensitive path, or lies under one, is declared sensitive (`sensitivePath:<entry>`). An entry written as a bare folder (`src/auth`) guards everything under it. At least one entry |
| `riskFlags` (optional) | 1 to 10 plain names (`auth`, `payments`), each named once. Each declares the ticket sensitive (`riskFlag:<name>`). What a ticket declares is frozen in the record as its `declared` list. A declared-sensitive ticket that passed and changed something is flagged for Security on every changed path, even when no trigger matches, and is not committed without a passed Security verdict; one that changed nothing is not committed, so it is not flagged |
| `lessons` (optional) | 1 to 10 lesson ids of `agents/lessons.md` (`L07`), each named once: the lessons the PM applied when planning the ticket. "before" refuses an id the instance's index does not hold, naming it, and freezes the list in the ticket's entry of the record. Planning data only: it grants nothing and is not put in the briefs. `scripts/lessons-stats.sh` counts it as a citation once the kit committed the ticket (see `agents/coach.md`, Lessons Regime) |
| `readFirst` (optional) | 1 to 20 files of the product the exec worker reads before anything else, each once, as literal repository-relative paths (no pattern, no folder grant, no `..`). Reading is not writing: a file need not be in the ticket's `paths`, and the field grants no write. Only the exec brief carries it, with a note saying so; the check brief does not. Frozen in the ticket's entry of the record when given; absent, the record, the compiler's input and the briefs are what they are without it. A ticket of a package may name outside the package's folder only a file its interfaces match (see "Packages of one repository"). The plan check `read-first-missing` hints at a file that does not exist (see "Plan checks") |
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
   <instance-root>` ([upgrade.md](../../upgrade.md)). No ticket of the batch is blocked by an escalation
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
   `TICKET_ATTEMPTS_EXHAUSTED`, and a ticket that ran before needs a `replan`.
5. **The engine's arguments are built and frozen**:

   | Argument | Value |
   |---|---|
   | rounds | the number of tickets |
   | output ceiling | N times the output allowance per ticket, plus the Guardian's share |
   | failure policy | skip dependents (`skip-dependents`, see "A failed check skips its dependents") |
   | attempts per ticket | the team's limit (1 by default) |
   | authorization per ticket | the team's limit, the same for every ticket |
   | workers | the three wrappers the closed write boundary names |
   | baseline | the product's HEAD commit |
   | workers' rules (`workerRules`, `guardRules`) | each duty's rules files, once per batch (see "The workers' rules") |

   The engine's own validator judges them in a dry run with no dispatch, and
   the static launch preflight's digest is chained into them.
6. **The isolation check** runs on the team and the product. Two findings are
   accepted by decision in a standing team: no sandbox around the workers'
   shell, and Git-ignored paths present. A caller cannot make it accept any
   other finding.
   **The base tree** is then verified, last of the checks as the slowest:
   each verification command of the batch runs as `after` runs it (same
   runner, from the product root, same timeout), one at a time. A command
   that exits other than 0 or times out refuses with
   `BASE_TREE_NOT_VERIFIED`, naming it, its exit code and the end of its
   output. So does a command that passes but changes what Git reports in the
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
   the third ([kit-signals.md](../../kit-signals.md), "The context reading",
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
   installed Claude Code: [smoke.md](smoke.md)), `scriptPath` (the absolute path of
   `rw-batch-launch.js`) and `next`. It holds no `args`: they stay in the record
   and in the launch script. A refusal prints the same with or without it.

**Reviewer call estimate** ([ADR 0011](../../../decisions/0011-router-worker-batch-review.md),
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
counts or more, and never below the default; the fixed part is the least that
puts each of those calls on or under the line, so the estimate never falls
below a recent call. One heavy call therefore lifts the line until 10 later
calls push it out: 290000 tokens on one ticket sets the fixed part to 260000,
and the reviewer fits one flagged ticket per batch meanwhile. The remedy is
moving tickets, or the owner raising the authorization. With history the line
can also lie under the default at ticket counts above those observed, as the
part per ticket is only held to the default. With no settled call the kit's
default applies: 60000 + 30000 per ticket, from a real instance's first
reviews (a first ticket 45000 to 110000 tokens, each further one 20000 to
30000). An estimate that reaches the authorization with two
flagged tickets or more refuses the batch, `REVIEW_OVER_AUTHORIZATION`, naming
the reviewer, the tickets, the estimate, its basis, the authorization and how
many flagged tickets fit: move the others to a later batch. One flagged ticket
is never refused, as no move splits it. No review is lowered or skipped to make
a batch fit; raising the authorization is the owner's decision. An estimate at
80% of the authorization or more opens with a line in `warnings`. The record
and the receipt hold `reviewEstimate: {authorization, reviewers: [{reviewer,
tickets, estimate, fixed, perTicket, basis, observations}], warnings}`, the
reviewers with at least one flagged ticket. It is checked before the lock and
again under it. Not counted: a changed file that neither the grants nor
`expectedPaths` name, an elective review the PM names later, and periodic and
outside reviews. The size of the brief would predict better, but it is built
from the changed files, which do not exist at `before`.

Any refusal after step 4 releases the lock, and closes the boundary if it was
opened. A patch already applied in step 8 is taken back out of the work tree.

**Commits made outside the kit** ([ADR 0011](../../../decisions/0011-router-worker-batch-review.md),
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
are none. With no archived batch on the branch the record says so, and there
is no line.
When an earlier batch is archived on the branch and the commits cannot be told,
the record gives the reason and one line says it, for the owner's spot review:
`BATCH <run> COMMITS MADE OUTSIDE THE KIT CANNOT BE TOLD (owner spot review): on
<branch> since batch <run>: <reason>`. The reasons are: the end is not an
ancestor of HEAD (the branch was rebuilt by hand); Git could not tell whether
it is, or could not list the commits (a commit the repository does not hold, a
command that failed or ran past a minute), with Git's own error; the batch
record of the newest archive on the branch cannot be read. An archive whose
batch record cannot be read is placed by the times its other records carry
(`after.json`, `abandoned.json`, `commit.json`) and by the branch `commit.json`
names; with no time it counts as the newest, and with no branch as one on this
branch, since otherwise its own commits would be counted as made outside the
kit against an older batch. Nothing is refused on any of this. A batch aborted
before `after` is not archived, so the next batch names the same commits again.

**Earlier runs of a ticket** ([ADR 0010](../../../decisions/0010-router-worker-second-mode.md),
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
archived filing of it carried. A ticket that continues the same earlier ticket (the other
half of a split) is not reached, and its runs are its own. `continues` is for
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
- **The `replan` of the latest earlier run, unchanged**: refused. A `replan`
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
refused under each of those ids, and so is a ticket that depends on one of them
(`TICKET_ESCALATED`); a new id that continues it or resumes its saved patch is
refused with the same escalation (`TICKET_ATTEMPTS_EXHAUSTED`). The escalation
is written when the spent ticket is next filed, not when its third run ends. The
escalation names no paths: a ticket that only shares a file goes on, unlike a
review escalation. Once it is acknowledged the ticket may be filed again, with
a `replan`, and its next run without a commit escalates it again under a new
id.
The cap is a constant of the kit, not a limit of `profiles/team-mode.json`;
the attempts inside one engine run (`attemptsPerTicket`) are another count.
Each archive's batch record is read once, its `after.json`, `commit.json` and
`commits.json` once each, with no Git call; the digest of saved patches is read
only for a `resume` outside `left/` and `reviews/held/`.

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

## After

`after RESULT.json` takes the engine's return.

With `--receipt`, as its last word, `after` writes the same record and prints
a receipt in its place: `runId`, `status`, `record` and `return` (the
absolute paths of `rw-batch-after.json` and `rw-batch-return.json`), `run`
(the engine's `haltReason`, each ticket's worker and check status, the
budget's `ceiling`, `loopSpent` and `tripped`, the Guardian's `status`,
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
   [{command, exit, timedOut, overflowed?, outputDigest, tail, again?}],
   dropped, changed, outside, outsideTracked}`, where `again` is the second run of that command (`{exit,
   timedOut, overflowed?, outputDigest, tail}`) and `overflowed` is true when
   the output passed the runner's buffer limit (64 MiB), which also stops the
   command. `outside` lists the paths outside the planned commits whose state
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
   | `VERIFICATION_FAILED` | the kit's own run of the passed tickets' verification commands on the tree of the planned commits (step 4) had a command that failed or timed out, and again when run a second time (`commands`: each with the second run's `exit`, `timedOut`, and `overflowed` when its output passed the buffer limit), or no confirmed command left to run (`commands` empty, `dropped` the ones the passed tickets need). `next` names the commands, then `abort` and `left` | all held |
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
   | `GUARDIAN_ATTENTION` | the Guardian found no such problem but did not call the run clean (`missedHaltRisk`, or `budgetGateCorrect: false` with consistent engine figures). The engine tells the Guardian of a batch that no observer watches the run by design, that the PM attests an owner stop or a hardware halt after it (`reconcile-run.mjs --monitoring`), and that the ceiling comes from the owner's limits, so neither the missing observer nor a ceiling far above the spend is a finding, and a Guardian that finds nothing wrong answers `clean`. Its findings are in the engine's return for the PM to read; no blocker names the Guardian. A batch held by another finding is not put in review | not held |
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
   (`outputAllowancePerTicket`, observed as the output metered per ticket
   dispatched); a ticket whose clean execution failed its check on the last
   attempt allowed (`attemptsPerTicket`, with the tickets); a worker's shell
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
review out of the work tree as a patch (see "Abort"), then `left`, which does
the same for every other ticket's work (see "Resuming left work"): only what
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

## Setup tickets

[ADR 0010](../../../decisions/0010-router-worker-second-mode.md), amendment
of 2026-12-01. A ticket with `setupCommands` runs commands that are not among
the commands the owner confirmed for the team.

- **Confirmation.** The owner runs, at an interactive terminal,
  `node kit/scripts/team-mode.mjs setup SETUP.json --instance <instance-root>`,
  with `SETUP.json` = `{"commands": [...]}`, every setup command of the
  batch. It prints the proposal and asks for its code, as `limits` does;
  anywhere else it changes nothing (exit 2). The ledger gets `SETUP COMMANDS
  CONFIRMED: ...; proposal <digest> was confirmed by its code, typed at an
  interactive terminal; commands <digest>.`
- **One batch.** `before` looks for the latest confirmation of exactly the
  batch's setup commands (as a set) with no later `BATCH <run> RUNS SETUP
  COMMANDS ...` line naming its proposal. Without one it refuses
  `SETUP_NOT_CONFIRMED` and names the owner's command. With one it writes that
  line among its ledger lines, which uses the confirmation up, even when the
  batch is later aborted.
- **Record.** Each setup ticket's entry keeps `setupCommands`; the record
  keeps `setup: {proposal, commandsDigest, tickets}`.
- **Running.** The ticket's exec brief lists `setupCommands` and their `runAs`
  form; no other ticket's brief and no checker's brief names them. The hook
  approves them for the batch's exec workers, every ticket's, and refuses them
  to the checkers and the Guardian: its approved commands carry no ticket, so
  the brief alone keeps them to the setup ticket. Each setup command belongs
  to one ticket of the batch.
- **Verification and review.** The ticket runs the verification commands like
  any ticket. It is declared sensitive (`setup` in `declared`), so Security
  reviews every path it changed, less the team's `generated` files, and it is
  not committed without a passed Security verdict.

## The workers' shell

Nobody answers a permission prompt in a batch the owner does not attend
([ADR 0010](../../../decisions/0010-router-worker-second-mode.md), amendment of
2026-11-18). The team's limits hold the list of commands a worker may run,
`allowedCommands`: proposed from the required gates of `profiles/stack.md`,
shown in the switch proposal and confirmed by the owner with it, changed later
with `team-mode.mjs limits` and the same confirmation.

While a batch is open, the hook that bounds the workers' writes also judges
their shell:

| Call | Decision |
|---|---|
| exec worker or checker, `cd "<product root>" && <command>` with a command of the batch | approved: no permission prompt |
| exec worker, the same with a Git command of the batch's declared `moves` or `deletes` (see "Moves and deletions") | approved; the checker and the Guardian are refused it |
| exec worker, the same with a setup command of a ticket of the batch (see "Setup tickets") | approved; the checker and the Guardian are refused it |
| the same with the product root unquoted, when its path needs no quotes | approved |
| the same command alone, when the shell is at the product root | approved |
| any other text: an argument added, two commands joined, a pipe, another folder, a command of the team's list that is not this batch's | refused, and the refusal names the commands that run |
| exec worker or checker, the kit's search in one of the forms above (`node "<kit>/scripts/rw-search.mjs" grep ...`, `files ...` or `diff ...`, see [write-boundary.md](write-boundary.md), "The search") | approved; never counted as a run of a verification command |
| a confirmed command or the search asked to run outside the sandbox | refused |
| the Guardian, any command | refused |
| any worker when no batch is open | refused |
| any subagent when the boundary file is missing or was changed | refused |
| the PM's session; a governance role while the boundary file is intact | not judged |

The text must be the confirmed command exactly; only spaces and line breaks
around it are ignored. A worker reads files with its file tools; it has no
`ls`, `cat`, `grep`, `find` or `git` in a batch, apart from the exact Git commands of the
batch's declared moves and deletions, and searches with the kit's search, whose
three lines its brief gives (`search`). Each brief of a standing batch says so,
and gives the path rule: a team-relative path (`agents/...`, `docs/...`) is
read in the team root when it exists there, otherwise under `kit/`, and the
ticket's paths are relative to the product root. A command a ticket needs and the list lacks is
the owner's to add, before the batch.

The hook logs every call in `.claude/rw-write-boundary.log.jsonl` of the team
folder. The checker's approved call carries the verification command it
matched, as the batch froze it (without the `cd`); the exec worker's approved
call carries none, since its moves and deletions name product paths; a refused
call carries its own text, redacted (see "Not covered"). `after` counts the
checker's approved runs of each command (`CHECK_RUNS_MISSING`) and records
them as `checkRuns` with `attribution: "batch"`: the log does not say which
ticket a run was for, so two runs for one ticket satisfy a count of two, and
the count proves no single ticket's check. `before` marks
the batch record (`hookLogsCommands`) so that `after` counts them only for a
batch whose hook logs them. The checker's brief of a standing batch therefore
tells it to run every verification command it lists, each exactly as given, and
to omit none: a command a ticket does not need is left out by the PM, through
the ticket's own `verificationCommands`, not by the checker. The exec worker is
not told to run them all, and its runs are not counted.

The command-exit hook ([write-boundary.md](write-boundary.md), "The
command-exit hook") appends the exit code of each of the workers' shell calls
to the same log. `after` pairs each approved checker run with its exit by the
call's id and records them as `checkExits` (per verification command of the
batch, `command` and `runs`: the checker's
approved runs of it in the order of the log, each with `agentId`, the agent
that ran it as the hook was told, and `exit`; either is `null` where none was
recorded). It is written only beside `checkRuns`. `before` marks the batch
record (`hookLogsExits`); for a batch an earlier kit opened every exit is
`null`. A `null` means **not recorded**, never a pass or a failure. Nothing is
held or refused on `checkExits`: no finding comes of it, and
`CHECK_RUNS_MISSING` counts the approved runs as before.

`after` also counts the approved searches of the batch's workers, as
`hook.searches` (`duty`, `agentId`, `count`). The field is absent, which means
**not recorded**, for a batch without the mark `hookLogsSearches` or a log with
no worker call. `settle` gives each exec and check entry of `calls` its own
`searches`: a count, or `null` where it was not recorded.

### The workers' rules

Nothing checks that a worker reads the files its wrapper names, so the rules
do not depend on that reading: `before` freezes them into the engine's
arguments, once per batch. They are each duty's role file and the files that
role defers to (`DUTY_RULES` in `src/router-worker/worker-rules.mjs`). Under
the lock it reads each file in the team root when it is a regular file there,
otherwise under `kit/` (the rule the briefs give, and the one `stage` and the
review brief use):

| File | Given to |
|---|---|
| `agents/worker-exec.md` | every exec prompt |
| `agents/worker-check.md` | every check prompt |
| `agents/router-worker-contract.md` | every exec and check prompt, and the Guardian's |
| `agents/_shared/meta-rules.md` | every exec and check prompt, and the Guardian's |
| `agents/_shared/verify-discipline.md` | every exec and check prompt (the exec worker runs the verification commands too) |
| `agents/worker-guard.md` | the Guardian's prompt |
| `agents/chaos.md` | the Guardian's prompt |

`agents/_shared/verify-discipline.md` is instantiated by bootstrap; `kit/`
holds only its seed (`.template.md`), which is not a stand-in.

The rest of a wrapper's reading list is not delivered: `charter.md`,
`profiles/project.md`, `profiles/stack.md` and the `agents/lessons.md` index
(the kit's seeds of the four hold 23 KB before a team fills them in), and for
the Guardian `agents/_shared/verify-discipline.md` too, since it runs no
verification command. Each section says so in its first sentences: these files
are not delivered with the batch, that sentence takes precedence over the
wrapper's reading list for them, and what binds the ticket is the brief and
the section. A worker reads one of them only when the two do not answer a
question. `agents/_shared/browser-access.md` is not carried either, and no
section names it: where a UI team's wrapper tells a worker to read it, that
instruction stands.

The arguments carry `workerRules: { exec, check }` and `guardRules`, each one
section rendered by `rulesSection`: a begin line, the sentences on precedence
and on the files not delivered, each file whole under
`Rules file: <path> (<digest>), <n> bytes:`, and an end line. The engine
appends the duty's section to each worker prompt (a retry's too) and each
verifier prompt of a standing batch, after the brief; the section says the
brief and its limits take precedence where a file differs.
In the Guardian's prompt the section comes before the questions, and says the
questions and the output format take precedence: `chaos.md` asks for things a
standing batch's questions do not (a finding for a vacuous ceiling, a numbered
report). A run that is not a standing batch gets no section.

Each frozen brief holds no rules text, only the line `Your rules files follow
this brief, between a begin line and an end line, and bind you.` The
20000-character cap bounds the brief as before.

Sizes. Each file is at most 16384 bytes. The engine requires `workerRules`
and `guardRules` with `standingBatch` and refuses them without; a worker
section is at most 66726 characters and the Guardian's 66760, every file at
its bound (`WORKER_RULES_MAX` and `GUARD_RULES_MAX`, which a test ties to the
engine's constants). The arguments, which the freeze reads as bounded JSON and
the launch script embeds, may hold 1048576 bytes; a board past that refuses
`before` with `ARGS_TOO_LARGE`, naming the bytes of the briefs and of the
rules. With every rules file at its bound the rules take 200 KB of the
arguments, and a board of 90 fixture tickets (8.7 KB of briefs each) still
freezes. On a real instance (role files about 0.6 KB, contract 0.5 KB,
meta-rules 5.2 KB, verify discipline 6.5 KB, chaos 8.5 KB) the rules take
about 44 KB of the arguments, once, and about 14 KB of each exec and check
prompt.

`before` refuses with one of two codes, naming the path, and opens nothing:

- `WORKER_RULES_MISSING`: no file of the team's or the kit's own is at the
  path. The file is found in neither place; or the path in the team root is a
  link or a folder (it would let the kit's copy stand in unnoticed); or the
  file is reached through a linked folder (a file outside the team would be
  frozen as the team's).
- `WORKER_RULES_INVALID`: the file is there and its text cannot be frozen. It
  is empty, not UTF-8 text or over 16384 bytes; or one of its lines begins,
  after any indent, with `=== Rules files of the ` or `Rules file: `, as the
  section's own marker lines do (a worker could take what follows for the end
  of its rules). The message names the line.

An exec or check worker of a batch holds Bash, and the runtime gives such a
worker no Grep and no Glob. For a team live in Router/Worker mode,
`scripts/validate-team.sh --mode deployment` gives one warning
(`worker-rules-tools`) per rules file of the team's own that those two duties
read and that sends a worker to one of them, with the line numbers; a mention
that says the tool is missing is left alone. The files only the guard reads
are not looked at: the guard holds Grep and Glob. The brief names the search
line whatever the rules say.

The compiler also refuses a standing input without the seven files and an
offline one with them. The batch record holds `workerRules`: for each file its
path as read, its digest and its size in bytes; `rw-smoke.mjs verify` walks
each section of the frozen arguments by these sizes and digests.

Conventions a worker must follow belong where a section or a brief carries
them, because `profiles/stack.md` is not delivered to workers. A team without
`profiles/packages.json` puts them in `agents/worker-exec.md` and
`agents/worker-check.md`, its own files: they reach every prompt of that duty
whole. A packaged ticket also carries its package's conventions (see "Packages
of one repository").

### Moves and deletions

With its file tools a worker can write a file but not rename or delete one
([ADR 0010](../../../decisions/0010-router-worker-second-mode.md), amendment of
2026-11-24). A ticket that needs it declares the files in `moves` and
`deletes`, and "before" checks them:

- each `from`, `to` and deleted path is one plain file path: no folder grant,
  no `.` or `..` part, none of `` " $ ` \ ! * ? [ ] { } : ``, no control,
  bidirectional or zero-width character, written in composed Unicode (NFC),
  not under `.git` or `.claude`; it lies inside the ticket's `paths`, compared
  with case as `after` compares, and is spelled as Git spells what it tracks
  and, for what Git does not track, as the file system does; no path is named twice in the ticket's moves and
  deletes (compared without case);
- each `from` and each deleted path is a file tracked at the product's HEAD;
  a `from` is not a symbolic link, at HEAD or in the work tree, since a later
  path could reach through a moved link out of the grant (a deleted path may
  be one: `git rm` removes the link itself and never follows it);
- no path a ticket moves or deletes has assume-unchanged or skip-worktree set
  in the index: `git status` does not look at such a path, so the work tree
  may hold there what neither HEAD nor the status shows;
- no path the batch moves or deletes lies under another such path, over all
  its tickets, compared without case: the commands run one after another, and
  the first could redirect the second;
- each `to` does not exist, and the nearest folder of it that exists is a real
  folder of the product, not a link, judged by its real path as the file
  system stores it (case included, composed and decomposed Unicode compared as one);
- at most 100 moves and deletions over the whole batch.

No move lands in a submodule: a product whose index holds one opens no batch
at all (`SUBMODULE_PRESENT`, step 6).

From each it derives one exact command. The exec worker's shell accepts the
commands of the whole batch, all tickets together, as its write paths are all
tickets' `paths`, for that batch only; no other worker's shell accepts them:

| Declared | Command |
|---|---|
| a move into a folder | `mkdir -p -- "<folder>" && git --literal-pathspecs mv -- "<from>" "<to>"`, `<folder>` being the folder of `to` |
| a move to the top of the product | `git --literal-pathspecs mv -- "<from>" "<to>"` |
| a deletion | `git --literal-pathspecs rm -q -- "<path>"` |

Git takes each path as written, never as a pattern, as `commit` does. Every
move makes its folder when it runs, not only when the folder is missing at
"before": an earlier ticket's `git rm` of the last file of a folder removes
the folder, and the move into it must still land. `mkdir -p` does nothing
when the folder is there.

The exec brief lists the ticket's own commands as `gitCommands`, beside its
`writePaths` (the ticket's `paths`) and `plannedPaths`. It tells the worker to
run only those, says that the other tickets' moves and deletions are not its
to run though the host accepts them, and that it runs no other command, Git
included. A worker that runs another `git mv`, the
same one with a flag added, or one of these commands from the checker is
refused like any other command. "after" and `commit` treat the result as any
other change: both sides of a rename and the deleted path lie in the ticket's
`paths` and go into that ticket's commit.

A command is confirmed as one line of at most 300 printable ASCII characters
with single spaces, so that what the owner reads in the proposal is all there
is. A switch into Router/Worker mode, and then `before`, refuse a product
repository whose path cannot be written inside a quoted shell command.

A team that went live before the list existed has an empty one, and a boundary
that does not judge its workers' shell. `before` refuses its batches until the
owner confirms the commands with `team-mode.mjs limits`, which also closes
that shell.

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
   of the same wrapper is set aside as the finding `CALL_ABANDONED`: the
   ticket (`null` for the Guardian), duty and attempt of the call run again,
   the stopped agent's `agentId` and its `tokens`. Those tokens are in no
   ticket's usage and no total of the run. Any other difference is refused.
4. A call whose transcript does not carry the brief frozen for it is a
   finding (`BRIEF_NOT_FOUND`).
5. Per ticket: tokens spent, tokens authorized, and a gate that is `blocked`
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
has no proposal and says it changes with a mode switch. Empty otherwise. `status` is `clear`
or `review`; exit 2 on review. A batch is settled once.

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
([ADR 0011](../../../decisions/0011-router-worker-batch-review.md), decision 23).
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
`REVIEW_NOT_METERED`, with null usage. A reviewed batch whose verdicts are
missing is refused. A call the external reviewer answered is no kit call: its
row has `provider`, and its usage is in `external` (see "Routing of a batch
review", Accounting).

`settle` takes no lock. With `--run` it settles an archived batch, committed
or abandoned; without it, a batch whose archive already exists is settled in
its archive. If `commit` or `abort` archives the batch while it is being
settled, the settlement is moved into the archive. A record of an earlier
batch still in the team's root when the next batch opens (commits made,
return, settlement) belongs to no batch and is removed by `before`.

**The next batch waits for it**
([ADR 0010](../../../decisions/0010-router-worker-second-mode.md), second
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
  rejected or not obtained), `LIFECYCLE_ENTRIES` (the step 14 count of entries
  between `last_coaching_lifecycle_entry` in `memory/pm.md` and the counter
  line of `agents/lifecycle.md`), and `PM_QUEUED` (`coaching_triggers_queued`
  in `memory/pm.md` is not 0), and `SIGNALS` (a signal of `upkeep.signals`
  is news, `docs/kit-signals.md`). **`coaching.queued`**: the triggers of the
  archived batches opened after the last coaching, which no Coach has drained.
  `due` is true when either list holds one: the PM dispatches the Coach once
  with all of them and the output of `bash kit/scripts/lessons-stats.sh .` and
  of `node kit/scripts/kit-signals.mjs --instance .` in its brief (the Coach's
  wrapper may have no shell), then sets
  `last_coaching_lifecycle_entry` to the Coach's entry and
  `coaching_triggers_queued` to 0. That drains the queue: the next
  settle lists no batch opened before it.
- **`signals`**: the kit's signals as of this batch
  ([At settle](../../kit-signals.md#at-settle)); an empty list for a smoke
  batch or one not in the history. When they cannot be computed, `signals` is
  null and **`signalsProblem`** holds the error; the settlement is written
  all the same and the ledger line ends `signals not computed: <error>`.
- **`effects`**: the effect of each adoption this batch sealed as it opened
  ([Effect of an adoption](../../kit-signals.md#effect-of-an-adoption)): a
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
  the last run and what is left was not run alone. The facts are beside it:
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
repository's Git identity ([ADR 0007](../../../decisions/0007-pm-only-commits.md)).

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
  `abort`, saves the tickets' work with `left`, and replans: the fix goes in a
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
  change a scanner file) also makes no brief. The run holds the lock on the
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
rw-batch.mjs deliver --instance <instance-root> --run <run id> --state <state> [--ref <branch or merge request>] [--note "<text>"]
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
needs no delivery, and `deliver` refuses it.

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

## The verification environment

A verification command can fail on the product's environment and not on its
code: a CLI memory limit too low for a static analysis once a batch adds a few
tickets' files, for instance. The checker and the PM's run then fail alike, and
the fix is outside every ticket's paths. The variables that fix it are a fact
the owner confirms, recorded in the batch, not something the PM's shell
happens to export.

- **Declared as a limit.** `verificationEnv` in `profiles/team-mode.json` maps
  1 to 20 names (`^[A-Z_][A-Z0-9_]*$`) to values of at most 300 printable ASCII
  characters, or is `null`. A name that could redirect Git, the shell, the
  loader or an interpreter (`GIT_*`, `XDG_*`, `NPM_CONFIG_*`, `LD_*`,
  `DYLD_*`, `PATH`, `HOME`, `SHELL`, `ENV`, `BASH_ENV`, `IFS`, `CDPATH`,
  `SHELLOPTS`, `BASHOPTS`, `NODE_OPTIONS`, `NODE_PATH`, the Python, Perl, Ruby,
  Java and PHP load-path and option variables), or that the push-gate check
  sets (`BASE`, `HEAD`), is refused, and so is a name that looks like a secret
  (`TOKEN`, `SECRET`, `PASSWORD`, `KEY`, `AUTH`, ...): every value is written to
  the ledger, the batch records and the reviewers' briefs. A declared variable
  can still change what a check tests (an option that skips tests, say); that
  is the owner's call when confirming it. The owner sets it as any limit, with
  `team-mode.mjs limits` and `{"verificationEnv": {"PHP_MEMORY_LIMIT": "1G"}}`
  ("What decides the limits"); `{"verificationEnv": null}` removes it. A team
  without one keeps its limits' digest and runs as before.
- **Where it applies.** The kit adds the variables, on top of the PM's
  environment, to every command it runs itself: the base tree at `before`,
  the verification at `after`, `review-brief` and `resolve`, and the
  push-gate check at `review-brief` and `commit`. The workers' own runs through the hook do not
  get them: a checker's run that needs them fails until the product's own
  configuration or the session's environment provides them.
- **Frozen and recorded.** `before` freezes it in the batch's `limits`. The
  record names it beside each run, never the rest of the environment:
  `verification.env` in `after.json` and in the resolution,
  `verificationEnv` in a brief record, `pushGate.env`. A base-tree pass is kept
  under the digest of the environment it ran with, and reused only under it.
- **Not changed mid-batch.** `after`, `review-brief`, `resolve` and `commit`
  refuse when the environment the owner confirms now is not the one frozen
  (`after` and `commit` with the code `VERIFICATION_ENV_CHANGED`), and name the
  `team-mode.mjs limits` call. Limits no ledger line binds confirm none.
- **An environment fault.** The PM reproduces the failure, reports the
  variable that fixes it, and the owner declares it with
  `team-mode.mjs limits`; the next batch's `before` picks it up. The open batch
  whose check failed on the environment ran under the old one: archive it with
  `abort` and save its tickets' work with `left`, then resume that work in a
  new batch ("Resuming left work"). The PM does not export the variable in its
  own shell to get a pass.

## Review triggers

[ADR 0011](../../../decisions/0011-router-worker-batch-review.md), decisions 1,
3 and 8 to 10. The flags gate the commit: see "Review verdict, commit gate and
escalation" and "Resolve".

The list has two parts of the same shape:

| Part | File | Owner |
|---|---|---|
| General | `kit/config/router-worker/review.json`: the reviewers (`security`, `architect`, `code`), those of them that take the periodic review (`periodic`), and the kit's triggers and rules, ids starting with `kit.` | the kit |
| Project | `profiles/review.json` in the team's folder, instantiated by bootstrap from `kit/profiles/review.template.json` (empty); ids never start with `kit.` | Security and Architect propose, the owner confirms |

The project part may also hold `generated`: glob patterns of files a tool
writes from reviewed sources (generated code, translation tables). A ticket
declared sensitive is flagged for Security on its other changed paths only;
when it changed generated files alone, on all of them. A trigger still flags a
generated file. Adding a pattern narrows the review, so `before` logs it with
the removed triggers for the owner's spot review (`generated <pattern>`).

```json
{ "schemaVersion": 1,
  "triggers": [{ "id": "billing", "reviewers": ["security"], "match": { "glob": ["src/billing/**"], "contains": ["invoice"] } }],
  "rules": [{ "id": "no-raw-sql", "reviewer": "security", "text": "Queries go through the repository layer." }],
  "adrs": ["decisions/0003-auth.md"] }
```

A `glob` matches the whole path (`**/` any folders, `*` and `?` inside one);
`contains` is a substring of the path. Both ignore case. A `match` may also
hold `not`, a list of globs: a path one of them matches is left out of that
trigger, and any other trigger still flags it. Beside `contains`, a `match` may
hold `exceptWord`, a list of words in a-z and 0-9: the path is cut into words at
every other character and at each camelCase boundary, and a `contains` match is
ignored only when it lies wholly inside one listed word. Adding a reviewer is
one entry in the kit's `reviewers` plus its triggers. `periodic` names, once
each, the reviewers that take the [periodic review](#periodic-review); a
project part that holds the key is refused, and `before` logs a name it loses
with the removed triggers. The kit's triggers: a
dependency manifest, lock file or registry setting (Security and Architect), a
path containing auth, session, token, crypto, secret or credential (Security), a
database migration (Architect and Security: every file under a `migrations`
folder except Markdown, and every `.sql` file), a CI or deployment file at any
depth (Security), lint and test configuration (Architect), and every changed
path (`kit.every-change`, `code`). So every ticket that will be committed has a
reviewer (amendment of 2026-12-22), and a `code` review not obtained holds
every ticket of the batch. `kit.sensitive-word`
leaves out `author`, `tokenizer` and their forms by `exceptWord`. Any other word
that holds a sensitive one is flagged, so an unknown compound still brings the
review. `tokenization` is left out because in file paths it is mostly
text processing: a team that handles payment tokens declares those paths in
`sensitivePaths`. A team uses `exceptWord` in its own triggers for its own
harmless words; it cannot add one to a kit trigger.

- **"before"** refuses a batch when `profiles/review.json` is missing or not
  valid, and says how to fix it. It freezes the merged list with its digest
  in the batch record (`review`). `triggerChanges` in the record names each
  pattern, rule and ADR added or removed since the list frozen by the newest
  archived batch (by `openedAt`), and the ledger gets
  `REVIEW TRIGGERS ADDED: ...` and `REVIEW TRIGGERS REMOVED OR NARROWED (owner spot review): ...`.
  A narrowed trigger shows as the patterns it lost. A trigger that gains a
  `not` glob shows that glob with the removals (`trigger kit.migration
  not:**/*.md`); one it loses shows as added, `withdrawn`. An `exceptWord` word is
  logged the same way. A rule whose text changed is both removed
  and added. With no archived list, or one of the wrong
  shape or digest, the whole list is logged as `FROZEN ... (owner spot
  review)`. A batch aborted before `after` is not archived, so the next batch
  is compared with the same archived list and logs the same changes again.
- A batch opened by a kit older than this list holds no `review`; `after`
  refuses it. A batch left open across a kit upgrade is aborted and run again,
  unless `git -C kit diff --name-only <old pin> <new pin> -- src scripts .claude`
  names only `src/router-worker/review-judge.mjs`: the batch records are read
  as before, so its review goes on under the new pin.
- **"after"** gives each ticket that passed and changed something a
  `review`: `required` (reviewers, in the kit's order), `because` (reviewer,
  trigger, path; or reviewer `security`, `declared`, path for each changed path
  of a ticket that declared itself sensitive) and `flaggedFiles`, and a `content` (a digest of each of its
  changed paths, flagged or not, as after saw it). `reviews` lists, per
  reviewer, the tickets it must review.

## Review state and brief

[ADR 0011](../../../decisions/0011-router-worker-batch-review.md), decisions 4,
11 and 12. Built and tested offline.

- **"before"** records the reviewers' wrappers in the batch record
  (`reviewWrappers`, reviewer to wrapper name), read from the roster like the
  workers'.
- **"after"**, when any ticket is flagged, which is every batch with a ticket to
  commit, writes the write boundary in the
  `review` state instead of closed (see
  [write-boundary.md](write-boundary.md#a-standing-team-adr-0010-decision-12)).
  The lock is still released. `status` is `review`, the ledger line names the
  reviewers, and `next` names `review-brief` for each.
- **While a batch is in review** "before", a mode switch and a change of limits
  are refused. `abort` closes the review state and archives the batch with
  nothing committed; `resolve` ends the review state once every verdict is in.
- **`review-brief --reviewer R`** writes the brief for reviewer R's wrapper,
  body and `briefDigest:` line, to `reviews/briefs/<run id>/R-<attempt>.md` in
  the team folder, and prints a short dispatch prompt: the brief's heading, the
  file's absolute path and line count, how to Read it (one Read, or ranges sized
  as for a flagged file), and the `briefDigest`. The PM dispatches with that
  prompt and never retypes the brief. It appends the brief record, sealed, to `rw-batch-review-R.json` (one entry per
  attempt: run, reviewer, wrapper, attempt, `seq` (one more than the highest
  `seq` among the briefs of this batch, every reviewer's), `briefDigest`,
  `madeAt`, the tickets with
  their goal, acceptance, changed and flagged paths, content digests and the
  flagged paths that are symbolic links with their targets (`links`), the
  rule ids, the ADRs, each verification command's exit and output digest,
  and `pushGate` when the team declares a push-gate check). Before any of
  this it runs that check on the commits the batch would make, and a failure
  makes no brief ("The push-gate check").
  When a command failed or timed out, it also says so on standard error (the
  result's `notice`) and tells the PM to brief again before dispatching the
  reviewer if the failure is flaky or its cause is gone. `review-brief` takes
  no lock around reading the briefs and writing its own: two briefs made at the
  same time for different reviewers can get the same `seq`, and two for the
  same reviewer can lose one. The
  brief holds, for each ticket R must review: the goal and acceptance, the
  reason it was flagged, and the flagged files as absolute paths to open with
  the Read tool, with the rule the judging applies (next section). Each flagged
  file has one kind, decided by `readingOf` in
  `src/router-worker/read-coverage.mjs` for the brief and the judging alike: a
  symbolic link (shown with its target, made plain as paths are in records,
  and not opened); a deleted path (marked, nothing to open); media, an image,
  PDF or notebook named by its extension (`.png`, `.jpg`, `.jpeg`, `.gif`,
  `.webp`, `.pdf`, `.ipynb`) whose leading bytes are that format's (the PNG,
  JPEG, GIF or WebP signature, `%PDF`; a notebook is JSON text), which the Read
  tool reads by its extension (marked to be read once); misnamed, a file with
  one of those extensions and other bytes, such as a Git LFS pointer, on which
  every Read fails (marked, not to be opened); binary, any other file with a
  NUL byte in its first 8,000 bytes (marked, not to be opened: the tool does not
  show it); large, a text file over 256 KB, more than the tool reads whole
  (`WHOLE_BYTES`; marked with its size, not to be opened: the reviewer judges
  it from its diff as the brief shows it and reports a rule the diff does not
  let it judge as not-checked, naming the file); and text, all the rest. A
  text file over 2,000 lines or 40 KB is marked with
  its line count, its size and the ranges to read it in: one `limit` for the
  file, `lines × 40 KB / bytes` rounded down, at least 1 and at most 2,000, and
  the offsets 1, 1 + limit, and so on (the first three and the last when there
  are more than six), so that each range holds about 40 KB: with the line
  numbers the tool adds, 60 KB of dense text reaches its output cap of about
  25,000 tokens (`RANGE_BYTES`). A large file gives up the reading of its
  unchanged part: a lock file of a megabyte would take some twenty ranged
  Reads near that cap, about 300,000 tokens, for a review that is about its
  diff. Then the diff of
  those tickets from the batch's start, untracked files included: whole while
  it, fenced, fits in 60,000 characters. Over that, the section holds every
  changed path in ticket order, and every character it adds counts against the
  60,000: the opening sentence, each path's label and fence, each sentence
  standing for a diff not shown, and the resumed patches. Each path gets its
  whole diff if the room left holds it, otherwise its removed lines under
  their hunk headers, otherwise one line with its counts of added and removed
  lines that tells the reviewer to report a rule resting on its removed lines
  as not-checked. A path whose added lines are not shown is named with the
  instruction to open it with the Read tool for them. A binary file is named
  as a binary file. Once not even a path's line fits, one closing line says
  how many paths are left, names them in ticket order as far as the cap
  allows, counts the ones it does not name, and tells the reviewer to open
  each. That per-path
  diff does not follow renames, so a path's removed lines stay with it. For a
  ticket that resumed earlier work the brief names its patch in the team's
  folder. Then R's rules as `id: text`; the ADRs as absolute paths; the
  output tail of each verification command; the batch-review protocol
  (`agents/router-worker-review.md`); and the report schema, to be returned as
  the last fenced json block. It never holds a worker's report, the checker's
  verdict or another reviewer's report. The diff and each output tail sit in a
  fence longer than any backtick run inside them, so worker text cannot close
  it and forge a section.
- **Line length.** The Read tool cuts a line over 2,000 characters, so no line
  of a brief is longer than 1,000 (`MAX_LINE`). An unchanged context line of
  the diff (one starting with a space) over 1,000 characters is cut to its
  first 200, followed by `[unchanged line cut: 200 of its N characters shown]`:
  it is not part of the change, and a minified file's context line can run to
  tens of thousands of characters. Every other long line, an added or removed
  line of the diff included, is folded into pieces of 900 characters, each
  further piece on its own line starting with `↪ `; nothing is dropped. A brief
  with a folded line says so after its opening paragraph. The cut is made
  before the 60,000-character cap is measured; folding adds a few characters
  after it.
- **Carriage returns.** The Read tool drops a carriage return before a line
  end and keeps one inside a line, so each carriage return the brief would
  hold (a CRLF file in the diff, a command's output, the protocol file) is
  shown as `␍`, before the digest is taken, and the brief says so after its
  opening paragraph. The brief then reads back from its file as the kit wrote
  it, and the prompt path sees the same body. A byte order mark is kept: the
  Read tool drops one only at the start of the file, which is the heading.
- **The kit runs the verification commands** for the brief
  (`src/router-worker/run-commands.mjs`): only a command both frozen in the
  batch and in the team's bound `allowedCommands`, with `/bin/sh -c` from the
  product root, 15 minutes each, as the PM's user; the last 4,000 characters of
  its output are kept with a digest of all of it. A frozen command the owner no
  longer confirms is named as not run.
- **`--ticket ID`** adds an elective review of a ticket that passed with
  changes (quote an id with `#` for the shell: `--ticket '#12'`); it binds like a required one, is recorded as `elective`, and stays in
  every later brief of that reviewer. Its flagged files are all its changed
  paths.
- **Refused**: no batch in review; a reviewer the kit does not name, or one
  with no ticket; a briefed ticket with a changed path holding a control
  character (named with the ticket: the reviewer cannot be told to open it); a
  changed path of a briefed ticket whose content differs from what "after"
  recorded, before or after the verification commands ran; a brief record that
  was edited; a new brief while R's latest brief has no verdict (a judged
  transcript or a recorded no-answer), since it may have been dispatched (rule
  B1, next section). Three exceptions let the latest brief be made again: a
  verification command of it failed or timed out, as its notice says; a
  path it pinned no longer holds what it pinned (a file's content, a link's
  target), since its dispatch could not then be judged; or the earlier kit
  made it (its tickets carry no `links`, which every brief of this kit
  records), since that brief told the reviewer to read each file in one
  `Read`, which the judging no longer accepts for a long file.
  `validate-team.sh` checks both parts with the same code.

## Routing of a batch review

ADR 0012, decisions 17 and 18, built in `src/router-worker/review-route.mjs`.
Routing runs only when the batch's frozen `externalReviewer` record says
`enabled: true`, `released: true` and `profiled: true` and its digest is that
of its setting. Any other batch does not route: `review-brief`, `review` and
`resolve` print and write what they did before, and nothing below is written.

- **Dispatch claim.** Before either provider is launched, `review-brief`
  records a claim for the brief in `rw-batch-external.json` under `claims`,
  keyed `<reviewer>-<attempt>`: `seq`, `route` (`external` or `internal`),
  `provider` (`codex` or `internal`), `briefDigest`, `claimedAt`, and, on an
  external claim once its payload passed the checks, the payload's sealed
  `manifest`. A fallback is a new claim with `supersedes` and a `reason`
  (`row` of the decision 18 table, `code`, `detail`). The last claim is the
  current one. `review-brief` holds the command lease from the reading of
  the claims to its last write, the brief and the call included, so a
  second `review-brief` meanwhile refuses at once. A brief's claims are
  accepted only as a valid history: `seq` 1 to n, each later claim
  superseding the one before, `route` and `provider` a known pair, and the
  brief's own `briefDigest`. Any other list refuses the command and names
  the file.
- **Stopped calls first.** Before any route is decided, every call of the
  run recorded with no result is settled as stopped (`timeout`), made
  durable before its files are deleted. A kill during one reviewer's call
  thus makes the next brief of the batch internal (`batch-failure`),
  whichever reviewer is routed first.
- **Internal at once.** A brief is claimed internal, with no snapshot and no
  call, when its role is not in `roles` (`role`), when this reviewer's review
  in the batch already fell back (the earlier reason), when an earlier call of
  the batch failed in a row whose later calls are internal (`batch-failure`),
  when the brief was made by an earlier command (`--dispatch`: its
  verification output is not kept, `REQUIRED_UNDELIVERABLE`), when the team
  has no readable pin (`executable`) or the kit-owned Codex home holds no
  login (`authentication`): the home must be a directory and its
  `auth.json` a regular file, neither a link (checked by `lstat`, never
  opened). The last two set the batch's failure.
- **External.** Otherwise the brief is claimed external, the snapshot is made
  under `reviews/external/<run>/<reviewer>-<attempt>/snapshot`, and the
  payload is built and checked. The snapshot leaves out `.codex` and
  `.agents/skills` at the product root (`discovery`) and every file the
  built-in check or the team's scanner flags (`flagged`); the payload names
  each by path and reason, up to 8 KB of lines and then a count, and the
  manifest's `leftOut` lists them all. A path left out that the payload
  requires, or that any ticket of the batch changed (either name of a
  rename, work set aside included, names compared in composed Unicode
  without case), keeps the review internal
  (`REQUIRED_EXCLUDED`, `REQUIRED_UNDELIVERABLE`), as does a file the
  scanner could not check (`DISCLOSURE_ERROR`). A message to the reviewer
  holding a text the built-in check matched in a flagged file, or a
  credential's value alone, is a `DISCLOSURE_FINDING`; the texts stay in
  memory, and the objection round finds them again in the product or stays
  internal. Not closed: a flagged value in another form (encoded, split),
  and a file only the team's scanner flags, which gives no text to look
  for. A refused payload, a held patch whose bytes
  differ from the digest the batch froze, or evidence that cannot be read
  supersedes the claim and leaves the batch's failure as it was. Then the one
  first call runs for up to the frozen `timeoutSeconds` (900 by default, up
  to 3600). A report whose `filesRead` does not list as read every path the
  payload holds whole is an invalid final message (decision 21), refused by
  the call's validator: the call is settled as `final-message`, and the
  same write makes the batch's later calls internal, also after a kill
  before the fallback claim. A failure supersedes the claim with its
  class; a valid answer is
  recorded at once as the provisional verdict, with `provider: "codex"` and
  as its transcript the bytes of the call's event stream the adapter judged
  (their length and digest are recorded when the call is settled), and
  printed as `review` prints one.
- **Judging an answer** (fresh or settled before a kill). Nothing is
  recorded and the command refuses when the brief on disk is not the one
  the claim and the recorded call name (run, attempt, `briefDigest`), when
  a path of the sealed manifest no longer holds its frozen content (for a
  link, the digest of its raw target as `readlink` gives it: a link
  retargeted or deleted is changed), or when the stream no longer begins
  with the judged bytes.
- **Run in the background.** The PM runs a `review-brief` that may route
  external as a background command and waits for its end: a foreground
  command of the PM's harness is stopped sooner. Stopping it is not a retry:
  the next `review-brief` finds the claim, settles the call as stopped
  (`timeout`) and prints the internal brief. It never launches a second
  first call for the same brief.
- **A second `review-brief`** completes what the latest brief's claim left
  and launches nothing: an internal claim prints its brief again; an
  external claim with no call is superseded as `UNCERTAIN`; a settled call
  is judged or superseded. A `--ticket` that brief does not hold is refused,
  also with `--dispatch`. A brief killed before its claim is never
  dispatched, so the next `review-brief` briefs again.
- **Verification failed.** A brief whose verification command failed or
  timed out is kept unclaimed and nothing is printed to dispatch (exit 2).
  Brief again, or send that brief as it stands with
  `review-brief --reviewer R --instance <root> --dispatch`.
- **Lifecycle entry.** With the setting frozen on, a `review-brief` that made
  a reviewer call, or prints an internal prompt, names on standard error the
  `- Review:` line its lifecycle entry needs, by the attempt the verdict has or
  will get, and the `lifecycle-entry.mjs open` command. The kit does not write
  the entry. With the setting frozen off nothing is added.
- **`review`.** `review --transcript` and `review --no-answer` refuse a brief
  whose current claim is external, and, while routing is on, one with no
  claim; after the fallback claim they work as before, with both internal
  attempts of ADR 0011 decision 17 left. With the setting frozen off, no
  command reads `rw-batch-external.json`.
- **Second answer** (decisions 8 to 10 and 22, built in
  `src/router-worker/review-external.mjs`). `review --object` on a review
  whose first answer came from the external reviewer takes the command
  lease and holds it until the call is settled, so no other command runs
  between the objection and its continuation. It records the objection as
  for an internal one. Then the kit reads the
  snapshot folder again and checks its digest against the claim's sealed
  manifest, checks the objection message as it would leave the machine (a
  quoted path outside the snapshot refuses it), and continues the first
  call's thread once with that message, for up to the frozen
  `timeoutSeconds`. The call is settled in `rw-batch-external.json` under
  `<reviewer>-<attempt>-second` and the review stays `objected`. A changed
  snapshot or a refused message finalizes the review at once as
  `no-second-answer`, with nothing sent. `review --reviewer R --instance
  <root> [--accept <id> ...]`, with no transcript, then judges the settled
  call under the same lease: an answer the adapter accepted finishes as
  `second-answer` exactly as an internal one, after the same checks as a
  first answer (the brief on disk is the one the claim and the recorded
  second call name, every path of the sealed manifest still holds its
  frozen content, and the stream still begins with the bytes the adapter
  judged); otherwise it refuses and records nothing; any other result finishes as `no-second-answer` with its
  reason (`not obtained`, `invalid` or `continuation refused`), so every
  contested finding is escalated. The final entry keeps the second stream as
  `answerTranscript`: for an accepted answer, the length and digest of the
  bytes the adapter judged. A call stopped by a kill is settled as not
  obtained, also by any routed `review-brief` that runs first, without a
  batch failure, and its thread's claim stays; an objection whose call was never launched is
  judged as not obtained. Nothing launches a second continuation, a failed
  one leaves the batch's later calls external, and `review --transcript` and
  `--no-answer` refuse such a review. An escalated contested finding's
  rationale names the second stream with the length and digest of the
  judged bytes, and its owner to-do names the stream, that length and that
  digest, beside the first. While such an objection waits, `resolve` names the judging
  command.
- **Accounting** (decision 23). Settle reads the archived `external.json`
  of a batch frozen with routing on, and no such file otherwise.
  A verdict the external reviewer gave is a `reviews[]` row with `provider:
  codex`, no meter lookup and no authorization; `external.calls` lists each
  call's own usage in `codex-tokens`, each count a number or `unavailable`;
  a call recorded with no result is `stopped`, every count `unavailable`.
  `reviewCost` and the ledger's review tokens stay kit tokens; the ledger
  line adds the external calls apart. An internal row whose brief fell back
  names `fallback: {code, row}`, also when its transcript is counted with a
  later attempt. An `external.json` that cannot be read, or that holds no
  answered first call for a verdict the external reviewer gave (same
  reviewer and brief attempt), makes the settlement `review` and names the
  problem: the ledger line says the external reviewer's records were not
  read, or, for a missing answered call (`external.incomplete`), that they
  are incomplete. The lifecycle warning names such a call `(codex)`, and the review
  estimate at `before` names a routed role and gives its row `provider:
  codex`.
- **Archival and disposal.** For a batch frozen with routing on, commit
  and abort archive `rw-batch-external.json` as `external.json`, as it is:
  abort settles no call, and a call recorded with no result keeps its
  files. With routing frozen off the root file is not the batch's: it is
  neither archived nor removed. Once archived, the folder of a review final
  in the archived `reviews.json` loses `snapshot/`, `user-home/`, `tmp/` and
  the schemas, and keeps the streams, last messages and stderr the records
  name; a review not yet final keeps them until a `before` finalizes it.
  Disposal skips a run or review folder reached through a link (`reviews`,
  `reviews/external`, the run and review folders must be directories), and
  removes a link inside a review folder without following it. Nothing in
  the kit-owned Codex home is touched. Each `before` finishes a disposal
  that died.

## Review verdict, commit gate and escalation

[ADR 0011](../../../decisions/0011-router-worker-batch-review.md), decisions 3,
13, 16, 17 and 19, with the owner's answers of 2026-11-20. Built and tested
offline on transcript fixtures.

- **`review --reviewer R --transcript T`** judges R's report from R's own
  session transcript and appends the verdict, sealed, to
  `rw-batch-reviews.json` (archived as `reviews.json`). The transcript must lie
  at `<projects>/<project>/<session>/subagents/agent-<id>.jsonl`, where
  `<projects>` is `$CLAUDE_CONFIG_DIR/projects` or `~/.claude/projects` (an
  engine workflow's agents lie under `workflows/` and are refused); its
  `.meta.json` names R's wrapper as `agentType`; its first user entry is not
  relayed by the workflow harness, carries the brief (below) as the B2 and B3
  scan does, and carries R's latest brief unchanged, in one of two ways: the
  prompt holds it (the body between the brief's heading and its
  `briefDigest:` line has that digest), or the transcript's successful `Read` results of the brief
  file, by its exact absolute path, together return each line from 1 through
  the `briefDigest:` line, the body before it having that digest and the
  brief's heading as line 1. The lines are rebuilt from the `tool_result`
  text in the transcript (each line after its number and a tab, numbered one
  after another), never from the file at judging, which could have changed
  after the Read; two results giving one line differently, a gap, a Read of
  another path or a copy, or a Read that stops early, are
  `REVIEW_BRIEF_NOT_FOUND`; and its `Read` tool calls of the absolute path of each flagged file
  that is text or media evidence it. A `Read` counts only when the
  `tool_result` with its `tool_use_id` is in the transcript and is not an
  error, and both stand before the message that holds the report: a file, or the
  brief, read only after it is not evidence for it. One such `Read` evidences a media file, a PDF read with `pages`
  included. The `Read`s of a text file, taken together, must cover every line
  of it: a `Read` covers the lines from its `offset` (1 when absent; 0 is read
  as 1) through `offset + limit - 1`, and 2,000 lines when it has no `limit`,
  since the Read tool returns at most 2,000 lines without one (`READ_LINES`).
  The lines are counted from the file's bytes at judging, one per newline and
  one more for text after the last; an empty file has one. So one plain
  `Read` evidences a file of up to 2,000 lines, consecutive ranged `Read`s a
  longer one, and a single plain `Read` of a longer one does not. A link, a
  deleted path, a binary, misnamed or large file need no `Read`, and the
  report need not list them as read. The refusal names each file with the
  first line no `Read`
  covered, or as not opened. The report is the last fenced `json` block of the
  last assistant message where that block is a JSON object, so a message after
  the report does not hide it; a `REPORT.json` given must be equal to it.
  When that message holds a `SubagentHandback` call (Claude Code 2.1.333
  returns a subagent's report as its `message` input), only that input is
  read, not the text beside it; otherwise its text blocks are, and
  `REVIEW_NO_REPORT` names the blocks the last message holds.
- **`--agent <id>` in the place of `--transcript`**, in `review`, `periodic`,
  `outside` and `scan`: the agent id the Agent tool returned names the file
  `<projects>/*/*/subagents/agent-<id>.jsonl`. Exactly one file must match;
  none or several are refused with the pattern searched and nothing is
  judged. The file found is judged and recorded as if `--transcript` named it.
- **Every dispatch is judged** (decisions 3 and 4). Three rules, all about R's
  latest brief, so that the PM cannot choose which report counts and a healthy
  review is never refused for it:
  - **B1.** `review-brief` makes no new brief while the latest one has no
    verdict, with the two exceptions above (previous section).
  - **B2.** Before a transcript T that carries the latest brief is judged,
    every other subagent transcript of R's wrapper that carries the same brief
    (the same heading, so the same run and attempt) and began before T must be
    judged; otherwise the judgment is refused, naming them, and nothing is
    recorded. Judging the earliest uses the attempt, as any judgment does, and
    T then carries an earlier attempt's brief. A file given that does not
    carry the latest brief is judged as if there were no transcript: while
    any transcript carries the latest brief, the judgment is refused, naming
    it, and no attempt is used, so a stray file cannot use the attempt of a
    rejecting report. When none carries it, the file is judged and refused
    (`REVIEW_BRIEF_NOT_FOUND`, among others), which uses the attempt. A
    transcript that carries a brief of an earlier attempt or of another run is
    not waited for: B1 and B3 already closed that attempt.
  - **B3.** `review --no-answer` is refused while any transcript of R's
    wrapper carries the latest brief: the PM judges that transcript instead. A
    reviewer that stopped without a report is judged `REVIEW_NO_REPORT`, which
    uses the attempt. `--no-answer` is for a dispatch that left no transcript.

  A transcript carries a brief when its first user entry has the brief's
  heading as a line (`# Batch review brief: R, run <run>, attempt <n>`), or
  names the absolute path of the file the kit kept that brief in; it
  began at that entry's `timestamp` (then by path). The scan for B2 and B3
  looks in every session of every project folder under `<projects>`
  (`<projects>/*/*/subagents/agent-*.jsonl`) whose `.meta.json` names R's
  wrapper, opens only the files modified at or after the brief was made (less
  two seconds for a coarse file clock), and reads each only as far as its
  first user entry. The transcript being judged is told from the others by its
  real path. A transcript that grew after its judgment (a reviewer resumed
  with a new brief) still begins with the brief it was first given, so it
  never holds up a later brief; judged again on a later attempt, it is refused
  `REVIEW_BRIEF_NOT_FOUND`, which uses that attempt, and `settle` counts its
  usage once.
  Judgments of one team run one at a time: `review` and `review --no-answer`
  hold `rw-batch-reviews.json.lock` from reading the verdicts to writing them
  back, a second one waits, and a lock older than a minute is taken over.
- **The verdict is derived by the kit**, per ticket of the brief: every flagged
  file listed in `filesRead` with `read: true`; every rule of the frozen list
  reported `pass`, `fail` or `not-checked`; not every rule `not-checked`; a
  `GREEN`, `AMBER` or `RED` item, `RED` exactly when a rule failed; each failed
  rule with a fix and a proposed control (`detects`, `variation`,
  `toolCanDetect`). A rule reported more than once for a ticket with
  different results, or a ticket listed more than once with different
  verdicts, is refused. Any gap refuses the report. A failed rule rejects the
  ticket; `AMBER` does not (the ticket is committed and the PM decides what to
  do with the concern, kept as `finding`). A single `not-checked` is
  recorded in the verdict and the ledger.
- **Report schema 2** (ADR 0012, decisions 1 to 3). The batch review's report
  has `schemaVersion: 2`; the periodic review, the outside review and the scan
  keep schema 1, and archived verdicts of schema 1 are read as before. A
  failed rule is HIGH; its fix and control move from the item to each HIGH
  finding in `findings`: `{id, rule, ticket, file, line, risk, blastRadius,
  cost, gain, closure, fix, control: {detects, variation, toolCanDetect}}`,
  the id `<S|A>-<ticket>-<n>` unique in the report, `line` a positive
  integer, `control.variation` the one nearby variation. A failed rule row
  names its findings' ids in `findings`, and every finding is named by the
  failed rule row of its rule and ticket. Each item lists its LOW findings
  (an AMBER concern, a remark) in `low`, one line each; `AMBER` lists at
  least one. Refusal codes besides those below: `REVIEW_FINDING_FIELD`,
  `REVIEW_FINDING_DUPLICATE`, `REVIEW_FINDING_TICKET` (an id naming another
  ticket or reviewer), `REVIEW_FINDING_UNLINKED`, `REVIEW_RULE_UNKNOWN` (a
  rule row on a ticket or rule the brief does not hold),
  `REVIEW_RULE_DUPLICATE` (a rule reported in more than one row of a ticket);
  a finding with no fix or control is `REVIEW_CONTROL_MISSING`, and a ticket
  in more than one item is `REVIEW_ITEM_CONFLICT`.
- **Verdict entry**: `{stage: "review-verdict", runId, reviewer, attempt,
  briefAttempt, briefDigest, outcome: "accepted"|"refused"|"not-obtained",
  refusals: [{code, detail}], transcript: {file, digest, agentType},
  reportDigest, tickets: [{id, verdict: "passed"|"rejected"|"not-obtained",
  item, fails, notChecked, finding, fix?, control?}], judgedAt}`; from a
  schema 2 report a ticket carries `low` (its LOW count) and `findings`, one
  record per HIGH finding: `{runId, reviewer, briefAttempt, ticket, id, rule,
  file, line, summary}` (`summary` is its `risk` line), in place of `fix` and
  `control`. An accepted batch report is `provisional: true` (ADR 0012,
  decision 4, below); its finalization appends a second entry with
  `finalizes`, each finding's `result` and the final verdicts. Each judgment
  writes a `REVIEW <run> <reviewer> ACCEPTED, PROVISIONAL|REFUSED|NOT OBTAINED` ledger line.
  Refusal codes: `REVIEW_TRANSCRIPT_PLACE`, `REVIEW_NOT_REVIEWER`,
  `REVIEW_WORKFLOW_AGENT`, `REVIEW_BRIEF_NOT_FOUND`,
  `REVIEW_TRANSCRIPT_NO_OPEN`, `REVIEW_NO_REPORT`, `REVIEW_REPORT_MISMATCH`,
  `REVIEW_REPORT_SHAPE`, `REVIEW_FILE_NOT_READ`, `REVIEW_RULE_CONFLICT`,
  `REVIEW_ITEM_CONFLICT`, `REVIEW_RULE_MISSING`, `REVIEW_RULE_NO_EVIDENCE` (a
  rule row with no note saying what was checked, or why it was not),
  `REVIEW_ALL_NOT_CHECKED`, `REVIEW_ITEM_MISSING`, `REVIEW_VERDICT_MISMATCH`,
  `REVIEW_CONTROL_MISSING`, `REVIEW_NO_ANSWER`. A transcript that cannot be
  read, one already judged, one refused by B2, a no-answer refused by B3, or a
  flagged path that changed since the brief (a file's content, a link's
  target) is refused without recording an attempt.
- **One more attempt.** After a refused report the next `review` needs a new
  brief: `review-brief` makes attempt 2 with the refusal reasons in the brief
  (`retryReason`). The refusal's `next` says to dispatch the reviewer with it
  as a new agent, never by resuming or messaging the earlier one: a resumed
  reviewer's transcript begins with its first brief, so its judgment is
  refused `REVIEW_BRIEF_NOT_FOUND` and the review ends not obtained. A second
  refused report, or `review --no-answer` on the
  second attempt, records `not-obtained` for every ticket of R's brief. A
  reviewer is judged once: after `accepted` or `not-obtained` no brief or
  verdict is made for it in this batch.
- **Commit gate.** `commit` refuses while a reviewer that a planned ticket
  needs has no final verdict. A ticket needs each reviewer a trigger required
  and each reviewer whose brief named it electively (an elective review binds).
  A ticket rejected, or whose review was not obtained, is held by `resolve`
  (next section). `commit` of a flagged batch refuses without a finished
  resolution and commits `resolution.commits`. The commit record carries
  `held: [{ticket, reason, patch}]` and `escalations`, and the ledger line names
  both. `commit` also refuses when `reviews/tickets.jsonl` holds a
  `rejected` or `not-obtained` line for this run that the reviewer's final
  verdict does not show: deleting or rewriting `rw-batch-reviews.json` to have
  a ticket judged again does not reset its rejection. A judgment that died
  after that line and before its verdict is recovered by judging the same
  transcript again, as the refusal says; one that then passed on a new
  attempt is refused the same way, and the batch is aborted.
- **Across batches.** Each final outcome that is not a pass is appended to
  `reviews/tickets.jsonl` as `{ticket, runId, reviewer, outcome:
  "rejected"|"not-obtained", finding, resumedFrom?, at}`, once per ticket, run
  and reviewer. `resumedFrom: {runId, ticket}` is present when the batch record
  froze a held patch as the ticket's `resume`: a patch at
  `reviews/held/<run id>/<ticket>.patch` or `left/<run id>/<ticket>.patch`, or a
  copy elsewhere in the team folder whose digest is that of a file under one of
  those folders. A ticket's adverse
  outcomes are the lines under its id (compared without case) and the lines of
  every ticket whose work it continues, followed from `resumedFrom` to
  `resumedFrom`, so the same work filed again under a new id with its held
  patch as `resume` keeps its count
  ([ADR 0011](../../../decisions/0011-router-worker-batch-review.md), amendment
  of 2026-11-26, "a rejection counts with the work it resumes"). Paths count for
  nothing: a line written with `paths` and no `resumedFrom` counts by its id
  only. A ticket with adverse outcomes in
  two distinct batches is escalated, whether they are two rejections, two
  reviews not obtained, or one of each (PM decision of 2026-11-22): `{id:
  "ESC-<ticket>-<run>", kind: "second-rejection"|"review-not-obtained-again"|"repeated-adverse",
  ticket, reviewer, runIds, paths, findings: [{ticket, runId, reviewer, outcome,
  finding}], at}` (`paths`: the paths the ticket changed in that batch, which
  are the paths of its held patch; `findings` name each line counted, under
  whichever id) in `reviews/escalations.jsonl`, an `ESCALATED` ledger line,
  which names the other ids (`ticket <id> (resuming the work of <other id>)`), and
  the verdict's `escalated` list. Two reviewers rejecting the same ticket in one
  batch count once. A ticket whose runs without a commit reach the cap is escalated by
  `before` with the kind `attempts-exhausted` (see "Earlier runs of a ticket").
- **What an escalation blocks** (owner rule of 2026-11-20: report to the human,
  block what is related, replan the rest). "before" refuses a batch that holds
  the escalated ticket, a ticket whose paths overlap the escalated ticket's
  paths (the same comparison as two tickets claiming one file), or a ticket
  that depends on a blocked ticket, directly or through others, in this batch
  or an archived one. Every other batch opens. A ticket that depends on an
  archived ticket whose paths overlap the escalated ticket's paths is not
  blocked: the archived ticket was committed after its own review, and only
  the tickets of the batch are compared by path.
- **The owner lifts an escalation** with `node kit/scripts/team-mode.mjs
  acknowledge <escalation id> --instance <instance-root>`, confirmed like a
  limit change by typing the code at an interactive terminal: a call that does
  not say the code was typed at a terminal, or whose process has none, is
  refused, with the same `node --test` exception. It appends
  `{id, escalationDigest, acknowledgedAt, atTerminal: true}` to
  `reviews/acknowledged.jsonl` and an `ESCALATION ... ACKNOWLEDGED` ledger line
  that says "typed at an interactive terminal". Only a line with
  `atTerminal: true` whose `escalationDigest` is the digest of the escalation
  as it stands lifts it. A PM session that fakes a terminal, sets
  `NODE_TEST_CONTEXT`, or appends a forged line with the right digest is not
  detected (see "What these commands trust").
- The kit checks the transcript's place, shape and content; it cannot prove that
  the reviewer, and not the PM's session, wrote it.
- The Coach takes the findings after the batch, off the critical path: every
  verdict, with each ticket's `finding` and, for a failed rule, its `fix` and
  proposed `control` (under schema 2, each HIGH finding's result record; the
  fix and control stay in the reviewer's report, in the transcript the
  verdict names), is in `batches/<run id>/reviews.json`
  (`rw-batch-reviews.json` until the batch is archived);
  `reviews/tickets.jsonl` holds only the outcomes that were not a pass, so it
  does not exist until a ticket is rejected or not obtained; periodic and
  outside reviews are in `reviews/periodic.jsonl` and `reviews/outside.jsonl`.
  It writes a text rule only for a class the reviewer reports no tool can
  detect; the Auditor measures the
  controls built from proposed ones (decisions 21 and 22).

## Review dialogue

[ADR 0012](../../../decisions/0012-review-dialogue-and-external-reviewer.md),
Part A, decisions 4 to 13. Built and tested offline on transcript fixtures;
how Claude Code writes a subagent's conversation continued with SendMessage
is not yet shown by a live run.

- **States.** A batch review, per reviewer, is `briefed` (no sealed answer),
  `provisional`, `objected` or `final`. The state record sits in
  `rw-batch-reviews.json` under `reviews.<reviewer>`, sealed, beside the
  verdict entries and written with them in one rename: `{stage:
  "review-state", runId, reviewer, briefAttempt, state, seal: {attempt,
  reportDigest, transcript: {file, bytes, digest, agentType}, high: [ids]},
  objection?: {contested, objectionDigest, file, at}, intent?}`. Allowed
  changes, each refused when the stored state is another: seal (briefed to
  provisional, an accepted report), object (provisional to objected), resolve
  (provisional to final), second-answer and no-second-answer (objected to
  final), abort (provisional or objected to final). A provisional review
  writes no line in `reviews/tickets.jsonl`, no escalation and no held patch;
  `review-brief` and `review` on its first answer are refused.
- **Finalization.** One step a restart finishes: the intent (the final
  tickets, each finding's result) is written into the state record; then
  the history, each part skipping what is already there:
  `reviews/tickets.jsonl` (outcome `rejected` or `held-for-owner`),
  `reviews/findings.jsonl` (one line per HIGH finding: its identity, rule,
  file, line and result, with `rationale: {summary, reason?, transcript?}`
  when `escalated`), an owner to-do per escalated finding in
  `owner-todo.json`, and the ledger line `REVIEW <run> <reviewer> FINAL
  (<event>)`; then the final verdict entry and the state `final`, together.
  The final entry has `finalizes: <event>` and is no reviewer call of its own
  (the validator's Review entries count the first answer's call once). After
  a judged second answer it also carries `answerTranscript: {file, bytes,
  digest}`, the transcript as read then, beside the first answer's
  `transcript`.
  `review`, `review --object`, `review --no-answer`, `resolve` and `abort`
  finish an intent they find first. Each of them holds the judging claim and
  the product's command lease from its checks to its last write. `resolve`
  finalizes each provisional review; it is refused, with no review
  finalized, while a reviewer a flagged ticket needs has no verdict or an
  objection waits for its second answer. `abort` finalizes provisional as
  unobjected and objected as not obtained; when that fails, the abort still
  ends, a ticket whose review is not final is held as not reviewed, and the
  cause is in its answer (`unsettled`, and the `next` text) and its ledger
  line. That finalization is then owed: the next `before` finishes it first,
  from the archive's `reviews.json`, `batch.json` and `after.json` (an
  archive whose `abandoned.json` has `unsettled` and whose `reviews.json` still
  has a review open or an intent), with the same history writes, once; the
  archive's `reviews.json` then holds the final entries. While it cannot,
  `before` refuses (`REVIEW_NOT_FINALIZED`, with the batch and the cause) a
  batch with a ticket an open review covers, or a ticket that depends on one
  or resumes its saved work; a batch without them opens. When the archived
  records name no ticket, no batch opens.
- **Objection.** `review --object OBJECTION.json --reviewer R`, once, on a
  provisional review with no intent: `{"contested": [{"id", "reason",
  "evidence": [{"path", "lines": [first, last]} | {"run":
  "<reviewer>-<brief attempt>-<n>"}]}]}`. Each id is a HIGH id of the sealed
  first answer, once (a ticket id, as a checker verdict names it, is
  refused); the reason is at most 1,000 characters; a path is quoted from the
  product at the bytes the batch pinned, or from the batch's start when the
  batch did not change it; a run is quoted from the kept brief that recorded
  it. The kit writes the message (heading `# Objection to your review: R,
  run <run>, brief <n>`, the PM's reason and each quote fenced as data, the
  answer schema, and `objectionDigest: <digest of the body>`) to
  `reviews/briefs/<run>/<R>-<n>-objection.md` and prints it; the PM sends it,
  unchanged and alone, to the same reviewer agent with SendMessage.
- **Second answer.** `review --reviewer R --transcript <the sealed file>`
  judges it once. The transcript's bytes up to the seal are unchanged; the
  first turn after them is the objection message, alone, with its digest; the
  only other user entries are tool results. The objection turn is a text, or
  one text block; any other block beside it refuses the continuation. The last fenced json block of the
  reviewer's final message is `{schemaVersion: 1, reviewer, objectionDigest,
  answers: [{id, answer: "withdrawn"|"lowered"|"kept", reason}], findings}`,
  each contested id answered once and no other; `findings` holds new HIGH
  findings in the shape of schema 2, with ids not in the first answer, on a
  ticket and rule of the brief. A transcript not answered yet, or another
  file, records nothing. A continuation that breaks these rules, an invalid
  answer or `review --no-answer` finalizes the review with each contested
  finding `escalated` and the reason (`continuation refused: ...`,
  `invalid: ...`, `absent: ...`). `--accept <id>` accepts a new HIGH finding;
  any other new one is `escalated`.
- **Results.** Uncontested HIGH: `accepted-by-author`; withdrawn:
  `withdrawn`; lowered: `lowered` (counted in the ticket's `low`); kept or
  unanswered: `escalated`. Per reviewer a ticket is `held-for-owner` with any
  escalated finding, else `rejected` with any accepted one, else `passed`;
  across reviewers held for the owner comes before rejected. `resolve` holds
  a `held-for-owner` ticket as a patch, as it holds a rejected one.
- **Held for the owner (decision 11).** The finalization that holds a ticket
  for the owner opens an escalation at once, in the history step: `{id:
  "ESC-<ticket>-<run>", kind: "held-for-owner", ticket, runIds: [run], paths:
  <its changed paths and the shared files it owns>, findings}` in
  `reviews/escalations.jsonl`, and a ledger line `ESCALATED` naming the
  reviewers of its findings. An acknowledgement covers the findings the
  escalation named when it was typed: a hold by a reviewer the escalation of
  that ticket and batch does not name writes the escalation again under the
  same id, naming that finding too, with its own `ESCALATED` line; the last
  line of an id is the escalation as it stands, and only an acknowledgement
  of it lifts the block. Each line, and its ledger line, is written once,
  whatever restart finishes the finalization again. `before` refuses (`TICKET_ESCALATED`) a batch with the
  held ticket, a ticket whose paths overlap its paths, a ticket that depends
  on a blocked one, or a ticket that resumes the held ticket's saved patch
  (by place, or by bytes, which any saved patch with those bytes counts
  for), directly or through others. The owner to-do names
  the command that lifts it: `team-mode.mjs acknowledge <id> --instance
  <instance-root>`, typed by the owner at an interactive terminal, as for
  every escalation. Every open escalation, whatever its kind, blocks a ticket
  that resumes the saved patch of a ticket it blocks. A resume named by path
  is read only when it is a regular file inside the instance, not a link.
- **A resumed patch is reviewed again by the role that held it (decision
  14).** When `after` flags a ticket whose frozen `resume` is held work (a
  patch under `reviews/held/` or `left/`: every one with its bytes, the
  one a resume names by place among them), it walks from each such patch to the ticket and batch that saved
  it, then to the work that ticket resumed, as its archived `batch.json`
  froze it or its lines in `reviews/tickets.jsonl` name it in `resumedFrom`,
  and to each ticket of that batch it lists in `dependsOn` (the owner of a
  shared file among them), and so on. Each line of a ticket and batch on the
  way with outcome `rejected` (an `accepted-by-author` finding, or the legacy
  value) or `held-for-owner` (an `escalated` finding) adds its reviewer to
  the ticket's `review.required`, with a cause `{reviewer, heldBy: {runId,
  ticket}, path}` on each path the ticket changed, until a final verdict of
  that reviewer in the archived `reviews.json` passed a ticket the walk
  reached by its resume. A batch aborted before a reviewer answered, or a
  worker check that failed, leaves no line and does not end the walk.
  Triggers and declarations still add theirs; nothing is removed. A line
  whose reviewer is not one of the batch's reviewers adds no reviewer: its
  cause stays in `review.because`, and `next` names the ticket, the role
  and the held work. A
  withdrawn or lowered finding passed its reviewer and left no line, so it
  requires nothing. That reviewer's brief adds the section "Your earlier
  findings on the work these tickets resume": in a fenced block quoted as
  data, one JSON line per finding in `reviews/findings.jsonl` of that run,
  reviewer and ticket with result `accepted-by-author` or `escalated`
  (`{ticket, batch, id, rule, file, line, summary, result}`, with the
  rationale's reason as `lastWord` when the reviewer's second answer gave
  it, or as `noAnswer` when no second answer came and the reason says why).
  A line longer than 1000 characters is folded, as every line of a brief
  is. A line with no finding results gives `{ticket, batch, summary,
  result}` from its `finding`. A ticket that resumes nothing, or a copy
  edited outside the held folders, gets neither.

## Resolve

[ADR 0011](../../../decisions/0011-router-worker-batch-review.md), decisions 14
and 15, with the owner's answer of 2026-11-20: decision 15 also applies to a
ticket held because its review was not obtained.

`rw-batch.mjs resolve --instance <instance-root>` runs once every reviewer of a
flagged batch has a final verdict, before `commit`. It takes the lock and checks
that the product is on the batch's branch at the batch's start commit, with no
Git operation in progress and the same commit hooks, and that every changed path
of a ticket still to be committed or held has the entry `after` pinned
(`tickets[].entries`: mode and object id, as `commit` binds it; the bytes,
`tickets[].content`, for a record of an earlier kit). It also reads the verification commands the kit ran when
the reviews were briefed. Across every reviewer's briefs of the batch, the most
recent complete run decides: the brief with the highest `seq`, never the wall
clock, among the briefs that ran every frozen command (none dropped). A brief
that ran no command, or dropped one, clears nothing, though a failure in it
still holds; when no brief is complete, every recorded failure counts. A
brief recorded before `seq` existed comes before every numbered one, and such
briefs are ordered by `madeAt` among themselves. A later run that passed clears
an earlier failure, and a later failure stands, whatever the commands wrote in
between. When the most recent run failed or timed out and the tree is exactly
what would be committed (nothing changed before the batch, `after` left no
path, and no review holds a ticket), it refuses and names the command, and
`abort` is the way out. Otherwise every failure at a brief is recorded in the
resolution (`failedAtBrief`) and on its ledger line. A batch whose briefs ran
no command and recorded no failure (the batch freezes none, or none is still
confirmed for the team) is never held here. A reviewer's verdict is
never changed by it. Then:

1. **Held patches.** For each ticket rejected or whose review was not obtained,
   the kit makes a binary patch of the ticket's changed paths against the
   batch's start, untracked files included, through an index of its own (the
   paths go to Git literally, on standard input). It is saved under the team
   folder at `reviews/held/<run id>/<ticket>.patch` with its digest. It applies
   with `git apply` on the batch's start commit.
2. **Removal.** The ticket's paths go back to the batch's start: a path the start
   holds is checked out from it, index included; a new path is unstaged and
   deleted. The kit checks that none of them still shows as changed.
   **Dependents.** Then each ticket still to be committed that depends on a
   held ticket (`dependsOn`), directly or through others of the batch, is held
   the same way, with the reason `dependency-held` and `waitsOn`, the ids of
   the batch it depends on directly that are not delivered. This happens
   before step 3, so the commands judge the tree that will be committed. A
   ticket that passed and changed nothing is delivered and holds no dependent,
   unless it depends on a held ticket itself: the tickets that build on it are
   then held through it, and their `waitsOn` names it. An owner whose only
   change is a shared file has no commit, but its review still binds: when no
   review passed it, it is not delivered, and the tickets that depend on it are
   held, its follower first, whose commit carries the owner's edit.
   A ticket held by step 3 needs no such pass: step 3 holds every ticket after
   it, and a dependent comes later in the batch. `dependency-held` is not a
   review outcome: it is not written to `reviews/tickets.jsonl` and does not
   count toward a second rejection.
   **Files.** Then `after`'s file check runs again on the tickets still to be
   committed, against the tree that will be committed: a link to a file a
   held ticket wrote no longer resolves (review R02-02). Each ticket that
   fails is held the same way, with the reason `ticket-files-failed` and its
   `missing` and `brokenLinks`, and the tickets that depend on it with
   `dependency-held`. Like `dependency-held`, it is not a review outcome.
   The first removed ticket of step 3 may then be one of these.
3. **Re-verification.** When a ticket after the first removed one is still to be
   committed, the kit runs the batch's verification commands from the product
   root, only those that are both frozen in the batch and still in the team's
   confirmed `allowedCommands` (`/bin/sh -c`, 15 minutes each, output truncated
   and digested). If one fails or times out, if none could run, or if a command
   changed the content of a path still to be committed, every ticket after the
   first removed one is also saved as a patch and removed, with the reason
   `verification-failed-after-removal`. If a command changed an earlier
   ticket's path, the holding starts at that ticket. The run records
   `outside` and `outsideTracked` as `after`'s does, over the paths not to be
   committed; `commit` judges them by the same rule (see "Commit"). It also
   records `outsideAtStart`, the paths not to be committed that were already
   changed when it started (an edit by hand, a write when a review was
   briefed, an output of `after`'s run); a run that started on any does not
   verify the commits (see "Commit"). After
   these holds the file check of step 2 runs again, until it holds nothing
   more, so no ticket is committed with a link to a ticket step 3 held.
4. **Paths written since `after`.** Every time, whether the commands ran again
   or not, each path that is changed in the product now, was not left by
   `after`, and is no path of a ticket to commit is recorded as `wrote`: a
   cache or a generated file a verification command wrote when a review was
   briefed or at step 3, or a file written by hand. `commit` leaves these
   uncommitted and names them, and the next `before` sees them as any path left
   in the tree. A path of a ticket to commit whose content changed is still
   refused, as above.
5. The review state closes, a `BATCH <run> RESOLVED` line goes to
   `pm-decisions.md`, naming the paths written since `after`, and the lock is
   released.

Exit 0 when nothing is held, 2 when a ticket is held. A second `resolve` returns
the same record.

**Resolution record** `rw-batch-resolution.json` (archived as
`resolution.json`): `{stage: "batch-resolved", runId, batchDigest, afterDigest,
reviewsDigest, resolvedAt, removed: [{ticket, reason:
"rejected"|"review-not-obtained"|"verification-failed-after-removal"|"dependency-held"|"ticket-files-failed",
waitsOn?, missing?, brokenLinks?, patch, patchDigest, paths}], verification: {ran, failed, commands: [{command, exit,
timedOut, outputDigest, tail}], dropped, changed, outside?, outsideTracked?, outsideAtStart?, wrote}, failedAtBrief:
[{reviewer, attempt, command, exit, timedOut}], commits, left}`.
The `RESOLVED` ledger line names each held ticket with its reason, and a
`dependency-held` one with the tickets it waits on (`<ticket> (dependency-held
on <ids>)`). To take the work back, file the held dependency again and each
dependent with its patch as its `resume` (see "Resuming left work").
`commit` checks it against the verdicts (`reviewsDigest`), `after`'s plan (the
commits are after's commits less the removed tickets, every ticket a review
held is removed, and so is every ticket that depends on a removed one or on an owner with no commit that no review passed) and the patches on disk (each at its exact path with its
digest). The work tree it expects is `after`'s, less the removed paths, plus
`wrote`, and each path it commits must still have the content the review saw.

**Resume.** While it works the record has `stage: "batch-resolving"` and
carries each patch as soon as it is saved, the verification outcome once the
commands ran, and the process id. A `resolve` that died is
finished by the next one: it takes over the lock as any command does (see "The
lock of a command"),
checks each saved patch against its digest, removes again what is not yet
removed (every ticket the record names, also one whose patch was saved just
before the `resolve` died; what is left of it must be part of its saved patch,
or `resolve` refuses, names the paths and removes nothing, since an edit made
since is never discarded: review R30-02), does not run the commands twice, and holds after a recorded failure
what the failure holds. A ticket a recorded failure holds is not compared with
its pinned content, since a command may have changed it.

**Abort after resolve** re-applies nothing: the held tickets stay patches under
`reviews/held/<run id>/`, the removed paths stay removed, and the note names
each with `by: "resolve"`. To take a held ticket back, name its patch as the
`resume` of a ticket of a later batch (see "Resuming left work").

## Periodic review

[ADR 0011](../../../decisions/0011-router-worker-batch-review.md), decision 7.
What no trigger flags is read by Security once and Architect once every
`HARDENING_INTERVAL` committed tickets. The kit's review list names these
reviewers under `periodic`. A reviewer it does not name is never due, and
`periodic-brief` refuses it. A batch frozen before the key existed reads as
one that named every reviewer of its list.

- **Interval.** The number in the instance's `charter.md` line "At counter =
  `N`", or the placeholder's default; before bootstrap, `charter.template.md`.
  The PM can edit the charter, so its value is trusted up to 100: a larger one
  is clamped to 100, and zero, a negative number, anything that is not a whole
  number, or no such line gives the kit's default, 25. The interval used and
  its source (`charter`, `clamped` or `default`) are in the `before` refusal,
  in the brief record and in each periodic line.
- **Count, derived and never stored.** For each reviewer: the tickets in the
  sealed `batches/*/commit.json` records, and, for a batch archived without
  commit by `abort`, the commits the kit had made before it stopped
  (`commits.json` of the same run, each named in the sealed `abandoned.json`),
  and the commits made outside the kit (see [Outside review](#outside-review)),
  whose commit no final periodic line of that reviewer counted. Each commit is
  counted once. A final line is `accepted`, `not-obtained` or
  `nothing-to-review`. A refused attempt counts nothing.
- **Due.** `before` refuses with `PERIODIC_REVIEW_DUE` while any reviewer's count
  is at the interval or above, and names the commands. A smoke batch is exempt.
  It checks this after the
  settlement of earlier batches, so a PM settles first.
- **Scope.** `periodic-brief --reviewer R` runs only between batches (no
  `rw-batch.json` or `rw-batch-after.json`) and only when R is due. Its scope is
  R's counted tickets less those R's own triggered review passed in their batch
  (`batches/<run>/reviews.json`), and less the commits made outside the kit
  that an accepted outside review of R passed. The other reviewer's pass does not remove a
  ticket. A ticket id committed twice is one entry with both commits. The brief
  names each ticket's goal and acceptance, its commits and every path those
  commits changed, as an absolute path to open with Read as it stands now,
  under the reading rule of a batch brief (each file by its kind: a long text
  file with its ranges, media to read once, a binary, misnamed or large file
  and a symbolic link not to open, a deleted path marked). This brief holds no
  diff, so a large file in it is not reviewed at all: a rule resting on it is
  reported not-checked.
  It carries no diff and no verification output; the rules are R's current
  rules, with the ADRs and the review protocol.
- **Review state.** The first brief arms the review state of the write
  boundary with `periodic: true` and the period id (`periodic-<time>`) as its
  run id; the hook bounds the reviewers as in a batch review. While it is open
  no batch but a smoke, no switch and no change of limits starts; `settle` of an
  archived batch still runs. It closes when no reviewer is due any more. `abort`
  ends it when no batch is open; the review is then still due.
- **A smoke batch beside it.** A batch whose one ticket is `SMOKE-<n>` and
  writes only a smoke note ([smoke.md](smoke.md), "The steps") opens, runs and
  settles while the periodic review is open. Any other batch waits. The
  boundary of the smoke keeps the review's id and reviewers in `suspended`, and
  the hook bounds those reviewers all along.
  When the smoke closes, is aborted or could not start, the boundary is the
  review's again, byte for byte. The smoke's commit enters neither the count
  nor a brief. `periodic-brief` and `periodic` refuse while the smoke is open; a
  reviewer dispatched before it is judged after it. `before` refuses a `runId`
  that is the review's id, in any case of its letters. An open outside review or
  deepening scan holds a smoke batch as it holds any other.
- **A renamed wrapper.** The hook bounds the reviewers under the names the
  review was opened with. `periodic-brief`, `outside-brief` and `scan-brief`
  make no brief for a reviewer of the open review whose wrapper has another name
  in the roster since. Restore the name in the roster and its wrapper file, or
  end the review with `abort` and brief again: the new review holds the
  roster's names. A dispatch made under the old name is still judged.
- **Nothing to review.** When every counted ticket was passed by R's triggered
  reviews, `periodic-brief` records `nothing-to-review` at once and prints the
  line instead of a brief.
- **Judging.** `periodic` applies the evidence rules of a batch review
  (transcript place, wrapper, brief carried unchanged, Reads that evidence
  each text or media file, every rule per ticket, RED only with a failed rule,
  a fix and a control per failed rule). A refused report is briefed and
  dispatched once more, to a new agent as in a batch review; the second
  failure, or `--no-answer` twice with a new brief between, is
  `not-obtained`. Attempts are counted per reviewer over the same pending
  commits, so an `abort` between them, which gives the review a new period id,
  does not reset the count.
- **Every dispatch is judged** by rules B1 to B3 of a batch review, on R's
  latest brief of the open period, whose heading is `# Periodic review brief:
  R, period <id>, attempt <n>`, kept in `reviews/briefs/<period id>/R-<n>.md`
  and dispatched by the short prompt `periodic-brief` prints. `periodic-brief` makes no new brief while that
  brief has no judged transcript and no recorded no-answer, except when a path
  it pinned no longer holds what it pinned: `periodic` refuses such a
  judgment and says to brief again, and the new brief is then made with the
  files as they stand; or when the earlier kit made it (no `links` on its
  tickets).
- **No answer.** B3 differs here, and for an outside review and a deepening
  scan: `--no-answer` is also accepted when every transcript that carries the
  latest brief holds no report, as for a reviewer that was stopped. The kit
  reads the transcripts to decide; the PM's reason is only recorded. One
  transcript with a closed fenced `json` block where the kit reads a report
  refuses it and is named, also when the block is malformed or a list, and
  when other messages follow it. The refusal says which transcript to
  judge with `--transcript`: the earliest dispatch that carries the brief. The line records the first such transcript,
  and the attempt is used.
- **Holds nothing.** No commit is touched. Each RED or AMBER ticket of an
  accepted report is a finding, with its commits, failed rules, fix and proposed
  control, for the PM to file as a ticket. Owner answer of 2026-11-20: a review
  not obtained twice is recorded, written to the ledger as reported to the
  owner, and stops no batch.
- **Cost.** `--meter METER.json` (`measure-spawn.mjs --json`) sets the call's
  tokens from the row of the reviewer's wrapper whose file is the judged
  transcript, against `authorizationPerReviewerCall`; an overrun is recorded
  and holds nothing. Without `--meter`, `tokens` and `overrun` are null.

`reviews/periodic.jsonl`, one sealed line per judgment: `{schemaVersion: 1,
stage: "periodic-review", id, reviewer, attempt, briefAttempt, briefDigest,
interval, intervalSource, outcome: "accepted"|"refused"|"not-obtained"|"nothing-to-review",
counted: [sha], scope: [{ticket, runs, shas}], refusals, transcript: {file,
digest, agentType}|null, reportDigest, tokens, authorizedTokens, overrun,
findings: [{ticket, shas, verdict, fails, finding, fix?, control?}], at,
digest}`. A line changed by hand refuses `before` and
the periodic commands. A last line that a write did not finish refuses them
too, and the refusal names the recovery: remove that line, and the review it
was recording becomes due again.
The brief is kept, sealed per attempt, in `rw-periodic-review-<reviewer>.json`:
`{id, reviewer, wrapper, attempt, briefDigest, madeAt, interval, intervalSource, counted,
tickets: [{id, runs, shas, changedPaths, flaggedFiles, content, links}], ruleIds,
adrs, retryReason?}`. The ledger gets one `PERIODIC REVIEW <id> <reviewer>`
line per judgment.

## Deepening scan

[ADR 0011](../../../decisions/0011-router-worker-batch-review.md), amendment
of 2026-12-15. Every 50 committed tickets (`SCAN_INTERVAL`, a kit constant)
the Architect scans what they changed for Strong deepening candidates:
patterns built up across many tickets, such as the same closure repeated or
the same normalisation written in several files. A departure from the
declared architecture stays with the periodic review. It works as the
periodic review does, with these differences.

- **Count and due.** The commits counted as for the periodic review (kit
  tickets and commits made outside the kit) that no final line of
  `reviews/scan.jsonl` counted. A due scan holds no batch: `before` does not
  refuse for it, and `settle` names it in `upkeep.next` with the commands. No
  validator warning.
- **Commands.** `rw-batch.mjs scan-brief --instance <instance-root>`, then
  `scan --transcript <agent-*.jsonl> [--meter METER.json] [REPORT.json]` or
  `scan --no-answer "<reason>"`. They name no reviewer: the scan is the
  Architect's only (`--reviewer architect` is accepted, since the kit's
  shared messages may give it).
- **Review state.** The brief arms the review state as a periodic brief does,
  with the scan id (`scan-<time>`): while it is open no batch opens, a smoke
  included, until the
  Architect has an outcome; `abort` ends it and the scan stays due.
- **Brief.** Heading `# Deepening scan brief: architect, scan <id>, attempt
  <n>`, kept in `reviews/briefs/<scan id>/architect-<n>.md`. It holds the
  method, `config/router-worker/scan-method.md`, a kit-written excerpt of the
  pinned `matt` skills `improve-codebase-architecture` and `codebase-design`
  ([role skills](../../role-skills.md)); the wrapper's reading list; the
  modules (top-level product directories, a root file being its own) the
  counted commits changed, each with the number of tickets that touched it and
  its files, most touched first (the 30 most touched modules, 20 files of
  each, and a count of the rest); the ADRs of the review list, named only so
  that settled decisions are not raised again; and the last 30 candidates of
  earlier accepted scans, each with the PM's current decision (see
  Decisions) and marked as data, not instructions. It
  records the commit the product is on (`productHead`) and pins the changed
  files' content: `scan` refuses a judgment after they changed.
- **Judging.** The transcript checks of the periodic review, except that no
  file has to be read: the brief flags none.
- **Report.** `{schemaVersion: 1, reviewer: "architect", briefDigest, result:
  "candidates"|"none"|"insufficient-evidence", candidates: [{id: "C-<n>",
  title, files: [path], problem, location: "<path>:<line>", change, benefit,
  cost: "S"|"M"|"L", blastRadius, risk, acceptance}], missing?}`. The kit
  refuses more than 5 candidates (`SCAN_TOO_MANY_CANDIDATES`, without looking
  at them), a missing or
  empty field, an id that is not `C-1` to `C-99`, a title over 120 characters,
  a location over 300 or more than 30 files (`SCAN_CANDIDATE_INCOMPLETE`), a
  location that is not one path and one line number (`SCAN_LOCATION_FORMAT`;
  a real path and line followed by white space and words, a range of lines,
  a column, or a comma or semicolon and a second place is kept as that
  place),
  one that is no line of a regular text file of the product at
  `productHead`, so not a directory, a link or a path outside it
  (`SCAN_LOCATION_NOT_FOUND`), candidates
  beside a result other than `candidates` or none beside `candidates`
  (`SCAN_RESULT_MISMATCH`), and `insufficient-evidence` without `missing`
  (`SCAN_MISSING_NOT_SAID`). A refused report counts nothing and the scan
  stays due; the second failure is `not-obtained`, as in the periodic review.
  `none` and `insufficient-evidence` are accepted results.
- **Holds nothing.** The PM decides on each candidate. Cost is metered and an
  overrun recorded as in the periodic review.
- **Decisions.** `rw-batch.mjs scan-decide --instance <instance-root> --scan
  <scan id> --candidate C-<n> --outcome queued|rejected|shelved --reason
  "<why>"`, for a candidate of an accepted scan. The reason is required,
  cut to 300 characters, its control characters replaced. One sealed line
  (`stage: "scan-decision"`, `scan`, `candidate`, `title`, `outcome`,
  `reason`, `at`) is appended to `reviews/scan-decisions.jsonl`, a file of its
  own so that `reviews/scan.jsonl` keeps one kind of line; the latest line on
  a candidate is its decision. The ledger gets `DEEPENING SCAN <id> DECISION
  C-<n> (<title>) <OUTCOME>: <reason>`. Refused (`SCAN_DECISION_REFUSED`,
  nothing recorded): a scan id or candidate id of the wrong form, a scan
  `reviews/scan.jsonl` does not name or did not accept, a candidate it does
  not list, another outcome, no reason. `queued` also prints `ticket`:
  `title`, `goal` (the problem and the change), `acceptance` (the candidate's
  condition, then the kit's fixed clauses) and `origin: {scan, candidate}`;
  the PM adds the id, paths, estimate, methods and any `riskFlags`. `settle`
  names the undecided candidates of accepted scans in `upkeep.next`, and the
  next brief gives each earlier candidate's decision (a rejected one with its
  reason).
- **Tickets from a candidate.** A ticket's optional `origin` must be exactly
  `{scan, candidate}` (`ORIGIN_INVALID`), name an accepted scan
  (`ORIGIN_SCAN_UNKNOWN`) and one of its candidates
  (`ORIGIN_CANDIDATE_UNKNOWN`) whose decision is `queued`
  (`ORIGIN_NOT_QUEUED`). The distinct ticket ids naming one scan, over the
  archived batch records and the batch being opened, are at most 3
  (`SCAN_TICKETS_OVER`): a split ticket counts twice, a ticket run again under
  its id once, a batch aborted before `after` not at all, since it is not
  archived. A folder under `batches/` whose `batch.json` is not the record
  the kit sealed for that run refuses every ticket with an origin until it is restored
  (`SCAN_TICKETS_UNCOUNTED`): the count would be short. The batch record keeps `origin` on the ticket and declares
  `origin:<scan id>/C-<n>`, which requires the Architect on the paths the
  ticket changed, as a declared-sensitive reason requires Security (the
  generated files are left out unless they are all it changed); the review
  estimate at `before` counts it the same way. A ticket whose earlier runs
  froze an origin, under its id or the id it continues or resumes, must carry
  the same one (`ORIGIN_DROPPED`); an id filed again after its commit is new
  work. This guards against a forgotten field and is no guarantee: the origin
  is the PM's declaration, as a risk flag is, and the kit follows it only
  through the earlier runs it can read (not into another ticket's patch that
  holds a shared file, nor past a commit of the continuing id), and it can
  ask for an origin wrongly when an old `continues` link leads to an id that
  was committed and filed again as a candidate's ticket.

`reviews/scan.jsonl`: the periodic line's fields with `stage: "scan-review"`,
`interval: 50`, `intervalSource: "kit"`, empty `findings`, and `result`,
`candidates` and, for `insufficient-evidence`, `missing` (an attempt not
accepted has `result: null` and no candidates). The brief is kept in
`rw-scan-review-architect.json`. The ledger gets one `DEEPENING SCAN <id>
architect` line per judgment.

## Outside review

[ADR 0011](../../../decisions/0011-router-worker-batch-review.md), amendments
of 2026-12-01 and 2026-12-02. Commits made on the product outside the kit's
batches, read on the PM's demand by the reviewers their paths trigger, under
the rules of a [periodic review](#periodic-review), with these differences.

- **Commits.** Those the sealed batch records in `batches/*/batch.json` froze
  as `outsideCommits` when they opened; those on the product's current branch
  since the newest batch archived on it (as `before` tells them); and those
  the PM names with `--commit <sha>`, a full or abbreviated id, which must be
  on the current branch and not a commit the kit made in a batch. A commit
  made before the first batch is reached only by name. When the commits since
  the newest batch cannot be listed (the product is not on a branch, or Git
  fails), every command that counts them refuses and says why: the periodic
  count, and with it `before`, `periodic-brief` and `outside-brief`.
- **Scope.** For reviewer R: those commits that no outside line of R judged
  (`accepted`, `nothing-to-review` or `not-triggered`), plus the named ones;
  of these, R's brief holds the ones that trigger R (below). With none and no
  outside review open,
  `outside-brief` refuses; with an outside review open, it records
  `nothing-to-review` for R. Each commit is one entry, `commit-<first 12 hex
  characters of its id>`, titled by its subject; the brief names no goal or
  acceptance, and the rules are judged on the files the commit changed, as
  they stand now. A merge's files are those it leaves unlike every parent
  (`git diff-tree --cc`): what its resolution brought, an evil merge's
  additions included; the commits it merges are listed apart. A commit that
  changes no file of its own (an empty commit, a clean merge) is counted with
  nothing to read.
  When nothing is left to read, `nothing-to-review` is recorded, and such a
  line counts as judged for R.
- **Commits before a reviewer was staffed.** `scripts/install-code-reviewer.mjs`
  appends one line for the reviewer it staffs: `outcome: "before-reviewer"`,
  `reviewed: false`, `productHead` (the commit the product was on), `counted`
  (the commits made outside the kit it knew of) and an empty `passed`. It is
  no judgment and no pass, and the ledger says `NOT REVIEWED`. The reviewer's
  outside briefs leave out the commits it counts and every ancestor of
  `productHead`; `--commit <sha>` still brings one in by name.
- **Triggers.** A commit goes to R when its changed paths require R by the
  rule that flags a ticket in a batch ([Review triggers](#review-triggers)):
  the review list as it stands, the kit's part and `profiles/review.json`,
  matched on the paths Git gives for the commit. A commit that changes a path
  an archived batch record froze in `sensitivePaths` requires Security on
  every path it changed, as a ticket granted such a path does. The PM names
  neither paths nor reviewers. No batch freezes the list here, so an
  `outside-brief` that records a brief or a `not-triggered` line first writes
  what the list lost since the newest archived batch froze it to the ledger,
  `OUTSIDE REVIEW <id> <reviewer> REVIEW TRIGGERS REMOVED OR NARROWED since
  the newest batch (owner spot review)`; a refused call writes nothing. With
  no intact archived batch record, no list has been audited and no sensitive
  path declared, so no commit is left out: R's brief holds every commit of its
  scope, with its diff, as before the amendment of 2026-12-02, the brief's
  `Review:` line and stderr say so, and the line keeps no `triggers`. Every
  changed path of a briefed commit is a file to open, not only the paths that
  matched. The commits of R's scope that do not require R are counted with the
  review, kept in its line (`triggers`) and named on stderr by
  `outside-brief`. When no commit requires R,
  `outside-brief` makes no brief and arms no review state: it appends a line
  with `outcome: "not-triggered"`, writes `OUTSIDE REVIEW <id> <reviewer> NOT
  TRIGGERED` to the ledger and prints the line, whose `next` names the commits
  with their first paths. R is not dispatched. Such a commit counts as judged
  for R's outside review and is not passed: it stays in R's periodic scope, as
  a ticket no trigger flagged does, and counts toward the periodic interval.
  A recorded `not-triggered` decision is not made again when
  `profiles/review.json` later widens, as a batch ticket's flags stay those
  frozen at `before`; the periodic review reads such a commit.
- **One brief for many commits.** One brief holds every commit of R's scope
  that triggers R, each `--commit` among them, and one accepted report records
  each of them. The PM asks once, before the push, over all the commits since
  the last outside review, not once for each commit.
- **Diff.** After the commits, the brief holds each commit's patch against
  its first parent (`git diff-tree -p -M`) under the commit's id; the commit's
  entry lists its changed paths before that. Git names a rename and a binary
  file, and their content is not shown. A merge is shown against its first
  parent on the paths it leaves unlike every parent. The section is bounded as
  the diff of a batch brief is ([Review state and brief](#review-state-and-brief)):
  an unchanged line over 1,000 characters is cut and says so, any other long
  line is folded, a carriage return is shown as `␍`, and over 60,000
  characters each path follows in the order of the commits, whole while it
  fits, then by its removed lines, then by a line naming it. The files to open
  and the evidence the judging asks for are as before: the diff shows where
  the change is, and the rules are judged on the files as they stand.
- **Review state.** The first brief arms the review state with `periodic:
  true` and the id `outside-<time>`. A periodic brief is refused while it is
  open, and the other way round. It closes once each reviewer of the kit has
  an outcome under that id; `not-triggered` and `nothing-to-review` are
  outcomes. A reviewer whose `not-triggered` line came before the review
  opened has none under its id: `next` then names it, and its `outside-brief`
  records `nothing-to-review`.
- **Counting.** Each commit made outside the kit that the kit knows of counts
  toward the periodic interval; one an accepted outside line names in
  `passed` leaves that reviewer's periodic scope.

`reviews/outside.jsonl` holds one sealed line per judgment, shaped as a
periodic line with `stage: "outside-review"`, `passed: [sha]`, the
commits the reviewer's accepted report passed, and, since the amendment of
2026-12-02, `triggers: [{sha, required: [reviewer], because: [{reviewer,
trigger | declared, path}]}]`, one entry for each counted commit that changes
a file, with `reviewList`, the digest of the review list that decided. A
commit with an empty `required` triggers no reviewer. `outcome` may also be
`"not-triggered"`: no brief, `briefAttempt` and `briefDigest` null, `scope`
and `passed` empty. An earlier line has no `triggers` and reads as before.
The brief is kept in
`rw-outside-review-<reviewer>.json` (`stage: "outside-brief"`, with the same
`triggers` and `reviewList`), at
`reviews/briefs/<id>/R-<n>.md`, with the heading `# Outside review brief: R,
review <id>, attempt <n>`. The ledger gets one `OUTSIDE REVIEW <id>
<reviewer>` line per judgment.

## The external-reviewer setting

[ADR 0012](../../../decisions/0012-review-dialogue-and-external-reviewer.md),
decisions 15 and 16. `profiles/external-reviewer.json` holds exactly
`schemaVersion` 1, `enabled`, `roles` (reviewers of the kit, each once),
`timeoutSeconds` (60 to 3600, default 900) and `maxPromptBytes` (100,000 to
1,200,000, default 400,000); the numbers are provisional until the fixtures
of decision 24 set them. A missing file means these defaults, with `enabled`
true. Install, the mode switch into Router/Worker mode and `pin-kit.sh` write
the defaults when the file is missing, never overwrite one, and print a line
saying whether the external reviewer is on; `validate-team.sh` fails a file
that is present and not valid. `before` reads the file with the lock held,
refuses the batch with `EXTERNAL_SETTING_REFUSED` when it is not valid, and
freezes the setting and its digest in the batch record as
`externalReviewer`: `{setting, digest}`, where `setting` holds the profile's
five values unchanged plus the kit's `released`, true in this kit, and
`profiled`, whether the running platform has a reviewer permission profile
(only macOS has one). The external reviewer is on only when `setting.enabled`,
`setting.released` and `setting.profiled` are all true; otherwise every review
is internal. A link, a folder or a special file
in place of the setting file is refused like an invalid one. An older batch record has no
`externalReviewer` and reads as before.

## The external reviewer on a machine

ADR 0012, amendment of decisions 18, 19 and 22. The Codex home and the pin of
the executable belong to one machine and one team, and live outside the team
folder and every repository: `~/.ai-team/external-reviewer/<team key>/`, where
the team key is the first 16 hex characters of the sha256 of the team folder's
real path. `~` is the account's home from the user database, not `$HOME`. The
directory holds `codex-home/` (mode 0700), the Codex home the owner logs in to,
and `executable.json` (mode 0600): `schemaVersion` 1, the real `path` of the
native codex binary, its `sha256`, the `version` its probe printed and
`recordedAt`.

- `node kit/scripts/external-reviewer.mjs setup --instance <root> [--codex <path>]`
  runs at an interactive terminal only. It checks the binary as the adapter
  does before a launch (a regular, native executable for this machine whose
  CLI version has an adapter entry), records the pin, creates the home and
  prints the one command the owner runs to log in:
  `CODEX_HOME='<home>' codex login`. The kit never runs, reads or copies that
  login; it checks only that the login file is present. Without `--codex` it
  looks `codex` up on `PATH`; a launcher script is refused, so pass the native
  binary. Exit 0 done, 2 refused, 1 usage.
- `node kit/scripts/external-reviewer.mjs status --instance <root> [--json]`
  prints the pin or why there is none, whether the pinned binary still
  matches, whether the home exists and holds a login file, the setting line
  and what is still to do. It works without a terminal.

A CLI upgrade changes the binary, so the pin no longer matches: run `setup`
again, which replaces the pin and prints the old and new sha256 prefixes.
Until the pin matches and the home holds a login, every review is internal.

## The lock of a command

The lock on the product repository has two kinds of holder. A batch holds it
across commands, from `before` to `after`; so does a disposable launch. A
command holds it for its own length: `commit`, `resolve`, `left`, `abort`'s
removals, a change of limits and a mode switch. A command's lock names its
process (`commandPid` in the lease file). A command that asks for the lock and
finds a command's lock of this team whose process is gone takes it over, under
the same lock file that serializes releases, so of two commands that find one
dead lock exactly one takes it. A lock held by a command that still runs, by a
batch, or by another team is refused, and the refusal says which, with the
process id for a running command. `before` takes over a dead command's lock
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
branch and are named. The rest of what the batch changed is still in the
product work tree: `left` then saves each ticket's work in it as a patch and
takes it out (see "Resuming left work"), and the PM or the owner commits by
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
sandbox ([ADR 0010](../../../decisions/0010-router-worker-second-mode.md),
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

When the write-boundary file is missing or was changed, abort still releases
the lock and removes the record, and says the boundary was not restored: every
subagent write and shell command is then refused until the owner rebuilds it
with `team-mode.mjs boundary` (mode-switch.md, "Rebuilding the write boundary").

A "before" that finds this team's lock with no batch record, or a boundary
that is not closed, refuses and names `abort`.

When the batch is a smoke that ran beside an open periodic review, `abort`
gives the boundary back to that review: `boundary` is `periodic-review-open`
and `next` says so. The same holds for a smoke's "before" that died. A second
`abort`, with no batch open, ends the review.

Its output's `lockReleased` is `true` when it released this team's lock,
`"already-free"` when no lock was held (`after` releases it when it closes a
batch), and `false` when the lock is held by another team or cannot be read.

**A batch `after` closed** ([ADR 0011](../../../decisions/0011-router-worker-batch-review.md),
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
flagged ones every required reviewer passed, stay in the tree.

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
([ADR 0010](../../../decisions/0010-router-worker-second-mode.md), amendment of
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
  When the output ceiling stopped the batch, the proposal is for the share used
  most against its limit: `guardianOutputShare` from the engine's
  `guardianTokens`, or `outputAllowancePerTicket` from the rest per ticket. A
  return without `guardianTokens` gets the allowance, with a `note` that the
  figure includes the Guardian's spend.
  Nothing writes a limit from that list.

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

## Resuming left work

A worker can end without a verdict and leave its work in the product's work
tree: a turn limit, an output ceiling, a halt. Every ticket of a held batch, of
a batch in which no ticket passed, or of a batch the PM aborted, leaves its
work there too, and so does a ticket that did not pass and that `after` could
not set aside; `after` saves the others as `left` would (see "After").
`--start-as-is` keeps that work out of the next batch's commits, so without
this field it could only be committed by hand, unchecked.

**`left --instance <instance-root> [--run <run id>]`**
([ADR 0010](../../../decisions/0010-router-worker-second-mode.md), amendment of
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
ticket}], next}`. `resume` is the value to put in the ticket of the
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
  brief is unchanged: it verifies the work tree as it is.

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
([ADR 0010](../../../decisions/0010-router-worker-second-mode.md), amendment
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
  `dependsOn`, `sharedPaths`, declared risk, methods, lessons, package, its
  own verification commands), and the batch's verification commands are the
  same. `resume`, `replan`, `earlierRuns` and `continues` are not compared,
  nor `readFirst`, which only an exec call reads; the estimate is not sealed;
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

## Packages of one repository

A team whose product repository holds several sub-projects on different stacks
lists them in `profiles/packages.json`, in the team (instance) root. Their
number, names and folders are the project's own. The file is optional: a team
without it has no packages, and every batch runs as before.

```json
{ "schemaVersion": 1,
  "packages": [
    { "name": "server", "dir": "server", "conventions": "profiles/stack/server.md",
      "verificationCommands": ["npm --prefix server test"], "interfaces": ["contracts/**"] },
    { "name": "app", "dir": "app", "conventions": "profiles/stack/app.md",
      "interfaces": ["contracts/**", "schema/tables.sql"] },
    { "name": "schema", "dir": "schema" } ] }
```

| Key | Rule |
|---|---|
| `name` | 1 to 40 letters, digits, dots, dashes or underscores, unique without case |
| `dir` | A folder of the product repository, relative, with no `.`, `..` or pattern, not a link. No two packages' folders contain one another |
| `conventions` | Optional. A file in the team root itself, not under `kit/`, not a link, UTF-8 text of at most 8192 bytes |
| `verificationCommands` | Optional. The commands a ticket of the package runs when it lists none of its own |
| `interfaces` | Optional. Glob patterns of the product (`**/` any folders, `*` and `?` inside one, case ignored, as in the review triggers) naming the files outside the package's folder that it builds against |

`before` reads the file and the conventions files once, after the review list.
It refuses, naming the file and the fix, a file that is not JSON, holds another
key, or breaks a rule above. With the file read, it refuses:

- a ticket's `package` when the team has no packages file, or the name is not
  in it; the refusal names the known packages;
- a ticket whose `paths`, `moves` or `deletes` reach outside its package's
  folder, naming the path: one ticket per package; what two packages share goes
  through an interface file with a ticket of its own and `dependsOn`;
- a ticket whose `readFirst` names a file outside its package's folder that
  no interface of the package matches, naming the path: its brief lets it read
  only the interfaces outside the folder;
- a ticket that would verify with a package command the batch's
  `verificationCommands` do not list, naming it. A ticket with
  `verificationCommands` of its own keeps them, and the package's are not used.

The batch record freezes `packages`: the file's path, the digest of its bytes,
and each package's name, folder and interfaces. Each ticket entry of a package
carries `package: { name, dir, interfaces, conventions: { path, digest } }`
(no `conventions` when the package has none). A ticket without `package` is
repository-wide work: its record entry and its briefs are what they are
without a packages file.

The exec and check briefs of a ticket with a package carry, in the task data,
`package: { name, dir, interfaces }` and a note: work inside the package's
folder; outside it read only the listed interfaces; the conventions below are
this package's and replace the per-stack parts of `profiles/stack.md`; do not
read another package's conventions or code. The text of the conventions file
follows the rules of the brief, headed `Package conventions: <path> (<digest>)`.
Inlining is the guarantee: the right conventions are in the worker's context
without a tool call, and no other package's conventions are named.

`after` matches each ticket's changed paths against the interfaces of the
packages the batch record froze, other than the ticket's own package, not
against the live file. Each match goes into the after record as
`interfaceChanges: [{ ticket, path, readBy }]` (absent when there is none),
into `next`, and into one ledger line per ticket:

```text
<date> BATCH <run> CHANGED AN INTERFACE (owner spot review): <paths> by <ticket>; read by <packages>: file a ticket for each package that must follow, with dependsOn, or record why none is needed.
```

It holds nothing and changes no ticket's status.

**Commands that run in a package's folder.** Every command runs from the
product root, typed exactly as the owner confirmed it; a package has no run
folder of its own. A tool that must run inside the folder is confirmed with the
change of folder in it, as one command: `cd app && <command>`. The hook accepts
that text from the product root or after `cd "<product root>" &&`, and `after`
runs it the same way; the bare command typed from inside the folder is refused.
A tool that takes the folder as an argument (`npm --prefix server test`) needs
no `cd`.

Limits:

- The kit does not stop a worker from reading another package's files. The
  hook guards writes and commands only; the brief tells the worker what to read.
- The exec and check wrappers the switch writes tell a worker to read
  `profiles/stack.md` except when its assignment carries a package. A team
  switched to Router/Worker before this change keeps wrappers that name the
  file without the exception, until the next switch writes them again: there
  every worker still reads the whole file. Keep `profiles/stack.md` to what
  the whole repository shares, and each stack's rules in its package's
  conventions file; nothing checks that split.
- Conventions cost their size in every brief of that package's tickets, exec
  and check.
- A ticket without `package` is not scoped to a folder and gets no package
  conventions. `before` refuses one whose every path, move and deletion lies
  inside one package's folder until it names that package; a ticket that
  reaches into two packages, or outside all of them, runs unscoped.
- One team still has one product repository.
- No seed file is shipped: a team writes `profiles/packages.json` by hand from
  the shape above.

## Plan checks

`before` runs three checks of the tickets, right after their fields are
checked; `rw-batch.mjs plan-check DRAFT.json --instance <instance-root>` runs
the same field checks and these on a draft and writes nothing.

- `suite-order`: a suite-wide ticket comes after every ticket of the batch
  that is neither suite-wide nor depends on it (`dependsOn`, directly or
  through other tickets of the batch). A ticket is
  suite-wide when one of its `paths` matches a pattern of `suiteWide.paths`
  (the glob form of the review triggers) or its goal or acceptance contains a
  word of `suiteWide.words` as a whole word (case ignored).
- `unnamed-reference`: a sentence of the goal or the acceptance that points
  ("here", "this folder", "a later ticket", "later batch", "a follow-up") and
  names no path (a word with a `/`) and no ticket id (the kit's id form with
  a digit and a `#` or `-`); and quoted text in the acceptance that points
  ("this file", "that section", "here", "above", "below"). It has false
  positives: it only ever hints.
- `read-first-missing`: a `readFirst` path that is not a file of the
  product's work tree, and that no earlier ticket of the batch names in its
  `paths` (a folder grant covering it counts) or `expectedPaths`, since an
  earlier ticket may create it. A path the kit cannot look up (a link loop, a
  folder it may not read) and one a link takes out of the work tree count as
  no file of the product. It is in the record only when a ticket has
  `readFirst`, and it applies only when the product root is known as an
  absolute path: `before` reads it from the mode profile, and `plan-check`
  too; when the profile cannot be read the rule stays in the output with
  `applied` false. It only ever hints.
- `no-other-file`: an acceptance item that says only that no other file
  changes ("No other file is changed", "no other files are modified",
  "nothing else changes"), named by ticket and item number. The kit proves
  that itself (a write outside the ticket's paths is not committed) and the
  checker cannot, so the item would hold the ticket as unproven: drop it. It
  is in the record only when a ticket has such an item. It only ever hints.

The team's `profiles/plan-checks.json`, optional:
`{"schemaVersion": 1, "suiteWide": {"paths": [...], "words": [...]}, "rules":
{"suite-order": "refuse", "unnamed-reference": "hint"}}`. A mode is `off`,
`hint` or `refuse`; `unnamed-reference`, `read-first-missing` and `no-other-file` take `off` or
`hint`. Without the file or the key, `suite-order` is `hint` when `suiteWide`
is given and `off` otherwise, and the others are `hint`. A file that is not valid JSON or
not this shape refuses the batch (`BATCH_REFUSED`), naming the file and the fix.

A finding of a rule in `refuse` mode refuses the batch with
`PLAN_CHECK_REFUSED`; a hint never refuses. The record keeps `planChecks:
{<rule>: {mode, applied, findings: [{ticket, text}]}}`; `applied` is false
when the mode is `off`, the rule found no ticket to judge, or `read-first-missing` has no product root. `kit-measures.mjs` counts,
per rule, over the batches whose record holds it, the batches where it applied, those with a finding and the findings:
the evidence for moving a rule from `hint` to `refuse`.

`plan-check` prints `{planChecks}` in the same shape. Its exit codes are a
contract: 0 no finding or hints only, 1 a rule in `refuse` mode found
something or `before` would refuse the fields of the draft, 2 wrong arguments, a draft that cannot be read (not JSON, or a
ticket without an id, a goal, acceptance or paths) or a malformed
configuration. With exit 1 it prints one line per finding on stderr,
`PLAN_CHECK_REFUSED <rule> <ticket>: <text>`, which no other outcome prints,
and one line per field problem, `BATCH_REFUSED <the reason before gives>`,
also for a ticket the rules cannot read (exit 2).
A draft that passes is complete: a readable sample with only some of the fields exits 1.
Checks that need the product, the lock or the owner's confirmations stay with `before`.
The draft may come before or after `--instance <instance-root>`, so the
command serves as the check of a lesson clause (`docs/lessons-enforced.md`),
which appends its sample last.

## Refusals (`BATCH_REFUSED`)

- The team is not live in Router/Worker mode, a mode switch was interrupted, or
  a batch is already open.
- A ticket is incomplete, or two tickets claim the same file and the later one
  does not share it as `sharedPaths` allows. The message names the tickets and
  the paths.
- A ticket claims a path under `.git` or `.claude`, or grants only folders
  without `expectedPaths`. A ticket whose grants cover a `sensitivePaths` entry,
  or that carries a `riskFlags` entry, is not refused: `before` records it as
  declared-sensitive and `after` flags it for Security whenever it passes with
  changes.
- The product repository is on a default branch, not on a branch, has a Git
  operation in progress, or has uncommitted changes (the first ten paths are
  listed), or changed while the batch was being prepared.
- The lock is held. If this team holds it with no batch open, the message names
  `abort`.
- A verification command is not among the commands the owner confirmed for
  the team. The message names the commands and the `team-mode.mjs limits` call
  that adds them.
- A ticket's `resume` patch is not a file of the team's folder, or is not a
  patch of edits and new files inside the ticket's `paths` that applies on the
  product's HEAD (see "Resuming left work").
- A ticket that ran before carries no `replan`, or the one its latest run
  froze; a ticket that never ran carries one (see "Earlier runs of a ticket").
- The batch cannot be frozen: an estimate above the authorization, a roster that does not staff the three workers.
- A rules file of the workers is missing, a link or a folder in the team root,
  or reached through a linked folder (`WORKER_RULES_MISSING`); or it is empty,
  not UTF-8 text, over 16384 bytes or holds a line that begins as the section's
  marker lines do (`WORKER_RULES_INVALID`). See "The workers' rules".
- The frozen arguments pass 1048576 bytes (`ARGS_TOO_LARGE`): move tickets to
  a later batch, or shorten the rules files.
- A reviewer's call is estimated to reach `authorizationPerReviewerCall`
  (`REVIEW_OVER_AUTHORIZATION`): move flagged tickets to a later batch (see
  "Reviewer call estimate").
- The launch preflight or the isolation check does not pass.
- `profiles/plan-checks.json` is not valid (see "Plan checks").

The limits not being the ones the ledger binds is refused with its own code,
`LIMITS_NOT_BOUND`, and a ticket whose runs without a commit reached the cap with
`TICKET_ATTEMPTS_EXHAUSTED`, and a previous batch not yet merged or abandoned
with `PREVIOUS_BATCH_UNDELIVERED` ("Delivery after settle"). A plan check in `refuse` mode that finds something refuses with `PLAN_CHECK_REFUSED` ("Plan checks"). `commit` and `review-brief` refuse a failed
push-gate check with `PUSH_GATE_FAILED` ("The push-gate check"), and `after` and `commit` refuse a
verification environment changed since `before` with `VERIFICATION_ENV_CHANGED`
("The verification environment").

## Not covered

- **Resuming an open batch across kit versions is not supported.** A batch or
  launch opened by an earlier kit is finished with that kit, or aborted and
  opened again; a plan without `acceptanceCount` is refused, not run without
  clause verdicts.
- **No command refuses a run the PM did not attest** at the reconciliation
  step. The Guardian of a batch is told the attestation follows; a PM that
  leaves `--monitoring` out leaves no line. `settle` and `rw-batch.mjs
  monitoring` then show the run as `missing`: no one attested it, which says
  nothing about whether a stop occurred. The attestation is the PM's word: the
  kit reads its coverage and does not check it.
- **A batch the engine ran and `abort` cleared before `after`** is not
  settled and does not hold the next batch: `abort` leaves no archive for it,
  and the kit cannot tell whether the engine ran. Its ledger line says only
  that the batch was aborted and that nothing about the work was checked.
- **`commit` does not wait for the settlement**; the next `before` does. The
  mark "not metered" is the PM's word: the kit records the reason and does not
  judge it. The owner reads those lines at the spot review.
- **The meter is trusted.** `settle` checks that the transcripts carry the
  frozen briefs and are in the engine's order, not that they are the real ones.
  The run is told by the id in the Guardian's brief (the user's request, which
  the runtime puts first in each transcript, is not read), which is the engine's
  own wording: an engine that words it differently makes `settle` refuse, and
  the tests read that wording from the real engine.
- **Two runs of one id in one session** are refused by `settle`: the same
  batch record run twice, or a `runId` written in BATCH.json and used again
  after an `abort` that made no archive.
- **A run whose Guardian left no transcript** cannot be settled: nothing names
  it.
- **`settle` at the same moment as `commit` or `abort`** can lose its record
  in the instant the archive is made; the ledger line is then the only trace,
  and `settle --run <run id>` writes it again.
- **The authorizations are those of the batch record**, which `before` froze
  from the team's limits. `settle` does not read the limits again.
- **What a confirmed command does is not bounded.** The list bounds which
  commands a worker starts, not what they write: a test runner writes its
  caches, and a script named in the list does whatever it holds. A worker that
  may write a file the command runs can change what the command does; the
  after-run check and the commit plan still judge every changed path.
- That the runtime skips the permission prompt on the hook's decision is taken
  from Claude Code's documentation, which also says a `deny` or `ask` rule in
  the settings still applies, and that no decision approves "actions no mode
  auto-approves".
- **A hook that cannot run decides nothing.** If the hook's file is missing or
  fails to load, the runtime sends the call to the session's own permissions.
- **The list is as protected as the other limits** (see "What decides the
  limits"). An edit of the boundary file by hand is not prevented; an edited
  boundary is refused by the hook and reported by `after` only if its digest
  was not recomputed.
- **The hook log keeps the text of a worker's refused shell command** (at most
  300 characters), so that `after` can report it. Values that look like
  secrets are replaced by `<redacted>` first: a `NAME=value` whose name holds
  TOKEN, SECRET, PASS, KEY, AUTH or CRED, an `Authorization`, `Cookie` or
  `X-Api-Key` header, credentials in a URL, and any run of 32 or more
  letters, digits or `+_=-` (a path keeps its slashes). A secret in another shape is still kept in
  `.claude/rw-write-boundary.log.jsonl` and in the record.
- **The briefs and the shared disciplines still speak of a free shell**: an
  environment prefix before a command, `git diff` to report a change. Those
  calls are refused in a batch.
- **Only the three workers are bounded.** The PM's session and the governance
  roles keep the shell their own permissions give them.
- **A review's Reads are credited from their input, not from what the tool
  returned.** A range larger than the brief prescribes, or a plain `Read` of a
  long file, can be cut by the tool (Claude Code, seen in 2.1.332, returns a
  `Read` over its output token cap as a first page, without an error) and is
  still credited with all the lines its input names. A line longer than the
  Read tool shows is cut without trace, so a file whose single line exceeds
  what the tool returns counts as read. Lines are counted as newline
  characters. A media file is credited after one `Read` however much of it the
  tool showed, a PDF read with `pages` included; the media extensions are the
  kit's list, not read from the tool, and a file is media when its leading
  bytes match (a notebook when it parses as JSON), whether or not the rest of
  it is well formed. A text file with a NUL
  byte past its first 8,000 bytes is still text. A UTF-16 text file has NUL
  bytes and is classed binary: its content is never read and its diff says
  only that binary files differ.
- **A text file over 256 KB is not read.** It is judged from its diff as the
  brief shows it, which over the cap may be its removed lines or only its
  counts; its unchanged part is not read, and a rule resting on it is reported
  not-checked. A ticket whose only flagged file is such a file, with no diff
  shown, can get every rule not-checked, which refuses the report.
- **Dispatches the review does not see**: a transcript deleted or moved before
  judging; one in a session under another configuration folder; one whose
  meta file does not name the wrapper; one whose first user entry does not
  hold the brief's heading as a line; one made after the transcript that
  brought a verdict, which is never judged nor metered; the dispatch of a
  brief made again under one of B1's exceptions (a failed command, a pinned
  path changed); those of a batch aborted before they were judged; and a
  periodic review aborted and briefed again, whose new period id leaves the
  earlier dispatch unjudged (a periodic review gates no commit). Transcripts
  with no `timestamp` are ordered by path. Like the records, this detects a
  careless PM, not a deliberate one.
- **The periodic review reads files as they stand, not each commit's diff.** A
  path a later ticket changed again is read in its later state, and a path
  deleted since is not read.
- **`abort` weighs only the reviewers `after` required.** An elective review
  (`review-brief --ticket`) is not weighed: a ticket that only an elective
  reviewer rejected stays in the work tree after `abort`.
- **The commits made outside the kit are told by the archive's end commit**,
  which a PM session can rewrite with the archive. A branch rebuilt since the
  last archived batch counts every commit no archive holds, rewritten kit
  commits included. A branch with no archived batch is not compared.
- **Earlier runs are told by id, by `continues` and by the saved patch a ticket
  resumes.** The same work filed under a new id and done again from nothing,
  with no `continues`, starts a new count: the kit cannot tell it from new
  work, and the field is the PM's to fill. Links are followed back only: an
  earlier id filed again after the work went on under a new one carries its
  own runs, not those of the tickets that continued it. So does a copy of a saved patch edited outside `left/` and
  `reviews/held/`. A run that was not committed although the work later landed
  under another id still counts. A batch aborted before `after` is not
  archived and is not counted, nor is an archive whose batch record cannot be
  read, and an archive whose after record cannot be read counts as no earlier
  run. The archives are files a PM session can rewrite.
- **A replan is checked for presence, not for soundness.** The kit checks that
  a ticket that ran before carries three one-line texts and that they are not
  those of its latest run; a change of one word passes. Whether the cause is
  the real one and the change answers it is the PM's judgment, and the owner's
  at the spot review.
- **A rejection counts by its id and by the held patch it resumes.** The same
  work filed again under a new id and done again from nothing, or resumed from
  a copy of its saved patch edited outside `reviews/held/` and `left/`, is new work and is
  not counted with the earlier ticket. An escalation still blocks by the
  escalated ticket's id and paths, not by the ids it was counted with: an
  escalated ticket that changed a file most tickets touch blocks every ticket
  on that file until the owner acknowledges it.
- **`left` saves what `after` recorded as each ticket's changes.** A path a
  ticket changed that `after` could not see (a Git-ignored file), or one
  changed by hand since, is named as no ticket's work and left. On an older
  batch (`--run`), it saves only what that batch's `after` recorded. A removal
  that fails part-way leaves part of a ticket in the tree: its patch holds all
  of it, and the PM discards the rest.
- **The brief's verification runs without the lock.** Nothing else starts while
  the batch is in review, but the PM's own session can still change the product.
- **A process id is taken for the command or the `after` it names.** A lock
  or a claim whose process id was given since to another program reads as
  still running: the command and `abort` refuse, and the refusal says how to
  clear it by hand. The lock is a file in the product's Git directory; a
  command on another host that shares it is judged by a process id of this
  host. A claim of an earlier kit names no process, and `abort` does not wait
  for it.
- **`after` sets aside the work of a ticket that did not pass only when it
  would verify.** In a batch another finding holds, or one in which no ticket
  passed, that work stays in the work tree until the PM runs `left`. A ticket
  that did not pass is never flagged, whatever paths it changed: its work is
  reviewed when it comes back as a `resume` and the triggers flag it there.
- **A patch `after` saved and the PM brought back to the tree** is not saved
  again by `left` once the PM edited it: the patch is never written over, so
  `left` leaves that ticket in the tree and says so.
- **The kit runs no command on a tree that holds more than the planned
  commits.** A path outside every ticket, or a batch started as is, is enough:
  `VERIFICATION_NOT_RUN` says so, and `commit` refuses the tree until the PM
  runs the commands itself and commits with `--not-verified` and the reason.
- **A verification command that writes a file Git does not ignore outside
  every ticket** (a cache) gets `VERIFICATION_NOT_RUN` in every batch: the
  path is in the tree at the first batch and, once that batch is started as
  is, counts as changed before the next. No command of the kit clears it.
  The owner ignores such paths in the product's `.gitignore` to get the
  verification; `next` says so.
- **Git-ignored files a worker wrote are invisible**, inside or outside the
  tickets' paths. ADR 0010 tolerates ignored build output; nothing compares it
  with the state before the batch.
- **Not tried:** commit signing, LFS or clean filters, sparse checkout, linked
  worktrees.
- **The default branch is recognised by name**: every remote's default,
  `init.defaultBranch`, `main`, `master`. A repository with no remote whose
  default branch has another name (`develop`) is not recognised.
- **A faked terminal, a faked test context or a forged ledger line is not
  detected** (above); nor is a forged acknowledgement line that carries the
  escalation's digest.
- **The estimated output** the engine is told is half the ceiling. It is a
  figure the kit sets so that the engine's own checks on the ceiling hold; it
  is not a forecast.
- **The Guardian's estimate** at settlement is the authorization of one ticket.
  ADR 0010 sets the Guardian's share of the output ceiling only.
- **The hook must be loaded** in the PM's session. The command checks that it
  is registered and that its file exists, not that the running session read it.

**Not covered by resolve.**

- A ticket held because a verification command failed is patched from the tree
  as the commands left it: if a command edited that ticket's files, the patch
  carries the command's edit with the worker's.
- A command that deletes or rewrites a path left uncommitted by `after`, or a
  path that was there before the batch (start as is), is not recorded; the next
  `commit` then refuses because the product changed, and the batch is aborted.
- A `resolve` that dies after its ledger line and before its record writes a
  second `RESOLVED` line when it is finished.
- A `dependsOn` on a ticket of an archived batch is checked by `before` (the id
  exists) and followed by escalations, nothing more: the kit does not check at
  `commit` that the archived ticket was committed.
