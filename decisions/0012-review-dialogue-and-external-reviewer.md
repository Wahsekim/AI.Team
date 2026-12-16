# ADR 0012: One objection round in a batch review, and an external reviewer

Date: 2026-12-16
Status: Proposed (owner decisions given in session on 2026-12-16; the design below is a draft, not yet reviewed by the external reviewer it describes, and nothing of it is built)

## Context

ADR 0011 gives a Router/Worker batch a Security and an Architect review before
its commits. Two limits of that design showed in use.

1. **A finding cannot be answered.** A "fail" rejects the ticket (decision 14
   of ADR 0011). The PM may know the finding is wrong, for example because the
   reviewer missed a guard in a file it was not asked to read. Its only move
   is to file the ticket again, which costs a whole new batch and a new
   review. Nothing records that the finding was contested.
2. **Both reviewers are the model that wrote the code.** They share its blind
   spots. In the kit's own development, a reviewer of another model family
   (Codex) found defects the internal reviewers and the authors had passed,
   over several rounds on several pull requests.

The owner decided on 2026-12-16:

- A review is a short dialogue, in five steps: the author dispatches; the
  reviewer reviews; the author may object, and only to findings of the high
  level, deciding the low ones alone; the reviewer answers a second time; a
  high finding still not agreed is reported to the owner, and the reviewer is
  not asked again. With no objection at the third step the review is over.
- The second answer comes from the same reviewer session. A new agent would
  read the whole brief again.
- The record keeps results, not the exchange.
- "High" is weighed by risk, cost, blast radius and gain. The owner gives no
  further definition.
- The kit can use Codex as the reviewer and prefers it. It is a setting, on by
  default. The kit does not ask at each review.
- When the external reviewer gives no answer, the review still happens.

## Decision

### The objection round

1. **The levels are the report's own.** A rule reported "fail" is a high
   finding: it rejects the ticket, as today. Everything else a reviewer notes
   (an amber item, a remark) is low: the PM decides alone what to do with it,
   and the record keeps only how many there were.
2. **A high finding says why it is high and how it closes.** Beside the file
   and line it carries one line each for risk (can it be reached in supported
   use), blast radius, the cost of the fix and the gain, and then a closure
   condition that can be shown false (a test, a command, an observation) and
   one nearby variation the fix must cover too. A "fail" without them is a
   refused report (decision 13 of ADR 0011), not a rejection.
3. **The PM may object once, to high findings only.** `rw-batch.mjs review
   --object` takes, per contested finding, the finding's id and the PM's
   reason with its evidence (a file and line, a command and its output). The
   kit writes the objection message itself from them; the PM does not word
   what the reviewer reads. With no objection the verdict stands and the
   review is over: decisions 14 to 16 of ADR 0011 apply as before.
4. **The second answer comes from the same reviewer, on the same brief.**
   Before it sends the objection the kit seals the first answer: the report,
   the reviewer's session, and the length and digest of the transcript up to
   that report. The continuation is accepted only when the session is that
   one, its transcript begins with the sealed prefix and carries the sealed
   brief, and the next message after the kit's objection is the answer. This
   amends ADR 0011's amendment of 2026-11-26 ("a reviewer is dispatched again
   as a new agent, never resumed"): that rule stays for a new brief; a second
   answer has no new brief.
5. **Only the reviewer changes a level.** In its second answer it withdraws a
   finding, lowers it to low, or keeps it. The PM's objection changes nothing
   by itself, and a finding the PM calls fixed is not thereby passed.
6. **The kit derives the outcome from the second answer.**

   | Second answer | Effect |
   |---|---|
   | Every contested finding withdrawn or lowered, no "fail" left | The ticket passes the review |
   | A contested finding kept | The ticket is held as a patch and an owner to-do is written with the finding and the objection, each in one paragraph |
   | A new "fail" that the first answer did not have | It counts: the ticket is rejected under decision 14 |
   | No valid second answer | The first answer stands |

   The reviewer is not asked a third time. A ticket held this way is the
   owner's: the PM does not file it again before the owner answers.
7. **The round applies to review findings only.** A checker's verdict on a
   ticket is not contested this way: its remedy is the fix-retest path and, for
   an unproven clause, a new plan.
8. **A patch after a rejection still needs a fresh review.** The objection
   round does not let an author pass its own fix. This is why the five steps,
   used as a plain working rule between two people, allow "no objection, fix,
   done", and the kit does not.
9. **The record keeps results.** Per high finding: a stable id, the rule, the
   file, and one final outcome among fixed in a later batch, withdrawn,
   lowered, escalated. Low findings are counted. The exchange stays in the
   reviewer's transcript, whose digest the review record already holds.

### The external reviewer

