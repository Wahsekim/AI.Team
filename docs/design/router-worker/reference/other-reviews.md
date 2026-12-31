# Periodic, deepening and outside reviews

## Periodic review

[ADR 0011](../../../../decisions/0011-router-worker-batch-review.md), decision 7.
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
  `nothing-to-review`. A refused attempt counts nothing. A review in parts is
  counted when its last part has one ([A review in parts](#a-review-in-parts)).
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
  archived batch still runs. It closes when each due reviewer has an outcome
  under its id. A reviewer that has one and is due again, for commits made
  since, is not listed: those commits stay counted, and `before` asks for the
  next periodic review once this one is over. `abort`
  ends it when no batch is open; the review is then still due.
- **A smoke batch beside it.** A batch whose one ticket is `SMOKE-<n>` and
  writes only a smoke note ([smoke.md](../smoke.md), "The steps") opens, runs and
  settles while the periodic review is open. Any other batch waits. The
  boundary of the smoke keeps the review's id and reviewers in `suspended`, and
  the hook bounds those reviewers all along.
  When the smoke closes, is aborted or could not start, the boundary is the
  review's again, byte for byte. The smoke's commit enters neither the count
  nor a brief. `periodic-brief` and `periodic` refuse while the smoke is open; a
  reviewer dispatched before it is judged after it. `before` refuses a `runId`
  that is the review's id, in any case of its letters, and the id of any
  finished periodic, outside or scan review: the batch's briefs would replace
  the ones that review keeps. An open outside review or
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
  `tokens` is input plus cache creation, summed over the call's turns. The
  figure in the harness's completion notice is another quantity: the size of
  the agent's context at its last turn. Each time the prompt cache lapses, the
  whole context is written and counted again, so `tokens` can be several times
  the notice. The ledger line gives the turns, the cache rebuilds (an
  estimate: a compaction that shrinks the context counts too) and the last
  context beside `tokens`. A meter file made before the meter reported them
  prints `tokens` alone.

`reviews/periodic.jsonl`, one sealed line per judgment: `{schemaVersion: 1,
stage: "periodic-review", id, reviewer, attempt, briefAttempt, briefDigest,
interval, intervalSource, outcome: "accepted"|"refused"|"not-obtained"|"nothing-to-review",
counted: [sha], scope: [{ticket, runs, shas}], refusals, transcript: {file,
digest, agentType}|null, reportDigest, tokens, authorizedTokens, overrun,
findings: [{ticket, shas, verdict, fails, finding, fix?, control?}], at,
digest}`. A line changed by hand refuses `before` and
the periodic commands. A last line that a write did not finish refuses them
too, and the refusal names the recovery: remove that line, and the review it
was recording becomes due again. A ledger that is there and cannot be read
(`periodic.jsonl` or `outside.jsonl`, from which the count is derived) refuses
`before` and is named; an unreadable `periodic.jsonl` also refuses
`periodic-brief` and `periodic`. Only an absent ledger is an empty one. An
unreadable `scan.jsonl` refuses the scan commands and holds no batch.
The brief is kept, sealed per attempt, in `rw-periodic-review-<reviewer>.json`:
`{id, reviewer, wrapper, attempt, briefDigest, madeAt, interval, intervalSource, counted,
tickets: [{id, runs, shas, changedPaths, flaggedFiles, content, links}], ruleIds,
adrs, retryReason?}`. The ledger gets one `PERIODIC REVIEW <id> <reviewer>`
line per judgment.

### A review in parts

One reviewer call has room for so much material. When the files a periodic
review has to open are over that room, the kit makes the review in parts. A
ticket is never divided. A review that fits is one brief, made and judged as
above, and nothing says parts.

- **Why.** Measured on a deployed instance, over four periodic reviews at
  interval 50: one call read 40 to 49 tickets and spent 0.7 to 1.27 million
  tokens against an authorization of 386,000. Its context was cut back three
  times, each time from between 235,000 and 320,000 tokens to about 100,000. What the
  reviewer read first was no longer in its context when it wrote its verdict,
  and every evidence rule still passed.
- **Estimate of a part.** 0.3 tokens for each byte of text the reading rule asks
  to open (300,000 tokens per megabyte of ranged Reads), 5,000 tokens for each
  media file, and the part's brief, as it is written, at 4 bytes per token. A path that
  several tickets of the part changed counts once. A file that is not opened
  counts nothing.
- **Cap.** The smaller of half of `authorizationPerReviewerCall` and 150,000
  tokens. Both numbers below are constants of the kit
  (`src/router-worker/review-periodic-parts.mjs`), and no setting changes them.
  - 150,000 comes from deployed measurements: it leaves room for the turns of
    the call below the 235,000 tokens at which the first context was cut back.
  - 5,000 per media file is a provisional estimate, not measured, to be
    calibrated.
- **Packing.** The tickets are taken in commit order. Each goes to the part where
  it adds least among those it fits in, and opens a new part when it fits in
  none. A single ticket over the cap is a part of its own, flagged `oversized`.
  One reviewer still reads it whole. A review of one such ticket is a plan of one
  part, sealed, briefed and judged as any other part. When the authorization is so
  small that the fixed text of a brief is over the cap, each ticket is an
  oversized part.
- **The plan is sealed once.** The first `periodic-brief` of the review appends a
  line with outcome `planned` to `reviews/periodic.jsonl`: `{..., outcome:
  "planned", briefAttempt: null, interval, intervalSource, authorization, cap,
  parts: [{number, counted: [sha], scope: [{ticket, runs, shas, changedPaths}],
  estimate, oversized?}], excluded: [sha], digest}`. `excluded` holds the counted
  commits that no part reads: those R's triggered or outside review passed, and
  those that change no file. The line's digest names the plan. The line judges
  nothing and counts nothing.
- **Count and due.** The commits of a plan are counted together, once each part
  has an outcome. Until then R is due, whatever the interval or the number of
  commits has become, and also after an `abort`. `before` says that the review is
  unfinished and how many parts are left. This is read from the lines. No flag
  is stored.
- **Commands.** `periodic-brief --reviewer R` writes one brief for each part with
  no outcome and no dispatch to judge, prints the list of parts (tickets,
  estimate, oversized) and one prompt per part. Dispatch each prompt to a new
  reviewer. The parts of one reviewer may run together. Judge each with
  `periodic --reviewer R --part <k> ...`, or `periodic --no-answer "<reason>"
  --reviewer R --part <k>`. Without `--part`, with an unknown one, or with one
  that has an outcome, the command refuses and prints the parts with their state.
  A transcript that carries the brief of another part, by its heading or its
  file, is refused before anything is recorded. No attempt is used, and the
  refusal names the part it belongs to and the command that judges it.
- **Taking a review up again.** `periodic-brief` uses the unfinished plan, under
  the open period id or a new one. It applies the reading rule to the sealed
  paths as they stand now and estimates the part again. A part that grew over the
  cap is flagged and is not divided. A commit that no branch reaches any more
  keeps its sealed paths. Commits made since the plan wait for the next review.
- **Names of a call.** The briefs of one reviewer under one period id are
  numbered together: part 2 may have `R-2.md` and, after a refusal, `R-4.md`. The
  ledger line prints that number as the attempt, `(part 2 of 3, attempt 4)`, and
  the lifecycle entry uses it. In the line, `briefAttempt` is that number,
  `attempt` counts the attempts at the part, across period ids, and `part` is
  `{number, of, plan}`.
- **Not obtained.** Two failed attempts at a part make that part `not-obtained`.
  The other parts go on and no batch is stopped. The ledger and the end of the
  review name the tickets that no accepted part covered.
- **Cost.** Each dispatch is one call, compared with the authorization frozen in
  the plan. The dashboard counts the dispatches and shows the total of each review
  in parts.
- **Known loss.** A part does not see the tickets of another part. Two changes in
  different parts that share no file and together make a dependency cycle are not
  seen. The [deepening scan](#deepening-scan) does not cover this: it looks for
  modules to deepen and leaves departures from the architecture out.

## Deepening scan

[ADR 0011](../../../../decisions/0011-router-worker-batch-review.md), amendment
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
  ([role skills](../../../role-skills.md)); the wrapper's reading list; the
  modules (top-level product directories, a root file being its own) the
  counted commits changed, each with the number of tickets that touched it and
  its files, most touched first (the 30 most touched modules, 20 files of
  each, and a count of the rest); the ADRs of the review list, named only so
  that settled decisions are not raised again; and the last 30 candidates of
  earlier accepted scans, each with the PM's current decision (see
  Decisions) or its delivery, and marked as data, not instructions. It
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
  the PM adds the id, paths, estimate and any `riskFlags`. `settle`
  names the undecided candidates of accepted scans in `upkeep.next`, and the
  next brief gives each earlier candidate's decision (a rejected one with its
  reason). A candidate that a committed ticket names in its `origin` is listed
  as `delivered by <ticket id>` instead of `queued`; a later decision follows
  it. The tickets are those the scan counts, so one whose delivery was recorded
  `abandoned` delivers nothing. A ticket with no `origin` is not found.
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

[ADR 0011](../../../../decisions/0011-router-worker-batch-review.md), amendments
of 2026-12-01 and 2026-12-02. Commits made on the product outside the kit's
batches, read on the PM's demand by the reviewers their paths trigger, under
the rules of a [periodic review](#periodic-review), with these differences.

- **Commits.** Those the sealed batch records in `batches/*/batch.json` froze
  as `outsideCommits` when they opened; those on the product's current branch
  since the newest batch archived on it (as `before` tells them); and those
  the PM names with `--commit <sha>`, a full or abbreviated id, which must be
  on the current branch and not a commit the kit made in a batch. When the
  commits since the newest batch cannot be listed (the product is not on a
  branch, or Git fails), every command that counts them refuses and says why:
  the periodic count, and with it `before`, `periodic-brief` and
  `outside-brief`.
- **Before the first batch on a branch.** The switch or install that takes a
  team live records the commit the product is on, as `reviewsFrom: {commit}`
  in `profiles/team-mode.json`; `commit` is null when the product has none yet.
  While no batch is archived on the current branch, every commit of the branch
  that this commit does not hold is an outside commit, less those a batch made
  or already named. The first batch freezes them in its `outsideCommits`. A
  packed team comes back with the start it had. When the branch was rebuilt and
  no longer holds the start, the commits that replaced it are counted too. When
  the two share no history, or Git no longer has the start, every command that
  counts refuses: check out a branch that holds it, or set `reviewsFrom.commit`
  to the commit that replaced it. A team that went live before this record
  existed has no start, and none is guessed. Its commits before the first batch
  on a branch are reached only with `--commit`. `before` says so, until a batch that said it is
  archived, in the receipt and the batch record (`notVouchedFor`) and in the ledger, with the
  last such commit and the command.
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
  rule that flags a ticket in a batch ([Review triggers](review-routing.md#review-triggers)):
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
  the diff of a batch brief is ([Review state and brief](review-routing.md#review-state-and-brief)):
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
  records `nothing-to-review`. While the review is open, `before` refuses and
  names each reviewer that has no outcome yet, with the command it waits for:
  `outside-brief` when it has no brief waiting, `outside` when it was briefed
  and not judged. The refusals of an open periodic review and of an open
  deepening scan do the same. The `outside-brief` of an outside review is listed
  with and without `--commit <sha>`. The plain form reads the commits the kit
  finds by itself, and records `nothing-to-review` when it finds none. The form
  with `--commit` adds the commit it names. Name each commit of an earlier
  `--commit` brief of this review again, by the id it has now, for every reviewer
  that is to read it. This holds however the review was opened, and after a failed
  attempt too.
- **One call for the reviewers with nothing to review.** `outside-brief` with
  no `--reviewer` works while an outside review is open. For each reviewer with
  no outcome and no brief waiting, it applies the rule of that reviewer's own
  `outside-brief` to every commit in this review's briefs and lines, to the
  commits the kit finds and to each `--commit`. It records `not-triggered` or
  `nothing-to-review` for a reviewer that no commit requires. It makes no brief.
  A reviewer that a commit requires stays open and is listed in `toBrief` with
  its commits and its exact `command`. That command names with `--commit` each
  commit the plain form would leave out. `withoutThem` is then the plain form,
  for a commit that this reviewer is not to read. When a commit of the review is
  no longer on the branch, after an amend for example, the call refuses and
  records nothing for that reviewer. Brief each reviewer by name then.
  When an outcome was recorded and its line in `pm-decisions.md` could not be
  written, the refusal gives that line. The same call, run again, adds it once.
- **A damaged brief record.** A review between batches refuses when
  `rw-<kind>-review-<reviewer>.json` cannot be read, or is missing while a brief
  of this review remains in `reviews/briefs`. The refusal names the file and
  records no outcome. Restore the file, or abort the review and brief again.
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

[ADR 0012](../../../../decisions/0012-review-dialogue-and-external-reviewer.md),
decisions 15 and 16. `profiles/external-reviewer.json` holds exactly
`schemaVersion` 1, `enabled`, `roles` (reviewers of the kit, each once),
`timeoutSeconds` (60 to 3600, default 900) and `maxPromptBytes` (100,000 to
1,200,000, default 600,000); the numbers are provisional until the fixtures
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
