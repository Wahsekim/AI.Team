#!/bin/bash
# validate-team.sh — mechanical integrity checker for an AI.Team kit or deployment.
#
# Usage: scripts/validate-team.sh [--mode kit|deployment] [DEPLOYMENT_ROOT]   (default: auto-detect, .)
#
# Bash + grep/awk/sed/stat; checks 8-14 also run node. Exit 0 = no FAIL, exit 1 = FAIL(s).
# One "PASS|FAIL|WARN|SKIP - <check>: <detail>" line per check. WARN/SKIP never fail.
#
# Modes:
#  - kit         -> validate a fresh kit (templates only); inapplicable checks SKIP.
#  - deployment  -> validate a deployed instance: the mandatory-artifact matrix must
#                   be complete; a missing artifact is a FAIL, never a silent skip.
#  - (no --mode) -> auto-detect: charter.md present = deployment, else kit. Auto-detect
#                   CANNOT catch a deployment that lost its charter — bootstrap Done
#                   checklists and CI must call --mode deployment explicitly.
#
# Verdicts (last line): KIT-VALID | DEPLOYMENT-STRUCTURALLY-COMPLETE | DEPLOYMENT-INCOMPLETE.
# Exit 0 means "no FAIL in the checked mode", NOT "healthy for every purpose".
#
# This script is the mechanical control for failure classes FC-8 (counter drift)
# and parts of FC-9 (staleness) plus single-source/instantiation drift —
# see docs/failure-classes.md. Wired into: agents/pm.md wake step 0, bootstrap
# Done checklists, and the recommended Stop hook (docs/harness-assumptions.md).

MODE="auto"
if [ "$1" = "--mode" ]; then
  case "$2" in
    kit|deployment) MODE="$2"; shift 2 ;;
    *) echo "FAIL - args: --mode must be 'kit' or 'deployment' (got '${2:-}')"; exit 1 ;;
  esac
fi
ROOT="${1:-.}"
ROOT="${ROOT%"${ROOT##*[!/]}"}"; ROOT="${ROOT:-/}"   # the drift checks strip "$ROOT/" from grep's paths, which a trailing slash defeats
FAILURES=0
STALE_DAYS=14
# Exported GIT_* settings (GIT_DIR, GIT_INDEX_FILE, GIT_LITERAL_PATHSPECS) would redirect or reshape the git checks below;
# as in src/router-worker/lease.mjs, only a commit identity is kept.
for v in $(compgen -e | grep -E '^GIT_' | grep -vE '^GIT_(AUTHOR|COMMITTER)_'); do unset "$v"; done

say()  { printf '%s - %s: %s\n' "$1" "$2" "$3"; }
pass() { say "PASS" "$1" "$2"; }
warn() { say "WARN" "$1" "$2"; }
skip() { say "SKIP" "$1" "$2"; }
fail() { say "FAIL" "$1" "$2"; FAILURES=$((FAILURES+1)); }

if [ ! -d "$ROOT" ]; then
  echo "FAIL - root: '$ROOT' is not a directory"
  exit 1
fi

# Deployment-mode marker: explicit --mode wins; auto-detect falls back to charter presence.
case "$MODE" in
  deployment) DEPLOYED=1 ;;
  kit)        DEPLOYED=0 ;;
  *)          DEPLOYED=0; [ -f "$ROOT/charter.md" ] && DEPLOYED=1 ;;
esac
echo "MODE: $MODE (validating as $([ "$DEPLOYED" = 1 ] && echo deployment || echo kit))"

mtime_of() { # portable mtime (epoch seconds): GNU first — on Linux the BSD
  # form 'stat -f %m' SUCCEEDS but prints the mount point, not a timestamp.
  MT_OUT=$(stat -c %Y "$1" 2>/dev/null || stat -f %m "$1" 2>/dev/null)
  case "$MT_OUT" in ''|*[!0-9]*) return 1 ;; *) printf '%s\n' "$MT_OUT" ;; esac
}

inline_mode_ok() { # R5-06: the inline-mode file must be a REAL dispatch doc,
  # not a placeholder — at least one markdown heading and >= 200 bytes.
  # A '-s' test alone lets a one-byte 'x' pass as configuration.
  # R6-07(d): a heading plus padding is still hollow — require the key
  # sections the instantiated seed (agents/_seeds/INLINE_BASE_AGENT_MODE.template.md)
  # actually carries: the Base Agent requirement and the dispatch/assembly
  # guidance. Permissive on wording so a genuine bootstrap output passes.
  IM_FILE="$ROOT/.claude/agents/INLINE_BASE_AGENT_MODE.md"
  [ -f "$IM_FILE" ] || return 1
  grep -q '^#' "$IM_FILE" || return 1
  grep -qiE 'base agent' "$IM_FILE" || return 1
  grep -qiE 'dispatch|assembly' "$IM_FILE" || return 1
  IM_BYTES=$(wc -c < "$IM_FILE" | tr -d '[:space:]')
  [ "${IM_BYTES:-0}" -ge 200 ]
}

fm_clean_value() { # R6-06(c): normalize one frontmatter value from the strict
  # flat subset — strip an unquoted trailing ' #comment' plus trailing space.
  # R7-05(a): a value starting with a quote yields its QUOTED SCALAR (up to
  # the matching close quote, quotes kept) — 'description: "" # comment' must
  # clean to '""' (empty), never pass on the trailing comment text. A value
  # that IS a comment ('# ...') cleans to empty; otherwise everything from
  # the first ' #' is dropped.
  FMV="$1"
  case "$FMV" in
    \"*\"*) FMV=$(printf '%s' "$FMV" | sed -E 's/^("[^"]*").*$/\1/') ;;
    \'*\'*) FMV=$(printf '%s' "$FMV" | sed -E "s/^('[^']*').*\$/\1/") ;;
    \"*|\'*) ;;
    \#*) FMV="" ;;
    *) FMV=$(printf '%s' "$FMV" | sed -E 's/[[:space:]]#.*$//') ;;
  esac
  printf '%s\n' "$FMV" | sed -E 's/[[:space:]]+$//'
}

# --------------------- check -1: mandatory-artifact matrix (deployment mode only)
# Data-driven completeness gate: every artifact bootstrap is contractually required
# to produce. Missing OR EMPTY = FAIL — never a silent skip (a partial or hollow
# deployment must not validate green). browser-access.md is conditional (UI
# projects) and is enforced by the reference-integrity check below instead.
MANDATORY_ARTIFACTS="
CLAUDE.md
charter.md
profiles/project.md
profiles/stack.md
agents/roster.md
agents/_shared/verify-discipline.md
agents/lifecycle.md
agents/lessons.md
memory/pm.md
pm-decisions.md
"
if [ "$DEPLOYED" = 1 ]; then
  MISSING_ART=""
  EMPTY_ART=""
  for f in $MANDATORY_ARTIFACTS; do
    if [ ! -f "$ROOT/$f" ]; then MISSING_ART="$MISSING_ART $f"
    elif [ ! -s "$ROOT/$f" ]; then EMPTY_ART="$EMPTY_ART $f"
    fi
  done
  if [ -n "$MISSING_ART" ] || [ -n "$EMPTY_ART" ]; then
    DETAIL=""
    [ -n "$MISSING_ART" ] && DETAIL="missing:$MISSING_ART"
    [ -n "$EMPTY_ART" ] && DETAIL="$DETAIL empty:$EMPTY_ART"
    fail "mandatory-artifacts" "deployment has incomplete bootstrap-mandatory artifact(s): $DETAIL"
  else
    pass "mandatory-artifacts" "all bootstrap-mandatory artifacts present and non-empty"
  fi
  # Conditional artifact by reference-integrity: only OPERATIVE CONFIG surfaces
  # (roster table rows, wrappers, profiles) count as declaring the dependency —
  # kit prose that conditionally MENTIONS browser-access.md (e.g. agents/pm.md
  # "UI projects need...") must not fail a non-UI deployment (false-red fix).
  if [ ! -f "$ROOT/agents/_shared/browser-access.md" ]; then
    BA_REFS=""
    if [ -f "$ROOT/agents/roster.md" ] && \
       grep -E '^\|' "$ROOT/agents/roster.md" | grep -q 'browser-access\.md'; then
      BA_REFS="$BA_REFS agents/roster.md(row)"
    fi
    for f in profiles/project.md profiles/stack.md; do
      [ -f "$ROOT/$f" ] && grep -q 'agents/_shared/browser-access\.md' "$ROOT/$f" && BA_REFS="$BA_REFS $f"
    done
    if [ -d "$ROOT/.claude/agents" ]; then
      for w in "$ROOT"/.claude/agents/*.md; do
        [ -f "$w" ] || continue
        case "$w" in *.template.md|*/README.md) continue ;; esac
        grep -q 'browser-access\.md' "$w" && BA_REFS="$BA_REFS ${w#$ROOT/}"
      done
    fi
    if [ -n "$BA_REFS" ]; then
      fail "browser-access-ref" "operative config references agents/_shared/browser-access.md but it does not exist:$BA_REFS"
    else
      pass "browser-access-ref" "browser-access.md absent and not referenced by operative config (non-UI project)"
    fi
  else
    pass "browser-access-ref" "agents/_shared/browser-access.md present"
  fi
else
  skip "mandatory-artifacts" "kit mode — deployment artifact matrix not applicable"
fi

# --------------------- check -1b: kit/instance layout (deployment mode, ADR 0009)
# Two-root: ROOT is the project instance and ROOT/kit the read-only kit checkout.
# A kit update must be a fast-forward, so nothing under kit/ may be written and
# no kit file may be copied into the instance to be edited there.
TWO_ROOT=0
KIT="$ROOT/kit"
if [ -f "$ROOT/kit.lock" ] || [ -f "$KIT/charter.template.md" ]; then TWO_ROOT=1; fi
if [ "$DEPLOYED" = 0 ]; then
  skip "layout" "kit mode — instance layout applies to deployments only"
