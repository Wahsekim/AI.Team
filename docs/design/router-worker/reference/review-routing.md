# Review: triggers, state and routing

## Review triggers

[ADR 0011](../../../../decisions/0011-router-worker-batch-review.md), decisions 1,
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
each, the reviewers that take the [periodic review](other-reviews.md#periodic-review); a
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
`sensitivePaths`, which is written in every batch. A trigger in
`profiles/review.json` with `security` as reviewer and those paths as `glob`
patterns stands for every batch: each changed file that matches is flagged
for Security. A team uses `exceptWord` in its own triggers for its own harmless
words; it cannot add one to a kit trigger.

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

[ADR 0011](../../../../decisions/0011-router-worker-batch-review.md), decisions 4,
11 and 12. Built and tested offline.

- **"before"** records the reviewers' wrappers in the batch record
  (`reviewWrappers`, reviewer to wrapper name), read from the roster like the
  workers'.
- **"after"**, when any ticket is flagged, which is every batch with a ticket to
  commit, writes the write boundary in the
  `review` state instead of closed (see
  [write-boundary.md](../write-boundary.md#a-standing-team-adr-0010-decision-12)).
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
  the Read tool, with the rule the judging applies
  ([the verdict](review-verdict.md#review-verdict-commit-gate-and-escalation)). Each flagged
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
  its output are kept with a digest of all of it. When a command
  passes that limit, or prints too much, the kit kills its process group and
  waits up to two seconds for the group to go. The run's record has
  `groupLeft: true` when the group is still there after that. A frozen command
  the owner no longer confirms is named as not run.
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
  B1 of [the verdict](review-verdict.md#review-verdict-commit-gate-and-escalation)). Three exceptions let the latest brief be made again: a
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
  (`row` of the decision 18 table, `code`, `detail`). Where that table joins
  the payload, context and evidence causes in one row, `row` names the one
  that applies: `` Payload over `maxPromptBytes` ``, `Context refused` (by the
  provider), `Context incomplete or uncertain, nothing sent` or `Evidence not
  deliverable`, each with `(decision 21)`. For `EXPOSURE` it is
  `Absolute path in the message (decision 20)`. When several codes apply, `row` and
  `code` are those of the first, and `detail` lists them all. A claim an
  earlier kit recorded keeps its own row and code, such as
  `DISCLOSURE_FINDING`. The last claim is the
  current one. `review-brief` holds the command lease from the reading of
  the claims to its last write, the brief and the call included, so a
  second `review-brief` meanwhile waits up to 45 seconds and then
  refuses. A brief's claims are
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
  opened). The last two set the batch's failure. So does a call of any
  reviewer in the batch that no claim accounts for: a recorded call,
  or a folder `reviews/external/<run>/<reviewer>-<attempt>`, whose brief attempt
  has no claim. The claim or the whole `rw-batch-external.json` was lost, and a
  new call could send the same ticket twice. It is settled before any route, so
  that reviewer is internal as `timeout` and every other one as `batch-failure`,
  whichever is routed first.
- **External.** Otherwise the brief is claimed external, the snapshot is made
  in the review's own folder under the setup base, outside the team, and the
  payload is built and checked. The snapshot leaves out `.codex` and
  `.agents/skills` at the product root (`discovery`); the payload names
  each path left out, up to 8 KB of lines and then a count, and the
  manifest's `leftOut` lists them all. Its `unheld` lists each other path Git
  listed that the snapshot does not hold, with the cause. In both lists a
  name that holds an absolute path is masked, and `pathDigest` and
  `foldDigest` (the digests of the name, and of its composed form without
  case) let the objection round know it again. A manifest an earlier kit
  sealed is still read: its raw names, and the files its content scan left
  out (`flagged`), which stay out. A
  path left out that the payload
  requires, or that any ticket of the batch changed (either name of a
  rename, work set aside included, names compared in composed Unicode
  without case), keeps the review internal
  (`REQUIRED_EXCLUDED`, `REQUIRED_UNDELIVERABLE`). So does a message that
  holds an absolute path of the product, the team, the snapshot or the home
  folder (`EXPOSURE`). The kit does not scan what it sends for secrets or
  personal data, so the project runs a secret scan once before it goes live
  (ADR 0012, amendment of 2026-12-24). What each refusal names, and what to do
  about it, is in "What a
  refusal of the payload says" below. A refused payload, a held patch whose bytes
  differ from the digest the batch froze, or evidence that cannot be read
  supersedes the claim and leaves the batch's failure as it was. A `code`
  payload whose only refusal is its size is split first, as the next item says.
  Then the one first call runs for up to the frozen `timeoutSeconds` (900 by default, up
  to 3600). A report whose `filesRead` does not list as read every path the
  payload holds whole is an invalid final message (decision 21), refused by
  the call's validator: the call fails as `final-message`, and is made once
  more (next item). When the retry fails too, the
  same write makes the batch's later calls internal, also after a kill
  before the fallback claim. A report refused only because every rule of a
  ticket is not checked (`REVIEW_ALL_NOT_CHECKED` as its only refusal code) is
  settled as `not-checked`: only this review goes internal, and the batch's
  later calls still try the external reviewer (ADR 0012, amendment of
  2026-12-25). A failure supersedes the claim with its
  class; a valid answer is
  recorded at once as the provisional verdict, with `provider: "codex"` and
  as its transcript the bytes of the call's event stream the adapter judged
  (their length and digest are recorded when the call is settled), and
  printed as `review` prints one.
- **One retry of an unusable answer** (ADR 0012, note of 2026-12-30). A first
  call that fails as `final-message` is made once more, with the same bytes and
  its own `timeoutSeconds`: the event stream was incomplete, or the final
  message was missing, not JSON or refused. No other class is retried, and
  neither is a call whose process group was not shown ended. A valid second
  answer counts as the first call's would. When the retry fails, for any class,
  the review goes internal as `final-message` with both reasons.
  - The retry takes the key of the first call in `rw-batch-external.json`, and
    `retryOf` keeps the failed call. Its files are named `retry`. The usage of
    both calls is counted, and the settlement lists both.
  - Until the retry is on record the call holds `retryDue`, and the payload is
    kept beside the call's files. The next `review-brief` after a kill there
    makes the retry. It does not when the payload is not the one the sealed
    manifest names, when the snapshot changed, or when the platform has no
    reviewer profile. It also does not when another call failed meanwhile in a
    class that sends the later calls of the batch internal. A failure as
    `context` or `not-checked` leaves the retry due. A kill after the retry was
    recorded makes no third call.
  - In a split review only the failed call is made again. After a kill it is
    made only when every other call had answered and its saved answer still
    passes.
- **A `code` review in several calls** (`src/router-worker/review-split.mjs`; ADR
  0011 and ADR 0012, amendments of 2026-12-25). When the whole payload of a
  `code` review of two or more tickets is over `maxPromptBytes`, and that is its
  only refusal, the kit builds the payload of each ticket alone. It then places
  the tickets from the largest payload down, each in the first call it fits. A
  ticket is never cut. When one ticket alone cannot be sent, the whole review
  goes internal before anything is sent, and the reason names the ticket. Each
  call holds its tickets as a single call would, the shared material whole, and
  a section with the id, title, goal, acceptance and changed paths of the other
  tickets. All calls use one snapshot. Security and Architect reviews are not
  split.
  - The claim holds one sealed manifest: `required` is the union over the calls,
    and `parts` lists the `tickets`, `payload` and `whole` paths of each call. It
    has no `payload` of its own.
  - The calls run one after another, recorded as `code-<attempt>-first-p<n>`,
    with their files named `first-p<n>`. Each may take `timeoutSeconds`, so the
    command can hold the lease for that long once per call.
  - Each report is validated against its own tickets. An item for a ticket of
    another call is refused as `final-message` (`REVIEW_ITEM_UNKNOWN`). The
    saved reports are validated again, each for its own call, before they are
    merged, also after a restart. The merged report is judged
    once against the whole brief, as one attempt. The verdict's transcript is
    `first-parts.json`, a sealed file that names each call's stream, its length
    and its digest.
  - When a call fails, no other call is launched and the whole review goes
    internal. The class of that call decides about the batch's later calls. The
    reason says how many calls had answered. Their answers are not used, and
    their usage stays recorded.
  - A kill between two calls is settled as a `timeout` before the next brief of
    any reviewer is routed. Nothing is resumed. The same holds when the record of
    a call is lost or a saved report no longer passes, also after the review was
    judged: the claim is superseded with that call's class. The settlement then
    reports the external records as incomplete. It says that no answered first
    call is held only when that is so. For a saved answer that no longer passes
    it names the call and the cause, for a first and for a second answer.
  - The PM objects to it once with `review --object`, as to any review; "Second
    answer" below says what is sent.
- **What a refusal of the payload says.** The reason is stored with the
  claim and printed by `review-brief`. An absolute path inside a path, a
  command, a ticket id or a system error it names is shown as
  `[absolute-path]`. A path the snapshot has a record of is shown as recorded,
  also when it was given in another case or Unicode form. It holds no text
  another program wrote. A system error is given by its code. A Git file
  listing that fails while the snapshot is made is given by its exit status or
  signal, with the command to run by hand in the product root to see Git's own
  message, which the kit does not print or keep.
  - **A path outside the snapshot** is named with its cause
    (`REQUIRED_EXCLUDED`, or `REQUIRED_UNDELIVERABLE` when a ticket of the
    batch changed a path left out). When the batch changed more than five
    paths left out, the first five are named and the rest are counted by
    cause.
    - *Its name looks like a secret*, *it is in the team folder*, *in a .git
      folder*, *in a configuration folder of the reviewer's client*, or *its
      name holds a control character*: a name rule, whatever the file holds.
      Rename or move the file if the name is not needed. Otherwise the
      internal reviewer is the right route for that ticket.
    - *The product's file listing did not give this name*. Run
      `git check-ignore -v <path>` in the product root. If Git ignores the
      file, decide whether the ticket should change an ignored file. If Git
      does not, look for a file made after the snapshot, a name recorded in
      another spelling, or a nested repository above the file.
    - *It was not in the product*, *could not be read*, *is not a regular
      file or a link*, or *is a link whose target is not a file of the
      snapshot*: look at the path itself, and at the folders above it for a
      link.
    - *The disclosure check of an earlier kit flagged it*, or *the team's
      scanner could not check it for an earlier kit*: the manifest was sealed
      before the content scan was withdrawn. The finding goes to the owner.
    - *The path is not written in its one canonical form*: the finding or the
      objection must quote the path as Git prints it.
    - *The snapshot holds no record of why*: an earlier kit sealed the
      manifest.
  - **An absolute path in the message** (`EXPOSURE`) is named by the part of
    the message that holds it: a file with its line (a required file, an ADR,
    a held patch or the kit's review protocol), the diff of a path and whether
    the line is a removed one, the text of a ticket, a verification run by its
    number and command, or another section by name. For an objection it is the
    line of the objection's message.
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
  (`timeout`) and prints the internal brief. It launches no other first call
  for the same brief but a retry still due.
- **A second `review-brief`** completes what the latest brief's claim left
  and launches nothing but a retry still due: an internal claim prints its brief again; an
  external claim with no call is superseded as `UNCERTAIN`; a settled call
  is judged or superseded. A `--ticket` that brief does not hold is refused,
  also with `--dispatch`. A brief killed before its claim is never
  dispatched, so the next `review-brief` briefs again.
- **Verification failed.** A brief whose verification command failed or
  timed out is kept unclaimed and nothing is printed to dispatch (exit 2).
  Brief again, or send that brief as it stands with
  `review-brief --reviewer R --instance <root> --dispatch`.
- **Lifecycle entry.** With the setting frozen on, a `review-brief` that
  records an external answer, accepted or refused, then writes the call's
  lifecycle entry, opened and closed in one write, and names its number on
  standard error. `Tokens:` and `Variance:` are `none (external call)`, so the
  variance scan leaves the entry out. `Notes:` holds the usage of the first
  call in `codex-tokens`, summed over the calls of a split review; the settlement holds the usage of every call. An
  entry the PM opened for the call is closed in place, and a closed one is left
  as it is. An entry that cannot be written changes nothing of the verdict:
  standard error gives the reason and the command that writes it,
  `lifecycle-entry.mjs external --instance <root> --review "<run id> R attempt
  <n>"`. That command also works on an archived batch, and run again it writes
  nothing. The next `review-brief` for the same reviewer writes an entry that
  a stop left out, and `close` and `finish` list one that is missing.
  `lifecycle-entry.mjs open` and `close` refuse such a call.
  A `review-brief` that prints an internal prompt names on standard error the
  `- Review:` line its entry needs, by the attempt the verdict will get, and
  the `lifecycle-entry.mjs open` command. The command holds the typical
  figure `before` recorded for the review, or says where to read one for an elective
  review. The kit does not open that entry; `finish` closes it. With the setting frozen off
  nothing is added.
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
  `<reviewer>-<attempt>-second` and the review stays `objected`. With a changed
  snapshot or a refused message nothing is sent, the reason is kept in the
  review's state (`unsent`), and the review stays `objected` too. The command
  prints the answer to each contested finding on one line (`second.answers`),
  and in `next` the judging command with `--accept` for each one kept or
  unanswered. `review --reviewer R --instance
  <root> [--accept <id> ...]`, with no transcript, then judges the settled
  call under the same lease: an answer the adapter accepted finishes as
  `second-answer` exactly as an internal one, after the same checks as a
  first answer (the brief on disk is the one the claim and the recorded
  second call name, every path of the sealed manifest still holds its
  frozen content, and the stream still begins with the bytes the adapter
  judged); otherwise it refuses and records nothing; any other result finishes as `no-second-answer` with its
  reason (`not obtained`, `invalid` or `continuation refused`), so every
  contested finding the PM does not accept is escalated. The final entry keeps the second stream as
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
  - **A split review** (ADR 0012, amendment of 2026-12-25). The objection is
    recorded once, whole. Each call with a contested finding gets its own
    message, with its own findings and digest, on its own thread. The kit derives
    them from the recorded objection and the manifest and does not store them.
    A call with no contested finding gets none. The continuations run one after
    another as `code-<attempt>-second-p<n>`, each for up to `timeoutSeconds`.
  - The command prints `partly-answered` when some continuations answered and
    others did not. A message that may not leave is recorded as a failed
    continuation with its reason, and the others are still sent. When none may
    leave, the review waits for the PM to judge it.
  - Before any launch, each call whose recorded session another call also names
    is refused. In any review, a first call whose recorded session is not the
    thread its seal names is refused too. Nothing is sent for a refused call, and
    its contested findings are unanswered as `continuation refused`. When the
    call's message may not leave either, the message's reason is recorded, and
    they are unanswered as `not obtained`.
  - Each saved answer is validated against its own call's findings, digest and
    tickets when it is judged, and again at `settle`. A continuation that failed,
    was stopped or never launched, or whose answer is malformed, leaves its own
    findings unanswered with its own reason. The PM accepts them with `--accept`,
    and one it does not name is escalated. The other answers stand, and the
    review finishes as `second-answer` when at least one does. `answerTranscript`
    is then `second-parts.json`, a sealed file that names each stream.
  - When the claim is lost, alone or with the whole `rw-batch-external.json`, or
    was superseded, or a saved first answer no longer passes, the objection is
    recorded, nothing is sent, and every contested finding the PM does not
    accept is escalated as not obtained. `review` does the same when this happens after the continuations.
- **Accounting** (decision 23). Settle reads the archived `external.json`
  of a batch frozen with routing on, and no such file otherwise.
  A verdict the external reviewer gave is a `reviews[]` row with `provider:
  codex`, no meter lookup and no authorization; `external.calls` lists each
  call's own usage in `codex-tokens`, each count a number or `unavailable`,
  and the `part` of a call of a split review;
  a call recorded with no result is `stopped`, every count `unavailable`; a
  call the kit refused before launching it has every count 0.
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
