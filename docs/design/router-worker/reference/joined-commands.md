# Joined commands: one Bash call for several steps

## Joined commands

Each Bash call is a turn that reads the PM's whole context again. The lines
below join commands with `&&`: the first one that exits other than 0 stops the
line. Read everything a line printed. After a stop, deal with its reason and
go on from the command that stopped: those before it are done. Three commands
can be done although they stopped the line. `resolve` and `settle` exit 2 in
two ways. With their record on standard output, the record is written: read
it, and do not run them again. With `errors` on standard error, the record is
not written: deal with the reason and run them again. `resolve` may by then
have made the verdicts final and taken a held ticket out of the tree; the next
run takes that up. Two refusals stay whatever you run again: `settle` on a
batch already settled, and `resolve` after a verification command failed at
the latest brief, where only `abort` is left. A `review-brief` routed
external that exits 2 after a verdict has spent its attempt. The kit wrote its
lifecycle entry, or standard error gives the command that does. Take the
attempt number from there.

**`close` replaces the first line below**, and `after` before it:
[The chained commands](after.md#the-chained-commands). Use the line for an
elective ticket, or when you run the steps by hand.

**After reading what `after` found.** When every commit is held, the batch is
`clean`, or it has nothing to commit, use the first two commands only:

```sh
node kit/scripts/rw-batch.mjs attest ATTESTATION.json --instance . --observer "<who>" --coverage <attended|partial|unknown> &&
node kit/scripts/reconcile-run.mjs rw-batch-return.json . --monitoring ATTESTATION.json &&
node kit/scripts/rw-batch.mjs review-brief --reviewer R --instance . &&
node kit/scripts/lifecycle-entry.mjs open --instance . --role R --name "<name>" --brief "<scope>" --method none --estimate <tokens> --sub-decisions <n> --review "<run id> R attempt 1"
```

Add each owner stop or hardware halt to `attest` (`--q4`, `--q3`), and the
`--notes` the runbook asks of a PM with no owner channel: a recorded
attestation cannot be replaced. Repeat the last two commands for each further
reviewer `after` names. When the external reviewer answered, the last command
refuses, as the kit has the entry: nothing is left to do there. Name an elective ticket on its brief (`--ticket <id>`):
a dispatched brief takes no further ticket until it is judged.

`review-brief` runs the verification commands, so allow for their time. With
the external route on, run the line in the background: the call alone can last
`timeoutSeconds`, and a foreground command that is stopped loses the external
review to the fallback. When a verification command failed, the command exits
0 with a notice on standard error while the external route is off: deal with
the notice before the dispatch. With the external route on it exits 2 then
and launches nothing, also for a reviewer that route does not serve.

**`finish` replaces the next line**, and each `review` before it. It stops where
a verdict needs you: [The chained commands](after.md#the-chained-commands). It
closes the open lifecycle entry of each reviewer named with `--review`. Use the line when
you run the steps by hand.

**After reading every verdict**, when no ticket is rejected, you object to
nothing, you have decided on each `AMBER` that `close --pass-amber` did not
pass, and the latest brief of each
reviewer came without that notice:

```sh
node kit/scripts/lifecycle-entry.mjs close --instance . --entry <NNN> --status completed --tokens <measured> --outcome "<verdict>" --progress <yes|no> &&
node kit/scripts/rw-batch.mjs resolve --instance . &&
node kit/scripts/rw-batch.mjs commit --instance . &&
node kit/scripts/measure-spawn.mjs <session-dir> --json > METER.json &&
node -e 'const open = JSON.parse(require("fs").readFileSync("METER.json", "utf8")).subagents.filter(a => a.finished !== true || a.entries === 0).map(a => a.agentId); if (open.length) { console.error("not known to have finished:", open.join(" ")); process.exit(1) }' &&
node kit/scripts/rw-batch.mjs settle METER.json --instance . --run <run id> --receipt
```

One `close` for each reviewer's entry. `resolve` exits 2 when it holds a
ticket, so nothing is committed before you have read which. With its record
printed it is done: go on from `commit`, or with `abort` when every commit is
held. `commit`
refuses a tree the kit did not verify. When the conditions above are not met,
run `resolve` in its own call and read its record, then go on in the same way.
A `clean` batch starts at `commit`, and so does one with nothing to commit
and nothing held.

`finish --pushed`, `--pipeline` and `--merged` record the same states as the
`deliver` commands below: [The chained commands](after.md#the-chained-commands).

**After the push:**

```sh
git -C <product root> fetch <remote> && node kit/scripts/rw-batch.mjs deliver --instance . --run <run id> --state pushed --ref <remote>/<branch>
```

A command that only waits for the pipeline may end this line.

**After the merge, when you saw the pipeline pass before it:**

```sh
node kit/scripts/rw-batch.mjs deliver --instance . --run <run id> --state pipeline-passed && git -C <product root> fetch <remote> && node kit/scripts/rw-batch.mjs deliver --instance . --run <run id> --state merged
```

Without a pipeline, leave its first command out.

**What must end its Bash call:**

- `after`. It exits 2 on every batch with a ticket to commit, so nothing after
  `&&` would run. Its findings decide what comes next: read them first.
- `review`. It exits 0 for an accepted report, also when the report holds a
  HIGH finding or rejects a ticket. A `resolve` behind it makes every
  provisional review final, and your one objection is lost. The same holds for
  a `review-brief` routed external, which prints the verdict itself: only the
  lifecycle entry or another brief may follow it.
- `measure-spawn` without the check above. It exits 0 with a warning when an
  agent has not finished, and a batch is settled once. When the check stops the
  line, look at each agent it names. One of this batch that still runs: wait,
  then measure again. One that ended without a result, or that belongs to other
  work, will be named each time: once you have confirmed that, run `settle` in
  its own call. The check also stops at an agent the runtime says nothing of.
  `finish` only warns of that one, names its id, and settles.

**What stays a step of its own:** the dispatch of a reviewer, an objection and
its second answer, `--not-verified`, `abort`, `left`, anything interactive or
the owner's to do, the push and the merge. The push and the merge are
authorized per task, so no line here holds them.

From `after` to the merge record, a batch with one internal reviewer and
nothing held or rejected takes 19 turns at one command per turn and 9 with
these lines: 12 become 5 up to `settle`, and 7 become 4 for the delivery.
These counts are derived from the steps, not measured. They leave out what is
the same in both: memory, tracker, upkeep, the owner report, and the turn that
reads a background command.
