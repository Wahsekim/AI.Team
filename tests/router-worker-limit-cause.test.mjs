// Another attempt is proposed for a ticket whose check judged its work, never for one whose verification command was
// stopped at the limit of the checker's call or could not run.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { AFTER_FILE } from '../src/router-worker/batch-files.mjs';
import { LIMITS_PROPOSAL } from '../src/router-worker/batch-limits.mjs';
import { LOG_FILE } from '../src/router-worker/write-boundary.mjs';
import { afterBatch } from './fixtures/router-worker/standing-team.mjs';
import { live, ticket, engineRun, checker, COMMANDS } from './fixtures/router-worker/review.mjs';

const [SUITE, OTHER] = COMMANDS, NOTE = /was stopped at a time limit or could not run/;

// A batch of two tickets whose first failed its check, closed again for each report of the checker and each log of its runs.
async function failedOnce(t) {
  const f = live(t), { open, result } = await engineRun(f, [ticket('T-1', ['src/a.js']), ticket('T-2', ['src/b.js'])], {}, {}, checker(1));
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
  return { closeWith, runAs: command => `cd "${f.product}" && ${command}` };
}
const clause = evidence => ({ clauses: [{ clause: 1, verdict: 'fail', evidence }] });
const ranWith = exitCode => ({ commandsRun: [{ command: SUITE, exitCode }, { command: OTHER, exitCode: 0 }], ...clause(`${SUITE} did not pass`) });
// What the checker's brief asks for a command it did not see end: no entry in commandsRun, its name in the summary.
const unseen = (summary, evidence) => ({ commandsRun: [{ command: OTHER, exitCode: 0 }], summary, ...clause(evidence) });
const PASSED = [[SUITE, 5, 0], [OTHER, 1, 0], [OTHER, 1, 0]];

test('a check that failed on a command stopped at a time limit, or on one that could not run, proposes no further attempt and says why', async t => {
  const { closeWith, runAs } = await failedOnce(t);
  for (const [why, report, runs] of [
    ['no exit code after the 600 s of the call', ranWith(1), [[SUITE, 600, null], ...PASSED]],
    ['killed at the 600 s of the call', ranWith(143), [[SUITE, 601, 143], ...PASSED]],
    ['the timeout utility', ranWith(124), [[SUITE, 30, 124], ...PASSED]],
    ['not executable', ranWith(126), [[SUITE, 1, 126], ...PASSED]],
    ['not found', ranWith(127), [[SUITE, 1, 127], ...PASSED]],
    ['the command as the brief gives it, killed at the limit', { commandsRun: [{ command: runAs(SUITE), exitCode: 143 }, { command: runAs(OTHER), exitCode: 0 }], ...clause(runAs(SUITE)) }, [[SUITE, 601, 143], ...PASSED]],
    ['an entry with no exit code', { commandsRun: [{ command: runAs(SUITE) }, { command: OTHER, exitCode: 0 }], ...clause(SUITE) }, [[SUITE, 601, null], ...PASSED]],
    ['no entry, named in the summary', unseen(`${SUITE} did not end`, SUITE), [[SUITE, 601, null], ...PASSED]],
    ['no entry, named as the brief gives it', unseen(`\`${runAs(SUITE)}\` did not end`, `"${runAs(SUITE)}"`), [[SUITE, 601, null], ...PASSED]],
    ['no entry, named in the failed clause only', unseen('the suite did not end', `\`${SUITE}\` did not end`), [[SUITE, 601, null], ...PASSED]],
    ['no entry, named in square brackets', unseen(`[${SUITE}] did not end`, `[${SUITE}]`), [[SUITE, 601, null], ...PASSED]],
    ['no entry, named before a colon and in brackets', unseen(`${SUITE}: no result after 600 s.`, `the suite (${SUITE}) did not end`), [[SUITE, 601, null], ...PASSED]],
    ['no clause reported', { ...ranWith(127), clauses: undefined }, [[SUITE, 1, 127], ...PASSED]],
  ]) {
    const { attempts: [entry, ...others], next, file } = closeWith(report, runs);
    assert.deepEqual([entry.observed, entry.current, entry.proposal, entry.tickets, others], [1, 1, null, ['T-1'], []], why);
    assert.match(entry.note, NOTE, why); assert.ok(entry.note.includes(SUITE), why);
    assert.equal(file, false, why); assert.doesNotMatch(next, /A change of limits is proposed/, why);
  }
});

