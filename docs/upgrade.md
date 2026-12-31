# Upgrading the kit in a deployed instance

Applies to two-root instances (`decisions/0009-kit-instance-separation.md`):
the instance root holds project state, `kit/` is a read-only checkout of this
repository pinned by `kit.lock`. Run everything from the instance root.

## Steps

One command runs steps 2 to 8 in order:

```bash
node kit/scripts/upgrade.mjs <reviewed-commit> --instance .
```

The first upgrade to a kit that has this command is made by hand, with the
steps below. The command checks step 1. It refuses while a batch is open or a
run holds the lease of the product. It does not see an engine run that holds no
product lease, such as one of a team that is not Router/Worker. It stops
at the first step that needs someone, says what to do next and prints the
command to run again. A run after a stop skips what is done. It ends with the
`git add` and `git commit` commands of step 8. With `--commit` it makes that
commit, of only what the upgrade wrote and the files the ticked entries name.
It never pushes. The output of each script it runs is kept in
`.rw-chain/upgrade/<n>/`, which Git ignores. Exit 0 is done or nothing left, 2
is stopped or refused, 1 is usage. The steps below say what it runs.

1. Close the current cycle. Do not upgrade during an engine run.
2. Check the starting point: `kit/scripts/validate-team.sh --mode deployment .`
   must report no `kit-clean`, `kit-pin` or `kit-shadow` FAIL.
3. Move the kit to the reviewed commit:

   ```bash
   git -C kit fetch
   git -C kit merge --ff-only <reviewed-commit>     # or: git submodule update --remote kit
   ```

   This is a fast-forward because nothing under `kit/` is ever written by the
   deployment. If it is refused, something wrote into `kit/`; move that content
   to the instance root and restore the kit before continuing.
4. Preview, then record the upgrade:

   ```bash
   kit/scripts/pin-kit.sh --dry-run .
   kit/scripts/pin-kit.sh .
   ```

   `pin-kit.sh` rewrites `kit.lock`, re-copies `.claude/workflows/run-n-rounds.js`
   and goes through the instance files made from a changed seed. A file that is
   byte for byte the seed of the old pin was never edited: the pin writes the
   seed of the new pin in its place, keeps its mode and prints an `UPDATED`
   line (`WOULD UPDATE` with `--dry-run`). This holds for a ledger too while it
   is still its seed and has no entry. A copy made straight from a seed that
   already equals the seed of the new pin is left alone and gets no line. Every
   other file gets a `REVIEW` line, including a file whose new seed has a placeholder that bootstrap fills in, a
   link or anything else that is not a regular file, a read-only file and a copy whose seed was deleted or renamed, except the seeds and role files of the removed specialist mode. The pin appends the `REVIEW` items to
   `kit-upgrade-review.md` as open `- [ ]` entries. The line before the result
   counts the files updated and the entries still open, those of earlier pins
   included. `--dry-run` gives the same two numbers in advance.
   It also adds what is missing of the read scope (`scripts/scope-kit-reads.mjs`):
   `.ignore` lines that keep `kit/tests/` and `kit/.github/` out of the
   session's searches, and a
   `Read(./kit/tests/**)` deny rule in `.claude/settings.json`, keeping every
   other setting. It does this even when the pin is unchanged. In a live
   Router/Worker team it also registers, in `.claude/settings.json`, each of
   the team's hooks that is missing (`scripts/install-team-hooks.mjs`): the
   owner-todo hook ([dashboard.md](dashboard.md), "The owner-todo hook"),
   the command-exit hook, which records the exit code of each shell command a
   worker runs, and the large-output hook, which tells the PM when a Bash or
   Read result was large ([write-boundary.md](design/router-worker/write-boundary.md));
   a registration of an older kit path is replaced. `--dry-run` names what it
   would register. In a Git work tree it adds to the instance's `.gitignore`
   the locks the kit makes in the instance root, when no rule covers them
   (`scripts/ignore-locks.mjs`): commit that change. When the kit's part of
   what a PM session reads at its start changes in size, a `NOTE - PM wake set`
   line says by how many estimated tokens and in which files
   ([context-budget.md](context-budget.md)). It also staffs the code reviewer in such a team when it is
   missing (`scripts/install-code-reviewer.mjs`, below).
   It writes the review entries first, then the engine copy, then the read
   scope, the `.gitignore` lines, the team's hooks and its code reviewer. The
   unedited copies come next, and `kit.lock` last.
   If it fails part-way (`RESULT: PIN-FAILED`), `kit.lock` still names the old
   commit: fix the cause and run it again. Some unedited copies may already hold
   the new seed; the next run leaves them as they are and lists none of them.
   The pin sets each file aside as `<file>.pin-old.<number>` before it compares
   it. When someone edited the file during the run, the pin puts it back and
   fails, and the next run lists it under `REVIEW`. When something new is at
   the path, or the set-aside copy can no longer be reached, that copy stays and
   the `FAIL` line names it. The next run
   also names a copy that a killed run left behind: compare the two, keep what
   is right and remove the copy. One case is not caught: a program that opened
   the file before the pin set it aside and writes to it after the comparison
   loses that write.
   Entries already recorded, open or ticked, are not added twice. A `.pin-lock`
   directory serializes runs; remove it only if the run that created it died. Do not delete
   `kit-upgrade-review.md`: the validator cannot tell a deleted record from an
   upgrade with nothing to port.
   Then restart a dashboard that is running with `--watch`: it still runs the
   old kit.
5. Port each `REVIEW` item by hand. The pin does not overwrite a file the team edited or
   bootstrap filled in. A change to `charter.template.md` or the instance
   `CLAUDE.md` seed, or to the seed of a ledger with entries or of an edited
   role file, reaches the project only when the PM copies the relevant part
   across. Read the diff the line names, apply what fits or
   decline it, then tick the entry (`- [x]`) with a short note. The validator
   fails the deployment while any entry is open, so the project cannot keep
   running on old rules without a recorded decision.
6. Validate: `kit/scripts/validate-team.sh --mode deployment .` must exit 0.
7. A Router/Worker team: when `rw-smoke` warns and the upgrade touches the
   runtime boundary, run the live smoke batch ([smoke.md](design/router-worker/smoke.md)).
8. Commit the instance root (new submodule pointer, `kit.lock`, engine copy and
   any ported changes) as one commit.

