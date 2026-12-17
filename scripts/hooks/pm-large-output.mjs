#!/usr/bin/env node
// PostToolUse hook (matcher Bash|Read): after a large result in the PM's own session, adds a note to its context that
// names the size and how to keep the next result small. It never blocks, always exits 0, and is silent otherwise.
import { readFileSync, writeSync } from 'node:fs';
import { printNote } from '../../src/router-worker/print-hook.mjs';

try {
  const note = printNote(JSON.parse(readFileSync(0, 'utf8')));
  if (note) writeSync(1, JSON.stringify({ hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: note } }) + '\n');
} catch { /* an input that cannot be read, or a note nobody reads, changes nothing */ }
