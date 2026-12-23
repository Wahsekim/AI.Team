// A batch stopped during a call and resumed with the engine's resumeFromRunId: the engine replays the calls that finished
// and runs the stopped call again with a new agent, so the meter holds two agents for that call, the first never finished.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { settleBatch, markNotMetered } from '../src/router-worker/batch-settle.mjs';
import { afterBatch } from '../src/router-worker/batch-close.mjs';
import { RETURN_FILE } from '../src/router-worker/batch-files.mjs';
import { proposeLimits, changeLimits } from '../src/router-worker/switch.mjs';
import { loadRetryRules, inspectRetryJournal } from '../src/router-worker/retries.mjs';
import { meterOf } from './fixtures/router-worker/meter.mjs';
import { makeAgentImpl, makeBudget } from '../scripts/lib/workflow-harness.mjs';
import { refusal, ticket, live, engineRun, edits, codeReviewed, withRow, agentsOf } from './fixtures/router-worker/review.mjs';

// Exec and check of three tickets, then the Guardian: a figure of its own per call, so a row charged to another call shows.
const ENGINE = [11000, 6000, 12000, 7000, 13000, 8000, 5000];
const SETTLED = { tickets: [['TK-1', 17020], ['TK-2', 19020], ['TK-3', 21020]], ticketTokens: 57060, guardianTokens: 5010, totalTokens: 62070 };
const CALLS = [['TK-1', 'exec', 1, 'wf_1-exec0'], ['TK-1', 'check', 1, 'wf_1-check0'], ['TK-2', 'exec', 1, 'wf_1-exec1'], ['TK-2', 'check', 1, 'wf_1-check1'],
  ['TK-3', 'exec', 1, 'wf_1-exec2'], ['TK-3', 'check', 1, 'wf_1-check2'], [null, 'guard', null, 'wf_1-guard']];
// What the meter read of a stopped agent beside its tokens: the fixture's agents make one turn each.
const read = create => ({ cacheReadTokens: 0, turns: 1, firstTurn: { input: 10, cacheCreate: create, cacheRead: 0, output: 100 } });
const notMeasured = (b, measuredTokens, readings) => ({ code: 'OUTPUT_NOT_MEASURED', unit: 'output', spentTokens: null, measuredTokens, stopLine: b.stopLine, readings });
const NOT_THE_CALLS = /^The metered agents are not the calls of this run, in order$/;

// `spends`: whether the engine's meter counts the nth call of the run. `agents`: mock agents in the place of the default ones.
// `change`: the return that reaches after, made from the engine's.
async function closed(t, spends = () => true, agents = {}, change = result => result, limits = null) {
  const f = live(t), paths = ['src/a.js', 'src/b.js', 'src/c.js'], rules = loadRetryRules(f.common);
  if (limits) assert.equal(changeLimits({ ...f.common, limits, confirm: proposeLimits({ ...f.common, limits }).digest, atTerminal: true }).errors, undefined);
  const budget = makeBudget(), mock = makeAgentImpl({ ...agentsOf(f.commands), ...agents }); let calls = 0;
  const counted = (prompt, opts) => { if (spends(++calls)) budget.bump(100); return mock(prompt, opts); };
  const { open, result, guardianBrief } = await engineRun(f, paths.map((path, i) => ticket(`TK-${i + 1}`, [path])), edits(paths), {}, { worker: counted, verifier: counted, guardian: counted }, budget), after = afterBatch({ ...f.common, result: change(result) });
  assert.equal(after.errors, undefined, JSON.stringify(after.errors));
  const code = codeReviewed(f);
  return { rules, after, returnFile: join(f.root, RETURN_FILE), notMetered: () => markNotMetered({ ...f.common, reason: 'the transcripts are gone' }), stopLine: open.ceiling.stopLine, ledger: f.ledger, meter: options => withRow(meterOf({ ...f, open, guardianBrief }, ENGINE, options), code), settle: meter => settleBatch({ ...f.common, meter, rules }) };
}
const figures = settled => ({ tickets: settled.tickets.map(entry => [entry.ticket, entry.spentTokens]), ticketTokens: settled.run.ticketTokens, guardianTokens: settled.run.guardianTokens, totalTokens: settled.run.totalTokens });
const callsOf = settled => settled.calls.map(call => [call.ticket, call.duty, call.attempt, call.agentId]);

