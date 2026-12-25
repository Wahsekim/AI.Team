// No further attempt is proposed for a ticket with a verification command that never ended in the batch, by the hook's log alone.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { AFTER_FILE } from '../src/router-worker/batch-files.mjs';
import { LIMITS_PROPOSAL } from '../src/router-worker/batch-limits.mjs';
import { exitEntry } from '../src/router-worker/command-exit.mjs';
import { LOG_FILE } from '../src/router-worker/write-boundary.mjs';
import { afterBatch } from './fixtures/router-worker/standing-team.mjs';
import { live, ticket, engineRun, checker, COMMANDS } from './fixtures/router-worker/review.mjs';

const [SUITE, OTHER] = COMMANDS, NOTE = /never ended within the 600 s limit of the checker's call in this batch/;

// A batch of two tickets whose first failed its check, closed again for each report of the checker and each log of its runs.
async function failedOnce(t, own = {}) {
  const f = live(t), { open, result } = await engineRun(f, [ticket('T-1', ['src/a.js'], own), ticket('T-2', ['src/b.js'])], {}, {}, checker(1));
  const wrapper = open.args.plan[0].verifierAgentType, start = Date.parse(open.openedAt) + 1000, at = seconds => new Date(start + seconds * 1000).toISOString();
  // Each run: [command, seconds until its call returned, the exit recorded, other fields of the exit line].
  const logOf = runs => runs.flatMap(([command, seconds, exit, extra = {}], i) => [{ at: at(0), tool: 'Bash', agentType: wrapper, agentId: `k${i}`, decision: 'approve', command, toolUseId: `call-${i}` },
    ...(seconds === null ? [] : [{ at: at(seconds), tool: 'Bash', agentType: wrapper, agentId: `k${i}`, event: 'exit', toolUseId: `call-${i}`, exit, ...extra }])]);
  const closeWith = (report, runs, more = {}) => {
    writeFileSync(join(f.root, LOG_FILE), logOf(runs).map(line => `${JSON.stringify(line)}\n`).join('')); rmSync(join(f.root, LIMITS_PROPOSAL), { force: true });
    if (existsSync(join(f.root, AFTER_FILE))) writeFileSync(join(f.root, AFTER_FILE), JSON.stringify({ stage: 'batch-closing', runId: open.runId, claimedAt: '2000-01-01T00:00:00.000Z' }));
    const [first, second] = result.results, closed = afterBatch({ ...f.common, result: { ...result, results: [{ ...first, verifier: { ...first.verifier, ...report }, ...more }, second] } });
    assert.equal(closed.errors, undefined, JSON.stringify(closed.errors));
    return { attempts: closed.limits.filter(entry => entry.limit === 'attemptsPerTicket'), next: closed.next.join('\n'), file: existsSync(join(f.root, LIMITS_PROPOSAL)) };
  };
  return closeWith;
}
// The exit fields the hook records for a checker's call.
const hooked = input => { const { exit, interrupted } = exitEntry({ input: { tool_name: 'Bash', tool_use_id: 'c', agent_type: 'demo-check', ...input }, boundary: null, at: 'now' }); return { exit, ...(interrupted && { interrupted }) }; };
const ranWith = exitCode => ({ commandsRun: [{ command: SUITE, exitCode }, { command: OTHER, exitCode: 0 }], clauses: [{ clause: 1, verdict: 'fail', evidence: SUITE }] });
const REST = [[OTHER, 1, 0], [OTHER, 1, 0]], STOPPED = [SUITE, 601, null];
const KEPT = [{ limit: 'attemptsPerTicket', observed: 1, current: 1, proposal: { attemptsPerTicket: 2 }, tickets: ['T-1'] }];

test('a ticket with a listed command that never ended in the batch gets no further attempt proposed, whatever its report says', async t => {
  const closeWith = await failedOnce(t);
  for (const [why, report, runs, more] of [
    ['a rejected report that says the command ended', { pass: true, commandsRun: [{ command: SUITE, exitCode: 2 }, { command: SUITE, exitCode: 0 }, { command: OTHER, exitCode: 0 }] }, [STOPPED, STOPPED, ...REST], { verifierGroundingFailure: 'pass=true but nonzero exitCode' }],
    ['a failed clause about something else', { ...ranWith(1), clauses: [{ clause: 1, verdict: 'fail', evidence: 'src/a.js:3' }] }, [STOPPED, ...REST]],
    ['killed at the limit', ranWith(143), [[SUITE, 601, 143], ...REST]],
  ]) {
    const { attempts: [entry, ...others], next, file } = closeWith(report, runs, more);
    assert.deepEqual([entry.observed, entry.current, entry.proposal, entry.tickets, others], [1, 1, null, ['T-1'], []], why);
    assert.match(entry.note, NOTE, why); assert.ok(entry.note.includes(SUITE), why); assert.ok(!entry.note.includes(OTHER), why);
    assert.equal(file, false, why); assert.doesNotMatch(next, /A change of limits is proposed/, why);
  }
});

test('a further attempt is proposed as before when the log does not show that a listed command never ended', async t => {
  const closeWith = await failedOnce(t);
  for (const [why, report, runs] of [
    ['one run stopped, another passed', ranWith(1), [STOPPED, [SUITE, 5, 0], ...REST]],
    ['one run stopped, another failed', ranWith(1), [STOPPED, [SUITE, 20, 1], ...REST]],
    ['a slow run that ended by itself with a failure', ranWith(1), [[SUITE, 700, 1], ...REST]],
    ['killed well inside the limit', ranWith(143), [[SUITE, 40, 143], ...REST]],
    ['a person interrupted the run', ranWith(1), [[SUITE, 650, null, { interrupted: true }], ...REST]],
    ['a call interrupted and not reported as failed', ranWith(1), [[SUITE, 601, null, hooked({ hook_event_name: 'PostToolUse', tool_response: { stdout: '', interrupted: true } })], ...REST]],
    ['no exit line', ranWith(1), [[SUITE, null], ...REST]],
    ['one run stopped, another with no exit line', ranWith(1), [STOPPED, [SUITE, null], ...REST]],
    ["another agent's stopped call under the same call id", ranWith(1), [[SUITE, 20, 1], [OTHER, 600, null, { toolUseId: 'call-0' }], ...REST]],
    ...[124, 126, 127].map(exit => [`the report claims exit ${exit} for a command the log shows ended`, ranWith(exit), [[SUITE, 20, 1], ...REST]]),
  ]) {
    const { attempts, file } = closeWith(report, runs);
    assert.deepEqual(attempts, KEPT, why); assert.equal(file, true, why);
  }
});

test('a command that never ended keeps the proposal of a ticket that does not list it', async t => {
  const closeWith = await failedOnce(t, { verificationCommands: [OTHER] });
  assert.deepEqual(closeWith(ranWith(1), [STOPPED, ...REST]).attempts, KEPT);
});
