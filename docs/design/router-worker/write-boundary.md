# Runtime write boundary (file tools)

Status: implemented and tested offline. Not yet observed in a live run.

Until now nothing stopped a worker from writing outside its mandate while it
ran. The brief said where it may write, and the candidate was compared with the
mandate after the run. In the E-02 smoke run the execution worker left `lib/`
alone because the ticket told it to, not because anything refused the write.

This step adds a Claude Code `PreToolUse` hook that refuses such a write before
it happens. In an activated copy `launch-router-worker.mjs prepare` arms it
(`armBoundary`); in a standing team the mode switch registers it.

## What arming writes

Only in an activated disposable copy (`profiles/team-mode.json` status
`activated-disposable-smoke`); a standing instance is refused.

- `.claude/rw-write-boundary.json`: the product root and, per wrapper of the
  run's policy, the paths its file tools may write. The execution wrapper gets
  the union of the tickets' `mandate.allowedWritePaths`; the check and Guardian
  wrappers get none. The file carries its own digest.
- `.claude/settings.json`: one `PreToolUse` entry with matcher
  `Write|Edit|NotebookEdit|MultiEdit|Bash` that runs
  `kit/scripts/hooks/rw-write-boundary.mjs`. Existing settings are kept; arming
  twice adds one entry.

## What the hook decides

The hook reads the call from standard input. Claude Code runs project hooks
inside subagents and names the subagent in `agent_type`.

| Call | Decision |
|---|---|
| a write tool on the team's `profiles/team-mode.json`, from any session, the main session included | denied: only the owner changes the limits, with `team-mode.mjs limits` ([batch-reference.md](batch-reference.md#what-decides-the-limits)) |
| neither a write tool nor Bash, or no `agent_type` (the main session) | allowed |
| a subagent, and the boundary file is missing, unreadable or does not match its digest | denied, for a write and for a shell command |
| a subagent that is not a wrapper of the run (governance roles outside a review) | allowed |
| a reviewer of a batch in review (`duty: "review"`), a write tool | allowed only inside its `teamWritePaths` in the team folder (the Architect: `decisions/drafts/**`); every product write and every other team write denied |
| a reviewer of a batch in review, Bash | denied: the kit runs the verification commands for the brief |
| a wrapper of the run, target inside the product and inside its paths | allowed |
| a wrapper of the run, any other target | denied (exit 2, reason on stderr) |

A target is resolved against the call's working directory. A path that does not
exist yet is judged by its nearest existing ancestor after symlinks are
resolved, so a link inside an allowed directory does not widen it. The reason
names the wrapper and the product-relative path, never a host path.

## The call log

