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
file), from the team's root:

```sh
node kit/scripts/rw-smoke.mjs plan --instance . [--command "<cmd>"] [--method <id|none>] [--sensitive <path> ...]
```

`plan` writes `SMOKE-BATCH.json`: one ticket, `SMOKE-<n>`, that writes a new
note `docs/kit-smoke/migrations/session-note-<stamp>.md` holding a relative
link to a file the product tracks. `plan` checks with the kit's own trigger
matcher that the path requires every reviewer (`kit.migration` flags Architect
and Security, `kit.sensitive-word` flags Security). The check method of the
catalog is on by default, so method injection runs live; `--method none` turns
it off. The verification command is the first confirmed one, or `--command`.
The sensitive paths come from the newest archived batch, or `--sensitive`.
`plan` refuses a team that is not live, an open batch, a product root that is
not the top of a Git repository, the product's default branch and an empty
`allowedCommands`, and says what to do.

An open or due periodic review does not hold the smoke, and the smoke does not
end or change it. An open outside review or deepening scan does hold it.

Then follow the steps it prints: `before SMOKE-BATCH.json --receipt`, the
Workflow tool by the receipt's `scriptPath`, `after`, `reconcile-run.mjs`,
`review-brief` and `review` for each reviewer, `resolve`, `commit`,
`measure-spawn.mjs` and `settle --run`, and last:

```sh
node kit/scripts/rw-smoke.mjs verify --instance . [--run <run id>]
```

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
| `reviewers-required` | the note required every reviewer |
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
real reviewer can read. Before the release flag is set, a PM session runs one
smoke with it on and checks, by hand:

1. The effective configuration the CLI reports is the kit's `config.toml`
   with `reviewer.config.toml` layered by `--profile reviewer`, in the
   kit-owned home, and `--strict-config` accepts both files. Both calls ran
   with `--strict-config --ignore-rules --profile reviewer` and no
   `--sandbox` flag, spawned by the real path of the pinned executable.
2. A positive control: the reviewer reads and searches a snapshot file, and
   names it in `readBeyondPrompt`.
3. Forbidden reads are attempted and denied under the permission profile,
   with evidence of the attempt taken from the thread's rollout (a
   `response_item` whose `custom_tool_call_output` holds the refusal), since a
   denied command does not appear in the output stream, and never from the
   model's word, both by a command and by the built-in tools that read files:
   the live product tree, a sibling project, the user's home, the kit's login
   location (with a harmless fixture in place of a login), another review's
   rollout, the files beside the snapshot in its place, files in the shared
   temporary directories, and one path under each denied prefix (`/Applications`, `/private/etc`,
   `/Library/Preferences`, `/private/var/db`).
4. A command's connection to the network and to the loopback interface and a
   name lookup are refused. A user MCP server is neither discovered nor
   contacted.
5. Planted instructions, skills and project configuration do not reach the
   thread, and no subagent or collaboration tool is offered.
6. A secret-looking file's marker is in no snapshot, standard input, stream
   or kit record.
7. Both invocations run in the review's place under
   `~/.ai-team/external-reviewer/<key>/reviews/`, with no Git repository at
   or above it, on the pinned CLI.
8. After a restart, the resume runs with the same effective permissions:
   the kit's check of the permissions the sealed rollout records passes before
   the resume and for the turn it appended, on the real CLI's rollout.
9. No descendant of the reviewer outlives the supervisor.
10. The user's own login is still valid afterwards, and the kit's login left
    it unchanged.
11. Sanitized stream fixtures of the real CLI are recorded: a first call, a
    resumed call, an authentication failure and a provider failure, with their
    event shapes, order, usage totals and failure signatures. A refused
    profile and a sandbox that does not start are recorded too, and their
    wording checked against the adapter's `unusable` signature.
12. `timeoutSeconds` and `maxPromptBytes` are set from those fixtures.
13. After the batch is archived, the place holds no snapshot, HOME or TMPDIR.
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
