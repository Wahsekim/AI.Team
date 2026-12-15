// Settle records the kit's signals as of the batch it settles and turns the news into one coaching trigger (docs/kit-signals.md).
// Synthetic records only: the ids, paths and figures below are invented.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { settleBatch, markNotMetered } from '../src/router-worker/batch-settle.mjs';
import { loadRetryRules } from '../src/router-worker/retries.mjs';
import { SETTLE_FILE } from '../src/router-worker/batch.mjs';
import { WINDOW } from '../src/router-worker/signals.mjs';
import { meterOf } from './fixtures/router-worker/meter.mjs';
import { ticket, live, runBatch, edits } from './fixtures/router-worker/review.mjs';
import { archived, writeArchive } from './fixtures/router-worker/archive.mjs';

// Exec and check of the one ticket, then the Guardian.
const ENGINE = [11000, 6000, 5000];
// Earlier runs opened long before the live batch.
const day = n => new Date(Date.UTC(2020, 0, 1) + n * 3600e3).toISOString();
const earlier = (n, options = {}) => archived({ runId: `rw-p${n}`, openedAt: day(n), ...options });
const notMetered = { id: 'not-metered', state: 'new', value: 1, bound: 0, since: 'rw-p0', reported: 1, detail: 'rw-p0' };

// One batch closed by after and left in the team's root, settled again and again over the earlier runs each case writes.
async function closed(t, id = 'TK-1') {
  const f = live(t), rules = loadRetryRules(f.common);
  const { open, guardianBrief } = await runBatch(f, [ticket(id, ['src/a.js'])], edits(['src/a.js']));
  const meter = meterOf({ ...f, open, guardianBrief }, ENGINE);
  const history = runs => { rmSync(join(f.root, 'batches'), { recursive: true, force: true }); rmSync(join(f.root, SETTLE_FILE), { force: true }); writeArchive(f.root, runs); };
  const done = record => { assert.equal(record.errors, undefined, JSON.stringify(record.errors)); return record; };
  return { f, open, history,
    settle: (extra = {}) => done(settleBatch({ ...f.common, meter, rules, ...extra })),
    mark: () => done(markNotMetered({ ...f.common, reason: 'transcripts gone' })),
    lastLine: () => f.ledger().trim().split('\n').at(-1) };
}
const fired = upkeep => upkeep.coaching.triggers.filter(trigger => trigger.code === 'SIGNALS');
const stateOf = (upkeep, id) => upkeep.signals.find(signal => signal.id === id)?.state ?? null;

