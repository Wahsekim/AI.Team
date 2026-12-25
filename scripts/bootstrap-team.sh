#!/bin/bash
# bootstrap-team.sh — lean, idempotent template instantiation for an AI.Team
# deployment. Mechanical half of bootstrap only: the PM interview
# (ask:first_start placeholders, staffing, wrappers) still follows
# docs/bootstrap-*.md afterwards.
#
# Usage: scripts/bootstrap-team.sh [--project-name NAME] [--product-repo PATH]
#                                  [--kit DIR] [--roles a,b] [--mode router-worker|specialist]
#                                  [--allow-deprecated-specialist]
#                                  [--ui] [--dry-run] [ROOT]   (default ROOT: .)
#
# Layouts (decisions/0009-kit-instance-separation.md):
#  - two-root: ROOT is a project instance root and ROOT/kit is the kit checkout
#    (auto-detected, or --kit ROOT/kit). Seeds are read from kit/ and every
#    write lands in ROOT; nothing under kit/ is written. --roles copies the
#    named kit role files into ROOT/agents/ for the PM to fill (staffing step).
#    --mode router-worker (two-root only) seeds no roster and takes no --roles:
#    the owner installs the Router/Worker team with team-mode.mjs install (ADR 0010).
#    It is the mode of a root with no team when --mode is not given.
#    Specialist mode is deprecated (ADR 0010, amended 2026-12-16): a root with no
#    team is staffed as one only with --mode specialist --allow-deprecated-specialist.
#    A root that has a team is run again as before; --roles is refused in a Router/Worker team.
#  - legacy single-root: ROOT is the kit checkout itself (WARN).
#
# Guarantees (reassessment N-07 — machine-readable failure semantics):
#  - copies each .template.md seed to its operational name ONLY if missing —
#    re-running never overwrites instantiated or human-edited files;
#  - substitutions ({{PROJECT_NAME...}}, {{PRODUCT_REPO_PATH...}}) are applied
#    only to files created by THIS run, plus the documented CLAUDE.md
#    start-phrase localization (token replacement — idempotent);
#  - FAIL-FAST: a missing value after a flag, a missing MANDATORY seed, or any
#    copy/substitution error prints 'RESULT: BOOTSTRAP-FAILED' and exits 1 —
#    never a green exit over a broken instantiation;
#  - --dry-run prints the plan and writes nothing;
#  - verdicts: BOOTSTRAP-FAILED (exit 1) | DRY-RUN | INSTANTIATED-PENDING-INTERVIEW
#    (files in place, ask:first_start placeholders remain — the normal outcome) |
#    INSTANTIATED-PENDING-INSTALL (--mode router-worker, no team installed yet) |
#    BOOTSTRAPPED (nothing pending);
#  - never writes secrets; ends with the compat + deployment gates
#    (informational here — they go green only after the interview + wrappers).
#
# Dependencies: bash, coreutils, grep, perl (for substitutions).

set -uo pipefail

failboot() { echo "FAIL - $1"; echo "RESULT: BOOTSTRAP-FAILED"; exit 1; }
TMP=""
trap 'rm -f "${TMP:-}" 2>/dev/null' EXIT

PROJECT_NAME=""
PRODUCT_REPO=""
KIT_ARG=""
ROLES=""
TEAM_MODE=""
ALLOW_SPECIALIST=0
UI=0
DRY=0
ROOT="."
while [ $# -gt 0 ]; do
  case "$1" in
    --project-name|--product-repo|--kit|--roles|--mode)
      [ $# -ge 2 ] || failboot "args: $1 requires a value"
      case "$1" in
        --project-name) PROJECT_NAME="$2" ;;
        --product-repo) PRODUCT_REPO="$2" ;;
        --kit) KIT_ARG="$2" ;;
        --roles) ROLES="$2" ;;
        --mode) case "$2" in
            specialist) TEAM_MODE="specialist" ;;
            router-worker|rw) TEAM_MODE="router-worker" ;;
            *) failboot "args: --mode must be specialist or router-worker (got '$2')" ;;
          esac ;;
      esac
      shift 2 ;;
    --allow-deprecated-specialist) ALLOW_SPECIALIST=1; shift ;;
    --ui) UI=1; shift ;;
    --dry-run) DRY=1; shift ;;
    -*) failboot "args: unknown flag '$1'" ;;
    *) ROOT="$1"; shift ;;
  esac
done

