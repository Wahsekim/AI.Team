// The effect of an adoption (docs/kit-signals.md, "Effect of an adoption"): whether the signal an adoption targeted recovered,
// from the adoptions each batch sealed as it opened. Synthetic records only: the ids, titles and figures below are invented.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { EFFECT_RUNS, effectsOf } from '../src/router-worker/effects.mjs';
import { WINDOW, historyOf, seriesOf, signalsOf } from '../src/router-worker/signals.mjs';
import { adoptionReading } from '../src/router-worker/dispatch-reading.mjs';
import { BATCH_FILE } from '../src/router-worker/batch.mjs';
import { archived } from './fixtures/router-worker/archive.mjs';
import { live, ticket, batchOf } from './fixtures/router-worker/review.mjs';

const day = n => new Date(Date.UTC(2030, 0, 1) + n * 3600e3).toISOString();
const adoption = (signal, id = 'A-001') => ({ id, finding: 'F-001', signal });
const listed = (...items) => ({ adoptions: { items } });
// Runs numbered in the order they opened; `make(n)` gives the options of run n.
const runs = (count, make = () => ({})) => Array.from({ length: count }, (_, n) => archived({ runId: `rw-${String(n).padStart(3, '0')}`, openedAt: day(n), ...make(n) }));
const effects = archive => effectsOf(historyOf(archive));
// Run 0 is settled as not metered, which opens `not-metered`; the adoption is sealed from run `from` on.
const adoptedAfterBreach = (count, { from = 1, breached = n => n === 0, signal = 'not-metered' } = {}) =>
  runs(count, n => ({ ...(breached(n) ? { settlement: 'not-metered' } : {}), ...(n >= from ? { readings: listed(adoption(signal)) } : {}) }));

test('the series holds every run of the fold, and signalsOf is its last step', () => {
  const history = historyOf(runs(WINDOW + 1, n => n === 0 ? { settlement: 'not-metered' } : {}));
  const series = seriesOf(history);
  assert.deepEqual(series.map(step => step.runId), history.map(run => run.runId));
  assert.deepEqual(series.at(-1).signals, signalsOf(history));
  assert.ok(series[0].open['not-metered'] && !series.at(-1).open['not-metered'], 'open after run 0, closed once it left the window');
  assert.ok(series.every(step => step.rows.includes('not-metered')));
  assert.deepEqual(seriesOf([]), []);
  assert.deepEqual(signalsOf([]), []);
});

test('open before, still inside the first EFFECT_RUNS runs since the adoption: pending', () => {
  assert.equal(EFFECT_RUNS, WINDOW);
  assert.deepEqual(effects(adoptedAfterBreach(EFFECT_RUNS)), { effects: [{ adoption: 'A-001', finding: 'F-001', signal: 'not-metered', since: 'rw-001', observed: EFFECT_RUNS - 1,
    before: 'open', now: 'open', verdict: 'pending', reason: `${EFFECT_RUNS - 1} of ${EFFECT_RUNS} known runs since the adoption: the signal's window still holds runs from before it` }] });
});

test('open before and quiet after EFFECT_RUNS known runs: recovered, with no reason', () => {
  assert.deepEqual(effects(adoptedAfterBreach(EFFECT_RUNS + 1)).effects, [{ adoption: 'A-001', finding: 'F-001', signal: 'not-metered', since: 'rw-001', observed: EFFECT_RUNS,
    before: 'open', now: 'quiet', verdict: 'recovered' }]);
});

test('open before and open after EFFECT_RUNS known runs: not recovered', () => {
  const [effect] = effects(adoptedAfterBreach(EFFECT_RUNS + 1, { breached: () => true })).effects;
  assert.deepEqual([effect.before, effect.now, effect.verdict, effect.reason], ['open', 'open', 'not-recovered', undefined]);
});

test('an adoption recorded before any breach is unknown: the signal was not open before it', () => {
  const [effect] = effects(adoptedAfterBreach(EFFECT_RUNS + 2, { breached: n => n === 2 })).effects;
  assert.deepEqual([effect.since, effect.before, effect.now, effect.verdict, effect.reason], ['rw-001', 'quiet', 'open', 'unknown', 'the signal was not open before the adoption']);
  const [first] = effects(adoptedAfterBreach(3, { from: 0 })).effects;
  assert.deepEqual([first.since, first.before, first.verdict, first.reason], ['rw-000', null, 'unknown', 'no run before the adoption']);
});

