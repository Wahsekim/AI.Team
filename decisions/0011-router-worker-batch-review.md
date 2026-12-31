# ADR 0011: Security and architecture review of a Router/Worker batch

Date: 2026-11-17
Status: Accepted (owner decisions given in session on 2026-11-17; ratified by the owner merging the pull request that adds this record)

## Context

[ADR 0010](0010-router-worker-second-mode.md) makes Router/Worker the kit's
second mode. In that mode three workers execute, check and guard every ticket:

| Agent | What it looks at |
|---|---|
| Checker | The ticket's acceptance criteria and verification commands |
| Guardian | The run: runaway, budget, process |
| Write-limit hook, after-run check | Files written outside the ticket's paths |

None of them looks for a security flaw or a broken architecture rule inside a
file the worker was allowed to edit. The roles that can, Security and Architect,
exist in both modes, but today the PM decides whether to dispatch them, and
nothing checks what a reviewer actually read. The owner's two objections, which
this record answers:

- Whether a review happens depends on one agent's judgment.
- A reviewer that reports no finding has not shown there is no problem.

One placeholder in the kit follows from the same gap: a ticket that carries a
risk flag or plans to edit a sensitive path is refused at the start of a batch
("a security-specific check is required but is not implemented").

## Decision

"Batch" below is one "run N rounds": N tickets.

### Scope

1. **Reviewers are Security and Architect.** The mechanism must allow another
   reviewer to be added later by adding a role and its triggers. No role is
   created now.
2. **Router/Worker mode only.** Specialist mode keeps its rules. Whether to
   port this is decided separately, after the real run of ADR 0010.

### When a review runs

3. **The kit decides, not the PM.** At the end of a batch the "after" command
   compares the batch's changes with a written trigger list and flags, per
   ticket, which reviewer is required. The PM cannot commit a flagged ticket
   without a recorded review. The PM may dispatch a reviewer on its own
   initiative in addition; it can never skip one the kit requires.
4. **Once per batch, before the commits.** At most one Security call and one
   Architect call cover all the flagged tickets of the batch. A batch with no
   flagged ticket dispatches no reviewer.
5. **Tools first.** Where a tool can decide (a secret scanner, a dependency
   scanner, an architecture rule written as a test), it runs as a verification
   command on every ticket. The reviewers cover what tools cannot judge.
6. **A ticket that declares itself sensitive is allowed into a batch.** A risk
   flag or a planned sensitive path no longer refuses the ticket. Such a ticket
   is always flagged for Security, whatever its changes look like, and is never
   committed without a passed review. The refusal is lifted when the review
   exists, not before.
7. **A periodic review** runs every 25 committed tickets (the kit's existing
   hardening interval, adjustable in the charter). It reads what was committed
   since the last one and was not covered by a triggered review: Security once,
   Architect once, under the same evidence rules. The kit enforces it: the
   "before" command refuses the next batch until the review is recorded. It
   blocks no commit; its findings become tickets.

### The trigger list

8. **Two parts.** General triggers shipped by the kit (a dependency manifest; a
   path containing auth, session, token, crypto or secret; a database migration;
   a CI or deployment file; lint and test configuration) and the project's own
   paths and boundaries.
9. **In the team's folder**, not in the product repository. Security and
   Architect propose the project part at bootstrap; the owner confirms it.
10. **Frozen into each batch** when the batch starts. A change between batches
    is written to the PM's ledger and shown at the start of the next batch.
    Adding a trigger needs no approval. Removing one is logged as a removal and
    flagged for the owner's spot review.

### What a reviewer is given and returns

11. **Given:** the ticket (goal, acceptance), the changes and the full flagged
    files, its checklist (the kit's general rules, the project's rules and
    ADRs), and the output of the verification commands. **Not given:** the
    worker's report, the checker's verdict, or another reviewer's opinion. On a
    re-review it gets its own earlier finding.
12. **No write to the product.** During a batch review both reviewers are under
    the write limit, with nothing writable in the product repository. The
    Architect may still write an ADR draft in the team's folder.
