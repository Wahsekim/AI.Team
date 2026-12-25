#!/usr/bin/env node
// PreToolUse hook: refuses file-tool writes of the Router/Worker wrappers outside the
// armed write boundary, refuses any session's file-tool write of the team's limits,
// and approves the verification commands of the open batch and the kit's read-only search.
// Exit 0 allows, exit 2 denies with the reason on stderr; an approval is the
// permission decision printed on stdout.
// Every call is appended to .claude/rw-write-boundary.log.jsonl of the project.
import { readFileSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { appendToLedger } from '../../src/router-worker/ledger-append.mjs';
import { readBoundary, decideCall, logEntry, searchScriptOf, LOG_FILE } from '../../src/router-worker/write-boundary.mjs';

const project = process.env.CLAUDE_PROJECT_DIR ?? '';
// The search beside this hook, by the path the hook was registered with (argv, not import.meta, which follows links): the brief names the same.
const searchScript = searchScriptOf(resolve(dirname(process.argv[1]), '../..'));
let verdict, input = null, boundary = null;
try {
  input = JSON.parse(readFileSync(0, 'utf8'));
  boundary = readBoundary(project);
  verdict = decideCall({ input, boundary, projectDir: project, searchScript });
} catch { verdict = { decision: 'deny', reason: 'The write-boundary hook could not read its input' }; }
// The log explains a run afterwards; failing to write it must not change the verdict.
try { appendToLedger(join(project, LOG_FILE), JSON.stringify(logEntry({ input, boundary, decision: verdict.decision, command: verdict.command, search: verdict.search, at: new Date().toISOString() })) + '\n'); } catch { /* no project directory */ }
if (verdict.decision === 'deny') { console.error(`Router/Worker write boundary: ${verdict.reason}`); process.exitCode = 2; }
if (verdict.decision === 'approve') process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow', permissionDecisionReason: verdict.search ? 'The kit\'s read-only search, for a worker of the open batch' : 'A command frozen for this batch: a verification command the owner confirmed, or a move or deletion a ticket of this batch declared' } }) + '\n');
