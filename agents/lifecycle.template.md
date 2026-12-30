# Agent Lifecycle Log

Append-only record of every worker dispatch. PM owns this file.
Rotation: slim-active + archive — the standing rule in
`docs/process-index.md` -> Rotation Regime.

## Format

```md
## [NNN] {{ROLE_DISPLAY_NAME}} ({{ROLE_ID}}) - {{UTC_TIMESTAMP}}
- Ticket: {{TICKET_ID | none}}
- Spawned by: {{PM_NAME}}
- Brief: {{ONE_LINE_SCOPE}}
- Method: {{METHOD_ID | none}}           # the kit method the brief carries (agents/templates.md); none is a normal answer, and a reason may follow in parentheses
- Review: {{RUN_OR_PERIOD_ID}} {{REVIEWER}} attempt {{N}}   # only on a reviewer call, as its pm-decisions.md line names it (Review entries below)
- Model: {{MODEL | per agents/roster.md}}
- Reasoning: {{REASONING | per agents/roster.md}}
- Estimated tokens: {{INTEGER}}
- Sub-decision count: {{INTEGER}}
- Status: spawned | running | completed | failed | aborted
- Completed: {{UTC_TIMESTAMP}}
- Tokens: {{INTEGER}}                     # harness-measured; dual-record self-report >30% divergence (M4)
- Lessons: {{LNN, ... | none}}            # optional; lessons applied in this dispatch (scripts/lessons-stats.sh counts them)
- Variance: {{+/-N%}}                    # `none (external call)` on a call the external reviewer answered: the variance scan leaves it out
- PM overhead: ~{{INTEGER}} tok (est)
- Outcome: {{ONE_LINE_RESULT}}
- Progress: yes | no
- Handoffs:
    - {{ROLE_ID}} needs {{THING}} for {{TICKET_ID}}
- Adoptions: {{COACH ONLY - none, REASON | the A- ids lifecycle-entry.mjs close wrote}}
- Retry-of: {{NNN | none}}
- Diverged-from: {{NNN | none}} - {{WHAT_CHANGED_ON_RETRY}}
- Round-trip: {{N | none}}
- Notes: {{OPTIONAL - coaching trigger queued, escalation, Q-gate line}}
```

## Counter

Next NNN to assign: **001**

Method required from: [001]

`scripts/validate-team.sh` fails on an entry numbered at or above this marker
that has no `- Method:` line. A ledger started before the field existed adds
the line once, with the next NNN to assign, so its older entries stay valid.
Engine entries directly under a `### BATCH` header are exempt: the
briefs of a batch carry no method.

Review entries required from: 2026-12-16

Each reviewer call the kit records gets its own entry; a `REVIEW`,
`PERIODIC REVIEW`, `OUTSIDE REVIEW` or `DEEPENING SCAN` line in
`pm-decisions.md` does not replace it. The entry names the call with
`- Review: <run or period id> <reviewer> attempt <n>`, the three values that
line prints. `scripts/validate-team.sh` (check 14) matches the archived batch
verdicts (`batches/<runId>/reviews.json`) and the lines of `reviews/*.jsonl`
that had a brief, judged on or after this date (UTC), against those lines here and
in `agents/archive/lifecycle-*.md`, and WARNs on each call with no entry. It
never writes one. `rw-batch.mjs finish --review` closes the one you opened for an internal reviewer. The kit itself writes the entry of a call the external
reviewer answered, named `(codex)`: opened and closed at once, `Tokens:` and
`Variance:` `none (external call)`, the usage in `codex-tokens` under `Notes:`.
Do not open one by hand. When it is missing:
`lifecycle-entry.mjs external --instance . --review "<run id> <reviewer> attempt <n>"`. A ledger started before the check adds the line once, with
today's date. Grilling passes are not recorded by the kit and are not checked.

## Counter and header rules

1. `NNN` is a monotonic 3-digit counter, never reused, even after failures.
2. **One `## [NNN]` header per entry, EVER.** Duplicate `[NNN]` numbers and
   second `## [NNN] close`-style headers are BANNED — close info updates the
   original block in place; the header is immutable. (The source project's
   pre-rotation log accumulated duplicate headers; do not repeat.)
3. A re-spawn for the same ticket gets a NEW NNN with `Retry-of: <prior NNN>`.
4. All timestamps UTC, ISO 8601.
5. If a worker dies before closing, the PM fills the close fields with
   `Notes: closed by PM (worker died)`.

## Engine-mode compressed format

For `run-n-rounds` engine loops, the PM pastes the engine's emitted block
VERBATIM (see `docs/engine.md` — manual re-derivation banned). The emitted
block already satisfies this format: it starts with the `### BATCH` header
(which carries the run's `runId` — if a BATCH header with that runId is
already in this file, the run was already reconciled: never paste twice),
each numbered entry carries SEPARATE worker/verifier token figures
(`~N tok worker / ~N tok verifier` — the engine's harness deltas, never the
aggregate divided by N), the verifier verdict is in each entry line, and the
guardian verdict arrives as its own numbered entry at the end of the block.
Compressed one-line entries are valid closes in this mode.

## Harness Rules

1. Estimate before dispatch.
2. Close every entry.
3. Variance above the charter's coaching threshold (charter -> Cost
   Discipline — single source, not restated here) queues a Coach trigger
   (batched — drained in one Coach dispatch).
4. Stop on the empty-loop pattern.
5. Retries must diverge (`Diverged-from` filled).
6. Workers cannot spawn workers.
7. Progress must be observable.
8. Any halt of a count-directed loop outside the charter halt list triggers a
   chaos-role halt-investigation BEFORE the halt.
9. `Tokens:` comes from a harness meter, never the worker. When the Agent-tool
   result gives no figure, measure the transcript:
   `node scripts/measure-spawn.mjs <session-dir> --agent <agentId>` (the
   `agentId` is in the Agent-tool result) and write its `harness_eq` column
   (input + cache-creation tokens — while the prompt cache holds, the same
   scale as the Agent-tool `subagent_tokens` figure every band and estimate
   is calibrated on). Never
   write `total`: it adds cache reads and runs 10-50x higher. `Tokens:` is an
   effort scale, not spend: it omits output tokens (the priciest class), so
   writing workers are under-counted relative to reading ones. Cost questions
   use the script's four-class view with a filled `scripts/lib/model-pricing.json`.
   Measure only after the agent has finished (the script warns otherwise).
   When an engine delta AND a transcript measurement both exist and diverge
   past the M4 threshold, dual-record both in Notes exactly as M4 does for
   self-report (extends M4, does not replace it).

## Rotation

When `scripts/validate-team.sh` says this file is over its byte cap, run
`node scripts/rotate.mjs --instance <team root>` between batches (`kit/scripts/`
in a two-root team), then again with `--write`. It moves closed entries to
`agents/archive/lifecycle-n<first>_<last>.md` (byte-identical, immutable) and
keeps this header, the counter line and the markers. Reconcile any counters
derived from this log (hardening counter) at rotation time.

---

<!-- Entries below. -->