[ -d "$ROOT" ] || failboot "root: '$ROOT' is not a directory"
ROOT_REAL="$(cd "$ROOT" && pwd -P)"
[ -z "$KIT_ARG" ] && [ -f "$ROOT/kit/charter.template.md" ] && KIT_ARG="$ROOT/kit"
if [ -n "$KIT_ARG" ]; then
  [ -d "$KIT_ARG" ] || failboot "kit: '$KIT_ARG' is not a directory"
  # A symlinked or external kit would break the relative kit/ paths wrappers read.
  [ "$(cd "$KIT_ARG" && pwd -P)" = "$ROOT_REAL/kit" ] \
    || failboot "kit: '$KIT_ARG' must be the real directory <instance root>/kit (ADR 0009)"
  SEEDS="$ROOT/kit"
  SEED_LABEL="kit/"
else
  SEEDS="$ROOT"
  SEED_LABEL=""
  [ -z "$ROLES" ] || failboot "args: --roles needs a two-root instance (role files already live in a single-root checkout)"
  echo "WARN - layout: legacy single-root — bootstrap writes into the kit checkout; deploy into an instance root with kit/ instead (ADR 0009)"
fi
MODE_GIVEN="$TEAM_MODE"
SPECIALIST_ANYWAY="specialist mode is deprecated (ADR 0010, amended 2026-12-16); --mode specialist --allow-deprecated-specialist still staffs a specialist team"
NO_TEAM=0
[ -f "$ROOT/agents/roster.md" ] || NO_TEAM=1
if [ -z "$TEAM_MODE" ]; then
  # A root that has a team is read as before; a root with none gets a Router/Worker team.
  TEAM_MODE="specialist"
  [ "$NO_TEAM" = 0 ] || TEAM_MODE="router-worker"
fi
if [ "$TEAM_MODE" = router-worker ] && [ -z "$SEED_LABEL" ]; then
  [ -n "$MODE_GIVEN" ] || failboot "mode: a new team is a Router/Worker team, which needs a two-root instance (ADR 0009, ADR 0010); deploy into an instance root with kit/. $SPECIALIST_ANYWAY"
  failboot "args: --mode router-worker needs a two-root instance (ADR 0009, ADR 0010); migrate with scripts/migrate-to-instance.sh first"
fi
if [ "$TEAM_MODE" = specialist ] && [ "$NO_TEAM" = 1 ]; then
  [ "$ALLOW_SPECIALIST" = 1 ] || failboot "mode: no new specialist team is staffed: $SPECIALIST_ANYWAY; a new team uses --mode router-worker"
  echo "WARN - mode: specialist mode is deprecated (ADR 0010, amended 2026-12-16); this team is staffed because --allow-deprecated-specialist was given"
fi
[ -z "$ROLES" ] || ! grep -qE '"mode"[[:space:]]*:[[:space:]]*"router-worker"' "$ROOT/profiles/team-mode.json" 2>/dev/null \
  || failboot "args: --roles hires specialist delivery roles, and this team is in Router/Worker mode (profiles/team-mode.json); a role file under agents/ would be in the way of the packed specialist team"
[ "$TEAM_MODE" = specialist ] || [ -z "$ROLES" ] \
  || failboot "args: --roles hires specialist delivery roles; a Router/Worker team has none (its workers come with team-mode.mjs install). $SPECIALIST_ANYWAY"

# Verbatim copies: ledgers and role files hold format examples that must not be
# substituted. The kit ships ledgers as seeds only, so both layouts create them.
# Two-root adds the engine copy (the runtime loads workflows from the session
# directory) the project's review trigger list (ADR 0011) and the team's PM supplement
# agents/pm.local.md (band rows and PM rules beside kit/agents/pm.md), and makes every seed mandatory; single-root skips absent seeds.
# Two-root also writes .ignore and a read rule in .claude/settings.json (scripts/scope-kit-reads.mjs), and in a Git
# work tree the kit's locks in .gitignore (scripts/ignore-locks.mjs).
LEDGER_PAIRS="
agents/lifecycle.template.md:agents/lifecycle.md
agents/lessons.template.md:agents/lessons.md
memory/pm.template.md:memory/pm.md
pm-decisions.template.md:pm-decisions.md
"
COPY_PAIRS=""
if [ -z "$SEED_LABEL" ]; then
  for pair in $LEDGER_PAIRS; do
    [ -f "$SEEDS/${pair%%:*}" ] && COPY_PAIRS="$COPY_PAIRS
$pair"
  done
else
  COPY_PAIRS="
