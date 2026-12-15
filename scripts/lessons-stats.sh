#!/bin/bash
# lessons-stats.sh — lesson citation counts from lifecycle `- Lessons:` lines
# and from the `lessons` of the tickets the kit committed in Router/Worker batches.
#
# Usage: scripts/lessons-stats.sh [ROOT]   (default: .)
#
# Bash + awk; node reads the archived batch records (batches/<run id>/). Reads
# agents/lessons.md (index lines only) and every lifecycle file (active +
# agents/archive/lifecycle-*.md, so counts survive rotation). A committed batch
# ticket counts as one citing entry of role "batch", and inside the stale window
# when its batch committed at or after the window's first timed entry; when that
# cannot be decided the advisory is stale-unknown, not stale. Prints one line per lesson
# (lifecycle=N batches=M say where its count came from) plus WARN advisories for the Coach
# thresholds in agents/coach.md -> Lessons Regime. Counts are printed, NEVER
# written into the index. WARN never fails; exit 1 only on args/missing files.

set -u

ROOT="."
while [ $# -gt 0 ]; do
  case "$1" in
    -*) echo "FAIL - args: unknown flag '$1'"; exit 1 ;;
    *) ROOT="$1"; shift ;;
  esac
done

INDEX="$ROOT/agents/lessons.md"
ACTIVE="$ROOT/agents/lifecycle.md"
[ -f "$INDEX" ] || { echo "FAIL - files: $INDEX missing"; exit 1; }
[ -f "$ACTIVE" ] || { echo "FAIL - files: $ACTIVE missing"; exit 1; }

STALE_WINDOW=30
PROMOTE_MIN=2
FOLD_MIN=5
FOLD_ROLES=2

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
BATCH_FILE=$(mktemp) || { echo "FAIL - files: no temporary file"; exit 1; }
trap 'rm -f "$BATCH_FILE"' EXIT
if ! command -v node >/dev/null 2>&1; then
  echo "INFO - batches: node not found; citations of batch tickets were not counted"
elif ! node --input-type=module -e 'const [src, root] = process.argv.slice(1); const { batchCitations } = await import(src); for (const { runId, ticket, lessons, at } of batchCitations(root)) console.log(`${runId}/${ticket}\t${lessons.join(" ")}\t${at ?? ""}`);' "$SCRIPT_DIR/../src/router-worker/lessons.mjs" "$ROOT" > "$BATCH_FILE"; then
  echo "WARN - batches: the archived batch records could not be read (node said why, above); citations of batch tickets were not counted"
  : > "$BATCH_FILE"
fi

# Archives first, active last: "last" citation follows file order then entry order.
FILES=()
for f in "$ROOT"/agents/archive/lifecycle-*.md; do [ -f "$f" ] && FILES+=("$f"); done
FILES+=("$ACTIVE")

awk -v index_file="$INDEX" -v active_file="$ACTIVE" -v batch_file="$BATCH_FILE" \
    -v stale_window="$STALE_WINDOW" -v promote_min="$PROMOTE_MIN" \
    -v fold_min="$FOLD_MIN" -v fold_roles="$FOLD_ROLES" '
