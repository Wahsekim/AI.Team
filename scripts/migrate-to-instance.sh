#!/bin/bash
# migrate-to-instance.sh — move a legacy single-root deployment into a two-root
# instance (decisions/0009-kit-instance-separation.md).
#
# Usage: kit/scripts/migrate-to-instance.sh [--dry-run] [--project-name NAME] [--baseline COMMIT] OLD NEW
#   OLD  the legacy deployment: a kit clone that was bootstrapped in place
#   NEW  the new instance root, already holding the kit checkout at NEW/kit
#
# Copies project state from OLD to NEW, then runs the two-root bootstrap:
#   - files Git ignores or does not track in OLD (charter, profiles, roster,
#     wrappers, messages, project ADRs, project scripts), minus environment junk;
#   - files OLD added relative to the kit baseline, committed or not;
#   - ledgers and role files that differ from the baseline;
#   - role files OLD's roster or a wrapper names and the new kit no longer ships.
# An OLD without a roster gets one that lists its role files, each status an open question.
# Any other kit file that differs from the baseline is NOT copied (it would
# shadow the kit). Its diff is saved under NEW/migration-review/ and listed as an
# open item in NEW/kit-upgrade-review.md for the PM to port by hand. The same
# holds for a project file at a path the new kit also ships.
#
# The baseline is the kit commit the deployment was made from. It defaults to
# OLD's HEAD when that commit is in the history of NEW/kit. A checkout whose
# HEAD is not a kit commit must name the baseline with --baseline: project state
# committed locally (pushed anywhere or not) is otherwise invisible.
# OLD and NEW/kit are never written. Existing files in NEW are never overwritten.
#
# Verdicts (last line): MIGRATION-FAILED (exit 1) | DRY-RUN | MIGRATED.

set -uo pipefail

COPIED=0
LISTS=""
ROSTER_TMP=""
# One system call that refuses a name that is taken, whatever holds it. link, ln and mv look first and can then write into a directory that has just appeared.
publish() { node -e 'try { require("node:fs").linkSync(process.argv[1], process.argv[2]) } catch (error) { console.error(error.message); process.exit(1) }' "$1" "$2"; }
# The temporary file stays until the bootstrap is done: the published roster is a link to it, so a run that stops takes back only its own.
take_back() {
  local roster="$NEW/agents/roster.md" aside="$ROSTER_TMP.aside"
  # Judged under a name nobody else writes to: between a comparison and a removal in place, the file can become someone else's.
  if [ -n "$ROSTER_TMP" ] && [ "$ROSTER_TMP" -ef "$roster" ] && mv "$roster" "$aside"; then
    if [ ! -L "$aside" ] && [ "$ROSTER_TMP" -ef "$aside" ] && cmp -s "$LISTS/roster" "$aside"; then rm -f "$aside"
    elif [ -f "$aside" ] && [ ! -L "$aside" ] && publish "$aside" "$roster"; then rm -f "$aside"
    else echo "FAIL - seed: agents/roster.md was changed by someone else during this run and could not be put back; that content is in ${aside#"$NEW"/}"; fi
  fi
  [ -z "$ROSTER_TMP" ] || rm -f "$ROSTER_TMP" 2>/dev/null
  [ -z "$LISTS" ] || rm -rf "$LISTS"
  ROSTER_TMP=""; LISTS=""
}
failmig() { take_back; echo "FAIL - $1$([ "$COPIED" = 0 ] || echo "; NEW holds a partial copy and a rerun into it is refused, so start again in a fresh instance root")"; echo "RESULT: MIGRATION-FAILED"; exit 1; }

DRY=0
PROJECT_NAME=""
BASELINE=""
OLD=""
NEW=""
while [ $# -gt 0 ]; do
  case "$1" in
    --dry-run) DRY=1; shift ;;
    --project-name)
      [ $# -ge 2 ] || failmig "args: --project-name requires a value"
      PROJECT_NAME="$2"; shift 2 ;;
    --baseline)
      [ $# -ge 2 ] || failmig "args: --baseline requires a commit"
      BASELINE="$2"; shift 2 ;;
    -*) failmig "args: unknown flag '$1'" ;;
    *) if [ -z "$OLD" ]; then OLD="$1"; elif [ -z "$NEW" ]; then NEW="$1"; else failmig "args: unexpected '$1'"; fi; shift ;;
  esac
