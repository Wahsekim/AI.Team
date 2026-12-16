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
| `transcript-<reviewer>` | the transcript the verdict was judged from is still there, unchanged |
| `one-commit` | the commit record is chained to the batch and `after`, holds one commit, of the ticket, that the product holds, and nothing held, left or escalated |
| `settled-metered` | the batch is settled from a meter, with no finding |

For each reviewer it records how the brief was carried (`file-read` or
`inline`) and where the report came from (`SubagentHandback` or `text`). It
also records the tokens per duty, per reviewer and of the main session, the
wall clock from open to settle, and the Claude Code version the transcripts
carry (`version`). The full record also holds the sizes of the rules files and of
the three sections (`workerRules`); the evidence holds only the check's result.

`verify` writes the full record to `smoke/<run id>.json` in the instance, and
prints on standard output the sanitized evidence: kit commit, engine digest,
runtime version, date, each check's name and result, the two observations and
the figures. It holds no path, wrapper name, ticket title, run id or product
text.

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
