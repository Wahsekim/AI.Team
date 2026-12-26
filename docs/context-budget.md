# Context Budget (P1-05)

Cold-start prompt load is a cost and a reliability risk: the more standing
text a session must ingest, the higher the spend and the higher the chance a
rule is skipped. This file records the measured load, the budgets, and the
regime that keeps them from drifting.

Measure any time with:

```bash
scripts/measure-context.sh .
```

Tokens are estimated as bytes/4 — an order-of-magnitude gauge, not billing.

In a two-root instance run `kit/scripts/measure-context.sh .` from the instance
root. Each file is read from the instance if it exists there, otherwise from
`kit/`, and is printed with the root it came from; the PM set counts both the
instance `CLAUDE.md` and `kit/CLAUDE.md`. A required file found in neither root
ends the run with `CONTEXT-MEASUREMENT-INCOMPLETE` (exit 1). The default budgets
are the kit's own. An instance that needs larger ones records them in
`profiles/context-budget.json`, an object with any of the integer keys `pm`,
`worker`, `runbook` and `duty`, such as `{"worker": 12500}`, and gives the reason
in a decision record. A key replaces the kit default for that set, and the run
prints which budgets came from the file. The flags `--budget-pm`,
`--budget-worker`, `--budget-runbook` and `--budget-duty` win over the file. A
malformed file fails the run.

`scripts/validate-team.sh` runs this measurement in a deployed two-root
instance (check `context-budget`), so it runs at every PM wake. A set over its
budget is a WARN naming the overage and the largest file the instance owns in
that set, never a FAIL. `scripts/pin-kit.sh` prints by how much an upgrade
changes the kit's part of the PM wake set.

## Measured baseline (2026-07-16, fresh kit)

| Set | Files | Estimated tokens | Budget (ratchet) |
|---|---|---|---|
| PM wake set | CLAUDE.md, profiles x2, charter, agents/pm.md, pm.local, meta-rules, workflow-catalog, lessons index, roster (once installed), decision index | ~19,000 (2026-12-26, fresh kit, which has no roster) | 25,000 |
| Worker read set, one per live wrapper (before the install: one per worker, with the wrapper, role file and contract the install writes, for a project with a UI) | the wrapper and the files its own reading list names | ~9,300, guard ~9,750 (2026-12-26, fresh kit) | 10,000 |
| Router/Worker runbook (2026-11-26) | `docs/design/router-worker/batch.md` | ~4,000 | 6,000 |
| Batch duty read set, live Router/Worker teams only (2026-12-08) | each duty's rules as `before` freezes them (`DUTY_RULES`): exec and check: role file, contract, meta-rules, verify-discipline; guard: role file, contract, meta-rules, chaos | ~2,900 to 3,300 (first instance) | 5,000 |

The runbook is what the PM of a Router/Worker team reads for every batch
(`CLAUDE.md` PM Start Protocol step 7). It holds the steps and the commands;
the detail it links to is in `docs/design/router-worker/batch-reference.md`,
which is read only when a step needs it and is not measured. When the runbook
nears its budget, move detail to the reference instead of raising the budget.

A worker set is what the wrapper has its worker read (`scripts/read-sets.mjs`):
a seed-made wrapper's bullets under "Read before work", otherwise the files
named in its sentences that say read; a file it only mentions is not counted. A batch worker of a live Router/Worker team gets its duty's rules
frozen into its prompt; the duty set measures those files (the wrapper body
is in context too and is counted in its wrapper set), the wrapper set a
direct dispatch.

Notes on conservatism: ledgers (`lifecycle`, `pm-decisions`, `memory/pm.md`)
are partial reads by protocol (last N entries/lines) and are excluded;
`templates.md` and the lessons index are counted in full although a dispatch
uses one section or the relevant lines; a conditional read a wrapper names
counts; the duty set counts its files, not the section's few header lines.

## Budget regime

- The budgets above are **ratchets**: `measure-context.sh` exits 1 when a set
  exceeds its budget, so growth becomes a deliberate decision (raise the
  budget here, with a reason) instead of drift.
- The kit's CI runs it with the kit budgets (`scripts/fast-checks.sh`); in an
  instance the validator runs it at the PM wake and warns, so growth is seen
  without blocking dispatch.
- When trimming, prefer: move reference material out of always-read files
  into on-demand docs; keep always-read files to rules that change behavior.

## Enforcement-class labeling

Every rule surface should be readable as one of (see
`docs/harness-assumptions.md` → Enforcement classes):

- **runtime-enforced** — wrapper frontmatter (`model`/`effort`/`maxTurns`/
  `tools`/`permissionMode`), workflow budget gates, hook deny rules,
  engine validation/fail-closed paths (tested in `tests/`);
- **test-enforced** — invariants covered by `node --test tests/` and
  `scripts/validate-team.sh`;
- **advisory** — prompt-level conventions (token budgets, meta-rules,
  briefs). Never present an advisory rule as a mechanical control.

## Known duplication (dedupe candidates, checked 2026-07-16)

- "Workers do not spawn workers / only the PM dispatches" — stated in
  `CLAUDE.md` Hard Rules (authoritative) and restated in wrapper rules and
  `docs/engine.md` context. Restatements are acceptable ONLY as one-line
  pointers; full restatement is drift risk.
- "No external-service MCPs for workers / no MCP in-loop" — `CLAUDE.md`
  Hard Rules (authoritative), wrapper rules, `agents/pm.md`,
  `docs/engine.md`. Same pointer rule.
- Single-source values (models → roster; tier bands → `agents/pm.md`;
  budget/halt axes → charter) are already validator-checked
  (`drift-caps`/`drift-bands`/`drift-models`).

Rule of thumb: a rule lives in exactly ONE authority surface (per the
Authority Map in `docs/process-index.md`); every other mention is a pointer,
not a paraphrase.
