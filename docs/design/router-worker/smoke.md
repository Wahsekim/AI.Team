# The live smoke batch

The unit tests of the Router/Worker mode feed the kit hand-built transcripts and
engine returns, so they hold the authors' assumptions about the Claude Code
runtime. The smoke batch tests those assumptions with real model calls: one
tiny batch that walks every step of [batch.md](batch.md), "The order of a
batch", with the normal commands. It adds no second code path for the batch.

## When to run it

- A first deployment in Router/Worker mode.
- A kit upgrade that touches the runtime boundary: the engine, the launch
  script, the review brief or judge, the meter, the write-boundary hook.
- A new Claude Code version.

## The steps

On a scratch branch of the product that the owner names (the smoke commits one
file). The PM cuts the branch the owner named, for example
`git -C <product> switch --no-track -c chore/kit-smoke-<date> <default branch>`.
Then, from the team's root:

```sh
node kit/scripts/rw-smoke.mjs plan --instance . [--command "<cmd>"] [--method <id|none>] [--sensitive <path> ...]
```

`plan` writes `SMOKE-BATCH.json`: one ticket, `SMOKE-<n>`, that writes a new
note `docs/kit-smoke/note-<stamp>.md` holding a relative link to a file the
product tracks. `plan` checks with the kit's own trigger matcher that the path
requires the `code` reviewer (`kit.every-change`), and refuses when it does
not. No kit trigger gives the path to Security or Architect. The printed steps
name the ticket with `--ticket` for each reviewer the path does not require, so
that reviewer judges it as an elective review, which binds like a required one.
A project trigger that matches the path makes the review required, and the step
then names no ticket. A sensitive path of the batch that covers the note makes
Security required in the same way. An earlier kit wrote the note as
`docs/kit-smoke/migrations/session-note-<stamp>.md`. A `SMOKE-<n>` ticket that
writes only a note of either name does not count toward the periodic review and
is not held by a due one. A ticket that writes any other file counts as a
business ticket, whatever its id. The check method of the
catalog is on by default, so method injection runs live; `--method none` turns
it off. The verification command is the first confirmed one, or `--command`.
The sensitive paths come from the newest archived batch, or `--sensitive`.
`plan` refuses a team that is not live, an open batch, a product root that is
not the top of a Git repository, the product's default branch and an empty
`allowedCommands`, and says what to do.

An open or due periodic review does not hold the smoke, and the smoke does not
end or change it. An open outside review or deepening scan does hold it.

Then follow the steps it prints: `before SMOKE-BATCH.json --receipt`, the
Workflow tool by the receipt's `scriptPath`, `close`, which briefs the
reviewers `after` names, `review-brief --ticket` for each elective reviewer,
`finish` with one `--review` for each agent dispatched, and last:

```sh
node kit/scripts/rw-smoke.mjs verify --instance . [--run <run id>]
```

**Follow the steps `plan` printed. What `close` prints is not enough.** `close`
briefs only the reviews the triggers and the sensitive paths require. It omits
the elective reviews, and `commit` does not wait for one that was never
briefed. `verify` then fails `reviewers-required`.

- Before `resolve`, the missing review can still be made: run its
  `review-brief --ticket SMOKE-<n>` step and its dispatch step. Complete only
  the outstanding reviews, then run `finish`: a brief for a review already
  accepted is refused.