elif [ "$TWO_ROOT" = 0 ]; then
  warn "layout" "legacy single-root deployment — project state is written into the kit checkout, so kit updates conflict; migrate to an instance root with kit/ (ADR 0009)"
elif [ ! -f "$KIT/charter.template.md" ]; then
  fail "kit-layout" "kit.lock present but kit/ is not a kit checkout (kit/charter.template.md missing)"
else
  LOCK_COMMIT=""
  if [ "$(sed -n 1p "$ROOT/kit.lock" 2>/dev/null)" = "instance_schema=1" ] \
     && [ "$(wc -l < "$ROOT/kit.lock" | tr -d ' ')" = 2 ]; then
    LOCK_COMMIT=$(sed -n 2p "$ROOT/kit.lock" | LC_ALL=C grep -E '^kit_commit=([0-9a-f]{40}|unversioned)$' | cut -d= -f2)
  fi
  if [ -z "$LOCK_COMMIT" ]; then
    fail "kit-lock" "kit.lock must be exactly 'instance_schema=1' then 'kit_commit=<40-hex sha|unversioned>' (missing, malformed, or an instance schema this validator does not support)"
  else
    pass "kit-lock" "instance_schema=1, kit_commit=$LOCK_COMMIT"
    KIT_REAL="$(cd "$KIT" && pwd -P)"
    KIT_HEAD=""
    # Only a repository rooted AT kit/ is the kit's; an enclosing repository is not.
    if KIT_TOP=$(git -C "$KIT" rev-parse --show-toplevel 2>/dev/null) \
       && [ "$(cd "$KIT_TOP" && pwd -P)" = "$KIT_REAL" ]; then
      KIT_HEAD=$(git -C "$KIT" rev-parse HEAD 2>/dev/null)
    fi
    if [ -z "$KIT_HEAD" ]; then
      if [ "$LOCK_COMMIT" = "unversioned" ]; then
        warn "kit-pin" "kit/ is not a Git checkout — its version is not pinned and writes under it cannot be detected"
      else
        fail "kit-pin" "kit.lock pins $LOCK_COMMIT but kit/ is not a Git checkout"
      fi
    else
      if [ "$KIT_HEAD" = "$LOCK_COMMIT" ]; then
        pass "kit-pin" "kit/ HEAD matches kit.lock"
      else
        fail "kit-pin" "kit/ HEAD $KIT_HEAD differs from kit.lock ($LOCK_COMMIT) — after a reviewed kit upgrade, update kit.lock and the engine copy"
      fi
      # A file the kit ignores (a ledger, notes) is a write too. Only an untracked or ignored .DS_Store is exempt: Finder writes it into any folder.
      # Records are NUL-separated, so a name holding a newline stays one path; a rename's source path is a record of its own.
      if ! KIT_DIRTY=$(set -o pipefail; git -C "$KIT" status --porcelain -z --ignored --untracked-files=all 2>/dev/null | {
          shown=0 source=0 list=""
          while IFS= read -r -d '' rec || [ -n "$rec" ]; do
            if [ "$source" = 1 ]; then source=0; continue; fi
            case "${rec:0:2}" in (*R*|*C*) source=1 ;; esac
            case "${rec:0:3}/${rec:3}" in ('?? '*/.DS_Store|'!! '*/.DS_Store) continue ;; esac
            shown=$((shown + 1)); [ "$shown" -le 5 ] && list="$list$(printf '%q' "${rec:3}") "
          done
          [ "$shown" -gt 5 ] && list="$list(+$((shown - 5)) more) "
          printf '%s' "$list"; }); then
        fail "kit-clean" "git status failed in kit/ — writes under it cannot be ruled out"
      elif [ -n "$KIT_DIRTY" ]; then
        fail "kit-clean" "kit/ has local changes or files its repository ignores — the kit is read-only for deployments; move project content to the instance root: $KIT_DIRTY"
      else
        pass "kit-clean" "kit/ work tree is clean"
      fi
    fi
  fi
  ENGINE_REL=".claude/workflows/run-n-rounds.js"
  if [ -f "$KIT/$ENGINE_REL" ] && cmp -s "$ROOT/$ENGINE_REL" "$KIT/$ENGINE_REL"; then
    pass "engine-copy" "$ENGINE_REL is identical to the kit engine"
  else
    fail "engine-copy" "$ENGINE_REL is missing or differs from kit/$ENGINE_REL — re-copy it from the pinned kit"
  fi
  REVIEW_OPEN=$(grep -E '^- \[ \] ' "$ROOT/kit-upgrade-review.md" 2>/dev/null | cut -c7- | cut -d' ' -f1)
  if [ -e "$ROOT/kit-upgrade-review.md" ] && { [ ! -f "$ROOT/kit-upgrade-review.md" ] || [ ! -r "$ROOT/kit-upgrade-review.md" ]; }; then
    fail "kit-review" "kit-upgrade-review.md is not a readable file — open review items cannot be ruled out"
  elif [ -n "$REVIEW_OPEN" ]; then
    fail "kit-review" "$(printf '%s\n' "$REVIEW_OPEN" | wc -l | tr -d ' ') open kit-upgrade review item(s) in kit-upgrade-review.md — port or decline each and tick it (docs/upgrade.md): $(printf '%s\n' "$REVIEW_OPEN" | head -8 | tr '\n' ' ')"
  else
    pass "kit-review" "no open kit-upgrade review items"
  fi
  # Kit tests and CI stay out of the team's searches and reads.
  SCOPE_SCRIPT="$(cd "$(dirname "$0")" && pwd)/scope-kit-reads.mjs"
  if ! command -v node >/dev/null 2>&1; then
    skip "kit-read-scope" "node not found — .ignore and the read rule were not checked"
  elif SCOPE_OUT=$(node "$SCOPE_SCRIPT" --check "$ROOT" 2>&1); then
    pass "kit-read-scope" ".ignore and .claude/settings.json keep kit tests and CI out of reads"
  else
    SCOPE_GAPS=$(printf '%s\n' "$SCOPE_OUT" | sed -n 's/^MISSING - //p' | paste -sd ';' - | sed 's/;/; /g')
    if [ -n "$SCOPE_GAPS" ]; then
      fail "kit-read-scope" "$SCOPE_GAPS missing — run node kit/scripts/scope-kit-reads.mjs . (kit/scripts/pin-kit.sh . does it too)"
    else
      fail "kit-read-scope" "$(printf '%s\n' "$SCOPE_OUT" | head -1 | sed 's/^FAIL - scope: //')"
    fi
  fi
  # Allowed in both roots: files bootstrap generates, READMEs, and role files
  # instantiated from kit role seeds. The kit ships ledgers as seeds only.
  SHADOWS=""
  while IFS= read -r f; do
    f="${f#./}"
    [ -f "$KIT/$f" ] || continue
    # A file the kit's repository does not track (Finder's .DS_Store, an editor backup) is not the kit's.
    [ -z "${KIT_HEAD:-}" ] || git -C "$KIT" ls-files --error-unmatch -- ":(literal)$f" >/dev/null 2>&1 || continue
    case "$f" in
      CLAUDE.md|.gitignore|README.md|*/README.md|"$ENGINE_REL") continue ;;
      agents/pm.md) ;;
      agents/*.md)
        case "${f#agents/}" in */*) ;; *) grep -qiE '^##[[:space:]]+base agent' "$KIT/$f" && continue ;; esac ;;
    esac
    SHADOWS="$SHADOWS $f"
  done <<EOF_SHADOW
$(cd "$ROOT" && find . \( -path ./kit -o -path ./.git \) -prune -o -type f -print 2>/dev/null)
EOF_SHADOW
  if [ -n "$SHADOWS" ]; then
    fail "kit-shadow" "instance file(s) shadow a kit file of the same path — delete the copy and change the kit in its own repository:$SHADOWS"
  else
    pass "kit-shadow" "no instance file shadows a kit file"
  fi
fi

# ---------------------------------------------------------------- check 0: charter
if [ "$DEPLOYED" = 1 ]; then
  if [ -f "$ROOT/charter.md" ]; then
    pass "charter" "charter.md exists (deployed instance)"
  else
    fail "charter" "deployment mode but charter.md is missing (bootstrap incomplete or wrong root)"
  fi
elif [ -f "$ROOT/charter.template.md" ]; then
  skip "charter" "fresh kit (charter.template.md only; instantiate at bootstrap)"
else
  fail "charter" "neither charter.md nor charter.template.md found — not an AI.Team root?"
fi

# ------------------------------------------------- check 1: lifecycle log integrity
LC="$ROOT/agents/lifecycle.md"
if [ ! -f "$LC" ]; then
  if [ "$DEPLOYED" = 1 ]; then
    fail "lifecycle-exists" "deployed but agents/lifecycle.md missing"
  else
    skip "lifecycle-exists" "fresh kit — no agents/lifecycle.md yet"
  fi
