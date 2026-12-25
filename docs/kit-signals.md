# Kit Signals

`scripts/kit-signals.mjs` reads the archived batches of a Router/Worker team
(`<instance-root>/batches/<run id>/`) and reports what is out of bounds: each
thing that got worse, with a stable id and a state. It reads only, calls no
model and uses no network. The records it reads, and when a record is
trusted, are those of `docs/kit-measures.md`.

```bash
node kit/scripts/kit-signals.mjs --instance <instance-root>                    # after the last business run
node kit/scripts/kit-signals.mjs --instance <instance-root> --as-of <run-id>   # after that run
node kit/scripts/kit-signals.mjs --instance <instance-root> --json              # the whole record
```

Exit 0 done, 1 usage, 2 when the instance is not a folder, its `batches`
cannot be listed or `--as-of` names no trusted business run of its archive.

## The history

The history is the business runs whose `batch.json` is trusted, in the order
of their `batch.json` `openedAt`, then of their run id. Smoke runs, runs whose
`batch.json` cannot be trusted and a batch with no `openedAt` are not in it. `--as-of <run-id>` is the history up to and
including that run.

## Kit commits

The kits a history ran on are reported beside the signals, never read by
them: no signal, threshold or verdict depends on the kit commit. `kits` in
the record groups the last `WINDOW` runs (`window`) and every earlier run
(`earlier`) by the `kit.commit` of their `batch.json`, in the order each
commit first appears; a run that records none is `commit` null, printed
`unrecorded`. A commit is 7 to 64 lowercase hex characters; anything else
is unrecorded. The line after the header lists both sides with the runs of
each commit. The two sides follow the order of the archive. A signal reads
the runs that hold what it measures, which can reach further back: a duty
no recent run called is judged on older runs, of an older kit.

Each effect the command prints also holds `kits: { before, since }`: the
commits of every run before its `since`, any of which may hold what its
signal was judged against, and of the runs from `since` on. `kitChanged` is
true when the two sides name more than one commit, and the effect's line
then ends with `kit changed: <before> -> <since>`, a side of more than three
commits as a count. `kitUnrecorded` is true when a run on either side names
no commit: that is not known to be another kit, and the line says `kit
unrecorded for some runs` when the other runs name one commit. A verdict across a kit
change does not separate the adoption from the kit change. These fields are
the command's: the effects a settlement seals do not hold them.

## A signal and its states

A signal is `{ id, state, value, bound, since, reported, detail }`, plus
`reason` when its state is `unknown`. `since` is the run at which it opened,
`reported` the value it last had as `new` or `worse`.

The state comes from a fold over the history: at each run, the reading of each
signal and the signals open after the run before give its state. Nothing is
stored, so the same archive always gives the same answer.

| Reading | Open before | State | After |
|---|---|---|---|
| out of bounds | no | `new` | open |
| out of bounds | yes, value worse than when last reported `new` or `worse` | `worse` | open |
| out of bounds | yes, otherwise | `same` | open |
| in bounds | yes | `cleared` | closed |
| in bounds | no | not reported | closed |
| not known | either | `unknown`, with the reason | unchanged |

What counts as worse is the row's own: a count that grew, or a figure past
the value it last reported as `new` or `worse` by the same margin that opened
it. A `same` does not move that value. A signal not
reported is one the history shows in bounds. Missing evidence is `unknown`,
never 0. The command names the signals not reported on an `In bounds:` line
after the others (`inBounds` in `--json`), so each signal the kit computes at
the last run is either printed or named there.

## Each signal

The window is the last `WINDOW` runs that hold the records a signal needs.
The comparison signals judge the window against all earlier such runs, and
are unknown until both hold `WINDOW` runs.

Review tokens are kit tokens. A run whose review the external reviewer
answered stays metered: that review counts 0 of them, and its usage, in the
provider's unit, is in no signal.