13. **The report shows the work.** Per flagged file: read or not. Per rule of
    the checklist: pass, fail or not checked, with the file and line. The
    existing Security verdict shape (green, amber, red per item) is kept. The
    kit derives the verdict:

    | Rule | Effect |
    |---|---|
    | Any "fail" | The ticket is rejected |
    | A flagged file not listed as read | The report is refused |
    | Every rule "not checked" | The report is refused |
    | Single "not checked" items | Allowed, recorded in the ledger |
    | The reviewer's session transcript does not show a flagged file was opened | The report is refused |

### After the verdict

14. **A rejected ticket is not committed.** Its changes are saved as a patch
    file in the team's folder and removed from the working tree. There is no
    automatic rework: the PM puts the ticket back in the backlog with the
    finding attached.
15. **The tickets after it in the batch** are committed only if the
    verification commands still pass once the rejected ticket's changes are
    removed. Otherwise they are all held and saved as patches.
16. **A ticket rejected a second time goes to the owner**, with both findings
    and both attempts. It is not re-queued a third time.
17. **A review that cannot be obtained** (a refused report, no answer) is not a
    rejection. The reviewer is dispatched once more with the reason. If that
    fails too, the flagged tickets are held as patches and logged as "review
    not obtained"; the unflagged tickets are committed. If the same happens
    again in a later batch, it goes to the owner. Flagged tickets are never
    committed with a warning.

### Preventing the same class of problem

18. **A hard control is preferred to a text rule.** When a finding belongs to a
    class that can recur and a tool can detect it, the fix for the class is a
    lint rule, a test or a scanner rule, not a sentence in a role file.
19. **The reviewer finds and proposes.** Its report carries the finding, the
    recommended fix and the proposed control: what the tool must detect, and
    one variation of the same problem. The PM creates the tickets ("fix",
    "add control"); a worker builds the control like any other change.
20. **Three kinds of evidence** before a control may block: it fires on the
    original violation; it fires on the variation; it is silent on the existing
    codebase (each hit is a real violation to fix or proof the control is too
    wide). The checker verifies them as acceptance criteria of the ticket. This
    is a written rule; the kit does not enforce it mechanically yet.
21. **The control is reviewed like code**, because lint and test configuration
    are on the trigger list. The Auditor measures it periodically: how often it
    fired, whether the hits were real, whether the class returned.
22. **The Coach leaves the critical path.** It receives the findings afterwards
    for the lessons index, and writes the text rule and the checklist item when
    the reviewer states that no tool can detect the class.

### Cost

23. **300,000 authorized per reviewer call**, in the unit of a ticket's
    authorization (owner, 2026-11-17). It is set with the other limits at the
    switch and changed with the `limits` command. It is checked at settlement
    from the measured usage, not during the call; the reviewer's turn limit is
    the brake during the call. An overrun is recorded and does not hold the
    tickets. Each batch result states the review cost apart from the ticket
    cost.

## What this changes in ADR 0010

| ADR 0010 | Change |
|---|---|
| Decision 12, after-run checks | Gain the review step: flagging, the reviewers' reports, the hold and patch rule |
| Decision 13, the PM commits at reconciliation | A flagged ticket is committed only after a passed review |
| Decision 7, limits confirmed at the switch | One more limit: the authorization per reviewer call |
| Order of work, step 6 | Split: 6a, the "after" command and reconciliation; 6b, the review |
| Proof 1 | Must include a flagged ticket that passes, one that is rejected, and one whose review cannot be obtained |
| Proof 2 | The real batch must include at least one ticket a trigger flags |

## Consequences

- A review shows which checks were run on which files. It does not prove the
  code is free of problems, and a reviewer can read a flawed file and pass it.
- Detection before the commit is only as good as the trigger list. The periodic
  review is the backstop, and it finds a problem after it was committed.
- An unattended PM session can shorten the trigger list between batches. The
  change is logged and shown; nothing blocks it.
- An unattended run of several batches pauses once every 25 tickets for the
  periodic review. The PM can run it without the owner.
- A reviewer that cannot produce a valid report stalls every flagged ticket
  until the owner looks at it.
- Between a worker's edit of sensitive code and the review, that code exists
  uncommitted on the working branch. Later tickets of the batch may build on
  it; decision 15 covers that case.
- A reviewer sees one batch. A class that appeared several batches ago in
  another module may get a control that is too narrow; the Auditor's periodic
  pass is where that is caught.
- The write-limit file gains a third state (review in progress) beside "batch
  open" and "no batch open".

## Not decided here

