#!/bin/bash
# measure-context.sh — measure the cold-start prompt load of the PM wake set,
# a representative worker read set (remediation plan P1-05) and the
# Router/Worker runbook a PM reads for every batch.
#
# Usage: scripts/measure-context.sh [--budget-pm TOKENS] [--budget-worker TOKENS] [--budget-runbook TOKENS] [--budget-duty TOKENS] [ROOT]
#
# Tokens are ESTIMATED as bytes/4 (order-of-magnitude gauge, not billing).
# Budgets are RATCHETS: exceeding one exits 1 so doc growth is a deliberate
# decision, not drift. Current budgets: docs/context-budget.md. An instance
# records its own in ROOT/profiles/context-budget.json (keys pm, worker, runbook,
# duty); a flag wins over the file, the file over the kit default.
#
# Two-root instances (decisions/0009-kit-instance-separation.md): a path is
# read in ROOT if it exists there, otherwise under ROOT/kit, and is printed with
# the root it came from. A required file found in neither root fails the run
# with CONTEXT-MEASUREMENT-INCOMPLETE: a partial count is not a measurement.

set -u

BUDGET_PM=""
BUDGET_WORKER=""
BUDGET_RUNBOOK=""
BUDGET_DUTY=""
ROOT="."
while [ $# -gt 0 ]; do
  case "$1" in
    --budget-pm) BUDGET_PM="${2:-}"; shift 2 ;;
    --budget-worker) BUDGET_WORKER="${2:-}"; shift 2 ;;
    --budget-runbook) BUDGET_RUNBOOK="${2:-}"; shift 2 ;;
    --budget-duty) BUDGET_DUTY="${2:-}"; shift 2 ;;
    -*) echo "FAIL - args: unknown flag '$1'"; exit 1 ;;
    *) ROOT="$1"; shift ;;
  esac
done

TWO_ROOT=0
{ [ -f "$ROOT/kit.lock" ] || [ -f "$ROOT/kit/charter.template.md" ]; } && TWO_ROOT=1

BUDGET_FILE="profiles/context-budget.json"
if [ -f "$ROOT/$BUDGET_FILE" ]; then
  FILE_BUDGETS=$(node -e 'const [path, name] = process.argv.slice(1), keys = ["pm", "worker", "runbook", "duty"];
const fail = reason => { console.log(`FAIL - context-budget: ${name} ${reason}; fix the file, or delete it to use the kit defaults (docs/context-budget.md)`); process.exit(1); };
let budgets; try { budgets = JSON.parse(require("node:fs").readFileSync(path, "utf8")); } catch (error) { fail(`is not valid JSON (${error.message})`); }
if (budgets === null || typeof budgets !== "object" || Array.isArray(budgets)) fail("must be a JSON object such as {\"worker\": 12500}");
for (const [key, value] of Object.entries(budgets)) {
  if (!keys.includes(key)) fail(`has an unknown key "${key}" (allowed: ${keys.join(", ")})`);
  if (!Number.isSafeInteger(value) || value <= 0) fail(`key "${key}" must be a positive integer of estimated tokens (got ${JSON.stringify(value)})`);
}
for (const [key, value] of Object.entries(budgets)) console.log(`${key}=${value}`);' "$ROOT/$BUDGET_FILE" "$BUDGET_FILE") || { echo "${FILE_BUDGETS:-FAIL - context-budget: $BUDGET_FILE could not be read (node failed or is missing)}"; exit 1; }
  FROM_FILE=""
  for kv in $FILE_BUDGETS; do
    case "$kv" in
      pm=*) [ -n "$BUDGET_PM" ] && continue; BUDGET_PM="${kv#*=}" ;;
      worker=*) [ -n "$BUDGET_WORKER" ] && continue; BUDGET_WORKER="${kv#*=}" ;;
      runbook=*) [ -n "$BUDGET_RUNBOOK" ] && continue; BUDGET_RUNBOOK="${kv#*=}" ;;
      duty=*) [ -n "$BUDGET_DUTY" ] && continue; BUDGET_DUTY="${kv#*=}" ;;
    esac
    FROM_FILE="$FROM_FILE $kv"
  done
  [ -n "$FROM_FILE" ] && echo "Budgets from $BUDGET_FILE:$FROM_FILE"
fi
: "${BUDGET_PM:=25000}" "${BUDGET_WORKER:=10000}" "${BUDGET_RUNBOOK:=6000}" "${BUDGET_DUTY:=5000}"

# located <path> -> the path under ROOT that holds it (instance first, then kit/); the path itself if nowhere
located() {
  if [ ! -f "$ROOT/$1" ] && [ "$TWO_ROOT" = 1 ] && [ -f "$ROOT/kit/$1" ]; then echo "kit/$1"; else echo "$1"; fi
}
# first_existing <candidate...> -> the first candidate found in either root; the first candidate if none is
first_existing() {
  for c in "$@"; do
    l=$(located "$c")
    [ -f "$ROOT/$l" ] && { echo "$l"; return 0; }
  done
  echo "$1"
}