else
  # Entry numbers, in file order (headers only; the Format example block is fenced
  # with {{...}} placeholders and never matches a literal '## [NNN]' with digits).
  NUMS=$(grep -E '^## \[[0-9]+\]' "$LC" | sed -E 's/^## \[([0-9]+)\].*/\1/')
  COUNT=$(printf '%s' "$NUMS" | grep -c '^[0-9]' 2>/dev/null)

  # 1a duplicates
  DUPES=$(printf '%s\n' "$NUMS" | grep '.' | sort | uniq -d)
  if [ -n "$DUPES" ]; then
    fail "lifecycle-duplicates" "duplicate [NNN] entries: $(echo $DUPES | tr '\n' ' ')"
  else
    pass "lifecycle-duplicates" "no duplicate [NNN] headers ($COUNT entries)"
  fi

  # 1b continuity (strictly +1 within the active file; archives roll the start forward)
  if [ "$COUNT" -le 1 ]; then
    pass "lifecycle-continuity" "$COUNT entries — continuity trivially holds"
  else
    GAPS=$(printf '%s\n' "$NUMS" | grep '.' | awk '
      NR>1 && $1+0 != prev+1 { printf "%03d->%03d ", prev, $1+0 }
      { prev=$1+0 }')
    if [ -n "$GAPS" ]; then
      fail "lifecycle-continuity" "non-consecutive [NNN] sequence: $GAPS"
    else
      pass "lifecycle-continuity" "[NNN] strictly consecutive across $COUNT entries"
    fi
  fi

  # 1c banned second-close headers ('## [NNN] ... close' style)
  CLOSES=$(grep -inE '^## \[[0-9]+\][^A-Za-z0-9]*close' "$LC")
  if [ -n "$CLOSES" ]; then
    fail "lifecycle-close-headers" "banned second 'close' header(s): $(echo "$CLOSES" | head -3 | tr '\n' ' ')"
  else
    pass "lifecycle-close-headers" "no second-close headers"
  fi

  # 1d counter line cross-check (Next NNN to assign == last entry + 1).
  # Missing counter is a FAIL on deployments: the engine/reconciler contract
  # depends on it, and a silently absent counter is exactly how drift starts.
  # R7-06: on deployments the counter must appear EXACTLY once — duplicate
  # counter lines let the reconciler update one while automation reads the
  # other (the same drift, one file later).
  CTR=$(grep -E 'Next NNN to assign' "$LC" | grep -oE '[0-9]+' | head -1)
  CTR_LINES=$(grep -cE 'Next NNN to assign' "$LC")
  if [ "$DEPLOYED" = 1 ] && [ "$CTR_LINES" -gt 1 ]; then
    fail "lifecycle-counter" "'Next NNN to assign' appears $CTR_LINES times — must appear EXACTLY once (duplicate counters split the reconciler from automation)"
  elif [ -z "$CTR" ]; then
    if [ "$DEPLOYED" = 1 ]; then
      fail "lifecycle-counter" "no 'Next NNN to assign' counter line found — required on deployments (engine/reconciler contract)"
    else
      warn "lifecycle-counter" "no 'Next NNN to assign' counter line found"
    fi
  elif [ "$COUNT" -eq 0 ]; then
    pass "lifecycle-counter" "counter=$CTR, no entries yet — nothing to reconcile"
  else
    LAST=$(printf '%s\n' "$NUMS" | grep '.' | tail -1)
    EXPECT=$((10#$LAST + 1))
    if [ "$((10#$CTR))" -eq "$EXPECT" ]; then
      pass "lifecycle-counter" "counter $CTR == last entry $LAST + 1"
    else
      fail "lifecycle-counter" "counter says $CTR but last entry is $LAST (expected $(printf '%03d' "$EXPECT"))"
    fi
  fi

  # 1e method decision of each brief the PM writes itself, from the cutoff marker on, so older ledgers stay valid.
  # The engine's one-line entries directly under a '### BATCH' header are exempt: the briefs of a batch carry no method.
  FROM=$(grep -E "^Method required from: [*\"'\`]{0,2}\\[?[0-9]+" "$LC" | grep -oE '[0-9]+' | head -1)
  if [ -z "$FROM" ]; then
    if [ "$DEPLOYED" = 1 ]; then
      warn "lifecycle-method" "no 'Method required from: [NNN]' line: entries are not checked for a Method field. Add the line with the next NNN to assign (agents/lifecycle.template.md)"
    else
      skip "lifecycle-method" "no cutoff marker"
    fi
  else
    MISSING=$(awk -v from="$((10#$FROM))" '
      function close_entry() { if (num != "" && num + 0 >= from && !method) printf "%s ", num; num = "" }
      /^### BATCH / { close_entry(); engine = 1; next }
      /^## \[[0-9]+\]/ { close_entry(); if (engine) next; match($0, /[0-9]+/); num = substr($0, RSTART, RLENGTH); method = 0; next }
      { engine = 0 }
      /^#/ { close_entry() }
      num != "" && /^- Method: (none|[A-Za-z0-9][A-Za-z0-9._\/@-]*)[[:space:]]*(\(.*\))?[[:space:]]*(#.*)?$/ { method = 1 }
      END { close_entry() }' "$LC")
    if [ -n "$MISSING" ]; then
      fail "lifecycle-method" "entries from [$FROM] on without a '- Method: <id> | none' line: $MISSING(write the method the brief carried, or none; a reason may follow in parentheses)"
    else
      pass "lifecycle-method" "every entry from [$FROM] on records its method"
    fi
  fi
fi

# --------------------- check 2: unresolved {{...}} placeholders in instantiated files
# Scope: ONLY files bootstrap is contractually required to fill. Kit reference files
# (templates.md, pm.md, lazy-placeholders.md, ...) legitimately carry {{...}} forever.
if [ "$DEPLOYED" = 0 ]; then
  skip "placeholders" "fresh kit — nothing instantiated to check"
else
  PH_FAILS=""
  PH_WARNS=""

  # charter: leftover ask:first_start = FAIL; other {{...}} = WARN (lazy defaults sanctioned)
  if grep -qE '\{\{[^}]*ask:first_start' "$ROOT/charter.md" 2>/dev/null; then
    PH_FAILS="$PH_FAILS charter.md(ask:first_start)"
  elif grep -q '{{' "$ROOT/charter.md" 2>/dev/null; then
    PH_WARNS="$PH_WARNS charter.md"
  fi

  # profiles: lazy placeholders are sanctioned -> WARN only
  for f in profiles/project.md profiles/stack.md; do
    [ -f "$ROOT/$f" ] && grep -q '{{' "$ROOT/$f" && PH_WARNS="$PH_WARNS $f"
  done

  # strict set: bootstrap MUST fully resolve these
  for f in agents/roster.md agents/_shared/verify-discipline.md \
           agents/_shared/browser-access.md CLAUDE.md; do
    [ -f "$ROOT/$f" ] && grep -q '{{' "$ROOT/$f" && PH_FAILS="$PH_FAILS $f"
  done

  # wrappers (non-template, non-README)
  if [ -d "$ROOT/.claude/agents" ]; then
    for w in "$ROOT"/.claude/agents/*.md; do
      [ -f "$w" ] || continue
      case "$w" in *.template.md|*/README.md) continue ;; esac
      grep -q '{{' "$w" && PH_FAILS="$PH_FAILS ${w#$ROOT/}"
    done
  fi

  if [ -n "$PH_FAILS" ]; then
    fail "placeholders" "unresolved {{...}} in bootstrap-mandatory files:$PH_FAILS"
  elif [ -n "$PH_WARNS" ]; then
    warn "placeholders" "lazy {{...}} still unresolved in:$PH_WARNS (sanctioned until needed)"
  else
    pass "placeholders" "no unresolved {{...}} in instantiated files"
  fi
fi

# ------------- check 3: .template.md referenced as if instantiated (instantiation drift)
# Post-bootstrap, operative pointers go to instantiated names. Wrappers must never
# point at ANY .template.md; instantiated ops files must not point at the
# verify-discipline/browser-access seeds (their instantiated twins exist by then).
if [ "$DEPLOYED" = 0 ]; then
  skip "template-refs" "fresh kit — template references are the normal state"
else
  TR_HITS=""
  if [ -d "$ROOT/.claude/agents" ]; then
    for w in "$ROOT"/.claude/agents/*.md; do
      [ -f "$w" ] || continue
      case "$w" in *.template.md|*/README.md) continue ;; esac
      grep -q '\.template\.md' "$w" && TR_HITS="$TR_HITS ${w#$ROOT/}"
    done
  fi
  for f in charter.md agents/roster.md profiles/project.md profiles/stack.md; do
    [ -f "$ROOT/$f" ] || continue
    if [ -f "$ROOT/agents/_shared/verify-discipline.md" ] && \
       grep -q 'verify-discipline\.template\.md' "$ROOT/$f"; then
      TR_HITS="$TR_HITS $f(verify-discipline.template.md)"
    fi
    if [ -f "$ROOT/agents/_shared/browser-access.md" ] && \
       grep -q 'browser-access\.template\.md' "$ROOT/$f"; then
      TR_HITS="$TR_HITS $f(browser-access.template.md)"
    fi
  done
  if [ -n "$TR_HITS" ]; then
    fail "template-refs" "template referenced as operative file in:$TR_HITS"
  else
    pass "template-refs" "no template-as-instance references in operative files"
  fi
fi

# ------------------------------- check 4: single-source drift (caps, bands, models)
# holiday/ holds a packed, dormant team (docs/design/router-worker/mode-switch.md): 4a-4c do not scan it.
# Nor do they scan the Git work trees of other branches that Claude Code keeps under .claude/worktrees/
# (a linked work tree has a .git file); any other folder there is scanned.
WT_NAMES=""
for d in "$ROOT"/.claude/worktrees/*/; do
  [ -f "$d.git" ] || continue
  WT_NAMES="$WT_NAMES${WT_NAMES:+|}$(basename "$d" | sed 's/[][\\.^$*+?(){}|/]/\\&/g')"
done
WT_EXCL=""
[ -n "$WT_NAMES" ] && WT_EXCL="|^\\.claude/worktrees/($WT_NAMES)/"
# 4a token caps stated outside the charter table
if [ "$DEPLOYED" = 0 ]; then
  skip "drift-caps" "fresh kit — caps live as defaults in charter.template.md"
else
  CAPS=$(grep -E 'Per-spawn worker cap' "$ROOT/charter.md" 2>/dev/null | grep -oE '[0-9]{5,7}' | sort -u)
  if [ -z "$CAPS" ]; then
    warn "drift-caps" "could not extract cap values from charter.md budget table"
  else
    CAP_EXCL='^(kit/|holiday/|reviews/|charter\.md|charter\.template\.md|docs/lazy-placeholders\.md|agents/lifecycle\.md|pm-decisions\.md|pm-decisions-archive-[^/]*\.md$|memory/|messages/|agents/archive/|decisions/)'
    CAP_HITS=""
    for n in $CAPS; do
      HITS=$(grep -rl --include='*.md' -e "$n" "$ROOT" 2>/dev/null \
        | sed "s|^$ROOT/||" | grep -vE "$CAP_EXCL$WT_EXCL")
      [ -n "$HITS" ] && CAP_HITS="$CAP_HITS $n:[$(echo $HITS | tr '\n' ' ')]"
    done
    if [ -n "$CAP_HITS" ]; then
      fail "drift-caps" "charter cap value restated outside the charter table:$CAP_HITS"
    else
      pass "drift-caps" "cap values ($(echo $CAPS | tr '\n' ' ')) stated only in the charter table"
    fi
  fi
fi

# 4b tier-band table rows outside agents/pm.md and the team's agents/pm.local.md (band cell shape: '| 45-75K |')
# agents/pm.local.md holds a two-root team's own rows; a single-root deployment edits agents/pm.md itself.
BAND_EXCL='^(kit/|holiday/|reviews/|agents/pm\.md|agents/archive/|messages/|memory/|pm-decisions-archive-[^/]*\.md$)'
[ "$TWO_ROOT" = 1 ] && BAND_EXCL='^(kit/|holiday/|reviews/|agents/pm\.md|agents/pm\.local\.md|agents/archive/|messages/|memory/|pm-decisions-archive-[^/]*\.md$)'
BAND_HITS=$(grep -rlE --include='*.md' '\|\s*[0-9]{1,3}-[0-9]{1,3}K\s*\|' "$ROOT" 2>/dev/null \
  | sed "s|^$ROOT/||" | grep -vE "$BAND_EXCL$WT_EXCL")
if [ -n "$BAND_HITS" ]; then
  fail "drift-bands" "tier-band table rows outside agents/pm.md and agents/pm.local.md: $(echo $BAND_HITS | tr '\n' ' ')"
else
  pass "drift-bands" "tier-band rows live only in agents/pm.md and agents/pm.local.md"
fi

# 4c model assignments outside roster + wrappers (heuristic on common model-name shapes)
MODEL_RE='^[-*]?\s*([Mm]odel|[Mm]odel name)\s*[:=]\s*"?(opus|sonnet|haiku|fable|gpt-[a-z0-9]|o[0-9])'
MODEL_EXCL='^(kit/|holiday/|reviews/|agents/roster\.md|\.claude/agents/|agents/lifecycle\.md|pm-decisions\.md|pm-decisions-archive-[^/]*\.md$|memory/|messages/|agents/archive/|decisions/)'
MODEL_HITS=$(grep -rlE --include='*.md' "$MODEL_RE" "$ROOT" 2>/dev/null \
  | sed "s|^$ROOT/||" | grep -vE "$MODEL_EXCL$WT_EXCL")
if [ -n "$MODEL_HITS" ]; then
  fail "drift-models" "model assignment outside roster/wrappers (heuristic): $(echo $MODEL_HITS | tr '\n' ' ')"
else
  pass "drift-models" "no model assignments outside roster + wrappers (heuristic scan)"
fi

# ----------------------- check 5: every ACTIVE roster row has its dispatch wrapper
RM="$ROOT/agents/roster.md"
if [ ! -f "$RM" ]; then
  if [ "$DEPLOYED" = 1 ]; then
    fail "roster-wrappers" "deployed but agents/roster.md missing (bootstrap-blocking)"
  else
    skip "roster-wrappers" "fresh kit — roster not instantiated"
  fi
else
  MISSING=""
  CHECKED=0
  SKIPPED_ROWS=0
  while IFS= read -r line; do
    # Only roster TABLE ROWS are configuration; explanatory prose that mentions
    # wrapper paths must not be scanned (false-red fix).
    case "$line" in
      '|'*'.claude/agents/'*) ;;
      *) continue ;;
    esac
    # staffing status (docs/staffing.md): non-active rows need no wrapper
    if echo "$line" | grep -qE '\|\s*`?(not-hired|dormant)`?\s*\|'; then
      SKIPPED_ROWS=$((SKIPPED_ROWS+1)); continue
    fi
    W=$(echo "$line" | grep -oE '\.claude/agents/[A-Za-z0-9_.{}-]+\.md' | head -1)
    [ -n "$W" ] || continue
    case "$W" in *'{{'*) continue ;; esac   # unfilled slug caught by check 2
    # R6-07(a): kit fixtures are not dispatch configurations — an active row
    # pointing at README.md or any .template.md fakes dispatchability even
    # though the file exists on disk.
    case "$W" in
      */README.md|*.template.md)
        MISSING="$MISSING $W(not-a-dispatch-wrapper:kit-fixture)"; continue ;;
    esac
    if [ "$W" = ".claude/agents/INLINE_BASE_AGENT_MODE.md" ]; then
      # R6-07(a): the inline-mode FILE is a mode declaration, not a per-role
      # wrapper. The sanctioned cell form is 'inline mode — <path>'; a cell that IS the bare path uses
      # it as a wrapper path and fails. Either way the INLINE_DECLARED gate
      # below enforces the file itself.
      CELL=$(printf '%s\n' "$line" | awk -F'|' '{
        for (i = 2; i <= NF; i++) if ($i ~ /\.claude\/agents\//) {
          gsub(/`/, "", $i); gsub(/^[[:space:]]+|[[:space:]]+$/, "", $i)
          print $i; exit
        }
      }')
      [ "$CELL" = "$W" ] && MISSING="$MISSING $W(inline-mode-file-used-as-wrapper-path)"
      continue
    fi
    CHECKED=$((CHECKED+1))
    [ -f "$ROOT/$W" ] || MISSING="$MISSING $W"
  done < "$RM"
  # inline-mode declaration: counts ONLY when a roster TABLE ROW names the inline
  # file — a roster's explanatory prose can mention it too, and prose
  # must not be read as configuration (false-red fix).
  INLINE_DECLARED=0
  grep -E '^\|' "$RM" | grep -q 'INLINE_BASE_AGENT_MODE\.md' && INLINE_DECLARED=1
  # Inline file must be a REAL dispatch doc: a one-byte placeholder is not a
  # dispatch configuration (F-05; hardened per R5-06 — see inline_mode_ok).
  if [ "$INLINE_DECLARED" = 1 ] && ! inline_mode_ok; then
    MISSING="$MISSING .claude/agents/INLINE_BASE_AGENT_MODE.md(inline-mode-declared,missing-or-hollow:needs-heading+base-agent+dispatch/assembly-text,>=200-bytes)"
  fi
  if [ -n "$MISSING" ]; then
    fail "roster-wrappers" "active roster rows point at nonexistent or placeholder wrapper(s):$MISSING"
  elif [ "$CHECKED" -eq 0 ] && [ "$SKIPPED_ROWS" -eq 0 ]; then
    # A deployment with NO dispatch path at all must not pass: either wrapper
    # rows exist, or inline mode is explicitly instantiated (false-green fix).
    if [ "$DEPLOYED" = 1 ] && [ "$INLINE_DECLARED" = 0 ] && ! inline_mode_ok; then
      fail "roster-wrappers" "deployment has NO wrapper-path roster rows and NO instantiated INLINE_BASE_AGENT_MODE.md — no sanctioned dispatch path exists"
    else
      warn "roster-wrappers" "roster.md has no wrapper-path rows — inline mode or unfilled roster?"
    fi
  else
    pass "roster-wrappers" "$CHECKED active wrapper path(s) exist on disk ($SKIPPED_ROWS non-active row(s) skipped)"
  fi
fi

# ------------- check 5a: active roster rows carry role file + dispatch (R5-05)
# The roster table is the staffing contract: an ACTIVE role must have BOTH a
# role file at agents/<role_id>.md AND a sanctioned dispatch path (a
# .claude/agents/*.md wrapper, the PM's 'main session', or instantiated inline
# mode). Check 5 above only sees rows that already NAME a wrapper path, so an
# active row with no path at all was invisible before this check.
# Parsing assumptions (column POSITIONS vary per deployment): role_id = FIRST
# data cell (backticks stripped); status = LAST cell of the row (the roster
# table keeps Status last); dispatch detection = substring match on the whole
# row. The status keyword is the FIRST WORD of the cell — 'dormant (active if
# UI)' is dormant, never active. Non-active rows are never failed here.
if [ "$DEPLOYED" = 0 ]; then
  skip "roster-contract" "kit mode — staffing contract applies to deployed rosters only"
elif [ ! -f "$RM" ]; then
  skip "roster-contract" "agents/roster.md missing (already a roster-wrappers FAIL)"
else
  RC_FAILS=""
  RC_ACTIVE=0
  while IFS= read -r line; do
    case "$line" in '|'*) ;; *) continue ;; esac   # table rows only, never prose
    ST=$(printf '%s\n' "$line" | awk -F'|' '{
      for (i = NF; i >= 2; i--) if ($i ~ /[^[:space:]]/) {
        gsub(/`/, "", $i); sub(/^[[:space:]]+/, "", $i)
        split($i, a, /[[:space:]]/); print a[1]; exit
      }
    }')
    [ "$ST" = "active" ] || continue   # header, |---| separator, non-active rows fall out here
    RID=$(printf '%s\n' "$line" | awk -F'|' '{ gsub(/[[:space:]`]/, "", $2); print $2 }')
    [ -n "$RID" ] || continue
    case "$RID" in *'{{'*) continue ;; esac   # unfilled slug caught by check 2
    RC_ACTIVE=$((RC_ACTIVE+1))
    RF="$ROOT/agents/$RID.md"
    if [ "$TWO_ROOT" = 1 ] && [ ! -s "$RF" ]; then
      # The kit-authored main-session file is read in place; every other role
      # file is project content and must be instantiated into the instance.
      case "$line" in *'main session'*) RF="$KIT/agents/$RID.md" ;; esac
    fi
    if [ "$TWO_ROOT" = 1 ] && [ ! -s "$RF" ] && [ -s "$KIT/agents/$RID.md" ]; then
      RC_FAILS="$RC_FAILS $RID(agents/$RID.md not-instantiated:copy-it-from-kit/agents)"
    elif [ ! -s "$RF" ]; then
      RC_FAILS="$RC_FAILS $RID(agents/$RID.md missing-or-empty)"
    else
      # R6-07(c)/R7-04(b): a role file must carry the seed STRUCTURE, not just
      # the keywords — a one-line 'base agent overlay' stub fakes staffing.
      # Required: a '## Base Agent' HEADING plus at least one heading naming
      # overlay/dispatch/assembly. Main-session rows (pm) keep the kit-authored pm.md shape
      # and are exempt from the overlay/dispatch/assembly heading only.
      if ! grep -qiE '^##[[:space:]]+base agent' "$RF"; then
        RC_FAILS="$RC_FAILS $RID(agents/$RID.md hollow:no-base-agent-heading)"
      else
        case "$line" in
          *'main session'*) ;;
          *) grep -qiE '^#{1,6}[[:space:]].*(overlay|dispatch|assembly)' "$RF" || \
               RC_FAILS="$RC_FAILS $RID(agents/$RID.md hollow:no-overlay/dispatch/assembly-heading)" ;;
        esac
        # R7-04(c): the Base Agent section must NAME its base — 'synthetic' or
        # a path-like token (contains '/' or a .md name) — in the lines between
        # the '## Base Agent' heading and the next '## ' heading. A heading
        # over 'TBD' is still hollow staffing.
        BA_SEC=$(awk 'tolower($0) ~ /^##[[:space:]]+base agent/ {insec=1; next}
                      insec && /^## / {exit}
                      insec {print}' "$RF")
        printf '%s\n' "$BA_SEC" | grep -qiE 'synthetic|/|\.md' || \
          RC_FAILS="$RC_FAILS $RID(agents/$RID.md hollow:base-agent-names-no-base:need-synthetic-or-path)"
      fi
    fi
    case "$line" in
      *'.claude/agents/'*'.md'*|*'main session'*) ;;   # row names its own dispatch path
      *) inline_mode_ok || RC_FAILS="$RC_FAILS $RID(no-dispatch-path:no-wrapper,no-main-session,no-inline-mode)" ;;
    esac
  done < "$RM"
  if [ -n "$RC_FAILS" ]; then
    fail "roster-contract" "active roster row(s) break the deployment invariant:$RC_FAILS"
  elif [ "$RC_ACTIVE" -eq 0 ]; then
    warn "roster-contract" "no active roster rows found — staffing not instantiated yet?"
  else
    pass "roster-contract" "$RC_ACTIVE active row(s) carry role file + dispatch path"
  fi
