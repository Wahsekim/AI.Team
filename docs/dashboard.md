# AI Team dashboard

A read-only page that shows one team instance's latest Router/Worker batch, and the batches before it:
which ticket ran, which step it reached, what it cost, what waits for the
PM, and what waits for the owner. It is generated on demand as one static HTML
file. It never writes into the instance and never changes how a batch runs.

Design source: the owner's design of 2026-11-18 (`AI-Team-Dashboard-Design`,
v1.0, with `dashboard-prototype.html` as the visual reference). This is the
first slice of its phase 1. The layout is the owner's redesign of 2026-12-04:
one path for the whole batch, the detail behind closed sections, and the owner
to-do panel.

## Usage

```bash
node scripts/dashboard.mjs --instance <instance-root> > dashboard.html
node scripts/dashboard.mjs --instance <instance-root> \
  --transcripts ~/.claude/projects/<project>/<session-id> \
  --now 2026-11-24T18:00:00Z > dashboard.html
node scripts/dashboard.mjs --instance <instance-root> \
  --transcripts ~/.claude/projects/<project>/<session-id> \
  --out dashboard.html --watch 15 --refresh
```

| Flag | Required | Effect |
|---|---|---|
| `--instance <root>` | yes | Instance root to read (the folder holding `profiles/`, `batches/`, `.claude/`). |
| `--transcripts <session-dir>` | no | Claude Code session folder of the PM session that ran the batch. Adds the per-step token split (input, output, cache write, cache read) and the observed model, read through `scripts/measure-spawn.mjs --json`. |
| `--quota <file>` | no | Account quota snapshot (format below). Default: `<instance>/.claude/quota.json`, which `scripts/quota-statusline.mjs` writes. |
| `--now <iso>` | no | Clock used for the durations the page is generated with. Default: the host clock. The open page counts on from the reader's clock ("Times that tick" below). |
| `--out <file>` | no | Write the page to this file (through a temporary file and a rename) instead of stdout. |
| `--watch <seconds>` | no | With `--out`: rewrite the file every `<seconds>` until stopped. It reads files only and calls no model, so it costs no tokens. A pass that cannot write the file keeps the last page and says so on stderr. Not with `--now`. |
| `--refresh` | no | With `--watch`: the page reloads itself with the same period, so an open browser tab follows the file. What the reader chose rides in the URL fragment and survives the reload ("Layout" below). |

Exit 2 on a missing or wrong `--instance`, an unknown flag, a bad `--now`, or
`--watch` / `--refresh` without what they need. Open the file in a browser.

A dashboard started with `--watch` keeps the code it started with. When
`scripts/dashboard.mjs` or a file under `src/` of its kit has changed since,
the page says so in one line at the top and asks for a restart of the command.
It goes on rewriting the page and does not restart by itself. A dashboard
started while an update is being written can take its start value from newer
files than it loaded: the note of `scripts/pin-kit.sh` to restart a running
dashboard covers that case.

The page is self-contained: CSS, the page script and the 22 Lucide icons
(ISC licence notice in `src/dashboard/icons.mjs`) are inline, and a
Content-Security-Policy of `default-src 'none'` blocks any fetch. Artifact
chips link to the record files with `file://` URLs, so the page holds the
instance's absolute path; keep it local.

## Layout