- Porting any of this to specialist mode.
- Reviewers other than Security and Architect.
- Enforcing the three kinds of evidence in the kit. If wanted, it comes after
  the real run.

## Amendment of 2026-11-25: generated files of a declared-sensitive ticket

Status: Accepted (owner, 2026-12-23, in session).

On 2026-11-25 a ticket declared sensitive changed 47 files, among them
generated code and translation tables, and Security had to read every one: its
review cost more than the ticket's work and check together. The project part
of the trigger list may now name `generated` patterns. Decision 6 then flags a
declared-sensitive ticket on its other changed paths, or on all of them when
it changed generated files only; triggers are unchanged. Adding a pattern is
logged for the owner's spot review, as a removed trigger is.

## Amendment of 2026-11-26: abort holds flagged tickets, and before names hand commits

Status: Accepted. The owner decided in session on 2026-11-26, accepting the
recommendation of that day's review of the kit.

Decision 3 bound the commits the kit makes. It left open the way out of a batch
the kit will not commit: a finding that holds every commit drops the batch's
reviews, and `abort` of a closed batch, also one in review, sent everything it
left in the work tree to a commit by hand, flagged tickets included. Two rules
close that gap.

`abort` of a batch that `after` closed holds each ticket `after` flagged for a
reviewer that has no passed verdict from each of its reviewers (rejected,
review not obtained, or never reviewed), as `resolve` holds a rejected one: its
changes are saved as a patch under `reviews/held/<run id>/` and taken out of
the work tree, and a later batch takes the patch back as a ticket's `resume`,
where it is checked and reviewed again. A ticket `abort` cannot take out is
left in place and named in the ledger as not passed by a review; `abort` still
archives the batch.

`before` names, in the ledger and for the owner's spot review, every commit made
on the branch since the end of the newest batch archived on it, and freezes
their ids in the batch record. It refuses nothing on that account, and the
periodic review of decision 7 still counts only the commits the kit made.

## Amendment of 2026-11-26: what counts as the reviewer's evidence

Status: Accepted. The owner decided in session on 2026-11-26, accepting the
recommendation of that day's review of the kit.

Three rules make decisions 3, 4 and 13 hold in practice.

A flagged file is read as its kind allows, and the brief and the judging
decide that kind in one place. Text is read when the reviewer's successful
Reads of it, taken together, cover every line of it: a file longer than one
Read returns is read in the ranges the brief gives, each with a limit sized
to about 40 KB of the file, and one Read of its first part no longer counts
for the whole. A text file over 256 KB, such as a large lock file, is more
than the Read tool takes whole: it is not read, and the reviewer judges it
from its diff as the brief shows it, reporting a rule the diff does not let it
judge as not checked for that file (decision 13 allows a single not-checked
rule and records it). This gives up the reading of such a file's unchanged
part, which ranged Reads would cost some 300,000 tokens for a megabyte. An
image, a PDF or a notebook is read by one Read when its leading bytes are that
format's. A binary file, a symbolic link and a file named as media whose bytes
are another format (a Git LFS pointer) are not read; the brief names them, a
link with its target.

Every dispatch with the reviewer's latest brief is judged, so the PM cannot
choose which report counts, and a healthy review is not refused for it. No new
brief is made while the latest one has no verdict, unless a verification
command of it failed, a file it pinned changed, or the earlier kit made it.
Of two dispatches with the latest brief, the earlier is judged first, which
uses the attempt; a file given that does not carry the latest brief is not
judged while a transcript carries it. "No answer" is refused while a
transcript carries the latest brief: a reviewer that stopped without a report
is judged from its transcript. Dispatches with an earlier brief are not waited
for. A reviewer is dispatched again as a new agent, never resumed: a resumed
reviewer's transcript begins with its first brief and cannot carry the next.

A brief whose diff is over its cap still shows, per changed path in ticket
order, the whole diff or else the removed lines while the section fits, every
label and sentence counted, and otherwise names the path with its counts of
added and removed lines; the paths left once not even that fits are named
while the cap allows and the rest counted. A path whose added lines are not shown is to be
opened with the Read tool, and a rule resting on removed lines not shown is
reported as not checked rather than guessed.

Left open: a Read is credited from its input, so a range the tool cut still
counts; a transcript deleted, or in a session under another configuration
folder, is not seen; a periodic review aborted and briefed again leaves its
earlier dispatch unjudged.

