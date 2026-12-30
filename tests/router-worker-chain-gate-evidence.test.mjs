// `close --session` on a run that was cut and resumed: the stop for the Guardian's finding shows what the transcripts say of the output gate.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { makeBudget } from '../scripts/lib/workflow-harness.mjs';
import { live, engineRun, agentsOf } from './fixtures/router-worker/review.mjs';
import { RETURN_FILE } from '../src/router-worker/batch-files.mjs';
import { digest } from '../src/loop/contracts.mjs';
import { meterOf } from './fixtures/router-worker/meter.mjs';
import { TWO, FILES, GATE, answered, bounded, close, finish, json, keep, pastIn, said, sessionOf } from './fixtures/router-worker/chain.mjs';

const RECORD = 'reviews/gate-evidence.jsonl', TOKENS = [5000, 6000, 7000, 8000, 5000], SESSION = '-fixture-team/sess';
const audit = () => ({ runawayDetected: false, missedHaltRisk: false, budgetGateCorrect: false, droppedFixRetest: false, verdict: 'main-session-action-required', findings: [], newPatternCandidates: [] });
const PINNED = `close RUN: STOPPED at after (finding): the records need your judgment
 after           done now: status review, passed 2 of 2; not passed none; 2 to commit; blockers none
  findings: {"code":"GUARDIAN_ATTENTION","verdict":"main-session-action-required","missedHaltRisk":false,"budgetGateCorrect":false,"budgetGateUnverified":"resumed-run"}
logs: .rw-chain/RUN/1/
command: node kit/scripts/rw-batch.mjs after BASE/RESULT.json --instance . --receipt
full output: .rw-chain/RUN/1/01-after.out and .err
read the record: rw-batch-after.json
continue, once you have decided:
  node kit/scripts/rw-batch.mjs close BASE/RESULT.json --instance . --observer 'Fixture PM' --coverage attended --past after:DIGEST8
exit 2
`;
const recorded = f => existsSync(join(f.root, RECORD)) ? f.read(RECORD).split('\n').filter(Boolean).map(line => JSON.parse(line)) : [];
const gateLines = run => run.stdout.split('\n').filter(line => line.includes('output gate'));
const metered = (f, runId) => { const folder = join(f.root, '.rw-chain', runId); return readdirSync(folder).filter(n => existsSync(join(folder, n, 'METER.json'))).length; };

// `replayed`: how many calls came from the log of the run that was cut. `killed`: as meterOf takes it. `outputs`: the output of an agent, by its id.
async function resumed(t, { replayed = 2, killed = [], outputs = () => null, commands } = {}) {
  const f = live(t, commands ? { commands } : {}), budget = makeBudget(), good = agentsOf(f.commands); let calls = 0;
  const counted = agent => () => { if (++calls > replayed) budget.bump(100); return agent(); };
  const ran = await engineRun(f, TWO, FILES, {}, { worker: counted(good.worker), verifier: counted(good.verifier), guardian: counted(audit) }, budget);
  keep(f, ran);
  const { open, guardianBrief } = ran, meter = options => meterOf({ ...f, open, guardianBrief }, TOKENS, { session: SESSION, killed, ...options });
  meter(); const folder = join(sessionOf(f), 'subagents/workflows/wf_1'), stopLine = open.ceiling.stopLine;
  for (const name of readdirSync(folder).filter(name => name.endsWith('.jsonl') && name !== 'journal.jsonl')) {
    const output = outputs(/^agent-(.+)\.jsonl$/.exec(name)[1], stopLine), file = join(folder, name);
    if (output !== null) writeFileSync(file, readFileSync(file, 'utf8').replace('"output_tokens":100', `"output_tokens":${output}`));
  }
  return { f, runId: open.runId, stopLine, folder, meter, close: (...more) => close(f, '--session', sessionOf(f), ...more) };
}
const stoppedAtFinding = run => { assert.equal(run.status, 2, said(run)); assert.match(run.stdout, /STOPPED at after \(finding\)/, said(run)); bounded(run); };
const gateOf = f => { const lines = recorded(f); assert.equal(lines.length, 1); return lines[0].gate; };

