#!/bin/bash
# pin-kit.sh — record a kit upgrade in a two-root instance
# (decisions/0009-kit-instance-separation.md).
#
# Usage: kit/scripts/pin-kit.sh [--dry-run] [ROOT]   (default ROOT: .)
#
# Run AFTER moving kit/ to the reviewed commit (git -C kit pull --ff-only, or a
# submodule update). It rewrites kit.lock, re-copies the engine, and goes through
# the seeds that changed since the old pin whose instantiated twins exist in the
# instance. A twin that is byte for byte the seed of the old pin is replaced with
# the seed of the new one (UPDATED); every other twin is ported by hand (REVIEW).
# Each REVIEW seed is appended to kit-upgrade-review.md as an open '- [ ]' item;
# validate-team.sh fails the deployment until every item is ticked ('- [x]',
# ported or declined with a note), so a missed port cannot stay silent.
#
# Write order: review items, then the engine copy, then the read scope
# (scope-kit-reads.mjs), the locks in .gitignore (ignore-locks.mjs) and the owner-todo, command-exit and large-output hooks of a Router/Worker
# team (install-team-hooks.mjs), its external-reviewer setting (install-external-setting.mjs) and its code reviewer
# (install-code-reviewer.mjs; a refusal of that one is printed and does not stop the pin), then the unedited copies, then kit.lock. kit.lock is
# the commit point, so a run that fails part-way leaves the old pin and a retry
# repeats the remaining steps; items already recorded (open or ticked) are not
# appended again.
#
# Verdicts (last line): PIN-FAILED (exit 1) | DRY-RUN | KIT-PIN-UNCHANGED | KIT-PINNED.

set -uo pipefail

failpin() { echo "FAIL - $1"; echo "RESULT: PIN-FAILED"; exit 1; }

DRY=0
ROOT="."
while [ $# -gt 0 ]; do
  case "$1" in
    --dry-run) DRY=1; shift ;;
    -*) failpin "args: unknown flag '$1'" ;;
    *) ROOT="$1"; shift ;;
  esac
done

KIT="$ROOT/kit"
ENGINE=".claude/workflows/run-n-rounds.js"
{ [ -f "$ROOT/kit.lock" ] && [ -d "$KIT" ]; } || failpin "root: '$ROOT' is not a two-root instance (kit.lock and kit/ required)"
[ "$(sed -n 1p "$ROOT/kit.lock")" = "instance_schema=1" ] || failpin "lock: kit.lock is malformed or uses an unsupported instance schema"
OLD=$(sed -n 2p "$ROOT/kit.lock" | LC_ALL=C grep -E '^kit_commit=([0-9a-f]{40}|unversioned)$' | cut -d= -f2)
[ -n "$OLD" ] || failpin "lock: kit.lock has no valid kit_commit line"

KIT_REAL="$(cd "$KIT" && pwd -P)"
KIT_TOP=$(git -C "$KIT" rev-parse --show-toplevel 2>/dev/null) || KIT_TOP=""
{ [ -n "$KIT_TOP" ] && [ "$(cd "$KIT_TOP" && pwd -P)" = "$KIT_REAL" ]; } \
  || failpin "kit: kit/ is not a Git checkout — a version cannot be pinned"
NEW=$(git -C "$KIT" rev-parse HEAD 2>/dev/null) || failpin "kit: cannot read kit/ HEAD"

DIRTY=$(git -C "$KIT" status --porcelain | cut -c4- | head -5 | tr '\n' ' ')
[ -z "$DIRTY" ] || failpin "kit: kit/ has local changes; the kit is read-only for deployments: $DIRTY"
[ -f "$KIT/$ENGINE" ] || failpin "kit: kit/$ENGINE missing — broken kit checkout"

