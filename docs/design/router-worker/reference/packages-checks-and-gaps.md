# Packages, plan checks, refusals and gaps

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

`before` reads the file and the conventions files after the review list; the plan
checks read them too when a ticket names a package.
It refuses, naming the file and the fix, a file that cannot be read, is not JSON, holds another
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

`before` runs these checks of the tickets, right after their fields are
checked; `rw-batch.mjs plan-check DRAFT.json --instance <instance-root>` runs
them on a draft, with every other check of `before` that needs only the draft
and the team's profiles, and the checks for blocked tickets ("What `plan-check` reports"), and writes nothing.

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
- `read-first-large`: a ticket whose `readFirst` files total more than 150,000
  bytes in the product's work tree. The hint names the total and the three
  largest files with their sizes in bytes. Drop a file the ticket does not
  need, or say in the goal which part of a large file matters. A path that is
  no file of the product counts 0. The rule is in the record, and applies, as
  `read-first-missing` does. It changes no limit and no budget. It only ever hints.
- `no-other-file`: an acceptance item that says only that no other file
  changes ("No other file is changed", "no other files are modified",
  "nothing else changes"), named by ticket and item number. The kit proves
  that itself (a write outside the ticket's paths is not committed) and the
  checker cannot, so the item would hold the ticket as unproven: drop it. It
  is in the record only when a ticket has such an item. It only ever hints.
- `worker-report`: an acceptance item that rests on the worker's own runs or
  report ("negative control, run by the worker", "the worker reports the
  result", "passes in five runs of the worker", "the worker's summary lists",
  "the hand-back names"), named by ticket and item number, with the item's first
  120 characters. A sentence of the goal that matches the same patterns gets the
  hint too, quoted. The checker proves an item by a command it ran or by file and
  line of the product. Neither it nor a reviewer receives the worker's report, so
  the item would hold the ticket as unproven or fail its review: write it as a
  verification command of the ticket, or drop it. The rule reads prose, so it
  hints by default: a product with a worker of its own may get a hint
  that does not apply. A team may set it to `refuse`. Then one form refuses, and
  every other finding stays a hint: an acceptance item which says that something
  "is recorded", "stated", "noted", "listed" or "explained" "in the
  worker's" notes, report, summary or hand-back. The checker and the reviewers
  never receive what the worker writes there, so the item ends unproven and the
  ticket is not committed. Ask for it in a file of the ticket's paths, or as a
  verification command, or drop it. The form needs the "is" (or "are", "be",
  "gets"): "filters by hours recorded in the worker's notes" describes product
  data and is not it. A sentence about something recorded there gives no finding
  when its clause is negated ("no", "not", "never", "without"), when the product
  shows, displays, lists, prints, renders or exports what is recorded there, or
  when the text names a path. A path has a slash and a file extension, ends with
  a slash, or is a path or in a folder of the ticket's `paths`; "pass/fail" is none.
  In the goal the form is a hint. The rule is in the record only
  when a ticket has such an item or sentence.
- `undeclared-delete`: a sentence of the goal or the acceptance that says a
  file is deleted, removed, renamed or moved, when no `deletes` or `moves` entry
  of the ticket names it. A worker cannot delete or move a file. It can only
  empty it, and the ticket then fails its check. The hint names the ticket, the
  paths and the entry to write. The file must exist in the product and lie in
  the ticket's `paths` or `expectedPaths`. The sentence names it by its whole
  path, or by a file name that one path of the ticket alone has. The rule reads
  English and French. It leaves alone a sentence that negates the verb, that
  speaks of the content of a file ("remove the import from src/a.js") or that
  puts the work elsewhere ("in a later ticket"). It knows few forms of a
  sentence, to keep false hints rare: "src/a.js is unused and must be deleted"
  gives none, and a goal or a clause over 4000 characters, or a ticket whose text is over 20000, is not read. So a draft without this hint can still lack an entry. The rule is
  in the record only when a text says so of a path no entry names, and like
  `read-first-missing` it needs the product root. It only ever hints.
- `resumed-red`: a ticket that resumes a patch, whose earlier run ended red,
  comes before every ticket it does not depend on. The patch is in the work
  tree from the start of the batch, so a test it leaves red can fail the tickets
  placed before it. The run is the one in the patch's path
  (`left/<run id>/<ticket>.patch` or `reviews/held/<run id>/<ticket>.patch`), and
  its `after.json` says it: the ticket's check failed, or the ticket passed and
  the kit's verification of the batch failed (`VERIFICATION_FAILED`). The archive
  does not say which test was red. A patch at another place names no run and
  gets no hint. The rule is in the record only when a ticket has `resume`. It
  only ever hints.
- `resumed-together`: two resumed tickets of one batch hold unfinished work and
  run the same verification command (the ticket's `verificationCommands`, else its
  package's, else the batch's). Commands are compared as written: `a&&b` and
  `a && b` are two commands. It refuses by default. Every patch is in the work
  tree from the start of the batch, so the unfinished work of one can fail the
  check of the other in any order. The finding names both tickets and the shared
  commands. Put the tickets in separate batches, or give them commands that do
  not load each other's paths. Work is unfinished when the `after.json` of the
  run in the patch's path gives the ticket any status but `passed`, or gives
  `passed` and the kit's verification of the batch failed
  (`VERIFICATION_FAILED`). When the two share no command the finding is a hint,
  since different commands can still build the same tree. A patch at another
  place names no run and is not caught, and neither is one whose run has no
  intact `after.json`. The rule is in the record only when two tickets have `resume`.
- `slow-command`: a verification command of a ticket whose last recorded run by
  the checker took 300 s or more, half of the 600 s a worker's call may last, or
  did not end in the worker's call. The hint names the command, the seconds and
  the limit. A command several tickets run gives one hint, on the first of them.
  Split the command into several, or narrow it. The time is read from the
  team's `.claude/rw-write-boundary.log.jsonl`: from the line of the approved
  call to its exit line, paired by the call's id. The kit only appends to that
  log, so it holds the earlier batches; only its last 4 MB are read. A run has
  no exit code recorded when its exit line holds none, or when it has no exit
  line and the same agent recorded an exit after it. A line whose time cannot
  be read, a call that returned before it started, and a call id the log holds
  for more than one run and one exit say nothing. The rule is in the record
  only when the part read holds a run of a command of the batch. It only ever
  hints. The measure has limits:
  - Only the checker's runs count. The line of the exec worker's call holds no
    command.
  - For a command moved to the background, the exit line is written when the
    call returns and not when the command ends. Its time is a lower bound.
  - The last run alone decides. A run that failed early hides a slow command,
    and tests added since do not show.
  - A run a person interrupted before 300 s, and a run with no exit line and no
    later one of its agent, say nothing.
  - No exit code is not proof that the command had not ended: the runtime also
    records none when it interpreted the return code.
  - The log is a local file that Git may ignore. A new clone of the team folder
    starts with no measure, and so does a new or reworded command.

The team's `profiles/plan-checks.json`, optional:
`{"schemaVersion": 1, "suiteWide": {"paths": [...], "words": [...]}, "rules":
{"suite-order": "refuse", "unnamed-reference": "hint"}}`. A mode is `off`,
`hint` or `refuse`; `unnamed-reference`, `read-first-missing`, `read-first-large`, `no-other-file`,
`undeclared-delete`, `resumed-red` and `slow-command` take `off` or `hint`. Without the file or the key, `suite-order` is `hint` when `suiteWide`
is given and `off` otherwise, `resumed-together` is `refuse`, and the others are `hint`. A file that is not valid JSON or
not this shape refuses the batch (`BATCH_REFUSED`), naming the file and the fix.

A finding of a rule in `refuse` mode refuses the batch with
`PLAN_CHECK_REFUSED`, unless it has `hint: true`: such a finding stays a hint in every mode. A hint never refuses. The record keeps `planChecks:
{<rule>: {mode, applied, findings: [{ticket, text, hint?}]}}`; `applied` is false
when the mode is `off`, the rule found no ticket to judge, or `read-first-missing`, `read-first-large` or `undeclared-delete` has no product root. `kit-measures.mjs` counts,
per rule, over the batches whose record holds it, the batches where it applied, those with a finding and the findings:
the evidence for moving a rule from `hint` to `refuse`.

`plan-check` prints `{planChecks}` in the same shape, with `briefs` and `review` ("What `plan-check` reports"). Its exit codes are a
contract: 0 no finding or hints only (a finding with `hint: true` is a hint in `refuse` mode too), 1 a rule in `refuse` mode has a
finding that refuses or `before` would refuse the draft, 2 wrong arguments, a draft that cannot be read (not JSON, or a
ticket without an id, a goal, acceptance or paths) or a malformed
configuration. With exit 1 it prints one line per finding that refuses on stderr,
`PLAN_CHECK_REFUSED <rule> <ticket>: <text>`, which no other outcome prints,
and one line per other refusal, `<the code before gives> <the reason before gives>`
(most are `BATCH_REFUSED`), also for a ticket the rules cannot read (exit 2).
A draft that passes is complete: a readable sample with only some of the fields exits 1.
The draft may come before or after `--instance <instance-root>`, so the
command serves as the check of a lesson clause (`docs/lessons-enforced.md`),
which appends its sample last.

### What `plan-check` reports

`before` and `plan-check` run the same code for these refusals
(`src/router-worker/batch-draft.mjs`). `plan-check` prints all of them:

- the form of the batch and of each ticket;
- a lesson the index does not hold;
- a verification command the limits do not list;
- setup commands the owner could not confirm as they are drafted;
- an output estimate over the allowance per ticket or at the stop line;
- an input estimate over `authorizationPerTicket`, and any other text or path
  the brief compiler refuses;
- an exec or check brief over 20000 characters (`maxBriefChars`), with the
  ticket, the duty, the length and the limit;
- an `origin` of another shape, or more than three tickets of the draft from one
  scan;
- a reviewer call estimated to reach `authorizationPerReviewerCall` with two
  flagged tickets or more (`REVIEW_OVER_AUTHORIZATION`). The estimate is read from
  the batches settled at the time `plan-check` runs. A batch settled between
  `plan-check` and `before` can change it in either direction;
- a ticket inside one package that does not name it, or one that does not fit
  the package it names;
- a path that could write a file of `pushGatePaths`;
- a `runId` that is not a plain identifier, or that a closed batch or a review holds;
- `checkOnly` on one of two tickets that share a file, or with a `resume` that is
  not a path the kit saves the ticket's work at;
- a `date` that is not a real calendar date, and a `nextLifecycleNumber` that is
  not a whole number or is over the engine's cap;
- tickets whose briefs alone pass the bound of the engine's arguments
  (`ARGS_TOO_LARGE`). The sizes it prints are the least `before` would find:
  `before` adds the workers' rules, so a draft close to the bound can pass here
  and be refused there;
- a `profiles/review.json`, `profiles/packages.json` or
  `profiles/external-reviewer.json` that is not valid, and a product path that a
  quoted shell command cannot hold;
- a ticket blocked by an escalation the owner has not acknowledged
  (`TICKET_ESCALATED`), as the team's records stand when `plan-check` runs;
- a ticket that waits for a review an abort could not finalize
  (`REVIEW_NOT_FINALIZED`). `before` first tries to finalize that review again,
  which writes. `plan-check` does not try: it refuses with the reason the abort
  recorded, also when the cause is gone since. Once you removed the cause, run
  `before`: it finalizes the review and then judges the ticket.

A draft with a problem of its form gets the form problems and the plan checks
alone. The other checks read a draft whose form holds, so run `plan-check` again
once the form is corrected. `before` stops at the first ticket the brief
compiler refuses. Its sentence names the ticket for a brief over the limit and
for nothing else. `plan-check` reports each
ticket the compiler refuses. In a draft of several tickets it puts the id of a
ticket the sentence does not name in brackets after the compiler's sentence, so its line begins with the
sentence of `before` and is longer by that id. A refusal that reads the batch or
the team (its policy or baseline) is the same for every ticket: it is
reported once and carries no id. The size it gives for the
engine's arguments counts what each ticket depends on and its check-only mark,
as `before` counts them. `plan-check` judges with the limits `before`
would use. When `profiles/team-mode.json` is not a complete profile, or `before`
would refuse its limits (not valid, incomplete, or not the ones the owner last
confirmed), only the form and the plan checks run, and the output says why in
`notChecked`.

The output also holds `briefs`, for a draft that passes and for one that is
refused: `{limit, lines}`, with one line per ticket whose package holds. A line
gives the characters of the exec and of the check brief, the limit, and the
longer of the two as a percentage of it, rounded up:
`T-01: exec 16830, check 16231 of 20000 characters each (85%)`. The lengths are
those of the briefs `before` would freeze. The rest of the line says which run
was counted:

- `first run`: the ticket has no `resume` and no earlier run in the archive. The
  line gives the least a run again would add, so leave that room in a ticket
  close to the limit. A replan of full length adds about 600 characters more.
- `a run again, counted with what the earlier run left`: the count holds the
  paths of the resumed patch, the earlier runs and the `replan`. When a review
  held the resumed work, the line goes on with `exec lists the 2 findings that
  held the work it resumes: do not repeat them in the goal`, or with how many of
  them it lists when the limit leaves no room for all. A brief with no room
  even to name them is refused.
- `a run again, not counted: ...`: the patch cannot be used, the patch or
  another saved patch cannot be read (the line then gives the system's error
  code), or the ticket ran before and carries no `replan`. `before` refuses the ticket for that, and the length is
  the least it can be.

A ticket the compiler refuses for another reason has no lengths, and its line
says so. The count of a run again reads the archive, the patch and the product's
HEAD at the time `plan-check` runs. A batch closed, a patch changed or a commit
made before `before` can change it. For a ticket with `resume`, `plan-check`
asks Git whether the patch applies (`git apply --numstat`, `--summary` and
`--check`, and `git check-ignore`), as `before` does. Git changes no file for
these, and a clean filter the product configures is run by them and can do what
it is written to do. A path that is in `readFirst` and in the patch is named
once in the brief, so resuming a patch can add less to exec than its note and
its paths together. `briefs` is left out when the draft has a
problem of its form and with `notChecked`.

The output also holds `review`, for a draft that passes and for one that is
refused: `{authorization, reviewers, lines, warnings}`. `reviewers` has one entry
per reviewer the draft flags, with the flagged `tickets`, the `estimate` (the
bound that is compared with the authorization), the `typical` cost of a call of
this size (the estimate for its lifecycle entry), the bound's
two parts (`fixed`, `perTicket`), their `basis` and `fit`, how many flagged
tickets fit in one batch for that reviewer (`0` when one flagged ticket alone is
estimated at the authorization or past it; a batch that flags one ticket is not
refused for it). `lines` says the same in one line per reviewer. `warnings` holds the lines `before` prints for an estimate at 80% of
the authorization or more ("Reviewer call estimate" in [before.md](before.md)).
It also holds one line, which `before` does not print, for each reviewer routed
to the external reviewer whose files may pass `maxPromptBytes`. The payload gives
each flagged file whole, so `plan-check` adds up the present size of the existing
files the tickets expect to change (`expectedPaths`, or the `paths` that are
files) and that are flagged for that reviewer, judged by the ticket's paths as
`before` judges them. It warns at 80% of
`maxPromptBytes` or more, and names the bytes, the limit and the five largest
files. A Security or Architect payload over the limit goes to the internal
reviewer, and after the run the batch can no longer be split: split it before. A
`code` review over the limit is made in several calls, each with whole tickets.
Only a ticket that alone passes the limit sends it to the internal reviewer, so
for `code` the sum is that of the ticket with the most bytes, with the ADRs and
the rule texts that every call carries, and the line names that ticket and both
figures. The line never refuses. Not
counted, since a draft does not show them: the diff (up to about 60000
characters), new files, growth, a file only a folder grant covers, and a file no
trigger flags that the payload gives whole because the diff left it out. The
ADRs and rule texts are counted for `code` only, and for Security and Architect
they come on top. For no reviewer are these counted: the protocol, the tickets'
texts, the output of the verification, earlier findings, the list of paths left
out of the snapshot (up to 8192 bytes of lines) and the report form, which every
call carries, and the held patch of a ticket run again, which only the call
with that ticket carries. So a
batch with no warning can still pass the limit. A file a ticket deletes or moves
away, a binary file and a file that is not valid UTF-8 are left out, as the
payload only names them. A file that is a link, or that lies under a linked
folder, is not opened and not counted. A file over 256 KiB is left out too: the
payload gives it by its diff, and whole only when the cut diff leaves out lines
the ticket added, which a draft cannot show.
`review` is left out when the draft has a problem of its form, with
`notChecked`, and when `profiles/review.json` is not valid.

Only `before` can know these, because they can change after `plan-check`:

- the state of the team: the mode, the limits the ledger binds, the staffing of
  the reviewers and workers, the workers' rules files, the write boundary, and
  whether `nextLifecycleNumber` is the one the ledger holds;
- an open, unsettled or undelivered batch, a review in progress or due, a
  review an abort could not finalize whose records name no ticket, and the lock;
- the product's work tree, branch, HEAD, hooks and files, with every `moves`,
  `deletes` and `resume` that is judged against them;
- whether the earlier runs of a ticket allow it to run again and its `replan`
  answers the latest, and the scan decisions behind an `origin`, with the tickets
  earlier batches took from that scan;
- the owner's confirmation of setup commands;
- the size of the frozen arguments with the workers' rules in them, the roster's
  wrappers, and the verification commands on the base tree.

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
`TICKET_ATTEMPTS_EXHAUSTED`, one whose settled runs spent over the token bound
with `TICKET_TOKENS_EXHAUSTED`, and a previous batch not yet merged or abandoned
with `PREVIOUS_BATCH_UNDELIVERED` ("Delivery after settle"). A plan check in `refuse` mode that finds something refuses with `PLAN_CHECK_REFUSED` ("Plan checks"). `commit` and `review-brief` refuse a failed
push-gate check with `PUSH_GATE_FAILED` ("The push-gate check"), and `after` and `commit` refuse a
verification environment changed since `before` with `VERIFICATION_ENV_CHANGED`
("The verification environment").

A refusal for limits, verification commands or setup commands the owner did not
confirm, or for a write boundary the owner must rebuild, records an owner to-do,
once per cause, and `ownerTodo` beside `errors` gives the to-do's number
(`docs/dashboard.md`, "To-dos the kit records"). Commands the confirmation would
refuse as drafted record none: the PM corrects the draft.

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
  commits included. A branch with no archived batch is compared with the commit
  the team went live at (`reviewsFrom` in `profiles/team-mode.json`), which a PM
  session can rewrite too. A team with no such record is not compared there, and
  `before` says so (`notVouchedFor`) until a batch that said it is archived.
- **Earlier runs are told by id, by `continues` and by the saved patch a ticket
  resumes.** The same work filed under a new id and done again from nothing,
  with no `continues`, starts a new count: the kit cannot tell it from new
  work, and the field is the PM's to fill. So does a copy of a saved patch edited outside `left/` and
  `reviews/held/`. The count is read when a batch opens: several tickets of one
  batch that continue the same work each open on the runs before it. Such tickets
  are the halves of a split and stay apart afterwards; a half filed in a later
  batch than the other counts the other's runs without a commit. A run that was not committed although the work later landed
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
  detected** ([What decides the limits](stopping-and-resuming.md#what-decides-the-limits)); nor is a forged acknowledgement line that carries the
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
