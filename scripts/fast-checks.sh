#!/bin/bash
# fast-checks.sh — the kit's checks that take seconds, run before the test suite that takes minutes.
#
# Usage: scripts/fast-checks.sh [--all]
#
# Without --all: shell syntax, the kit validator, the context budget, the platform pin of the
# tests' batches and the size of each module of src/, as CI's first shard runs them before its tests. --all adds ShellCheck and the
# public-data check, which CI runs in jobs of their own; run it before a push. Exit 0 = every check passed.

cd "$(dirname "$0")/.." || exit 1
ALL=0
[ "${1:-}" = "--all" ] && ALL=1
FAILED=""
check() { local name=$1; shift; echo "== $name"; "$@" || FAILED="$FAILED $name"; }

syntax() { local f rc=0; for f in scripts/*.sh scripts/watchdog/*.sh; do bash -n "$f" || rc=1; done; return $rc; }
check shell-syntax syntax
check validator bash scripts/validate-team.sh .
check context-budget bash scripts/measure-context.sh .
check test-platform node scripts/check-test-platform.mjs .
check module-size node scripts/check-module-size.mjs .
if [ "$ALL" = 1 ]; then
  if command -v shellcheck >/dev/null 2>&1; then
    check shellcheck shellcheck -S warning scripts/*.sh scripts/watchdog/*.sh
  else
    echo "== shellcheck"; echo "shellcheck not installed (brew install shellcheck): CI runs it"; FAILED="$FAILED shellcheck"
  fi
  # Without the PUBLIC_DATA_DENYLIST secret only tracker ids are checked; CI checks client names too.
  check public-data bash scripts/check-public-data.sh .
fi

if [ -n "$FAILED" ]; then echo "FAST CHECKS FAILED:$FAILED"; exit 1; fi
echo "FAST CHECKS PASSED"