# Kit tests and CI stay out of the team's searches and reads. An instance
# deployed before that gets them here, also when its pin is unchanged.
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
scope_reads() {
  # A Router/Worker team that went live before the switch registered the owner-todo, command-exit or large-output hook gets it here too.
  if [ "$DRY" = 1 ]; then
    node "$SCRIPT_DIR/scope-kit-reads.mjs" --check "$ROOT" >/dev/null 2>&1 \
      || echo "PLAN - .ignore, .claude/settings.json: would keep kit tests and CI out of searches and reads"
    SOUT=$(node "$SCRIPT_DIR/install-team-hooks.mjs" --check "$ROOT" 2>&1) || case "$SOUT" in
      MISSING*) echo "PLAN - .claude/settings.json: would register ${SOUT#MISSING - .claude/settings.json: }" ;;
      *) printf '%s\n' "$SOUT" ;;
    esac
    SOUT=$(node "$SCRIPT_DIR/ignore-locks.mjs" --check "$ROOT" 2>&1) || echo "PLAN - .gitignore: would add ${SOUT#MISSING - .gitignore: }"
    node "$SCRIPT_DIR/install-external-setting.mjs" --check "$ROOT"
    node "$SCRIPT_DIR/install-code-reviewer.mjs" --check "$ROOT" || true
    return 0
  fi
  SOUT=$(node "$SCRIPT_DIR/scope-kit-reads.mjs" "$ROOT" 2>&1) \
    || { printf '%s\n' "$SOUT"; failpin "scope: kit development material could not be kept out of reads; the pin is unchanged"; }
  printf '%s\n' "$SOUT"
  node "$SCRIPT_DIR/ignore-locks.mjs" "$ROOT" || echo "WARN - .gitignore: the kit's locks could not be added; the pin goes on"
  SOUT=$(node "$SCRIPT_DIR/install-team-hooks.mjs" "$ROOT" 2>&1) \
    || { printf '%s\n' "$SOUT"; failpin "hook: the team's hooks could not be registered; the pin is unchanged"; }
  printf '%s\n' "$SOUT"
  SOUT=$(node "$SCRIPT_DIR/install-external-setting.mjs" "$ROOT" 2>&1) \
    || { printf '%s\n' "$SOUT"; failpin "write: profiles/external-reviewer.json failed; the pin is unchanged"; }
  printf '%s\n' "$SOUT"
  node "$SCRIPT_DIR/install-code-reviewer.mjs" "$ROOT" \
    || echo "WARN - code reviewer: not installed; the pin goes on. Fix what the line above names, then run: node kit/scripts/install-code-reviewer.mjs $ROOT"
}

if [ "$OLD" = "$NEW" ] && cmp -s "$ROOT/$ENGINE" "$KIT/$ENGINE"; then
  scope_reads
  echo "RESULT: KIT-PIN-UNCHANGED — kit.lock already records $NEW"
  exit 0
fi

# The engine copy is replaced, so a local edit to it would be lost silently.
if [ -f "$ROOT/$ENGINE" ] && ! cmp -s "$ROOT/$ENGINE" "$KIT/$ENGINE"; then
  if [ "$OLD" = "unversioned" ] \
     || ! git -C "$KIT" show "$OLD:$ENGINE" 2>/dev/null | cmp -s - "$ROOT/$ENGINE"; then
    failpin "engine: the instance engine copy was edited or does not match the pinned kit; restore it from the old pin before upgrading"
  fi
fi

# What a PM session reads at its start grows with the kit too: by how much the kit's files of that set, as
# measure-context.sh lists and counts them, differ between the pins. The set is the new kit's.
wake_set_change() {
  local was=0 now=0 files="" bytes path old diff word=grows
  while read -r bytes path; do
    [ -n "$path" ] || continue
    old=$(git -C "$KIT" cat-file -s "$OLD:$path" 2>/dev/null) || old=0
    was=$((was + old / 4)); now=$((now + bytes / 4)); diff=$((bytes / 4 - old / 4))
    [ "$diff" -eq 0 ] || files="$files, $path $(printf '%+d' "$diff")"
  done <<EOF_SET
$(bash "$SCRIPT_DIR/measure-context.sh" "$ROOT" 2>/dev/null | sed -n '/^== PM wake set ==$/,/^  TOTAL /s/^ *\([0-9][0-9]*\) bytes ~ *[0-9]* tok  kit\/\(.*\)$/\1 \2/p')
EOF_SET
  diff=$((now - was))
  [ -n "$files" ] || return 0
  if [ "$diff" -eq 0 ]; then echo "NOTE - PM wake set: the kit's part of what a PM session reads at its start changes and stays at ~$now tokens (${files#, })"; return 0; fi
  [ "$diff" -gt 0 ] || word=shrinks
  echo "NOTE - PM wake set: the kit's part of what a PM session reads at its start $word by ~${diff#-} tokens, from ~$was to ~$now (${files#, }). For the whole set against its budget, run: kit/scripts/measure-context.sh $ROOT"
}