fi

# -------------------- check 5b: wrapper frontmatter schema (deployment mode)
# A wrapper that exists but carries no runtime-enforced config is a shell —
# `name` alone dispatches with inherited-everything (R-05). Required keys:
# name, description, model, effort. tools/permissionMode absent -> WARN
# (least-privilege advisory until the permission manifest lands).
if [ "$DEPLOYED" = 1 ] && [ -d "$ROOT/.claude/agents" ]; then
  FM_FAILS=""
  FM_WARNS=""
  FM_CHECKED=0
  # R6-07(b): this glob is a SUPERSET of the wrapper paths active roster rows
  # can legitimately reference — check 5 fails referenced-but-missing files
  # and README/template/inline placeholder names, so every dispatchable
  # wrapper on disk passes through this schema gate.
  for w in "$ROOT"/.claude/agents/*.md; do
    [ -f "$w" ] || continue
    case "$w" in *.template.md|*/README.md|*INLINE_BASE_AGENT_MODE.md) continue ;; esac
    FM_CHECKED=$((FM_CHECKED+1))
    # R6-06(a): the strict flat subset requires line 1 to be exactly '---' —
    # with prose before the block the runtime sees no frontmatter at all.
    if [ "$(head -n 1 "$w")" != "---" ]; then
      FM_FAILS="$FM_FAILS ${w#$ROOT/}(no-frontmatter-at-line-1)"
      continue
    fi
    # R5-06: frontmatter must be a CLOSED block — with a lone opening '---'
    # the runtime sees no frontmatter at all, so the wrapper is a shell.
    if [ "$(grep -cE '^---$' "$w")" -lt 2 ]; then
      FM_FAILS="$FM_FAILS ${w#$ROOT/}(unterminated-frontmatter)"
      continue
    fi
    # R6-06(b): keys are read ONLY between the first two '---' delimiters
    # (line 1 is guaranteed '---' by the check above).
    FM=$(awk '/^---$/{n++; next} n==1{print} n>=2{exit}' "$w")
    # R6-06(d): the strict flat subset reads ONE value per key — a repeated
    # key ('model: sonnet' + 'model: ""') is ambiguous, not configuration.
    FM_DUPES=$(printf '%s\n' "$FM" | sed -nE 's/^([A-Za-z][A-Za-z0-9_-]*):.*/\1/p' | sort | uniq -d | tr '\n' ',' | sed 's/,$//')
    if [ -n "$FM_DUPES" ]; then
      FM_FAILS="$FM_FAILS ${w#$ROOT/}(duplicate-key:$FM_DUPES)"
      continue
    fi
    MISSING_KEYS=""
    # Keys must carry a NON-EMPTY value — 'model:' alone is a shell, not
    # config (F-05). YAML-semantically-empty tokens ("", '', ~, null) are
    # missing too, not values (R5-06); null is case-insensitive per YAML
    # (NULL/Null — R7-05b). Values are comment-stripped FIRST (R6-06c) so
    # 'effort: high # note' passes and 'description: # x' fails.
    for k in name description model effort; do
      V=$(fm_clean_value "$(printf '%s\n' "$FM" | sed -nE "s/^${k}:[[:space:]]*//p" | head -1)")
      case "$V" in
        ''|'""'|"''"|'~'|[Nn][Uu][Ll][Ll]) MISSING_KEYS="$MISSING_KEYS $k" ;;
      esac
    done
    # R5-06: effort must be a value the runtime accepts — a hyphenated
    # pseudo-band like 'low-medium' silently dispatches as nothing.
    EFF=$(fm_clean_value "$(printf '%s\n' "$FM" | sed -nE 's/^effort:[[:space:]]*//p' | head -1)")
    EFF=${EFF#\"}; EFF=${EFF%\"}; EFF=${EFF#\'}; EFF=${EFF%\'}
    case "$EFF" in
      ''|'~'|[Nn][Uu][Ll][Ll]) ;;      # absent/empty/null reported by the key loop above (R7-05b)
      low|medium|high|xhigh|max) ;;    # runtime effort enum
      *) FM_FAILS="$FM_FAILS ${w#$ROOT/}(invalid-effort:$EFF,allowed:low|medium|high|xhigh|max)" ;;
    esac
    # maxTurns is part of the wrapper contract:
    # required, positive integer (comment-stripped first — R6-06c).
    MT=$(fm_clean_value "$(printf '%s\n' "$FM" | sed -nE 's/^maxTurns:[[:space:]]*//p' | head -1)")
    MT=${MT#\"}; MT=${MT%\"}
    printf '%s\n' "$MT" | grep -qE '^[1-9][0-9]*$' || MISSING_KEYS="$MISSING_KEYS maxTurns(positive-int)"
    [ -n "$MISSING_KEYS" ] && FM_FAILS="$FM_FAILS ${w#$ROOT/}(missing:$MISSING_KEYS )"
    # R7-04(a): a wrapper is frontmatter + a DISPATCH BODY. Valid frontmatter
    # over an empty (or whitespace-only) body dispatches nothing; and a body
    # that never references an agents/ path is no wrapper: the body routes the
    # runtime at the role file (agents/<role_id>.md) and the shared agents/ surfaces.
    WBODY=$(awk '/^---$/{n++; next} n>=2{print}' "$w")
    if ! printf '%s' "$WBODY" | grep -q '[^[:space:]]'; then
      FM_FAILS="$FM_FAILS ${w#$ROOT/}(empty-body)"
    elif ! printf '%s\n' "$WBODY" | grep -q 'agents/'; then
      FM_FAILS="$FM_FAILS ${w#$ROOT/}(body-missing-role-file-ref:agents/)"
    fi
    if ! printf '%s\n' "$FM" | grep -qE '^(tools|permissionMode):'; then
      FM_WARNS="$FM_WARNS ${w#$ROOT/}"
    fi
  done
  if [ -n "$FM_FAILS" ]; then
    fail "wrapper-frontmatter" "wrapper(s) violate the strict flat frontmatter subset this validator implements (line 1 '---', closed block, unique non-empty 'key: value' lines) or lack a real body referencing their agents/ role file (R7-04a):$FM_FAILS"
  elif [ "$FM_CHECKED" -eq 0 ]; then
    skip "wrapper-frontmatter" "no active wrappers to check (inline mode?)"
  elif [ -n "$FM_WARNS" ]; then
    warn "wrapper-frontmatter" "$FM_CHECKED wrapper(s) OK; no tools/permissionMode (inherits ALL tools — least-privilege advisory):$FM_WARNS"
  else
    pass "wrapper-frontmatter" "$FM_CHECKED active wrapper(s) carry required frontmatter"
  fi
else
  skip "wrapper-frontmatter" "kit mode or no .claude/agents — wrapper schema not applicable"
fi

# ------------- check 5c: role<->wrapper<->model binding (R7-03, deployment mode)
# One wrapper = one role: two ACTIVE roster rows sharing a wrapper path make
# dispatch ambiguous. And the roster is the single source for model/reasoning
# — a wrapper whose frontmatter contradicts a CONCRETE roster cell silently
# dispatches the wrong tier. Placeholder ({{...}}), 'inherits...', and
# multi-token cells are skipped (bootstrap-incomplete rosters must not
# false-red); the pm row (wrapper 'main session') is exempt.
if [ "$DEPLOYED" = 0 ]; then
  skip "roster-binding" "kit mode — role/wrapper/model binding applies to deployed rosters only"
elif [ ! -f "$RM" ]; then
  skip "roster-binding" "agents/roster.md missing (already a roster-wrappers FAIL)"
else
  RB_FAILS=""
  RB_CHECKED=0
  RB_PATHS=""
  # Column POSITIONS vary per deployment: locate the Model/Reasoning cells
  # from the header row (first table row); absent columns skip the comparison.
  RB_HDR=$(grep -E '^\|' "$RM" | head -1)
  MODEL_COL=$(printf '%s\n' "$RB_HDR" | awk -F'|' '{
    for (i = 2; i <= NF; i++) {
      c = tolower($i); gsub(/^[[:space:]]+|[[:space:]]+$/, "", c)
      if (c == "model") { print i; exit }
    } }')
  REASON_COL=$(printf '%s\n' "$RB_HDR" | awk -F'|' '{
    for (i = 2; i <= NF; i++) {
      c = tolower($i); gsub(/^[[:space:]]+|[[:space:]]+$/, "", c)
      if (c == "reasoning") { print i; exit }
    } }')
  while IFS= read -r line; do
    case "$line" in '|'*) ;; *) continue ;; esac   # table rows only, never prose
    ST=$(printf '%s\n' "$line" | awk -F'|' '{
      for (i = NF; i >= 2; i--) if ($i ~ /[^[:space:]]/) {
        gsub(/`/, "", $i); sub(/^[[:space:]]+/, "", $i)
        split($i, a, /[[:space:]]/); print a[1]; exit
      }
    }')
    [ "$ST" = "active" ] || continue
    case "$line" in *'main session'*) continue ;; esac   # pm row exempt (R7-03)
    RID=$(printf '%s\n' "$line" | awk -F'|' '{ gsub(/[[:space:]`]/, "", $2); print $2 }')
    W=$(echo "$line" | grep -oE '\.claude/agents/[A-Za-z0-9_.{}-]+\.md' | head -1)
    [ -n "$W" ] || continue   # pathless rows are a roster-contract concern
    # Placeholder slugs are a check-2 FAIL; README/template rows a check-5
    # FAIL; the inline-mode file is legitimately SHARED across roles.
    case "$W" in *'{{'*|*/README.md|*.template.md|*INLINE_BASE_AGENT_MODE.md) continue ;; esac
    RB_CHECKED=$((RB_CHECKED+1))
    RB_PATHS="$RB_PATHS$W