## What changes automatically and what does not

| Surface | On upgrade |
|---|---|
| Kit scripts, docs, shared rules, methodologies, `agents/pm.md`, skill packs | Updated with `kit/` |
| Loop engine copy | Re-copied by `pin-kit.sh`; a locally edited copy is refused |
| `.ignore`, the read rule in `.claude/settings.json` | Missing lines and the rule added by `pin-kit.sh`; nothing else in either file changes |
| The kit's locks in `.gitignore` (instance in a Git work tree) | `/.lifecycle.lock/` and `/rw-batch-reviews.json.lock` added by `pin-kit.sh` when no rule covers them; commit the change |
| The owner-todo hook in `.claude/settings.json` (live Router/Worker team) | Added by `pin-kit.sh` when missing; other hooks kept |
| The code reviewer (live Router/Worker team) | Staffed once by `pin-kit.sh` when missing: `agents/code.md`, its wrapper, its roster row, its entries in `profiles/team-mode.json`, one line in `reviews/outside.jsonl` |
| Samples of `agents/lessons-enforced.json` whose check is `rw-batch.mjs plan-check` | Unchanged. `plan-check` now refuses a draft that `before` refuses for its form, or for the team's limits, packages and other profiles. A `passes` sample that is an abbreviated draft, or that names a verification command or a package the team does not have, fails validator check 13 until the sample is corrected. A sample can also start to fail later with no change to it. It fails when its `runId` is one an archived batch now holds: leave `runId` out of the sample. It fails when a folder that `profiles/packages.json` names no longer exists: correct that file. It fails when the owner changed the limits and the sample no longer fits them: correct the sample's commands or estimates. It fails when the sample flags two tickets or more for a reviewer and the settled reviewer calls raise that reviewer's estimate to its authorization: give the sample fewer flagged tickets. Check 13 puts the retired clause back as text while its sample fails; run it again after the correction |
| The reviewer call estimate (live Router/Worker team) | Changes with the kit; no file to edit. `plan-check` now refuses a draft with two or more tickets flagged for a reviewer whose call is estimated to reach `authorizationPerReviewerCall`, as `before` does, and prints the estimate of each reviewer. The estimate itself is computed as before |
| The length of a brief (live Router/Worker team) | Changes with the kit; no file to edit. `plan-check` now counts a ticket that runs again with what `before` adds to its briefs, so it refuses a draft over 20000 characters that it passed before, and prints the length of each ticket's briefs. The limit is the same, and `before` refuses nothing new |
| Blocked tickets and the external payload in `plan-check` (live Router/Worker team) | Changes with the kit; no file to edit. `plan-check` now refuses a draft with a ticket an open escalation blocks (`TICKET_ESCALATED`), or one that waits for a review an abort could not finalize (`REVIEW_NOT_FINALIZED`), with the code and sentence of `before`. One difference: `before` first tries to finalize that review again, and `plan-check` writes nothing and does not try, so it can still refuse after the cause is gone. Run `before` then. It also warns when the existing files of a reviewer routed to the external reviewer are at 80% of `maxPromptBytes` or more. No limit changes. See ["What `plan-check` reports"](design/router-worker/reference/packages-checks-and-gaps.md#what-plan-check-reports) |
| Undeclared deletions and moves (live Router/Worker team) | Changes with the kit; no file to edit. `before` and `plan-check` now hint, and never refuse, when the goal or the acceptance of a ticket says that a file is deleted, renamed or moved and no `deletes` or `moves` entry names it. The rule is `undeclared-delete`; `profiles/plan-checks.json` can set it to `off`. `left` now says beside a `resume` value when a later `deletes` or `moves` would make `before` refuse that patch. See ["Plan checks"](design/router-worker/reference/packages-checks-and-gaps.md#plan-checks) |
| The reason of a fallback from the external reviewer | Same routes. The sentence now names why each path is outside the snapshot, and the part of the message that holds an absolute path, in place of a line number of the message. What to do about each cause: `docs/design/router-worker/reference/review-routing.md`, "What a refusal of the payload says" |
| The content scan before the external reviewer | Removed; no file to edit. A file or a command output that looks like a secret or personal data no longer keeps a review internal: it is sent. Files with a secret-looking name still never enter the snapshot, and an absolute path in the message still keeps the review internal. Run a secret scan of the project once before it goes live. Records with `DISCLOSURE_FINDING` or `DISCLOSURE_ERROR` stay readable |
| An external report that checked no rule of a ticket (live Router/Worker team) | Changes with the kit; no file to edit. When that is the only fault of the report, only this review goes to the internal reviewer, with the code `not-checked`. The batch's later reviews still go to the external reviewer. Every other refused report still makes them internal |
| The usage of an external call the kit refused before sending (live Router/Worker team) | Changes with the kit; no file to edit. Such a call is now recorded with every count 0, so the batch's external usage total stays a number. A call that was launched and whose usage could not be read stays `unavailable`, and so does the total. A call an earlier kit recorded stays as it is |
| Signals out of bounds and queued scan candidates (live Router/Worker team) | Changes with the kit; no file to edit. `settle` now records an owner to-do, a decision, for each kit signal that is out of bounds, one for the time it stays out, replaced only when the value gets worse, and one to-do while queued candidates of a deepening scan have no committed ticket (`docs/dashboard.md`, "To-dos the kit records"). The Coach no longer runs because a count of lifecycle entries was reached: `settle` lists what calls for it, an event trigger, signal news or a queued PM item |
| The owner to-do list of the dashboard | Changes with the kit; no file to edit. An item that blocks work shows a lock, and one row above the list sets the order (priority or newest first) and the area (project, environment, kit). A kit to-do that an earlier kit recorded with a note starting "Nothing waits:" has no `"waits": false` on it; the page reads that note as holding nothing, so it shows no lock, and beside an entry that waits the page does not show the note: the to-do is tied to the first entry that waits. A to-do the PM writes may give `area`, and a note that is the only entry of `blocks` may give `"waits": false`: `docs/dashboard.md`, "Lock, order and areas". |
| A long line in the search's `diff` (live Router/Worker team) | Changes with the kit; no file to edit. `rw-search.mjs diff` cut every line at its first 300 characters, so a change further along a long line, such as one cell of a wide table row, could not be seen. A line that was replaced is now cut around what changed: its head, then the changed text with some context, and `[cut]` where text both lines share is left out. The caps are the same. Any other line is cut at its head as before. No cut splits a character: `docs/design/router-worker/write-boundary.md`, "The search". |
| The estimate of a reviewer call (live Router/Worker team) | Changes with the kit; no file to edit. `before` and `plan-check` now give two figures for each reviewer a batch flags. `estimate` is the bound, as before: it never falls below a recent call, and it alone is compared with the authorization, so no batch is refused or warned that was not before. `typical` is new: what a call of this size usually costs, the median of the recent calls with as many flagged tickets; with no recent call of that size it is read off a line through the recent calls, never below the default per ticket. The warning and the `plan-check` line name both, and the `lifecycle-entry.mjs open` command the kit prints for a reviewer holds the typical figure, from which `close` computes the variance. With a single earlier call of a size, that call is the typical figure, heavy or not. A batch opened by an earlier kit keeps the figure it recorded. No limit changes |
| Limit proposals and their cause (live Router/Worker team) | Changes with the kit; no file to edit. `after` no longer proposes a further attempt for a ticket with a verification command that never ended in the batch: by the hook's log, every checker run of it was stopped at the 600 s limit of the checker's call. The checker's report is not read for this, because it can be wrong about the stopped command. A worker's own endless loop also gets no proposal. When tickets share a command, one checker's finished run keeps the proposal for all of them. The ticket is listed under `limits` with `proposal: null` and a `note`, and `close` does not stop for it. An answer `no` to a proposed limit now ends when that limit changes: the kit then asks again. While the limit stays as it was, a value that is not above the declined one is still not asked again. An owner who already said that the limits stay has declined nothing until the open to-dos are closed: close each with `owner-todo.mjs done <number> --quote "<the owner's words>" --answer 1=no`. A proposal that such an answer covers no longer stops `close` or `finish` with `limit`, so it needs no `--past`: the line of `after` or `settle` names the limit, the value and the to-do with the answer. The to-do of a ticket that stayed inside its authorization now says so, with the use, the authorization and the share. No limit, default or authorization changes, and `settle` still proposes from 80% of an authorization. |
| The lifecycle entry of a call the external reviewer answered (live Router/Worker team) | Now written by `review-brief`, opened and closed, with `Variance: none (external call)`; the PM opens and closes none for it, and `lifecycle-entry.mjs open` and `close` refuse one. No existing entry changes by itself. For each call named `(codex)` that the validator's `review-entries` warning lists, and for each such entry still open, run once `node kit/scripts/lifecycle-entry.mjs external --instance . --review "<run id> <reviewer> attempt <n>"`: it writes the missing entry or closes the open one, also for an archived batch. When two open entries name the same call, it closes the later one with the answer and the older one as `aborted`, superseded. When `external.json` of the batch is damaged, it refuses and names the file: restore the file, then run it again. An entry closed by hand with 0 tokens and -100% stays as it is; leave it out of the variance scan. The comment on `Variance:` and the text under "Review entries" of `agents/lifecycle.template.md` changed; porting them is optional |
| The lock on `agents/lifecycle.md` | Changes with the kit. `reconcile-run.mjs`, `lifecycle-entry.mjs` and `review-brief` now share one lock, the folder `.lifecycle.lock` under the instance root. The lock of a killed command is taken over by the next one. A command waits up to 5 seconds for a running one, then refuses and writes nothing. Upgrade while no kit command runs: a command of the earlier kit does not see the new lock. A folder `.reconcile-lock` under the instance root was left by an earlier kit. Every command above refuses while it is there and never removes it. When no kit command is running, remove it once by hand: `rm -r .reconcile-lock` |
| `resolve` after a held ticket (live Router/Worker team) | Changes with the kit; no file to edit. `resolve` now runs the verification commands whenever a ticket is still to be committed, also when the held ticket is the last one, so allow for their time. When they pass, `commit` needs no `--not-verified`. When a later check holds one more ticket, the commands run again on what is left. A command that changes a file still to be committed holds that ticket and those after it. A batch resolved before the upgrade is judged by what its record says |
| The owner to-do of a proposed limit | Changes with the kit; no file to edit. Each to-do holds one limit and one value. A higher proposal opens a new to-do and closes the open one as superseded, and an answer to the old number is refused. A value the owner declined is not proposed again (`docs/dashboard.md`, "To-dos the kit records"). When the limit in force is missing or is not a whole number, no earlier answer holds: the kit records a to-do for the proposal again, and `close` or `finish` stops with `limit`. That to-do gives the present value as `not set`, also when the profile holds no limits at all, and an answer given on it holds for no limit: once a limit is set, the value is proposed again. The same holds for a to-do that shows `undefined` as the present value. To-dos already open stay until a higher proposal supersedes them or the owner answers. An earlier kit cannot read `owner-todo.json` once it holds a superseded to-do: before going back to one, remove the to-dos that have `supersededBy` from the file |
| An open outside review (live Router/Worker team) | Changes with the kit; no file to edit. `rw-batch.mjs outside-brief --instance .` with no `--reviewer` records every reviewer that has nothing to review and prints the command of each other one. The refusal of `before` names this call |
| Commits made by hand before the first batch (live Router/Worker team) | Changes with the kit; no file to edit. A team that goes live with this kit records the commit its product is on, and an outside review finds every commit made by hand after it. A team already live has no such record. Its next `before` says, as `notVouchedFor`, up to which commit the kit cannot vouch for commits made by hand, and gives the command that has one reviewed. Nothing is reviewed again |
| Long commands of a worker (live Router/Worker team) | Changes with the kit; no file to edit. The briefs now tell a worker to run each command in the foreground with the longest timeout, and to return its result with an unfinished command reported as not finished. It no longer waits for a completion notice. A verification command that takes too long for that leaves its ticket not passed: shorten or split it (`docs/design/router-worker/reference/workers-shell.md`, "The workers' shell") |
| Plan hints on a goal and on a resumed ticket (live Router/Worker team) | Changes with the kit; no file to edit. `worker-report` now reads the goal too. The new `resumed-red` hints when a resumed ticket whose earlier run ended red is placed after tickets it does not depend on. Neither refuses a batch, and `profiles/plan-checks.json` can set each to `off` |
| Commands near the time limit (live Router/Worker team) | Changes with the kit; no file to edit. The briefs now tell a worker to start no other command while one of its own still runs. The new `slow-command` hint of `before` and `plan-check` names a verification command whose last recorded checker run took 300 s or more, or did not end in the worker's call. It never refuses. A team may set it to `off` in `profiles/plan-checks.json` (`docs/design/router-worker/reference/packages-checks-and-gaps.md`, "Plan checks") |
| Acceptance items in a worker's prompt (live Router/Worker team) | Changes with the kit; no file to edit. After its brief, the engine tells the exec worker of a code-shipping ticket how many acceptance items the ticket has and to go through them one by one before it returns: what in the diff meets each, and the test or listed command that shows it. The briefs and their digests do not change |
| The run id of a finished review (live Router/Worker team) | Changes with the kit; no file to edit. `before` refuses a `runId` in BATCH.json that a periodic, outside or scan review already has |
| An open periodic review (live Router/Worker team) | Changes with the kit; no file to edit. A reviewer that has its verdict and is due again waits for the next periodic review, so the open one ends. When a review was left open although it waits for no reviewer, `before` now says to end it with `rw-batch.mjs abort --instance .` |
| Earlier candidates in the brief of a deepening scan (live Router/Worker team) | Changes with the kit; no file to edit. A candidate whose ticket the archive holds as committed is now listed as delivered, with the ticket id. The kit finds the ticket by its `origin`. A ticket committed without one is not found, and its candidate keeps its decision |
| `periodic-brief` while a smoke is open (live Router/Worker team) | Same refusal. It now names the smoke and says how to end it, and so do the other commands of a review between batches |
| Other parts of `charter.md`, profiles, roster, role files, ledgers, `CLAUDE.md` | A file the team edited or bootstrap filled in: unchanged, ported by hand from the `REVIEW` list. An unedited copy of its seed, a ledger with no entry yet included: updated by `pin-kit.sh`. A copy that already equals the new seed: left alone, no `REVIEW` item |
| `agents/pm.local.md` (the team's band rows and PM rules) | Never overwritten once edited; an instance without it copies `kit/agents/pm.local.template.md` once, as `pin-kit.sh` notes |
| Dashboard quota band | Unchanged; in an instance that never answered, the PM asks the owner once, then runs `kit/scripts/quota-statusline.mjs install` or `decline` (`docs/dashboard.md`, "Quota") |
| A `code` review over `maxPromptBytes` (live Router/Worker team, external reviewer on) | Changes with the kit; no file to edit. The review is made in several external calls by whole tickets, and goes to the internal reviewer only when one ticket alone is over the limit or a call fails. No limit changes. The PM objects to it once, as to any review: each call with a contested finding is continued once with its own findings, and a finding whose call gives no valid answer goes to the owner. `plan-check` now warns of the largest ticket of a `code` review, counted with the ADRs and rules each call carries. For every external review, a call that no claim accounts for now sends the review, and the batch's later ones, to the internal reviewer and nothing is sent again |
| The heading of the kit's own run in the dashboard | Changes with the kit; no file to edit. It says "on the committed tree" only when the batch's `commit.json` records that tree as verified. Before a commit it reads "Kit run (whole batch)" |
| The dashboard of an instance without a Router/Worker team | Changes with the kit; no file to edit. It says that no Router/Worker team is installed, where it said specialist, and names what the owner does next. An earlier team is switched with `team-mode.mjs switch rw REQUEST.json`; the first switch needs the request, and `team-mode.mjs request` drafts it ([mode-switch.md](design/router-worker/mode-switch.md)) |
| Specialist mode is removed (a team of an earlier kit, or a Router/Worker team with files under `holiday/specialist/`) | An earlier team keeps working, and the validator warns (`team-mode`). Its owner switches it with `team-mode.mjs switch rw REQUEST.json`. When `holiday/router-worker/` holds a packed Router/Worker team, `switch rw` alone brings that team back with its own staffing and limits, and the owner runs `install-code-reviewer.mjs` after it when the team lacks the code reviewer. There is no way back afterwards ([mode-switch.md](design/router-worker/mode-switch.md)). For a live Router/Worker team no file changes: `holiday/specialist/` stays on disk, but `team-mode.mjs switch specialist` no longer restores it. An owner who wants that team back runs the switch on the old pin, before the upgrade. `bootstrap-team.sh` refuses `--mode specialist`, `--allow-deprecated-specialist` and `--roles`; drop them from any note or script |
| The seeds of the removed specialist mode are gone: `agents/{backend,frontend,ux,qa,data}.md`, `agents/roster.template.md`, `agents/agent-file.template.md`, `agents/_seeds/role-wrapper.template.md` | Handled by `pin-kit.sh`; no file to edit. It lists no `REVIEW` item for them, and the team's own roster, role files and wrappers stay as they are. An earlier team can still run `switch rw`. In `charter.template.md` the team table lost the five delivery roles and the hiring step, so an edited `charter.md` gets its usual `REVIEW` item; a Router/Worker team may decline it. `migrate-to-instance.sh` brings along a role file that the roster or a wrapper names and the kit no longer ships, and gives a deployment without a roster one that lists its role files, for the owner to complete. A role file that was only in `kit/` leaves with the pin: when an active roster row or a wrapper names it, `pin-kit.sh` prints a `WARN` with the command that brings it back from the old pin, `git -C kit show <old pin>:agents/<role>.md > agents/<role>.md`. A Router/Worker draft made without an instance by an earlier kit no longer verifies; generate it again. `agents/templates.md` lost the briefs of the five roles and `profiles/stack.template.md` its Brief Adapter Blocks; an edited `profiles/stack.md` gets its usual `REVIEW` item and may keep the section. An installed Router/Worker team keeps its own filled `profiles/stack.md`. A wrapper of an earlier team may still ask for the section of its role in `agents/templates.md` (Backend to Data). Bring that text back from the old pin as you do a role file, `git -C kit show <old pin>:agents/templates.md`, and put the section in the wrapper or the team's role file: a copy at `agents/templates.md` in the instance fails the launch preflight. The changed templates change the digest a later launch preflight records, as the new `kit.lock` does with every pin. Nothing is refused for it in a live team: each batch takes its own digest when it opens, and no command compares it with an earlier one. A batch opened before the pin gives another digest when the preflight is run again after it, so pin between batches |
| Damaged batch records in the dashboard | Changes with the kit; no file to edit. An open `rw-batch.json` that gives the run id of an archived batch and is not the same record is named, and the archived batch stays in the list. Without a `return.json`, a ticket whose journal holds only a prepare is no longer shown at work because of the tool log |
| The refusal `REVIEW_TRANSCRIPT_NO_OPEN` | Changes with the kit; no file to edit. Same refusal. When the transcript holds a report, it now says that only the Reads before the report's message count |
| `settle --run` of an open batch whose `rw-batch-after.json` was changed | Changes with the kit; no file to edit. It names `abort`, as `commit` does, where it named `after` |
| The default of `maxPromptBytes` (live Router/Worker team, external reviewer on) | Now 600,000 bytes; it was 400,000. A team with no `profiles/external-reviewer.json` gets the new default. An existing file keeps its value, also when the kit wrote it with the old default: nothing rewrites it. To take the new value, the owner sets `maxPromptBytes` to 600000 in that file. The allowed range is still 100,000 to 1,200,000. A batch already open keeps the value it was opened with |
| The kit method of a batch ticket (live Router/Worker team) | Removed; no file to edit and no step for the PM. `before` and `plan-check` ignore the `methods` field of a draft and say once, in `notice`, that it can be left out. `rw-smoke.mjs plan` no longer takes `--method`. The signal `method-not-selected` is gone, and the next `settle` closes an open owner to-do about it with no answer (`withdrawn`). An adoption that targeted the signal reads as `unknown`. A batch that an earlier kit opened closes, commits and settles as usual, and the dashboard still shows the method it recorded. An earlier kit cannot read `owner-todo.json` once it holds a withdrawn to-do: before going back to one, remove the to-dos that have `withdrawn` from the file. The worker's brief has one more sentence: before it returns, the worker checks each acceptance clause of its ticket against what it did. Methods for a directly dispatched role (`scripts/role-skills.mjs`) and the `Method:` line of the lifecycle stay |
| A LOW finding in a batch review's report (live Router/Worker team) | No file to edit for the kit to work. Each entry of `low` is now `{concern, rule, stillPasses}`: a LOW finding about a rule of the brief names it and says in one line why the concern does not fail the rule, and one about no rule has `rule` null. A report with another shape, a rule the brief does not hold, a rule with no reason, or a rule reported as `not-checked` is refused. A brief made before the upgrade is judged as it asked: its report lists lines of text. The records still hold the number of LOW findings, so earlier archives and the dashboard read as before. The review protocol has new sentences on this: `pin-kit.sh` updates the team's copy, `agents/router-worker-review.md`, when it was never edited. It lists an edited copy under `REVIEW`; port them by hand. Until then the brief's report shape still shows the three fields |
| The link between a failed rule and its HIGH findings in a batch review's report (live Router/Worker team) | No file to edit. A failed rule may name a HIGH finding filed under another failed rule of the same ticket, so one defect that fails two rules is one finding. The kit also links a finding to the failed rule it gives when no row names it. A report is still refused with `REVIEW_FINDING_UNLINKED` when a failed rule names an id that is no finding of the ticket, when a failed rule has no finding, or when a finding is filed under a rule that did not fail. Every report accepted before is still accepted, and the records keep their shape. The review protocol has one new sentence on this: `pin-kit.sh` updates the team's copy, `agents/router-worker-review.md`, when it was never edited. It lists an edited copy under `REVIEW`; port it by hand. Until then the brief's report shape says it |
| Team files that are unedited copies of a kit seed, such as `agents/router-worker-review.md` | Updated by `pin-kit.sh`, which prints `UPDATED` for each; commit them with the pin. The pin compares the bytes of the file with the seed at the old pin, so one changed character, a missing last newline included, makes it an edited file and a `REVIEW` item. The `.claude/agents/` wrappers and the Router/Worker roster are generated for the team and are never updated this way |
| Shorter documents a session reads at its start | Changes with the kit; no file to edit. `agents/pm.md`, the workflow catalog, the shared rules, the brief templates and the batch runbook lost some repeated sentences, some history, and some notes on a mistake that a command refuses by itself. The remaining rules are the same; a few sentences are shorter. Three parts moved, and the document that needs each names it: the bootstrap checks to `docs/bootstrap-validation.md`, the choice of a role method to `docs/role-skills.md`, and the rules for a PM with no owner present to the batch reference. The team's own `agents/_shared/verify-discipline.md` stays as it is |
| The output allowance per ticket (live Router/Worker team) | Every ticket of a new batch needs `"size": "S"`, `"M"` or `"L"` beside its `estimate`: `before` and `plan-check` refuse a draft without it. The limit `outputAllowancePerTicket` is now `outputAllowanceBySize`, one value per size. No file to edit: the value a team has counts for all three sizes, and nothing rewrites it until the owner changes a limit. To set the sizes, the owner runs `team-mode.mjs limits` with a file such as `{"outputAllowanceBySize": {"S": 30000, "M": 57000, "L": 135000}}`, which holds the kit defaults for a new team. A limits file that still names the old limit sets all three. A batch opened before the upgrade closes as it was opened |
| A contested HIGH finding the reviewer keeps (live Router/Worker team) | Changes with the kit; no file to edit unless your team edited its copy of the review protocol: `pin-kit.sh` then lists `agents/router-worker-review.md`, and you port the changed text by hand. The new text gives new briefs another digest. After the second answer the PM may accept a finding kept or left unanswered with `review ... --accept <id>`: its ticket is then rejected, and that finding does not wait for the owner. The ticket still does when another of its findings goes to the owner, or when the rejection is its second adverse outcome in two batches, which is escalated. `review --no-answer` is refused while the reviewer's transcript holds a valid second answer. A finding not named goes to the owner as before. `review --object` prints the external reviewer's answers, and when nothing could be sent the review now waits for that judging command. Records made before read the same, and a ticket already held for the owner stays held |
| Rotation of `pm-decisions.md`, `agents/lifecycle.md` and `memory/pm.md` | Nothing is required. The validator warns (`log-caps`) when one of them is over its byte cap: 100,000, 100,000 and 40,000. Rotate between batches with `node kit/scripts/rotate.mjs --instance .`, which prints the plan, then again with `--write`. The archives go to `agents/archive/`. An archive an earlier rotation left in the root or in `memory/` may stay, and one of `pm-decisions.md` in the root no longer fails the drift checks. The seeds of the three logs name the command; copy that paragraph into an edited log if you want it |
| A ticket rejected in a second batch (live Router/Worker team) | Changes with the kit; no file to edit. It goes to the owner only when the author objected to a finding in either batch, or a finding repeats one of the first batch (same rule, same file). Otherwise it is held as a patch and may be filed again with a replan. Escalations already open stay open, and a rejection from before findings were kept still counts as it did |
| A ticket rejected in a third batch (live Router/Worker team) | Changes with the kit; no file to edit. It always goes to the owner, with the new kind `third-rejection`, or as `repeated-adverse` when a review of the ticket was also not obtained or held for the owner. It blocks and is acknowledged as a second rejection is |
| The tokens of a ticket that runs again (live Router/Worker team) | Changes with the kit; no file to edit. `before` refuses a ticket whose settled runs without a commit spent over twice `authorizationPerTicket` (`TICKET_TOKENS_EXHAUSTED`) and escalates it (`tokens-exhausted`). Runs settled before the upgrade count. While this escalation, or the one of the cap of three runs, is open, `before` also refuses a new id that names one of its tickets in `continues` (`TICKET_ESCALATED`). The owner's acknowledgement allows one more run |
| What the owner decides with the helper session | Changes with the kit; no file to edit. The helper closes the to-dos the owner answered there (one whose steps name an expected output stays open for the PM, which checks it), writes a hand-back and sends the PM session a message that names it, so the owner no longer repeats the decision. The PM reads a hand-back on that message or at its next start; `read helper hand-back <id>` said by the owner still works. A commit, a push, a deploy, a publish, a change of limits or of the charter and a step at a terminal still need the owner in the PM session or at the terminal. Restart a helper and a PM session that were open during the upgrade: an open session keeps the old rule. The PM reads the hand-backs still unread from before the upgrade at its next start |
| `settle METER.json` of a batch given up with `abort` after `after` passed and before any review verdict (live Router/Worker team) | Changes with the kit; no file to edit. `settle METER.json --run <run id>` now settles such a batch, one archived before the upgrade included, where it refused because the verdicts were missing. A batch already marked with `settle --not-metered` stays as it is: a batch is settled once, and its meter is refused as already settled |
| An `AMBER` in a count-directed run (live Router/Worker team) | Changes with the kit; no file to edit. The PM gives `close` and `finish` `--pass-amber` in a count-directed run: an `AMBER` then does not stop them, except on a ticket with a rule not checked or with no text of the concern on record. Each concern passed so is kept in `reviews/amber-concerns.jsonl` and named by `finish`, `settle` and the dashboard until the PM records `amber-decide`. Without the flag nothing changes, and an `AMBER` of an earlier batch is not listed |
| The Coach's brief (live Router/Worker team) | Changes with the kit; no file to edit. The coaching step of `upkeep.next` now also asks for the output of `node kit/scripts/finding.mjs list --unadopted --instance .` in the Coach's brief: the findings no change was adopted against, the newest first, 20 at most, one line each. The Coach had no finding id to name in its `ADOPTED` lines before, so the PM matched them by hand at the close. A step sealed by an earlier kit keeps its text. |
| The lifecycle entry of an internal reviewer (live Router/Worker team) | Changes with the kit; no file to edit. You still open the entry, with its estimate. `finish --review <reviewer>=<agent id>` now closes it, with the tokens measured from the agent's record, so leave out the `lifecycle-entry.mjs close` you ran after the verdict. When it cannot close the entry, `finish` goes on and prints the reason and that command. An entry closed by hand is left as it is, and a batch opened with an earlier kit finishes in the same way |
| One command for the upgrade | `node kit/scripts/upgrade.mjs <reviewed-commit> --instance .` runs steps 2 to 8 of "Steps". No file to edit, and the steps by hand still work. The first upgrade to a kit that has the command is made by hand |
| The earlier runs of a ticket whose work went on under several new ids (live Router/Worker team) | Changes with the kit; no file to edit. The cap of three runs and the token bound now count the runs of every ticket linked by id, `continues` or resumed patch, in either direction: two tickets that continue the same one and were filed in different batches share one count. The halves of a split, filed in one batch, each keep their own. Runs archived before the upgrade count, so a ticket that would have opened may need a `replan` or go to the owner at its next `before`. The limits do not change |
| The reason on the owner to-do of an escalated ticket (live Router/Worker team) | Changes with the kit; no file to edit. When a ticket is held only by a HIGH finding of the reviewer's second answer, the to-do gives that finding as the reason, where it gave the first answer's remark on the ticket |
| What the owner to-do of an open escalation shows, and what `left` says of it (live Router/Worker team) | Changes with the kit; no file to edit. The to-do names the saved patch of the ticket and the rule and `file:line` of each finding, where the records hold them. The PM adds its own words with `owner-todo.mjs note <escalation id> --text "<text>"`; a to-do written by hand for the same ticket is no longer needed and can be closed. `left` ends with a line for each ticket it saved or named that an open escalation blocks. What is escalated, blocked or released does not change |
| `abort` on a batch `after` has not closed (live Router/Worker team) | Changes with the kit; no file to edit. It refuses while a changed path of the product tree lies inside a ticket's `paths`, and names the tickets and paths. When the engine returned, run `after`, then `abort` again. Otherwise `abort --not-closed "<reason>"` ends the batch as before: the kit saves nothing, the work stays in the tree, and the output names each ticket's changed paths to save by hand. That run is in no ledger of runs and is not metered; if an `after` died and left its claim, the batch is archived and its settlement is still due. Without such work `abort` ends the batch as before. An `abort` that died while it cleared the archived batch is finished by running it again |
| `abort` of a closed batch, and `finish` when every commit is held (live Router/Worker team) | Changes with the kit; no file to edit. `abort` of a batch `after` closed now runs `left` itself and prints its result under `left`. It exits 2 when `left` refused or a ticket's work is still in the tree, and standard error gives the `left` command to run. The archive stands. A `left` typed after it changes nothing. `finish` at `resolve (none-left)` names each held ticket with the reason and prints one line with `--past`, which runs `abort`, measures and settles; `abort` by hand is no longer needed there. For an aborted batch whose work is still in the tree and that is not settled since, `finish` runs `left` before it settles. When it was settled since, neither command runs `left`: the work stays in the tree and the output names the `left` command. `abort` after a `left` that was killed releases its lock and names `left`, with exit 2 and no ledger line |
| A plan check that refuses a batch, and a wider hint (live Router/Worker team) | Changes with the kit; no file to edit. `before` and `plan-check` may now refuse, with `PLAN_CHECK_REFUSED`, a draft they accepted before. The new `resumed-together` refuses two resumed tickets that both hold unfinished work and run the same verification command (their own, else their package's, else the batch's): put them in separate batches. It only hints when they share no command. To keep it as a hint, set `"rules": {"resumed-together": "hint"}` in `profiles/plan-checks.json`; `off` silences it. `worker-report` stays a hint by default. It now also hints at an acceptance item which says that something is recorded, stated, noted, listed or explained in the worker's notes, report, summary or hand-back: ask for it in a file of the ticket's paths. It can now be set to `refuse`, which refuses that form in an acceptance item; its other findings, and every finding in a goal, stay hints. `slow-command` now reads the commands of a ticket's package too. A mode the file already sets stays. A batch already open is not checked again. A draft or an archive written before this change needs no edit |
| The findings a resumed ticket was held for (live Router/Worker team) | Changes with the kit; no file to edit. The exec brief of a ticket that resumes held work now lists the findings that held it, from every reviewer, with what would close each. Stop typing the earlier finding into the goal. Keep one sentence of direction there when there is a choice of fix. `plan-check` says in `briefs` how many findings the brief lists, and when some do not fit; the brief then names their ids and the record. A brief with no room even for one sentence on them is refused for its length: shorten the ticket by the characters the refusal names. `reviews/findings.jsonl` keeps `closure` from now on; findings recorded before are listed without it |
| `settle METER.json` of a run a usage limit cut and that was then resumed (live Router/Worker team) | Changes with the kit; no file to edit. `measure-spawn.mjs` now marks an agent `refused` when a usage limit refused it before any work. When the agents are not the calls of the run, `settle` now matches them once more without the refused ones, and sets each refused one aside as `CALL_ABANDONED`. It refused that run before, with "The metered agents are not the calls of this run, in order". The settlement still ends in `review`. `finish` still stops at `measure (unfinished)` and says there which agents were refused. A meter made by the earlier `measure-spawn.mjs` settles as before: for a run that `settle` refused, run `measure-spawn.mjs` again and settle with the new `METER.json`. A batch already marked with `settle --not-metered` stays as it is |
| The tokens of a periodic, outside or scan review (live Router/Worker team) | Changes with the kit; no file to edit. `measure-spawn.mjs --json` gives two more figures: `lastContext`, the context of an agent's last turn, and `cacheRebuilds`, an estimate of how often its prompt cache lapsed and was written again (a compaction that shrinks the context counts too). The ledger line of such a review shows them beside its tokens. The comparison with `authorizationPerReviewerCall` is unchanged. A meter file made before this change is read as before (`docs/design/router-worker/reference/other-reviews.md`, "Cost") |
| A `--past` given again after its stop was passed (live Router/Worker team) | Changes with the kit; no file to edit. `close` and `finish` now record each stop they pass in `reviews/passed-stops.jsonl`, a new file that they make themselves and that you commit with the other files of `reviews/`. A `--past` that names no stop now and that the same command passed earlier in the same run is ignored, and the summary says so. It was refused before. Any other value that names no stop is still refused, and so is one passed before the upgrade, since no record of it exists: run the command without it |
| Small corrections to what the kit prints and reads (live Router/Worker team) | Changes with the kit; no file to edit. The dashboard shows the token figures of a session with more than about 1,300 agents. The worker's list of earlier findings leaves out an id, a rule or a file that is too long, where it cut it before, and a finding that was cut at a space reaches the briefs as it is recorded. `before` and `plan-check` refuse a `profiles/packages.json`, or a conventions file, that the system cannot read, and name it; `plan-check` ended with a stack trace before. The plan check `worker-report` now judges every mention of the worker's notes or report in a sentence, so it can hint at an item it passed before, or refuse it when your team set the rule to `refuse`. `left` says that several resumed tickets go in separate batches, unless their verification commands differ |
| `close` of a run that was cut and resumed (live Router/Worker team) | Changes with the kit; no file to edit. `close` takes an optional `--session <session-dir>`, the folder `finish` takes. While `after` stops for a `GUARDIAN_ATTENTION` with the cause `resumed-run`, the summary then shows the output of the whole run, read from the transcripts, against the stop line. The figures are recorded in `reviews/gate-evidence.jsonl`, a new file that `close` makes itself and that you commit with the other files of `reviews/`. The stop and its `--past` value stay the same. Without the flag `close` works as before, and earlier records are read as before (`docs/design/router-worker/reference/after.md`, "The chained commands") |
| An external review whose answer cannot be used (team with the external reviewer on) | Changes with the kit; no file to edit. When the final message of a first external call is missing, malformed, incomplete or refused, the kit makes the call once more with the same payload before the review goes to the internal reviewer. A `review-brief` can then hold the lease for twice `timeoutSeconds`, and the usage of both calls is counted. A call that failed before the upgrade is not retried, and earlier records are read as before (`docs/design/router-worker/reference/review-routing.md`, "One retry of an unusable answer") |
| A periodic review whose material is over one reviewer call's room (live Router/Worker team) | Changes with the kit; no file to edit. The kit makes such a review in parts: `periodic-brief` prints one prompt per part, and each part is judged with `periodic --reviewer <reviewer> --part <k>`. The plan is one line with outcome `planned` in `reviews/periodic.jsonl`, and the reviewer stays due until each part has an outcome. A review that fits one call works as before, and earlier lines are read as before. A review open at the upgrade with a brief waiting is judged as it was made. A file `reviews/periodic.jsonl` or `reviews/outside.jsonl` that is there and cannot be read now refuses `before`, which read it as empty; make it readable or restore it. Do not pin an earlier kit while a review in parts is unfinished: it would count one part as the whole review (`docs/design/router-worker/reference/other-reviews.md`, "A review in parts") |

A Router/Worker team: a batch delivers each worker its role file and the files
that role defers to, and not `profiles/stack.md`, `profiles/project.md`,
`charter.md` or the lessons index. Move every convention a worker must follow
from `profiles/stack.md` into `agents/worker-exec.md` and
`agents/worker-check.md`, or into a package's conventions file
([batch-reference.md](design/router-worker/batch-reference.md), "The workers'
rules").

A Router/Worker team: `rw-batch.mjs commit` refuses a tree the kit did not
verify, which it used to commit as `not-verified`, and commits nothing (ADR
0010, amendment of 2026-12-15). On that refusal the PM runs the tickets'
verification commands on a tree that holds only the planned commits, then
commits with `commit --not-verified "<reason>"`, the reason saying what was
run and what it showed, or archives the batch with `abort`. Every batch
whose tree held a path no planned commit holds meets this refusal, a batch
started as is with a changed path among them; `after`'s `next` names
the cause and its remedy. `--verified-only` is gone: drop it from any note or
script that passes it. No instance file changes
([batch-reference.md](design/router-worker/batch-reference.md), "Commit").

A Router/Worker team that declares a push-gate check: `rw-batch.mjs
review-brief` now runs it too, on the commits the batch would make, before it
writes a brief. A failure refuses `PUSH_GATE_FAILED` and makes no brief, so
no review is paid for on commits the check refuses; `commit` still runs it.
A team that added its own scan before `review-brief`, in a hook or a note,
can remove it. For every Router/Worker team, `review-brief` now refuses, as
`commit` already did, while no ledger line binds the limits in
`profiles/team-mode.json`: the owner re-confirms them at an interactive
terminal with `node kit/scripts/team-mode.mjs limits <LIMITS.json> --instance
<instance-root>`, where a `LIMITS.json` of `{}` keeps them as they stand. No
instance file changes
([batch-reference.md](design/router-worker/batch-reference.md), "The push-gate
check").

A Router/Worker team installed before the kit had a code reviewer (ADR 0011,
amendment of 2026-12-22): `pin-kit.sh` runs
`kit/scripts/install-code-reviewer.mjs`, which staffs the role `code` with the
model, reasoning, turn limit and tools of Security. By hand, from the instance
root:

```bash
node kit/scripts/install-code-reviewer.mjs --check .   # prints what it would write
node kit/scripts/install-code-reviewer.mjs .
```

- It also records, in `reviews/outside.jsonl` and `pm-decisions.md`, that the
  commits made outside the kit until now were not reviewed by this reviewer.
  They count as unreviewed, never as passed. Its first outside brief starts
  after them, and `outside-brief --commit <sha>` still asks for one of them.
- It refuses, and writes nothing, while a batch or a review is open, and when
  `agents/code.md`, the wrapper or the roster row is there with other content.
  It names the file. A team with a role of its own named `code` renames that
  role first. `pin-kit.sh` prints the refusal and still records the pin; run
  the script again once the cause is fixed.
- It never changes `profiles/external-reviewer.json`. When `roles` there does
  not name `code`, its reviews run internally, and the script says so.
- A team packed under `holiday/router-worker` without this reviewer comes back
  without it: run the script after the switch.
- `config/router-worker/review.json` lists this reviewer, so `before` refuses
  every batch until it is staffed. It then reviews every batch that commits:
  `after` exits 2 with `status: review` for each of them, and a script that
  reads that exit as a fault must change. A batch opened under the earlier kit
  keeps the reviewers it froze.

## Legacy single-root deployments

A deployment bootstrapped inside a clone of this repository keeps project state
in tracked kit files, so `git pull` conflicts. The validator reports it as
`WARN - layout: legacy single-root`. Migrate it once:

```bash
mkdir ../MyProduct.team && cd ../MyProduct.team && git init
git submodule add https://github.com/Wahsekim/AI.Team.git kit
kit/scripts/migrate-to-instance.sh --dry-run <old-checkout> .
kit/scripts/migrate-to-instance.sh --project-name <name> <old-checkout> .
kit/scripts/validate-team.sh --mode deployment .
```

`migrate-to-instance.sh` copies the files Git ignores or does not track in the
old checkout (minus environment artifacts such as `.venv/`) and the tracked
ledgers and role files the deployment modified, then runs the two-root
bootstrap. It never writes to the old checkout or to `kit/` and never
overwrites a file in the new instance. Other tracked kit files the deployment
edited (`CLAUDE.md`, `.gitignore`, `docs/`, `scripts/`) are not copied, because
they would shadow the kit: each diff is saved under `migration-review/` and
added to `kit-upgrade-review.md` as an open item. Port the project-specific
part of each into an instance file (the instance `CLAUDE.md`, a new document
under `docs/`, or a script flag) and tick the item. Keep the old checkout until
one attended cycle has closed in the new instance.

Project state is found by comparing the old checkout with its kit baseline, the
kit commit the deployment was made from. A kit commit is one found in the
history of the new instance's `kit/`; a remote of the old checkout is not
evidence, because a deployment snapshot may have been pushed to a backup or a
fork. When the old checkout's `HEAD` is a kit commit, it is the baseline. When
the deployment was committed on top of the kit, the script stops, prints the
number of local commits and a candidate, and needs `--baseline <kit commit>`;
the named commit must also be in the history of `kit/`. If the deployment came
from an unmerged kit branch, fetch that branch in `kit/` first. Committed, staged and unstaged differences from the baseline are
all migrated: added files are copied, changed ledgers and role files are copied,
other changed kit files become review items. A ledger identical to the baseline
holds no project history and is seeded fresh. A project file at a path the new
kit also ships is saved under `migration-review/` as a review item, not copied
over that path.

A migration that fails after it started to copy leaves a partial instance, and a
rerun into it is refused. Correct the cause, then start again in a fresh instance
root, from the first command above. The old checkout is unchanged. A roster that someone else puts
in place during the run is kept as it is.

## Maintainers: the kit's own ledgers

The kit's development ledgers (`agents/lifecycle.md`, `agents/lessons.md`,
`memory/pm.md`, `pm-decisions.md`) are gitignored and local to each
maintainer checkout. The change that stopped tracking them is a deletion in
Git, so the first pull or merge that brings it into another checkout removes
those four working files there (or conflicts if they were edited). Copy them
aside before pulling and put them back afterwards; earlier committed entries
remain available with `git show <commit>:agents/lifecycle.md`.
