# Findings Register

The findings register lists the confirmed problems of one team and says who
found each first: the owner or the system. Its count shows the share of
problems the team found by itself. Every problem the owner found first must end
in a signal that would detect it next time, or in a stated reason why no signal
can.

The PM writes it with `scripts/finding.mjs` (`kit/scripts/` in a two-root
instance); settle and the close of a Coach dispatch write it too (below). The record is `<instance-root>/findings.json`, tracked with the rest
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
| `firstSeen` | where the problem was first observed: `kind` is `owner-report`, `lifecycle`, `settlement` or `signal`; `ref` is one line (a date, a lifecycle entry number, a run id or a signal id; settle writes its source key, below) |
| `detection` | `null` while pending, `{ "signal": "<signal id>" }`, or `{ "undetectable": "<reason>" }` |
| `adoptions` | the changes adopted against it: `change` says what and where, `signal` the signal it should move, `run` the last batch settled when it was adopted, or `null`; `A-` ids are unique across the record |

A `system` finding names its signal at `add`, except one settle wrote
(`firstSeen.kind` `settlement`, `detection` `null`). An `owner` finding may be added
with `detection: null`; the validator WARNs while it stays pending. Signal ids
are those of `docs/kit-signals.md` or any later one: they are not checked
against a list. A finding is never closed or deleted. A recurrence of a
recorded problem is not a new finding: it keeps its first finder.

Adoptions are judged at settle: each batch seals the adoptions as it opens,
and its settlement records whether each one's signal recovered, without a
claim of cause (`docs/kit-signals.md`, "Effect of an adoption").

## Written by settle

`rw-batch.mjs settle`, metered or `--not-metered`, adds the batch's own
problems as `system` findings with `firstSeen.kind` `settlement` and
`detection` `null`, since no signal counts them. Each is keyed on its source
in `firstSeen.ref`, and one whose key is already there is skipped, so a settle
that runs again, or resumes after a stop, adds nothing twice, nor a source
listed twice in one settle. A later batch
with the same problem has another key and adds another finding: titles name
the batch, and no similarity is matched.

| Source | `firstSeen.ref` |
|---|---|
| a HIGH review finding of the batch the author accepted (ticket rejected) or that went to the owner (ticket held), from `reviews/findings.jsonl` | `<run id> review <ticket> <reviewer> <finding id>`, or `<run id> review <ticket> <reviewer> attempt <n> <finding id>` for a brief attempt after the first; a finding id written twice in one attempt, in any case, is one finding; a later attempt's finding already registered under the ref without `attempt <n>` (by an older kit) is not added again, unless another attempt has the same id |
| without HIGH findings of the batch there, each `rejected` or `held-for-owner` line of `reviews/tickets.jsonl` | `<run id> review <ticket> <reviewer>` |
| each command of after's `VERIFICATION_FAILED`, one per command: the kit runs them on the whole tree and cannot tell which ticket broke it, so the title names the passed tickets that run it | `<run id> check <command>` |
| each Guardian flag after recorded as `true` in `runCheck.guardian` (`runawayDetected`, `droppedFixRetest`, `missedHaltRisk`) | `<run id> guardian <flag>` |

A batch marked not metered whose `batch.json` or `after.json` cannot be
trusted adds the review findings only. The settlement says what it did as
`register`: `{ found, added }`, or `{ found, added: null, problem }` when
`findings.json` could not be read or written; the ledger line then says
`findings register not written` with the count and the problem. Like the
signals, the register never costs a team its settlement.

## Adopted at the Coach's close

`lifecycle-entry.mjs close` of an entry whose role is `coach`, in any case, needs what the
Coach adopted: `--adoption '{"finding":"F-001","change":"lesson L-12 in
agents/lessons.md","signal":"board-stale"}'`, once per adoption, or
`--no-adoption "<reason>"`. With neither, or both, it is refused and nothing
is written. Each adoption is written as `adopt` does, with `run` the last
batch of the archive settled or marked not metered, and the entry gets an
`Adoptions` field with the `A-` ids. One already on the finding with the same
change, signal and run is that adoption, so a close given again adds nothing.
The Coach names the finding from the `list --unadopted` output in its brief
(the coaching step of `upkeep.next` asks for it).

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
node kit/scripts/finding.mjs list --unadopted --instance .   # for the Coach's brief: the findings without an adoption, the newest first, 20 at most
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