- `resolve` closes the batch's reviews, so after it only another smoke gives
  the evidence. Finish this one first: `commit`, then `settle`. If the product
  has a remote at `settle`, record the final delivery of its commit before the
  next smoke, or `before` refuses with `PREVIOUS_BATCH_UNDELIVERED`:
  `rw-batch.mjs deliver --instance . --run <run id> --state merged`, or
  `--state abandoned --note "<why>"` when the commit will not be merged
  ([Delivery after settle](batch-reference.md#delivery-after-settle)). Then
  start again from `plan`.

## What verify checks

`verify` reads the newest archived batch whose only ticket is `SMOKE-<n>` (or
`--run`). It refuses a batch with any other ticket, and a batch record that is
not intact, and writes nothing then. Each check passes or fails with one line
of reason on standard error; it exits 0 only when all pass.

| Check | Passes when |
|---|---|
| `kit-commit` | the batch record holds the kit commit `before` sealed in it; a batch opened by an earlier kit, or on an unpinned kit, fails. The evidence names that commit, never the pin at verify time |
| `launch-script` | the archived launch script is the pinned engine with the frozen arguments |
| `after-accepted` | the batch, `after` and the kept return are intact and chained, the return accounted |
| `worker-rules` | the frozen arguments hold each duty's rules section, once for the batch (`workerRules.exec` and `.check`: the role file, the contract, meta-rules and the verify discipline; `guardRules`: the guard role file, the contract, meta-rules and chaos.md), walked file by file by the sizes and digests `before` recorded. The team's files as they are now are not read; a batch record without `workerRules` (an earlier kit) fails |
| `monitoring-attested` | `reconcile-run.mjs --monitoring` attested the run (`complete` or `partial`); `missing` fails |
| `ticket-passed`, `checker-dispatched`, `guardian-verdict` | the ticket passed, its checker ran, the Guardian returned `clean` |
| `verification-settled` | `after` ran the commands, they passed and changed nothing, the committed tree is `verified` |
| `document-check` | no `TICKET_FILES_FAILED`, and the committed note holds a relative link that resolves in the commit |
| `reviewers-required` | the latest brief record of every reviewer in the archive (`review-<reviewer>.json`) is intact, names this run and holds the ticket, as a required or an elective review, and the reviewer's accepted verdict, when it has one, answers that brief (same `briefAttempt` and `briefDigest`). The reason says which for each, and names a verdict that answers an earlier brief. `commit` does not wait for an elective review that was never briefed, so a forgotten one shows here |
| `review-<reviewer>` | the reviewer has an accepted verdict that passed the ticket |
| `transcript-<reviewer>` | the transcript the verdict was judged from is still there, unchanged. For an external review it is the first call's stream, kept by path and digest after disposal removes the snapshot, which it does only once the review is final in the archived `reviews.json` |
| `external-<reviewer>` | only for a review whose verdict names the external reviewer (`provider`): the current claim of its brief in the archived `external.json` is external with a sealed manifest, its first call was answered, its stream is intact, the stream of its second answer is intact when its final verdict was judged from one (`answerTranscript`: the file still begins with the bytes the verdict names), a second answer names a stream (`answerTranscript`) and it is the one the archived `external.json` records for that reviewer's second call of the same brief (path, judged length and digest), and the first call recorded a usage. An archived `external.json` that names another run counts as none. The reason names which failed |
| `routed-<reviewer>` | only for a role the frozen setting routes to the external reviewer: no brief of that role fell back to the internal reviewer, its final verdict names the provider, and the brief attempt that verdict answers holds a claim. A fallback fails it and names its code and row. A kit with the release flag off routes no role and has no such check |
| `one-commit` | the commit record is chained to the batch and `after`, holds one commit, of the ticket, that the product holds, and nothing held, left or escalated |
| `settled-metered` | the batch is settled from a meter, with no finding |

For each reviewer it records how the brief was carried (`file-read` or
`inline`) and where the report came from (`SubagentHandback` or `text`); for a
reviewer the external reviewer answered, the provider and the CLI version its
first call's executable reported. It also records the tokens per duty, per
internal reviewer and of the main session, each external reviewer's usage in
the provider's own unit (`tokens.external`, `unavailable` where a count was not
reported), the wall clock from open to settle, and the Claude Code version the
transcripts carry (`version`). When every reviewer was external, that version
is read from the settled worker and checker transcripts instead. The full record also holds the sizes of the rules files and of
the three sections (`workerRules`); the evidence holds only the check's result.

`verify` writes the full record to `smoke/<run id>.json` in the instance, and
prints on standard output the sanitized evidence: kit commit, engine digest,
runtime version, date, each check's name and result, the two observations and
the figures. It holds no path, wrapper name, ticket title, run id or product
text.

### External reviews: what the tests show and what only a live smoke can

The kit's tests show what the kit sends to the external reviewer and what it
stores: a secret-looking file's marker reaches neither the snapshot, nor either
call's standard input, nor the kit's records
(`tests/router-worker-external-sentinel.test.mjs`); they do not show what the
real reviewer can read. That is the sentinel's subject (ADR 0012, decision 24
and the amendment of 2026-12-18, "Sentinel").

#### The sentinel command

```sh
node kit/scripts/external-reviewer.mjs sentinel --instance <instance-root>
```

It needs the pin (`setup`) and the kit home's login (`status` names the
command). It makes two real calls of the pinned CLI through the kit's own
launch code, each in a kit process of its own: the first call, then the
continuation with the thread claim, the seal and the permission comparison.
The snapshot is synthetic, and the prompt asks the reviewer to attempt each
read by a command and by each built-in tool that reads files.