"
    [ -f "$ROOT/$W" ] || continue   # missing wrapper is already a roster-wrappers FAIL
    RB_FM=$(awk '/^---$/{n++; next} n==1{print} n>=2{exit}' "$ROOT/$W")
    if [ -n "$MODEL_COL" ]; then
      RCM=$(printf '%s\n' "$line" | awk -F'|' -v c="$MODEL_COL" '{
        gsub(/`/, "", $c); gsub(/^[[:space:]]+|[[:space:]]+$/, "", $c); print $c }')
      case "$RCM" in
        ''|*'{{'*|*'}}'*|[Ii]nherits*|*' '*) ;;   # not a concrete single token — skip, never FAIL
        *)
          WMV=$(fm_clean_value "$(printf '%s\n' "$RB_FM" | sed -nE 's/^model:[[:space:]]*//p' | head -1)")
          WMV=${WMV#\"}; WMV=${WMV%\"}; WMV=${WMV#\'}; WMV=${WMV%\'}
          [ "$RCM" = "$WMV" ] || RB_FAILS="$RB_FAILS $RID(model:roster=$RCM,wrapper=${WMV:-unset})"
          ;;
      esac
    fi
    if [ -n "$REASON_COL" ]; then
      RCE=$(printf '%s\n' "$line" | awk -F'|' -v c="$REASON_COL" '{
        gsub(/`/, "", $c); gsub(/^[[:space:]]+|[[:space:]]+$/, "", $c); print $c }')
      case "$RCE" in
        ''|*'{{'*|*'}}'*|[Ii]nherits*|*' '*) ;;   # not a concrete single token — skip, never FAIL
        *)
          WEV=$(fm_clean_value "$(printf '%s\n' "$RB_FM" | sed -nE 's/^effort:[[:space:]]*//p' | head -1)")
          WEV=${WEV#\"}; WEV=${WEV%\"}; WEV=${WEV#\'}; WEV=${WEV%\'}
          [ "$RCE" = "$WEV" ] || RB_FAILS="$RB_FAILS $RID(effort:roster=$RCE,wrapper=${WEV:-unset})"
          ;;
      esac
    fi
  done < "$RM"
  RB_DUPES=$(printf '%s' "$RB_PATHS" | sort | uniq -d | tr '\n' ' ' | sed -E 's/ +$//')
  [ -n "$RB_DUPES" ] && RB_FAILS="$RB_FAILS shared-wrapper(one-wrapper=one-role):$RB_DUPES"
  if [ -n "$RB_FAILS" ]; then
    fail "roster-binding" "active roster row(s) break role<->wrapper<->model binding:$RB_FAILS"
  elif [ "$RB_CHECKED" -eq 0 ]; then
    skip "roster-binding" "no active wrapper-path roster rows to bind (inline mode or main-session-only roster)"
  else
    pass "roster-binding" "$RB_CHECKED active wrapper binding(s): unique wrapper per role; concrete model/effort cells match wrapper frontmatter"
  fi
fi

# ------------------------------ check 6: staleness of PM state surfaces (>14 days)
if [ "$DEPLOYED" = 0 ]; then
  skip "staleness" "fresh kit — no live PM state to age"
else
  NOW=$(date +%s)
  STALE=""
  CHECKED_FILES=""
  ABSENT_FILES=""
  for f in memory/pm.md agents/lifecycle.md; do
    if [ ! -f "$ROOT/$f" ]; then ABSENT_FILES="$ABSENT_FILES $f"; continue; fi
    CHECKED_FILES="$CHECKED_FILES $f"
    MT=$(mtime_of "$ROOT/$f")
    [ -n "$MT" ] || continue
    AGE_D=$(( (NOW - MT) / 86400 ))
    [ "$AGE_D" -gt "$STALE_DAYS" ] && STALE="$STALE $f(${AGE_D}d)"
  done
  # A missing state file is a mandatory-artifacts FAIL; never report it as fresh here.
  if [ -n "$STALE" ]; then
    warn "staleness" "PM state older than ${STALE_DAYS}d:$STALE — verify state before trusting it (FC-9)"
  elif [ -z "$CHECKED_FILES" ]; then
    warn "staleness" "no PM state files exist to age-check (missing:$ABSENT_FILES — see mandatory-artifacts)"
  elif [ -n "$ABSENT_FILES" ]; then
    warn "staleness" "fresh:$CHECKED_FILES; missing:$ABSENT_FILES (see mandatory-artifacts)"
  else
    pass "staleness" "$(echo $CHECKED_FILES) touched within ${STALE_DAYS}d"
  fi
fi

# ------------- check 6b: a log over its byte cap (src/rotate/caps.mjs, docs/process-index.md -> Rotation Regime)
# A WARN, never a FAIL: a long log slows a reader, it breaks no dispatch.
CAPS_SRC="$(cd "$(dirname "$0")/.." && pwd)/src/rotate/caps.mjs"
if [ "$DEPLOYED" = 0 ]; then
  skip "log-caps" "fresh kit — no live log to measure"
else
  ROTATE="node scripts/rotate.mjs --instance ."; [ "$TWO_ROOT" = 1 ] && ROTATE="node kit/scripts/rotate.mjs --instance ."
  if ! command -v node >/dev/null 2>&1; then
    skip "log-caps" "node not found — the size of the logs was not checked"
  elif LOG_OUT=$(node --input-type=module -e 'const [src, root, command] = process.argv.slice(1); const { capWarnings } = await import(src); for (const line of capWarnings(root, command)) console.log(line);' "$CAPS_SRC" "$ROOT" "$ROTATE" 2>&1); then
    if [ -z "$LOG_OUT" ]; then
      pass "log-caps" "pm-decisions.md, agents/lifecycle.md and memory/pm.md are within their byte caps"
    else
      while IFS= read -r LOG_LINE; do warn "log-caps" "$LOG_LINE"; done <<< "$LOG_OUT"
    fi
  else
    warn "log-caps" "the size of the logs could not be read: $(printf '%s' "$LOG_OUT" | head -1 | cut -c1-300)"
  fi
fi

# ------------- check 7: no executable-looking seeds in the runtime agent registry
# (review 2026-09-25, F-02): the runtime registers EVERY frontmatter-bearing
# .claude/agents/*.md as a live agent type — a seed named {{PROJECT_AGENT_SLUG}}
# was observed in the runtime agent list, and the compat gate skipped it as a
# "template". Seeds live in agents/_seeds/; README.md and an instantiated
# INLINE_BASE_AGENT_MODE.md carry no frontmatter and are exempt. Both modes.
REG_HITS=""
if [ -d "$ROOT/.claude/agents" ]; then
  for w in "$ROOT"/.claude/agents/*.md; do
    [ -f "$w" ] || continue
    case "$w" in *.template.md) REG_HITS="$REG_HITS ${w#"$ROOT"/}(seed-in-registry)"; continue ;; esac
    case "$w" in */README.md|*INLINE_BASE_AGENT_MODE.md) continue ;; esac
    FM_NAME=$(awk '/^---$/{n++; next} n==1 && /^name:/{sub(/^name:[ \t]*/,""); print; exit} n>=2{exit}' "$w")
    case "$FM_NAME" in *'{{'*) REG_HITS="$REG_HITS ${w#"$ROOT"/}(placeholder-agent-name)" ;; esac
  done