FAILURES=0
MISSING=0
measure_set() { # measure_set <label> <budget> <file | generated:<bytes>:<path>...>
  label="$1"; budget="$2"; shift 2
  total=0; own=""; own_tok=-1
  echo "== $label =="
  for f in "$@"; do
    case "$f" in
      generated:*) f="${f#generated:}"; bytes="${f%%:*}"; f="${f#*:} (generated)" ;;
      *)
        f=$(located "$f")
        [ -f "$ROOT/$f" ] || { echo "  FAIL - required file not found: $f"; MISSING=$((MISSING+1)); continue; }
        bytes=$(wc -c < "$ROOT/$f" | tr -d ' ') ;;
    esac
    tok=$((bytes / 4))
    total=$((total + tok))
    case "$TWO_ROOT$f" in ?kit/*|1*" (generated)") ;; *) [ "$tok" -gt "$own_tok" ] && { own="$f"; own_tok=$tok; } ;; esac
    printf '  %7d bytes ~%6d tok  %s\n' "$bytes" "$tok" "$f"
  done
  printf '  TOTAL ~%d tokens (budget %d)\n' "$total" "$budget"
  if [ "$total" -gt "$budget" ]; then
    # One line per set over budget: scripts/validate-team.sh quotes it in an instance.
    if [ "$TWO_ROOT" = 0 ]; then largest="largest file: $own (~$own_tok tok)"
    elif [ -n "$own" ]; then largest="largest instance-owned file: $own (~$own_tok tok)"
    else largest="no instance-owned file in this set"; fi
    echo "  FAIL - $label exceeds its context budget: ~$total of $budget tokens, ~$((total - budget)) over; $largest"
    echo "  Trim, or consciously raise the ratchet (docs/context-budget.md)."
    FAILURES=$((FAILURES+1))
  else
    echo "  PASS - $label within budget"
  fi
}

# PM wake set (CLAUDE.md PM Start Protocol and agents/pm.md load order;
# instantiated names first, template seeds pre-bootstrap). Ledgers
# (lifecycle, pm-decisions, memory/pm.md) are partial reads and are not counted.
# An instance primer sends the reader on to the kit primer, so both are read.
KIT_PRIMER=""
[ "$TWO_ROOT" = 1 ] && KIT_PRIMER="kit/CLAUDE.md"
# The install writes the roster; before it there is none to read.
ROSTER=""
[ -f "$ROOT/agents/roster.md" ] && ROSTER="agents/roster.md"
PM_SET="
CLAUDE.md
$KIT_PRIMER
$(first_existing profiles/project.md profiles/project.template.md)
$(first_existing profiles/stack.md profiles/stack.template.md)
$(first_existing charter.md charter.template.md)
agents/pm.md
$(first_existing agents/pm.local.md agents/pm.local.template.md)
agents/_shared/meta-rules.md
docs/workflow-catalog.md
$(first_existing agents/lessons.md agents/lessons.template.md)
$ROSTER
decisions/README.md
"

# Worker read sets (scripts/read-sets.mjs): each live wrapper in .claude/agents/ with
# the files its own reading list names, each whole (before the install: the three
# files the install writes for each worker, sized in memory, and what its wrapper names), and in a live Router/Worker team each batch duty's frozen rules.
# Instance feedback 2026-12-08: a fixed shared set measured files no wrapper names.
SETS=$(node "$(dirname "$0")/read-sets.mjs" "$ROOT") || { echo "FAIL - read-sets.mjs could not list the worker read sets"; exit 1; }

# shellcheck disable=SC2086
measure_set "PM wake set" "$BUDGET_PM" $PM_SET
while IFS=$'\t' read -r KIND LABEL FILES; do
  [ -n "$KIND" ] || continue
  BUDGET=$BUDGET_WORKER; [ "$KIND" = duty ] && BUDGET=$BUDGET_DUTY
  echo
  # shellcheck disable=SC2046 # the paths hold no spaces; splitting them is the point
  measure_set "$LABEL" "$BUDGET" $(printf '%s' "$FILES" | tr '\t' ' ')
done <<EOF_SETS
$SETS
EOF_SETS

echo
measure_set "Router/Worker runbook" "$BUDGET_RUNBOOK" docs/design/router-worker/batch.md

if [ "$MISSING" -gt 0 ]; then
  echo "RESULT: CONTEXT-MEASUREMENT-INCOMPLETE ($MISSING required file(s) not found; totals above are partial)"
  exit 1
fi
if [ "$FAILURES" -gt 0 ]; then
  echo "RESULT: CONTEXT-BUDGET-EXCEEDED ($FAILURES set(s))"
  exit 1
fi
echo "RESULT: CONTEXT-BUDGETS-OK"
exit 0
