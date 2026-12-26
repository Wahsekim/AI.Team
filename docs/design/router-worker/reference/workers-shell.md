# Setup tickets, the workers' shell and the verification

## Setup tickets

[ADR 0010](../../../../decisions/0010-router-worker-second-mode.md), amendment
of 2026-12-01. A ticket with `setupCommands` runs commands that are not among
the commands the owner confirmed for the team.

- **Confirmation.** The owner runs, at an interactive terminal,
  `node kit/scripts/team-mode.mjs setup SETUP.json --instance <instance-root>`,
  with `SETUP.json` = `{"commands": [...]}`, every setup command of the
  batch. It prints the proposal and asks for its code, as `limits` does;
  anywhere else it changes nothing (exit 2). The ledger gets `SETUP COMMANDS
  CONFIRMED: ...; proposal <digest> was confirmed by its code, typed at an
  interactive terminal; commands <digest>.`
- **One batch.** `before` looks for the latest confirmation of exactly the
  batch's setup commands (as a set) with no later `BATCH <run> RUNS SETUP
  COMMANDS ...` line naming its proposal. Without one it refuses
  `SETUP_NOT_CONFIRMED`, names the owner's command and records it as an owner
  to-do. With one it writes that
  line among its ledger lines, which uses the confirmation up, even when the
  batch is later aborted.
- **Record.** Each setup ticket's entry keeps `setupCommands`; the record
  keeps `setup: {proposal, commandsDigest, tickets}`.
- **Running.** The ticket's exec brief lists `setupCommands` and their `runAs`
  form; no other ticket's brief and no checker's brief names them. The hook
  approves them for the batch's exec workers, every ticket's, and refuses them
  to the checkers and the Guardian: its approved commands carry no ticket, so
  the brief alone keeps them to the setup ticket. Each setup command belongs
  to one ticket of the batch.
- **Verification and review.** The ticket runs the verification commands like
  any ticket. It is declared sensitive (`setup` in `declared`), so Security
  reviews every path it changed, less the team's `generated` files, and it is
  not committed without a passed Security verdict.

## The workers' shell

Nobody answers a permission prompt in a batch the owner does not attend
([ADR 0010](../../../../decisions/0010-router-worker-second-mode.md), amendment of
2026-11-18). The team's limits hold the list of commands a worker may run,
`allowedCommands`: proposed from the required gates of `profiles/stack.md`,
shown in the switch proposal and confirmed by the owner with it, changed later
with `team-mode.mjs limits` and the same confirmation.

While a batch is open, the hook that bounds the workers' writes also judges
their shell:

| Call | Decision |
|---|---|
| exec worker or checker, `cd "<product root>" && <command>` with a command of the batch | approved: no permission prompt |
| exec worker, the same with a Git command of the batch's declared `moves` or `deletes` (see "Moves and deletions") | approved; the checker and the Guardian are refused it |
| exec worker, the same with a setup command of a ticket of the batch (see "Setup tickets") | approved; the checker and the Guardian are refused it |
| the same with the product root unquoted, when its path needs no quotes | approved |
| the same command alone, when the shell is at the product root | approved |
| any other text: an argument added, two commands joined, a pipe, another folder, a command of the team's list that is not this batch's | refused, and the refusal names the commands that run |
| exec worker or checker, the kit's search in one of the forms above (`node "<kit>/scripts/rw-search.mjs" grep ...`, `files ...` or `diff ...`, see [write-boundary.md](../write-boundary.md), "The search") | approved; never counted as a run of a verification command |
| a confirmed command or the search asked to run outside the sandbox | refused |
| the Guardian, any command | refused |
| any worker when no batch is open | refused |
| any subagent when the boundary file is missing or was changed | refused |
| the PM's session; a governance role while the boundary file is intact | not judged |

The text must be the confirmed command exactly; only spaces and line breaks
around it are ignored. A worker reads files with its file tools; it has no
`ls`, `cat`, `grep`, `find` or `git` in a batch, apart from the exact Git commands of the
batch's declared moves and deletions, and searches with the kit's search, whose
three lines its brief gives (`search`). Each brief of a standing batch says so,
and gives the path rule: a team-relative path (`agents/...`, `docs/...`) is
read in the team root when it exists there, otherwise under `kit/`, and the
ticket's paths are relative to the product root. A command a ticket needs and the list lacks is
the owner's to add, before the batch.

The hook logs every call in `.claude/rw-write-boundary.log.jsonl` of the team
folder. The checker's approved call carries the verification command it
matched, as the batch froze it (without the `cd`); the exec worker's approved
call carries none, since its moves and deletions name product paths; a refused
call carries its own text, redacted (see "Not covered"). `after` counts the
checker's approved runs of each command (`CHECK_RUNS_MISSING`) and records
them as `checkRuns` with `attribution: "batch"`: the log does not say which
ticket a run was for, so two runs for one ticket satisfy a count of two, and
the count proves no single ticket's check. `before` marks
the batch record (`hookLogsCommands`) so that `after` counts them only for a
batch whose hook logs them. The checker's brief of a standing batch therefore
tells it to run every verification command it lists, each exactly as given, and
to omit none: a command a ticket does not need is left out by the PM, through
the ticket's own `verificationCommands`, not by the checker. The exec worker is
not told to run them all, and its runs are not counted.

The command-exit hook ([write-boundary.md](../write-boundary.md), "The
command-exit hook") appends the exit code of each of the workers' shell calls
to the same log. `after` pairs each approved checker run with its exit by the
call's id and records them as `checkExits` (per verification command of the
batch, `command` and `runs`: the checker's
approved runs of it in the order of the log, each with `agentId`, the agent
that ran it as the hook was told, and `exit`; either is `null` where none was
recorded). It is written only beside `checkRuns`. `before` marks the batch
record (`hookLogsExits`); for a batch an earlier kit opened every exit is
`null`. A `null` means **not recorded**, never a pass or a failure. Nothing is
held or refused on `checkExits`: no finding comes of it, and
`CHECK_RUNS_MISSING` counts the approved runs as before.

`after` also counts the approved searches of the batch's workers, as
`hook.searches` (`duty`, `agentId`, `count`). The field is absent, which means
**not recorded**, for a batch without the mark `hookLogsSearches` or a log with
no worker call. `settle` gives each exec and check entry of `calls` its own
`searches`: a count, or `null` where it was not recorded.

Each brief tells its worker to run a command in the foreground with a timeout
of 600000 ms, the longest Claude Code allows unless `BASH_MAX_TIMEOUT_MS` raises
it. Claude Code can still move a command to the background: at its timeout, and
in an interactive session after three minutes when a background subagent runs
it. In recorded runs the workers of a workflow were not moved at three minutes.
The brief then says not to poll and not to end the turn to wait. The worker
returns its result and reports the command as not finished, which is no pass.
The brief also says to run one command at a time. While a command of the worker
still runs, in the background too, the worker starts no other: two commands that
use the same database, for instance, can make each other fail. It does the work
that needs no shell and returns its result, with the command that has not ended
named as not finished and each command it did not start named as not run. No
hook enforces this.
Keep a verification command short, or split it into several commands. The plan
check `slow-command` names one that is near the limit
([packages-checks-and-gaps.md](packages-checks-and-gaps.md), "Plan checks").

### The workers' rules

Nothing checks that a worker reads the files its wrapper names, so the rules
do not depend on that reading: `before` freezes them into the engine's
arguments, once per batch. They are each duty's role file and the files that
role defers to (`DUTY_RULES` in `src/router-worker/worker-rules.mjs`). Under
the lock it reads each file in the team root when it is a regular file there,
otherwise under `kit/` (the rule the briefs give, and the one `stage` and the
review brief use):

| File | Given to |
|---|---|
| `agents/worker-exec.md` | every exec prompt |
| `agents/worker-check.md` | every check prompt |
| `agents/router-worker-contract.md` | every exec and check prompt, and the Guardian's |
| `agents/_shared/meta-rules.md` | every exec and check prompt, and the Guardian's |
| `agents/_shared/verify-discipline.md` | every exec and check prompt (the exec worker runs the verification commands too) |
| `agents/worker-guard.md` | the Guardian's prompt |
| `agents/chaos.md` | the Guardian's prompt |

`agents/_shared/verify-discipline.md` is instantiated by bootstrap; `kit/`
holds only its seed (`.template.md`), which is not a stand-in.

The rest of a wrapper's reading list is not delivered: `charter.md`,
`profiles/project.md`, `profiles/stack.md` and the `agents/lessons.md` index
(the kit's seeds of the four hold 23 KB before a team fills them in), and for
the Guardian `agents/_shared/verify-discipline.md` too, since it runs no
verification command. Each section says so in its first sentences: these files
are not delivered with the batch, that sentence takes precedence over the
wrapper's reading list for them, and what binds the ticket is the brief and
the section. A worker reads one of them only when the two do not answer a
question. `agents/_shared/browser-access.md` is not carried either, and no
section names it: where a UI team's wrapper tells a worker to read it, that
instruction stands.

The arguments carry `workerRules: { exec, check }` and `guardRules`, each one
section rendered by `rulesSection`: a begin line, the sentences on precedence
and on the files not delivered, each file whole under
`Rules file: <path> (<digest>), <n> bytes:`, and an end line. The engine
appends the duty's section to each worker prompt (a retry's too) and each
verifier prompt of a standing batch, after the brief; the section says the
brief and its limits take precedence where a file differs.
In the Guardian's prompt the section comes before the questions, and says the
questions and the output format take precedence: `chaos.md` asks for things a
standing batch's questions do not (a finding for a vacuous ceiling, a numbered
report). A run that is not a standing batch gets no section.

Each frozen brief holds no rules text, only the line `Your rules files follow
this brief, between a begin line and an end line, and bind you.` The
20000-character cap bounds the brief as before.

Sizes. Each file is at most 16384 bytes. The engine requires `workerRules`
and `guardRules` with `standingBatch` and refuses them without; a worker
section is at most 66726 characters and the Guardian's 66760, every file at
its bound (`WORKER_RULES_MAX` and `GUARD_RULES_MAX`, which a test ties to the
engine's constants). The arguments, which the freeze reads as bounded JSON and
the launch script embeds, may hold 1048576 bytes; a board past that refuses
`before` with `ARGS_TOO_LARGE`, naming the bytes of the briefs and of the
rules. With every rules file at its bound the rules take 200 KB of the
arguments, and a board of 88 fixture tickets (8.7 KB of briefs each) still
freezes. On a real instance (role files about 0.6 KB, contract 0.5 KB,
meta-rules 5.2 KB, verify discipline 6.5 KB, chaos 8.5 KB) the rules take
about 44 KB of the arguments, once, and about 14 KB of each exec and check
prompt.

`before` refuses with one of two codes, naming the path, and opens nothing:

- `WORKER_RULES_MISSING`: no file of the team's or the kit's own is at the
  path. The file is found in neither place; or the path in the team root is a
  link or a folder (it would let the kit's copy stand in unnoticed); or the
  file is reached through a linked folder (a file outside the team would be
  frozen as the team's).
- `WORKER_RULES_INVALID`: the file is there and its text cannot be frozen. It
  is empty, not UTF-8 text or over 16384 bytes; or one of its lines begins,
  after any indent, with `=== Rules files of the ` or `Rules file: `, as the
  section's own marker lines do (a worker could take what follows for the end
  of its rules). The message names the line.

An exec or check worker of a batch holds Bash, and the runtime gives such a
worker no Grep and no Glob. For a team live in Router/Worker mode,
`scripts/validate-team.sh --mode deployment` gives one warning
(`worker-rules-tools`) per rules file of the team's own that those two duties
read and that sends a worker to one of them, with the line numbers; a mention
that says the tool is missing is left alone. The files only the guard reads
are not looked at: the guard holds Grep and Glob. The brief names the search
line whatever the rules say.

The compiler also refuses a standing input without the seven files and an
offline one with them. The batch record holds `workerRules`: for each file its
path as read, its digest and its size in bytes; `rw-smoke.mjs verify` walks
each section of the frozen arguments by these sizes and digests.

Conventions a worker must follow belong where a section or a brief carries
them, because `profiles/stack.md` is not delivered to workers. A team without
`profiles/packages.json` puts them in `agents/worker-exec.md` and
`agents/worker-check.md`, its own files: they reach every prompt of that duty
whole. A packaged ticket also carries its package's conventions (see "Packages
of one repository").

### Moves and deletions

With its file tools a worker can write a file but not rename or delete one
([ADR 0010](../../../../decisions/0010-router-worker-second-mode.md), amendment of
2026-11-24). A ticket that needs it declares the files in `moves` and
`deletes`, and "before" checks them:

- each `from`, `to` and deleted path is one plain file path: no folder grant,
  no `.` or `..` part, none of `` " $ ` \ ! * ? [ ] { } : ``, no control,
  bidirectional or zero-width character, written in composed Unicode (NFC),
  not under `.git` or `.claude`; it lies inside the ticket's `paths`, compared
  with case as `after` compares, and is spelled as Git spells what it tracks
  and, for what Git does not track, as the file system does; no path is named twice in the ticket's moves and
  deletes (compared without case);