test('a run stopped in the third ticket\'s exec call and resumed settles on its real figures; the stopped call is a finding with its tokens', async t => {
  const b = await closed(t), meter = b.meter({ killed: [[4, 4, 4000]] });
  assert.equal(meter.subagents.find(row => row.agentId === 'wf_1-killed0').finished, false, 'the meter reads the stopped agent as not finished');
  const settled = b.settle(meter);
  assert.equal(settled.errors, undefined, JSON.stringify(settled.errors));
  assert.deepEqual(figures(settled), SETTLED, 'each ticket, the Guardian and the run settle as the same run without the stopped agent');
  assert.deepEqual(callsOf(settled), CALLS);
  assert.deepEqual(settled.findings, [{ code: 'CALL_ABANDONED', ticket: 'TK-3', duty: 'exec', attempt: 1, agentId: 'wf_1-killed0', tokens: 4010, ...read(4000), rerun: 'completed' },
    notMeasured(b, 800, [{ agentId: 'wf_1-killed0', reading: 'partial' }])]);
  assert.equal(settled.status, 'review', 'tokens spent outside any ticket\'s ledger are for the PM to see');
  const third = inspectRetryJournal({ journal: settled.ticketRecords[2].journal, rules: b.rules });
  assert.deepEqual(third.assignments.map(a => [a.assignmentId, a.outcome]), [['TK-3.exec.1', 'candidate'], ['TK-3.check.1', 'pass']], 'no attempt is invented for the stopped call');
  assert.deepEqual(settled.limits, []);
  assert.deepEqual(settled.upkeep.coaching.triggers, [{ code: 'BATCH_FINDINGS', detail: 'CALL_ABANDONED, OUTPUT_NOT_MEASURED' }]);
  assert.match(b.ledger(), /SETTLED \(review\): 57060 token\(s\) on 3 ticket\(s\) of \d+ authorized, Guardian 5010; .*findings: CALL_ABANDONED, OUTPUT_NOT_MEASURED;/);
});

test('a stopped check call and a stopped Guardian call, each run again, settle the same way', async t => {
  const b = await closed(t), settled = b.settle(b.meter({ killed: [[5, 5, 3000], [6, 6, 2000]] }));
  assert.equal(settled.errors, undefined, JSON.stringify(settled.errors));
  assert.deepEqual(figures(settled), SETTLED); assert.deepEqual(callsOf(settled), CALLS);
  assert.deepEqual([settled.run.runGate, settled.run.reasons], ['unknown', ['output-not-measured']], 'the Guardian settled is the one that finished; what the stopped agents spent is not known whole');
  assert.deepEqual(settled.findings, [{ code: 'CALL_ABANDONED', ticket: 'TK-3', duty: 'check', attempt: 1, agentId: 'wf_1-killed0', tokens: 3010, ...read(3000), rerun: 'completed' },
    { code: 'CALL_ABANDONED', ticket: null, duty: 'guard', attempt: null, agentId: 'wf_1-killed1', tokens: 2010, ...read(2000), rerun: 'completed' },
    notMeasured(b, 900, [{ agentId: 'wf_1-killed0', reading: 'partial' }, { agentId: 'wf_1-killed1', reading: 'partial' }])]);
  assert.equal(settled.status, 'review');
});