| Signal | Reading | Out of bounds when | Source record |
|---|---|---|---|
| `method-not-selected` | consecutive latest batches that record method choices in which no ticket chose a method. A batch that records none is skipped. A longer streak is the same signal, never worse | above `METHOD_STREAK_BOUND` | `batch.json` `tickets[].methods` |
| `tokens-per-ticket-exec`, `tokens-per-ticket-check`, `tokens-per-run-guard` | for each duty present, its call tokens in the last `WINDOW` metered runs that called it, against the earlier runs that called it: per committed ticket for `exec` and `check`, per run for `guard`, since the Guardian runs once per run whatever the batch holds | above the earlier figure by more than `TOKEN_RISE` of it | `settlement.json` `calls[]` and `CALL_ABANDONED` findings; `commit.json` or `abandoned.json` |
| `turns-per-call-<duty>` | for each duty with turns on record, the turns of its calls (a restarted call's turns are added, as its tokens are) over its calls, in the last `WINDOW` metered runs whose settlement holds the turns of every call of the duty, against the earlier such runs. Cache reads grow with turns and are outside the kit unit, so this is where they show. No row for a duty no settlement holds turns of | above the earlier figure by more than `TOKEN_RISE` of it | `settlement.json` `calls[]` and `CALL_ABANDONED` findings, `turns` |
| `unverified-commit` | runs of the last `WINDOW` that committed a `not-verified` tree without an `exception` | above 0 | `commit.json` `verification` |
| `not-metered` | runs of the last `WINDOW` settled as `batch-not-metered` | above 0 | `settlement.json` `stage` |
| `review-rate` | share of committed tickets under review in the window; `detail` names the causes whose share grew | above the earlier share by more than `REVIEW_RISE` | `after.json` `tickets[].review`; `commit.json` |
| `first-pass-rate` | share of tickets a worker ran that passed on the first attempt in the window; `detail` names the recorded outcomes of the others | below the earlier share by more than `FIRST_PASS_DROP` | `return.json`, `after.json` |
| `context-budget:<key>` | for each read set any batch of the history measured, its estimated tokens and budget in the context reading of the batch at hand only (below). A set the reading does not hold is in bounds, with a `detail` that says it is no longer measured | tokens above the budget; worse past the value last reported by more than `CONTEXT_RISE` of it | `batch.json` `readings.context` |
| `tokens-per-dispatch:coach`, `tokens-per-dispatch:auditor` | for each role, the mean tokens of its last `WINDOW` dispatches against the mean of all its earlier ones, in the dispatch reading of the batch at hand only (below); `detail` names the last `WINDOW` entries and their tokens. Unknown until the reading holds 2 x `WINDOW` dispatches of the role | the mean of the last `WINDOW`, rounded to a token, above the earlier mean by more than `TOKEN_RISE` of it | `batch.json` `readings.dispatches` |

### The context reading

`before` takes one context reading as the batch opens and seals it in
`batch.json` as `readings.context`: `{ sets: [{ key, tokens, budget }] }`, or
`{ problem }` when none can be taken. It runs the serving kit's own
`scripts/measure-context.sh` on the team root, with a time limit, an output
limit and only `PATH` and `HOME` of the caller's environment, and keeps each
set's `TOTAL` line. The keys are `pm` (PM wake
set), `runbook` (Router/Worker runbook), `duty:<duty>` (a batch duty read
set) and `wrapper:<path>` (a worker read set). `RESULT:
CONTEXT-BUDGETS-OK` and `CONTEXT-BUDGET-EXCEEDED` are readings;
`CONTEXT-MEASUREMENT-INCOMPLETE`, a `FAIL - ` line before any set, a set the
kit has no key for, a set measured twice, no `RESULT` line, a timeout or a
script that cannot run give a `problem` of one line. A reading never refuses
a batch. Sealed in the record, the same batch always gives the same reading.

A batch whose reading has a problem, that holds none, or whose sealed sets
are not each one key with its tokens and budget, gives each `context-budget`
signal as `unknown`: an older reading is never used in its
place.

### The dispatch reading

