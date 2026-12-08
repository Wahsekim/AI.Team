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
are the kit's own; an instance with larger role files or profiles passes its
recorded budgets with `--budget-pm`, `--budget-worker` and `--budget-runbook`.

## Measured baseline (2026-07-16, fresh kit)

| Set | Files | Estimated tokens | Budget (ratchet) |
|---|---|---|---|
| PM wake set | CLAUDE.md, profiles x2, charter, agents/pm.md, pm.local, meta-rules, workflow-catalog, lessons index, roster, decision index | ~21,500 (2026-12-08, roster and decision index added) | 25,000 |
| Worker read set (backend) | wrapper, role file, profiles x2, templates.md, meta-rules, verify-discipline, lessons index | ~8,300 | 10,000 |
| Router/Worker runbook (2026-11-26) | `docs/design/router-worker/batch.md` | ~4,000 | 6,000 |

The runbook is what the PM of a Router/Worker team reads for every batch
(`CLAUDE.md` PM Start Protocol step 7). It holds the steps and the commands;
the detail it links to is in `docs/design/router-worker/batch-reference.md`,
which is read only when a step needs it and is not measured. When the runbook
nears its budget, move detail to the reference instead of raising the budget.

Notes on conservatism: ledgers (`lifecycle`, `pm-decisions`, `memory/pm.md`)
are partial reads by protocol (last N entries/lines) and are excluded;
`templates.md` is counted in full although a dispatch uses one section.

## Budget regime

- The budgets above are **ratchets**: `measure-context.sh` exits 1 when a set
  exceeds its budget, so growth becomes a deliberate decision (raise the
  budget here, with a reason) instead of drift.
- Wire it next to the validator in review flows for doc-heavy changes; it is
  NOT part of the PM wake step (measurement is a maintenance activity).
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
