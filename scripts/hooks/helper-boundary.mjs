#!/usr/bin/env node
// PreToolUse hook of the helper session (scripts/helper.mjs): refuses a file write outside the helper's scratch
// folder, a git command that is not a read, and the batch tools. Exit 0 allows, exit 2 denies with the reason on stderr.
// Usage: node scripts/hooks/helper-boundary.mjs <scratch folder>   (the tool call on stdin)
import { readFileSync } from 'node:fs';
import { decideHelperCall } from '../../src/helper/launch.mjs';

let verdict;
try {
  if (!process.argv[2]) throw Error('no scratch folder');
  verdict = decideHelperCall(JSON.parse(readFileSync(0, 'utf8')), { scratch: process.argv[2] });
} catch { verdict = { decision: 'deny', reason: 'the helper hook could not read its input' }; }
if (verdict.decision === 'deny') { console.error(`Helper session: ${verdict.reason}`); process.exitCode = 2; }