`before` also takes one dispatch reading as the batch opens and seals it in
`batch.json` as `readings.dispatches`: `{ coach: [{ entry, tokens }],
auditor: [{ entry, tokens }] }`, or `{ problem }` when none can be taken. It
reads `agents/lifecycle.md` and every `agents/archive/lifecycle-*.md`, and
keeps each `## [NNN] <Name> (<role id>) - <time>` entry whose role id is
`coach` or `auditor`, or ends in `-coach` or `-auditor`, whose `- Status:` is
`completed` and whose `- Tokens:` is a positive integer (either line may
carry a note after its value), ordered by entry number. The entry number
must be a positive integer: `[000]`, or a number too long to be exact, is left
out. A dispatch found whole twice is kept once, from the active log first; the
one line a rotation leaves of an entry in the active log does not hide the
whole entry in its archive.
An entry still open, or with no usable `Tokens` line, is left out. The
engine's one-line entries under a `### BATCH` header hold neither line and
are not read. A missing or unreadable active log, an archive file that cannot be read or
an archive folder that cannot be listed is a `problem` of one line; a team
with no archive folder has not rotated yet.
A reading never refuses a batch.

A batch whose dispatch reading has a problem, that holds none, or whose list
for a role is not entries in strictly rising order each with positive
tokens, gives that role's signal as `unknown`: an older reading is never used
in its place.

## At settle

`settle` records the signals as of the batch it settles in its settlement,
as `upkeep.signals`, for a metered settlement and for one marked not metered
alike. The history is the archive's, with the batch's own records taken from
where `settle` reads them (the team's root before `commit`, the archive
after) and its settlement the one about to be written. A record the batch does
not have yet, such as `commit.json` before `commit`, counts as missing. A
smoke batch, or one not in the history, records an empty list.

A signal is news for the Coach when its state is `new` or `worse`, or when it
is `same` and no earlier settlement of the history recorded it as open (the
same `id`, `since` and `reported` in its `upkeep.signals`, in the state `new`,
`worse` or `same`). A team that upgrades with a
signal already open is told once, and so is one whose signal grew worse
through a commit made after its batch settled. `unknown` and `cleared` are never news. When one
signal is news, the batch fires one coaching trigger, `SIGNALS`, whose
`detail` lists each as `<id> <state>: <detail>`; it is queued like any other
trigger until a coaching is recorded. `settle` ends its ledger line with
`signals <n> news of <m> open` (open: `new`, `worse` or `same`), and when
coaching is due, `upkeep.next` asks for this command's output in the Coach's
brief.