test('any other agent beyond the calls of the run is still refused, and the refusals leave the batch to settle', async t => {
  const b = await closed(t), edited = (options, change) => { const meter = b.meter(options); change(meter.subagents.find(row => row.agentId === 'wf_1-killed0')); return meter; };
  assert.match(refusal(b.settle(b.meter({ killed: [[6, 4, 4000]] }))).reason, NOT_THE_CALLS, 'an unfinished exec agent followed by the Guardian');
  assert.match(refusal(b.settle(edited({ killed: [[4, 4, 4000]] }, row => { row.finished = true; }))).reason, NOT_THE_CALLS, 'an extra agent that finished');
  assert.match(refusal(b.settle(edited({ killed: [[4, 4, 4000]] }, row => { row.finished = null; }))).reason, NOT_THE_CALLS, 'an extra agent not known to have finished');
  const short = b.meter({ killed: [[4, 4, 4000]] }); short.subagents = short.subagents.filter(row => !['wf_1-check1', 'wf_1-check2'].includes(row.agentId));
  assert.match(refusal(b.settle(short)).reason, NOT_THE_CALLS, 'two calls missing');
  const settled = b.settle(b.meter({ session: 'clean' }));
  assert.equal(settled.errors, undefined, JSON.stringify(settled.errors));
  assert.deepEqual([figures(settled), callsOf(settled), settled.findings], [SETTLED, CALLS, []], 'a run with no stopped call settles as before');
});