- each `from` and each deleted path is a file tracked at the product's HEAD;
  a `from` is not a symbolic link, at HEAD or in the work tree, since a later
  path could reach through a moved link out of the grant (a deleted path may
  be one: `git rm` removes the link itself and never follows it);
- no path a ticket moves or deletes has assume-unchanged or skip-worktree set
  in the index: `git status` does not look at such a path, so the work tree
  may hold there what neither HEAD nor the status shows;
- no path the batch moves or deletes lies under another such path, over all
  its tickets, compared without case: the commands run one after another, and
  the first could redirect the second;
- each `to` does not exist, and the nearest folder of it that exists is a real
  folder of the product, not a link, judged by its real path as the file
  system stores it (case included, composed and decomposed Unicode compared as one);
- at most 100 moves and deletions over the whole batch.

No move lands in a submodule: a product whose index holds one opens no batch
at all (`SUBMODULE_PRESENT`, step 6).

From each it derives one exact command. The exec worker's shell accepts the
commands of the whole batch, all tickets together, as its write paths are all
tickets' `paths`, for that batch only; no other worker's shell accepts them:

| Declared | Command |
|---|---|
| a move into a folder | `mkdir -p -- "<folder>" && git --literal-pathspecs mv -- "<from>" "<to>"`, `<folder>` being the folder of `to` |
| a move to the top of the product | `git --literal-pathspecs mv -- "<from>" "<to>"` |
| a deletion | `git --literal-pathspecs rm -q -- "<path>"` |