10. **A kit command runs it, not the PM's dispatch.** `rw-batch.mjs review
    --external --reviewer <security|architect>` starts the Codex command line
    in the product's work tree, non-interactive, in its read-only sandbox,
    with the frozen brief on standard input and the report's JSON schema as
    the required shape of the final message. The kit holds the event stream
    the command prints: that stream is the transcript it judges.
11. **The same brief, the same rules.** The external reviewer gets what
    decision 11 of ADR 0011 gives and nothing else, and its report is judged
    by decision 13 unchanged. Its role is the reviewer named: one external
    call replaces one internal call, it does not add a third opinion.
12. **Evidence that a flagged file was read.** The internal rule counts the
    Read calls in the agent's transcript. The external reviewer has no such
    tool. For it the kit puts every flagged text file whole into the prompt,
    under the size rules of the 2026-11-26 amendment (a file over 256 KB is
    judged from its diff; a binary file or a link is named, not read), and
    seals the prompt's digest. A flagged file counts as read when the sealed
    prompt holds it. A prompt that would pass the size the setting allows is
    not sent: that review goes to the internal reviewer.
13. **The second answer resumes the same Codex session** by its id, which the
    first call's event stream gives. Decision 4 applies with the event stream
    in the place of the transcript.
14. **A setting, on by default.** `profiles/review.json` gains
    `"externalReviewer": {"enabled": true, "command": "codex", "reviewers":
    ["security", "architect"], "timeoutSeconds": 900, "maxPromptBytes": ...}`.
    A team turns it off there. Install and the mode switch print one line
    saying that flagged files are sent to the external reviewer's service and
    how to turn that off; the dashboard shows which reviewer judged each
    review. The kit asks nothing at review time.
15. **What is never sent.** The brief is what an internal reviewer would get,
    so the worker's report and the team's records stay out, as today. Before
    an external call the kit runs the team's secret scanner over the prompt,
    when the team has configured one as a verification command (decision 5 of
    ADR 0011); a hit sends that review to the internal reviewer and records
    why. A team with no scanner configured has no such check, and the line
    printed at install says so.
16. **When the external reviewer does not answer, the internal one does.**

    | What happens | What the kit does |
    |---|---|
    | The command is not installed, or the setting is off | Internal reviewer; no attempt is counted |
    | A usage limit, an error, an exit without a final message | Internal reviewer at once; the reason is recorded |
    | No answer within `timeoutSeconds` | The call is stopped, then internal reviewer; the reason is recorded |
    | A report that decision 13 refuses | Internal reviewer; the refusal is recorded |
    | One external failure in a batch | The rest of that batch's reviews go internal; the next batch tries again |

    A failed external call is not an attempt in the sense of decision 17 of
    ADR 0011: those counts start with the internal reviewer. A batch is never
    held because the external reviewer is unavailable, and a review is never
    skipped for it.
17. **Cost is kept in its own unit.** The external call's usage, as the event
    stream reports it, is recorded beside the review and shown apart. It is
    not added to the kit's tokens and not checked against the 300,000 of
    decision 23, which stays the internal reviewer's limit. The brake on an
    external call is its timeout.
18. **First version: the batch review only.** The periodic review, the review
    of commits made outside a batch and the architecture scan stay internal.

## Considered Alternatives

1. **A new agent for the second answer.** Keeps the 2026-11-26 rule whole. It
   reads the brief and every flagged file a second time; the owner ruled it
   out for that cost.
2. **Let the PM pass a ticket when it has fixed the finding.** This is the five
   steps as two people use them. In the kit the author would approve its own
   patch, against decision 13 of ADR 0011. Rejected (decision 8).
3. **The PM dispatches Codex through a plugin agent.** No kit code, and it is
   how the kit's own development used Codex. The kit would not hold the
   transcript, could not seal the prompt and could not enforce the read-only
   sandbox or the timeout. Rejected for the kit; it stays the way of working
   on the kit itself.
4. **Let the external reviewer open the files itself and judge its reads from
   its shell commands.** Cheaper in prompt size. A read would be inferred from
   command text (`cat`, `sed -n`), which is weaker evidence than a Read call
   and easy to get wrong. Rejected in favour of decision 12.
5. **The external reviewer as a third opinion beside the two internal ones.**
   The most coverage and about twice the review cost per batch. Not chosen
   for the first version; the setting's `reviewers` list leaves room for it.
6. **Off by default, or ask at the first review.** What the external reviewer
   itself proposed, because flagged files leave the machine. The owner chose
   on by default with a visible setting.

## Consequences

- A wrong finding can be cleared in one message instead of one batch. A right
  finding the PM contests costs one more reviewer turn and an owner to-do.
- With the setting on, the flagged files of a batch, which are the sensitive
  ones by construction, are sent to a second provider. The line at install,
  the setting and the scanner check are the controls; none of them inspects
  what a file means.
- The external path depends on a command line the kit does not ship: its
  flags, its event stream and its session ids can change between versions.
  The kit pins what it reads from the stream with a recorded sample and
  treats anything it cannot read as an external failure (decision 16).
- The evidence that a file was read differs by reviewer: Read calls for the
  internal one, the sealed prompt for the external one. Both show the file
  was in the reviewer's context; neither shows it was understood.
- Resuming a reviewer for the second answer reopens the weakness the
  2026-11-26 rule closed, in one bounded case. Decision 4 is what bounds it.
- A team whose external reviewer is often at its limit pays for the failed
  attempt in time (up to the timeout once per batch), not in reviews.

## Not decided here

- The numbers: `timeoutSeconds` (900 is a guess) and `maxPromptBytes`.
- Whether the usage the event stream reports is complete enough to show. It
  has not been read yet.
- An external reviewer other than Codex. The setting names a command; the
  first version supports one.
- The objection round for the periodic, outside and scan reviews.
- A measure of how often an objection clears a finding, to tell whether the
  round earns its cost.

## Follow-ups

- [ ] Review of this record by the external reviewer, then the owner's ratification.
- [ ] A recorded sample of the Codex event stream (session id, final message, usage) as a test fixture.
- [ ] Build, as a stack: report shape and levels; objection round for the internal reviewer; external command and fallback; setting, install line and dashboard.
- [ ] A live smoke with the setting on before any instance is pinned to it.