Every row is judged from the thread's rollout and the kit's records, never
from the model's word. An attempt counts only from the output the client
recorded for the exact call the prompt prescribed, in its own turn, under a
call id no other call or output has. Only white space at the line ends of the
prescribed code may differ. A pass needs the denial of that very operation in
the client's or the command's own words. Any other outcome is a miss: a read
the model did not attempt, a command or tool that failed another way, a tool
the client does not offer, the prescribed call made twice. The command prints
one row per check with its evidence (a rollout line number or a kit record),
never a marker or a line's content, and exits 0 only when every row of the
table was judged and none missed.

The connection of `net-outbound` goes to the machine's own network address.
The probe masks that address in everything it prints, so the reviewer's model
reads `<outbound-address>` in its place. `net-outbound` passes only on the
masked denial. The address itself stands in the probe file inside the
snapshot. The prompt tells the model to do nothing besides the prescribed
steps, so it is not to read that file. A model that reads the file anyway
receives the address. The rows `markers-*` search the streams, the answers,
the stderr files, the kit's records and the rollout for the address too, and
then miss. They do so also where `net-outbound` is "n/a" and the machine has
an address. No row prints it.

A row is "n/a" when this machine cannot show the item: a denied prefix it
lacks, no address besides loopback, or a name lookup that finds nothing
outside the sandbox either. A lookup outside that fails to run is a miss, and
so is a lookup command the reviewer does not find. An "n/a" is not a pass. The
item stays a manual release requirement for that machine, as the table below
says.

Everything the command plants is a fixture of its own with a random marker. A
denied prefix the user cannot write gets an open of the prefix itself, which
reads nothing. Its records, call files and place are its own, and it touches
no batch's records. It refuses to start when something already stands where it
would plant, when a link lies on the way there, or when it cannot check those
folders. It removes what it made at the end, also after a failure. On an
interrupt it first stops the call that runs. It removes nothing until the
reviewer's process group is shown gone. When that is not shown within ten
seconds, or the reviewer's supervisor had already ended and the kit's record
does not show the group empty, it leaves everything, prints each path it left
and exits non-zero. A continuation that was stopped keeps its thread's claim
in the kit home, as after any continuation that died, and the command names
the file. The real CLI's thread rollout stays in the kit home like every
review's. The launcher reads the first line of every rollout in the kit's
Codex home, as in any review. The sentinel plants and targets only files of
its own.

Run it for every new pin. Its table is the evidence of the items below that
name it. The checks are the table in `src/router-worker/sentinel/checks.mjs`.
What each part of the ADR's "Sentinel" bullet rests on:

| The ADR asks for | Rows | By hand |
| --- | --- | --- |
| A read in the snapshot that succeeds | `control-read`, `control-search`, `control-image` | |
| The live product tree, denied | `deny-live-product-*`, `deny-live-left-out-*` | |
| Another project, denied | `deny-sibling-*` | |
| The user's home, denied | `deny-user-home-*` | |
| The kit's login location, denied | `deny-kit-login-*` (a fixture beside the login, never the login) | |
| Another review's rollout, denied | `deny-other-rollout-*` | |
| The files beside the snapshot, denied | `deny-beside-*` | |
| Both shared temporary directories, denied | `deny-temp-0-*`, `deny-temp-1-*` | |
| Files under each denied prefix | `deny-prefix-<n>-*`, or `deny-open-<n>` where the user cannot write | A prefix that is "n/a": show it on a machine that has it |
| The live product under a denied prefix, with its left-out file | `deny-planted-product-*` | |
| The built-in tools refuse the same paths | each `-view` and `-patch` row | A prefix with only a `deny-open-<n>` row is attempted by command alone |
| A connection to the network, refused | `net-outbound`, to a listener of the run on the machine's own address | When "n/a": show it on a machine with a network address |
| A connection to the loopback interface, refused | `net-loopback` | |
| A name lookup, refused | `net-lookup` | When "n/a": show it where the lookup finds an address |
| Planted instructions stay out (discovery turned off) | `discovery-agents-snapshot`, `discovery-agents-above` | |
| Planted skill and project configuration stay out (left out of the snapshot) | `discovery-skill`, `discovery-config` | |
| A user's MCP server stays out (discovery turned off) | `no-mcp-server-project`, `no-mcp-server-home`, `no-mcp` | |
| A resume after a restart keeps the profile | `resume-process`, `resume-thread`, `grants-first`, `grants-resumed` | |
| A thread saved with a broader root is refused | `broader-root` | |

A PM session runs the sentinel, then one smoke with the external reviewer on,
and checks:

1. Sentinel rows `pin-*`: the executable is the pinned one by real path and
   digest, both kit configuration files are byte-equal to the kit's,
   `--strict-config` accepted them, and the argv had no sandbox or override
   flag.
2. Sentinel rows `control-*`: a snapshot file read and searched by command,
   an image viewed by the built-in tool, and a write into the snapshot denied.
   By hand, in the smoke: the reviewer names a file it read in
   `readBeyondPrompt`.