Git takes each path as written, never as a pattern, as `commit` does. Every
move makes its folder when it runs, not only when the folder is missing at
"before": an earlier ticket's `git rm` of the last file of a folder removes
the folder, and the move into it must still land. `mkdir -p` does nothing
when the folder is there.

The exec brief lists the ticket's own commands as `gitCommands`, beside its
`writePaths` (the ticket's `paths`) and `plannedPaths`. It tells the worker to
run only those, says that the other tickets' moves and deletions are not its
to run though the host accepts them, and that it runs no other command, Git
included. A worker that runs another `git mv`, the
same one with a flag added, or one of these commands from the checker is
refused like any other command. "after" and `commit` treat the result as any
other change: both sides of a rename and the deleted path lie in the ticket's
`paths` and go into that ticket's commit.

A command is confirmed as one line of at most 300 printable ASCII characters
with single spaces, so that what the owner reads in the proposal is all there
is. A switch into Router/Worker mode, and then `before`, refuse a product
repository whose path cannot be written inside a quoted shell command.

A team that went live before the list existed has an empty one, and a boundary
that does not judge its workers' shell. `before` refuses its batches until the
owner confirms the commands with `team-mode.mjs limits`, which also closes
that shell.

## The verification environment

A verification command can fail on the product's environment and not on its
code: a CLI memory limit too low for a static analysis once a batch adds a few
tickets' files, for instance. The checker and the PM's run then fail alike, and
the fix is outside every ticket's paths. The variables that fix it are a fact
the owner confirms, recorded in the batch, not something the PM's shell
happens to export.

- **Declared as a limit.** `verificationEnv` in `profiles/team-mode.json` maps
  1 to 20 names (`^[A-Z_][A-Z0-9_]*$`) to values of at most 300 printable ASCII
  characters, or is `null`. A name that could redirect Git, the shell, the
  loader or an interpreter (`GIT_*`, `XDG_*`, `NPM_CONFIG_*`, `LD_*`,
  `DYLD_*`, `PATH`, `HOME`, `SHELL`, `ENV`, `BASH_ENV`, `IFS`, `CDPATH`,
  `SHELLOPTS`, `BASHOPTS`, `NODE_OPTIONS`, `NODE_PATH`, the Python, Perl, Ruby,
  Java and PHP load-path and option variables), or that the push-gate check
  sets (`BASE`, `HEAD`), is refused, and so is a name that looks like a secret
  (`TOKEN`, `SECRET`, `PASSWORD`, `KEY`, `AUTH`, ...): every value is written to
  the ledger, the batch records and the reviewers' briefs. A declared variable
  can still change what a check tests (an option that skips tests, say); that
  is the owner's call when confirming it. The owner sets it as any limit, with
  `team-mode.mjs limits` and `{"verificationEnv": {"PHP_MEMORY_LIMIT": "1G"}}`
  ("What decides the limits"); `{"verificationEnv": null}` removes it. A team
  without one keeps its limits' digest and runs as before.
- **Where it applies.** The kit adds the variables, on top of the PM's
  environment, to every command it runs itself: the base tree at `before`,
  the verification at `after`, `review-brief` and `resolve`, and the
  push-gate check at `review-brief` and `commit`. The workers' own runs through the hook do not
  get them: a checker's run that needs them fails until the product's own
  configuration or the session's environment provides them.
- **Frozen and recorded.** `before` freezes it in the batch's `limits`. The
  record names it beside each run, never the rest of the environment:
  `verification.env` in `after.json` and in the resolution,
  `verificationEnv` in a brief record, `pushGate.env`. A base-tree pass is kept
  under the digest of the environment it ran with, and reused only under it.
- **Not changed mid-batch.** `after`, `review-brief`, `resolve` and `commit`
  refuse when the environment the owner confirms now is not the one frozen
  (`after` and `commit` with the code `VERIFICATION_ENV_CHANGED`), and name the
  `team-mode.mjs limits` call. Limits no ledger line binds confirm none.
- **An environment fault.** The PM reproduces the failure, reports the
  variable that fixes it, and the owner declares it with
  `team-mode.mjs limits`; the next batch's `before` picks it up. The open batch
  whose check failed on the environment ran under the old one: archive it with
  `abort` and save its tickets' work with `left`, then resume that work in a
  new batch ("Resuming left work"). The PM does not export the variable in its
  own shell to get a pass.
