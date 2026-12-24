# Joined commands: one Bash call for several steps

## Joined commands

Each Bash call is a turn that reads the PM's whole context again. The lines
below join commands with `&&`: the first one that exits other than 0 stops the
line. Read everything a line printed. After a stop, deal with its reason and
go on from the command that stopped: those before it are done.

**After reading what `after` found.** When every commit is held or the batch is
`clean`, use the first two commands only:

```sh
node kit/scripts/rw-batch.mjs attest ATTESTATION.json --instance . --observer "<who>" --coverage <attended|partial|unknown> &&
node kit/scripts/reconcile-run.mjs rw-batch-return.json . --monitoring ATTESTATION.json &&
node kit/scripts/rw-batch.mjs review-brief --reviewer R --instance . &&
node kit/scripts/lifecycle-entry.mjs open --instance . --role R --name "<name>" --brief "<scope>" --method none --estimate <tokens> --sub-decisions <n> --review "<run id> R attempt 1"
```

Add each owner stop or hardware halt to `attest` (`--q4`, `--q3`): a recorded
attestation cannot be replaced. Repeat the last two commands for each further
reviewer `after` names. `review-brief` runs the verification commands, so
allow for their time. It exits 0 with a notice on standard error when one of
them failed: deal with the notice before the dispatch.

**After reading every verdict**, when no ticket is rejected, you object to
nothing, you have decided on each `AMBER`, and no brief came with that notice:

```sh
node kit/scripts/lifecycle-entry.mjs close --instance . --entry <NNN> --status completed --tokens <measured> --outcome "<verdict>" --progress <yes|no> &&
node kit/scripts/rw-batch.mjs resolve --instance . &&
node kit/scripts/rw-batch.mjs commit --instance . &&
node kit/scripts/measure-spawn.mjs <session-dir> --json > METER.json &&
node -e 'const open = JSON.parse(require("fs").readFileSync("METER.json", "utf8")).subagents.filter(a => a.finished !== true || a.entries === 0).map(a => a.agentId); if (open.length) { console.error("not known to have finished:", open.join(" ")); process.exit(1) }' &&
node kit/scripts/rw-batch.mjs settle METER.json --instance . --run <run id> --receipt
```

One `close` for each reviewer's entry. `resolve` exits 2 when it holds a
ticket, so nothing is committed before you have read which. It is done then:
go on from `commit`, or with `abort` when every commit is held. `commit`
refuses a tree the kit did not verify. When the conditions above are not met,
run `resolve` in its own call and read its record, then go on in the same way.
A `clean` batch starts at `commit`.

**After the push**, and again **after the merge**:

```sh
git -C <product root> fetch <remote> && node kit/scripts/rw-batch.mjs deliver --instance . --run <run id> --state pushed --ref <remote>/<branch>
node kit/scripts/rw-batch.mjs deliver --instance . --run <run id> --state pipeline-passed && git -C <product root> fetch <remote> && node kit/scripts/rw-batch.mjs deliver --instance . --run <run id> --state merged
```

A command that only waits for the pipeline may end the first line. Use the
second only when you saw the pipeline pass before the merge. Without a
pipeline, leave its first command out.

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
  its own call.

**What stays a step of its own:** the dispatch of a reviewer, an objection and
its second answer, `--not-verified`, `abort`, `left`, anything interactive or
the owner's to do, the push and the merge. The push and the merge are
authorized per task, so no line here holds them.

From `after` to the merge record, a clean batch with one internal reviewer
takes 18 turns at one command per turn and 9 with these lines: 12 become 5 up
to `settle`, and 6 become 4 for the delivery. These counts are derived from the
steps, not measured. They leave out what is the same in both: memory, tracker,
upkeep, the owner report, and the turn that reads a background command.