test('without --session the stop, the line it prints and the records are those of before', async t => {
  const { f, runId } = await resumed(t), run = close(f), { digest } = json(f, 'rw-batch-after.json'), short = digest.slice(7, 15);
  stoppedAtFinding(run);
  assert.equal(run.stdout.replaceAll(runId, 'RUN').replaceAll(f.base, 'BASE').replaceAll(short, 'DIGEST8'), PINNED);
  assert.deepEqual([recorded(f), metered(f, runId)], [[], 0]);
  assert.equal(close(f, '--past', pastIn(run)).status, 0); assert.deepEqual([recorded(f), metered(f, runId)], [[], 0]);
});

test('below the stop line the figures are shown and recorded, and close still stops', async t => {
  const { f, runId, stopLine, close } = await resumed(t), run = close();
  stoppedAtFinding(run);
  assert.deepEqual(gateOf(f), { outputTokens: 500, stopLine, reached: false, complete: true, dispatchedAfter: 0 });
  assert.deepEqual(gateLines(run), [`  output gate, by the transcripts: 500 output tokens, below the stop line of ${stopLine}`]);
  const [{ stage, runId: of, afterDigest }] = recorded(f);
  assert.deepEqual([stage, of, afterDigest], ['gate-evidence', runId, json(f, 'rw-batch-after.json').digest]);
  assert.match(run.stdout, /continue, once you have decided:\n +node .* close .*--session .*--past after:/);
});

test('over the stop line the calls started after it are counted, the Guardian left out, and the stop is the same one', async t => {
  const { f, stopLine, close: closing } = await resumed(t, { outputs: (id, line) => id === 'wf_1-exec0' ? line : null }), run = closing();
  stoppedAtFinding(run);
  assert.deepEqual(gateOf(f), { outputTokens: stopLine + 400, stopLine, reached: true, complete: true, dispatchedAfter: 3 });
  assert.match(gateLines(run)[0], new RegExp(`${stopLine + 400} output tokens, at or over the stop line of ${stopLine}; 3 call\\(s\\) were started after the line was reached`));
  assert.equal(pastIn(run), pastIn(close(f)));
});

test('a line reached by the last call alone, or by the Guardian, had no call after it', async t => {
  for (const last of ['wf_1-check1', 'wf_1-guard']) {
    const { f, close } = await resumed(t, { outputs: (id, line) => id === last ? line : null }); stoppedAtFinding(close());
    assert.deepEqual([gateOf(f).reached, gateOf(f).dispatchedAfter], [true, 0], last);
  }
});

test('a cut or a refused agent makes the figures a lower bound, and the line names it', async t => {
  for (const [cut, outputTokens] of [[[2, 2, 4000], 600], [[2, 2, 0, 'refused'], 500]]) {
    const { f, stopLine, close } = await resumed(t, { killed: [cut] }), run = close(); stoppedAtFinding(run);
    assert.deepEqual(gateOf(f), { outputTokens, stopLine, reached: null, complete: false, dispatchedAfter: null, notWhole: [{ agentId: 'wf_1-killed0', reading: 'partial' }] });
    assert.match(gateLines(run)[0], new RegExp(`at least ${outputTokens} output tokens, stop line ${stopLine}; whether it was reached is not known, since the output of wf_1-killed0 is not known whole`));
  }
});

test('a lower bound that reaches the line says so, with the calls that are certain to have come after it', async t => {
  const { f, stopLine, close } = await resumed(t, { killed: [[2, 2, 4000]], outputs: (id, line) => id === 'wf_1-check0' ? line : null }), run = close(); stoppedAtFinding(run);
  assert.deepEqual(gateOf(f), { outputTokens: stopLine + 500, stopLine, reached: true, complete: false, dispatchedAfter: 3, notWhole: [{ agentId: 'wf_1-killed0', reading: 'partial' }] });
  assert.match(gateLines(run)[0], /at least \d+ output tokens, at or over the stop line of \d+; at least 3 call\(s\) were started after the line was reached.*wf_1-killed0/);
});

test('with no finding of a resumed run nothing is metered, whatever --session names', async t => {
  const { f, runId } = await resumed(t, { replayed: 0 }), run = close(f, '--session', join(f.base, 'nowhere')); stoppedAtFinding(run);
  assert.match(run.stdout, /GUARDIAN_ATTENTION/);
  assert.deepEqual([recorded(f), metered(f, runId), gateLines(run)], [[], 0, []]);
});

