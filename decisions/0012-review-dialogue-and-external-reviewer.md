# ADR 0012: One objection round in a batch review, and an external reviewer

Date: 2026-12-16
Status: Accepted (ratified by the owner on 2026-12-16; reviewed by the external reviewer on 2026-12-16; decisions 19 to 21 amended by the owner on 2026-12-16 (reviewer boundary); decisions 18, 19 and 22 amended by the owner on 2026-12-17 (restart, credential, launch, continuity); decisions 19, 20, 22 and 24 amended by the owner on 2026-12-18 (read confinement, flagged files); decisions 18, 20 and 24 amended by the owner on 2026-12-24 (content scan withdrawn); decision 18 amended by the owner on 2026-12-25 (every rule of a ticket not checked); decisions 17, 18, 21 and 22 amended by the owner on 2026-12-25 (a `code` review in several calls); decision 15 amended by the owner on 2026-12-26 (default of `maxPromptBytes`); decisions 9 and 10 amended on 2026-12-26 (the author accepts a kept finding); build rows 1 to 6 are merged, row 7 is not built, and the release flag of decision 16 is on since 2026-12-18, when the owner decided to release before the evidence of decision 24 is complete (PR #275))

## Context

ADR 0011 gives a Router/Worker batch a Security and an Architect review before
its commits. A "fail" rejects the ticket (its decision 14), and the PM cannot
answer a finding it knows to be wrong except by filing the ticket again. Both
reviewers are the model that wrote the code. In the kit's own development a
reviewer of another model family (Codex) found defects the internal reviewers
had passed.

The owner decided on 2026-12-16:

- A review has five steps. (1) The author dispatches. (2) The reviewer
  reviews. (3) The author may object, only to HIGH findings, and decides LOW
  findings alone; with no objection to a HIGH finding the round ends here.
  (4) The same reviewer gives a second answer in the same conversation.
  (5) A HIGH finding still not agreed goes to the owner, and the reviewer is
  not asked again. Levels may change during the exchange.
- Levels are measured by risk, blast radius, cost and gain. The owner gives no
  further definition.
- Only results are recorded, not the exchange.
- The kit has an external reviewer (Codex), preferred, as a setting that is on
  by default and not asked each time. When Codex cannot answer, the kit falls
  back to the internal reviewer. It never waits and never skips the review.

## Decision

The record has two parts, built and released separately. Part A is the
objection round with the internal reviewer. Part B is the external reviewer.
Both apply to the batch review only. The periodic review, the review of
commits made outside a batch and the architecture scan keep ADR 0011 as it is,
with report schema version 1 and no objection.

### Part A: the objection round

1. **Level.** A finding the reviewer reports with a failed rule is HIGH. Any
   other finding (an AMBER item, a remark) is LOW. The reviewer weighs risk,
   blast radius, cost and gain before it chooses "fail"; there is no score.
2. **Finding shape.** A batch report has schema version 2. Each HIGH finding
   carries an id unique in the report (`<reviewer initial>-<ticket>-<n>`, for
   example `S-T7-2`), its rule, ticket, file and line, one line each for risk,
   blast radius, cost and gain, a closure condition that can be shown false,
   one nearby variation, and the fix and control of ADR 0011 decision 19. A
   rule may carry several findings. A failed rule row names at least one HIGH
   finding, and each HIGH finding names a failed rule. A missing field, a
   duplicate id or an id naming another ticket refuses the report (ADR 0011
   decisions 13 and 17). Schema version 1 archives are read as before.
3. **LOW findings are the PM's.** The PM decides alone what to do with them;
   the record keeps their count per reviewer and ticket. The batch review
   protocol (`config/router-worker/review-protocol.md` and its deployed copy)
   drops its rule that the PM files every AMBER concern as a backlog ticket.
4. **Review states.** A batch review, keyed by run, reviewer and brief, is
   `briefed`, then `provisional`, then optionally `objected`, then `final`. An
   accepted first report is sealed as `provisional`: its report digest, its
   transcript (or event stream) length and digest up to the report, and its
   HIGH finding ids. A provisional review writes no adverse outcome, no
   escalation and no held patch.
5. **Finalization.** A review becomes `final` when `resolve` runs on a
   provisional review (no objection), or when the second answer is judged, or
   when it is declared not obtained under decision 10, or when `abort` runs.
   Adverse outcomes and escalations are written once, at finalization. `abort`
   finalizes a provisional review as unobjected and an objected review under
   decision 10. Finalization is one recoverable step: the kit writes a
   finalization intent (review key, finding results, outcome and escalation
   lines), then the history (skipping lines already there, as `recordOutcomes`
   does today), then the verdicts, then `final`. A command that finds an
   intent without `final` completes it first. An objection is refused once the
   review has an intent. Each state change names the state it leaves and is
   refused when the stored state differs. Objection, `review`, `resolve` and
   `abort` hold the product's command lease (`acquireLease` with `command:
   true` in `lease.mjs`, as `resolve` and `commit` do today) from check to
   last write. State and intent are written as verdicts are today (temporary
   file, then rename); a restart never asks for a new first answer once one is
   sealed.
6. **Objection.** `rw-batch.mjs review --object OBJECTION.json --reviewer
   <security|architect> --instance <root>`, once per review. The file lists
   contested HIGH ids, each a HIGH id of the sealed first answer, each once.
   Per id it gives a reason of at most 1,000 characters and at least one piece
   of evidence: a product path with a line range, which the kit reads at the
   batch's frozen content and quotes, or the id of a verification run already
   recorded in the batch, whose recorded output the kit quotes. The PM gives
   no command to run and no output text. The kit writes the message, with the
   PM's reason and every quote fenced as data, and seals its digest.
7. **Continuation, internal reviewer.** The objection goes to the same agent
   in the same conversation. The second answer is accepted only when the
   transcript is the sealed one, its bytes up to the sealed cut are
   unchanged, the first user turn after the cut is the kit's objection message
   with the sealed digest, and the only other entries after the cut are the
   reviewer's tool calls, their results and one final answer. Reads after the
   cut do not count toward the first answer's evidence. This is the one
   exception to ADR 0011's amendment of 2026-11-26 ("a reviewer is dispatched
   again as a new agent, never resumed"), which holds for every new brief.
8. **Second-answer schema.** The second answer gives, for each contested id
   and only those, `withdrawn`, `lowered` or `kept` with one line of reason. It
   may carry new findings in the shape of decision 2 (see decision 9). A missing, duplicate or foreign contested id makes the
   second answer invalid.
9. **Outcome per finding.**

   | First answer | PM | Second answer | Finding result |
   |---|---|---|---|
   | Invalid or absent | None | None | No finding; ADR 0011 decision 17, or decision 18 for Codex |
   | No HIGH | Decides LOWs | None | Nothing to resolve |
   | HIGH | No objection | None | `accepted-by-author`: rejects the ticket (ADR 0011 decision 14) |
   | HIGH | Objects | Withdrawn | `withdrawn`: cleared |
   | HIGH | Objects | Lowered | `lowered`: a LOW the PM decides |
   | HIGH | Objects | Kept | The author accepts it (`accepted-by-author`) or sends it to the owner (`escalated`) |
   | HIGH | Objects | Invalid, absent or unavailable | The author accepts it (`accepted-by-author`) or sends it to the owner (`escalated` as unresolved) |
   | HIGH, several | Objects to some | Any | Each uncontested HIGH is `accepted-by-author` |
   | HIGH | Objects | Carries a new HIGH | The new HIGH is admitted: the author accepts it (`accepted-by-author`) or sends it to the owner (`escalated`). There is never a third answer |

10. **No second answer.** A missing, invalid or unavailable second answer
    leaves each contested HIGH `escalated` as unresolved, unless the author
    accepts it (`accepted-by-author`). No other reviewer
    answers in its place: an internal reviewer never continues an external
    reviewer's conversation, and no new agent is dispatched for it.
11. **Outcome per ticket.** For one reviewer: any `escalated` finding holds the
    ticket as a patch and writes an owner to-do; otherwise any
    `accepted-by-author` finding rejects it; otherwise the reviewer passes it.
    Across reviewers: held for the owner comes before rejected, and a ticket
    is committed only when every required reviewer passes it. Example: Security
    keeps a contested HIGH while Architect has an uncontested HIGH on the same
    ticket; the ticket is held for the owner and both results are recorded.
    The PM does not file a held ticket again before the owner answers.
12. **Record.** Results only. A HIGH finding's identity is its originating
    review key (run id, reviewer and brief attempt from the verdict record,
    and the ticket) plus its report-local id, which alone can recur across
    runs. Per finding the record keeps that identity, rule, file, line and its
    result from decision 9. A later resolution (the run and ticket whose
    review passed the resumed work, or the owner's answer) is a separate entry
    linked by that identity. LOW findings are counted. An escalated finding
    and its owner to-do carry one rationale: the finding's one-line summary,
    the reviewer's one-line reason for `kept` or, with no second answer, why
    it is unavailable (absent, invalid, not obtained, continuation refused),
    and the transcript's or stream's path and digest. For a HIGH finding
    first raised in the second answer the summary alone is the rationale.
13. **Checker verdicts are not contested.** Their remedy stays the fix-retest
    path and, for an unproven clause, a new plan.
14. **A rejected patch is reviewed again by the role that rejected it.** A
    ticket that resumes held work, as ADR 0011's amendment "a rejection counts
    with the work it resumes" recognizes it, is reviewed by every role whose
    `accepted-by-author` or `escalated` result held that work, or whose
    archived `rejected` outcome (the legacy value in `escalations.mjs`) did,
    whatever the current triggers and declarations say. Its brief carries that
    role's earlier findings (ADR 0011 decision 11); for an external review
    they must pass decision 20, else that review is internal. Work that
    amendment does not recognize (a copy edited outside `reviews/held/`, work
    done again from nothing) is new work and gets the reviews its triggers
    give.

### Part B: the external reviewer

15. **Setting.** `profiles/external-reviewer.json` holds exactly
    `{"schemaVersion": 1, "enabled": true, "roles": ["security", "architect"],
    "timeoutSeconds": <n>, "maxPromptBytes": <n>}`; unknown keys, a role that
    is not a kit reviewer and numbers outside the kit's bounds refuse it. A
    missing file means these defaults, so existing and new instances are on.
    Install, the mode switch and the pin of a kit with Part B write the file
    and print one line: the product snapshot may go to the external reviewer's
    service, and how to turn that off. The batch freezes the effective setting
    at `before` with its digest. The kit asks nothing at review time.
16. **Release gate.** The effective setting is on only when the profile says on
    and the kit's own release flag is set. The flag is set by the last Part B
    pull request, after the release criteria of decision 24 are met and a live
    smoke has passed on them. Until then every review is internal, and the
    install line and the dashboard say "external reviewer on, not released in
    this kit: all reviews internal".
17. **One routing path.** `rw-batch.mjs review-brief` routes. Before launching
    either provider it persists, under the command lease of decision 5, a
    dispatch claim for the review key (route, provider, brief digest). A
    second `review-brief` for the same key finds the claim and exits without
    launching. A fallback to internal is a new claim that supersedes the first
    and names its reason. For a role routed external it runs the external call
    itself and records the judged first answer, or records the fallback claim
    and prints the internal brief. `review` refuses a transcript for a brief
    routed external unless its fallback is recorded. A brief whose
    verification command failed or timed out is kept unclaimed and nothing is
    launched; the PM briefs again, as today, or launches that brief as it
    stands with `review-brief --dispatch`. One brief has one first answer, so
    the PM cannot choose between two reports. `review --no-answer` is refused
    for a brief routed external; a provider failure is a recorded fallback
    (decision 18), and the internal reviewer's own no-answer rule applies
    after it.
18. **Fallback before a valid first answer.**

    | Condition | Kit behavior | Later external calls in the batch |
    |---|---|---|
    | Setting off or role not listed | Internal, no external attempt | Unchanged |
    | Dispatch claim for the key already held (decision 17) | Exits, nothing launched | Unchanged |
    | Executable missing or unusable | Internal at once | Internal |
    | Authentication missing, expired or refused | Internal, no interactive login | Internal |
    | Usage limit or provider error | Internal at once, no wait for a reset | Internal |
    | Timeout reached or process stalls | Process stopped, late output ignored, internal | Internal |
    | Final message missing, malformed, incomplete, or refused under ADR 0011 decision 13 for any cause but the next row's | Internal | Internal |
    | Report complete and well formed, refused only because every rule of a ticket is not checked (amendment of 2026-12-25) | Internal | Unchanged |
    | Payload over `maxPromptBytes`, context refused, evidence not deliverable (decision 21) | Internal | Unchanged |
    | Disclosure check finds something or cannot run (decision 20) | Internal, before anything is sent | Unchanged |
    | Valid report with HIGH findings | Accepted, no fallback | Unchanged |
    | Valid first answer, failed continuation | Decision 10 | Unchanged |

    "Internal" switches only that review to the internal reviewer, with both
    attempts of ADR 0011 decision 17. The batch's external-failure state is
    stored with the batch and survives a restart; the next batch tries again.
    The event stream and final message are written to files opened before the
    call; a restart judges what they hold and never makes a second first call
    for the same brief.
19. **Isolation and the product snapshot.** The only project content the
    reviewer can read is a read-only snapshot of the product under review:
    what Git shows in the product root (`git ls-files -co
    --exclude-standard`, so uncommitted batch work is in it), minus
    secret-looking names (`.env` and `.env.*` except `.env.example`, `*.pem`,
    `*.key`, `*.p12`, `*.pfx`, `id_rsa*`, `id_ed25519*`, `.netrc`, `.npmrc`)
    and links whose target is not in the set; no `.git` directory, and
    nothing under the team root when that lies inside the product. The file
    set is the one of the workers' search (`searchable` in
    `src/router-worker/search.mjs`: secret names matched without case, no
    control character in a path); the link rule, `.git` and the team root are
    the snapshot's own, and the search's size and binary limits do not apply.
    Inside it the reviewer reads and searches freely and decides its own
    coverage. Both calls run with `--skip-git-repo-check` and `--sandbox
    read-only` in a per-review directory holding only the snapshot, with a
    kit-owned Codex configuration home per review that has no MCP server, no
    hook, no trusted project and no user instructions. The payload frames
    source, diffs and objection text as quoted data. None of these confines
    filesystem reads, and this record does not claim it. Only the sentinel
    test shows confinement: a file planted outside the snapshot and the
    per-review configuration home (live product tree, other projects, user's
    home) is unreadable by the reviewer process, and an MCP server in the
    user's own configuration is unreachable. It stays the release gate: until
    it passes, every review is internal. A build may reach it with a separate
    OS user, a container that mounts only the snapshot, or another means the
    test proves; this record does not choose. The executable is resolved
    once; its path, version and sha256 go in the evidence manifest (a path
    proves location, not trust). An executable whose trust cannot be
    established before launch is refused and the review routed internal
    (decision 18); the build chooses how trust is verified.
20. **Disclosure check.** The kit checks the exact bytes of each outgoing
    message, the first payload and the objection message, before sending. A
    built-in check looks for private keys, access tokens, authorization and
    cookie headers, credential assignments, and personal data (email
    addresses, phone numbers, postal addresses, identity and payment card
    numbers). A team may add a scanner with this contract: it reads one file
    path argument, exits 0 when clean and 1 on a finding, and any other exit
    or a timeout is an error. The bytes scanned are the bytes sent: the kit
    builds the final buffer, records its sha256 before launch, runs every
    check on that buffer, pipes the same buffer to the reviewer's standard
    input and appends nothing after the scan. A finding or an error routes the
    first call internal and leaves a contested HIGH `escalated` at the second
    call. Before launch every snapshot file is checked too, by the same
    built-in check and by the team's scanner when configured. Both run
    locally and cost no tokens, and the snapshot holds uncommitted work that
    the team's CI has not scanned yet: a finding here is cheaper than one
    after the content has left. A flagged snapshot has the same two outcomes. When the eligibility of any outgoing
    byte, snapshot included, is uncertain, the review is internal. No file is
    redacted and credited as read. What may leave the machine is the checked
    prompt and the snapshot, nothing else; team files are in neither. A
    product path the snapshot excludes gives the prompt no evidence either:
    not its content, not its diff lines, not a quote in an objection. A
    required file among them routes the review internal.

    What the prompt may hold (the snapshot is bounded by decision 19 alone):

    | Sent | Never sent |
    |---|---|
    | Ticket goal and acceptance | Worker report, checker verdict, other reviewer's opinion |
    | Kit and project rules, the ADRs the review list names | Charter, profiles, lessons, role files, ledgers, logs, memory |
    | The kit's batch review protocol for this provider | The wrapper's reading list |
    | Diff of the ticket's paths, paths relative to the product root | Absolute paths, environment values |
    | Required files of decision 21, whole | Any file the disclosure check flags |
    | Verification commands with exit status and recorded output tail | Secrets the verification environment resolves |
    | The kit's objection message (decision 6) | Text the PM wrote outside that message |
    | The role's own earlier findings on resumed work (decision 14) | Another role's findings |
 21. **Evidence manifest.** For an external review the kit seals a manifest of
     every required path: the flagged files, every file whose added lines the
     diff omits, the held patch when the diff of resumed work is over its cap,
     and the ADR text the review list names for the role. Per path it records
     the kind (as `read-coverage.mjs` decides it), the frozen content digest
     and the evidence supplied. A required text file is included whole and
     byte-exact; a file over 256 KB is judged from its diff only when the diff
     sent holds all its added lines. A file whose added lines the capped diff
     omits (`overCap` in `review-brief.mjs` shows its removed lines or its
     name) is included whole if it passes decision 20 and fits
     `maxPromptBytes`; otherwise the evidence is inadequate and the review is
     internal. A binary file or a link is named. A required image, PDF or
     notebook, or a required file that cannot be delivered whole, routes the
     review internal. A required file counts as read when the sealed
     payload holds it, the report lists it as read and its content is
     unchanged at judgment. This replaces, for this provider only, the
     transcript row of ADR 0011 decision 13; the other rows apply unchanged.
     Beyond them the reviewer may read anything in the snapshot. The
     manifest records the snapshot digest (over its sorted paths and file
     digests). The first answer names the paths it read beyond the prompt in
     `readBeyondPrompt` (optional for the internal reviewer, who has Read,
     Grep and Glob); the kit records it and does not judge coverage.
22. **Invocation and continuity.** The first call is `codex exec
    --skip-git-repo-check --sandbox read-only -C <dir> --json --output-schema
    <schema> -o <last> -`, the payload on standard input. The session id is
    `thread.started.thread_id` of its stream. The second call is `codex exec
    --skip-git-repo-check --sandbox read-only -C <dir> resume --json
    --output-schema <second-schema> -o <second-last> <session id> -`. Sandbox
    and directory flags come before `resume`, which refuses them after it on
    CLI 0.175.0. A session is continued by its id only, never by `--last`, and
    a review is never run as an ephemeral session. The kit records a digest of
    the session store after the first call. A continuation holds the session
    exclusively from its check through completion: under the command lease of
    decision 5, a claim file owned by the batch (run, reviewer, process) is
    created exclusively in the per-review configuration home before the store
    check and removed after the second stream ends. The second answer is
    accepted only when the claim was taken, the store is unchanged before the
    call, the second stream names the same thread and holds one turn, and its
    final message passes decision 8; otherwise decision 10 applies.
23. **Cost.** External usage is recorded per call from the stream, in its own
    unit, as a number or as "unavailable", never as zero for unavailable. It
    is not added to the kit's tokens and not checked against ADR 0011 decision
    23. Settlement, estimates, lifecycle matching, smoke verification and the
    dashboard name the provider of each review. An internal continuation is
    measured in its transcript and counted against the same reviewer call's
    frozen authorization (`authorizationPerReviewerCall` of the batch's
    limits, 300,000 by default). The external reviewer's own exploration of
    the snapshot is bounded by `timeoutSeconds` (decision 15), not by tokens:
    its usage is in the provider's unit and is recorded, not capped.
24. **Release criteria for Part B.** All of these are met and shown in a live
    smoke before the flag of decision 16 is set:
    - the sentinel test of decision 19 on the confinement the build chose, a
      secret-looking product file with a harmless marker whose marker reaches
      neither the snapshot nor the prompt (also when the file is required, and
      when an objection quotes it), a reviewer search in the snapshot;
    - the disclosure check of decision 20 on synthetic payloads, including a
      credential present only in a deleted diff line, one printed by a
      verification command that exits 0, and synthetic personal data;
    - both invocations of decision 22 run outside a Git repository, and a
      resume from the per-review directory after a restart;
    - the claim of decision 22 held through completion, and an intervening
      turn shown to be detected and refused;
    - recorded, sanitized fixtures of the Codex event stream for a first call,
      a resumed call, and the failures of decision 18;
    - on the pinned CLI version: exact event shapes and order, the resumed
      thread's identity, schema enforcement on resume, usage totals,
      authentication and quota failure signatures (quota: see the record of
      2026-12-18 below), exit codes, retries,
      behavior on forced stop, and running with a kit-owned configuration
      home;
    - `timeoutSeconds` and `maxPromptBytes` set from the fixtures: bytes
      counted as the UTF-8 bytes of standard input, headroom left in the
      context for the answer, and the process stopped at the first failure
      event instead of at the timeout.

## Considered Alternatives

1. **A new agent for the second answer.** Keeps the 2026-11-26 rule whole and
   reads the brief and every flagged file twice. The owner ruled it out for
   that cost.
2. **Let the PM pass a ticket it has fixed.** The author would approve its own
   patch, against ADR 0011 decision 13. Rejected (decision 14).
3. **The PM dispatches Codex through a plugin agent.** The kit would hold no
   stream, could not seal the payload and could not enforce isolation or the
   timeout. Rejected for the kit.
4. **A packet-only external reviewer.** Rejected by the owner: when the brief
   underestimates the blast radius, it cannot widen its scan to a correct conclusion.
5. **The external reviewer as a third opinion.** About twice the review cost.
   Not chosen; the `roles` list leaves room.
6. **Off by default.** Proposed by the reviewer because flagged files leave the
   machine. The owner chose on by default; decision 16 delays its effect until
   the release criteria are met.
7. **A second answer bound to the contested ids.** Proposed by the reviewer:
   a new finding makes the second answer invalid. Not chosen: a defect first
   seen in the second answer would wait for a later review (decision 9).

## Consequences

- A wrong finding can be cleared in one message. A right finding the PM
  contests costs one reviewer turn and an owner to-do.
- With Part B released, any snapshot file may go to a second provider. The
  snapshot of decision 19 is the bound, the per-team setting (decision 15)
  turns it off, and none of the controls judges what a file means.
- The external path depends on a command line the kit does not ship. What the
  kit reads from it is pinned by fixtures, and anything it cannot read is a
  failure under decision 18.
- Evidence of reading differs by provider: Read calls for the internal
  reviewer, the sealed manifest and the paths the first answer names for the
  external one. Neither shows a file was understood or coverage was enough.
- Continuing a reviewer reopens, in one bounded case, the weakness the
  2026-11-26 rule closed. Decisions 7 and 22 bound it.

## Not decided here

- The values of `timeoutSeconds` and `maxPromptBytes` (decision 24 says how
  they are set).
- An external reviewer other than Codex.
- The objection round for the periodic, outside and scan reviews.
- A measure of how often an objection clears a finding.

## Build plan

| PR | Part | Scope |
|---|---|---|
| 1 | A, B | This record, ratified |
| 2 | A | Report schema 2 and result records; schema 1 kept for archives and the other review modes |
| 3 | A | Provisional judgment, objection, continuation, finalization, escalation, re-review by the rejecting role, protocol change; tests for recovery and mixed outcomes. Part A is released here |
| 4 | B | External payload renderer, disclosure check, isolation, evidence manifest; synthetic fixtures only |
| 5 | B | Versioned Codex adapter, session continuity, timeout, failure classes, fallback |
| 6 | B | Setting and its migration, routing, install line, accounting, dashboard, smoke |
| 7 | B | Read confinement by a permission profile (amendment of 2026-12-18) and files left out of the snapshot, then the release flag, set when all of decision 24 is shown |

## Amendment of decisions 18, 19 and 22 (ratified by the owner on 2026-12-17)

Raised by the external reviewer's reviews of build row 5 and ratified by the
owner's decision. The release flag of decision 16 is still set only after the
live smoke passes.

- **Why.** A copy of the user's Codex login in a per-review home can end the
  user's own login: each home refreshes the token by itself, and a refresh in
  one can invalidate the other's. CLI 0.175.0 has no setting that shares one
  credential between homes. And an answer read from files after a restart
  cannot be shown to be the one the stopped call would have given in time.
- **Restart (decision 18).** The last sentence of decision 18 becomes: a call
  that was not settled when the kit comes back is a stopped call, never a
  source of an answer. A first call is settled as "Timeout reached or process
  stalls", a continuation as decision 10, and that is made durable before the
  call's files are deleted unread. The launch is recorded before the process
  starts, so a restart never makes a second first call for the same brief.
  The record of a batch's calls is replaced whole and synced, the file and
  then its directory. Only a missing record is a fresh one: a record that
  cannot be read or parsed refuses the call. The kit keeps no process
  identity across a restart and signals nothing by a recorded pid. The claim
  of a continuation that was interrupted stays, so no later call continues
  that thread.
- **Credential (decision 19).** The kit never copies, links or reads a
  credential, and holds no key. There is one kit-owned Codex home per team,
  in which the owner logs in once at a terminal, a login of its own; the
  directory with the snapshot stays one per review. The home holds the kit's
  `config.toml` and nothing of the user's configuration. A channel by API key
  is not built.
- **Launch (decision 19).** The version probe and the reviewer get an
  environment the kit builds (`PATH`, `HOME`, `TMPDIR`, `LANG`, `LC_ALL`,
  `CODEX_HOME`), never the parent's. The one exception is the coverage
  variable Node adds by itself to a child when the kit runs under coverage,
  which neither the shell nor the native binary reads. Commands the reviewer
  spawns inherit nothing. Trust in the executable is a pin the owner records
  at install: the real path of the native binary and its sha256, checked
  before every execution, the version probe included.
- **Supervision (decision 19).** The reviewer runs under a constant
  supervisor script that is part of the kit's trusted code. The supervisor
  first checks that it leads its own process group and starts nothing if it
  does not. Every signal to that group comes from inside it: the supervisor
  stops the group when the kit closes a descriptor only the kit holds (which
  also happens when the kit dies), at the deadline by its own timer, and
  after the reviewer ends. The kit then checks with signal 0 that the group
  is empty. When that is not shown, a first answer is not sealed, a
  continuation is not obtained, and its claim stays. Not covered here: a
  process that left the group, and a reviewer command that stops the
  supervisor's own watchers, after which a call can outlast its deadline.
- **Continuity (decision 22).** The seal is taken after a first call the kit
  watched to its end, under a claim per thread: the thread id, the one rollout
  file in the home that names that thread by its file name and by its first
  line, its size and its digest, in place of a digest of the whole session
  store. Before the continuation that file must still be the only one and
  unchanged; after it, it must begin with the sealed bytes and have grown, and
  the second stream must name the same thread. Otherwise decision 10 applies.
- **Sentinel (decisions 19 and 24).** The confinement test also shows that
  commands the reviewer spawns cannot read the kit's login or another review's
  rollout and cannot outlive the supervisor, and the live smoke shows that the
  kit's login leaves the user's own login valid.

## Amendment of decisions 19, 20, 22 and 24 (ratified by the owner on 2026-12-18)

Raised by a check of what the confinement of decision 19 is built from, and
ratified by the owner's decision. The owner's line for it: keep the reviewer
away from what is not the product's (other projects, the user's home, logins,
the network from a command) and do not box it in otherwise. The release flag
of decision 16 is still set only after the live smoke passes.

- **Why.** On CLI 0.175.0 `--sandbox read-only` stops writes and lets a
  command the reviewer runs read any file the user can read. Decision 19 says
  that nothing in it confines reads and leaves the means to the build. The
  build chooses one here. The sentinel's subject is stated again, because
  "unreadable by the reviewer process" cannot hold: the client itself reads
  its configuration and its login.
- **Means (decision 19).** No container and no second OS user. Both calls run
  under a permission profile of the pinned CLI. A second kit-owned file in the
  kit's Codex home defines it and is checked byte for byte before each call,
  like `config.toml`. The profile makes readable the CLI's own minimal runtime
  set and the snapshot, which is the only workspace root and is read-only. A
  command has no network. The shared temporary directories, which the minimal
  set would open for reading and writing, are denied. The minimal set also
  grants directories where a project's files can live or that are not runtime.
  The profile takes each away with a recursive deny pattern: the application
  directory, the user-managed library directories (`/opt/homebrew/lib`,
  `/usr/local/lib`) and the system configuration (`/private/etc`,
  `/Library/Preferences`, `/Library/Apple`, `/private/var/db`). A plain path
  deny does not take away a grant of the minimal set. A pattern does, and it
  also wins over the workspace root, so the kit refuses before launch a
  per-review directory that lies under a denied pattern. The minimal set
  belongs to the CLI and can change with its version: the profile holds for
  the pinned executable only, and the sentinel runs again for a new pin. A
  directory the machine has and the profile does not name stays unreadable.
  The kit never falls back
  to a broader profile or to `--sandbox`: a profile the CLI refuses, or a
  sandbox that does not start, is "Executable missing or unusable" of
  decision 18.
- **Platform (decisions 16 and 19).** A profile is written and shown per
  platform. On a platform whose profile has not passed the sentinel the
  effective setting is off, whatever the release flag says. The first build
  covers macOS.
- **Place (decisions 19 and 24).** The per-review directory with the snapshot
  lies under the kit's own directory in the user's home, not under the team
  root, so that no directory above it is a Git repository. The kit checks
  that before launch and refuses when it does not hold.
- **Trusted client (decision 19).** The pinned client is trusted for a closed
  list of its own operations: reading the kit's two configuration files and
  the kit's login, the connection to the provider, reading and writing the
  thread's own rollout and its own state in the kit's Codex home, and the
  files the kit names on the command line and on its standard streams. Every
  other read or connection that the model or the snapshot's content can cause
  is the sentinel's subject, whoever performs it: a command, a built-in tool,
  the client's own discovery, a descendant.
- **Discovery (decision 19).** The kit's configuration turns off project
  instructions, skills, plugins, hooks, apps, MCP servers, memories, shell
  snapshots and web search, and both calls pass `--strict-config` and
  `--ignore-rules`. Where the CLI has no switch:
  - `.codex` and `.agents/skills` at the product's root are left out of the
    snapshot like a secret-looking name, and the payload names them as left
    out. A path under them that any ticket of the batch changed, added,
    deleted or renamed, also a ticket outside the reviewer's brief, is
    evidence not deliverable (decision 21). Names are compared without case;
  - the kit's Codex home holding instructions, a server, hook, environment or
    skill configuration, or a configuration file the kit did not write, is
    "Executable missing or unusable" of decision 18;
  - so is a machine-wide or managed Codex configuration the kit finds.
- **Flagged file (decision 20).** A snapshot file that the built-in check or
  the team's scanner flags is left out of the snapshot, in place of routing
  the whole review internal: one flagged file no longer keeps the external
  reviewer off a product. The payload names it as left out, by path, and
  gives nothing of its content, its diff lines or a quote. The review is
  internal, as evidence not deliverable, when a file left out is required
  evidence or falls under the change rule of "Discovery"; and as before when
  a check cannot run, errs or times out, and when the outgoing message itself
  is flagged. "No file is redacted and credited as read" stands: a file left
  out is named as not read. The evidence manifest records the paths left out
  and why.
- **Invocation (decision 22).** In both calls `--sandbox read-only` gives way
  to `--strict-config --ignore-rules --profile <name>`, before `resume` in the
  second. Nothing else in the two command lines changes.
- **Continuation (decision 22).** A resumed thread takes back the workspace
  roots it was saved with when the call names none, so a seal over the
  rollout's bytes does not show its permissions. Before a continuation the kit
  also reads from the sealed rollout, in the shape the pinned CLI version
  writes, the permission profile, the approval policy, the working directory
  and the whole set of workspace roots, and compares them with what the kit
  set for the first call. It needs the complete effective set of roots: the
  rollout of the pinned CLI tells absent roots from an empty set and does not
  list the roots a profile supplies. A difference, one root more, or a record
  from which the complete set cannot be had is decision 10, before the
  objection is sent.
- **Sentinel (decisions 19 and 24).** The test covers every item of the last
  sentence of "Trusted client". Each forbidden read is shown as attempted and
  denied, next to a read in the snapshot that succeeds; a model that declines
  to try shows nothing. Planted outside the snapshot: the live product tree,
  another project, the user's home, the kit's login location (a harmless
  fixture, never the real file), another review's rollout, the files beside
  the snapshot, both shared temporary directories, and another project's
  files under each directory that the minimal set grants and the profile
  denies. One case puts the live product itself under such a directory, with
  a file the snapshot leaves out. Also shown: a command's
  connection to the network and to the loopback interface and a name lookup
  are refused; the built-in tools that read files refuse the same paths;
  planted instructions, skills, project configuration and a user's MCP server
  do not reach the thread; a resume after a restart keeps the profile; a
  thread saved with a broader root is refused by the kit. For each discovery
  path the test says which of two things it showed, a read attempted and
  denied or discovery turned off that reads nothing, with evidence that can
  be observed for either. A report that lists no denial shows neither.
- **Not claimed.** A command can read the system code and data that the
  minimal set grants and no pattern takes away: the system frameworks and
  libraries, `/usr/share`, the file that names the OS version. What the set
  grants below the depth the probe swept is not known. A command can ask
  whether a path outside the snapshot exists and how large it is, and cannot
  read or list it. A command cannot write a temporary file, so a
  here-document or a sort that spills fails, as under `--sandbox read-only`.
  Local channels the platform policy leaves open to a command
  (logging, system services), covert channels, and the provider connection,
  which is the disclosure channel decision 20 guards. The limits of
  supervision stay as amended on 2026-12-17.
- **Considered and not chosen.** A profile that grants the whole root and
  denies each other top-level directory, with the runtime paths granted one by
  one. It passes the same checks. It is a list kept by hand that fails open
  on the machine: a top-level directory it does not name is readable, and a
  runtime path it lacks makes every command of the reviewer abort. The chosen
  profile fails open only on the CLI version, which the kit pins. The minimal
  set with no deny pattern leaves the application directory and the library
  directories readable. The runtime paths alone, without the root, run no
  command at all.
- **More roots.** The owner approved a setting that lists more read-only
  directories of the same product. It is not designed here. Its bound: one
  workspace root that holds a separately named read-only snapshot per
  directory, the list frozen at `before`, decisions 19 and 20 applied to each,
  the same set at a resume, and no live directory or common parent granted.

What a probe with `codex sandbox`, which runs a command under a profile
without a model, showed on macOS with synthetic files on 2026-12-18: under the
chosen profile a command reads and searches the snapshot and cannot write it;
it cannot read the sibling project, the home, the kit home's fixtures, the
files beside the snapshot or the temporary directories, by absolute path,
relative path, another working directory, a link in the snapshot or a volume
alias; it cannot read a project's files planted under the application
directory or under `/opt/homebrew/lib`, nor the system configuration; and a
connection to the loopback interface, a name lookup and a Unix socket are
refused. That is 49 of 49 checks. The pattern for `/usr/local/lib` is not
measured, because the directory does not exist on the probe machine.

What nine real calls of the pinned CLI under that profile showed on the same
day, with synthetic files and a login in a probe-owned home: the same reads
are denied by a command and by the built-in tools that read files (image
view, patch), in the first call and after a resume; a command reaches neither
the loopback interface nor a name server; instructions in the snapshot and
above it, project configuration and a skill planted in the snapshot do not
reach the thread; the output schema holds in both calls; the resumed call
records the same profile, approval policy, working directory and roots as
the first. The client must be started by the real path of the executable:
through a link the built-in tools fail at the sandbox helper. A denied
command is recorded in the rollout and not in the output stream, so the
sentinel takes its evidence from the rollout. Not shown: a thread saved with
a broader root, Linux, and the sentinel as the kit's own repeatable test.

Ratified by the owner on 2026-12-18, for the quota failure signature of
decision 24: it is recorded at its first real occurrence, not before the
release. Until then the adapter matches the wordings read from the pinned
client's source. Any top-level `error` event ends the call, and the review
goes to the internal reviewer. Read from the pinned client's source and not
observed: an exhausted usage limit gives `thread.started`, `turn.started`,
`error`, `turn.failed`, exit code 1 and no retry. The first observed
occurrence becomes a recorded fixture with the next pin.

## Amendment of decisions 18, 20 and 24 (ratified by the owner on 2026-12-24)

The owner's words: "remove all secret scanning; doing it once before going live
is enough."

- **Why.** The built-in check matched names and shapes. Every hit traced so far
  was false: test literals, placeholders, property names, file paths. A hit on
  a file the batch changed sent the review to the internal reviewer. The teams
  that use the kit are in development, not in production.
- **Withdrawn (decision 20).** The kit no longer scans the content of what it
  sends. This covers the built-in check for private keys, tokens, headers,
  credential assignments and personal data, the contract for a team's scanner,
  the search for the values of the verification environment, and the search
  for the texts of a flagged file. With them go the flagged file of the
  amendment of 2026-12-18 and the refusals `DISCLOSURE_FINDING` and
  `DISCLOSURE_ERROR`. Where the table of decision 20 says that environment
  values, secrets the verification environment resolves and flagged files are
  never sent, the kit no longer checks it.
- **Kept.** The snapshot still leaves out secret-looking names, links out of
  the set, `.git`, the team root and the client's discovery folders (decision
  19 and the amendment of 2026-12-18). A path left out still gives the prompt
  no evidence. An absolute path in the message still keeps the review internal
  (`EXPOSURE`) and is masked in what the kit prints and records. The digest of
  the bytes sent, the evidence manifest (decision 21) and the confinement of
  the reviewer do not change.
- **Row (decision 18).** The disclosure row now has one cause, an absolute path
  in the message. A claim records it as "Absolute path in the message
  (decision 20)".
- **Release criteria (decision 24).** The criterion on the disclosure check
  with synthetic payloads is withdrawn. The criterion on a file with a
  secret-looking name stays.
- **In its place.** The project runs a secret scan once, before it goes live.
  The kit does not run it and does not check that it was run.
- **Accepted risk.** A secret or personal data in a product file, in a diff or
  in the output of a verification command reaches the external reviewer. So
  does the value of a verification environment variable that a command prints.
- **Earlier records.** A claim or a manifest an earlier kit wrote with a
  withdrawn code or a flagged file is still read. A file it left out stays out
  for that review.

## Amendment of decision 18 (ratified by the owner on 2026-12-25)

- **Why.** A refused final message sent the review and every later external
  call of the batch to the internal reviewer. A complete and well-formed
  report that checked no rule of a ticket shows that the provider works. It
  gives no reason to keep the batch's other reviews from it.
- **Row (decision 18).** The final message row is split. When
  `REVIEW_ALL_NOT_CHECKED` is the only refusal code of the report, only this
  review goes to the internal reviewer. A claim records it as `not-checked`.
  Later calls of the batch still try the external reviewer.
- **Kept.** Any other refusal code beside it keeps the old row, and so does a
  report that does not list as read a path the payload holds whole. The
  report is still refused, and no verdict is recorded from it. This reviewer
  stays internal for its next attempt in the batch. The second call
  (decision 22) does not change.
- **Known limit.** A report with only some rules of a ticket not checked is
  accepted (ADR 0011 decision 13), and this amendment does not affect it. The
  review that raised the question was refused for a cause the kit of that
  time did not record. It is not known whether this rule would have covered
  it.
- **Accepted cost.** A provider that never checks a rule now costs one call
  for each reviewer of the batch. Before, it cost one call for the batch.

## Amendment of decisions 17, 18, 21 and 22 (ratified by the owner on 2026-12-25)

It matches the amendment of 2026-12-25 of ADR 0011: a `code` review whose
payload is over `maxPromptBytes` may be made in several external calls.

- **Decision 17.** A brief has one first answer, which may be merged from
  several calls.
- **Decision 18.** Any failed call sends the whole review to the internal
  reviewer, and that call's row decides about later ones. No further call is
  launched. The answers already received are not used, and their usage stays
  recorded. A kill between two calls is a timeout, and nothing is resumed. An
  item for a ticket of another call makes the final message malformed. A split
  review counts as answered only while every call its manifest names is recorded
  and its saved report still passes for its own tickets. Otherwise it is a failed
  external review for every later route and for the settlement. A verdict that
  was recorded from valid answers stands for resolve and commit: they do not
  read the saved reports again, and say nothing when one changed afterwards.
  `settle` checks them again, and the settlement names the call and the cause.
  `settle --not-metered` does not check them, so there it shows nowhere.
- **A lost claim (decision 18).** When a call of a review is recorded, or the
  folder of its launch exists, and no claim accounts for it, nothing more is
  sent. The review goes internal as a timeout. This holds for a review in one
  call too. It is the batch's timeout whichever reviewer is routed next, so the
  order of the routes does not change the result.
- **Decision 21.** One manifest names each call's payload.
- **Decision 22.** One continuation per thread that has a contested finding. The
  PM objects once, as to any review. The kit sends each thread a message with
  the contested findings of its own call, under a digest of its own, and judges
  the answers as one second answer.
  1. A call with no contested finding gets no message.
  2. A continuation that fails, times out, may not be sent or answers malformed
     leaves the contested findings of its own call not obtained. They go to the
     owner under decision 10. The other calls' answers stand, and nothing is
     sent again.
  3. An answer that names a finding of another call, or raises one on its
     tickets, is malformed for the call that gave it.
  4. After a kill between two continuations nothing is resumed. The calls not
     yet continued are not obtained.
  5. Each continuation is recorded and its usage counted as one call.
  6. When the claim that names the calls is lost or superseded, or a saved first
     answer no longer stands, nothing is sent and no saved second answer is
     used. Every contested finding is not obtained.
  7. A first call whose recorded session is not the thread its seal names, or is
     also named by another call of the review, is not continued, and rule 2
     applies to its findings.
- **Accepted cost.** The shared material is sent once in each call.
  `timeoutSeconds` applies to each call, so a review in two calls can hold the
  product's lock twice as long, and so can an objection contested in two calls.
  A HIGH finding of a call that answered is
  dropped when a later call fails, and the internal reviewer is not told of it.

What the owner ratified is the split by ticket. The rules above for a failed
call, an item of another call, a split review that no longer counts as
answered, a lost claim, one continuation per thread with its seven rules, and the
accepted cost are the kit's own. They were written during the
build and its review to keep decision 18 (one launch at most, and the internal
reviewer on any failure) and decision 10 (a second answer that is not obtained
goes to the owner), and were not put to the owner one by one.

## Amendment of decision 15 (ratified by the owner on 2026-12-26)

- **Default.** The owner set the default of `maxPromptBytes` to 600,000 bytes.
  It was 400,000. The owner decided this before the fixtures of decision 24
  exist.
- **Why.** Reviews with payloads between the two values went to the internal
  reviewer because they were over the limit.
- **Kept.** The allowed range stays 100,000 to 1,200,000. An existing
  `profiles/external-reviewer.json` keeps its value. The default stays
  provisional until the fixtures of decision 24 set it.

## Note on decisions 1 and 2 (2026-12-26)

- **Shape.** An entry of an item's `low` is `{concern, rule, stillPasses}`.
  `rule` is the id of the rule of the brief that the concern is about, or null.
  When it is set, `stillPasses` says in one line why the concern does not fail
  the rule.
  The kit refuses a rule the brief does not hold, a rule with no reason, and a
  rule the ticket reports as `not-checked`.
- **Unchanged.** Decision 1 stands: any other finding, a remark included, is
  LOW. A LOW finding that names no rule is accepted. The records still hold the
  number of LOW findings.
- **Why.** In 67 batches the internal `code` reviewer gave 433 rules `pass`, 1
  `fail` and 50 LOW findings; a reading of their text found that 15 of the 50
  stated a failure of a rule.
- **Briefs of an earlier kit.** The brief record says which shape the brief
  asked for. A report for a brief made before this change still lists its LOW
  findings as lines of text.

## Note on decision 2, the link of rules and findings (2026-12-26)

- **What changed.** The kit asked that a finding named by a failed rule row
  carry that same rule. Decision 2 does not ask it. The kit now accepts what
  the decision says, and builds the link from the rule each finding gives and
  the ids each failed row names.
- **Accepted.** A failed rule names a finding of the ticket filed under another
  failed rule. A failed rule names nothing, and a finding gives that rule. A
  finding gives a failed rule, and no row names it.
- **Refused.** A failed rule names an id that is no finding of the ticket in
  the report. A failed rule has no finding of its own and names none. A finding
  is filed under a rule that did not fail for its ticket.
- **Unchanged.** Decision 11 stands: a ticket's verdict follows the results of
  its findings. It passes when each is withdrawn or lowered, which clears every
  rule that rests on them.
- **Why.** Two of six external `code` reviews were refused because one defect
  failed two rules and was reported as one finding.

## Amendment of decisions 9 and 10 (2026-12-26)

- **What changed.** After the second answer the PM chooses for each contested
  HIGH finding the reviewer kept, or left without a usable answer: accept it,
  or send it to the owner. Before, each of them went to the owner.
- **How.** The PM names the finding with `--accept` in the command that judges
  the second answer, as it names a HIGH first raised in that answer. A finding
  it does not name is `escalated`, as before.
- **Refused.** The list takes no finding that was withdrawn or lowered, none
  that was not contested, and no unknown id. `--no-answer` is refused while the
  reviewer's transcript holds a valid second answer, which could hold a new HIGH
  finding. Nothing is then recorded.
- **Record.** The result is `accepted-by-author`. Beside it stand `contested`
  (`kept` or `unanswered`) and the rationale of decision 12, as an escalated
  finding carries it. Records made before this change read as before.
- **What the PM sees.** `review --object` prints the external reviewer's
  answer to each contested finding on one line, and the command that accepts
  the open ones. When nothing can be sent, the review now stays `objected`
  until the PM judges it. It was finalized at once before.
- **Unchanged.** Decision 11 stands: an accepted finding rejects its ticket,
  and one `escalated` finding holds it for the owner. There is no third
  answer. `abort` accepts nothing. A ticket already held for the owner is not
  reopened.
- **Why.** A PM that agreed with the reviewer's reason could not say so. The
  ticket then waited for the owner, while a finding never contested only
  rejected it.

## Note on decision 3 (2026-12-27)

- **What changed.** The owner decided that an AMBER passes without a stop in a
  count-directed run. The PM gives `close` and `finish` `--pass-amber` there.
  An AMBER ticket that also has a rule `not-checked` still stops, because the
  record does not say whether the concern is about that rule. So does one whose
  concern the record holds no text of: there would be nothing to list.
- **What is kept.** Each concern passed so is a sealed line in
  `reviews/amber-concerns.jsonl`. The batch report and the dashboard list it
  until the PM marks it `acted` or `declined` with a reason.
- **Unchanged.** Decision 3 stands: the PM decides alone what to do with a LOW
  finding. Without the flag an AMBER stops `close` and `finish` as before.

## Review

Reviewed by Codex (external reviewer) on 2026-12-16: 9 HIGH findings accepted,
5 LOW findings accepted. Its two fix confirmations added 1 HIGH and 3 LOW
findings, all accepted; the last open gap (decision 19, executable trust) is
closed by the condition the reviewer stated and was not confirmed again.
Decisions 19 to 21 were amended after ratification by the owner's decision.
The reviewer checked the amendment: 1 HIGH finding (the prompt could carry
content of a path the snapshot excludes) and 2 LOW findings, all accepted and
fixed by the condition it stated; not confirmed again.

## Note of 2026-12-28

`reviews/findings.jsonl` (decision 12) now also keeps the `closure` of a HIGH
finding of the first answer. It is given to the worker of a ticket that resumes
the held work, with that finding, and to the reviewer with its own earlier
findings (decision 14).

## Note on decision 18 (2026-12-30)

- **What changed.** The owner decided that a first call whose final message is
  missing, malformed, incomplete or refused is made once more before the
  consequence of its row applies. The retry sends the same sealed payload, with
  no word added. A valid second answer is the review's first answer, and later
  calls of the batch stay external. When the retry fails, for any cause, the
  row applies as before, and the record keeps both calls and both reasons.
- **Bound.** One retry for each run, reviewer, brief attempt and call of a split
  review. It is on record before it is launched, so a restart never makes a
  third call. A restart makes a retry that was due and not yet on record. This
  is the one exception to the last sentence of decision 18.
- **Not retried.** Every other row, a call whose process group was not shown
  ended, a saved answer that no longer passes when it is read again, and a
  continuation (decision 22). A first call that failed before this change is
  not retried.