.claude/workflows/run-n-rounds.js:.claude/workflows/run-n-rounds.js
profiles/review.template.json:profiles/review.json
agents/pm.local.template.md:agents/pm.local.md
$LEDGER_PAIRS"
  case ",$ROLES," in *,,*) [ -z "$ROLES" ] || failboot "args: --roles has an empty role name" ;; esac
  for role in $(printf '%s' "$ROLES" | tr ',' ' '); do
    # LC_ALL=C: under other collations [a-z] also matches uppercase letters.
    printf '%s' "$role" | LC_ALL=C grep -qE '^[a-z0-9][a-z0-9-]*$' \
      || failboot "args: --roles name '$role' must match [a-z0-9][a-z0-9-]*"
    grep -qiE '^##[[:space:]]+base agent' "$SEEDS/agents/$role.md" 2>/dev/null \
      || failboot "args: --roles '$role' is not a kit role file (kit/agents/$role.md with a '## Base Agent' section)"
    COPY_PAIRS="$COPY_PAIRS
agents/$role.md:agents/$role.md"
  done
  for pair in $COPY_PAIRS; do
    [ -f "$SEEDS/${pair%%:*}" ] || [ -f "$ROOT/${pair##*:}" ] || failboot "seed: kit/${pair%%:*} missing — broken kit checkout"
  done
fi
if [ -n "$PROJECT_NAME$PRODUCT_REPO" ] && ! command -v perl >/dev/null 2>&1; then
  failboot "deps: perl is required for --project-name/--product-repo substitutions"
fi

# Root lock (F-07): two concurrent bootstraps with different flags would each
# instantiate part of the tree and both exit 0 — a mixed-config deployment.
if [ "$DRY" != 1 ]; then
  BOOT_LOCK="$ROOT/.bootstrap-lock"
  if ! mkdir "$BOOT_LOCK" 2>/dev/null; then
    # Stale-lock recovery (R5-12a): a SIGKILL inside the lock window would
    # brick every later run. If the recorded owner pid is dead, reclaim and
    # retry ONCE; a live owner blocks as before.
    lock_pid=$(cat "$BOOT_LOCK/pid" 2>/dev/null || echo "")
    case "$lock_pid" in ''|*[!0-9]*) lock_pid="" ;; esac
    if [ -z "$lock_pid" ]; then
      # R6-09: a missing pid file may just be a concurrent bootstrap inside
      # its mkdir->pid-write init window — grace-wait and re-read before
      # judging, instead of reclaiming a lock that is being born.
      sleep 1
      lock_pid=$(cat "$BOOT_LOCK/pid" 2>/dev/null || echo "")
      case "$lock_pid" in ''|*[!0-9]*) lock_pid="" ;; esac
      if [ -z "$lock_pid" ]; then
        # Still ownerless after the grace re-read: reclaim ONLY a demonstrably
        # old lock — a FRESH ownerless lock is treated as held (R6-09).
        # GNU stat first: on Linux, BSD-style 'stat -f %m' SUCCEEDS but prints
        # the mount point, which would poison the arithmetic (same pattern as
        # scripts/watchdog/start-watchdog.sh).
        lock_mtime=$(stat -c %Y "$BOOT_LOCK" 2>/dev/null || stat -f %m "$BOOT_LOCK" 2>/dev/null || echo "")
        case "$lock_mtime" in ''|*[!0-9]*) lock_mtime="" ;; esac
        now_s=$(date +%s)
        if [ -z "$lock_mtime" ] || [ $((now_s - lock_mtime)) -le 10 ]; then
          failboot "another bootstrap appears to be in progress (lock $BOOT_LOCK is ownerless but fresh) — wait for it, or remove it manually if it persists"
        fi
      fi
    fi
    if [ -n "$lock_pid" ] && kill -0 "$lock_pid" 2>/dev/null; then
      failboot "another bootstrap appears to be in progress (lock $BOOT_LOCK held by live pid $lock_pid) — wait for it"
    fi
    echo "WARN - lock: stale $BOOT_LOCK (owner pid '${lock_pid:-unknown}' not running) — reclaiming"
    rm -rf "$BOOT_LOCK"
    mkdir "$BOOT_LOCK" 2>/dev/null \
      || failboot "cannot acquire lock $BOOT_LOCK even after clearing a stale one — resolve manually"
  fi
  echo $$ > "$BOOT_LOCK/pid"
  # Ownership-verified release (R6-09): the EXIT trap re-reads the recorded
  # pid and deletes the lock ONLY if it is our own — a run exiting after
  # losing a race must never clean up someone else's live lock.
  trap 'rm -f "${TMP:-}" 2>/dev/null; if [ "$(cat "$BOOT_LOCK/pid" 2>/dev/null)" = "$$" ]; then rm -rf "$BOOT_LOCK" 2>/dev/null; fi' EXIT