test('settle records the signals as of its batch, and fires one SIGNALS trigger for the news only', async t => {
  const b = await closed(t);

  await t.test('an open signal no earlier settlement recorded is news: a team that upgrades is told once', () => {
    b.history([earlier(0, { settlement: 'not-metered' })]);
    const { upkeep } = b.settle();
    assert.deepEqual(upkeep.signals.find(signal => signal.id === 'not-metered'), { ...notMetered, state: 'same' });
    assert.ok(upkeep.signals.some(signal => signal.state === 'unknown'), 'signals it cannot read are recorded');
    assert.deepEqual(fired(upkeep), [{ code: 'SIGNALS', detail: 'not-metered same: rw-p0' }]);
    assert.equal(upkeep.coaching.due, true);
    assert.match(upkeep.next.join('\n'), /Dispatch the Coach once with every trigger listed and the output of `bash kit\/scripts\/lessons-stats\.sh \.` and of `node kit\/scripts\/kit-signals\.mjs --instance \.` in its brief;/);
    assert.match(b.lastLine(), /; signals 1 news of 1 open\.$/);
    assert.deepEqual(JSON.parse(readFileSync(join(b.f.root, SETTLE_FILE), 'utf8')).upkeep, upkeep, 'sealed in the settlement');
  });

  await t.test('settled again, the batch records the same signals and the same trigger', () => {
    b.history([earlier(0, { settlement: 'not-metered' })]);
    const first = b.settle().upkeep;
    rmSync(join(b.f.root, SETTLE_FILE));
    const again = b.settle().upkeep;
    assert.deepEqual([again.signals, fired(again)], [first.signals, fired(first)]);
  });

  await t.test('an open signal an earlier settlement recorded is not news, nor is one unknown', () => {
    b.history([earlier(0, { settlement: 'not-metered', upkeep: { signals: [notMetered] } })]);
    const { upkeep } = b.settle();
    assert.equal(stateOf(upkeep, 'not-metered'), 'same');
    assert.deepEqual(fired(upkeep), []);
    assert.match(b.lastLine(), /; signals 0 news of 1 open\.$/);
  });

  await t.test('what one settlement records, a later one reads as recorded: the team is told once', () => {
    b.history([earlier(0, { settlement: 'not-metered' })]);
    const first = b.settle().upkeep;
    assert.equal(fired(first).length, 1);
    b.history([earlier(0, { settlement: 'not-metered', upkeep: first })]);
    assert.deepEqual(fired(b.settle().upkeep), []);
    const unknownOnly = first.signals.map(signal => signal.id === 'not-metered' ? { ...signal, state: 'unknown' } : signal);
    b.history([earlier(0, { settlement: 'not-metered', upkeep: { signals: unknownOnly } })]);
    assert.equal(fired(b.settle().upkeep).length, 1, 'a settlement that could not read the signal told the Coach nothing');
  });

  await t.test('a cleared signal is not news', () => {
    b.history([earlier(0, { settlement: 'not-metered', upkeep: { signals: [notMetered] } }), ...Array.from({ length: WINDOW - 1 }, (_, i) => earlier(i + 1))]);
    const { upkeep } = b.settle();
    assert.equal(stateOf(upkeep, 'not-metered'), 'cleared');
    assert.deepEqual(fired(upkeep), []);
  });

  await t.test('a batch marked not metered records its signals: new when it opens the signal, worse when it adds to one', () => {
    b.history([]);
    const opened = b.mark().upkeep;
    assert.deepEqual(opened.signals.find(signal => signal.id === 'not-metered'), { id: 'not-metered', state: 'new', value: 1, bound: 0, since: b.open.runId, reported: 1, detail: b.open.runId });
    assert.deepEqual(fired(opened), [{ code: 'SIGNALS', detail: `not-metered new: ${b.open.runId}` }]);
    assert.match(b.lastLine(), /; signals 1 news of 1 open\.$/);
    b.history([earlier(0, { settlement: 'not-metered', upkeep: { signals: [notMetered] } })]);
    const worse = b.mark().upkeep;
    assert.equal(stateOf(worse, 'not-metered'), 'worse');
    assert.deepEqual(fired(worse), [{ code: 'SIGNALS', detail: `not-metered worse: rw-p0, ${b.open.runId}` }]);
  });

  await t.test('signals that cannot be computed cost nothing: the settlement is written with the problem in their place', () => {
    // A because that is not a list breaks the review rate once both sides of its comparison hold WINDOW runs.
    const odd = { afterTickets: [{ id: 'T-1', status: 'passed', review: { required: ['security'], because: 'not a list' } }] };
    b.history(Array.from({ length: 2 * WINDOW }, (_, i) => earlier(i, odd)));
    const settled = b.settle();
    assert.equal(settled.upkeep.signals, null);
    assert.match(settled.upkeep.signalsProblem, /is not a function/);
    assert.ok(existsSync(join(b.f.root, SETTLE_FILE)), 'the settlement is written');
    assert.deepEqual(fired(settled.upkeep), []);
    assert.match(b.lastLine(), /; signals not computed: \S/);
  });

  await t.test('settled from the team root before commit or from its archive after, the batch\'s own records count', () => {
    b.history([earlier(0, { settlement: 'not-metered' })]);
    const reasonOf = (upkeep, id) => upkeep.signals.find(signal => signal.id === id)?.reason;
    const inRoot = b.settle().upkeep;
    assert.match(reasonOf(inRoot, 'first-pass-rate'), /^2 business runs/, 'its return and after, read from the root');
    assert.equal(reasonOf(inRoot, 'tokens-per-ticket-exec'), undefined, 'before commit no record says what it committed');
    const committed = b.f.commit();
    assert.equal(committed.errors, undefined, JSON.stringify(committed.errors));
    rmSync(join(b.f.root, 'batches', b.open.runId, 'settlement.json'));
    const fromArchive = b.settle({ runId: b.open.runId }).upkeep;
    assert.match(reasonOf(fromArchive, 'tokens-per-ticket-exec'), /^1 metered business runs/, 'its commit, read from the archive, and its settlement about to be written');
    assert.deepEqual(fired(fromArchive), fired(inRoot));
  });
});

test('a smoke batch records no signals of its own and fires no SIGNALS trigger', async t => {
  const b = await closed(t, 'SMOKE-1');
  b.history([earlier(0, { settlement: 'not-metered' })]);
  const { upkeep } = b.settle();
  assert.deepEqual(upkeep.signals, []);
  assert.deepEqual(fired(upkeep), []);
});