test('a folder that is not of this run, or that is not there, gives the reason, and the stop is as without it', async t => {
  const { f, folder } = await resumed(t), plain = close(f);
  const guard = join(folder, 'agent-wf_1-guard.jsonl'), text = readFileSync(guard, 'utf8'); writeFileSync(guard, text.replace(/Loop config: runId=[^,]+, /, 'Loop config: runId=another-run, '));
  for (const [session, reason] of [[sessionOf(f), /no evidence.*no Guardian transcript names it/], [join(f.base, 'nowhere'), /no evidence.*does not exist/]]) {
    const run = close(f, '--session', session); stoppedAtFinding(run);
    assert.equal(gateLines(run).length, 1); assert.match(gateLines(run)[0], reason);
    assert.deepEqual([pastIn(run), recorded(f)], [pastIn(plain), []]);
  }
  writeFileSync(guard, text); stoppedAtFinding(close(f, '--session', sessionOf(f))); assert.equal(recorded(f).length, 1, 'a failed reading does not stand in the way of a later one');
});

test('a --past printed before there was evidence passes the same stop, and the figures are shown and recorded beside it', async t => {
  const { f, stopLine, close: closing } = await resumed(t, { outputs: (id, line) => id === 'wf_1-exec0' ? line : null }), past = pastIn(close(f)), run = closing('--past', past);
  assert.equal(run.status, 0, said(run)); assert.match(run.stdout, /its stop \(finding\) was passed/); bounded(run);
  assert.match(gateLines(run)[0], new RegExp(`at or over the stop line of ${stopLine}`)); assert.equal(gateOf(f).reached, true);
});

test('every close reads the transcripts again, and a reading it already recorded is not recorded twice', async t => {
  const { f, runId, close } = await resumed(t), first = close(), again = close('--past', pastIn(first)); assert.equal(again.status, 0, said(again));
  assert.deepEqual(gateLines(again).map(line => line.trim()), gateLines(first).map(line => line.trim())); assert.deepEqual([recorded(f).length, metered(f, runId)], [1, 2]);
});

test('the figures shown are never those of the record: a line that was changed, sealed again, cut or made unreadable changes neither them nor the stop', async t => {
  const { f, stopLine, close } = await resumed(t); close();
  const [{ digest: _, ...body }] = recorded(f), sealed = change => { const line = { ...body, ...change }; return JSON.stringify({ ...line, digest: digest(line) }); };
  writeFileSync(join(f.root, RECORD), [f.read(RECORD).trim().replace('"outputTokens":500', '"outputTokens":1'), sealed({ gate: { ...body.gate, outputTokens: 100, stopLine: 50, complete: false } }), sealed({ gate: null }),
    '{"value":1e999}', 'null', '{"cut'].join('\n'));
  const run = close(); stoppedAtFinding(run);
  assert.deepEqual(gateLines(run).map(line => line.trim()), [`output gate, by the transcripts: 500 output tokens, below the stop line of ${stopLine}`]);
});

test('settle reads the same folder to the same figures', async t => {
  const { f, runId, close } = await resumed(t, { killed: [[2, 2, 4000]] });
  assert.equal(close('--past', pastIn(close())).status, 0);
  const stop = finish(f, runId, '--review', `code=${answered(f)}`); assert.match(stop.stdout, /STOPPED at measure \(unfinished\)/, said(stop));
  finish(f, runId, '--past', pastIn(stop));
  const { run: { wholeOutput }, findings } = json(f, `batches/${runId}/settlement.json`), { outputTokens, stopLine, reached, notWhole } = gateOf(f);
  assert.deepEqual({ measuredTokens: outputTokens, stopLine, reached }, { measuredTokens: wholeOutput.measuredTokens, stopLine: wholeOutput.stopLine, reached: wholeOutput.reached });
  assert.deepEqual(notWhole, findings.find(finding => finding.code === 'OUTPUT_NOT_MEASURED').readings);
});

test('a later stop of the same close does not repeat the figures as its own reason', async t => {
  const { f, close } = await resumed(t, { commands: GATE }), past = pastIn(close()); writeFileSync(join(f.base, 'gate-fails'), '');
  const run = close('--past', past); assert.match(run.stdout, /STOPPED at brief-code \(verification-failed\)/, said(run));
  assert.equal(gateLines(run).length, 1, said(run)); assert.match(gateLines(run)[0], /500 output tokens/); bounded(run);
});

test('a kept return that was changed gives the reason and no figures', async t => {
  const { f, close: closing } = await resumed(t); close(f); const file = join(f.root, RETURN_FILE);
  writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), note: 'added' }));
  const run = closing(); assert.match(gateLines(run)[0], /no evidence.*return kept for this batch is missing or was changed/, said(run)); assert.deepEqual(recorded(f), []);
});
