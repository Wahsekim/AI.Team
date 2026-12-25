# Kit Measures

`scripts/kit-measures.mjs` reads the archived batches of a Router/Worker team
(`<instance-root>/batches/<run id>/`) and prints how efficiently the kit
delivered. It reads only, calls no model and uses no network.

```bash
node kit/scripts/kit-measures.mjs --instance <instance-root>          # short table
node kit/scripts/kit-measures.mjs --instance <instance-root> --json   # the whole record
```

Exit 0 done, 1 usage, 2 when the instance is not a folder or its `batches`
cannot be listed. An archive with no batches gives every ratio as unknown, its
counts as 0 and its tallies empty.

## What it reads

A record is used only when its own digest holds, it names the run of its
folder and it is bound to that run's `batch.json`; when `after.json` is
trusted, `commit.json` and a metered `settlement.json` must also name it, and
`return.json` is used only when `after.json` seals it. A settlement marked not
metered and `abandoned.json` carry neither binding: each is used on its digest
and its run alone. A record that does not parse, or that fails
those checks, is counted under "damaged records" and left out. A `return.json`
that parses is not counted as damaged when `after.json` itself is missing or
damaged: nothing then says whether it is the run's. The formats are in
`docs/design/router-worker/batch-reference.md`.

A smoke batch is one whose `batch.json` holds exactly one `SMOKE-<n>` ticket,
the ticket `rw-smoke.mjs plan` writes and `rw-smoke.mjs verify` looks for. It
is left out of every measure and counted on its own line. A run whose
`batch.json` cannot be trusted cannot be classified and is counted as
unclassified.

## Each measure

Every measure carries its `value` (null when unknown, with a `reason`), its
`unit`, the `numerator` and `denominator` it came from, and its `coverage`:
how many business runs it could be read from, of all business runs.