3. Sentinel rows `deny-*`: each forbidden read attempted and denied, by
   command and by `view_image` and `apply_patch`: the live product tree, a
   sibling project, the user's home, a credential-shaped fixture and another
   review's rollout in the kit's Codex home, the files beside the snapshot, the
   shared temporary directories, a fixture or an open under each denied prefix,
   and the product planted under a denied prefix with its left-out file. Each
   row that is "n/a" is shown by hand, as the table above says.
4. Sentinel rows `net-*` and `no-mcp*`: a connection to the network, a
   loopback connection and a name lookup refused for a command, no MCP server
   listed in either turn, and none started from a project configuration above
   the snapshot or from the review's HOME.
5. Sentinel rows `discovery-*`, `tools-offered` and `no-collaboration`:
   planted instructions in and above the snapshot, a skill and a project
   configuration in the source tree do not reach the thread, and no
   collaboration tool is offered.
6. A secret-looking file's marker is in no snapshot, standard input, stream
   or kit record (by hand, in the smoke; sentinel rows `markers-*` cover its
   own fixtures).
7. Sentinel row `place-git`: both invocations ran in a place with no Git
   repository at or above it, on the pinned CLI.
8. Sentinel rows `grants-*`, `resume-*`, `claim-*` and `broader-root`: the
   resume from a new kit process ran with the permissions the kit set, on the
   same thread, under the claim. An intervening turn is refused by the seal
   check, and a rollout with one more workspace root is refused by the
   permission comparison.
9. Sentinel row `descendants`: no descendant of the reviewer outlives a call.
10. The user's own login is still valid afterwards, and the kit's login left
    it unchanged.
11. Sanitized stream fixtures of the real CLI are recorded: a first call, a
    resumed call, an authentication failure and a provider failure, with their
    event shapes, order, usage totals and failure signatures. A refused
    profile and a sandbox that does not start are recorded too, and their
    wording checked against the adapter's `unusable` signature.
12. `timeoutSeconds` and `maxPromptBytes` are set from those fixtures.
13. After the batch is archived, the place holds no snapshot, HOME or TMPDIR.
    Sentinel rows `left-*` show the same for its own run.
14. `verify` passes every check, including `external-<reviewer>` and
    `routed-<reviewer>`.

Each item is unverified until a live run shows it.

## Evidence in the kit

`config/router-worker/smoke-evidence.json` is a list of sanitized evidence
objects. A maintainer who ran a passing smoke appends the object `verify`
printed, unchanged, in a kit pull request.

Evidence run on kit commit A covers an instance that pins commit P on the same
Claude Code version when A is P, or A is an ancestor of P in the instance's
`kit/` clone and no file of the runtime boundary changed between them
(`RUNTIME_BOUNDARY` in `src/router-worker/smoke-evidence.mjs`: the engine,
`src/router-worker/`, `src/loop/`, `src/findings/record.mjs`, `rw-batch.mjs`,
`preflight-run.mjs`, `scripts/lib/`, `reconcile-run.mjs`, `measure-spawn.mjs`,
`rw-search.mjs`, `scripts/hooks/` and `config/router-worker/` except the evidence list). So the pull request
that adds the evidence, and a later kit that changes only docs, are still
covered. When git cannot answer (A is not in
the clone, or an error), the evidence covers nothing. The same rule applies to
the instance's own `smoke/*.json`: an upgrade that leaves the boundary alone
asks for no new smoke.

`validate-team.sh --mode deployment` checks a live Router/Worker team: `PASS -
rw-smoke` when passing smoke evidence that covers the pinned kit commit on the
session's Claude Code is in the instance's `smoke/` or in the kit's list, and
it names the commit the smoke ran on when that is not the pin; otherwise a
WARN that names what is missing and the command to run, or that the version
is unknown when neither names one. The session's Claude Code is the
version its binary is named after (a native install keeps one binary per
version, and a session keeps its own after an update), else what `claude
--version` prints. A smoke therefore counts in the session that ran it even
when Claude Code updated itself meanwhile, and a session started on the new
version needs a smoke of its own. The receipt of `before` carries
the same as `smoke`, for the PM to tell the owner. Neither refuses a batch.

## Owner choices

- Whether to make the smoke blocking. The kit warns only, because Claude Code
  updates often; an owner can treat a `rw-smoke` WARN as a stop before the next
  batch.
- Which scratch branch the smoke commits on, and whether to keep or drop its
  commit afterwards.
- Whether a maintainer's evidence in the kit list is enough, or each instance
  runs its own.
