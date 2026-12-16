# Lesson Clauses Enforced by a Check

A rule that a check enforces need not stay in the text every session reads.
When a kit or instance script, lint, hook or test refuses the failure a lesson
describes, the Coach may retire that clause from the owning role file and
record it in `agents/lessons-enforced.json`. The validator runs each recorded
check at every wake. When a check is gone or no longer refuses, the validator
FAILs and prints the clause, and the PM, who investigates every FAIL at wake
step 0, has the rule in context again with no file edited.

The file is optional. The Coach creates it when the first clause is retired;
bootstrap does not. It is the single source of what is enforced: the index
line of the lesson does not change.

## The record

```json
{ "schemaVersion": 1, "enforced": [ {
  "lesson": "L26",
  "clause": "Every brief names the file the worker may not touch.",
  "owningFile": "agents/pm.local.md",
  "check": ["node", "kit/scripts/some-check.mjs"],
  "refuses": "agents/enforced/L26-refused.json",
  "passes": "agents/enforced/L26-passes.json",
  "says": "UNTOUCHABLE_FILE_UNNAMED"
} ] }
```

| Field | Meaning |
|---|---|
| `lesson` | the id of a lesson on `agents/lessons.md` whose status is not `obsolete`, `archived` or `superseded-*` |
| `clause` | the retired rule text, verbatim; the validator prints it with its line breaks as spaces |
| `owningFile` | the file the clause was retired from |
| `check` | `[interpreter, script, ...arguments]`; the interpreter is `node` or `bash`; the sample path is appended |
| `refuses` | a sample that reproduces the original failure: the check must exit non-zero on it and print a line that starts with `says` |
| `passes` | a normal control: the check must exit 0 on it |
| `says` | the start of a line the check prints, on either stream, when it refuses for this rule, such as its refusal code; the line ends there or goes on with something other than a letter, a digit or `_`. A sample refused for another reason (another rule, a longer code, or a crash, which may echo the code from the source in the middle of a line) does not count |

Every path is relative to the team root, stays inside it (no absolute path,
no `..`, no link that leads out) and is an existing file. In a two-root team a kit script
is under `kit/`. A lesson may have several entries, one per clause.

## The validator check

`scripts/validate-team.sh` (check 13, deployment mode; SKIP in kit mode, and
nothing printed when the file is absent) reads the file with
`src/lessons/enforced.mjs`. For each entry it checks the fields above, then
runs the check from the team root on `refuses` and on `passes`, each within
10 seconds, after which the check is killed. Each entry that does not hold is one FAIL that names the lesson,
what went wrong and the clause with its owning file. A file that cannot be
read is one FAIL that names the fix.

The validator runs the commands this file declares. It is trusted like any
script of the team: it is tracked and reviewed with the rest of the instance.
The run is bounded: `node` or `bash` only, no shell, an argv array, paths
inside the team root, only `PATH` and `HOME` of the caller's environment, a
time limit, and output read only to look for `says`.

## Retiring a clause

The Coach retires a clause only when all of these hold:

1. the check exits non-zero on a sample that reproduces the original failure
   and 0 on a normal control (the two samples of the entry);
2. it has run report-only for one coaching period in which a ticket it applies
   to appeared, and it made no wrong finding; a period with no applicable
   ticket does not count;
3. only the clause the check covers leaves the role file; the parts that need
   judgment stay as text.

To restore a clause for good, the Coach puts it back in its owning file and
removes its entry.