The owner is asked too. Once the settlement is kept, `settle` records one owner
to-do for each signal that is `new`, `worse` or `same` and has none yet for the
time it has been out of bounds. The owner's answer stands until the signal is
back in bounds and leaves them again (`docs/dashboard.md`, "To-dos the kit
records").

The signals never cost a team its settlement. When they cannot be computed,
`upkeep.signals` is null, `upkeep.signalsProblem` holds the error, and the
ledger line ends `signals not computed: <error>`.

## Effect of an adoption

An adoption (`docs/findings.md`) names the signal a change to the team
targets. The kit then says whether that signal recovered. It reports the
signal going back in bounds; it never claims the adoption caused it.

**What is frozen.** `before` seals the adoptions as the batch opens, in
`batch.json` as `readings.adoptions`: `{ items: [{ id, finding, signal }] }`,
every adoption of every finding in the order of `findings.json`, `{ items: [] }`
without the file, or `{ problem }` when the register cannot be read. Nothing
is read from `findings.json` afterwards, so the list of adoptions a batch
judges is fixed when it opens. The verdicts are not: they are as of the
records at that settle, like the signals. A batch settled before its `commit`
and again after it (`settle --run`) reads its own records anew, and a verdict
can change. A reading never refuses a batch.

**Statuses.** At a run, the adoption's signal is `open` when the fold holds it
open after the run, `unknown` when the kit computes no signal of that id there
or its state is `unknown`, and `quiet` otherwise. `now` takes the status at the
last run, where an `unknown` reading is `unknown` even while the signal is held
open. `before` takes it at the run just before the adoption, where a signal
held open is `open` even when its reading there is `unknown`.

**Measurements.** A verdict matures in the signal's own measurements, never in
runs. `size` is how many measurements the reading at the last run is judged
on, and `fresh` how many of them come from after the adoption:

| Signal | `size` | Fresh when |
|---|---|---|
| `method-not-selected` | `METHOD_STREAK_BOUND` + 1: the last batches that record the method choice, as many as a streak needs to open | the batch opened at or after `since` |
| `tokens-per-<per>-<duty>`, `turns-per-call-<duty>`, `review-rate`, `first-pass-rate` | `WINDOW`: the last side of the comparison, counting only runs that hold the figure | the run opened at or after `since` |
| `unverified-commit`, `not-metered` | the runs of the last `WINDOW` that hold the record counted | the run opened at or after `since` |
| `context-budget:<key>` | 1: the last run's own reading | always: the last run opened at or after `since` |
| `tokens-per-dispatch:<role>` | `WINDOW`: the last dispatches of the role | its entry number is above every entry of every good dispatch reading before `since`; with none, no dispatch is fresh |

So batches that bring no new measurement, such as runs with no new Coach
dispatch, leave a verdict `pending`. A fixed `size` is what the verdict waits
for: with fewer measurements from after the adoption it stays `pending`, and
a compared row's reading is `unknown` until its history is long enough.

**One effect** is computed for each adoption the last run's own reading lists:
`{ adoption, finding, signal, since, fresh, size, before, now, verdict, reason? }`.
`since` is the first run whose reading lists the adoption; `before` the status
at the run just before it (null when there is none); `now` the status at the
last run. `fresh` and `size` are null when the kit computes no signal of that
id. The verdict is the first that applies:

| Verdict | When | `reason` |
|---|---|---|
| `unknown` | `now` is `unknown` | no signal of that id, or the signal's own reason |
| `unknown` | `before` is not `open` | no run before the adoption; the signal could not be read at the run before the adoption, with its reason; or it was not open before the adoption |
| `pending` | `fresh` is below `size` | `<fresh> of <size> measurements of the signal are from after the adoption` |
| `not-recovered` | `now` is `open` | none |
| `recovered` | otherwise | none |

A batch opened by a kit that sealed no adoptions has no effects. A reading
with a problem, or one that is not a list of `id`, `finding` and `signal` texts
with distinct ids, gives the problem in place of the list.

`settle` records them as `upkeep.effects`, or as null with
`upkeep.effectsProblem`, for a metered settlement and one marked not metered
alike. Effects fire no coaching trigger and never cost a team its settlement.
When there is at least one, the ledger line ends `effects: <verdict> <n>, ...`;
when the adoption reading has a problem, `effects not computed: <problem>`.
When the signals themselves cannot be computed, the effects are null with the
same error as `effectsProblem`, and the line names it once, as
`signals not computed: <error>`. This command
prints them after the signals, one line each (adoption, finding, signal,
verdict, `since`, and the reason when there is one), and `--json` holds
`effects` and `effectsProblem`.

## Thresholds

Named constants in `src/router-worker/signals.mjs`. The `tokens-per-dispatch`
and `turns-per-call` signals reuse `WINDOW` and `TOKEN_RISE`; `turns-per-call`
is not calibrated, since no settlement held turns when it was added. All but `CONTEXT_RISE`
were calibrated on a real team's history of 63 archived runs: the fold was run at every settle point for
a window of 5 and of 10 and a range of each threshold, counting how often each
signal went `new` or `worse`. These values open each signal a handful of times
at most over that history, and `method-not-selected` once, then `same`.

| Constant | Value |
|---|---|
| `WINDOW` | 5 runs |
| `TOKEN_RISE` | 0.5 (50% above the earlier figure) |
| `REVIEW_RISE` | 0.2 (20 points above the earlier share) |
| `FIRST_PASS_DROP` | 0.2 (20 points below the earlier share) |
| `METHOD_STREAK_BOUND` | 2 batches |
| `CONTEXT_RISE` | 0.05 (5% above the tokens last reported), set by hand: no archived batch held a reading |