## Amendment of 2026-11-26: a rejection counts by its paths too

Superseded by the amendment "a rejection counts with the work it resumes" below.

Status: Accepted. The owner decided in session on 2026-11-26, accepting the
recommendation of that day's review of the kit.

Decision 16 sends a ticket rejected a second time to the owner, and the kit
counted rejections by ticket id only. A rejected ticket filed again under a new
id, on the same paths and with its held patch as `resume`, started its count
again each time. Each adverse outcome the kit records now carries the paths
the ticket changed. A ticket's adverse outcomes are those under its id and
those under any id whose recorded paths overlap the paths it changed, compared
as two tickets claiming one file are; an outcome recorded before outcomes
carried paths counts by its id only. A second time is still a second batch,
and how verdicts are judged does not change. Escalations already written keep
blocking, and are lifted, as before.

The comparison is by path alone. Two unrelated tickets rejected in two
batches on one shared file count as the same work, so the second one is
escalated, and that open escalation blocks every ticket whose paths overlap
that file until the owner acknowledges it.

## Amendment of 2026-11-26: a rejection counts with the work it resumes

Status: Accepted. The owner decided in session on 2026-11-26, when asked, that
a rejection counts with an earlier ticket only when the new ticket resumes that
ticket's held patch. This replaces the rule of the amendment "a rejection
counts by its paths too" of the same day, because under it unrelated tickets
rejected on one shared file escalated each other.

A ticket whose batch froze a held patch as its `resume` continues the work of
the ticket the patch was held for. The kit tells a held patch by its place,
`reviews/held/<run id>/<ticket>.patch`, or, for a copy placed elsewhere in the
team folder, by bytes equal to a held patch under `reviews/held/`. Each adverse
outcome the kit records names the held work its ticket resumed. A ticket's
adverse outcomes are those under its id and those of every ticket whose work
it continues, followed from link to link; paths count for nothing. An outcome
recorded with paths and no link counts by its id only. A second time is still
a second batch, and what an escalation blocks does not change.

The kit does not see a ticket filed under a new id and done again from
nothing, nor one that resumes a copy of a held patch edited outside
`reviews/held/`: each is new work, and its count starts at its own first
rejection. Nor does it follow a link through a ticket whose review
passed: such a ticket leaves no outcome, so when it is held for another reason
and resumed again, the chain ends at it and the earlier rejection is not
counted.

## Amendment of 2026-11-26: what appeared since after is left

Status: Accepted. The owner decided in session on 2026-11-26, accepting the
recommendation of that day's review of the kit.

A file a command wrote at a brief (a cache, a generated file) made `commit`
refuse because the product had changed, with `abort` as the only way out.
`resolve` now records, whether or not it runs the commands again, each path
changed since `after` closed the batch that no ticket to commit holds; `commit`
leaves those uncommitted and names them. A path of a ticket to commit whose
content changed is still refused.
## Amendment of 2026-11-27: a ticket held in review holds the tickets that depend on it

Status: Accepted (owner, 2026-12-23, in session).

Decision 15 commits the tickets after a rejected one when the verification
commands still pass without it. An outside review of main showed what that
leaves open: a ticket that names the rejected one in `dependsOn` was committed
alone when the commands passed, though the PM had declared it builds on the
other.

Inside one batch `dependsOn` is now a delivery dependency. When `resolve`
holds a ticket (rejected, review not obtained), it holds every ticket of the
batch that depends on it, directly or through others, as a patch under
`reviews/held/<run id>/` with the reason `dependency-held` and the tickets it
waits on, before it runs the commands again; the tickets that depend on none
of them are judged by that run as decision 15 says. `commit` refuses a
resolution that keeps such a dependent. A batch that an earlier kit
resolved with a dependent kept, and that is not yet committed, is refused the
same way and is closed with `abort`. The reason is not a rejection: it
does not count toward decision 16.

Not changed: `after` needs no such rule, because a standing batch halts at the
first ticket that does not pass and a dependent always runs later. A
dependency on a ticket of an archived batch is still checked only for its id
and for an owner escalation; the kit does not check that it was committed.