done
{ [ -n "$OLD" ] && [ -n "$NEW" ]; } || failmig "args: usage: migrate-to-instance.sh [--dry-run] [--project-name NAME] [--baseline COMMIT] OLD NEW"
{ [ -d "$OLD" ] && [ -d "$NEW" ]; } || failmig "root: OLD and NEW must be existing directories"
OLD="$(cd "$OLD" && pwd -P)"
NEW="$(cd "$NEW" && pwd -P)"
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"

[ "$OLD" != "$NEW" ] || failmig "root: OLD and NEW are the same directory"
[ -f "$NEW/kit/charter.template.md" ] || failmig "root: NEW/kit is not a kit checkout — add the kit at $NEW/kit first"
[ "$OLD" != "$NEW/kit" ] || failmig "root: OLD is the new instance's kit"
{ [ -f "$OLD/charter.md" ] && [ -f "$OLD/charter.template.md" ]; } \
  || failmig "root: OLD is not a single-root deployment (charter.md and charter.template.md expected)"
[ "$(git -C "$OLD" rev-parse --show-toplevel 2>/dev/null)" = "$OLD" ] || failmig "root: OLD is not the top of a Git checkout"
{ [ ! -e "$NEW/charter.md" ] && [ ! -e "$NEW/kit.lock" ]; } || failmig "root: NEW already holds an instance (charter.md or kit.lock present); after a failed run, start again in a fresh instance root"
for roster in "$OLD/agents/roster.md" "$NEW/agents/roster.md"; do
  [ -f "$roster" ] || { [ ! -e "$roster" ] && [ ! -L "$roster" ]; } || failmig "roster: $roster is not a regular file; move it away and rerun"
done

# A kit commit is one the new instance's kit/ history contains. A remote of OLD
# proves nothing: a deployment snapshot may have been pushed to a backup or fork.
KIT_IS_GIT=0
git -C "$NEW/kit" rev-parse --git-dir >/dev/null 2>&1 && KIT_IS_GIT=1
in_kit() {
  git -C "$NEW/kit" cat-file -e "$1^{commit}" 2>/dev/null || return 1
  [ -n "$(git -C "$NEW/kit" for-each-ref --count=1 --contains "$1" 2>/dev/null)" ] \
    || git -C "$NEW/kit" merge-base --is-ancestor "$1" HEAD 2>/dev/null
}
HEAD_SHA=$(git -C "$OLD" rev-parse HEAD 2>/dev/null) || failmig "baseline: OLD has no HEAD commit"
if [ -n "$BASELINE" ]; then
  BASE=$(git -C "$OLD" rev-parse --verify -q "$BASELINE^{commit}") || failmig "baseline: '$BASELINE' is not a commit in OLD"
  git -C "$OLD" merge-base --is-ancestor "$BASE" HEAD || failmig "baseline: $BASE is not an ancestor of OLD's HEAD"
  git -C "$OLD" cat-file -e "$BASE:charter.template.md" 2>/dev/null || failmig "baseline: $BASE is not a kit commit (no charter.template.md)"
  if [ "$KIT_IS_GIT" = 1 ]; then
    in_kit "$BASE" || failmig "baseline: $BASE is not in the history of NEW/kit, so it is not a kit commit (fetch all kit branches in NEW/kit if the deployment came from an unmerged kit branch)"
  else
    echo "WARN - baseline: NEW/kit is not a Git checkout; $BASE could not be verified as a kit commit"
  fi
elif [ "$KIT_IS_GIT" = 1 ] && in_kit "$HEAD_SHA"; then
  BASE="$HEAD_SHA"
else
  LOCAL_COUNT=0
  CANDIDATE=none
  if [ "$KIT_IS_GIT" = 1 ]; then
    while IFS= read -r c; do
      [ -n "$c" ] || continue
      if in_kit "$c"; then CANDIDATE="$c"; break; fi
      LOCAL_COUNT=$((LOCAL_COUNT+1))
    done <<EOF_ANCESTORS
$(git -C "$OLD" rev-list --first-parent --max-count=500 HEAD)
EOF_ANCESTORS
  fi
  failmig "baseline: OLD's HEAD is not a kit commit ($LOCAL_COUNT local commit(s) ahead of the kit history in NEW/kit), so committed project state could be missed — check the kit commit the deployment was made from and pass --baseline <kit commit> (candidate: $CANDIDATE)"
