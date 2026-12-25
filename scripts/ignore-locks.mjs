#!/usr/bin/env node
// Adds the locks the kit makes in the instance root to the instance's .gitignore when no rule covers them.
// Outside a Git work tree nothing is written. bootstrap-team.sh and pin-kit.sh run it.
//
// Usage: node kit/scripts/ignore-locks.mjs [--check] ROOT
//   --check  writes nothing; exit 1 and one line when a lock is not covered.
import { spawnSync } from 'node:child_process'
import { keepOutOfGit } from '../src/dashboard/todo-store.mjs'
import { VERDICTS_FILE } from '../src/router-worker/batch-files.mjs'
import { LOCKED } from '../src/router-worker/ledger-lock.mjs'

// The lock of the verdicts was a file in an earlier kit: its rule takes both.
const LOCKS = [`${LOCKED}.lock/`, `${VERDICTS_FILE}.lock`]

const args = process.argv.slice(2), check = args[0] === '--check', rest = check ? args.slice(1) : args
if (rest.length !== 1 || rest[0].startsWith('-')) {
  console.log('FAIL - args: usage: ignore-locks.mjs [--check] ROOT')
  process.exitCode = 1
} else if (check) {
  const missing = LOCKS.filter(lock => spawnSync('git', ['-C', rest[0], 'check-ignore', '-q', '--no-index', lock]).status === 1)
  if (missing.length) {
    console.log(`MISSING - .gitignore: ${missing.map(lock => `/${lock}`).join(', ')}`)
    process.exitCode = 1
  }
} else for (const lock of LOCKS) for (const line of keepOutOfGit(rest[0], lock)) console.log(line)