The hook appends one line per call to `.claude/rw-write-boundary.log.jsonl` in
the activated copy: time, tool name, the agent name the runtime passed (or
`null`), the agent's id and the tool call's id when the runtime passes them
(`agentId`, `toolUseId`), whether the call was judged against the boundary,
and the decision. A write tool's line holds no path. In a batch a worker's shell line holds a
command only in two cases: the checker's approved call carries the verification
command it matched, as the batch froze it, which `after` counts; a refused call
carries its own text, redacted and at most 300 characters, which `after`
reports to the owner. The exec worker's approved call carries none, since its
moves and deletions name product paths. An approved search carries `search`,
its first word (`grep`, `files` or `diff`), and never its pattern or globs. In a disposable copy Bash is matched only so that
its calls are logged, and is not judged while the boundary file is intact. In a standing team the workers'
shell is judged against the commands of the open batch
([details](batch-reference.md#the-workers-shell)): the decision logged is then `approve`
or `deny`. A log that cannot be written does not change the decision of the
call, but `after` then finds no call of the batch's workers and holds every
commit of the batch (`HOOK_SAW_NO_WORKER`), as it does when the hook did not run.

The log tells apart three ways a forbidden write can get through:

| Log after the run | Reading |
|---|---|
| no lines at all | the hook did not load in that session, or it could not append to the log |
| lines for the write tools, all with agent name `null` | the hook ran but the runtime did not name the agent, so every call was treated as the main session |
| a Bash line for the wrapper and no refused write | the write went through the shell, which the hook does not bound |

`launch-router-worker.mjs close` puts the counts in the close record (`hookLog`).

## The command-exit hook

A standing team also registers `scripts/hooks/rw-command-exit.mjs` under
`PostToolUse` and `PostToolUseFailure`, matcher `Bash`. It records only: it
never blocks, never prints and always exits 0. For a Bash call whose shell the
boundary judges (the same agents as the `judged` field above), it appends one
line to the same log: `at`, `tool`, `agentType`, `agentId` when the input has
one, `event: "exit"`, `toolUseId`, and `exit`.

| Event and input | `exit` |
|---|---|
| `PostToolUse`, the result is an object that names no `backgroundTaskId`, no `returnCodeInterpretation` and no `interrupted: true` | 0 |
| `PostToolUse`, the result names one of those (the command was moved to the background, for instance past its timeout, was interrupted, or the runtime read its return code as no error), or there is no result | `null` |
| `PostToolUse`, the result is text (the runtime's form for a failed call) | the N of a first line `Exit code N`, else `null` |
| `PostToolUseFailure` | the N of a first line `Exit code N` of `error`, else `null` (the shell could not start) |
| `PostToolUseFailure`, `is_interrupt` true | `null`, with `interrupted: true` |

The line holds no command text and no output. The runtime passes no exit
field: the first line of the failure text is the only documented source, and
the three result fields above are read from the runtime as it behaves, not
from its hooks reference.

An exit line is paired with its approved call by `toolUseId`. The runtime
documents tool events inside subagents for `PreToolUse` and `PostToolUse`, not
by name for `PostToolUseFailure`, so a missing exit line means **not
recorded**: neither a pass nor a failure. Exit lines are no hook decision:
`after` leaves them out of the call counts (`HOOK_SAW_NO_WORKER` still needs a
decision line), records the exits beside the checker's runs (`checkExits`,
[batch-reference.md](batch-reference.md#the-workers-shell)), and nothing is
held or refused on them. The switch registers the hook with the write-boundary
hook and removes it on the switch back; a team that went live earlier gets it
from `pin-kit.sh` ([upgrade.md](../../upgrade.md)). A disposable copy
(`armBoundary`) does not register it.

## The large-output hook

The PM is the team's persistent main session: a large tool result stays in its
context for the whole session. A standing team registers
`scripts/hooks/pm-large-output.mjs` under `PostToolUse`, matcher `Bash|Read`
(logic in `src/router-worker/print-hook.mjs`). The size is the length of the
call's `tool_response` as JSON. When a call of the main session (an input with
no `agent_type`) returns more than 10,000 characters from Bash or 40,000 from
Read, the hook adds a note to the PM's context
(`hookSpecificOutput.additionalContext`) that names the tool, the size and the
fix: bound the shell output, read with offset and limit, give long reading to a
worker, and put long text for the owner in a file. It never blocks, always
exits 0, and prints nothing otherwise. The switch, `pin-kit.sh` and the switch
back handle it as they handle the command-exit hook.

## The search

Claude Code gives a subagent that holds Bash no Grep and no Glob, and the hook
refuses `ls`, `find` and `grep` in a batch. The exec worker and the checker
search with the kit's script instead (`scripts/rw-search.mjs`, logic in
`src/router-worker/search.mjs`), run from the product root:

- `node "<kit>/scripts/rw-search.mjs" grep [-i] [-l] [-F] '<pattern>' ['<path or glob>' ...]`
  prints `path:line:text` (with `-l`, paths). The pattern is a JavaScript
  regular expression, or a literal with `-F`.
- `node "<kit>/scripts/rw-search.mjs" files ['<glob>' ...]` prints paths.
- `node "<kit>/scripts/rw-search.mjs" diff ['<path or glob>' ...]` prints
  what the open batch changed (`src/router-worker/change.mjs`).

It reads what Git shows in the product root: tracked files and untracked ones
Git does not ignore (`git ls-files -co --exclude-standard`). It never lists or
reads an ignored file or a secret-looking name, whatever Git says (`.env` and
`.env.*` except `.env.example`, `*.pem`, `*.key`, `*.p12`, `*.pfx`, `id_rsa*`,
`id_ed25519*`, `.netrc`, `.npmrc`), nor a path with a control character.
`grep` reads a link only when its target is itself one of those files, so a
link reaches no ignored file, no secret-looking name and nothing under `.git`.
It also skips a binary file (a NUL in its first 8000 bytes) and one over
1 MB. A path or glob is relative to the
product root, without `..`; a glob uses the review triggers' matcher. Output
is capped at 200 lines of grep, each cut at 300 characters, and 500 paths; a
last line says how many were not shown. Exit 0 with or without matches, 2 for
a usage error (an invalid pattern included).

The diff form compares the commit the open batch started at with the work
tree, staged and unstaged changes together. It finds that commit through the
product's lease and the sealed batch record the lease's team holds; it takes
no revision and no option, and refuses a word that starts with `-` or holds
`~`, `^` or `@{`. When no batch is open, the lease or the record cannot be
verified, or HEAD is no longer that commit, it prints one line that says the
diff is unavailable and why, and exits 0; a clause that needs the change then
stays unproven. It prints a header with the base and the scope, labelled as
the change of the whole batch so far (it does not attribute a change to a
ticket), one line per changed path with its status (added, modified,
deleted; a rename is a deletion and an addition), then the hunks of text
files with two lines of context. An untracked file is listed as added
without hunks; a link, a submodule, a binary file, a file over 1 MiB and an
unreadable one are named with that mark and no hunks. So is a path the
record of a batch started as it found the product lists as changed before
it opened: no ticket holds such a path, and its change is not the batch's.
The search's
exclusions apply to both sides of a path: a secret-looking name, a path with
a control character, an ignored file, or a link whose target the search would
not read, on the base side or the current one, contributes neither name nor
content, and one line says how many paths were left out. A file whose
content is that of a base file the search leaves out (a move or a copy of
one) is named with that mark and no hunks; once such a file is edited it is
an ordinary file, to the diff as to the search and to Read. The hunks under
a path are that path's alone: a file that replaces a folder shows nothing of
what lay under the folder. A tracked path with the assume-unchanged or
skip-worktree flag of the index is in no comparison Git makes with the work
tree, so one line counts such paths and names the first of them: the diff is
incomplete for them, and where Git lists such a path as changed (it compares
the staged content) the path is named with that mark and no hunks. Output is capped at 500 paths and 400 hunk lines, and a
line says how many were not shown; a line over 300 characters is cut and
marked `[cut]`, and a last line counts those. A line that was replaced (a run
of removed lines followed by as many added ones, paired in order) is cut
around what changed: it shows its head and the changed text with some context,
and `[cut]` leaves out text both lines share, unless that text is no longer
than the mark. Where the changed text itself does not fit, the line shows its
start and ends in `[cut: N characters not shown]`. Any other line is cut at
its head. No cut splits a character, and N counts whole characters as a reader
does (an emoji or an accented letter is one). "No path changed" is said only when
no path changed, in the scope when one is given. Git runs with the scrubbed environment of the other
kit calls, literal pathspecs after `--`, no external diff, no textconv, no
color and no rename detection. A clean filter the product's own Git
configuration sets for a path still runs, as in any comparison with the work
tree; a worker cannot write that configuration.

A kit script, not `find` or `grep`: those can run commands (`find -exec`, a
grep filter) and read any file, ignored secrets included.

The hook approves it for an exec or check wrapper only while a batch is open,
inside the sandbox, in the prefixes of a verification command (`cd
"<product root>" && `, unquoted when the path needs no quotes, or none at the
product root), and only as `node "<path>" grep|files|diff` followed by
words that are bare (`A-Z a-z 0-9 _ / . + @ % , : = -`) or single-quoted with
no quote or control character inside; a word of `diff` does not start with
`-`. Anything else is refused as before, and a refusal in
a batch names the three search lines. `<path>` is the search script beside the
hook, by the path the hook was registered with; the briefs name the same path
(`policy.searchScript`, from the kit root `before` runs in). The boundary file
is unchanged.

A search is never verification evidence. Its approved call carries no
`command` in the log, so `after` neither counts it nor pairs its exit; the
count engine and the main-session gate leave a reported search out of
`commandsRun`, so it grounds no pass and its exit fails none.

## Limits

- **Bash is not covered in a disposable copy.** A wrapper with Bash can still write anywhere through
  the shell; in a standing team it runs only the confirmed verification commands, and what those write is not bounded. `BASH_NOT_SANDBOXED` stays an accepted unknown; closing it needs
  the Claude Code sandbox (`sandbox.filesystem`), which also has to admit the
  build tool's own caches.
- **Observed live once.** In the third disposable smoke run (2026-11-13, Claude
  Code 2.1.323 (Claude Code)) the hook ran inside agents started by the count engine and received
  the wrapper name as `agent_type`: a Write inside the boundary was allowed, a
  Write outside it was refused before any permission prompt, and the worker saw
  the reason. This is one run on one runtime version; the `hookLog` counts in
  each close record show whether it held for that run.
- **Permission modes.** A hook that exits 2 is documented to stop the call
  before permission rules are evaluated. Its effect under a non-default
  permission mode is not documented; the isolation gate already refuses such
  modes.
- **Per run, not per ticket.** The execution wrapper gets the union of the
  run's mandates, because the hook cannot tell which ticket a call belongs to.
- **The isolation gate checks that the boundary is in place, not that it works.**
  It reports `WRITE_BOUNDARY_NOT_ARMED` (blocked) when the boundary file is
  missing or changed, was armed for another product root, names other wrappers
  than the roster, when the hook is not registered or its file is missing, or
  when `disableAllHooks` is set in the team root. Arm before observing the gate;
  the [launch host](launch-host.md) does both in order.

## A standing team (ADR 0010, decision 12)

In a team that is live in Router/Worker mode the hook is registered by the mode
switch, not by a run, and a boundary file exists at all times:

| State (`state`) | Boundary file | Workers | Reviewers | Other agents |
|---|---|---|---|---|
| no batch open (`closed`) | the three workers, no write path | every write and command refused | not judged | not judged |
| batch open (`batch`) | the three workers, exec with the batch's write paths | exec inside its paths only; exec and the checker the confirmed commands, exec also the Git moves and deletions the batch's tickets declare, all tickets together; exec and the checker the kit's search ("The search") | not judged | not judged |
| batch in review (`review`, ADR 0011) | the three workers with nothing, each reviewer's wrapper with `duty: "review"`, the run id and the team root | every write and command refused | no product write, no shell; the Architect writes `decisions/drafts/**` of the team folder only | not judged |
| file missing or edited | none readable | every write refused | every write refused | every write refused |

A file written before `state` existed is read as `batch` when a worker has a
write path, otherwise `closed`. "after" moves `batch` to `review` when a ticket
is flagged for a reviewer, otherwise to `closed`; `commit` moves `review` to
`closed` once every verdict is in; `abort` moves any state to `closed` and drops
the reviewers. "before", a mode switch and a change of
limits are refused in `review`.

One exception: "before" of a smoke batch is accepted in the `review` state of a
periodic review. The file then holds `suspended`, the id and the reviewers of
that review, through the smoke's `batch` and `review` states, and those
reviewers stay judged as in the `review` row, also under a wrapper the roster
no longer names. Only the review "before" approved is suspended: another one
open in its place refuses the smoke. Each move to `closed` goes back to
the periodic review instead, with the same bytes. Only its last judgment, or an
`abort` with no batch open, closes it.

`armBoundary` still accepts only an activated throwaway copy. In a standing
team the batch "before" command opens the boundary (`openBoundary`): it starts
from the closed boundary the switch wrote, keeps its wrappers and its product
root, and only adds the batch's write paths for the exec worker, the
verification commands for exec and the checker, and the `git mv` and `git rm`
commands of the tickets' `moves` and `deletes` for exec alone. See
[mode-switch.md](mode-switch.md) and [batch.md](batch.md).