fi

junk() { # environment and runtime artifacts that are rebuilt, not migrated
  case "$1" in
    .DS_Store|*/.DS_Store|.venv/*|node_modules/*|__pycache__/*|*/__pycache__/*|.playwright-mcp/*|heartbeats/*|.team-loop/*|*.pyc|*.log|*.tmp|*render-tmp.*|.bootstrap-lock/*|.reconcile-lock/*|.lifecycle.lock/*) return 0 ;;
  esac
  return 1
}
is_ledger() { case "$1" in agents/lifecycle.md|agents/lessons.md|memory/pm.md|pm-decisions.md) return 0 ;; esac; return 1; }
is_role() {
  case "$1" in agents/pm.md|agents/*/*) return 1 ;; agents/*.md) ;; *) return 1 ;; esac
  grep -qiE '^##[[:space:]]+base agent' "$OLD/$1" 2>/dev/null
}

COPY=""
PORT=""
PORT_FILES=""
# COPY, PORT and PORT_FILES hold one path per line.
no_newline() {
  case "$1" in *$'\n'*) failmig "path: $(printf '%q' "$1") contains a newline and cannot be migrated; rename it in OLD and rerun" ;; esac
}
# A project file: copied, unless the new kit ships the same path (it would shadow it).
project_file() {
  junk "$1" && return 0
  no_newline "$1"
  if [ -e "$NEW/kit/$1" ] && ! is_ledger "$1" && ! is_role "$1"; then
    PORT_FILES="$PORT_FILES$1
"
  else
    COPY="$COPY$1
"
  fi
}
# Each list goes to a file first: read from a pipe, a failed listing would pass for an empty one.
LISTS=$(mktemp -d) || failmig "list: no temporary directory for the file lists"
trap take_back EXIT
{ git -C "$OLD" ls-files -z --others > "$LISTS/others" && git -C "$OLD" diff --name-status -z --no-renames "$BASE" > "$LISTS/changed"; } \
  || failmig "list: Git could not list the files of OLD; repair the checkout and rerun"
# Untracked and ignored files (directories expanded); -z gives literal paths, unquoted.
while IFS= read -r -d '' f; do
  [ -n "$f" ] || continue
  project_file "$f"
done < "$LISTS/others"
# Everything that differs from the kit baseline: local commits, index and work tree.
while IFS= read -r -d '' status && IFS= read -r -d '' f; do
  [ -n "$f" ] || continue
  no_newline "$f"
  [ -f "$OLD/$f" ] || { echo "WARN - $f: kit file deleted in OLD; not migrated"; continue; }
  if [ "$status" = "A" ]; then
    project_file "$f"
  elif is_ledger "$f" || is_role "$f"; then
    COPY="$COPY$f
"
  else
    PORT="$PORT$f
"
  fi
done < "$LISTS/changed"
for f in "$OLD"/agents/*.md; do
  f="agents/${f##*/}"
  case "$f" in *.template.md) continue ;; esac
  no_newline "$f"
  case "
$COPY" in *"
$f
"*) continue ;; esac
  is_role "$f" && [ ! -e "$NEW/kit/$f" ] || continue
  grep -rqF -- "$f" "$OLD/agents/roster.md" "$OLD/.claude/agents" 2>/dev/null || continue
  COPY="$COPY$f
"
done

while IFS= read -r f; do
  [ -n "$f" ] || continue
  if [ -e "$NEW/$f" ]; then echo "SKIP - $f: already present in NEW (never overwritten)"; continue; fi
  if [ "$DRY" = 1 ]; then echo "PLAN - copy $f"; continue; fi
  mkdir -p "$(dirname "$NEW/$f")" || failmig "mkdir: directory for $f failed"
  cp -p "$OLD/$f" "$NEW/$f" || failmig "copy: $f failed"
  COPIED=$((COPIED+1))
done <<EOF_COPY
$COPY
EOF_COPY

review_item() {
  if [ ! -f "$NEW/kit-upgrade-review.md" ]; then
    printf '# Kit upgrade review\n\nPort or decline each item, then tick it and add a short note. Open items fail validate-team.sh.\n\n' > "$NEW/kit-upgrade-review.md" \
      || failmig "write: kit-upgrade-review.md failed"
  fi
  printf -- '- [ ] %s\n' "$1" >> "$NEW/kit-upgrade-review.md" || failmig "write: kit-upgrade-review.md failed"
}