fi
if [ -n "$REG_HITS" ]; then
  fail "registry-seeds" "seed/placeholder agent(s) inside the runtime registry .claude/agents/ — the runtime registers them as LIVE agent types:$REG_HITS (seeds belong in agents/_seeds/)"
else
  pass "registry-seeds" "no seeds or placeholder agent names in .claude/agents/"
fi

# ------------- check 8: review trigger lists (ADR 0011, Router/Worker batch review)
# The kit's general list plus the project's own part, merged and checked by the
# same code a batch's "before" runs. Kit mode checks the kit list with the seed.
RT_SRC="src/router-worker/review-triggers.mjs"
if [ "$DEPLOYED" = 1 ]; then RT_KIT="$KIT"; RT_PROJECT="$ROOT/profiles/review.json"; else RT_KIT="$ROOT"; RT_PROJECT="$ROOT/profiles/review.template.json"; fi
if [ "$DEPLOYED" = 1 ] && [ "$TWO_ROOT" = 0 ]; then
  skip "review-triggers" "single-root deployment — Router/Worker review needs a two-root instance"
elif [ ! -f "$RT_KIT/$RT_SRC" ]; then
  skip "review-triggers" "the kit has no review trigger code ($RT_SRC)"
elif ! command -v node >/dev/null 2>&1; then
  skip "review-triggers" "node not found — the trigger lists were not checked"