fi
if [ -n "$PRODUCT_REPO" ]; then
  # Normalize to an absolute path (the path may not exist yet — bootstrap of a
  # blank project creates it later; normalize what we can).
  case "$PRODUCT_REPO" in
    /*) : ;;
    *) PRODUCT_REPO="$(cd "$ROOT" && pwd)/$PRODUCT_REPO" ;;
  esac
fi

# Mandatory seeds: a kit missing any of these cannot produce a deployable
# instance — that is a broken checkout, not a skippable step.
MANDATORY_PAIRS="
charter.template.md:charter.md
profiles/project.template.md:profiles/project.md
profiles/stack.template.md:profiles/stack.md
agents/_shared/verify-discipline.template.md:agents/_shared/verify-discipline.md
"
# A Router/Worker team's roster comes with its install; a seeded one would be a specialist team to pack away.
[ "$TEAM_MODE" = specialist ] && MANDATORY_PAIRS="$MANDATORY_PAIRS
agents/roster.template.md:agents/roster.md
"
[ "$TEAM_MODE" = router-worker ] && [ -f "$ROOT/agents/roster.md" ] && [ ! -f "$ROOT/profiles/team-mode.json" ] \
  && echo "WARN - mode: agents/roster.md is already here, so this instance has a specialist team; it is put into Router/Worker mode with team-mode.mjs switch rw, not install"
[ -n "$SEED_LABEL" ] && MANDATORY_PAIRS="$MANDATORY_PAIRS
CLAUDE.instance.template.md:CLAUDE.md
"
OPTIONAL_PAIRS=""
[ "$UI" = 1 ] && OPTIONAL_PAIRS="agents/_shared/browser-access.template.md:agents/_shared/browser-access.md"

for pair in $MANDATORY_PAIRS; do
  seed="${pair%%:*}"
  target="${pair##*:}"
  [ -f "$SEEDS/$seed" ] || [ -f "$ROOT/$target" ] || failboot "seed: mandatory seed ${SEED_LABEL}$seed missing and $target not instantiated — broken kit checkout"
done

CREATED=""
substitute() { # substitute <file> — fill flag-provided placeholders in place
  f="$1"
  if [ -n "$PROJECT_NAME" ]; then
    PN="$PROJECT_NAME" perl -0pi -e 's/\{\{PROJECT_NAME[^}]*\}\}/$ENV{PN}/g' "$f" \
      || failboot "substitute: PROJECT_NAME substitution failed in $f"
  fi
  if [ -n "$PRODUCT_REPO" ]; then
    PR="$PRODUCT_REPO" perl -0pi -e 's/\{\{PRODUCT_REPO_PATH[^}]*\}\}/$ENV{PR}/g' "$f" \
      || failboot "substitute: PRODUCT_REPO_PATH substitution failed in $f"
  fi
}

for pair in $MANDATORY_PAIRS $OPTIONAL_PAIRS; do
  seed="${pair%%:*}"
  target="${pair##*:}"
  if [ ! -f "$SEEDS/$seed" ]; then
    # Mandatory seeds were pre-checked; only optional seeds can land here.
    echo "SKIP - $target: seed ${SEED_LABEL}$seed not found (optional)"
    continue
  fi
  if [ -f "$ROOT/$target" ]; then
    echo "SKIP - $target: already instantiated (never overwritten)"
    continue
  fi
  if [ "$DRY" = 1 ]; then
    echo "PLAN - $target: would instantiate from ${SEED_LABEL}$seed"
    continue
  fi
  # Atomic render (R-09): copy + substitute into a same-directory temp file,
  # then rename — an interrupt mid-substitution never leaves a half-rendered
  # target that a retry would then skip via never-overwrite.
  mkdir -p "$(dirname "$ROOT/$target")" || failboot "mkdir: directory for $target failed"
  TMP="$ROOT/${target}.render-tmp.$$"
  cp "$SEEDS/$seed" "$TMP" || { rm -f "$TMP"; failboot "copy: $seed -> $target failed"; }
  substitute "$TMP"
  mv "$TMP" "$ROOT/$target" || { rm -f "$TMP"; failboot "rename: $target failed"; }
  CREATED="$CREATED $target"
  echo "DONE - $target: instantiated from ${SEED_LABEL}$seed"
done

for pair in $COPY_PAIRS; do
  seed="${pair%%:*}"
  target="${pair##*:}"
  if [ -f "$ROOT/$target" ]; then
    echo "SKIP - $target: already present (never overwritten)"
  elif [ "$DRY" = 1 ]; then
    echo "PLAN - $target: would copy from ${SEED_LABEL}$seed"
  else
    mkdir -p "$(dirname "$ROOT/$target")" || failboot "mkdir: directory for $target failed"
    TMP="$ROOT/${target}.render-tmp.$$"
    cp "$SEEDS/$seed" "$TMP" || { rm -f "$TMP"; failboot "copy: ${SEED_LABEL}$seed failed"; }
    mv "$TMP" "$ROOT/$target" || { rm -f "$TMP"; failboot "rename: $target failed"; }
    echo "DONE - $target: copied from ${SEED_LABEL}$seed"
  fi
done


SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
# Kit tests and CI stay out of the team's searches and reads.
if [ -n "$SEED_LABEL" ]; then
  if [ "$DRY" = 1 ]; then
    node "$SCRIPT_DIR/scope-kit-reads.mjs" --check "$ROOT" >/dev/null 2>&1 \
      || echo "PLAN - .ignore, .claude/settings.json: would keep kit tests and CI out of searches and reads"
    SOUT=$(node "$SCRIPT_DIR/ignore-locks.mjs" --check "$ROOT" 2>&1) || echo "PLAN - .gitignore: would add ${SOUT#MISSING - .gitignore: }"
  else
    SOUT=$(node "$SCRIPT_DIR/scope-kit-reads.mjs" "$ROOT" 2>&1) \
      || { printf '%s\n' "$SOUT"; failboot "scope: kit development material could not be kept out of reads"; }
    printf '%s\n' "$SOUT"
    node "$SCRIPT_DIR/ignore-locks.mjs" "$ROOT" || echo "WARN - .gitignore: the kit's locks could not be added"
  fi
fi
if [ "$TEAM_MODE" = router-worker ]; then
  if [ "$DRY" = 1 ]; then
    node "$SCRIPT_DIR/install-external-setting.mjs" --check "$ROOT"
  else
    SOUT=$(node "$SCRIPT_DIR/install-external-setting.mjs" "$ROOT" 2>&1) \
      || { printf '%s\n' "$SOUT"; failboot "write: profiles/external-reviewer.json failed"; }
    printf '%s\n' "$SOUT"
  fi
fi

# The kit pin is written once; an upgrade changes it deliberately.
if [ -n "$SEED_LABEL" ]; then
  if [ -f "$ROOT/kit.lock" ]; then
    echo "SKIP - kit.lock: already present (never overwritten)"
  elif [ "$DRY" = 1 ]; then
    echo "PLAN - kit.lock: would record the kit commit"
  else
    KIT_COMMIT="unversioned"
    # Only a repository rooted AT kit/ counts; an enclosing repository is not the kit's.
    if KIT_TOP=$(git -C "$SEEDS" rev-parse --show-toplevel 2>/dev/null) \
      && [ "$(cd "$KIT_TOP" && pwd -P)" = "$ROOT_REAL/kit" ]; then
      KIT_COMMIT=$(git -C "$SEEDS" rev-parse HEAD 2>/dev/null) || KIT_COMMIT="unversioned"
    fi
    printf 'instance_schema=1\nkit_commit=%s\n' "$KIT_COMMIT" > "$ROOT/kit.lock" \
      || failboot "write: kit.lock failed"
    echo "DONE - kit.lock: kit_commit=$KIT_COMMIT"
  fi
fi

# Documented CLAUDE.md localization: replace the start-phrase PROJECT_NAME
# token only (idempotent — second run finds no token to replace).
if [ -n "$PROJECT_NAME" ] && [ -f "$ROOT/CLAUDE.md" ] && grep -q '{{PROJECT_NAME' "$ROOT/CLAUDE.md"; then
  if [ "$DRY" = 1 ]; then
    echo "PLAN - CLAUDE.md: would localize {{PROJECT_NAME}} start phrase"
  else
    PN="$PROJECT_NAME" perl -0pi -e 's/\{\{PROJECT_NAME[^}]*\}\}/$ENV{PN}/g' "$ROOT/CLAUDE.md" \
      || failboot "substitute: CLAUDE.md localization failed"
    echo "DONE - CLAUDE.md: start phrase localized to '$PROJECT_NAME'"
  fi
fi

if [ "$DRY" = 1 ]; then
  echo "RESULT: DRY-RUN — nothing written."
  exit 0
fi

# Remaining interview work (drives the verdict).
PENDING=0
for pair in $MANDATORY_PAIRS $OPTIONAL_PAIRS; do
  target="${pair##*:}"
  [ -f "$ROOT/$target" ] || continue
  N=$(grep -c 'ask:first_start' "$ROOT/$target" 2>/dev/null || true)
  if [ "${N:-0}" -gt 0 ]; then
    echo "TODO - $target: $N ask:first_start placeholder(s) need the PM interview"
    PENDING=$((PENDING + N))
  fi
done

# Gates decide the SINGLE final verdict (R-09/F-07) — automation reads the
# last line only, so it must never say BOOTSTRAPPED when any gate failed:
#   compat FAIL      -> PENDING-RUNTIME-COMPAT (runtime on this machine cannot run the kit)
#   validator FAIL   -> PENDING-STAFFING (structure incomplete)
#   placeholders     -> INSTANTIATED-PENDING-INTERVIEW
#   all clean        -> BOOTSTRAPPED
# Fail-closed (R5-08), like the validator gate below: the gate is clean only
# when the checker RAN and passed. Explicit interpreter — a copy/unzip that
# drops the exec bit must not silently skip the gate.
COMPAT_CLEAN=0
if [ -f "$SCRIPT_DIR/check-claude-compat.sh" ]; then
  if COUT=$(bash "$SCRIPT_DIR/check-claude-compat.sh" "$ROOT" 2>&1); then
    COMPAT_CLEAN=1
  fi
  printf '%s\n' "$COUT" | tail -1
else
  echo "WARN - compat: scripts/check-claude-compat.sh missing — compatibility gate NOT run (fail-closed)"
fi
VALIDATOR_CLEAN=0
if [ -x "$SCRIPT_DIR/validate-team.sh" ]; then
  if VOUT=$("$SCRIPT_DIR/validate-team.sh" --mode deployment "$ROOT" 2>&1); then
    VALIDATOR_CLEAN=1
  fi
  printf '%s\n' "$VOUT" | tail -1
fi
INSTALL_NEXT="node kit/scripts/team-mode.mjs request --instance . > REQUEST.json, then the owner runs node kit/scripts/team-mode.mjs install REQUEST.json at a terminal and types its code (docs/staffing.md, Router/Worker mode); validate-team.sh --mode deployment then exits 0"
if [ "$PENDING" -gt 0 ] && [ "$TEAM_MODE" = router-worker ]; then
  echo "RESULT: INSTANTIATED-PENDING-INTERVIEW${CREATED:+ — created:$CREATED} — $PENDING ask:first_start placeholder(s) remain. Next: PM interview (docs/bootstrap-*.md; no delivery role is hired), then $INSTALL_NEXT."
elif [ "$PENDING" -gt 0 ]; then
  echo "RESULT: INSTANTIATED-PENDING-INTERVIEW${CREATED:+ — created:$CREATED} — $PENDING ask:first_start placeholder(s) remain. Next: PM interview (docs/bootstrap-*.md), staffing (docs/staffing.md), wrappers, then validate-team.sh --mode deployment must exit 0."
elif [ "$TEAM_MODE" = router-worker ] && [ ! -f "$ROOT/agents/roster.md" ]; then
  echo "RESULT: INSTANTIATED-PENDING-INSTALL${CREATED:+ — created:$CREATED} — interview placeholders resolved; no team is installed yet. Next: $INSTALL_NEXT."
elif [ "$VALIDATOR_CLEAN" != 1 ]; then
  echo "RESULT: PENDING-STAFFING${CREATED:+ — created:$CREATED} — interview placeholders resolved but the deployment is NOT structurally complete (see validator output above: wrappers/staffing/ledgers still needed). Not BOOTSTRAPPED."
elif [ "$COMPAT_CLEAN" != 1 ]; then
  echo "RESULT: PENDING-RUNTIME-COMPAT${CREATED:+ — created:$CREATED} — structure complete but the Claude runtime on THIS machine failed the compatibility gate (see above). Not BOOTSTRAPPED."
else
  echo "RESULT: BOOTSTRAPPED${CREATED:+ — created:$CREATED} — structure and runtime compatibility gates passed."
fi
exit 0