The other reading, kept open for the owner: leave `dependsOn` as an ordering
hint and let decision 15 alone decide. Then this amendment is withdrawn and
the field's row in the reference says it holds nothing.

## Amendment of 2026-12-01: commits made outside a batch are reviewed

Status: Accepted (owner, 2026-12-23, in session).

A real instance's first day of batches began with attended commits by the PM
(a project skeleton, dependency additions), made outside any batch. Neither
the batch review nor the periodic review read them: decision 7 counts only the
tickets in the batch archives. The PM dispatched both reviewers by hand, and
no command built their brief or recorded their verdict.

`rw-batch.mjs outside-brief` and `outside` now brief and judge Security and
Architect on those commits under the rules of a periodic review: the same
brief (files to open, no diff, the reviewer's rules and the ADRs), the same
evidence rules, two attempts, findings for the PM to file as tickets, nothing
held. The commits are those each batch record froze when it opened
(`outsideCommits`), those on the branch since the newest archived batch, and
any the PM names with `--commit` (a commit made before the first batch, which
no batch record can name). A named commit must be on the product's current
branch and not one the kit made in a batch. The review runs between batches
under the review state of decision 7, and no batch opens until each reviewer
has an outcome.

Those commits now count toward decision 7's interval like committed tickets.
None is dropped: a batch record freezes every id, not the first hundred; where
the end of the newest batch cannot be told, the commits of HEAD that no
archived batch holds are counted; where they cannot be listed at all, the
count refuses. A merge is read for what its resolution brought (`git
diff-tree --cc`), and may be named with `--commit`.
A commit a reviewer passed in an accepted outside review leaves that
reviewer's periodic scope, as a ticket its triggered review passed does.

Kept open for the owner: an outside review is on the PM's demand, so a batch
still opens with commits made outside the kit that no outside review read;
`before` names them for the owner's spot review, as before, and they bring the
periodic review closer. The stricter reading makes `before` refuse while any
known commit made outside the kit has no outside review of each reviewer.

## Amendment of 2026-12-02: an outside review holds the diff and asks the triggered reviewers

Status: Accepted (owner, 2026-12-23, in session).

On a deployed instance, five small commits on two configuration files (1 to
30 changed lines each) took ten reviewer dispatches and about 396,000 metered
tokens. Each brief was about 850 lines, of which the change was a few. Three
reviewers wrote that the brief gave no diff, so they could not tell which
lines a commit changed. Both reviewers were dispatched for every commit, the
Architect each time on a file no Architect trigger names.

This amendment changes three points of the amendment of 2026-12-01. The
reading list, the rules, the files to open and the evidence the judging asks
for stay as they were.

1. **The brief holds each commit's diff:** its patch against its first
   parent, after its changed paths, bounded as the diff of a batch brief is.
   Decision 11 gives a batch reviewer "the changes and the full flagged
   files"; an outside reviewer now gets both too. This replaces "no diff" in
   the amendment of 2026-12-01.
2. **The kit asks only the reviewers a commit's paths require,** by the rule
   of decision 3 on the paths Git gives for the commit: the trigger list as it
   stands, both parts, and Security for a commit that changes a path a batch
   froze as sensitive (decision 6). A commit that requires a reviewer is
   always in that reviewer's brief. For a reviewer no commit requires, the kit
   makes no brief and records the commits as not triggering it
   (`not-triggered` in `reviews/outside.jsonl`, with the triggers that decided
   for each commit). A commit that requires neither reviewer is recorded so
   for each. The PM types no part of that decision. Such a commit is not
   passed: it stays in that reviewer's periodic review (decision 7), which
   reads what no triggered review passed. No batch freezes the list for an
   outside review: what the list lost since the newest batch froze it is
   written to the ledger for the owner's spot review when the call records a
   brief or a `not-triggered` line (decision 10), and each line keeps the
   digest of the list that decided. Before the first batch (no intact
   archived batch record), nobody has audited the list and no sensitive path
   is declared, so no reviewer is spared a commit: each reviewer asked gets
   the brief over every commit it has not judged, with the diffs, as before
   this amendment, and the brief and the command's output say so.
3. **One review covers the commits since the last one.** One brief holds
   every commit that requires the reviewer, and one accepted report records
   each. The PM asks once, before the push, not once for each commit.

Kept open for the owner:

- The sensitive paths are those of every archived batch record. The narrower
  reading takes the newest batch's only.
- Every changed path of a briefed commit stays a file to open. A batch brief
  asks only for the paths that matched a trigger; the cheaper reading does the
  same here.
- A periodic brief still holds no diff.

## Amendment of 2026-12-15: an Architect deepening scan every 50 committed tickets

Status: Accepted. The owner confirmed the design in session on 2026-12-15.

Decision 7's periodic review asks whether committed work departs from the
declared architecture. Nothing asked whether the work of many tickets built
up a pattern worth deepening: the same closure repeated, the same
normalisation written in several files. Each ticket's review sees one ticket.

Every 50 committed tickets, counted as decision 7 counts them, the kit writes
a brief for the Architect (`rw-batch.mjs scan-brief`), the PM dispatches the
Architect wrapper with it unchanged, and the kit judges and records the report
(`rw-batch.mjs scan`) under the evidence rules of a periodic review, except
that no file has to be read. Departures from the declared architecture stay
with the periodic review.

1. **Strong candidates only.** The scan reports the candidates the Architect
   would rate Strong, at most 5 a report, each with its files, the problem
   and one location the kit checks exists, the change, the benefit, a rough
   cost (S, M or L), the blast radius, the risk and one observable structural
   acceptance condition. "none" and "insufficient-evidence" (saying what is
   missing) are accepted results. Any other report is refused and the scan
   stays due; the second failure is not obtained, as in a periodic review.
2. **A pinned excerpt.** The method is `config/router-worker/scan-method.md`,
   written by the kit from the `matt` source's `improve-codebase-architecture`
   and `codebase-design` skills, vendored at the pinned commit. It leaves out
   the HTML report, the questioning step, subagents, glossary edits and the
   rule to delete old unit tests. It records the digests of the files it was
   taken from; a test fails when the lock's digest changes and the excerpt's
   does not.
3. **It holds no batch.** A due scan stops nothing: `settle` names it as a
   next step. A briefed scan holds the next batch until it has an outcome or
   is aborted, as the other reviews between batches do. Its cost is metered
   against `authorizationPerReviewerCall`; an overrun is recorded.
4. **The PM decides.** The PM records a decision on each candidate with
   `rw-batch.mjs scan-decide`: queued, rejected or shelved, always with a
   reason; a later decision on the same candidate replaces the earlier one.
   Settle names the candidates still undecided, and the next scan's brief
   shows each earlier candidate with its decision.
5. **At most 3 tickets from a scan.** A queued candidate prints the content of
   its ticket: the candidate's title, its problem and change as the goal, and
   its acceptance condition followed by fixed clauses (the verification
   commands pass; the diff of the batch shows no test deleted, newly
   skipped or loosened, and none left with fewer cases, and the clause is
   unproven where the diff is unavailable or does not show the tests; a test
   tied to the old structure may be rewritten if the diff shows, for each
   rewrite, the behaviour it keeps and the assertion that replaces the old one; a characterisation test
   comes first where the behaviour is not certain; a change that would alter
   what the product does stops the worker). The ticket names the candidate in
   `origin`. `before` refuses an origin whose candidate is not queued, and a
   batch that would bring the ticket ids naming one scan, in the archive and
   in the batch, above 3: a ticket split in two counts twice, a ticket run
   again under its id once.
6. **The Architect reviews them.** A ticket with an origin declares it, as a
   sensitive ticket declares its flags, and the declared origin requires the
   Architect on the paths the ticket changed, whatever the triggers say, with
   decision 6's exception for generated files. The declared reasons of
   decision 6 still go to Security only. Work that ran with an origin keeps
   it when it runs again, under its id or the id that continues it, where the
   kit can follow its earlier runs: a guard against a forgotten field. The
   origin stays the PM's declaration, as a risk flag is; the kit cannot tell
   a candidate's work that was never declared.

## Amendment of 2026-12-22: a base code review of every batch

Status: Accepted. The owner decided points 1 to 3 in session on 2026-12-22.
Points 4 to 8 were set by the PM session on 2026-12-23, under the owner's
delegation of this change; the owner has not read them one by one and may
change any of them.

A batch with no flagged ticket reached the commit with no reviewer: decision 4
dispatches none. No reviewer had general code correctness as its job either.
Security and Architect judge the rules of their own field, on the tickets a
trigger flags. The Checker judges the acceptance criteria and runs the
commands inside the engine run. A wrong result, a race, a swallowed error or a
test that proves nothing could pass all of them. A fault found before the
commit costs one ticket; found later, it also costs the work built on it.

This record decides the review. The kit runs it from the version whose list of
reviewers in `config/router-worker/review.json` names `code`; with an earlier
one, every batch runs as before this amendment.

1. **A third reviewer, `code`.** Every batch that commits at least one ticket
   is reviewed by it before the commits, in one call over all those tickets.
   It judges correctness against the ticket, concurrency, error paths and test
   quality. It is added the way decision 1 foresaw, by a role and a trigger; the
   trigger matches every path. Decision 1 now names three reviewers. In
   decision 4, "at most one Security call and one Architect call" gains one
   `code` call, and "a batch with no flagged ticket dispatches no reviewer" now
   describes only a batch that commits nothing.
2. **No reviewer is removed.** The triggered Security and Architect reviews,
   the periodic review, the outside review and the deepening scan stay.
3. **Needless calls are cut at two wide triggers,** each in a later change of
   its own: `kit.migration` matches Markdown, and `kit.sensitive-word` matches
   part of a word. Done on 2026-12-23 for `kit.migration`: a trigger's match
   may hold `not`, a list of globs it leaves out, and this one leaves out
   Markdown. Every other file under a `migrations` folder still calls Security
   and Architect, whatever its extension. The next batch of a team logs the
   change as a narrowed trigger for the owner's spot review. Done on 2026-12-23
   for `kit.sensitive-word` too: a match may hold `exceptWord`, a list of
   harmless words its `contains` leaves out, and this one lists `author`,
   `tokenizer` and their forms. A word the list lacks still calls Security.
4. **A `code` review that cannot be obtained holds every ticket of the batch.**
   Decision 17 commits the unflagged tickets in that case. With this review no
   ticket that would commit is unflagged. The two attempts of decision 17 stay.
5. **`code` takes no part in the periodic review of decision 7.** That review
   is the backstop for the trigger list, and a trigger that matches every path
   leaves no batch work unread. Decision 7 stays Security once and Architect
   once.
6. **The limit of decision 23 stays at 300,000 per reviewer call.** With the
   kit's default estimate, `before` refuses a batch of eight or more tickets.
   The PM splits it.
7. **Where the external reviewer is on and the team has no setting file,
   `code` is routed to it** with the other default roles. The snapshot of every
   batch then goes to the external reviewer, where before only a flagged
   batch's did. A setting file that exists keeps its role list, edited or not:
   the kit cannot tell the two apart, and it does not widen what a team sends
   out without the team's own act. Where that list does not name `code`, its
   reviews run internally, and the pin prints a note that names the key to
   change.
8. **A commit made by hand gets a `code` review only through the outside
   review.** `before` warns with the number of such commits and does not refuse.

Cost, in the kit's unit (input plus cache creation; cache reads and output are
not in it, so the full cost is higher). No `code` call has been measured. The
kit's default estimate for a reviewer call is 60,000 plus 30,000 for each
ticket: 90,000 for one ticket, 270,000 for seven, and 300,000 for eight, which
reaches the limit.