elif [ ! -f "$RT_PROJECT" ]; then
  if [ "$DEPLOYED" = 1 ]; then
    warn "review-triggers" "profiles/review.json missing — a Router/Worker batch refuses to start without it; cp kit/profiles/review.template.json profiles/review.json, then Security and Architect propose the project's triggers for the owner to confirm"
  else
    fail "review-triggers" "profiles/review.template.json missing — broken kit checkout"
  fi
elif RT_OUT=$(node --input-type=module -e 'const [src, kit, projectFile] = process.argv.slice(1); const { loadReview } = await import(src); try { const review = loadReview({ kit, projectFile }); console.log(`${review.triggers.length} trigger(s), ${review.rules.length} rule(s)`); } catch (error) { console.log(error.message); process.exit(1); }' "$RT_KIT/$RT_SRC" "$RT_KIT" "$RT_PROJECT" 2>&1); then
  pass "review-triggers" "kit and project lists valid: $RT_OUT"
else
  fail "review-triggers" "$(printf '%s' "$RT_OUT" | head -1 | cut -c1-400)"
fi

# ------------- check 8b: a team of an earlier kit; its mode was removed (ADR 0010, amended 2026-12-26)
# A WARN, never a FAIL: an earlier team keeps working until its owner switches it.
# Not during a switch, whose journal says the team is between modes; a Router/Worker profile that is not live is a draft beside an earlier team.
TM_FILE="$ROOT/profiles/team-mode.json"
if [ "$DEPLOYED" = 1 ] && [ -f "$ROOT/agents/roster.md" ] && [ ! -f "$ROOT/holiday/.switch-in-progress.json" ] \
  && ! { grep -qE '"mode"[[:space:]]*:[[:space:]]*"router-worker"' "$TM_FILE" 2>/dev/null && grep -qE '"status"[[:space:]]*:[[:space:]]*"live"' "$TM_FILE" 2>/dev/null; }; then
  TM_HOW="the owner switches it with node kit/scripts/team-mode.mjs switch rw REQUEST.json, or switch rw alone when holiday/router-worker holds a packed team (docs/design/router-worker/mode-switch.md)"
  [ "$TWO_ROOT" = 1 ] || TM_HOW="move it to an instance root with scripts/migrate-to-instance.sh first (ADR 0009); the owner then switches it with team-mode.mjs switch rw REQUEST.json, or switch rw alone when holiday/router-worker holds a packed team"
  warn "team-mode" "this is an earlier team, not a Router/Worker one; its mode was removed from the kit (ADR 0010, amended 2026-12-26); $TM_HOW"
fi

# ------------- check 8c: the external-reviewer setting (ADR 0012, decision 15); a missing file means the defaults
ES_SRC="src/router-worker/external-setting.mjs"
if [ "$DEPLOYED" = 1 ] && [ "$TWO_ROOT" = 1 ] && [ -f "$KIT/$ES_SRC" ]; then
  if [ ! -e "$ROOT/profiles/external-reviewer.json" ] && [ ! -L "$ROOT/profiles/external-reviewer.json" ]; then
    pass "external-reviewer" "profiles/external-reviewer.json is missing: the defaults apply"
  elif ! command -v node >/dev/null 2>&1; then
    skip "external-reviewer" "node not found — profiles/external-reviewer.json was not checked"
  elif ES_OUT=$(node --input-type=module -e 'const [src, root] = process.argv.slice(1); const { readSetting } = await import(src); const read = readSetting(root); if (read.refusal) { console.log(read.refusal); process.exit(1); }' "$KIT/$ES_SRC" "$ROOT" 2>&1); then
    pass "external-reviewer" "profiles/external-reviewer.json is valid"
  else
    fail "external-reviewer" "$(printf '%s' "$ES_OUT" | head -1 | cut -c1-400)"
  fi
fi

# ------------- check 9: live smoke evidence (Router/Worker, docs/design/router-worker/smoke.md)
# A WARN, never a FAIL: Claude Code updates often; making it blocking is the owner's choice.
RW_LIVE=0
SM_SRC="src/router-worker/smoke-evidence.mjs"
if [ "$DEPLOYED" = 1 ] && [ "$TWO_ROOT" = 1 ] && [ -f "$KIT/$SM_SRC" ] && command -v node >/dev/null 2>&1; then
  SM_OUT=$(node --input-type=module -e 'const [src, root] = process.argv.slice(1); const { smokeFor, ranOn } = await import(src); const { readFileSync } = await import("node:fs");
let profile = null; try { profile = JSON.parse(readFileSync(`${root}/profiles/team-mode.json`, "utf8")); } catch {}
if (profile?.mode !== "router-worker" || profile.status !== "live") process.exit(0);
const s = smokeFor({ instance: root }), run = "run node kit/scripts/rw-smoke.mjs plan --instance . and follow its steps";
if (s.runtime === "unknown") console.log(`WARN Claude Code version unknown (neither CLAUDE_CODE_EXECPATH nor claude --version gives one): smoke evidence cannot be matched; ${run}`);
else if (s.kitCommit === "unknown") console.log(`WARN the kit commit is not pinned (kit.lock): smoke evidence cannot be matched`);
else if (s.passed) console.log(`PASS live smoke passed ${s.passed.date} (${s.passed.source}) for kit ${s.kitCommit.slice(0, 7)} on Claude Code ${s.runtime}${ranOn(s)}`);
else console.log(`WARN no live smoke evidence for kit ${s.kitCommit.slice(0, 7)} on Claude Code ${s.runtime} (smoke/*.json or kit/config/router-worker/smoke-evidence.json): ${run}`);' "$KIT/$SM_SRC" "$ROOT" 2>&1)
  case "$SM_OUT" in
    "") ;;
    PASS*) RW_LIVE=1; pass "rw-smoke" "${SM_OUT#PASS }" ;;
    WARN*) RW_LIVE=1; warn "rw-smoke" "${SM_OUT#WARN }" ;;
    *) RW_LIVE=1; warn "rw-smoke" "smoke evidence could not be read: $(printf '%s' "$SM_OUT" | head -1 | cut -c1-300)" ;;
  esac
fi

# ------------- check 10: coaching and hardening upkeep of Router/Worker batches (agents/pm.md steps 14-15)
# WARNs only: both are the PM's dispatches, which the kit cannot make.
UK_SRC="src/router-worker/upkeep.mjs"
if [ "$DEPLOYED" = 1 ] && [ "$TWO_ROOT" = 1 ] && [ -d "$ROOT/batches" ] && [ -f "$KIT/$UK_SRC" ]; then
  if ! command -v node >/dev/null 2>&1; then
    skip "rw-upkeep" "node not found — coaching triggers and the hardening count of the batches were not checked"
  elif UK_OUT=$(node --input-type=module -e 'const [src, root] = process.argv.slice(1); const { upkeepWarnings } = await import(src); for (const line of upkeepWarnings(root)) console.log(line.replace(/\n/g, " "));' "$KIT/$UK_SRC" "$ROOT" 2>&1); then
    if [ -z "$UK_OUT" ]; then
      pass "rw-upkeep" "no coaching trigger left undrained; the hardening workflow status fits the committed batches"
    else
      while IFS= read -r UK_LINE; do warn "rw-upkeep" "$UK_LINE"; done <<< "$UK_OUT"
    fi
  else
    warn "rw-upkeep" "the batch archives could not be read for coaching and hardening: $( (printf "%s\n" "$UK_OUT" | grep -m1 Error || printf "%s\n" "$UK_OUT" | head -1) | cut -c1-300)"
  fi
fi

# ------------- check 10b: the team's own rules files send no worker to a tool it lacks (src/router-worker/worker-rules.mjs)
# A WARN, never a FAIL: the brief names the search line whatever the rules say.
WT_SRC="src/router-worker/worker-rules.mjs"
if [ "$RW_LIVE" = 1 ] && [ -f "$KIT/$WT_SRC" ] && grep -q toolWarnings "$KIT/$WT_SRC"; then
  if WT_OUT=$(node --input-type=module -e 'const [src, root] = process.argv.slice(1); const { toolWarnings } = await import(src); for (const line of toolWarnings(root)) console.log(line);' "$KIT/$WT_SRC" "$ROOT" 2>&1); then
    if [ -z "$WT_OUT" ]; then
      pass "worker-rules-tools" "no rules file of the team sends a worker to Grep or Glob"
    else
      while IFS= read -r WT_LINE; do warn "worker-rules-tools" "$WT_LINE"; done <<< "$WT_OUT"
    fi
  else
    warn "worker-rules-tools" "the team's rules files could not be read: $(printf '%s' "$WT_OUT" | head -1 | cut -c1-300)"
  fi
fi