test('a signal the kit does not compute, or cannot read at the last run, is unknown with the reason', () => {
  const [missing] = effects(adoptedAfterBreach(3, { signal: 'no-such-signal' })).effects;
  assert.deepEqual([missing.before, missing.now, missing.observed, missing.verdict, missing.reason], ['unknown', 'unknown', 0, 'unknown', 'the kit computes no signal no-such-signal']);
  const [unread] = effects(adoptedAfterBreach(3, { signal: 'first-pass-rate' })).effects;
  assert.deepEqual([unread.now, unread.verdict], ['unknown', 'unknown']);
  assert.match(unread.reason, /^3 business runs/, 'the signal\'s own reason');
});

test('since is the first run that sealed the adoption; each effect follows the last run\'s order', () => {
  const archive = runs(3, n => ({ readings: n === 0 ? listed() : n === 1 ? listed(adoption('not-metered', 'A-002')) : listed(adoption('review-rate', 'A-003'), adoption('not-metered', 'A-002')) }));
  assert.deepEqual(effects(archive).effects.map(effect => [effect.adoption, effect.since]), [['A-003', 'rw-002'], ['A-002', 'rw-001']]);
});

test('a last run opened by an older kit has no effects; a problem or a malformed reading gives the problem', () => {
  assert.deepEqual(effects(runs(2, n => n === 0 ? { readings: listed(adoption('not-metered')) } : {})), { effects: [] });
  assert.deepEqual(effectsOf([]), { effects: [] });
  const lastWith = adoptions => effects(runs(2, n => n === 1 ? { readings: { adoptions } } : {}));
  assert.deepEqual(lastWith({ problem: 'findings.json: no items list' }), { effects: null, problem: 'the adoption reading of rw-001 has a problem: findings.json: no items list' });
  for (const odd of [{ items: 'none' }, { items: [{ id: 'A-001', finding: 'F-001' }] }, { items: [adoption('x'), adoption('y')] }, null, { items: [], extra: 1 }])
    assert.deepEqual(lastWith(odd), { effects: null, problem: 'the adoption reading of rw-001 is malformed' }, JSON.stringify(odd));
});

const temporary = t => { const dir = realpathSync(mkdtempSync(join(tmpdir(), 'adoption-reading-'))); t.after(() => rmSync(dir, { recursive: true, force: true })); return dir; };
const finding = (id, adoptions) => ({ id, recordedAt: '2030-01-01T00:00:00.000Z', title: `Sample problem ${id}`, foundBy: 'owner', firstSeen: { kind: 'owner-report', ref: 'a note' }, detection: null,
  adoptions: adoptions.map(([aid, signal]) => ({ id: aid, at: '2030-01-02T00:00:00.000Z', change: 'a sample change', signal, run: null })) });

test('the adoption reading lists every adoption of every finding in the record\'s order, or the problem of a broken register', t => {
  const root = temporary(t);
  assert.deepEqual(adoptionReading(root), { items: [] }, 'no findings.json');
  writeFileSync(join(root, 'findings.json'), JSON.stringify({ schemaVersion: 1, items: [finding('F-001', [['A-001', 'not-metered'], ['A-003', 'review-rate']]), finding('F-002', [['A-002', 'first-pass-rate']])] }));
  assert.deepEqual(adoptionReading(root), { items: [{ id: 'A-001', finding: 'F-001', signal: 'not-metered' }, { id: 'A-003', finding: 'F-001', signal: 'review-rate' }, { id: 'A-002', finding: 'F-002', signal: 'first-pass-rate' }] });
  writeFileSync(join(root, 'findings.json'), '{ broken');
  const broken = adoptionReading(root);
  assert.deepEqual(Object.keys(broken), ['problem']);
  assert.match(broken.problem, /^findings\.json/);
});

test('a batch that opens seals its adoption reading next to its other readings', async t => {
  const f = live(t);
  writeFileSync(join(f.root, 'findings.json'), JSON.stringify({ schemaVersion: 1, items: [finding('F-001', [['A-001', 'not-metered']])] }));
  const open = await f.before(batchOf(ticket('TK-1', ['src/a.js'])));
  assert.equal(open.errors, undefined, JSON.stringify(open.errors));
  assert.deepEqual(JSON.parse(readFileSync(join(f.root, BATCH_FILE), 'utf8')).readings.adoptions, { items: [{ id: 'A-001', finding: 'F-001', signal: 'not-metered' }] });
});