`agents/auditor.md` and WF-20 in `docs/workflow-catalog.md` say per-change code
review is retired unless the owner directs otherwise. Point 1 is that
direction. The Auditor stays periodic. Both texts are pointed at this review by
the change that turns it on.

Planned separately:

- The change that turns the review on: the list entry, the trigger and the
  rules of `code`.
- The script that staffs `code` in a team already installed. Without it such a
  team could open no batch once the review is on, because `before` refuses
  while a reviewer of the list is not staffed.
- A measured figure on the dashboard, tokens per upheld finding for each type
  of reviewer. Whether the periodic reviews change is decided from it.

## Amendment of 2026-12-22: a smoke beside an open periodic review, and no answer from a reviewer that stopped

Status: Accepted (owner, 2026-12-23, in session).

**A smoke batch may run while a periodic review is open.** The open review
protects four things. Its reviewers, who may be at work, write nothing in the
product and run no shell command. Its id and reviewers live in the write
boundary. The files its briefs pin must not change before the judgment. Its
scope is the counted commits. The smoke keeps each of them: the boundary holds
the review's id and reviewers through the smoke and is then the review's again,
unchanged; the smoke writes only its smoke note, by the same test that keeps its
commit out of the count, and a pinned file that changed still refuses the judgment. A `SMOKE-` ticket
that writes any other file is a business batch. A business batch still waits. An outside review and a deepening scan
still hold a smoke. The smoke's run id is not the review's id, in any case of
its letters, since the briefs of both lie under their ids. The boundary bounds
the reviewers under the wrapper names the review was opened with. A reviewer
whose wrapper has another name since gets no brief in that review: the PM
restores the name, or ends the review with `abort` and briefs again in a new
one. A dispatch made under the old name is still judged.

