// A --past repeated after its stop was passed is ignored by `close` and `finish`; any other value that names no live stop is refused.
import test from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, existsSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { transcriptOf, reportOf } from './fixtures/router-worker/review.mjs';
import { GATE, STRAY, HIGH, answered, briefOf, briefsMade, close, finish, pastIn, pastsIn, ready, returned, routed, running, said, bounded } from './fixtures/router-worker/chain.mjs';

const RECORD = 'reviews/passed-stops.jsonl';
const recorded = f => existsSync(join(f.root, RECORD)) ? f.read(RECORD).split('\n').filter(Boolean).map(line => JSON.parse(line)) : [];
const rewritten = (f, change) => writeFileSync(join(f.root, RECORD), recorded(f).map(line => `${JSON.stringify({ ...line, ...change })}\n`).join(''));
const ignored = (run, past) => { assert.ok(run.stdout.split('\n').some(line => line.includes(past) && /passed earlier.*ignored/.test(line)), said(run)); bounded(run); };
const refused = (run, past) => { assert.deepEqual([run.status, run.stdout], [2, ''], said(run)); assert.ok(run.stderr.includes(`--past ${past} names no stop of`), run.stderr); };

// A batch whose unfinished agent was passed at `measure`, so that `settle` is done.
async function settled(t) {
  const { f, runId } = await ready(t); running(f, 'one');
  const stop = finish(f, runId, '--review', `code=${answered(f)}`), past = pastIn(stop);
  assert.match(stop.stdout, /STOPPED at measure \(unfinished\)/, said(stop));
  const passed = finish(f, runId, '--past', past); assert.match(passed.stdout, /settle +done now/, said(passed));
  return { f, runId, past };
}
// A batch whose first brief had a failed command that was passed, and whose report was then judged.
async function briefPassed(t, change, external = false) {
  const { f, runId } = await returned(t, { commands: GATE, after: true }); if (external) routed(f); writeFileSync(join(f.base, 'gate-fails'), '');
  const past = pastIn(close(f)); assert.match(past, /^brief-code:/);
  const passed = close(f, '--past', past); assert.equal(passed.status, 0, said(passed));
  const made = briefOf(f); f.judge('code', transcriptOf(f, made, { report: change(reportOf(made)) }));
  return { f, runId, past };
}

test('a repeated --past for the meter, once settle is done, is ignored and finish goes on as without it', async t => {
  const { f, runId, past } = await settled(t), plain = finish(f, runId), again = finish(f, runId, '--past', past);
  assert.equal(again.status, plain.status, said(again)); assert.match(again.stdout, /settle +done earlier/); ignored(again, past);
  assert.doesNotMatch(plain.stdout, /ignored/);
});

test('a repeated --past for a verdict that resolve finalized is ignored', async t => {
  const { f, runId } = await ready(t), high = finish(f, runId, '--review', `code=${answered(f, HIGH('T-2'))}`), past = pastIn(high);
  const held = finish(f, runId, '--past', past); assert.match(held.stdout, /STOPPED at resolve \(held\)/, said(held));
  const again = finish(f, runId, '--past', past, ...pastsIn(held)); assert.match(again.stdout, /settle +done now/, said(again));
  const last = finish(f, runId, '--past', past, ...pastsIn(held)); assert.match(last.stdout, /settle +done earlier/, said(last));
});

test('a value no run of the batch passed is refused, alone and beside one that was passed', async t => {
  const { f, runId, past } = await settled(t), typo = 'measure:00000000';
  refused(finish(f, runId, '--past', typo), typo);
  refused(finish(f, runId, '--past', past, '--past', 'settle:00000000'), 'settle:00000000');
});

test('a value recorded for another run, or for the other chain, is refused', async t => {
  const { f, runId, past } = await settled(t), [line] = recorded(f);
  for (const change of [{ runId: 'run-other' }, { chain: 'close' }]) { rewritten(f, { ...line, ...change }); refused(finish(f, runId, '--past', past), past); }
  rewritten(f, line); ignored(finish(f, runId, '--past', past), past);
});

test('close ignores a value it passed for a brief that is judged, and that value does not pass the stop of the next brief', async t => {
  const accepted = await briefPassed(t, report => report), done = close(accepted.f, '--past', accepted.past);
  ignored(done, accepted.past);
  const { f, past } = await briefPassed(t, report => ({ ...report, items: [] })), stop = close(f, '--past', past);
  assert.equal(briefsMade(f), 2); assert.equal(stop.status, 2, said(stop)); assert.match(stop.stdout, /STOPPED at brief-code \(verification-failed\)/);
  ignored(stop, past); assert.notEqual(pastIn(stop), past); assert.doesNotMatch(stop.stdout, /--- prompt for/);
  assert.deepEqual(recorded(f).map(line => line.past), [past]);
});

test('with the external route on, a value passed for a judged brief dispatches no review on the next brief, made or found unclaimed', async t => {
  const { f, past } = await briefPassed(t, report => ({ ...report, items: [] }), true);
  for (const at of ['made', 'found']) {
    const stop = close(f, '--past', past);
    assert.equal(briefsMade(f), 2, at); assert.equal(stop.status, 2, said(stop)); assert.match(stop.stdout, /STOPPED at brief-code \(verification-failed\)/);
    ignored(stop, past); assert.notEqual(pastIn(stop), past); assert.doesNotMatch(stop.stdout, /--- prompt for/);
  }
  assert.match(close(f, '--past', pastIn(close(f))).stdout, /--- prompt for/, 'its own value sends it');
});

test('a passed stop is recorded once, and not by a command that refuses first', async t => {
  const { f, runId } = await returned(t, { files: STRAY }), past = pastIn(close(f));
  assert.deepEqual(recorded(f), []);
  refused(close(f, '--past', past, '--past', 'brief-code:00000000'), 'brief-code:00000000'); assert.deepEqual(recorded(f), []);
  for (let i = 0; i < 2; i++) { const run = close(f, '--past', past); assert.equal(run.status, 0, said(run)); assert.doesNotMatch(run.stdout, /ignored/); }
  const [{ at, ...line }, ...more] = recorded(f);
  assert.deepEqual([line, more], [{ runId, chain: 'close', past, why: 'after (finding)' }, []]); assert.ok(Number.isFinite(Date.parse(at)));
});

test('a damaged line in the record breaks neither the reading nor the next line', async t => {
  const { f, runId, past } = await settled(t), [line] = recorded(f);
  writeFileSync(join(f.root, RECORD), `null\n7\n{"runId":\n${JSON.stringify(line)}\n`); appendFileSync(join(f.root, RECORD), '{"runId":"cut');
  ignored(finish(f, runId, '--past', past), past);
  writeFileSync(join(f.root, RECORD), '{"runId":"cut'); refused(finish(f, runId, '--past', past), past);
  rmSync(join(f.root, `batches/${runId}/settlement.json`)); finish(f, runId, '--past', past);
  assert.deepEqual(f.read(RECORD).split('\n').map(text => text.includes(past)), [false, true, false]);
});
