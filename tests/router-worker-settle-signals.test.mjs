// Settle records the kit's signals as of the batch it settles and turns the news into one coaching trigger (docs/kit-signals.md).
// Synthetic records only: the ids, paths and figures below are invented.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { settleBatch, markNotMetered } from '../src/router-worker/batch-settle.mjs';
import { loadRetryRules } from '../src/router-worker/retries.mjs';
import { SETTLE_FILE } from '../src/router-worker/batch-files.mjs';
import { WINDOW } from '../src/router-worker/signals.mjs';
import { meterOf } from './fixtures/router-worker/meter.mjs';
import { ticket, live, runBatch, edits, codeReviewed, withRow } from './fixtures/router-worker/review.mjs';
import { archived, writeArchive } from './fixtures/router-worker/archive.mjs';

// Exec and check of the one ticket, then the Guardian.
const ENGINE = [11000, 6000, 5000];
// Earlier runs opened long before the live batch.
const day = n => new Date(Date.UTC(2020, 0, 1) + n * 3600e3).toISOString();
const earlier = (n, options = {}) => archived({ runId: `rw-p${n}`, openedAt: day(n), ...options });
const notMetered = { id: 'not-metered', state: 'new', value: 1, bound: 0, since: 'rw-p0', reported: 1, detail: 'rw-p0' };

// One batch closed by after, reviewed and left in the team's root, settled again and again over the earlier runs each case writes.
async function closed(t, id = 'TK-1', findings) {
  const f = live(t), rules = loadRetryRules(f.common);
  if (findings !== undefined) writeFileSync(join(f.root, 'findings.json'), findings);
  const { open, guardianBrief } = await runBatch(f, [ticket(id, ['src/a.js'])], edits(['src/a.js']));
  const meter = withRow(meterOf({ ...f, open, guardianBrief }, ENGINE), codeReviewed(f));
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
    assert.match(upkeep.next.join('\n'), /Dispatch the Coach once with every trigger listed and the output of `bash kit\/scripts\/lessons-stats\.sh \.`, of `node kit\/scripts\/kit-signals\.mjs --instance \.` and of `node kit\/scripts\/finding\.mjs list --unadopted --instance \.` in its brief;/);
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

// A register with one adoption against `not-metered`; the ids, title and change are invented.
const register = signal => JSON.stringify({ schemaVersion: 1, items: [{ id: 'F-001', recordedAt: '2020-01-01T00:00:00.000Z', title: 'Sample batches go unmetered', foundBy: 'owner',
  firstSeen: { kind: 'owner-report', ref: 'a note' }, detection: { signal }, adoptions: [{ id: 'A-001', at: '2020-01-01T01:00:00.000Z', change: 'a sample change', signal, run: null }] }] });

test('settle records the effect of each adoption its batch sealed, the same when settled again after findings.json changed', async t => {
  const b = await closed(t, 'TK-1', register('not-metered'));
  b.history([earlier(0, { settlement: 'not-metered' })]);
  const { upkeep } = b.settle();
  assert.deepEqual(upkeep.effects, [{ adoption: 'A-001', finding: 'F-001', signal: 'not-metered', since: b.open.runId, fresh: 1, size: 2, before: 'open', now: 'open', verdict: 'pending',
    reason: '1 of 2 measurements of the signal are from after the adoption' }]);
  assert.equal(upkeep.effectsProblem, undefined);
  assert.deepEqual(fired(upkeep), [{ code: 'SIGNALS', detail: 'not-metered same: rw-p0' }], 'an effect adds no coaching trigger');
  assert.match(b.lastLine(), /; signals 1 news of 1 open; effects: pending 1\.$/);
  writeFileSync(join(b.f.root, 'findings.json'), register('review-rate'));
  rmSync(join(b.f.root, SETTLE_FILE));
  assert.deepEqual(b.settle().upkeep.effects, upkeep.effects, 'what the batch sealed as it opened, not findings.json now');
  rmSync(join(b.f.root, 'findings.json'));
  rmSync(join(b.f.root, SETTLE_FILE));
  assert.deepEqual(b.mark().upkeep.effects, upkeep.effects, 'a batch marked not metered records them too');
});

test('a batch that opened with a broken register is settled with the problem in place of its effects', async t => {
  const b = await closed(t, 'TK-1', '{ broken');
  b.history([]);
  const { upkeep } = b.settle();
  assert.equal(upkeep.effects, null);
  assert.match(upkeep.effectsProblem, /^the adoption reading of \S+ has a problem: findings\.json: /);
  assert.ok(Array.isArray(upkeep.signals), 'the signals are still computed');
  assert.ok(existsSync(join(b.f.root, SETTLE_FILE)), 'the settlement is written');
  assert.match(b.lastLine(), /; effects not computed: \S/);
});

test('a batch with no adoption records an empty list of effects and says nothing of them', async t => {
  const b = await closed(t);
  b.history([earlier(0, { settlement: 'not-metered' })]);
  const { upkeep } = b.settle();
  assert.deepEqual(upkeep.effects, []);
  assert.match(b.lastLine(), /; signals 1 news of 1 open\.$/);
});

test('when the signals cannot be computed, the effects are null with the same problem, and the line names it once', async t => {
  const b = await closed(t, 'TK-1', register('not-metered'));
  const odd = { afterTickets: [{ id: 'T-1', status: 'passed', review: { required: ['security'], because: 'not a list' } }] };
  b.history(Array.from({ length: 2 * WINDOW }, (_, i) => earlier(i, odd)));
  const { upkeep } = b.settle();
  assert.deepEqual([upkeep.signals, upkeep.effects, upkeep.effectsProblem], [null, null, upkeep.signalsProblem]);
  assert.match(b.lastLine(), /; signals not computed: [^;]*\.$/);
  assert.doesNotMatch(b.lastLine(), /effects/);
});