**`--no-answer` between batches is decided by the transcript.** The amendment
of 2026-11-26 refuses it while a transcript carries the latest brief, so the PM
cannot choose which report counts. A reviewer that was stopped left no report to
choose. For a periodic review, an outside review and a deepening scan,
`--no-answer` is accepted when each transcript that carries the brief holds
no report. A message with a closed fenced `json` block where the kit reads a
report counts as one, whether or not the block parses to a report. Such a transcript
still refuses `--no-answer`, also when the reviewer wrote other messages after
it. The judgment of a reviewer's first answer, in a batch too, reads the
last message whose block parses to a report. The evidence for that report is what the
transcript holds before that message: a later Read does not count for it. The attempt is used. `review --no-answer` in a batch is
unchanged.

## Amendment of 2026-12-25: one `code` review may be made in several external calls

Status: Accepted (ratified by the owner on 2026-12-25).

One `code` review of a batch may be made in several external calls when its
whole payload is over `maxPromptBytes`. Each call holds one or more whole
tickets, everything the single call would hold about them, and the names, goals
and changed paths of the others. The answers are merged into one report, judged
once as one review and one attempt. A ticket that alone is over the limit sends
the whole review to the internal reviewer. Security and Architect reviews are
not split. No limit changes.

This amends decision 4 and point 1 of the amendment of 2026-12-22, which gave
the batch one `code` call. The tickets are placed by payload size, so that the
review takes few calls. A review under the limit stays one call.

