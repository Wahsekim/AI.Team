# Findings Register

The findings register lists the confirmed problems of one team and says who
found each first: the owner or the system. Its count shows the share of
problems the team found by itself. Every problem the owner found first must end
in a signal that would detect it next time, or in a stated reason why no signal
can.

The PM writes it with `scripts/finding.mjs` (`kit/scripts/` in a two-root
instance). The record is `<instance-root>/findings.json`, tracked with the rest
of the instance. The validator reads it (`scripts/validate-team.sh`, check 12),
and `src/findings/store.mjs` exports the same reader (`readFindings`) and the
counts (`countsOf`) for other code; both live in `src/findings/record.mjs`,
which imports only node built-ins, as a batch reads the register when it opens.

## The record

```json
{ "schemaVersion": 1, "items": [ {
  "id": "F-001",
  "recordedAt": "2026-11-02T09:00:00.000Z",
  "title": "The board shows a closed ticket as running",
  "foundBy": "owner",
  "firstSeen": { "kind": "owner-report", "ref": "2026-11-02" },
  "detection": { "signal": "board-stale" },
  "adoptions": [ { "id": "A-001", "at": "2026-11-04T10:00:00.000Z", "change": "lesson L-12 in agents/lessons.md", "signal": "board-stale", "run": "rw-0001" } ]
} ] }
```

| Field | Meaning |
|---|---|
| `id` | `F-001`, assigned by the script, never reused |
| `title` | one line; a second finding with the same title is refused (titles are compared with case ignored and runs of spaces collapsed to one) |
| `foundBy` | `owner` or `system`, set at `add` and never changed |
| `firstSeen` | where the problem was first observed: `kind` is `owner-report`, `lifecycle`, `settlement` or `signal`; `ref` is one line (a date, a lifecycle entry number, a run id or a signal id) |
| `detection` | `null` while pending, `{ "signal": "<signal id>" }`, or `{ "undetectable": "<reason>" }` |
| `adoptions` | the changes adopted against it: `change` says what and where, `signal` the signal it should move, `run` the last batch settled when it was adopted, or `null`; `A-` ids are unique across the record |

A `system` finding names its signal at `add`. An `owner` finding may be added
with `detection: null`; the validator WARNs while it stays pending. Signal ids
are those of `docs/kit-signals.md` or any later one: they are not checked
against a list. A finding is never closed or deleted. A recurrence of a
recorded problem is not a new finding: it keeps its first finder.

Adoptions are judged at settle: each batch seals the adoptions as it opens,
and its settlement records whether each one's signal recovered, without a
claim of cause (`docs/kit-signals.md`, "Effect of an adoption").

## Commands

Errors exit 2 with a message that names the fix. The value of a flag may not
start with `--`, and a flag is given once, except `--json`.

```bash
node kit/scripts/finding.mjs add --instance . < finding.json
#   finding.json: {"title": "Runs closed without token figures", "foundBy": "system",
#                  "firstSeen": {"kind": "signal", "ref": "not-metered"}, "detection": {"signal": "not-metered"}}
node kit/scripts/finding.mjs detect F-002 --signal board-stale --instance .   # F-002: an owner finding added without a detection
#   or: --undetectable "only the owner sees the screen"
node kit/scripts/finding.mjs adopt F-001 --change "lesson L-12 in agents/lessons.md" --signal board-stale --run rw-0001 --instance .
node kit/scripts/finding.mjs list --instance .          # one line per finding, then the counts; --json prints the record
```

## Found by the system first

A finding is `system` when a signal, a settlement or a lifecycle entry showed
the problem before the owner reported it, and the Coach or the PM confirmed it.
It is `owner` when the owner reported it first, whatever the team saw later.
The share the system found is the share of recorded findings only: a problem
nobody recorded is not counted on either side.
The dashboard's first screen shows this share for the baseline and the current
period, with the count of owner findings that have no detection yet
(`docs/dashboard.md`, "First screen").
