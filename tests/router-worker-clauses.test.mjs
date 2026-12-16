// One verdict per acceptance clause. The rule has two homes, the kit module and the count engine (a workflow script
// cannot import), and the main-session gate applies the module: one fixture table drives all three.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { clauseVerdict } from '../src/router-worker/clauses.mjs';
import { nextCall } from '../src/router-worker/dispatch.mjs';
import { digest } from '../src/loop/contracts.mjs';
import { runWorkflow, makeAgentImpl } from '../scripts/lib/workflow-harness.mjs';

const ENGINE = fileURLToPath(new URL('../.claude/workflows/run-n-rounds.js', import.meta.url));
const entry = (clause, verdict, evidence = 'npm test') => ({ clause, verdict, evidence });
const report = (pass, clauses) => ({ pass, staticPass: true, e2ePass: true, summary: 's', failures: [], commandsRun: [{ command: 'npm test', exitCode: 0 }], ...(clauses === undefined ? {} : { clauses }) });
const ok = [entry(1, 'pass'), entry(2, 'pass')];

// [name, report, acceptance count, expected]
const FIXTURES = [
  ['every clause passes', report(true, ok), 2, 'pass'],
  ['a failed clause', report(false, [entry(1, 'pass'), entry(2, 'fail')]), 2, 'fail'],
  ['an unproven clause and no failed one', report(false, [entry(1, 'unproven'), entry(2, 'pass')]), 2, 'unproven'],
  ['a failed clause beside an unproven one', report(false, [entry(1, 'unproven'), entry(2, 'fail')]), 2, 'fail'],
  ['a failing report whose clauses all pass', report(false, ok), 2, 'fail'],
  ['entries in any order', report(true, [entry(2, 'pass'), entry(1, 'pass')]), 2, 'pass'],
  ['evidence of 300 characters', report(true, [entry(1, 'pass', 'x'.repeat(300))]), 1, 'pass'],
  ['a pass with an unproven clause', report(true, [entry(1, 'pass'), entry(2, 'unproven')]), 2, 'invalid'],
  ['a pass with a failed clause', report(true, [entry(1, 'fail'), entry(2, 'pass')]), 2, 'invalid'],
  ['a pass with no clauses', report(true), 2, 'invalid'],
  ['a failure with no clauses', report(false), 2, 'invalid'],
  ['clauses that are not a list', report(false, { 1: 'fail' }), 2, 'invalid'],
  ['one entry short', report(false, [entry(1, 'fail')]), 2, 'invalid'],
  ['one entry too many', report(false, [...ok, entry(3, 'fail')]), 2, 'invalid'],
  ['a clause judged twice', report(false, [entry(1, 'fail'), entry(1, 'fail')]), 2, 'invalid'],
  ['index 0', report(false, [entry(0, 'fail'), entry(1, 'fail')]), 2, 'invalid'],
  ['an index past the list', report(false, [entry(1, 'fail'), entry(3, 'fail')]), 2, 'invalid'],
  ['an index that is not an integer', report(false, [entry(1, 'fail'), entry(1.5, 'fail')]), 2, 'invalid'],
  ['an index given as text', report(false, [entry(1, 'fail'), entry('2', 'fail')]), 2, 'invalid'],
  ['a verdict outside the three', report(false, [entry(1, 'fail'), entry(2, 'maybe')]), 2, 'invalid'],
  ['empty evidence', report(false, [entry(1, 'fail'), entry(2, 'fail', '')]), 2, 'invalid'],
  ['blank evidence', report(false, [entry(1, 'fail'), entry(2, 'fail', '   ')]), 2, 'invalid'],
  ['evidence on two lines', report(false, [entry(1, 'fail'), entry(2, 'fail', 'npm test\nnpm run lint')]), 2, 'invalid'],
  ['evidence split by a Unicode line separator', report(false, [entry(1, 'fail'), entry(2, 'fail', 'npm test\u2028npm run lint')]), 2, 'invalid'],
  ['evidence over 300 characters', report(false, [entry(1, 'fail', 'x'.repeat(301))]), 1, 'invalid'],
  ['evidence that is not text', report(false, [entry(1, 'fail'), entry(2, 'fail', 7)]), 2, 'invalid'],
  ['an entry that is not an object', report(false, [entry(1, 'fail'), null]), 2, 'invalid'],
];

const ofModule = (r, n) => { const judged = clauseVerdict(r, n); return judged.invalid ? 'invalid' : judged.verdict; };

// `clauses: undefined` keeps the harness from naming clauses for a report that has none.
async function ofEngine(r, n) {
  const { result } = await runWorkflow({ scriptPath: ENGINE, enforceSchema: false, args: { rounds: 1, date: '2026-12-16', nextLifecycleNumber: 1, executionMode: 'inline', budgetCeilingTokens: 100000,
    plan: [{ ticket: 'T-1', agentType: 'b', brief: 'x', isCodeShipping: true, acceptanceCount: n }] }, agentImpl: makeAgentImpl({ verifier: () => ({ clauses: undefined, ...r }) }) });
  const { verificationStatus, verifierGroundingFailure } = result.results[0];
  return verifierGroundingFailure ? 'invalid' : { passed: 'pass', failed: 'fail', unproven: 'unproven' }[verificationStatus];
}

function ofGate(r, n) {
  const item = { ticket: 'T-1', agentType: 'x-exec', brief: 'E', verifierAgentType: 'x-check', verifierBrief: 'C', isCodeShipping: true, acceptanceCount: n };
  const body = { schemaVersion: 1, stage: 'launch-prepared', dispatch: 'main-session', runId: 'r', args: { runId: 'r', maxAttemptsPerTicket: 1, plan: [item] } };
  const launch = { ...body, digest: digest(body) };
  const events = [{ type: 'dispatched', ticket: 'T-1', duty: 'exec', attempt: 1, mode: 'start' },
    { type: 'returned', agentId: 'a', agentType: 'x-exec', message: JSON.stringify({ outcome: 'done', blocked: false, progress: true, filesTouched: [] }) },
    { type: 'dispatched', ticket: 'T-1', duty: 'check', attempt: 1, mode: 'start' }, { type: 'returned', agentId: 'b', agentType: 'x-check', message: JSON.stringify(r) }];
  return { passed: 'pass', 'check-failed': 'fail', 'check-unproven': 'unproven', 'check-report-invalid': 'invalid' }[nextCall({ launch, events }).tickets[0].status];
}

test('the module, the count engine and the main-session gate judge the same clause lists the same way', async () => {
  for (const [name, r, n, expected] of FIXTURES) {
    assert.equal(ofModule(r, n), expected, `module: ${name}`);
    assert.equal(await ofEngine(r, n), expected, `engine: ${name}`);
    assert.equal(ofGate(r, n), expected, `gate: ${name}`);
  }
});

test('an acceptance count that is not a positive integer judges no report well formed', () => {
  for (const n of [undefined, 0, -1, 1.5, '2']) assert.ok(clauseVerdict(report(true, ok), n).invalid, String(n));
});