The top stays in place: the app bar (the two subscription limits, the theme
switch, the **To do** button) and the project line (project, batch, and four
figures: this batch's tokens, the round, the PM session, the batch blockers).
Under it two panes scroll on their own, the page and the to-do panel.

The page holds:

- **First screen**: five figures on how the team is doing over its archived
  business runs ("First screen" below). It is closed at first: one compact
  row. Its heading opens the full tiles. Opened, it also holds the
  reviewer table ("Reviewer table" below).
- **Awaiting PM**, only when a halt waits for the PM or the batch was archived
  without commit: the halt, the blockers and the next step.
- **Execution path**: one lane per ticket with its two steps, Implement and
  Independent verification, then the three steps of the batch: Review, Closing
  commit and Delivery. Each card says who runs the step, its state and its
  attempt. A step that waits for the owner is amber, says "Awaiting owner" and
  names its to-do. A rework is a second, red arrow back to Implement, dashed
  while it is only suggested. The guardian verdict shows under the path only
  when it has findings.
- **Step detail** of the selected card. The page opens on the step at work.
- **Closed sections**, opened on demand: Review evidence (per ticket, then the
  whole batch), Batch details, Attended work, Batches and Subscription detail.

In a window too narrow for it the last three steps stack, first beside the
lanes and then under them.

The page follows the system's light or dark setting until the theme switch is
used. The selected step, the opened sections, the opened first screen, the
to-do panel's state, the opened to-do, the order and the area chosen for the
to-do list, the theme and both scroll positions
ride in the URL fragment, so a reload keeps them and a bookmark reopens the
same view. The selected step
is kept for its own batch: when another batch is shown, the page opens on the
step at work again. `--refresh` reloads through the page script, because a
reload tag goes back to the address the page was opened with and drops the
fragment.

## Times that tick

A time that still runs counts on in the open page, once a second, without a
reload. The page holds the instant it counts from and the page script rewrites
the text:

```html
<time data-tick="up" data-at="<epoch ms>">3 min 12 s</time>
<time data-tick="down" data-at="<epoch ms>" data-passed="24 Nov, 18:41">in 41 min 3 s</time>
```

`up` shows the time since `data-at`. `down` shows the time until it, and the
text of `data-passed` from that instant on, as a page generated then does. `src/dashboard/tick.mjs` holds the one formatter. The server prints
with it, and the page gets the source of the same functions. A page without
JavaScript shows the text of the moment it was generated.

| Time | Ticks | Counts from |
|---|---|---|
| Running step: its card, and "Step time" in its detail | while the batch is open and the step runs | the step's first tool call (approx.) |
| Run time | until the batch closes or is archived (a close that died partway is not a close) | `batch.json` `openedAt` |
| Waiting for PM | while the page shows a wait | `after.json` `closedAt` |
| Reset of the 5-hour limit, in the app bar | until the reset | the reset time, also in the `title` |
| "Collected ... ago" in the footer | always | the moment the page was generated |

A ticking time shows its seconds above one hour too: `2 h 5 min 7 s`. The
duration of something that has ended is plain text without them: `2 h 5 min`.
Dates and clock times are plain text. A step with no recorded tool call has no
start to count from, so it shows no time.

The page cannot know that a step ended after the page was generated: its time
counts on until the page is generated again. The age in the footer says how
old the picture is.

## First screen

The top of the page shows five figures, each with its baseline, its current
value and one word for the trend. Closed, it keeps each figure's label, value
and trend word on one compact row; an unknown value has its reason in the
`title`. Without JavaScript the page shows the full tiles.
`src/dashboard/first-screen.mjs` computes
them from the archive, `findings.json` and `owner-todo.json`;
`render-first-screen.mjs` draws them.

**Periods.** The business runs are the trusted business batches of the
archive in the order they opened (`historyOf` in
`src/router-worker/signals.mjs`). The current period is the last 5 of them
(`WINDOW`), the baseline every earlier one. Each period's measures are
`measuresOf` (`docs/kit-measures.md`) over that period's runs alone. With no
earlier run there is no baseline and no trend. With no business run at all the
section says so in one line.

| Figure | Value | Shown with | Better |
|---|---|---|---|
| Delivery tokens per committed ticket | `deliveryTokensPerCommittedTicket` | calls and output tokens per committed ticket; cache reads, which no archived record holds | lower |
| First-pass rate | `firstPassRate` | the three most frequent reasons a ticket did not pass first time | higher |
| Findings the system found first | system findings over all findings, split by `recordedAt` at the time the first run of the current period opened | the two counts, and the owner findings with no detection yet (all of them, when there is one) | higher |
| Exceptions | runs whose commit was not verified (with or without a recorded exception) and runs not metered, two counts | each count against its baseline count, and how many runs of the period hold the record when some do not | a lower share of the runs whose record is known |
| Owner to-dos per business run | to-dos raised in the period (`askedAt`) over its business runs | the count raised | lower |

A to-do names no run, so the to-dos are split by time, as the findings are.
Escalations are not counted. A to-do that replaces a superseded one counts as
raised. The baseline starts when the first business run opened: a to-do raised
or a finding recorded before it is in neither period.
The exceptions trend compares the two shares added together, each count over
the runs whose record is known, as the periods hold different numbers of
runs. A trend compares the values at the precision shown (two decimals, whole
percent), so a smaller change reads as the same.

**Unknown.** A figure that cannot be computed shows "Unknown" with its reason,
never a zero: a period with no metered run, no finding recorded in a period, a
to-do without the time it was raised, or a `findings.json` or
`owner-todo.json` that cannot be read. A broken record makes only its own
figure unknown. The trend is left out when either side is unknown. A run
that cannot be shown (a record that is not valid for its digest check) makes
all the figures unavailable, and one line in their place names the run and the
error; the rest of the page is drawn.

## Reviewer table

The opened first screen ends with one table: what each reviewer spends per
upheld finding, so that the owner can judge which reviews to keep.
`src/dashboard/review-yield.mjs` computes it and
`render-review-yield.mjs` draws it. It covers every archived business run and
every line of the reviews between batches, with no period and no baseline. A
smoke batch is not counted. With no recorded review there is no table.

One row stands for one reviewer and one kind of review: batch, periodic,
outside or deepening scan. Batch calls to the external reviewer have a row of
their own.

A periodic review made in parts is one call per dispatch in the table. Under the
table each such review has a line with its total: its parts and how many have no
outcome, its calls and how many brought no accepted report, and its tokens, with
the calls that were not measured. The total reads "at least" when there are any.

Under the table, each `AMBER` concern that `--pass-amber` passed is listed with
its batch, ticket, reviewer and finding, from `reviews/amber-concerns.jsonl`.
These are the PM's, not owner to-dos. A concern leaves the list when the PM
records `amber-decide`.

| Column | Read from |
|---|---|
| Calls | the entries of `batches/<run id>/reviews.json` without the finalizations; the lines of `reviews/periodic.jsonl`, `outside.jsonl` and `scan.jsonl` that had a brief. Each attempt is a call, a refused one too. "Not obtained" is the outcome of the second failed attempt, or an external call that gave no verdict |
| Tokens | input + cache write: `reviews[].spentTokens` of `settlement.json`, and `tokens` of a line between batches. Attempts on one transcript (a resumed reviewer) are counted once, in the order they were recorded: the recorded figure is the whole transcript so far. An external row adds input and output of `external.calls[].usage` in `settlement.json`, the provider's own unit |
| Findings | blocking findings: each HIGH finding of a batch report, each RED ticket of a periodic or outside review, each candidate of a scan. LOW and AMBER findings are counted beside them |
| Upheld | see below |
| Tokens per upheld finding | tokens divided by upheld findings; a dash with no upheld finding. It reads "at least" when a call was not measured |

**Upheld.** A batch finding is upheld when its result is `accepted-by-author`:
the PM did not contest it, or accepted it after the second answer, and it
rejected its ticket. A finding that was
`withdrawn` or `lowered` is not. An `escalated` finding was contested, or first
raised in the second answer, and the PM did not accept it. It is shown as sent to the owner. Its outcome is unknown, because no record
holds the owner's answer, so it is left out of the ratio. A reviewer with
contested findings can therefore look more expensive than it is. In a report from before findings had results, each rejected
ticket is one upheld finding. A scan candidate is upheld when the PM's latest
decision on it is `queued`.

**Not recorded.** No record says what became of a periodic or outside finding,
RED or AMBER, or of a LOW one. A periodic or outside row with findings says "not recorded" and has no figure per upheld
finding. A call without measured tokens (a batch not metered or not settled, a
dispatch that left no transcript, a figure lower than an earlier one on the same
transcript) is counted as not measured. When calls of
different rows share a transcript and one has no measured tokens, the next
figure can hold the tokens of both rows. Every call in such a figure is counted
as not measured. When a later valid
reading on the same transcript covers a call with a missing or falling figure
and every call it covers belongs to one row, the measured call gets the
difference from the last valid reading and the earlier calls it covers count 0.
A record that was
changed or cannot be read is left out and named under the table. When that
record is a `settlement.json`, the run's calls and findings still count and its
calls are not measured.

## Owner to-do

Some steps only the owner can run: start a service that asks for sudo, sign in
to a registry, type a password. In the PM's terminal these scroll away. The PM
records each one, and the dashboard lists them.

```bash
node scripts/owner-todo.mjs add --instance <instance-root> < todo.json   # prints the to-do's number
node scripts/owner-todo.mjs done <number> --instance <instance-root>
node scripts/owner-todo.mjs list --instance <instance-root>
node scripts/owner-todo.mjs note <escalation id> --text "<text>" --instance <instance-root>   # see "Escalations"
```

In a two-root instance the script is `kit/scripts/owner-todo.mjs`. `add` reads
one to-do as JSON on stdin:

```json
{ "kind": "environment",
  "title": "Start the test database",
  "why": "The tests of T-102 run on it, and starting it asks for the sudo password.",
  "blocks": [{ "ticket": "T-102", "step": "exec" }, { "step": "review" }, { "note": "T-104, next batch" }],
  "steps": [{ "text": "Start it.", "command": "sudo service <db> start" },
            { "text": "Check that it answers.", "command": "<db>-admin ping", "expect": "alive" }],
  "message": "What the PM told the owner, word for word." }
```

| Field | Required | Meaning |
|---|---|---|
| `kind` | yes | `environment`, `security`, `password`, `other` or `decision`. |
| `title`, `why` | yes | What to do, and why only the owner can. |
| `blocks` | yes, one or more | What waits until it is done. Each entry is a ticket step (`ticket` with `step` `exec` or `check`), a batch step (`step` `review`, `commit` or `delivery`) or a `note` in free text; a note that is the only entry may add `"waits": false` when nothing waits. **The first entry is what waits now**: its card on the path turns amber, unless that step is already done. |
| `steps` | yes, one or more; optional for `decision` | In order. `text` says what to do; `command` is copied with one click; `expect` is the output that shows it worked and needs a `command`. |
| `message` | no | The PM's own message, shown on demand. |
| `decisions` | `decision` only, one or more | One item per decision; no other kind has it. See below. |
| `area` | no | `project`, `environment` or `kit`: what the to-do is about. See "Lock, order and areas". |
| `source` | no | The cause of a to-do the kit recorded itself, `{ "kind", "id" }`, both text. While a to-do with the same `source` is open, a second one is not recorded. The PM leaves it out. |

A key the script does not know, a wrong value or a missing field is refused
with exit 2 and the name of the field, and nothing is written. **A to-do holds
commands, never a password, token or key value**: the owner types those at the
prompt the command opens.

The record is `<instance>/owner-todo.json`, one file, written through a
temporary file and a rename. `add` and `done` hold `owner-todo.json.lock`
while they read and write, so two calls at once lose nothing; a call that
finds the lock for 5 seconds stops and names it. The script gives each to-do
the next number and the time it was asked; `done` sets the time it was closed
and keeps the entry.
The commands in it are those of one machine, so the record stays out of Git.
In a Git work tree, `add` puts `/owner-todo.json` in `<instance>/.gitignore`
when no rule covers it, and says to commit that change. An ignore line does
not apply to a file Git already tracks: `add` names such a file and the
`git rm --cached` command to run. A `.gitignore` that is a symbolic link is
not written: `add` says so and still records the to-do. The kit's own
`.gitignore` has the line, for a single-root deployment.

The page cannot write, so a to-do is not ticked off in it. After the steps of
a to-do the page gives the line to send in the PM session as a message of its
own: `todo <number>: done`, or for a decision `todo <number>: accept` and
`todo <number>: 1=yes 2=change 3=wait` (see "Decisions"). An escalated ticket
has no such line: it leaves the page by itself. The to-do leaves the panel at
the next pass of `--watch`.

An item of the record that fails the script's check is left out of the page,
and the others stay. The panel says how many items could not be read and gives
the place and the reason of the first five, as `items[<n>]`, counted from 0. An
item whose number an earlier item has is left out the same way. The count
then reads `2+`, or `?` when no other to-do is open. An item left out may be
open or closed. The script and the hook still refuse the whole record until
the item is corrected.

### Lock, order and areas

An item has a lock when something waits on it: an entry of its `blocks` that
names a step, or a note. A note may carry `"waits": false` to say that nothing
waits, as in `{ "note": "The next batch runs either way", "waits": false }`.
Such a note is the only entry of its `blocks`, and its item has no lock.
A note that starts with "Nothing waits:" is read the same way without the
flag: an earlier kit wrote its own such notes that way. Beside an entry that
waits, the page leaves such a note out.

With two or more open to-dos, one row above the list sets the order and the
area. The numbers of the to-dos never change.

- **Priority**, the order at first: the items that hold a step of the shown
  batch waiting now, then the others with a lock, then the rest. In each group
  the oldest comes first.
- **Newest**: by the time it was asked, the newest first.

An item without a time comes last in its group, or last of all under Newest.

Each item belongs to one area:

| Area | Holds |
|---|---|
| Project | product and domain logic |
| Environment | machine, network, access, accounts and credentials |
| Kit | the team's own rules, limits, signals and scans |

`area` sets it. Without the field the page derives it and changes no record. A
to-do with a `source` and an escalation are Kit, whatever their kind. Then the
kinds `environment`, `security` and `password` are Environment. All others are
Project. The item shows its area beside its kind, unless both have the same
name. An area with no open to-do cannot be chosen. Selecting a step card whose
to-do is in another area shows all areas again.

### To-dos the kit records

Where a batch command of `rw-batch.mjs` prints one of these steps, it records
the to-do itself and says its number in `ownerTodo`, a list of sentences beside
what it prints. No sealed record and no digest holds that list:

| `source.kind` | Recorded by | `source.id` |
|---|---|---|
| `limits-proposed` (a `decision`) | `after` and `settle`, when they propose a change of limits | digest of the limit and its value; an earlier kit wrote one digest for a proposal of several limits |
| `limits-not-confirmed` | `before` (`LIMITS_NOT_BOUND`); `after`, `review-brief`, `resolve` and `commit` when no ledger line binds the limits | digest of the limits in the profile |
| `commands-not-confirmed` | `before`, for verification commands the owner did not confirm | digest of those commands |
| `setup-not-confirmed` | `before` (`SETUP_NOT_CONFIRMED`) | digest of the setup commands |
| `boundary-rebuild` | `before`, `after` and `abort`, when the write-boundary file is missing or was changed | `write-boundary` |
| `signal-out-of-bounds` (a `decision`) | `settle`, metered or not, for each signal that is out of bounds (`docs/kit-signals.md`) | the signal, the batch it opened at and the value it last reported as `new` or `worse` |
| `scan-candidates-queued` | `settle`, metered or not, while a queued candidate of a deepening scan has no committed ticket | each such candidate with the time it was queued |

A `limits-proposed` to-do holds one limit and one value, and the kit never
changes it. A settlement that proposes two limits records two to-dos. When a
later batch proposes a higher value, the kit records a new to-do and closes the
open one as superseded: `doneAt` is set, and `supersededBy` lists the numbers of
the to-dos that took its place. It has no `quote` and no `outcomes`, because the
owner did not answer it. The page no longer lists it. An answer to its number is
refused and names the to-do that is open now.

The use that a to-do names is that of the batch that opened it. A later use
that gives the same value or a lower one changes nothing the owner decides, so
the to-do stays as it is, the use it names included.

`settle` also proposes when a ticket used more than 80% of its authorization and
stayed inside it. The reason of that to-do gives the use, the authorization and
the share, and says that the use was inside the limit.

When the owner answered `no`, a proposal that is not above the declined value
records nothing, and `ownerTodo` names that answer. A higher proposal gets a new
to-do that names it. The answer holds while the limit has the value the to-do
showed as `now`. Once the limit in force is another one, the kit asks again, also
for a value that is not higher, unless the limit in force reaches that value. A
decline in a to-do of an earlier kit whose `now` does not name the limit stays
in force until a higher value is proposed. A decline in a to-do whose `now`
names the limit without a whole number (`not set`) holds for no limit: once one
is set, the kit asks again. An owner who says that the limits stay declines each open to-do: the PM closes each
with `--answer 1=no` and the owner's words as `--quote`. A to-do left open
declines nothing. A proposal that such an answer covers does not stop `close` or
`finish` either. To-dos and answers of an earlier kit are read limit by
limit. When one that is open holds several limits and one of them gets a higher
proposal, it is superseded. Each other limit in it is proposed again in its own
to-do, unless the owner declined that value or the limits in force already reach
it. A value that is not a whole number is skipped.

The output allowance of a size (`outputAllowanceBySize.S`, `.M`, `.L`) cannot be
above that of a larger size or above the authorization per ticket. A proposal
that needs the authorization raised records it first. The command of the output
allowance reads the limits in force when the owner runs it. When a larger size
or the authorization is lower, it raises it to the same value and shows each
change. It never lowers them. A to-do of an earlier kit names one value
(`outputAllowancePerTicket`), which counts for each size.

The command of a to-do carries its own values in a temporary file outside the
instance, so a later batch cannot change what it applies. The command removes
that file when it ends or is cancelled. The one for verification commands reads
the limits in force when the owner runs it, as `team-mode.mjs limits` does, and
adds only the commands of the to-do. A change of limits that was cut off after
its ledger line counts as in force.

A `signal-out-of-bounds` to-do asks whether the team acts on one signal or
leaves it. `settle` judges the signals as the records stand now, so an old batch
settled late asks nothing about a signal that is back in bounds by then. A
signal has at most one open to-do. When it grows worse by its own rule while its
to-do is open, a new to-do supersedes the open one. When the owner closed it, the
kit asks nothing more about that signal while it stays out of bounds, also when
it grows worse. An answer `wait` does not count as closing it: the to-do that
comes back can still be superseded. An old batch settled late can show that the
signal never came back in bounds between an answered to-do and an open one. The
answer then counts for both, and the open to-do stays as it is. The kit asks again after the signal came back in bounds and left
them again: the last to-do then names a batch before the one the signal opened
at. The order of the batches decides this. The times at which to-dos were asked
or answered do not count. When the batch a to-do names is no longer in the
history, its answer does not count either, and the kit asks once more.

When the kit no longer computes the signal of an open to-do, `settle` closes the
to-do: `doneAt` is set, and `withdrawn` gives the reason. It has no `quote` and
no `outcomes`, because the owner did not answer it.

When a signal with an open to-do is back in bounds, `ownerTodo` says so at every
settle until the to-do is closed, with the line that closes it. When the records
no longer say whether the signal is in bounds, `ownerTodo` says nothing about it
and the to-do stays open.

There is at most one open `scan-candidates-queued` to-do for the whole team. It
names five candidates and counts the rest. When the set of candidates changes, a
new to-do supersedes it. Once it is closed, the kit asks again only when
a candidate is queued that no closed to-do held. A candidate rejected and queued
again counts as newly queued. When no candidate waits for an answer any more,
`ownerTodo` says to close the open to-do. When the decisions file cannot be
read, `ownerTodo` says so and the open to-do stays as it is.

`settle` derives both from the records each time. A settle that died after it
kept the settlement and before it recorded the to-do is made good by the next
settle. So is a settle that could not read `owner-todo.json`: it ends as it
would have, and `ownerTodo` names the signals it recorded nothing about.
`rw-batch.mjs finish` shows these sentences on the lines `settle says`.

A refusal the PM can resolve alone records nothing. That includes a draft whose
commands the owner's confirmation would refuse: the refusal says to correct the
draft. An escalated ticket is listed by itself. When the record cannot be written, the command ends as
it would have, and its output says to add the to-do by hand. Apart from a
superseded one, the kit closes none of them: when the cause goes away in another way, the PM closes the to-do
with `owner-todo.mjs done`.

### The owner-todo hook

`scripts/hooks/owner-todo-answer.mjs` is a `UserPromptSubmit` hook: it reads
each message submitted in the PM session before the model does, and closes a
to-do without the model. A message that holds nothing but closing lines
closes their to-dos through the same code as `owner-todo.mjs done`. A closing
line is, whole and in any letter case, `todo <number>: done` (any kind but
`decision`) or `todo <number>: <answers>` (a decision). Answers are `accept`,
`<number>=<answer>` per item separated by spaces or commas, or `accept` and
then the items that differ (`todo 15: accept 2=no`). An answer in free text
may not hold a space or comma followed by `<number>=`. Pasted text is not
read, from the first opening pasted-content marker to the last closing one: a
paste may go before or after the closing lines, text typed between two pastes
goes with them, and a decision keeps the typed text without the paste as its
quote. More than 4,000 typed characters are not a closing message. The hook
then adds one line to the model's context: what it closed, each outcome, and
the number of a to-do recorded again for items that wait. A line closes
nothing, and gets one line saying why, when:

- its number names no to-do the record held when the message came, a closed
  or superseded one, or one of the other kind;
- its answers do not fit;
- a step of the to-do, of any kind, names an expected output (`expect`): the
  owner's word does not replace that check, so the PM checks the output and
  runs `owner-todo.mjs done`.

Any other message, while a to-do is open, gets one line listing the open
numbers and kinds and the `owner-todo.mjs done` form, so the PM closes a to-do
the owner answered in other words (`agents/pm.md`, "Owner Escalation"). With
no open to-do, or no record, the hook prints nothing. It never prints a title
or other to-do text, and never blocks a message: a record it cannot read or a
lock held past 5 seconds gives one line naming the problem.

The runtime runs the hook on every message it submits: also a scheduled task,
a background agent reporting back and a message from another session, and it
gives the hook nothing to tell these from the owner's typing. Such a message
may quote a closing line, so a closing line among other text closes nothing
and gets the reminder. A message from one of those sources that is a closing
line and nothing else still closes the to-do.

Only a Router/Worker team has the hook: the switch into that mode registers it
in the team's `.claude/settings.json`; a team
that went live before gets it from `pin-kit.sh`, which runs
`scripts/install-team-hooks.mjs` (`docs/upgrade.md`). A session started after
that runs it. Without a Router/Worker team the page shows the same lines and
the PM closes the to-do.

The **To do** button shows how many are open. It opens the panel beside the
page, which keeps its own scroll. **Expand** gives the to-dos the full page,
the list on the left and the selected one on the right; **Side panel** goes
back, **Hide** closes it. A record the script did not write and cannot read
shows as "Unavailable" with what is wrong in it. While a source cannot be
read the count is a lower bound: `2+`, or `?` when nothing else is listed.

### Decisions

A to-do that asks the owner to decide is of kind `decision`: `why` says in
one or two sentences why the owner must decide, and each decision is one item
of `decisions`. The page shows the items as numbered blocks.

| Item field | Required | Meaning |
|---|---|---|
| `title` | yes | The change in one line. |
| `now` | yes | The rule or state today, and why it exists. Shown as "Today". |
| `change` | yes | What exactly changes and what it touches. |
| `recommend` | yes | The PM's recommendation: `yes`, `no`, `wait` or `change`. |
| `reason` | yes | Why that recommendation. |
| `source` | no | Where the proposal comes from, e.g. `Coach review [12]`. |
| `ifRejected` | no | What stays as it is, or what risk remains. |
| `files` | no, one or more | Paths the change touches. |
| `options` | no, two or more | Choices, for an item answered with a value rather than yes or no. Such an item also takes free text. |

```json
{ "kind": "decision",
  "title": "Decide two rule changes from the coach review",
  "why": "Both change a rule only the owner sets.",
  "blocks": [{ "note": "next batch planning" }],
  "decisions": [
    { "title": "Raise the per-ticket token cap",
      "now": "The cap is 60k tokens, set after a ticket spent a whole window.",
      "change": "The cap becomes 80k. Touches the roster.",
      "recommend": "yes", "reason": "Three tickets stopped just under the cap.",
      "source": "Coach review [3]", "ifRejected": "Large tickets keep being split by hand.",
      "files": ["agents/roster.md"] },
    { "title": "Which writes take the record lock",
      "now": "Every write takes it.", "change": "Only some writes take it.",
      "recommend": "change", "reason": "Single writes never collided.",
      "options": ["all writes", "bulk writes only"] } ] }
```

The page's last steps for a decision give the owner two lines to send in the
PM session: `todo <number>: accept`, and `todo <number>: ` with each item's
recommendation to edit. An owner decision is recorded only with the owner's
message quoted, and every item needs an outcome. The hook does this from those
lines; for an answer in other words the PM runs this, or the helper for
an answer given to it (`docs/claude-integration.md`, "Helper Session"), with
`--from-helper`, which refuses a to-do whose steps name an expected output:

```bash
node scripts/owner-todo.mjs done <number> --quote "<the owner's words>" --accept --instance <instance-root>
node scripts/owner-todo.mjs done <number> --quote "<the owner's words>" \
  --answer 1=yes --answer "2=bulk writes, then audit" --instance <instance-root>
```

`--accept` takes each item's recommendation; `--answer <number>=<answer>` sets
or overrides one item with `yes`, `no`, `wait` or `change`, or free text for an
item with `options`. `--answer` may be repeated, and one value may hold several
items, `--answer 1=yes,3=wait`: it is split only at a comma followed by
`<number>=`, so free text keeps its own commas; `Yes`, `Wait` and the others are
read as the page spells them. Without `--quote`, an answer
that does not fit, or an item without an outcome (the refusal names its
number), `done` writes nothing. The closed to-do keeps `quote` and `outcomes`,
one `{ "number", "answer", "from": "recommendation" | "owner" }` per item.
Every item answered `wait` comes back as a new open decision to-do, with the
same `title`, `why`, `blocks`, `steps` and `message` and the waiting items
only, numbered from 1 again; `done` prints its number. Steps or a message that
name item numbers do not hold after that renumbering: write them without.

### Escalations

One kind of to-do needs no PM. When a ticket is escalated (not reviewed in a
second batch, rejected again after an objection or for the same finding,
rejected in a third batch, or run three times or over twice its token
authorization without a commit), the kit
writes it to `reviews/escalations.jsonl` and plans the ticket again only after
the owner lifts the block at a terminal. The dashboard lists every open
escalation as a to-do with a lock, in the order described under "Lock, order
and areas". Its number is `E` and
the escalation's place among those in that file, so it stays the same while
others close.
It gives what the reviewers found and the command that lifts the block,
`node kit/scripts/team-mode.mjs acknowledge <escalation id> --instance .`.
It leaves the page once that command has run; `owner-todo.mjs done` does not
close it, and the script refuses the kind `escalation`.

Its first step names the saved patch of the ticket, relative to the instance,
from the newest of its batches that saved one
(`reviews/held/<run id>/<ticket>.patch` or `left/<run id>/<ticket>.patch`).
Each line of what the reviewers found ends with the rule and `file:line` of the
findings that held the ticket, as `reviews/findings.jsonl` records them. What no
record holds is left out.

The PM can add a note, which the to-do shows under its steps:
`owner-todo.mjs note <escalation id> --text "<text>" --instance <instance-root>`.
It is one paragraph of plain text, at most 500 characters. A second call
replaces the note and an empty text removes it. An escalation that is not open
takes no note. The calls are kept in `reviews/escalation-notes.jsonl`, which only
grows. Each line records how many times the owner had lifted that escalation id
when the note was set. A note ends when the owner lifts the block: an escalation
raised again under the same id starts without it. While
`reviews/acknowledged.jsonl` is there and cannot be read, no note is taken or
shown.

## Quota

The band shows the 5-hour and weekly limits of the Claude subscription. It
needs one answer from the owner, given once per instance. Until then it says
"not set up" and prints both commands with the absolute paths of this kit and
this instance, ready to paste into a terminal in any folder:

```bash
node scripts/quota-statusline.mjs install --instance <instance-root>   # show the limits
node scripts/quota-statusline.mjs decline --instance <instance-root>   # leave the band out
```

In a two-root instance the script is `kit/scripts/quota-statusline.mjs`.

`install` sets `statusLine` in `<instance>/.claude/settings.local.json` to this
script, with absolute paths, and keeps every other key and the file's mode. It
also:

- chains the status line you see today. That is the `statusLine` command of
  the instance's shared `.claude/settings.json` when it has one, otherwise the
  one of your user settings (`$CLAUDE_CONFIG_DIR/settings.json` when that
  variable is set, otherwise `~/.claude/settings.json`). The installed command
  ends with `--then '<that command>'`: the script writes the sample, runs the
  command with the same stdin and prints its output. Install says which of the
  two it chained, prints nothing else from either file and never writes to
  them. A line that is this script alone is not chained;
- copies that command as it is at install time. After you change your status
  line, run `install` again. Other keys of your `statusLine`, such as
  `padding`, are not carried over; add them to the installed entry, where a
  later install keeps them;
- refuses when `settings.local.json` already holds another status line.
  `--replace` puts the quota line in its place. Only the whole command that
  install writes counts as the kit's: a line that runs this script next to
  something else is yours;
- writes a marker to `.claude/quota.json`, so the band says "wired, no sample
  yet" until the first sample;
- in a Git work tree, adds `.claude/settings.local.json` and
  `.claude/quota.json` to `<instance>/.gitignore` when no rule covers them, and
  says to commit that change. Both files hold absolute paths of this machine.
  An ignore line does not apply to a file Git already tracks: install names
  such a file and the `git rm --cached` command to run.

Install never writes through a symbolic link: when `settings.local.json` or
`.gitignore` is one, it stops before changing anything and names the file.

The chained command runs in its own process group, without a controlling
terminal (`/dev/tty` cannot be opened). If it fails, the script prints its own
line (`5h 37% · 7d 12%`). After 3 seconds, or when Claude Code cancels the
run, the script kills the command with everything it started and prints its
own line. A job the command leaves in the background is not waited for and
keeps running.

Running install again changes nothing. After install, start a new Claude Code
session in the instance folder, accept the workspace trust dialog (the status
line stays blank until then) and send one message. The first reply brings the
first sample. Only sessions started in the instance folder refresh it.

`decline` records the answer in `.claude/quota.json` and the dashboard leaves
the band out. It removes the status line that install wrote, and adds the
quota file to `.gitignore` as install does. A status line that you set
elsewhere for this instance still writes samples, and a sample replaces the
answer. Run `install` to change the answer.

### Where the numbers come from

Claude Code pipes a JSON object to the `statusLine` command. Its documentation
(<https://code.claude.com/docs/en/statusline.md>) gives
`rate_limits.five_hour.used_percentage` and
`rate_limits.seven_day.used_percentage` (0 to 100, may be fractional), each
with `resets_at` in Unix epoch seconds. The script reads these from stdin and
nothing else: no credential, OAuth token or keychain entry.

The same page says the object appears only for claude.ai subscribers (Pro, Max
and Ultra), only after the first API response of the session, that each window
may be absent, and that a window is dropped once its `resets_at` passes. With
no window in the JSON, as with an API key, the script prints "plan limits not
reported yet" and keeps what the file holds.

The page names user settings and project settings as the place for
`statusLine`, and the settings precedence puts
`.claude/settings.local.json` above both. That this file is honored was seen
live on Claude Code 2.1.334: a running session picked the entry up within
seconds, without a restart, and the script wrote a sample with both windows.
A project-level status line replaces the user-level one for sessions in that
folder, and the local file replaces the shared one, which is why install
chains yours.

File format (`--quota` takes the same):

```json
{ "source": "statusline", "sampled_at": "2026-11-24T17:58:00Z",
  "windows": { "five_hour": { "used_percentage": 37, "resets_at": 1764003600 },
               "seven_day": { "used_percentage": 12, "resets_at": "2026-11-28T08:00:00Z" } } }
```

`resets_at` takes an ISO string or epoch seconds. When it or `sampled_at` is no
time, the band is unavailable and names the file. A sample older than 5
minutes at collection renders as "Stale" with its sampling time. Before any
sample the file holds the owner's answer instead:
`{ "source": "wired", "decided_at": "…" }` or
`{ "source": "declined", "decided_at": "…" }`.

The weekly limit per model (the per-model row of Claude Code's own usage view)
is not in the statusline JSON, so the band says it is not shown rather than
guessing it.

## Shape

| File | Role |
|---|---|
| `src/dashboard/model.mjs` | The snapshot shape and the Field constructors. The only contract between collector and renderer. |
| `src/dashboard/collect.mjs` | `collect(instanceRoot, opts) -> snapshot`. Read-only. Batch selection and batch-level fields. |
| `src/dashboard/quota.mjs`, `scripts/quota-statusline.mjs` | Reads the quota sample or the owner's answer; the statusline command that writes the sample, with `install` and `decline`. |
| `src/dashboard/batch-facts.mjs` | What the records of a batch prove: its phase, its commits, and why a fact is not known. Every other module takes these from here. Pure. |
| `src/dashboard/ticket.mjs` | One ticket and its three steps, derived from the batch records. Pure. |
| `src/dashboard/page.mjs` | Collects and draws one page, and gives the page that says the dashboard cannot be shown when either fails. |
| `src/dashboard/kit-marker.mjs` | The digest of the kit's code, by which `--watch` sees that the kit changed since it started. |
| `src/dashboard/contain.mjs` | Names a batch whose view or figures cannot be built or drawn, so that the page goes on without it. |
| `src/dashboard/steps.mjs` | The three steps of the batch (review, closing commit, delivery) and the step the page opens on, read off the snapshot. Pure. |
| `src/dashboard/todo.mjs`, `scripts/owner-todo.mjs` | The owner to-do record: its check, its reader, and the command the PM writes it with. |
| `src/dashboard/escalated.mjs` | Open escalations as owner to-dos, read from `reviews/escalations.jsonl` less `reviews/acknowledged.jsonl`. |
| `src/dashboard/escalation-notes.mjs` | The PM's notes on open escalations, in `reviews/escalation-notes.jsonl`. |
| `src/dashboard/render.mjs` | `render(snapshot) -> html`. Escapes every instance string. |
| `src/dashboard/tick.mjs` | The text of a duration and of a ticking time, for the server and for the page script. Pure. |
| `src/dashboard/strings.mjs`, `style.css`, `client.js`, `icons.mjs` | UI copy, styles, the page script (selection, first screen, to-do panel, theme, ticking times, what a reload keeps), inline icons. |
| `scripts/dashboard.mjs` | Argument parsing and stdout. |

Every value that could be mistaken for data is a Field
`{ state, value, source, reason }`:

| State | Meaning | Rendered as |
|---|---|---|
| `available` | Read as is from a record. | The value. |
| `derived` | Computed from records; `source` names the method. | The value, with "(approx.)" when the source is tool activity. |
| `counting` | The record that settles it is not written yet. | "Counting". |
| `stale` | Sampled too long ago (quota only). | The value plus "Stale" and its sampling time. |
| `not-applicable` | The field has no meaning here, or can never be known in this instance: a model for a kit step, a milestone with no declared scope, a token split with no transcripts, a quota band the owner declined. | Left out: no row, band or line. |
| `unavailable` | No source exists today. | "Unavailable" and the reason. Never a sample value, a zero or an empty bar. |

The renderer marks every Field with `data-state`, which the tests read.

## Batch selection

If `<instance>/rw-batch.json` exists, the open batch at the root is shown.
Otherwise the archived batch in `batches/` with the latest `after.json`
`closedAt` (fallback `batch.json` `openedAt`) is shown. A batch whose own
times cannot be read is placed by the opening time at the end of its run id,
then by the time in `abandoned.json`, `commit.json` or `settlement.json`. File
modification times are never used. Only an instance whose `profiles/team-mode.json` says
`router-worker` gets the batch view. When that file cannot be read, or its `mode`
is there and is not text, the page names it and the error in place of the batch view, and
claims no mode. A `status` or project name that is not text costs only itself.

A batch record that is not a valid JSON object is named under Batch records, in Batch
details and in the Batches list. The figures that need it are unavailable, a
count that needs it is `?`, and a phase, a ticket status or a step that needs it
reads "Unavailable". No clock runs on a state the record might have ended, and
no other record stands in for its time or its next step. An absent record
still means its step was not reached. When the `batch.json` of the batch to show
cannot be read, the reason takes the place of the batch view. An archive
folder without a `batch.json` is named too. An archived `batch.json` that gives the
run id of another folder is named under its own folder and does not hide the other
batch. An open `rw-batch.json` that gives the run id of an archived batch and is not
the same record is named under its own file name in the same way. A whole copy of a folder is
the same batch and is listed once.

A time that is no time makes the figures that need it unavailable, and the reason
names its file.

The tool-activity log, `agents/lifecycle.md`, `profiles/project.md` and a
`delivery.jsonl` that cannot be read are named in the part that needs them. One
torn or changed line in `delivery.jsonl` makes the delivery state unavailable. A
field a record does not hold reads "not recorded". When `batches/` itself cannot
be read, the page cannot be shown and says so with its path.

A batch that cannot be shown is named with its folder and its error, its own
figures are unavailable, and the rest of the page renders. A hand-damaged field can still
show a wrong value in its own batch. `scripts/dashboard.mjs` prints one line per
such failure on standard error, with the folder and the stack. When the failure
belongs to no batch, the page says only that the dashboard cannot be shown, with
the error.

## Fields

Paths are relative to the batch folder unless they start with `profiles/` or `.claude/`.
The Panel column names where the field shows: the top (app bar, project line), the path and its step detail (Ticket, Step, Batch step), or a closed section (Batch details, Review evidence, Batches, Subscription detail).

| Panel | Field | State when present | Source | When unavailable |
|---|---|---|---|---|
| App bar | Project name, slug | available | `profiles/team-mode.json` `spec.project`; no file: `profiles/project.md` | No name in either file. |
| Project line | Mode | available / derived | `team-mode.json` `mode`, `status`; no file means no Router/Worker team is installed | When the file cannot be read. |
| App bar, Subscription detail | 5-hour limit and weekly limit (all models): used % in the app bar, with the time left until the 5-hour limit resets (its reset time once that has passed); every reset time and the sampling time in the section | available / stale | `.claude/quota.json` or `--quota` | Not set up (the app bar says "unavailable" and opens the section, whose reason names `install` and `decline`), wired with no sample yet, unreadable file, no valid window. Left out when the owner declined. The weekly limit per model is not shown: Claude Code does not pass it to the statusline. |
| App bar, to-do panel | Open owner to-dos | available / derived | `owner-todo.json` entries without `doneAt` ("Owner to-do" above); no file is an empty list | The file is not valid JSON, has another version or no items list. An entry that fails the script's check, or has the number of an earlier one, is left out and named ("Owner to-do" above). |
| App bar, to-do panel | Open escalations | available / derived | `reviews/escalations.jsonl` lines the owner has not lifted in `reviews/acknowledged.jsonl` ("Escalations" above); no file is an empty list | The kit cannot compare a line with its acknowledgement (a hand-written line its digest refuses). A line that is not JSON, or whose id or ticket is not a word or a number, is left out; the kit writes none. |
| Project line | Milestone name and scope | none | none | Left out: no declared milestone exists in the instance; the tracker is PM-only. |
| Project line, Batch details | This batch tokens | available / derived / counting | `settlement.json` `run.totalTokens` (tickets + guardian, input + cache write). Before settlement, with `--transcripts`: the running sum of this batch's agents (below) | Counting until settlement; Batch details says the figure exists at settlement. Unavailable, "not metered", when the batch was settled with `settle --not-metered`. |
| Project line, Batch details | PM session | available / derived / counting | `settlement.json` `mainSessionTokens`, which is the whole PM session up to settlement, not this batch alone. Before settlement, with `--transcripts`: the main session file so far | Counting until settlement without `--transcripts`. |
| Project line | Batch blockers | available | `after.json` `account.blockers` | Until the batch closes. Labelled batch blockers, not project blockers. |
| Batch details | Instance total | derived | Sum of `run.totalTokens` over every `settlement.json`, one per `runId` | No settled batch, or a `settlement.json` that cannot be read. |
| Project line | Round and ceiling | available / derived | `return.json` `itersRun`; before it, the worker runs in the write-boundary log (below); `batch.json` `args.rounds` | Never: an open batch with no worker call logged shows round 1. |
| Batch details | Ticket total | available | `batch.json` `tickets[]` | Never for a batch. |
| Batch details | Accepted count | available / derived | `after.json` `tickets[].status == passed`; before close `return.json` `verificationStatus` | No engine result yet. |
| Batch details | Run, branch, opened, closed, archived | available | `batch.json`, `after.json`, `abandoned.json` | Closed/archived until they happen. |
| Batch details | Run time | derived | `closedAt - openedAt`; for a batch archived before it closed `archivedAt - openedAt`; now minus `openedAt` while open | When a record that would say when the batch ended cannot be read. |
| Batch details | Waiting for PM | derived / not-applicable | now minus `closedAt` while a halt waits for acknowledgement | An archived batch: no record says when the halt was acknowledged. |
| Batch details | Guardian verdict; guardian and reviews tokens (unattributed) | available / counting | `settlement.json` `calls[]` with `ticket: null`, `reviewCost` | Counting until settlement. Unavailable, "not metered", when the settlement holds no guardian call or no review cost (`settle --not-metered`). Reviews tokens are kit tokens only: the external reviewer's usage is never added to them. |
| Batch details | External reviewer | available / unavailable | `batch.json` `externalReviewer`: the setting line frozen with the batch (ADR 0012, decision 16) | Left out when the batch has no `externalReviewer` record. Unavailable when the record says enabled and released but does not match its digest or holds no `roles` list. |
| Batch details | External reviewer usage · codex-tokens | available / unavailable | `settlement.json` `external.calls[].usage` once settled; before, `rw-batch-external.json` (open) or `batches/<run>/external.json`. Shown as `in N · out M`, each sum `unavailable` when any call's count is | Left out when the batch made no external call. Unavailable, "external reviewer records not read: ...", when the file cannot be read, or when the settlement's `external.calls` is not a list of calls each with an `input` and `output` that is a nonnegative whole count or `unavailable`. |
| Batch details | Output tokens (engine), ceiling, stop line | available / derived | `return.json` `budgetStatus.loopSpent`; `batch.json` `ceiling` (`outputTokens`, `stopLine`), or for an older record `return.json` `budgetStatus.ceiling` and 80% of it | Output: counting until the engine returns. When the engine's meter missed calls (`budgetStatus.unmeasured`, a resumed run) or the settlement holds `run.wholeOutput`: the figure the settlement judged, `settlement.json` `run.wholeOutput.spentTokens`, or `measuredTokens` shown as "at least" when a reading is not whole. Unavailable before the settlement when the engine's meter missed calls. Ceiling: no record holds one. |
| Ticket | Id, title, goal, acceptance | available | `batch.json` `tickets[]` | Goal missing from the record. |
| Ticket | Status | derived | Rules below | Never. |
| Ticket | Attempt and ceiling | available | `return.json` `results[].attempts`; `batch.json` `limits.attemptsPerTicket` | No engine result yet ("Not dispatched"). |
| Ticket | Ticket tokens | available / derived / counting | `settlement.json` `tickets[].spentTokens`; before settlement, with `--transcripts`, the running sum of the ticket's agents | Counting until settlement. |
| Ticket | Output tokens | available | `return.json` `workerTokens + verifierTokens` | No engine result yet. |
| Step | State | derived | `return.json` `workerStatus`, `verificationStatus`; without a `return.json`, the step's last journal event in `settlement.json`, then the tool activity | Pending until one of them exists. "Unavailable" when `settlement.json` cannot be read, or when the worker's close event says only `candidate`. |
| Batch step | Review | derived | Every ticket's reviewers and verdicts (Review evidence below): none required, a verdict awaited (a refused attempt that can be retried, or a provisional first answer, counts as awaited), all passed, or one rejected or not obtained | Not started until the batch closes. |
| Batch step | Closing commit | derived | Per ticket: a sha in `commits.json` or `commit.json`; `abandoned.json`; a commit `after.json` plans. The card counts the committed tickets | Not started until a ticket is accepted. |
| Batch step | Delivery | available | The last state in `delivery.jsonl`, in deliver's own word (`pushed`, `pipeline-passed`, `pipeline-failed`, `merged`, `abandoned`) | Not started while nothing is recorded; the detail says whether there is a commit to deliver. |
| Step | Wrapper | available | `batch.json` `args.plan[]` | No plan entry. Commit step: not-applicable. |
| Step | Model | available / derived | `team-mode.json` `staffing.<duty>` as `<model> · <effort>`, the same label open or settled; the model the transcripts observed is in the token split. Without a staffing entry, the observed model | Neither. |
| Step | Activity, notes, failures, commands | available | `return.json` `worker.outcome/notes`, `verifier.summary/failures/commandsRun`, the `unproven` entries of `verifier.clauses`; commit: `abandoned.json` / `after.json` `next` | No result yet. |
| Step | Last journal event | derived | `settlement.json` `ticketRecords[].journal.events` | "No journal event" before settlement. |
| Step | First tool call | derived (approx.) | `.claude/rw-write-boundary.log.jsonl`, lines of the step's wrapper inside the batch window | No tool call by that wrapper. |
| Step | Step time | derived (approx.) | While the step runs, now minus the first tool call of the wrapper; after it, the span between the first and last | Not running and fewer than two tool calls: journal events carry no timestamps. |
| Step | Tokens | available / derived / counting | `settlement.json` `calls[]` by ticket and duty, one per `agentId`; before settlement, as for the ticket | Counting until settlement. |
| Step | Token split | derived | `measure-spawn.mjs --json` row per `agentId`, with the observed model | The agent's transcript is not in that folder. No `--transcripts`: the row is left out. |
| Step | Artifacts | available | The batch record files, with their `digest` as version | A missing record shows as "not written". |
| Batches | Batches | available / counting | Every batch folder and the open batch, one per `runId`, newest first: phase (`abandoned.json` archived without commit, `commit.json` or a commit in `commits.json` committed, `after.json` closed), halt reason when the engine stopped before its count, passed tickets, commits, settled tokens ("not metered" for a batch settled with `settle --not-metered`) | Shown from the second batch on, or when the only batch cannot be shown. |
| Review evidence | All runs | derived | `settlement.json` `tickets[].spentTokens` for this ticket over every settled batch, one per `runId`, labelled "all N settled runs": a run in progress is not in it | Shown when the ticket ran in two settled batches or more. |
| Review evidence | Estimate against settled, per step | available | The estimate in the task data of `batch.json` `args.plan[].brief` (`execTokens`, `checkTokens`, `reworkTokens`, input + cache write); settled or running tokens of each step; `authorizedTokens` | No task data in the brief. |
| Review evidence | Checker commands and exits | available | `return.json` `results[].verifier.commandsRun` | No verifier result yet. |
| Review evidence | Checker run count | available | `after.json` `checkRuns.commands` (`seen` of `needed`), for the whole batch: the log does not say which ticket a run was for | Left out when the record has none. |
| Review evidence | Kit re-run on the committed tree | available | `after.json` `verification.commands` (the second pass when there was one), whole batch. The heading reads so only when the commit record says that the committed tree was verified. Before a commit it reads "Kit run (whole batch)". It says when the tree was not verified, or when a missing or damaged record leaves that unknown | Until close; left out when the kit ran none. |
| Review evidence | Reviewers and verdicts | available | `after.json` `tickets[].review.required`; the last entry per reviewer in `reviews.json` (`rw-batch-reviews.json` while open). A first answer with no finalization entry after it reads `<verdict> (provisional)`. A review the external reviewer answered reads `security (codex): passed`; one that fell back reads `security (internal after fallback: timeout): passed`, with the fallback's decision 18 row in the `title`; a fallback claim whose reason has no string `code` shows no fallback | Until close; left out when no trigger was recorded. |
| Review evidence | Commit | available | `commits.json`, or `commit.json`, `commits[].sha` of the ticket | Never: "none". |
| Footer | Collected at, timezone, sources found and missing | derived | Host clock and `Intl` timezone; the age counts from the collection | Never. |

Ticket status, first match wins: a `commits.json` entry with a sha is
Committed; a worker status `skipped` is Not run, with the tickets it depends
on (a check-only ticket keeps its own status: only its implementation step
reads Not run); in a closed batch `after.json` `passed` is Accepted · awaiting commit,
and so is `verificationStatus` passed before the close; a ticket the close
record holds (`waitsOn`, or the kit's check of its files) is Held at batch
close · not committed, with that reason, and its steps keep the checker's
verdict; worker `blocked` or `terminal_stop` is Blocked · awaiting PM;
verification failed, or a worker error whose check did not pass, is
Verification not passed · awaiting PM; a check that could not prove an
acceptance clause either way (`verificationStatus` `unproven`) is Acceptance
not proven · awaiting PM, and its check step reads Not proven; the check step
of any ticket lists each clause its checker gave as unproven, with the
checker's evidence line; any other result of a closed batch is Held at batch close; any other
engine result is in progress; no result is Not dispatched, or, in an open
batch, "progress not recorded in the instance".

## An open batch

The engine returns its record only at the end, so before `return.json` exists
the page reads two other sources, and labels both "approx.":

- **Progress** from `.claude/rw-write-boundary.log.jsonl`. The engine runs
  the plan in order, a worker then its checker per round, so a worker call
  after a checker call (or the first worker call) starts a round. Round k is
  ticket k of the plan: it is Implementation in progress (worker calls last)
  or Independent verification in progress (checker calls last); the tickets
  before it are "Ran · outcome recorded when the engine returns", and their
  steps "Finished · outcome on return". The hook logs Bash, Write and Edit
  calls only, so a worker that has only read files so far does not show yet.
  When `maxAttemptsPerTicket` is above 1 a worker run may be a retry, so the
  round shows as "at least" k and no ticket is named.
  A check-only ticket's round is its checker alone, started by the first
  checker call when it is the first ticket. A log line does not say which
  agent wrote it, so once a checker has run, a checker call while the next
  ticket is check-only may be either checker's, and a worker call there is no
  round the plan can name: from that call until the engine returns, the round
  shows as "at least" k and no ticket is named. A batch whose check-only
  ticket is not its first is tracked live only up to the checker before it.
- **Running tokens** from `--transcripts`: the subagents whose type is one
  of the batch's wrappers, whose engine label names one of its tickets (or
  `guardian · <runId>`), and whose first transcript entry falls between the
  batch's `openedAt` and its `closedAt` (or now). Labels and wrappers repeat
  across batches, and a batch settled with `settle --not-metered` lists no
  agent, so the start time is what tells this batch's agents apart. The
  figure is labelled "running" only while the batch is open; a returned,
  closed or archived batch without a settlement shows it as "not settled
  yet".

Rework: "return suggested" comes from `needsFixRetest` or `fixRetestQueue`;
"re-dispatched" only from `priorAttempts` or a journal `prepare` with
`continuationOf`. A suggested return draws a dashed arrow, a re-dispatch a solid
one. When the worker stopped before any change, no arrow is drawn and the note
says there is nothing to return.

No link to a forge (commit, merge request) or tracker item is drawn: no
profile of the kit holds a URL pattern for them, and the page says so in the
review evidence. Adding one is a profile key and an owner decision.

## Token meters

The kit records two units for the same call, and the page keeps them apart:

- **input + cache write** (`input+cache_creation`): settlement, the budget gate's unit. Headline figure for tickets, steps and the batch.
- **output tokens, engine meter**: `return.json` worker and verifier deltas. Shown as a separate labelled line.

No figure on the page adds one unit to the other. The token split from
`--transcripts` shows all four classes side by side without a total.

## Defaults applied

The owner delegated the spec's open questions (spec section 4). Each took the
recommended default:

1. Primary token unit: settlement input + cache write as the headline; output in its own labelled line; never summed.
2. Quota: sampled by the statusline script below and read from `.claude/quota.json`, or from `--quota`.
3. Milestone: no declared scope, so the project line has no milestone.
4. Blockers: batch blockers from `after.json`, labelled as such.
5. Worker blocked vs verification failed: the implement step is red "Blocked (scope/permission)", the ticket "Blocked · awaiting PM", no rework arrow; a verifier that ran no command because there was no candidate is grey "Stopped · no candidate".
6. Guardian and reviews: the guardian is not a step. Its verdict is in Batch details, and under the path when it has findings; guardian and review tokens are in the unattributed lines. Since the redesign of 2026-12-04 the review is a step of the batch.
7. No open batch: the latest archived batch with the pill "Last executed" and the halt, blockers and next step in a PM banner.
8. Instances without a Router/Worker team: a reduced view stating that the batch view is unavailable, why, and what the owner does next.
9. Step time: approximated from the write-boundary log and labelled "approx."; with one tool call it is unavailable once the step no longer runs.
10. Token split: only with `--transcripts`; otherwise "unavailable" with the reason.
11. Refresh: a static file regenerated on demand or by `--watch`; no server.
12. Timezone: the host timezone from `Intl`, printed in the footer.
13. Language: English strings in one table (`src/dashboard/strings.mjs`).
14. Merged/delivered: not checked; the commit step stops at Committed.

One choice beyond the spec: every step panel, closed section and to-do is
rendered on the server into hidden sections, and the inline script only
toggles visibility and rewrites ticking times. No instance text is built in
the browser, so escaping happens in one place.

## Not in this slice

The weekly limit per model, a milestone scope file, a project switcher and
the merge check. Main-session dispatch
(`rw-dispatch.jsonl`) is not read.

## Tests

`node --test tests/dashboard.test.mjs`, `tests/dashboard-damaged-files.test.mjs`, `tests/dashboard-tick.test.mjs` and `tests/dashboard-first-screen.test.mjs`.
`tests/dashboard-record-sweep.test.mjs` gives the fields of every record a wrong value and checks that the page is still drawn
and shows the other batches as before (`SWEEP=full` tries every value on every field). The fixture
`tests/fixtures/dashboard/rw-instance/` is a synthetic batch shaped like a real one, with
host paths written as `<instance>`, `<product-root>` and `<home>`.
