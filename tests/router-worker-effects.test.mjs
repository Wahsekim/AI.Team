// The effect of an adoption (docs/kit-signals.md, "Effect of an adoption"): whether the signal an adoption targeted recovered,
// from the adoptions each batch sealed as it opened. Synthetic records only: the ids, titles and figures below are invented.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { effectsOf } from '../src/router-worker/effects.mjs';
import { WINDOW, historyOf, seriesOf, signalsOf } from '../src/router-worker/signals.mjs';
import { adoptionReading } from '../src/router-worker/dispatch-reading.mjs';
import { BATCH_FILE } from '../src/router-worker/batch-files.mjs';
import { archived, call } from './fixtures/router-worker/archive.mjs';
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

test('open before, with measurements in the window from before the adoption: pending, counted in measurements', () => {
  assert.deepEqual(effects(adoptedAfterBreach(WINDOW)), { effects: [{ adoption: 'A-001', finding: 'F-001', signal: 'not-metered', since: 'rw-001', fresh: WINDOW - 1, size: WINDOW,
    before: 'open', now: 'open', verdict: 'pending', reason: `${WINDOW - 1} of ${WINDOW} measurements of the signal are from after the adoption` }] });
});

test('open before and every measurement from after the adoption, quiet: recovered, with no reason', () => {
  assert.deepEqual(effects(adoptedAfterBreach(WINDOW + 1)).effects, [{ adoption: 'A-001', finding: 'F-001', signal: 'not-metered', since: 'rw-001', fresh: WINDOW, size: WINDOW,
    before: 'open', now: 'quiet', verdict: 'recovered' }]);
});

test('open before and every measurement from after the adoption, open: not recovered', () => {
  const [effect] = effects(adoptedAfterBreach(WINDOW + 1, { breached: () => true })).effects;
  assert.deepEqual([effect.before, effect.now, effect.fresh, effect.size, effect.verdict, effect.reason], ['open', 'open', WINDOW, WINDOW, 'not-recovered', undefined]);
});

test('an adoption recorded before any breach is unknown: the signal was not open before it', () => {
  const [effect] = effects(adoptedAfterBreach(WINDOW + 2, { breached: n => n === 2 })).effects;
  assert.deepEqual([effect.since, effect.before, effect.now, effect.verdict, effect.reason], ['rw-001', 'quiet', 'open', 'unknown', 'the signal was not open before the adoption']);
  const [first] = effects(adoptedAfterBreach(3, { from: 0 })).effects;
  assert.deepEqual([first.since, first.before, first.verdict, first.reason], ['rw-000', null, 'unknown', 'no run before the adoption']);
});

test('a signal the kit does not compute, or cannot read at the last run, is unknown with the reason', () => {
  const [missing] = effects(adoptedAfterBreach(3, { signal: 'no-such-signal' })).effects;
  assert.deepEqual([missing.before, missing.now, missing.fresh, missing.size, missing.verdict, missing.reason], ['unknown', 'unknown', null, null, 'unknown', 'the kit computes no signal no-such-signal']);
  const [unread] = effects(adoptedAfterBreach(3, { signal: 'first-pass-rate' })).effects;
  assert.deepEqual([unread.now, unread.verdict], ['unknown', 'unknown']);
  assert.match(unread.reason, /^3 business runs/, 'the signal\'s own reason');
});

test('a dynamic signal id the history never produced is unknown: rows of a duty or a context key exist once seen', () => {
  const [effect] = effects(adoptedAfterBreach(3, { signal: 'context-budget:gone' })).effects;
  assert.deepEqual([effect.now, effect.verdict, effect.reason], ['unknown', 'unknown', 'the kit computes no signal context-budget:gone']);
});

// Coach dispatches 1-5 at 100 tokens and 6-10 at 1000 open `tokens-per-dispatch:coach`; later ones cost 100.
const coachUpTo = last => ({ dispatches: { coach: Array.from({ length: last }, (_, i) => ({ entry: i + 1, tokens: i >= 5 && i < 10 ? 1000 : 100 })), auditor: [] } });
const coachRuns = lasts => runs(lasts.length, n => ({ readings: { ...coachUpTo(lasts[n]), ...(n >= 1 ? listed(adoption('tokens-per-dispatch:coach')) : {}) } }));