**Accepted loss.** A call does not see lines that a ticket of another call
removed: the snapshot shows only the result of that ticket.

ADR 0012 has the matching amendment.

## Amendment of 2026-12-27: a new finding is not a second rejection

Status: Accepted. The owner decided in session on 2026-12-27.

Decision 16 sends every ticket rejected a second time to the owner. A second
review that finds something new, which the author accepts, needs no decision of
the owner. Two rejections in two batches now go to the owner only when the
author objected to a finding in either batch, or when a finding of the second
batch has the same rule and the same file as one of the first, whichever
reviewer raised it. A rejection with no kept findings, from before they were
recorded, proves neither and goes to the owner as before.

Two bounds replace what the narrower rule no longer stops:

- **Three review rounds.** The third rejection of a ticket goes to the owner,
  whatever its cause. A round is a batch. Its kind is `third-rejection`, or
  `repeated-adverse` when a review of the ticket was also not obtained or held
  for the owner.
- **A token bound.** A ticket whose settled tokens, summed over its runs without
  a commit, pass twice `authorizationPerTicket` goes to the owner at the next
  `before`. The runs are those the cap of three runs counts. While this
  escalation, or the one of that cap, is open, a ticket that continues the
  work under a new id is blocked too.

What a review escalation blocks and how it is lifted do not change, nor does decision
17 or the rule for one rejection and one review not obtained.

## Amendment of 2026-12-31: a periodic review over one call's room is made in parts

Status: Accepted. The owner decided on 2026-12-31.

Decision 7 has Security and Architect each read once what was committed since
their last periodic review. On a deployed instance one call read 40 to 49 tickets
and its context was cut back three times, so what it read first was gone when it
wrote its verdict. A periodic review whose material is over one call's room is
now made in parts, one call per part, each under the same evidence rules. The
review is over, and its commits are counted, once each part has an outcome.
Until then the reviewer stays due.

What a reviewer is given to read, the interval and the authorization per call do
not change. A part does not see the tickets of another part, and no call is made
over all the parts. The parts, their cap and this loss are in
`docs/design/router-worker/reference/other-reviews.md`, "A review in parts".