present() { [ -e "$1" ] || [ -L "$1" ]; }
ITEMS=""
review_item() {
  present "$ROOT/$1" || [ -n "${3:-}" ] || return 0
  echo "REVIEW - $1: kit/$2 changed since the old pin; port what applies by hand (git -C kit diff $OLD $NEW -- $2)"
  ITEMS="$ITEMS$1 <- kit/$2 ($(printf '%.7s' "$OLD")..$(printf '%.7s' "$NEW"))
"
}
UPDATES=""
# Only a regular file is read: a named pipe would block the pin.
same_as_seed() { [ -f "$ROOT/$2" ] && git -C "$KIT" cat-file blob "$1:$3" 2>/dev/null | cmp -s - "$ROOT/$2"; }
# Left the kit with specialist mode: no new version exists to port, and a team's own copy or roster stays.
retired() {
  case "$1" in
    agents/backend.md|agents/frontend.md|agents/ux.md|agents/qa.md|agents/data.md|agents/roster.template.md) [ ! -e "$KIT/$1" ] ;;
    *) return 1 ;;
  esac
}
# The status is the first word of a table row's last cell, as validate-team.sh reads it.
active_row() {
  grep -F -- "$1" "$ROOT/agents/roster.md" 2>/dev/null | awk -F'|' '/^\|/ {
    for (i = NF; i >= 2; i--) if ($i ~ /[^[:space:]]/) {
      gsub(/`/, "", $i); sub(/^[[:space:]]+/, "", $i)
      split($i, a, /[[:space:]]/); if (a[1] == "active") found = 1; break
    }
  } END { exit !found }'
}
# A retired role file the team never copied, and still uses: the validator then finds it nowhere.
lost_role() {
  retired "$1" || return 0
  active_row "$1" || grep -rqF -- "$1" "$ROOT/.claude/agents" 2>/dev/null || return 0
  echo "WARN - $1: the team's roster or a wrapper names this role file, which has left the kit, and the team has no copy; bring it back from the old pin: git -C kit show $OLD:$1 > $1"
}
copied_item() {
  local filled=0 aside left="" folder
  # A run that was stopped can leave the team's content set aside and nothing at the path.
  for aside in "$ROOT/$1".pin-old.*; do
    present "$aside" || continue
    left="${aside#"$ROOT"/}"
    echo "NOTE - $1: a run that was stopped left the team's content in $left; compare the two, keep what is right in $1 and remove $left"
  done
  if [ -n "$left" ]; then review_item "$1" "$2" "$left"; return 0; fi
  # A folder that cannot be read hides the copy, and a hidden copy would pass for a file the team does not have.
  folder=$(dirname "$ROOT/$1")
  if [ -d "$folder" ] && ! { [ -r "$folder" ] && [ -x "$folder" ]; }; then failpin "${folder#"$ROOT"/} cannot be read, so the team's copy $1 cannot be compared; make it readable and run the pin again. kit.lock is unchanged"; fi
  present "$ROOT/$1" || { lost_role "$1"; return 0; }
  if retired "$2"; then return 0; fi
  # Install fills these two placeholders, so the seed alone is not what it would write. Only status 1 says there is none.
  git -C "$KIT" grep -qE '\{\{(PROJECT_NAME|PRODUCT_REPO_PATH)' "$NEW" -- "$2" || filled=$?
  if [ "$filled" -eq 1 ]; then
    if same_as_seed "$NEW" "$1" "$2"; then return 0; fi
    if [ ! -L "$ROOT/$1" ] && [ -w "$ROOT/$1" ] && git -C "$KIT" cat-file -e "$NEW:$2" 2>/dev/null && same_as_seed "$OLD" "$1" "$2"; then
      [ "$DRY" = 0 ] || echo "WOULD UPDATE - $1: an unedited copy of kit/$2, which changed since the old pin"
      UPDATES="$UPDATES$1	$2
"
      return 0
    fi
  fi
  review_item "$1" "$2"
}
if [ "$OLD" != "unversioned" ] && git -C "$KIT" cat-file -e "$OLD^{commit}" 2>/dev/null; then
  while IFS= read -r seed; do
    [ -n "$seed" ] || continue
    case "$seed" in
      agents/_seeds/INLINE_BASE_AGENT_MODE.template.md) copied_item ".claude/agents/INLINE_BASE_AGENT_MODE.md" "$seed" ;;
      CLAUDE.instance.template.md) review_item "CLAUDE.md" "$seed" ;;
      # A Router/Worker team holds its own copy of the batch review protocol.
      config/router-worker/review-protocol.md) copied_item "agents/router-worker-review.md" "$seed" ;;
      *.template.md) copied_item "${seed%.template.md}.md" "$seed" ;;
      *.template.json) copied_item "${seed%.template.json}.json" "$seed" ;;
      agents/*.md) copied_item "$seed" "$seed" ;;
    esac
  done <<EOF_SEEDS
$(git -C "$KIT" diff --name-only --no-renames "$OLD" "$NEW")
EOF_SEEDS
  wake_set_change
else
  echo "WARN - review: old pin '$OLD' is not available in kit/; changed seeds cannot be listed"
fi
[ -f "$ROOT/agents/pm.local.md" ] || [ ! -f "$KIT/agents/pm.local.template.md" ] \
  || echo "NOTE - agents/pm.local.md: missing; copy kit/agents/pm.local.template.md there to hold this team's band rows and PM rules"

REVIEW_FILE="$ROOT/kit-upgrade-review.md"
recorded() { grep -qF -e "- [ ] $1" -e "- [x] $1" "$REVIEW_FILE" 2>/dev/null; }
# The open entries once this pin's items are recorded, so a dry run and the pin give one number.
count_line() {
  local open item
  open=$(grep -c '^- \[ \] ' "$REVIEW_FILE" 2>/dev/null) || open=0
  while IFS= read -r item; do
    [ -z "$item" ] || recorded "$item" || open=$((open + 1))
  done <<EOF_COUNT
$ITEMS
EOF_COUNT
  echo "NOTE - team files with a changed seed: $1, $open to review in kit-upgrade-review.md, earlier open entries included"
}

if [ "$DRY" = 1 ]; then
  scope_reads
  count_line "$(printf '%s' "$UPDATES" | grep -c .) would be updated"
  echo "RESULT: DRY-RUN — would pin $OLD -> $NEW and re-copy $ENGINE; nothing written."
  exit 0
fi

PIN_LOCK="$ROOT/.pin-lock"
mkdir "$PIN_LOCK" 2>/dev/null || failpin "lock: $PIN_LOCK exists — another pin-kit run is active (remove the directory if that run died)"
TMP=""
trap '[ -z "$TMP" ] || rm -f "$TMP" 2>/dev/null; rmdir "$PIN_LOCK" 2>/dev/null' EXIT

if [ -n "$ITEMS" ]; then
  if [ ! -e "$REVIEW_FILE" ]; then
    printf '# Kit upgrade review\n\nPort or decline each item, then tick it and add a short note. Open items fail validate-team.sh.\n\n' > "$REVIEW_FILE" \
      || failpin "write: kit-upgrade-review.md failed"
  fi
  { [ -f "$REVIEW_FILE" ] && [ -r "$REVIEW_FILE" ] && [ -w "$REVIEW_FILE" ]; } \
    || failpin "write: kit-upgrade-review.md is not a writable file; the pin is unchanged"
  while IFS= read -r item; do
    [ -n "$item" ] || continue
    if recorded "$item"; then continue; fi
    printf -- '- [ ] %s\n' "$item" >> "$REVIEW_FILE" || failpin "write: kit-upgrade-review.md failed; the pin is unchanged"
  done <<EOF_ITEMS
$ITEMS
EOF_ITEMS
  echo "DONE - kit-upgrade-review.md: review items recorded"
fi
mkdir -p "$ROOT/.claude/workflows" || failpin "mkdir: .claude/workflows failed"
TMP="$ROOT/$ENGINE.pin-tmp.$$"
if ! { cp "$KIT/$ENGINE" "$TMP" && mv "$TMP" "$ROOT/$ENGINE"; }; then rm -f "$TMP"; failpin "copy: $ENGINE failed; the pin is unchanged"; fi
scope_reads
UPDATED=0
stop_update() {
  failpin "update: $file $1; $UPDATED file(s) already updated to the new kit, kit.lock is unchanged. Run the pin again: $2"
}
# One system call on the destination, which refuses what is there. link, ln and mv look first and can then write into a directory that has just appeared.
# rename replaces an empty directory, which loses nothing.
place() {
  node -e '
    const fs = require("node:fs"), [from, to] = process.argv.slice(1)
    try {
      const kind = fs.lstatSync(from)
      if (kind.isSymbolicLink()) fs.symlinkSync(fs.readlinkSync(from, "buffer"), to)
      else if (kind.isDirectory()) fs.renameSync(from, to)
      else fs.linkSync(from, to)
    } catch (error) { console.error(error.message); process.exit(1) }' "$1" "$2"
}
while IFS='	' read -r file seed; do
  [ -n "$file" ] || continue
  ASIDE="$file.pin-old.$$"
  # cp -p carries the file's mode over to the new content.
  if ! { TMP=$(mktemp "$ROOT/$file.pin-tmp.XXXXXX") && [ -f "$ROOT/$file" ] && cp -p "$ROOT/$file" "$TMP" \
         && git -C "$KIT" cat-file blob "$NEW:$seed" > "$TMP" && mv "$ROOT/$file" "$ROOT/$ASIDE"; }; then
    stop_update "could not be written and is as the team left it" "it goes on from here"
  fi
  # Compared under a name nobody writes to.
  WHY="was edited during this run"; INSTALLED=0
  if [ ! -L "$ROOT/$ASIDE" ] && same_as_seed "$OLD" "$ASIDE" "$seed"; then
    if place "$TMP" "$ROOT/$file"; then INSTALLED=1
    else present "$ROOT/$file" || WHY="could not be written"; fi
  fi
  if [ "$INSTALLED" = 1 ]; then
    same_as_seed "$NEW" "$file" "$seed" \
      || stop_update "does not hold the new version that was just put there; the team's earlier content is in $ASIDE" "it lists the file as REVIEW"
    rm -f "$TMP" "$ROOT/$ASIDE" || stop_update "holds the new version; the team's earlier content is in $ASIDE and could not be removed" "it lists the file as REVIEW"
  elif ! present "$ROOT/$ASIDE"; then
    stop_update "could not be updated; the team's content was set aside in $ASIDE, which can no longer be reached" "once its directory can be read, it lists the file as REVIEW"
  elif place "$ROOT/$ASIDE" "$ROOT/$file" && rm -f "$ROOT/$ASIDE"; then
    stop_update "$WHY; the team's content is in $file" "a file that was edited is listed as REVIEW"
  else
    stop_update "$WHY; the team's earlier content is in $ASIDE" "it lists the file as REVIEW"
  fi
  UPDATED=$((UPDATED + 1))
  echo "UPDATED - $file: was an unedited copy of kit/$seed; now the new version"
done <<EOF_UPDATES
$UPDATES
EOF_UPDATES
TMP="$ROOT/kit.lock.pin-tmp.$$"
if ! { printf 'instance_schema=1\nkit_commit=%s\n' "$NEW" > "$TMP" && mv "$TMP" "$ROOT/kit.lock"; }; then
  rm -f "$TMP"; failpin "write: kit.lock failed"
fi
echo "NOTE - a dashboard that is running (dashboard.mjs --watch) still runs the old kit: restart its command"
count_line "$UPDATED updated"
echo "RESULT: KIT-PINNED — $OLD -> $NEW; run kit/scripts/validate-team.sh --mode deployment $ROOT"