// The engine counted the Guardian alone: the six calls before it came from the log of the run that was stopped.
const REPLAYED = call => call > 6, spending = (meter, outputs) => ({ ...meter, subagents: meter.subagents.map((row, i) => row.workflowRunId ? { ...row, output: outputs(row, i) } : row) });
// The kit's meter read again after a change to one agent's transcript; the reviewer's row is no transcript of the fixture and is kept.
const METER = fileURLToPath(new URL('../scripts/measure-spawn.mjs', import.meta.url));
function remetered(meter, agentId, change) {
  change(meter.subagents.find(row => row.agentId === agentId).file);
  const run = spawnSync(process.execPath, [METER, meter.mainFile, '--json'], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  return { ...meter, subagents: [...JSON.parse(run.stdout).subagents, ...meter.subagents.filter(row => !row.workflowRunId)] };
}

test('a resumed run whose whole output, read from the transcripts, reached the stop line is blocked at settle, although the engine\'s gate never tripped', async t => {
  const b = await closed(t, REPLAYED), settled = b.settle(spending(b.meter(), row => row.agentId === 'wf_1-exec0' ? b.stopLine - 600 : 100));
  assert.equal(settled.errors, undefined, JSON.stringify(settled.errors));
  assert.deepEqual(settled.run.wholeOutput, { unit: 'output', spentTokens: b.stopLine, stopLine: b.stopLine, reached: true });
  assert.deepEqual([settled.run.runGate, settled.run.reasons, settled.status], ['blocked', ['output-stop-line-reached'], 'review']);
  assert.deepEqual(settled.findings, [{ code: 'OUTPUT_STOP_LINE_REACHED', unit: 'output', spentTokens: b.stopLine, stopLine: b.stopLine }]);
  assert.match(b.ledger(), /run gate blocked; .*findings: OUTPUT_STOP_LINE_REACHED;/);
});

test('a resumed run below the stop line settles clear with its whole output on record', async t => {
  const b = await closed(t, REPLAYED), settled = b.settle(b.meter());
  assert.deepEqual(settled.run.wholeOutput, { unit: 'output', spentTokens: 700, stopLine: b.stopLine, reached: false });
  assert.deepEqual([settled.run.runGate, settled.findings, settled.status], ['clear', [], 'clear']);
});

test('a call stopped before any result was logged counts in the whole output too: it blocks at the stop line, and below it the gate is not cleared', async t => {
  const b = await closed(t), settled = b.settle(b.meter({ killed: [[0, 0, 4000]] }));
  assert.deepEqual(settled.run.wholeOutput, { unit: 'output', spentTokens: null, measuredTokens: 800, stopLine: b.stopLine, reached: null });
  assert.equal(settled.run.runGate, 'unknown');
  const over = await closed(t), blocked = over.settle(spending(over.meter({ killed: [[0, 0, 4000]] }), row => row.agentId === 'wf_1-killed0' ? over.stopLine : 100));
  assert.deepEqual(blocked.run.wholeOutput, { unit: 'output', spentTokens: null, measuredTokens: over.stopLine + 700, stopLine: over.stopLine, reached: true });
  assert.deepEqual([blocked.run.runGate, blocked.findings.map(finding => finding.code)], ['blocked', ['CALL_ABANDONED', 'OUTPUT_STOP_LINE_REACHED', 'OUTPUT_NOT_MEASURED']]);
});

test('a replayed call whose transcript holds no assistant entry does not clear the stop line; the finding names the partial reading', async t => {
  const b = await closed(t, REPLAYED), settled = b.settle(remetered(b.meter(), 'wf_1-check1', file =>
    writeFileSync(file, readFileSync(file, 'utf8').split('\n').filter(line => !line.includes('"type":"assistant"')).join('\n'))));
  assert.equal(settled.errors, undefined, JSON.stringify(settled.errors));
  assert.deepEqual([settled.run.runGate, settled.run.reasons, settled.status], ['unknown', ['output-not-measured'], 'review']);
  assert.deepEqual(settled.findings, [notMeasured(b, 600, [{ agentId: 'wf_1-check1', reading: 'partial' }])]);
});

test('a stopped agent the journal started and the meter does not hold is a missing reading, whether or not the engine missed calls', async t => {
  for (const spends of [REPLAYED, undefined]) {
    const b = await closed(t, spends), settled = b.settle(remetered(b.meter({ killed: [[0, 0, 4000]] }), 'wf_1-killed0', file => rmSync(file)));
    assert.equal(settled.errors, undefined, JSON.stringify(settled.errors));
    assert.deepEqual([settled.run.runGate, settled.run.reasons, settled.status], ['unknown', ['output-not-measured'], 'review']);
    assert.deepEqual(settled.findings, [notMeasured(b, 700, [{ agentId: 'wf_1-killed0', reading: 'missing' }])]);
  }
});

test('a resumed run with a call whose output the meter does not give is not cleared, and a run the engine measured whole has no second reading', async t => {
  const b = await closed(t, REPLAYED), settled = b.settle(spending(b.meter(), row => row.agentId === 'wf_1-check1' ? undefined : 100));
  assert.deepEqual(settled.run.wholeOutput, { unit: 'output', spentTokens: null, measuredTokens: 600, stopLine: b.stopLine, reached: null });
  assert.deepEqual([settled.run.runGate, settled.run.reasons, settled.status], ['unknown', ['output-not-measured'], 'review']);
  const whole = await closed(t), plain = whole.settle(whole.meter());
  assert.equal('wholeOutput' in plain.run, false);
});

const unfinished = (meter, agentId) => ({ ...meter, subagents: meter.subagents.map(row => row.agentId === agentId ? { ...row, finished: false } : row) });

test('a stopped call whose second run did not finish either says so, and the batch stays in review', async t => {
  const b = await closed(t), settled = b.settle(unfinished(b.meter({ killed: [[5, 5, 3000]] }), 'wf_1-check2'));
  assert.equal(settled.errors, undefined, JSON.stringify(settled.errors));
  const cut = settled.findings.filter(finding => finding.code === 'CALL_ABANDONED');
  assert.deepEqual(cut.map(({ ticket, duty, attempt, agentId, rerun }) => ({ ticket, duty, attempt, agentId, rerun })), [{ ticket: 'TK-3', duty: 'check', attempt: 1, agentId: 'wf_1-killed0', rerun: 'not-completed' }]);
  assert.deepEqual([settled.status, settled.run.runGate], ['review', 'unknown']);
});

test('a call that was cut and never run again is a call of the run with no CALL_ABANDONED: its ticket did not pass, its spend is unknown and the batch is in review', async t => {
  let checks = 0; const pass = agentsOf(['echo verified-by-kit', 'pwd']).verifier;
  const b = await closed(t, undefined, { verifier: () => ++checks === 3 ? null : pass() }), settled = b.settle(unfinished(b.meter(), 'wf_1-check2'));
  assert.equal(settled.errors, undefined, JSON.stringify(settled.errors));
  assert.deepEqual(b.after.tickets.map(entry => entry.status), ['passed', 'passed', 'not-passed']);
  assert.deepEqual(settled.findings, []);
  assert.deepEqual([settled.status, settled.run.runGate, settled.run.reasons], ['review', 'unknown', ['ticket-gate-unknown:TK-3']]);
  assert.equal(settled.calls.find(call => call.agentId === 'wf_1-check2').finished, false);
});

test('a call cut twice in a row names for each cut the agent that ran the call next: the first rerun did not finish, the second did', async t => {
  const b = await closed(t), settled = b.settle(b.meter({ killed: [[4, 4, 4000], [4, 4, 3000]] }));
  assert.equal(settled.errors, undefined, JSON.stringify(settled.errors));
  assert.deepEqual(settled.findings.filter(finding => finding.code === 'CALL_ABANDONED').map(({ ticket, duty, attempt, agentId, rerun }) => [ticket, duty, attempt, agentId, rerun]),
    [['TK-3', 'exec', 1, 'wf_1-killed0', 'not-completed'], ['TK-3', 'exec', 1, 'wf_1-killed1', 'completed']]);
  assert.equal(settled.status, 'review');
});

const audit = (over = {}) => () => ({ runawayDetected: false, missedHaltRisk: false, budgetGateCorrect: false, droppedFixRetest: false, verdict: 'main-session-action-required', findings: [], newPatternCandidates: [], ...over });
const attentionOf = after => after.findings.find(finding => finding.code === 'GUARDIAN_ATTENTION');

test('after names the cause the engine gave for a budget gate it could not verify, and a run it measured whole has the finding it had', async t => {
  const resumed = await closed(t, REPLAYED, { guardian: audit() });
  assert.deepEqual(attentionOf(resumed.after), { code: 'GUARDIAN_ATTENTION', verdict: 'main-session-action-required', missedHaltRisk: false, budgetGateCorrect: false, budgetGateUnverified: 'resumed-run' });
  const odd = await closed(t, call => call !== 3, { guardian: audit() });
  assert.equal(attentionOf(odd.after).budgetGateUnverified, 'unknown');
  const whole = await closed(t, undefined, { guardian: audit() });
  assert.equal(JSON.stringify(attentionOf(whole.after)), JSON.stringify({ code: 'GUARDIAN_ATTENTION', verdict: 'main-session-action-required', missedHaltRisk: false, budgetGateCorrect: false }));
});

const batchFindings = settled => settled.upkeep.coaching.triggers.find(item => item.code === 'BATCH_FINDINGS')?.detail;
test('findings a resume alone caused stay in the settlement and make no coaching trigger; the upkeep names the codes left out', async t => {
  for (const guardian of [audit(), audit({ verdict: 'clean' })]) {
    const b = await closed(t, REPLAYED, { guardian }), settled = b.settle(b.meter());
    assert.equal(attentionOf(b.after).code, 'GUARDIAN_ATTENTION');
    assert.deepEqual([settled.upkeep.coaching.due, settled.upkeep.coaching.triggers], [false, []]);
    assert.deepEqual(settled.upkeep.coaching.leftOut.codes, ['GUARDIAN_ATTENTION']); assert.match(settled.upkeep.coaching.leftOut.reason, /resumed/);
  }
  const cut = await closed(t, REPLAYED, { guardian: audit() }), settled = cut.settle(cut.meter({ killed: [[6, 6, 2000]] }));
  assert.deepEqual(settled.findings.map(finding => finding.code), ['CALL_ABANDONED', 'OUTPUT_NOT_MEASURED']);
  assert.equal(batchFindings(settled), undefined, 'the only reading that is not whole is the cut agent');
  assert.deepEqual(settled.upkeep.coaching.leftOut.codes, ['GUARDIAN_ATTENTION', 'CALL_ABANDONED', 'OUTPUT_NOT_MEASURED']);
  const other = await closed(t, REPLAYED, { guardian: audit() }), mixed = other.settle(spending(other.meter({ killed: [[6, 6, 2000]] }), row => row.agentId === 'wf_1-check1' ? undefined : 100));
  assert.equal(batchFindings(mixed), 'OUTPUT_NOT_MEASURED', 'a reading of an agent that was not cut still counts');
  assert.deepEqual(mixed.upkeep.coaching.leftOut.codes, ['GUARDIAN_ATTENTION', 'CALL_ABANDONED']);
});

test('a Guardian with any other ground, and a cause that is not a resume, still call the coach', async t => {
  for (const [spends, over] of [[REPLAYED, { missedHaltRisk: true }], [REPLAYED, { findings: ['the second ticket was dispatched twice'] }], [REPLAYED, { newPatternCandidates: ['a new pattern'] }],
    [REPLAYED, { budgetGateCorrect: true }], [call => call !== 3, {}], [undefined, {}]]) {
    const b = await closed(t, spends, { guardian: audit(over) }), settled = b.settle(b.meter());
    assert.equal(batchFindings(settled), 'GUARDIAN_ATTENTION', JSON.stringify(over)); assert.equal('leftOut' in settled.upkeep.coaching, false);
  }
});

test('a resumed batch marked not metered leaves the same codes out of its coaching trigger', async t => {
  const marked = (await closed(t, REPLAYED, { guardian: audit() })).notMetered();
  assert.equal(marked.errors, undefined, JSON.stringify(marked.errors));
  assert.equal(batchFindings(marked), undefined); assert.deepEqual(marked.upkeep.coaching.leftOut.codes, ['GUARDIAN_ATTENTION']);
});

const nothingLeftOut = (record, codes, message) => { assert.equal(record.errors, undefined, JSON.stringify(record.errors)); assert.equal(batchFindings(record), codes, message); assert.equal('leftOut' in record.upkeep.coaching, false, message); };
const GATE_TEXT = calls => `budget-gate-unverified:resumed-run: ${calls} call(s) not measured (the run was resumed and took these results from its log); loopSpent is a lower bound, and the whole spend is known only from the transcripts`;
const claiming = unmeasured => result => ({ ...result, budgetStatus: { ...result.budgetStatus, unmeasured }, guardian: { ...result.guardian, findings: [GATE_TEXT(unmeasured.calls)] } });
const firstTicket = change => result => ({ ...result, results: result.results.map((entry, i) => i === 0 ? { ...entry, ...change } : entry) });

test('a return that names a resume its own figures do not show leaves nothing out, metered or not', async t => {
  const resumed = calls => claiming({ calls, cause: 'resumed-run' });
  for (const [name, spends, change, unmetered = false] of [
    ['every call measured', undefined, resumed(6), true],
    ['fewer calls than the figures show', REPLAYED, resumed(5), true],
    ['more calls than the figures show', REPLAYED, resumed(7)],
    ['no call', undefined, resumed(0)],
    ['a count that is no number', REPLAYED, resumed('6')],
    ['a measured call before one that was not', call => call !== 3, resumed(1)],
    ['no measured call at all', () => false, resumed(7)],
    ['a figure of 0 for a call that reported', REPLAYED, result => firstTicket({ workerTokens: 0 })(resumed(5)(result))],
    ['no figure for a call that gave no report', REPLAYED, firstTicket({ verifier: null })]]) {
    const b = await closed(t, spends, { guardian: audit() }, change); assert.equal(attentionOf(b.after)?.code, 'GUARDIAN_ATTENTION', name);
    nothingLeftOut(b.settle(b.meter()), 'GUARDIAN_ATTENTION', name);
    if (!unmetered) continue;
    const other = await closed(t, spends, { guardian: audit() }, change); nothingLeftOut(other.notMetered(), 'GUARDIAN_ATTENTION', name);
  }
});

test('a Guardian finding is the engine\'s own only by its exact text, once, and the engine always writes it', async t => {
  const guardianOf = change => result => ({ ...result, guardian: { ...result.guardian, ...change(result.guardian) } });
  for (const [name, guardian, change] of [
    ['its own words after the budget prefix', audit({ findings: ['budget-gate-unverified:resumed-run: the second ticket was dispatched twice'] })],
    ['its own words after the verdict prefix', audit({ findings: ["guardian verdict 'clean' without all four flags hides a second dispatch"] })],
    ['the engine\'s text with words added', audit({ findings: [`${GATE_TEXT(6)}; a ticket was dispatched twice`] })],
    ['the engine\'s text of another count', audit({ findings: [GATE_TEXT(5)] })],
    ['the same engine text twice', audit({ findings: [GATE_TEXT(6)] })],
    ['no finding at all', audit(), guardianOf(() => ({ findings: [] }))],
    ['the verdict text with no such failure in the return', audit({ verdict: 'clean' }), result => ({ ...result, guardianConsistencyFailure: null })]]) {
    const b = await closed(t, REPLAYED, { guardian }, change); assert.equal(attentionOf(b.after)?.code, 'GUARDIAN_ATTENTION', name);
    nothingLeftOut(b.settle(b.meter()), 'GUARDIAN_ATTENTION', name);
  }
});

test('a meter that does not show the resume the return names leaves nothing out', async t => {
  const b = await closed(t, REPLAYED, { guardian: audit() });
  nothingLeftOut(b.settle(unfinished(b.meter({ killed: [[6, 6, 2000]] }), 'wf_1-check1')), 'GUARDIAN_ATTENTION, CALL_ABANDONED, OUTPUT_NOT_MEASURED', 'a call taken from the log whose agent did not finish');
  const late = await closed(t, call => call > 4, { guardian: audit() });
  nothingLeftOut(late.settle(late.meter({ killed: [[6, 6, 2000]] })), 'GUARDIAN_ATTENTION, CALL_ABANDONED, OUTPUT_NOT_MEASURED', 'a call cut after the resumed run had gone on');
});

test('a resumed run whose replayed ticket was retried is a resume too', async t => {
  let checks = 0; const pass = agentsOf(['echo verified-by-kit', 'pwd']).verifier;
  const b = await closed(t, call => call > 4, { guardian: audit(), verifier: () => ++checks === 1 ? { ...pass(), pass: false, summary: 'broken', failures: ['a test fails'] } : pass() }, undefined, { attemptsPerTicket: 2 });
  assert.equal(checks, 4);
  const marked = b.notMetered(); assert.equal(marked.errors, undefined, JSON.stringify(marked.errors));
  assert.deepEqual(marked.upkeep.coaching.leftOut?.codes, ['GUARDIAN_ATTENTION']);
});

test('a kept return whose digest cannot be computed does not stop --not-metered, and leaves nothing out', async t => {
  const b = await closed(t, REPLAYED, { guardian: audit() }), text = readFileSync(b.returnFile, 'utf8'), damaged = text.replace(/"loopSpent": ?\d+/, '"loopSpent": 1e999');
  assert.notEqual(damaged, text); writeFileSync(b.returnFile, damaged);
  const marked = b.notMetered();
  nothingLeftOut(marked, 'GUARDIAN_ATTENTION'); assert.equal(marked.stage, 'batch-not-metered'); assert.match(b.ledger(), /NOT METERED/);
});