test('runs with no new Coach dispatch since the adoption mature nothing: pending with 0 fresh, until the window holds only new dispatches', () => {
  const [stale] = effects(coachRuns(Array(2 * WINDOW).fill(10))).effects;
  assert.deepEqual([stale.before, stale.now, stale.fresh, stale.size, stale.verdict, stale.reason], ['open', 'open', 0, WINDOW, 'pending', `0 of ${WINDOW} measurements of the signal are from after the adoption`]);
  const [partly] = effects(coachRuns([10, 10, 12])).effects;
  assert.deepEqual([partly.fresh, partly.verdict], [2, 'pending']);
  const [matured] = effects(coachRuns([10, 10, 10, 15])).effects;
  assert.deepEqual([matured.fresh, matured.size, matured.now, matured.verdict], [WINDOW, WINDOW, 'quiet', 'recovered']);
});

test('a dispatch reading that lost its entries before the adoption does not make old dispatches fresh', () => {
  const regressed = runs(3, n => ({ readings: { ...(n === 1 ? { dispatches: { coach: [], auditor: [] } } : coachUpTo(10)), ...(n >= 2 ? listed(adoption('tokens-per-dispatch:coach')) : {}) } }));
  const [effect] = effects(regressed).effects;
  assert.deepEqual([effect.before, effect.now, effect.fresh, effect.verdict], ['open', 'open', 0, 'pending']);
});

test('a long dispatch log before the adoption is judged, not refused for its length', () => {
  const long = { dispatches: { coach: Array.from({ length: 100_000 }, (_, i) => ({ entry: i + 1, tokens: 100 })), auditor: [] } };
  const [effect] = effects(runs(3, n => ({ readings: { ...long, ...(n >= 2 ? listed(adoption('tokens-per-dispatch:coach')) : {}) } }))).effects;
  assert.equal(effect.fresh, 0);
});

test('a signal id that names a property of every object is still a signal the kit does not compute', () => {
  const [effect] = effects(adoptedAfterBreach(3, { signal: 'constructor' })).effects;
  assert.deepEqual([effect.before, effect.now, effect.verdict], ['unknown', 'unknown', 'unknown']);
});

test('a duty row counts only the runs that called the duty', () => {
  // Runs 0-9 call exec (100, then 1000 tokens), which opens the signal at run 9; from run 10, only every other run calls it.
  const make = n => ({ calls: n < 2 * WINDOW ? [call('T-1', 'exec', n < WINDOW ? 100 : 1000)] : n % 2 === 0 ? [call('T-1', 'exec', 100)] : [],
    ...(n >= 2 * WINDOW ? { readings: listed(adoption('tokens-per-ticket-exec')) } : {}) });
  const [some] = effects(runs(2 * WINDOW + 5, make)).effects;
  assert.deepEqual([some.before, some.fresh, some.size, some.verdict], ['open', 3, WINDOW, 'pending']);
  const [all] = effects(runs(2 * WINDOW + 9, make)).effects;
  assert.deepEqual([all.fresh, all.size, all.now, all.verdict], [WINDOW, WINDOW, 'quiet', 'recovered']);
});

const context = (tokens, budget = 1000) => ({ context: { sets: [{ key: 'pm', tokens, budget }] } });
test('a row that reads the last run only matures after one run', () => {
  const plan = [context(1200), context(900)];
  const [effect] = effects(runs(2, n => ({ readings: { ...plan[n], ...(n === 1 ? listed(adoption('context-budget:pm')) : {}) } }))).effects;
  assert.deepEqual([effect.before, effect.fresh, effect.size, effect.now, effect.verdict], ['open', 1, 1, 'quiet', 'recovered']);
});

test('the baseline: open while the fold holds the signal open, even unread; unknown when it could not be read', () => {
  const at = plan => effects(runs(plan.length, n => ({ readings: { ...plan[n], ...(n === plan.length - 1 ? listed(adoption('context-budget:pm')) : {}) } }))).effects[0];
  const held = at([context(1200), { context: { problem: 'measure failed' } }, context(900)]);
  assert.deepEqual([held.before, held.verdict], ['open', 'recovered']);
  const unread = at([context(900), { context: { problem: 'measure failed' } }, context(1200)]);
  assert.deepEqual([unread.before, unread.verdict, unread.reason], ['unknown', 'unknown', 'the signal could not be read at the run before the adoption: the context reading of rw-001 has a problem: measure failed']);
  const unseen = at([{}, context(1200)]);
  assert.deepEqual([unseen.before, unseen.reason], ['unknown', 'the signal could not be read at the run before the adoption: the kit computes no signal context-budget:pm']);
});

test('an adoption missing from one later reading keeps the run that first sealed it as since', () => {
  const plan = [{}, listed(adoption('not-metered')), listed(), listed(adoption('not-metered'))];
  assert.equal(effects(runs(4, n => ({ ...(n === 0 ? { settlement: 'not-metered' } : {}), readings: plan[n] }))).effects[0].since, 'rw-001');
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