PORTS=0
while IFS= read -r f; do
  [ -n "$f" ] || continue
  PORTS=$((PORTS+1))
  echo "PORT - $f: local edits to a kit file; port by hand into the instance (diff: migration-review/$f.diff)"
  [ "$DRY" = 1 ] && continue
  mkdir -p "$(dirname "$NEW/migration-review/$f")" || failmig "mkdir: migration-review failed"
  git -C "$OLD" --literal-pathspecs diff "$BASE" -- "$f" > "$NEW/migration-review/$f.diff" || failmig "diff: $f failed"
  review_item "$f <- local edits to a kit file (migration-review/$f.diff)"
done <<EOF_PORT
$PORT
EOF_PORT

while IFS= read -r f; do
  [ -n "$f" ] || continue
  PORTS=$((PORTS+1))
  echo "PORT - $f: project file at a path the new kit also ships; port by hand (copy: migration-review/$f)"
  [ "$DRY" = 1 ] && continue
  mkdir -p "$(dirname "$NEW/migration-review/$f")" || failmig "mkdir: migration-review failed"
  cp -p "$OLD/$f" "$NEW/migration-review/$f" || failmig "copy: $f failed"
  review_item "$f <- project file at a path the kit also ships (migration-review/$f)"
done <<EOF_PORT_FILES
$PORT_FILES
EOF_PORT_FILES

if [ "$DRY" = 1 ]; then
  echo "RESULT: DRY-RUN — baseline $BASE; $PORTS item(s) to port by hand; nothing written."
  exit 0
fi

# The team is moved as it is, and its owner switches it afterwards. Without a roster in place bootstrap would set up a new team.
if [ ! -f "$NEW/agents/roster.md" ]; then
  mkdir -p "$NEW/agents" || failmig "mkdir: directory for agents/roster.md failed"
  ROSTER_TMP=$(mktemp "$NEW/agents/roster.md.render-tmp.XXXXXX") || failmig "seed: temporary file beside agents/roster.md failed"
  ROWS=""
  for f in "$NEW"/agents/*.md; do
    role="${f##*/}"; role="${role%.md}"
    [ "$role" != pm ] && grep -qiE '^##[[:space:]]+base agent' "$f" 2>/dev/null || continue
    ROWS="$ROWS| $role | agents/$role.md | — | owner-selected | owner-selected | {{STATUS | ask:first_start}} |
"
  done
  printf '# Roster\n\nThe old deployment had no roster. migrate-to-instance.sh wrote this one from the role files it moved.\n\n| Role id | Role file | Wrapper file | Model | Reasoning | Status |\n|---|---|---|---|---|---|\n| pm | agents/pm.md | main session | inherits main session | owner-selected | active |\n%s' "$ROWS" > "$LISTS/roster" && cp "$LISTS/roster" "$ROSTER_TMP" \
    || failmig "seed: write of agents/roster.md failed"
  # mktemp makes a private file; this gives it the mode the umask gives any new file.
  chmod "=rw" "$ROSTER_TMP" || failmig "seed: mode of agents/roster.md failed"
  publish "$ROSTER_TMP" "$NEW/agents/roster.md" || failmig "seed: agents/roster.md could not be put in place; one that is there now is not this run's and was left as it is"
  echo "DONE - agents/roster.md: written from the role files; the old deployment had no roster"
fi
if [ -n "$PROJECT_NAME" ]; then
  BOUT=$(bash "$SCRIPT_DIR/bootstrap-team.sh" --project-name "$PROJECT_NAME" "$NEW" 2>&1) || { printf '%s\n' "$BOUT" | tail -3; failmig "bootstrap: two-root bootstrap failed"; }
else
  BOUT=$(bash "$SCRIPT_DIR/bootstrap-team.sh" "$NEW" 2>&1) || { printf '%s\n' "$BOUT" | tail -3; failmig "bootstrap: two-root bootstrap failed"; }
fi
rm -f "$ROSTER_TMP"
printf '%s\n' "$BOUT" | grep -E '^(DONE|WARN|TODO) ' || true
printf '%s\n' "$BOUT" | tail -1
echo "RESULT: MIGRATED — $COPIED file(s) copied, $PORTS item(s) to port by hand (baseline $BASE); OLD untouched. Next: port the listed edits, then kit/scripts/validate-team.sh --mode deployment $NEW"
