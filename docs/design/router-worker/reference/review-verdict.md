# Review: verdict, dialogue and resolve

## Review verdict, commit gate and escalation

[ADR 0011](../../../../decisions/0011-router-worker-batch-review.md), decisions 3,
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
    verdict, with the three exceptions of
    [Review state and brief](review-routing.md#review-state-and-brief).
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
  back, inside the product's command lease, so a second one waits up to 45
  seconds for that lease and then refuses. The lock is a folder with one claim file for
  each process, named `<pid>.<token>`. Only the claim of a process that is gone
  is taken over, whatever its age. After five minutes behind one living process
  the waiting command refuses and names the process and the file. A lock file
  an earlier kit left is never removed by the kit: once its process is gone the
  command refuses and says to remove it.
- **The verdict is derived by the kit**, per ticket of the brief: every flagged
  file listed in `filesRead` with `read: true`; every rule of the frozen list
  reported `pass`, `fail` or `not-checked`; not every rule `not-checked`; a
  `GREEN`, `AMBER` or `RED` item, `RED` exactly when a rule failed; each failed
  rule with a fix and a proposed control (`detects`, `variation`,
  `toolCanDetect`). A rule reported more than once for a ticket with
  different results, or a ticket listed more than once with different
  verdicts, is refused. Any gap refuses the report. A failed rule rejects the
  ticket; `AMBER` does not (the ticket is committed and the PM decides what to
  do with the concern, kept as `finding`, which holds the ticket's LOW concerns
  when the reviewer gave no finding text; one that `--pass-amber` passed stays
  listed until then: [The chained commands](after.md#the-chained-commands)). A single `not-checked` is
  recorded in the verdict and the ledger.
- **Report schema 2** (ADR 0012, decisions 1 to 3). The batch review's report
  has `schemaVersion: 2`; the periodic review, the outside review and the scan
  keep schema 1, and archived verdicts of schema 1 are read as before. A
  failed rule is HIGH; its fix and control move from the item to each HIGH
  finding in `findings`: `{id, rule, ticket, file, line, risk, blastRadius,
  cost, gain, closure, fix, control: {detects, variation, toolCanDetect}}`,
  the id `<S|A>-<ticket>-<n>` unique in the report, `line` a positive
  integer, `control.variation` the one nearby variation. A failed rule rests
  on the findings filed under it (their `rule`) and on those its row names in
  `findings`, which may be filed under another failed rule of the ticket: one
  defect that fails several rules is one finding. The kit joins both sides, so
  a row may name nothing when a finding gives its rule, and a finding need not
  be named by a row. The link is checked and not recorded: the ticket's final
  verdict follows the results of all its findings. Each item lists its LOW findings
  (an AMBER concern, a remark) in `low`; `AMBER` lists at least one. A LOW
  finding is `{concern, rule, stillPasses}`: `concern` is one line; `rule` is
  the id of the rule of the brief it is about, or null when it is about none;
  `stillPasses` is one line that says why the concern does not fail that rule, and null
  when `rule` is null. A list in another shape is `REVIEW_ITEM_MISSING`, a
  `rule` the brief does not hold `REVIEW_RULE_UNKNOWN`, a rule with no
  `stillPasses` `REVIEW_RULE_NO_EVIDENCE`, and a rule the ticket reports as
  `not-checked` `REVIEW_RULE_CONFLICT`. A LOW finding may name a failed rule.
  The brief record carries `lowNamesRule: true`; a report for a brief without
  it, made by an earlier kit, lists one line of text per LOW finding. Refusal codes besides those below: `REVIEW_FINDING_FIELD`,
  `REVIEW_FINDING_DUPLICATE`, `REVIEW_FINDING_TICKET` (an id naming another
  ticket or reviewer), `REVIEW_FINDING_UNLINKED` (a failed rule
  names an id that is no finding of the ticket in the report, a failed rule has
  no finding, a finding is filed under a rule that did not fail for its ticket,
  or a finding names no ticket of the brief), `REVIEW_RULE_UNKNOWN` (a
  rule row on a ticket or rule the brief does not hold, or a LOW finding on
  such a rule),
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
  target) is refused without recording an attempt. The codes on
  the report also refuse the first answer of the external reviewer: the review
  then goes to the internal reviewer, with both its attempts left.
  `REVIEW_ALL_NOT_CHECKED` as the only code leaves the batch's later calls
  external
  ([review-routing.md](review-routing.md#routing-of-a-batch-review)).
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
  ([Resolve](#resolve)). `commit` of a flagged batch refuses without a finished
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
  ([ADR 0011](../../../../decisions/0011-router-worker-batch-review.md), amendment
  of 2026-11-26, "a rejection counts with the work it resumes"). Paths count for
  nothing: a line written with `paths` and no `resumedFrom` counts by its id
  only. A ticket with adverse outcomes in
  two distinct batches is escalated when they are two
  reviews not obtained, or one of each (PM decision of 2026-11-22). Two
  rejections are escalated (owner rule of 2026-12-27) when a finding of either
  batch was contested, when the second batch repeats a finding of the first
  (the same rule and the same file, compared as a path under the product root
  without a trailing `:<line>`), or when a rejection has no line in
  `reviews/findings.jsonl`, as before findings were kept. Otherwise the ticket
  is held and may be filed again. A third rejection is always escalated, as
  `third-rejection`, or as `repeated-adverse` when a review of the ticket was
  also not obtained or held for the owner: `{id:
  "ESC-<ticket>-<run>", kind: "second-rejection"|"third-rejection"|"review-not-obtained-again"|"repeated-adverse",
  ticket, reviewer, runIds, paths, findings: [{ticket, runId, reviewer, outcome,
  finding}], at}` (`paths`: the paths the ticket changed in that batch, which
  are the paths of its held patch; `findings` name each line counted, under
  whichever id) in `reviews/escalations.jsonl`, an `ESCALATED` ledger line,
  which names the other ids (`ticket <id> (resuming the work of <other id>)`), and
  the verdict's `escalated` list. Two reviewers rejecting the same ticket in one
  batch count once. A ticket whose runs without a commit reach the cap is escalated by
  `before` with the kind `attempts-exhausted`, and one whose settled runs spent
  too much with `tokens-exhausted` (see "Earlier runs of a ticket").
- **What an escalation blocks** (owner rule of 2026-11-20: report to the human,
  block what is related, replan the rest). "before" refuses a batch that holds
  the escalated ticket, a ticket whose paths overlap the escalated ticket's
  paths (the same comparison as two tickets claiming one file), or a ticket
  that depends on a blocked ticket, directly or through others, in this batch
  or an archived one. Every other batch opens. A ticket that depends on an
  archived ticket whose paths overlap the escalated ticket's paths is not
  blocked: the archived ticket was committed after its own review, and only
  the tickets of the batch are compared by path. An open `attempts-exhausted`
  or `tokens-exhausted` escalation also blocks a ticket that continues the work
  of one of its `tickets` by `continues`, directly or through others. A review
  escalation does not follow `continues`.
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

[ADR 0012](../../../../decisions/0012-review-dialogue-and-external-reviewer.md),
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
  `reviews/findings.jsonl` (one line per HIGH finding: its identity, rule,
  file, line, summary and result, its `closure` when the first answer raised it
  (one line, cut at 300 characters; a finding first raised in the second
  answer, and a line an earlier kit wrote, have none), with
  `rationale: {summary, reason?, transcript?}` when `escalated`, and also
  with `contested: "kept"|"unanswered"` when the PM accepted a contested one), `reviews/tickets.jsonl` (outcome `rejected` or
  `held-for-owner`; after the findings, so no rejection stands without its
  finding lines), an owner to-do per escalated finding in
  `owner-todo.json`, and the ledger line `REVIEW <run> <reviewer> FINAL
  (<event>)`; then the final verdict entry and the state `final`, together.
  The final entry has `finalizes: <event>` and is no reviewer call of its own
  (the validator's Review entries count the first answer's call once). After
  a judged second answer it also carries `answerTranscript: {file, bytes,
  digest}`, the transcript as read then, beside the first answer's
  `transcript`.
  `review`, `review --object`, `review --no-answer`, `resolve` and `abort`
  finish an intent they find first. Each of them takes the product's command
  lease, then the judging claim, and holds both from its checks to its last
  write. `resolve`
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
  finding unanswered and the reason (`continuation refused: ...`,
  `invalid: ...`, `absent: ...`). `--accept <id>`, also beside `--no-answer`,
  accepts a new HIGH finding, or a contested one kept or unanswered; any other
  of them is `escalated`. Another id is refused and nothing is recorded. So is
  `--no-answer` while the sealed transcript holds a valid second answer: judge it. The
  output lists each answer on one line (`answers`).
- **Results.** Uncontested HIGH: `accepted-by-author`; withdrawn:
  `withdrawn`; lowered: `lowered` (counted in the ticket's `low`); kept or
  unanswered: `escalated`, or `accepted-by-author` when the PM accepts it. Per reviewer a ticket is `held-for-owner` with any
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
  (`{ticket, batch, id, rule, file, line, summary, result}`, with `closure`
  when the record has it, and with the
  rationale's reason as `lastWord` when the reviewer's second answer gave
  it, or as `noAnswer` when no second answer came and the reason says why;
  in a split review the saved answers of its calls tell which).
  A line longer than 1000 characters is folded, as every line of a brief
  is. A line with no finding results gives `{ticket, batch, summary,
  result}` from its `finding`. A ticket that resumes nothing, or a copy
  edited outside the held folders, gets neither. The worker of the resuming
  ticket gets the findings of every reviewer the walk finds
  ([stopping-and-resuming.md](stopping-and-resuming.md)).

## Resolve

[ADR 0011](../../../../decisions/0011-router-worker-batch-review.md), decisions 14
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
never changed by it.

`--read <digest8>` names the verdicts the caller read. The value is the start
of the digest of the latest verdict of each reviewer (`{reviewer, attempt,
verdict}`, sorted by reviewer), where the entries `resolve` itself writes
(`finalizes: "resolve"`) do not count. `finish` always gives it, from the
records it decided on. `resolve` takes the product's command lease first and
keeps it until the review state is closed; no command records a verdict without
it. Under it `resolve` compares the value before it makes any verdict final, and
again after, since it may then finish a second answer that a stopped command
left half done. When a verdict came or changed
meanwhile, `resolve` exits 2 and names the reviewer when it can. No ticket is
taken out and no resolution is written, so a `HIGH` can still be contested and
an `AMBER` still stops `finish` without `--pass-amber`. Only when the second
comparison refuses are the verdicts the caller read already final. A batch already
resolved returns its record, whatever the value. Without `--read` nothing is
compared.

Then:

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
3. **Re-verification.** When a ticket was removed and another is still to be
   committed, before or after it in the batch, the kit runs the batch's
   verification commands from the product root, only those that are both frozen in the batch and still in the team's
   confirmed `allowedCommands` (`/bin/sh -c`, 15 minutes each, output truncated
   and digested). If one fails or times out, if none could run, or if a command
   changed the content of a path still to be committed, every ticket after the
   first removed one is also saved as a patch and removed, with the reason
   `verification-failed-after-removal`. If a command changed an earlier
   ticket's path, the holding starts at that ticket. A ticket before the first
   removed one stays when a command fails, and `commit` then refuses the tree as
   not verified. The run records
   `outside` and `outsideTracked` as `after`'s does, over the paths not to be
   committed; `commit` judges them by the same rule (see "Commit"). It also
   records `outsideAtStart`, the paths not to be committed that were already
   changed when it started (an edit by hand, a write when a review was
   briefed, an output of `after`'s run); a run that started on any does not
   verify the commits (see "Commit"). After
   these holds the file check of step 2 runs again, until it holds nothing
   more, so no ticket is committed with a link to a ticket step 3 held. A pass
   counts only for the tickets it ran on. When this check removes a ticket after
   a pass, or a ticket that depends on one, the commands run again on what is
   left, and the last run is the one recorded. Each such run follows a removal,
   so there are at most as many runs as tickets. A `resolve` that was stopped
   and run again holds the same tickets.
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