function cite(id, entry, role, from) {
  key = id SUBSEP entry
  if (!(key in cited_in)) {
    cited_in[key] = 1
    cited[id]++
    count[id, from]++
    if (from == "lifecycle") last[id] = entry; else last_batch[id] = entry
    rkey = id SUBSEP role
    if (!(rkey in role_seen)) { role_seen[rkey] = 1; roles[id]++ }
  }
  if (!(id in status)) unknown[id] = (from == "lifecycle" ? entry : "batch " entry)
}
BEGIN {
  n = 0
  while ((getline line < index_file) > 0) {
    if (match(line, /^- L[0-9][0-9][0-9]?[0-9]? - [A-Za-z0-9<>_-]+ - /)) {
      split(line, parts, " - ")
      id = parts[1]; sub(/^- /, "", id)
      order[++n] = id; status[id] = parts[2]
    }
  }
  close(index_file)
}
FILENAME == batch_file {
  if (split($0, cols, "\t") != 3) next
  ntok = split(cols[2], toks, " ")
  at = substr(cols[3], 1, 19)
  for (ti = 1; ti <= ntok; ti++) {
    cite(toks[ti], cols[1], "batch", "batches")
    if (at == "") batch_untimed[toks[ti]] = 1
    if (at > batch_at[toks[ti]]) batch_at[toks[ti]] = at
  }
  next
}
FNR == 1 { entry = ""; role = "" }
/^## \[[0-9]+\]/ {
  entry = $2; sub(/^\[/, "", entry); sub(/\]$/, "", entry)
  role = ""
  if (match($0, /\([^)]*\)/)) role = substr($0, RSTART + 1, RLENGTH - 2)
  if (FILENAME == active_file) {
    active_entries[++active_n] = entry
    active_at[active_n] = (match($0, /[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9]/) ? substr($0, RSTART, RLENGTH) : "")
  }
  next
}
/^- Lessons:/ {
  if (entry == "") next
  rest = $0; sub(/^- Lessons:[ \t]*/, "", rest)
  ntok = split(rest, toks, /[^A-Za-z0-9]+/)
  for (ti = 1; ti <= ntok; ti++) {
    id = toks[ti]
    if (id !~ /^L[0-9][0-9][0-9]?[0-9]?$/) continue
    cite(id, entry, role, "lifecycle")
  }
}
END {
  if (n == 0) print "INFO - index: no lessons in index"
  for (i = 1; i <= n; i++) {
    id = order[i]
    c = cited[id] + 0; r = roles[id] + 0
    printf "%s %s cited=%d roles=%d last=%s lifecycle=%d batches=%d lastBatch=%s\n", id, status[id], c, r, (id in last ? "[" last[id] "]" : "none"), count[id, "lifecycle"], count[id, "batches"], (id in last_batch ? last_batch[id] : "none")
  }
  for (i = 1; i <= n; i++) {
    id = order[i]; c = cited[id] + 0; r = roles[id] + 0
    if (status[id] == "candidate" && c >= promote_min)
      printf "WARN - promote: %s candidate cited=%d (>=%d distinct entries) -> Coach: codify to active\n", id, c, promote_min
    if (c >= fold_min && r >= fold_roles)
      printf "WARN - fold: %s cited=%d roles=%d -> Coach: fold proposal (coach.md Lessons Regime)\n", id, c, r
    if (status[id] == "active" && active_n >= stale_window) {
      first = active_n - stale_window + 1
      hit = 0
      for (j = first; j <= active_n; j++) if ((id SUBSEP active_entries[j]) in cited_in) hit = 1
      # A ticket committed at or after the first timed entry of the window is a dispatch inside it.
      since = ""
      for (j = first; j <= active_n && since == ""; j++) since = active_at[j]
      if (since != "" && batch_at[id] >= since) hit = 1
      why = ""
      if (since == "") why = "no entry of the window has a time"
      else if (id in batch_untimed) why = "a batch citation has no time"
      else if (active_at[first] == "") why = "the oldest entry of the window has no time"
      if (hit) continue
      if (count[id, "batches"] > 0 && why != "")
        printf "WARN - stale-unknown: %s active uncited in the lifecycle of the last %d dispatches; its batch citations (%d) could not be placed against them (%s) -> not grounds to retire it\n", id, stale_window, count[id, "batches"], why
      else
        printf "WARN - stale: %s active uncited in last %d dispatches -> obsolete candidate (Coach judges; new lessons may trip this)\n", id, stale_window
    }
  }
  for (id in unknown) printf "WARN - unknown: %s cited in [%s] but not in the index\n", id, unknown[id]
  print "LESSONS-STATS-OK"
}' "$BATCH_FILE" "${FILES[@]}"