test('a check that judged the work, or whose records do not show the cause, proposes a further attempt as before', async t => {
  const { closeWith } = await failedOnce(t);
  for (const [why, report, runs, more] of [
    ['a test failed', ranWith(1), [[SUITE, 20, 1], ...PASSED]],
    ['a slow command that ended by itself with a failure', ranWith(1), [[SUITE, 700, 1], ...PASSED]],
    ['a killed command, well inside the limit', ranWith(143), [[SUITE, 40, 143], ...PASSED]],
    ['no exit line', ranWith(1), [[SUITE, null], ...PASSED]],
    ['a person interrupted the run', ranWith(1), [[SUITE, 650, null, { interrupted: true }], ...PASSED]],
    ['another failed run of the command ended', ranWith(1), [[SUITE, 600, null], [SUITE, 20, 1], ...PASSED]],
    ['another command of the ticket failed', { commandsRun: [{ command: SUITE, exitCode: 127 }, { command: OTHER, exitCode: 1 }], ...clause(SUITE) }, PASSED],
    ['a failed clause on something else', { ...ranWith(127), ...clause('src/a.js:3') }, PASSED],
    ["the command's name before a dot that is no end of sentence", { commandsRun: [{ command: 'jest', exitCode: 127 }], ...clause('jest.config.js:42 is wrong') }, PASSED],
    ["the command's name inside a path", { commandsRun: [{ command: 'jest', exitCode: 127 }], ...clause('src/jest.config.js:42') }, PASSED],
    ['a longer command that passed, named in brackets before a colon, beside the stopped one it contains', { commandsRun: [{ command: SUITE, exitCode: 124 }, { command: `${SUITE} -- --coverage`, exitCode: 0 }], ...clause(`(${SUITE} -- --coverage): coverage 52% below 80%`) }, PASSED],
    ['a longer command that passed, named in brackets before a full stop, beside the stopped one it contains', { commandsRun: [{ command: SUITE, exitCode: 124 }, { command: `${SUITE} -- --coverage`, exitCode: 0 }], ...clause(`(${SUITE} -- --coverage).: coverage 52% below 80%`) }, PASSED],
    ['a longer command that passed, named between marks the kit does not know, beside the stopped one it contains', { commandsRun: [{ command: SUITE, exitCode: 124 }, { command: `${SUITE} -- --coverage`, exitCode: 0 }], ...clause(`<${SUITE} -- --coverage>: coverage 52% below 80%`) }, PASSED],
    ["the command's name inside a longer command", { commandsRun: [{ command: SUITE, exitCode: 127 }, { command: `${SUITE} --unit`, exitCode: 0 }], ...clause(`${SUITE} --unit`) }, PASSED],
    ['a command of white space only', { commandsRun: [{ command: ' ', exitCode: 127 }], ...clause('src/a.js:3 is wrong') }, PASSED],
    ['a command of white space only, and no clause', { commandsRun: [{ command: ' ', exitCode: 127 }], clauses: undefined }, PASSED],
    ['a command not seen to end, with no stopped run in the log', unseen(`${SUITE} did not end`, SUITE), PASSED],
    ['an entry with no exit code, with no stopped run in the log', { commandsRun: [{ command: SUITE }, { command: OTHER, exitCode: 0 }], ...clause(SUITE) }, PASSED],
    ['a stopped run the report does not name', unseen('broken', 'src/a.js:3'), [[SUITE, 601, null], ...PASSED]],
    ['a command not seen to end, and a clause that failed on the work', unseen(`${SUITE} did not end`, 'src/a.js:3'), [[SUITE, 601, null], ...PASSED]],
    ["another agent's stopped call under the same call id", ranWith(1), [[SUITE, 20, 1], [OTHER, 600, null, { toolUseId: 'call-0' }], ...PASSED]],
    ['a report the engine rejected', { ...ranWith(127), pass: true }, [[SUITE, 1, 127], ...PASSED], { verifierGroundingFailure: 'pass=true but nonzero exitCode' }],
    ['no failed command', { commandsRun: COMMANDS.map(command => ({ command, exitCode: 0 })), ...clause(SUITE) }, [[SUITE, 600, null], ...PASSED]],
  ]) {
    const { attempts, file } = closeWith(report, runs, more);
    assert.deepEqual(attempts, [{ limit: 'attemptsPerTicket', observed: 1, current: 1, proposal: { attemptsPerTicket: 2 }, tickets: ['T-1'] }], why); assert.equal(file, true, why);
  }
});
