#!/usr/bin/env node
// PostToolUse and PostToolUseFailure hook (matcher Bash): appends the exit code of a shell command a Router/Worker
// worker ran to .claude/rw-write-boundary.log.jsonl of the project. It records only: it never blocks, never prints
// and always exits 0.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { appendToLedger } from '../../src/router-worker/ledger-append.mjs';
import { readBoundary, LOG_FILE } from '../../src/router-worker/write-boundary.mjs';
import { exitEntry } from '../../src/router-worker/command-exit.mjs';

const project = process.env.CLAUDE_PROJECT_DIR ?? '';
try {
  const entry = exitEntry({ input: JSON.parse(readFileSync(0, 'utf8')), boundary: readBoundary(project), at: new Date().toISOString() });
  if (entry) appendToLedger(join(project, LOG_FILE), JSON.stringify(entry) + '\n');
} catch { /* an exit that cannot be recorded stays "not recorded" */ }