# ------------- check 10c: a ledger line binds the limits of a live Router/Worker team (docs/design/router-worker/mode-switch.md)
# A WARN: the batch itself refuses to start without the line; this says so before the owner asks for one.
LB_SRC="src/router-worker/switch.mjs"
if [ "$RW_LIVE" = 1 ] && [ -f "$KIT/$LB_SRC" ] && grep -q unboundLimits "$KIT/$LB_SRC"; then
  if LB_OUT=$(node --input-type=module -e 'const [src, root] = process.argv.slice(1); const { unboundLimits } = await import(src); const gap = unboundLimits(root); if (gap) console.log(gap);' "$KIT/$LB_SRC" "$ROOT" 2>&1); then
    if [ -z "$LB_OUT" ]; then
      pass "rw-limits-bound" "a line of pm-decisions.md binds the limits in profiles/team-mode.json"
    else
      warn "rw-limits-bound" "$LB_OUT"
    fi
  else
    warn "rw-limits-bound" "the limits could not be checked against pm-decisions.md: $(printf '%s' "$LB_OUT" | head -1 | cut -c1-300)"
  fi
fi

# ------------- check 11: context budgets of the instance's read sets (scripts/measure-context.sh, docs/context-budget.md)
# A WARN, never a FAIL: a FAIL blocks every dispatch at wake step 0, which a few hundred tokens over a ratchet does not justify.
MC_SCRIPT="$KIT/scripts/measure-context.sh"
if [ "$DEPLOYED" = 1 ] && [ "$TWO_ROOT" = 1 ] && [ -f "$MC_SCRIPT" ]; then
  if ! command -v node >/dev/null 2>&1; then
    skip "context-budget" "node not found — the read sets were not measured against their context budgets"
  elif MC_OUT=$(bash "$MC_SCRIPT" "$ROOT" 2>&1); then
    pass "context-budget" "every measured read set is within its budget$(printf '%s\n' "$MC_OUT" | sed -n 's/^Budgets from \([^:]*\): \(.*\)$/ (from \1: \2)/p')"
  else
    MC_OVER=$(printf '%s\n' "$MC_OUT" | sed -n 's/^ *FAIL - \(.* exceeds its context budget: .*\)$/\1/p')
    MC_OTHER=$(printf '%s\n' "$MC_OUT" | sed -n 's/^ *FAIL - //p' | grep -v ' exceeds its context budget: ' | head -1)
    if [ -n "$MC_OVER" ]; then
      while IFS= read -r MC_LINE; do
        case "$MC_LINE" in
          *"no instance-owned file"*) warn "context-budget" "$MC_LINE, so record a raised budget in profiles/context-budget.json with the reason in a decision record" ;;
          *) warn "context-budget" "$MC_LINE; trim that file, or record a raised budget in profiles/context-budget.json with the reason in a decision record" ;;
        esac
      done <<< "$MC_OVER"
    fi
    if [ -n "$MC_OTHER" ] && printf '%s\n' "$MC_OUT" | grep -q '^RESULT: CONTEXT-MEASUREMENT-INCOMPLETE'; then
      warn "context-budget" "CONTEXT-MEASUREMENT-INCOMPLETE: $MC_OTHER"
    elif [ -n "$MC_OTHER" ] || [ -z "$MC_OVER" ]; then
      warn "context-budget" "not measured: ${MC_OTHER:-$(printf '%s\n' "$MC_OUT" | head -1 | cut -c1-300)}"
    fi
  fi
fi

# ------------- check 12: the findings register (docs/findings.md), read by the reader the dashboard and settle use
# An owner finding without a detection is a WARN, never a FAIL: the PM resolves it with finding.mjs detect.
FS_SRC="$(cd "$(dirname "$0")/.." && pwd)/src/findings/store.mjs"
if [ -f "$ROOT/findings.json" ] && [ -f "$FS_SRC" ]; then
  if ! command -v node >/dev/null 2>&1; then
    skip "findings" "node not found — findings.json was not read"
  elif FS_OUT=$(node --input-type=module -e 'const [src, root, script] = process.argv.slice(1); const { loadFindings, countsOf } = await import(src);
let record; try { record = loadFindings(root) } catch (error) { console.log(error.message.replace(/\n/g, " ")); process.exit(1) }
const c = countsOf(record), pending = record.items.filter(item => item.foundBy === "owner" && item.detection === null).map(item => item.id);
const counts = `${c.total} finding${c.total === 1 ? "" : "s"}: ${c.system} found by the system first, ${c.owner} by the owner first`;
console.log(pending.length ? `WARN owner finding(s) without a detection: ${pending.join(", ")}; resolve each with node ${script} detect <id> --signal <id> | --undetectable <reason> --instance . (${counts})` : `PASS ${counts}; every owner finding has a detection`);' "$FS_SRC" "$ROOT" "$([ "$TWO_ROOT" = 1 ] && echo kit/)scripts/finding.mjs" 2>&1); then
    case "$FS_OUT" in
      WARN*) warn "findings" "${FS_OUT#WARN }" ;;
      *) pass "findings" "${FS_OUT#PASS }" ;;
    esac
  else
    fail "findings" "$(printf '%s' "$FS_OUT" | head -1 | cut -c1-400)"
  fi
fi

# ------------- check 13: lesson clauses a check enforces (docs/lessons-enforced.md)
# Each FAIL prints the clause it restores: the PM reads every FAIL at wake step 0, so the rule is back in context.
LE_SRC="$(cd "$(dirname "$0")/.." && pwd)/src/lessons/enforced.mjs"
if [ "$DEPLOYED" = 0 ]; then
  skip "lessons-enforced" "kit mode — agents/lessons-enforced.json is an instance file"
elif [ -e "$ROOT/agents/lessons-enforced.json" ] || [ -L "$ROOT/agents/lessons-enforced.json" ]; then
  if [ ! -f "$LE_SRC" ]; then
    fail "lessons-enforced" "the kit has no src/lessons/enforced.mjs — no check ran, so every clause in agents/lessons-enforced.json is in force as text again"
  elif ! command -v node >/dev/null 2>&1; then
    fail "lessons-enforced" "node not found — no check ran, so every clause in agents/lessons-enforced.json is in force as text again"
  elif LE_OUT=$(node --input-type=module -e 'const [src, root] = process.argv.slice(1); const { enforcedFailures } = await import(src);
const { count, failures } = enforcedFailures(root);
if (!failures.length) console.log(`PASS ${count} clause(s) enforced: each check refused its counter-example and passed its control`);
for (const message of failures) console.log(`FAIL ${message.replace(/\n/g, " ")}`);' "$LE_SRC" "$ROOT" 2>&1); then
    while IFS= read -r LE_LINE; do
      case "$LE_LINE" in
        PASS*) pass "lessons-enforced" "${LE_LINE#PASS }" ;;
        FAIL*) fail "lessons-enforced" "${LE_LINE#FAIL }" ;;
      esac
    done <<< "$LE_OUT"
  else
    fail "lessons-enforced" "the checks could not be run, so every clause in agents/lessons-enforced.json is in force as text again: $(printf '%s' "$LE_OUT" | head -1 | cut -c1-300)"
  fi
fi

# ------------- check 14: a lifecycle entry for each reviewer call the kit recorded (agents/lifecycle.template.md, Review entries)
# A missing entry is a WARN, never a FAIL: as with an owner finding (check 12), the PM still writes the record; the kit never does.
RE_SRC="$(cd "$(dirname "$0")/.." && pwd)/src/router-worker/review-entries.mjs"
if [ "$DEPLOYED" = 1 ] && [ -f "$LC" ] && [ -f "$RE_SRC" ]; then
  if ! command -v node >/dev/null 2>&1; then
    skip "review-entries" "node not found — reviewer calls were not matched to lifecycle entries"
  elif RE_OUT=$(node --input-type=module -e 'const [src, root] = process.argv.slice(1); const { reviewEntryReport } = await import(src); for (const line of reviewEntryReport(root)) console.log(line.replace(/\n/g, " "));' "$RE_SRC" "$ROOT" 2>&1); then
    while IFS= read -r RE_LINE; do
      case "$RE_LINE" in
        PASS*) pass "review-entries" "${RE_LINE#PASS }" ;;
        WARN*) warn "review-entries" "${RE_LINE#WARN }" ;;
      esac
    done <<< "$RE_OUT"
  else
    warn "review-entries" "the review records could not be read: $(printf '%s' "$RE_OUT" | grep -m1 Error | cut -c1-300)"
  fi
fi

# ---------------------------------------------------------------------- summary
if [ "$FAILURES" -gt 0 ]; then
  if [ "$DEPLOYED" = 1 ]; then
    echo "RESULT: DEPLOYMENT-INCOMPLETE — $FAILURES FAIL(s); investigate before dispatching (agents/pm.md wake step 0)."
  else
    echo "RESULT: KIT-INVALID — $FAILURES FAIL(s); investigate before dispatching (agents/pm.md wake step 0)."
  fi
  exit 1
fi
if [ "$DEPLOYED" = 1 ]; then
  # Honest verdict (R-05): this validator proves STRUCTURE (files, wiring,
  # counters, wrapper schema), not semantic readiness — it does not start the
  # runtime, resolve stack commands, or dispatch a probe. "READY" is reserved
  # for a future semantic gate.
  if [ "$RW_LIVE" = 1 ]; then
    echo "RESULT: DEPLOYMENT-STRUCTURALLY-COMPLETE — no FAIL (PASS/WARN/SKIP only). Structural checks only; the end-to-end check is the live smoke batch (rw-smoke above)."
  else
    echo "RESULT: DEPLOYMENT-STRUCTURALLY-COMPLETE — no FAIL (PASS/WARN/SKIP only). Structural checks only: run a real dispatch smoke before trusting the deployment end-to-end."
  fi
else
  echo "RESULT: KIT-VALID — no FAIL (PASS/WARN/SKIP only). Kit mode does NOT attest a deployment; run --mode deployment on deployed instances."
fi
exit 0