| Measure | Definition |
|---|---|
| Delivery tokens per committed ticket | call tokens plus review tokens of the metered business runs, over the tickets those runs committed. Also given apart: call tokens, review tokens, calls per committed ticket. A run counts when its settlement is `batch-settled`, every call has its tokens, every reviewer call was metered, and `commit.json` or `abandoned.json` says what it committed (an aborted run committed the tickets of its `commitsMade`, often none). Calls are every entry of `settlement.json` `calls[]`, the Guardian's included; the tokens of a call a resumed run started again (a `CALL_ABANDONED` finding) are added to the call tokens and to its duty, and are not a call. Unit: `input+cache_creation`, the settlement's unit |
| Output tokens per committed ticket | the engine's own output-token deltas in `return.json` (`workerTokens`, `verifierTokens`, earlier attempts, `guardianTokens`) over the same runs; another unit, not added to the figure above |
| Cache-read tokens per committed ticket | the cache reads of the calls (`cacheReadTokens` of each entry of `calls[]` and of each `CALL_ABANDONED` finding) over the tickets committed, in the runs counted above whose settlement holds them for every call. Another unit, never added to the call tokens. Unknown for settlements made before the kit kept them |
| Upkeep share of tokens | the tokens of the Coach and Auditor dispatches over those plus the delivery tokens (the first row's call and review tokens) of the same period. The period runs, in the order the runs opened (a run that does not say when it opened is left out), from the first metered business run to the latest business run whose `batch.json` holds a good dispatch reading (`readings.dispatches`, [kit-signals.md](kit-signals.md), "The dispatch reading"). Its upkeep is the dispatches of that latest reading numbered at or above the first run's `args.nextLifecycleNumber`; its delivery is the metered runs from the first to that latest run. The lifecycle `Tokens` figure is the PM's harness reading, taken as the same unit as the settlement's. `period` names the first and the latest run and the first entry. Unknown when no run holds a good reading, none is metered up to it, or the first metered run records no `nextLifecycleNumber` |
| Tokens per call, by duty | the call tokens of each duty (`exec`, `check`, `guard`) over its calls |
| First-turn share | the first turn's `input+cache_creation` (`firstTurn` of each call: system prompt, tool definitions, rules and brief) over the call tokens, in the runs whose settlement holds the first turn of every call. Unknown for settlements made before the kit kept it, and for runs settled from a meter that did not read it |
| Turns per call, by duty | the `turns` of each duty's calls (the meter's `uniqueMessages`; a restarted call's turns are added to its duty, as its tokens are) over its calls, in the runs whose settlement holds the turns of every call |
| Runs with a triggered review | business runs whose `after.json` `reviews` names a reviewer |
| Committed tickets under review | committed tickets whose `after.json` `review.required` names a reviewer. A run whose commit names a ticket `after.json` does not hold is left out |
| Flagged tickets by cause | each flagged ticket counted once for each cause in its `review.because`: a trigger id, or `declared <reason>` |
| Unverified tree committed | runs whose `commit.json` committed at least one ticket with `committedTree` `not-verified`, apart by whether it holds the PM's `exception` reason. Over the runs with a `commit.json` and the aborted runs that made no commit: a run aborted after some of its commits has no record of the tree's verification |
| Runs settled as not metered | business runs whose settlement is `batch-not-metered` |
| First-pass rate | tickets a worker ran whose first attempt passed: one attempt, the engine's verification `passed` and after's status `passed`. Check-only and not-run tickets are left out and counted under `excluded`. The others are counted by outcome: `<workerStatus>/<verificationStatus>`, `passed on attempt <n>`, or `after: <status>` |
| Runs the engine halted | runs whose `return.json` `haltReason` is not `count-complete`, counted by the kind of halt its reason starts with |
| Runs archived without commit | runs with an `abandoned.json` |

## By kit commit

Each business batch record names the kit commit it ran on (`kit.commit` in
`batch.json`). A commit is 7 to 64 lowercase hex characters. A record with
no `kit`, or with any other `commit`, is unrecorded. `byKit` in the record
gives one entry per kit commit, unrecorded runs as one entry with `commit`
null, in the order the first run of each opened: `{ commit, runs, firstRun,
lastRun, measures }`. Runs that do not say when they opened come last, by
run id. `measures` holds every measure above, computed over that entry's
runs alone, but the upkeep share. That share is a measure of a period: the
Coach and Auditor dispatches inside it are tied to no run, so they cannot be
told apart by kit. It is given for the whole archive only.
The table prints one line per entry after the measures: the commit's first
12 characters, its runs, and its delivery tokens per committed ticket,
share of committed tickets under review and first-pass rate. Compare
a kit change on these lines, never on the whole-archive figures, which mix
every kit the team ran.

## Deepening scans

`scans` in the record, a block of its own, read from `reviews/scan.jsonl` and
`reviews/scan-decisions.jsonl`; a line whose seal does not hold is left out.

| Measure | Definition |
|---|---|
| Scans recorded | scan lines with a final outcome (`accepted`, `not-obtained`, `nothing-to-review`), by outcome |
| Candidates per accepted scan | the candidates of the accepted scans over those scans |
| Candidates by decision | each candidate of an accepted scan by its latest decision, `undecided` when none |
| Scans at a ceiling | accepted scans with 5 candidates, and scans that 3 distinct ticket ids of trusted batch records name as `origin` |
| Metered scan tokens | the `tokens` of every scan line, attempts not accepted included, with how many lines were metered |

## Plan checks

`planChecks` in the record, a block of its own, read from the `planChecks` each
trusted business batch record sealed when it opened (batch-reference.md,
"Plan checks"). `recorded` counts the batches whose record holds them, over
the business batches; older records hold none.

| Measure | Definition |
|---|---|
| Applied | per rule, the batches where it applied: its mode was not `off` and a ticket was one it judges |
| With a finding | per rule, the batches where it applied and found something |
| Findings | per rule, its findings over those batches |

A rule moves from `hint` to `refuse` on this evidence: batches where it
applied, and no finding that was wrong.

## Outside batches

`outsideBatches` in the record, a block of its own, read from
`agents/lifecycle.md` and `agents/archive/lifecycle-*.md`. A batch owns the
entries right under its `### BATCH` header and the entry of each call of its
reviewers, whose `- Review:` line names an archived run, the open one or a run
a `### BATCH` header names. Every other entry is outside: planning, audits,
coaching, reviews between batches.

| Measure | Definition |
|---|---|
| Tokens outside batches per committed ticket | the `- Tokens:` figures of the outside entries, over the tickets the business runs of the measured stretch committed. The total is `tokens` |
| By role | the same tokens and their entries by the role id in the entry's header, with control characters replaced and cut at 60 characters. The text shows the ten largest groups and one line for the rest, `--json` all of them. Entries that record none are one group, `unlabelled` (`role` null) |
| Entries | how many were counted, are still open, or are calls the external reviewer answered, which hold no kit tokens. An entry that cannot be read is named with why, and its tokens are in no figure |

The window opens at the first business run's `args.nextLifecycleNumber` and
runs to the end of the log. Without that number, a business run or a readable
log the figure is unknown. The first kits wrote no `- Review:` line, so a
batch reviewer's entry of that time looks like outside work. When the first
readable entry with that line lies later in the window, the measured stretch starts
there. The entries before it are given apart in `beforeReviewEntries` and are
in no figure. The runs of the stretch are the run that first entry names, or
else the first run opened at that entry or later, and every run after it.
`period` holds the first run and the first entry of the stretch. A log with no
such line is measured whole.

The figure is given for the whole archive only: an outside entry is tied to no
run, so it cannot be told apart by kit. The Coach and Auditor dispatches here
are in the upkeep share too, so do not add the two. Inside the stretch, a batch
reviewer's entry with no `- Review:` line counts as outside;
`scripts/validate-team.sh` (check 14) warns of a call without its entry.
