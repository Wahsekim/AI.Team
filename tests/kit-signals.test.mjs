// The kit's signals, read from the archived batches of a Router/Worker team (docs/kit-signals.md).
// Synthetic records only: the ids, paths and figures below are invented.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { CONTEXT_RISE, FIRST_PASS_DROP, METHOD_STREAK_BOUND, REVIEW_RISE, TOKEN_RISE, WINDOW, historyOf, kitsOf, newsOf, signalsOf, signalsTrigger } from '../src/router-worker/signals.mjs';
import { effectsOf, kitChangeOf } from '../src/router-worker/effects.mjs';
import { readArchive } from '../src/router-worker/measures.mjs';
import { archived, call, instanceWith, passed } from './fixtures/router-worker/archive.mjs';

const SCRIPT = fileURLToPath(new URL('../scripts/kit-signals.mjs', import.meta.url));
const day = n => new Date(Date.UTC(2030, 0, 1) + n * 3600e3).toISOString();
// Runs numbered in the order they opened; `make(n)` gives the options of run n.
const runs = (count, make = () => ({}), from = 0) => Array.from({ length: count }, (_, index) => {
  const n = from + index;
  return archived({ runId: `rw-${String(n).padStart(3, '0')}`, openedAt: day(n), ...make(n) });
});
// The signals after each run of the history, oldest first.
const timeline = archived => { const history = historyOf(archived); return history.map((_, k) => signalsOf(history.slice(0, k + 1))); };
const stateOf = (signals, id) => signals.find(signal => signal.id === id)?.state ?? null;
const states = (archived, id) => timeline(archived).map(signals => stateOf(signals, id));

const unverified = { committedTree: 'not-verified' };
const committedNothing = { aborted: true, made: ['T-1'] };

test('the fold opens a signal once, reports it worse, same, unknown while open, then cleared and gone', () => {
  const make = n => n === 0 || n === 1 ? unverified : n >= 2 && n < 2 + WINDOW ? committedNothing : {};
  const history = runs(2 + WINDOW + 3, make);
  const seen = states(history, 'unverified-commit');
  assert.deepEqual(seen.slice(0, 2), ['new', 'worse']);
  assert.deepEqual(seen.slice(2, 1 + WINDOW), Array(WINDOW - 1).fill('same'), 'still breached while an unverified run is in the window');
  assert.equal(seen[1 + WINDOW], 'unknown', 'a window of runs with no commit record says nothing');
  assert.deepEqual(seen.slice(2 + WINDOW), ['cleared', null, null]);
  const open = timeline(history);
  assert.deepEqual(open[1].find(signal => signal.id === 'unverified-commit'), { id: 'unverified-commit', state: 'worse', value: 2, bound: 0, since: 'rw-000', reported: 2, detail: 'rw-000, rw-001' });
  const unknown = open[1 + WINDOW].find(signal => signal.id === 'unverified-commit');
  assert.equal(unknown.since, 'rw-000', 'an open signal stays open while its reading is unknown');
  assert.equal(unknown.value, null);
  assert.match(unknown.reason, /\S{3}/);
});

test('a signal is worse only against the value it last reported as new or worse, not against a same', () => {
  const seen = states(runs(9, n => [0, 1, 2, 6, 7, 8].includes(n) ? unverified : {}), 'unverified-commit');
  assert.deepEqual(seen, ['new', 'worse', 'worse', 'same', 'same', 'same', 'same', 'same', 'same'], 'back at 3 after a dip to 2 is not news');
});

test('a comparison signal goes worse past its reported value by the margin that opened it, then clears', () => {
  const exec = n => n < WINDOW ? 100 : n < 2 * WINDOW ? 200 : n === 2 * WINDOW ? 1000 : 100;
  const seen = states(runs(4 * WINDOW, n => ({ calls: [call('T-1', 'exec', exec(n))] })), 'tokens-per-ticket-exec');
  assert.deepEqual(seen.slice(2 * WINDOW - 1, 2 * WINDOW + 1), ['new', 'worse']);
  const tail = seen.slice(2 * WINDOW + 1), cleared = tail.indexOf('cleared');
  assert.ok(cleared > 0 && tail.slice(0, cleared).every(state => state === 'same'), `same until cleared: ${tail}`);
  assert.ok(tail.slice(cleared + 1).every(state => state === null), 'reported cleared once');
});

test('a signal that was never open and cannot be read is unknown with a reason, never 0', () => {
  const [signals] = timeline(runs(1, () => ({ settlement: 'none', ...committedNothing })));
  const notMetered = signals.find(signal => signal.id === 'not-metered');
  assert.deepEqual({ ...notMetered, reason: typeof notMetered.reason }, { id: 'not-metered', state: 'unknown', value: null, bound: null, since: null, reported: null, detail: null, reason: 'string' });
  for (const id of ['method-not-selected', 'review-rate', 'first-pass-rate', 'unverified-commit']) assert.equal(stateOf(signals, id), 'unknown', id);
});

test('a quiet history reports no signal it could read', () => {
  const last = timeline(runs(2 * WINDOW, () => ({ methods: { check: 'method-a' }, calls: [call('T-1', 'exec', 100)] }))).at(-1);
  assert.deepEqual(last.filter(signal => signal.state !== 'unknown'), []);
});

test('an unverified commit with the PM exception reason is not a signal', () => {
  assert.deepEqual(states(runs(1, () => ({ ...unverified, exception: 'ran the suite on the commits: green' })), 'unverified-commit'), [null]);
});

test('runs settled as not metered in the window open a signal that clears when they leave it', () => {
  const seen = states(runs(1 + WINDOW, n => n === 0 ? { settlement: 'not-metered' } : {}), 'not-metered');
  assert.equal(seen[0], 'new');
  assert.equal(seen[WINDOW], 'cleared');
});

test('method-not-selected counts the latest batches where no ticket chose a method, skips unrecorded ones, and opens once', () => {
  const none = { methods: { check: 'none' } }, opens = METHOD_STREAK_BOUND + 1;
  const make = n => n === 0 ? { methods: { check: 'method-a' } } : n === 2 ? {} : n < opens + 4 ? none : { methods: { check: 'method-a', exec: 'none' } };
  const history = runs(opens + 5, make);
  const seen = states(history, 'method-not-selected');
  const opened = seen.indexOf('new');
  assert.equal(opened, opens + 1, 'the unrecorded batch is skipped, not counted');
  assert.deepEqual(seen.slice(opened + 1, opens + 4), Array(opens + 3 - opened).fill('same'), 'a longer streak is the same signal');
  assert.equal(seen[opens + 4], 'cleared');
  assert.equal(timeline(history)[opened].find(signal => signal.id === 'method-not-selected').value, opens);
  assert.equal(states(runs(2), 'method-not-selected')[1], 'unknown', 'no batch records methods');
});

test('tokens per committed ticket of a duty are judged in the window against all earlier metered runs', () => {
  const high = Math.ceil(100 * (1 + TOKEN_RISE)) + 10;
  const make = n => ({ calls: [call('T-1', 'exec', n < WINDOW ? 100 : high), call('T-1', 'check', 50), call(null, 'guard', 5)] });
  const history = runs(2 * WINDOW, make);
  const last = timeline(history).at(-1);
  assert.deepEqual(last.find(signal => signal.id === 'tokens-per-ticket-exec'), { id: 'tokens-per-ticket-exec', state: 'new', value: high, bound: Math.round(100 * (1 + TOKEN_RISE)), since: history.at(-1).runId, reported: high,
    detail: `${high} in the last ${WINDOW} metered runs that called exec against 100 over ${WINDOW} earlier` });
  assert.equal(stateOf(last, 'tokens-per-ticket-check'), null);
  assert.equal(stateOf(last, 'tokens-per-run-guard'), null);
  const short = timeline(runs(2 * WINDOW - 1, make)).at(-1).find(signal => signal.id === 'tokens-per-ticket-exec');
  assert.equal(short.state, 'unknown');
  assert.match(short.reason, /earlier/);
});

test('the Guardian runs once per run, so its tokens are judged per run and a smaller batch is not a rise', () => {
  const batch = (n, guard) => n < WINDOW ? { tickets: ['T-1', 'T-2', 'T-3'], calls: [call(null, 'guard', 30)] } : { calls: [call(null, 'guard', guard)] };
  assert.equal(stateOf(timeline(runs(2 * WINDOW, n => batch(n, 30))).at(-1), 'tokens-per-run-guard'), null);
  const risen = timeline(runs(2 * WINDOW, n => batch(n, 60))).at(-1).find(signal => signal.id === 'tokens-per-run-guard');
  assert.deepEqual([risen.state, risen.value, risen.bound], ['new', 60, Math.round(30 * (1 + TOKEN_RISE))]);
});

test('a duty is judged only over the runs that called it: one that first appears is unknown, not a rise from 0', () => {
  const make = n => ({ calls: [call('T-1', 'exec', 100), ...(n >= 2 * WINDOW - 2 ? [call(null, 'guard', 5)] : [])] });
  const guard = timeline(runs(2 * WINDOW, make)).at(-1).find(signal => signal.id === 'tokens-per-run-guard');
  assert.equal(guard.state, 'unknown');
  assert.match(guard.reason, /guard/);
  const restarted = runs(1, () => ({ calls: [call('T-1', 'exec', 100)], findings: [{ code: 'CALL_ABANDONED', ticket: 'T-1', duty: 'check', attempt: 1, agentId: 'a-old', tokens: 40 }] }));
  assert.equal(stateOf(timeline(restarted).at(-1), 'tokens-per-ticket-check'), 'unknown', 'a duty seen only in a restarted call has its row');
});

test('a run settled as not metered is not one of the metered runs the token signals compare', () => {
  const make = n => n === WINDOW ? { settlement: 'not-metered' } : { calls: [call('T-1', 'exec', 100)] };
  assert.equal(states(runs(2 * WINDOW, make), 'tokens-per-ticket-exec').at(-1), 'unknown');
});

test('the review rate is judged in the window against earlier runs, and names the causes that grew', () => {
  const flagged = id => ({ id, status: 'passed', review: { required: ['security'], because: [{ reviewer: 'security', trigger: 'kit.migration', path: 'db/m1.sql' }] } });
  const make = n => n < WINDOW ? {} : { afterTickets: [flagged('T-1')] };
  const signal = timeline(runs(2 * WINDOW, make)).at(-1).find(entry => entry.id === 'review-rate');
  assert.deepEqual({ state: signal.state, value: signal.value, bound: signal.bound }, { state: 'new', value: 1, bound: REVIEW_RISE });
  assert.match(signal.detail, /kit\.migration 0 -> 1/);
});

test('the review rate is worse only past its reported share by the rounded margin: 0.7 then 0.9 is the same', () => {
  // 0.7 + 0.2 is 0.8999999999999999 in floating point: compared unrounded, 0.9 would be worse.
  const flaggedPerRun = n => n < WINDOW ? 0 : n < 2 * WINDOW ? [3, 3, 3, 3, 2][n - WINDOW] : [4, 4, 4, 3, 3][n - 2 * WINDOW];
  const tickets = ['T-1', 'T-2', 'T-3', 'T-4'];
  const make = n => ({ tickets, afterTickets: tickets.map((id, i) => ({ id, status: 'passed', ...(i < flaggedPerRun(n) ? { review: { required: ['security'], because: [{ trigger: 'kit.migration' }] } } : {}) })) });
  const history = runs(3 * WINDOW, make), seen = states(history, 'review-rate'), last = timeline(history);
  assert.equal(seen[2 * WINDOW - 1], 'new');
  assert.equal(last[2 * WINDOW - 1].find(signal => signal.id === 'review-rate').value, 0.7);
  assert.deepEqual((({ value, reported }) => [value, reported])(last.at(-1).find(signal => signal.id === 'review-rate')), [0.9, 0.7], 'a same keeps the share it last reported');
  assert.deepEqual(seen.slice(2 * WINDOW), Array(WINDOW).fill('same'));
});

const signal = (id, state, since = 'rw-001', reported = 1) => ({ id, state, value: reported, bound: 0, since, reported, detail: `${id} detail` });

test('a signal is news when it is new or worse, or open and recorded by no earlier settlement', () => {
  const signals = [signal('a', 'new', 'rw-009'), signal('b', 'worse'), signal('c', 'same'), signal('d', 'same'), signal('e', 'same', 'rw-005'), signal('h', 'same', 'rw-001', 3),
    signal('i', 'same'), { ...signal('f', 'unknown'), reason: 'too few runs' }, signal('g', 'cleared')];
  const earlier = [null, undefined, [signal('c', 'new'), signal('e', 'same', 'rw-001'), signal('f', 'new'), signal('g', 'same'), { ...signal('i', 'unknown'), reason: 'too few runs' }],
    [signal('a', 'same', 'rw-009'), signal('b', 'new'), signal('h', 'worse', 'rw-001', 2), signal('i', 'cleared')]];
  assert.deepEqual(newsOf({ signals, earlier }).map(entry => entry.id), ['a', 'b', 'd', 'e', 'h', 'i'],
    'new and worse always; d recorded nowhere; e recorded only with another since, h only with another reported value, i only as unknown or cleared, which told the Coach nothing; never unknown or cleared');
  assert.deepEqual(newsOf({ signals, earlier: [] }).map(entry => entry.id), ['a', 'b', 'c', 'd', 'e', 'h', 'i']);
});

test('the news of a batch is one SIGNALS coaching trigger, and none without news', () => {
  assert.deepEqual(signalsTrigger([signal('a', 'new'), signal('b', 'same')]), { code: 'SIGNALS', detail: 'a new: a detail; b same: b detail' });
  assert.equal(signalsTrigger([]), null);
});

test('the first-pass rate is judged in the window against earlier runs, and names the recorded outcomes', () => {
  const make = n => n < WINDOW ? {} : { results: [{ ...passed('T-1'), attempts: 2 }] };
  const signal = timeline(runs(2 * WINDOW, make)).at(-1).find(entry => entry.id === 'first-pass-rate');
  assert.deepEqual({ state: signal.state, value: signal.value, bound: signal.bound }, { state: 'new', value: 0, bound: Math.round((1 - FIRST_PASS_DROP) * 100) / 100 });
  assert.match(signal.detail, /passed on attempt 2: 5/);
  assert.equal(states(runs(2 * WINDOW - 1, make), 'first-pass-rate').at(-1), 'unknown');
});

// The context reading each batch sealed when it opened; `[key, tokens, budget]` per set.
const measured = (...sets) => ({ readings: { context: { sets: sets.map(([key, tokens, budget]) => ({ key, tokens, budget })) } } });
const notMeasured = { readings: { context: { problem: 'RESULT: CONTEXT-MEASUREMENT-INCOMPLETE (1 required file(s) not found; totals above are partial)' } } };
const contextIds = signals => signals.map(signal => signal.id).filter(id => id.startsWith('context-budget:'));

test('a read set over its context budget is one signal: new, same, worse past CONTEXT_RISE, unknown without a reading, cleared once', () => {
  // 5% above the 1110 first reported is 1165.5: 1165 is the same signal, 1166 a worse one.
  assert.equal(CONTEXT_RISE, 0.05);
  const plan = [measured(['pm', 900, 1000]), measured(['pm', 1110, 1000]), measured(['pm', 1165, 1000]), measured(['pm', 1166, 1000]),
    notMeasured, {}, measured(['pm', 1166, 1000]), measured(['pm', 990, 1000]), measured(['pm', 990, 1000])];
  const history = runs(plan.length, n => plan[n]), seen = states(history, 'context-budget:pm');
  assert.deepEqual(seen, [null, 'new', 'same', 'worse', 'unknown', 'unknown', 'same', 'cleared', null]);
  const at = timeline(history).map(signals => signals.find(signal => signal.id === 'context-budget:pm'));
  assert.deepEqual(at[1], { id: 'context-budget:pm', state: 'new', value: 1110, bound: 1000, since: 'rw-001', reported: 1110, detail: at[1].detail });
  assert.match(at[1].detail, /1110 of 1000/);
  assert.equal(at[3].reported, 1166);
  assert.equal(at[4].since, 'rw-001', 'still open while the reading has a problem');
  assert.match(at[4].reason, /CONTEXT-MEASUREMENT-INCOMPLETE/);
  assert.match(at[5].reason, /no context reading/);
  assert.equal(at[6].reported, 1166, 'an unknown reading never moves the value last reported');
  assert.deepEqual(timeline(history).map(contextIds).flat().filter(id => id !== 'context-budget:pm'), [], 'one signal per key');
});

test('a set over budget that is no longer measured clears once, and a set that appears later opens its own signal', () => {
  const wrapper = 'wrapper:.claude/agents/sample-backend.md';
  const plan = [measured(['pm', 10, 100], [wrapper, 12000, 10000]), measured(['pm', 10, 100]), measured(['pm', 10, 100]), measured(['pm', 10, 100], ['duty:exec', 6000, 5000])];
  const history = runs(plan.length, n => plan[n]);
  assert.deepEqual(states(history, `context-budget:${wrapper}`), ['new', 'cleared', null, null]);
  assert.match(timeline(history)[1].find(signal => signal.id === `context-budget:${wrapper}`).detail, /no longer measured/);
  assert.deepEqual(states(history, 'context-budget:duty:exec'), [null, null, null, 'new']);
  assert.deepEqual(states(history, 'context-budget:pm'), [null, null, null, null], 'a set within budget is never reported');
});

test('a context reading with a set that is not a key, tokens and a budget is no reading: an open signal stays open', () => {
  const sealed = sets => ({ readings: { context: { sets } } });
  const once = { key: 'pm', tokens: 900, budget: 1000 };
  for (const sets of [[{ key: 'pm', budget: 1000 }], [{ key: 'pm', tokens: 'many', budget: 1000 }], [{ tokens: 1100, budget: 1000 }], [null], 'pm',
    [once, { ...once, tokens: 1200 }], [{ ...once, tokens: -1 }], [{ ...once, budget: 0 }]]) {
    const plan = [measured(['pm', 1100, 1000]), sealed(sets), measured(['pm', 1100, 1000])], history = runs(plan.length, n => plan[n]);
    assert.deepEqual(states(history, 'context-budget:pm'), ['new', 'unknown', 'same'], JSON.stringify(sets));
    assert.match(timeline(history)[1].find(signal => signal.id === 'context-budget:pm').reason, /rw-001 is malformed/);
  }
});

test('a context reading that holds a problem is never read for its sets, and exactly 5% more is the same signal', () => {
  const both = { readings: { context: { problem: 'the script failed', sets: [] } } };
  const plan = [measured(['pm', 1100, 1000]), both, measured(['pm', 1155, 1000]), measured(['pm', 1156, 1000])];
  assert.deepEqual(states(runs(plan.length, n => plan[n]), 'context-budget:pm'), ['new', 'unknown', 'same', 'worse']);
});

test('a history whose batches hold no context reading has no context-budget signal', () => {
  assert.deepEqual(timeline(runs(3)).flatMap(contextIds), []);
  assert.deepEqual(timeline(runs(2, () => notMeasured)).flatMap(contextIds), [], 'a key comes from a reading that measured it');
});

// The dispatch reading each batch sealed when it opened: the tokens of each completed Coach and Auditor dispatch, numbered from `from`.
const numbered = (tokens, from) => tokens.map((n, i) => ({ entry: from + i, tokens: n }));
const dispatched = ({ coach = [], auditor = [] }) => ({ readings: { dispatches: { coach: numbered(coach, 10), auditor: numbered(auditor, 100) } } });
const COACH = 'tokens-per-dispatch:coach', AUDITOR = 'tokens-per-dispatch:auditor';
const signalAt = (history, k, id) => timeline(history)[k].find(signal => signal.id === id);

test('a role whose last dispatches cost more than TOKEN_RISE above its earlier ones is one signal per role, read from the batch\'s own reading', () => {
  assert.deepEqual([WINDOW, TOKEN_RISE], [5, 0.5]);
  const earlier = [1000, 1000, 1000, 1000, 1000], dearer = [...earlier, 1600, 1600, 1600, 1600, 1600];
  const plan = [dispatched({ coach: [...earlier, 1000, 1000, 1000, 1000] }), dispatched({ coach: dearer }), dispatched({ coach: dearer }),
    dispatched({ coach: dearer.slice(0, 9) }), { readings: { dispatches: { problem: 'agents/lifecycle.md cannot be read (EACCES)' } } }, {},
    dispatched({ coach: dearer }), dispatched({ coach: [...dearer, 1000, 1000, 1000, 1000, 1000] }), dispatched({ coach: [...dearer, 1000, 1000, 1000, 1000, 1000] })];
  const history = runs(plan.length, n => plan[n]);
  assert.deepEqual(states(history, COACH), ['unknown', 'new', 'same', 'unknown', 'unknown', 'unknown', 'same', 'cleared', null]);
  const opened = signalAt(history, 1, COACH);
  assert.deepEqual({ ...opened, detail: null }, { id: COACH, state: 'new', value: 1600, bound: 1500, since: 'rw-001', reported: 1600, detail: null });
  assert.match(opened.detail, /\[015\] 1600, \[016\] 1600, \[017\] 1600, \[018\] 1600, \[019\] 1600/);
  assert.match(opened.detail, /1000 over 5 earlier/);
  assert.match(signalAt(history, 0, COACH).reason, /9 coach dispatches/);
  assert.match(signalAt(history, 3, COACH).reason, /9 coach dispatches/);
  assert.match(signalAt(history, 4, COACH).reason, /problem: agents\/lifecycle\.md cannot be read/);
  assert.match(signalAt(history, 5, COACH).reason, /rw-005 holds no dispatch reading/);
  assert.equal(signalAt(history, 5, COACH).since, 'rw-001', 'an open signal stays open while unknown');
  assert.deepEqual(states(history, AUDITOR), Array(plan.length).fill('unknown'), 'the Auditor row is its own');
});

test('exactly TOKEN_RISE above is in bounds, and worse is past the value last reported by the same margin', () => {
  const earlier = [1000, 1000, 1000, 1000, 1000], last = n => [...earlier, n, n, n, n, n];
  assert.deepEqual(states(runs(1, () => dispatched({ auditor: last(1500) })), AUDITOR), [null]);
  const plan = [dispatched({ auditor: last(1600) }), dispatched({ auditor: last(2400) }), dispatched({ auditor: last(2401) })];
  const history = runs(plan.length, n => plan[n]);
  assert.deepEqual(states(history, AUDITOR), ['new', 'same', 'worse']);
  assert.deepEqual(states(history, COACH), ['unknown', 'unknown', 'unknown']);
  assert.match(signalAt(history, 2, AUDITOR).detail, /\[105\] 2401/);
  // Half a token decides: 1502 is past half again 1001 (1501.5), and 2402 past half again 1601 (2401.5).
  assert.deepEqual(states(runs(1, () => dispatched({ auditor: [1001, 1001, 1001, 1001, 1001, 1502, 1502, 1502, 1502, 1502] })), AUDITOR), ['new']);
  const close = [dispatched({ auditor: last(1601) }), dispatched({ auditor: last(2402) })];
  assert.deepEqual(states(runs(close.length, n => close[n]), AUDITOR), ['new', 'worse']);
  // The mean is judged as shown, rounded to a token: 1501.2 after 1000.8 reads 1501 against a limit of 1501.2.
  assert.deepEqual(states(runs(1, () => dispatched({ auditor: [1000, 1001, 1001, 1001, 1001, 1501, 1501, 1501, 1501, 1502] })), AUDITOR), [null]);
});

test('a dispatch reading whose list is not rising entries with positive tokens is malformed: unknown, an open signal stays open', () => {
  const good = dispatched({ coach: [1000, 1000, 1000, 1000, 1000, 1600, 1600, 1600, 1600, 1600] }).readings.dispatches.coach;
  const sealed = coach => ({ readings: { dispatches: { coach, auditor: [] } } });
  for (const coach of [[...good.slice(0, 9), { ...good[9], tokens: 0 }], [...good.slice(0, 9), { ...good[9], entry: 18 }], [...good.slice(0, 9), { ...good[9], entry: '19' }],
    [...good.slice(0, 9), { ...good[9], tokens: 1600.5 }], [{ ...good[0], entry: 0 }, ...good.slice(1)], [...good.slice(0, 9), null], 'coach', null]) {
    const history = runs(3, n => n === 1 ? sealed(coach) : sealed(good));
    assert.deepEqual(states(history, COACH), ['new', 'unknown', 'same'], JSON.stringify(coach));
    assert.match(signalAt(history, 1, COACH).reason, /rw-001 is malformed/);
  }
});

test('the history is the trusted business runs in the order they opened, without smoke runs', () => {
  const late = archived({ runId: 'rw-a', openedAt: day(9) }), early = archived({ runId: 'rw-b', openedAt: day(1) });
  const smoke = archived({ runId: 'rw-c', openedAt: day(5), tickets: ['SMOKE-1'] });
  const untrusted = archived({ runId: 'rw-d', openedAt: day(6) });
  untrusted.records.batch = { state: 'unreadable' };
  assert.deepEqual(historyOf([late, early, smoke, untrusted]).map(run => run.runId), ['rw-b', 'rw-a']);
  const twin = archived({ runId: 'rw-0', openedAt: day(9) }), undated = archived({ runId: 'rw-e' });
  assert.deepEqual(historyOf([late, twin, early, undated]).map(run => run.runId), ['rw-b', 'rw-0', 'rw-a'], 'run id breaks a tie; a batch with no opening time has no place in the order');
});

test('the command prints the signals at the last run or at --as-of, with --json, and refuses what it cannot read', t => {
  const history = runs(3, n => n === 0 ? unverified : {});
  const root = instanceWith([...history, archived({ runId: 'rw-smoke', openedAt: day(1), tickets: ['SMOKE-1'] })]);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const run = (...args) => spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8' });
  const json = run('--instance', root, '--as-of', 'rw-000', '--json');
  assert.equal(json.status, 0, json.stderr);
  const record = JSON.parse(json.stdout);
  assert.equal(record.asOf, 'rw-000');
  assert.deepEqual(record.signals, signalsOf(historyOf(readArchive(root)).slice(0, 1)), '--as-of is the answer of the shorter history');
  assert.equal(stateOf(record.signals, 'unverified-commit'), 'new');
  const table = run('--instance', root);
  assert.equal(table.status, 0, table.stderr);
  assert.match(table.stdout, /^Signals as of rw-002 \(3 business runs\)/);
  assert.match(table.stdout, /unverified-commit\s+same\s+1\s+bound 0\s+since rw-000\s+rw-000/);
  assert.match(table.stdout, /first-pass-rate\s+unknown: /);
  assert.equal(run('--instance', join(root, 'absent')).status, 2);
  assert.equal(run('--instance', root, '--as-of', 'rw-999').status, 2);
  assert.equal(run('--instance', root, '--as-of', 'rw-smoke').status, 2, 'a smoke run is not in the history');
  const unlistable = mkdtempSync(join(tmpdir(), 'kit-signals-'));
  t.after(() => rmSync(unlistable, { recursive: true, force: true }));
  writeFileSync(join(unlistable, 'batches'), 'not a folder');
  const refused = run('--instance', unlistable);
  assert.deepEqual([refused.status, refused.stdout], [2, '']);
  assert.match(refused.stderr, /^kit-signals: the archive cannot be read: ENOTDIR/);
  assert.equal(run('--instance').status, 1);
  assert.equal(run('--instance', root, '--as-of').status, 1);
  assert.equal(run('--instance', root, '--csv').status, 1);
});

test('the command names every signal it read in bounds, so no signal is silently absent', t => {
  const root = instanceWith(runs(2 * WINDOW, () => ({ methods: { check: 'method-a' }, calls: [call('T-1', 'exec', 100)] })));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const run = (...args) => spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8' });
  const record = JSON.parse(run('--instance', root, '--json').stdout);
  assert.deepEqual(record.signals.filter(signal => ['review-rate', 'first-pass-rate'].includes(signal.id)), [], 'both read in bounds, so neither is a signal');
  assert.deepEqual(record.inBounds, ['method-not-selected', 'tokens-per-ticket-exec', 'unverified-commit', 'not-metered', 'review-rate', 'first-pass-rate']);
  const table = run('--instance', root);
  assert.equal(table.status, 0, table.stderr);
  assert.match(table.stdout, /^In bounds: method-not-selected, tokens-per-ticket-exec, unverified-commit, not-metered, review-rate, first-pass-rate$/m);
  const quiet = JSON.parse(run('--instance', root, '--as-of', 'rw-000', '--json').stdout);
  assert.ok(!quiet.inBounds.includes('review-rate') && quiet.signals.some(signal => signal.id === 'review-rate' && signal.state === 'unknown'), 'a row it cannot read is unknown, not in bounds');
});

test('the command prints the effect of each adoption the last run sealed after the signals, and puts them in --json', t => {
  const adopted = { readings: { adoptions: { items: [{ id: 'A-001', finding: 'F-001', signal: 'not-metered' }, { id: 'A-002', finding: 'F-001', signal: 'no-such-signal' }] } } };
  const root = instanceWith(runs(WINDOW + 1, n => ({ ...(n === 0 ? { settlement: 'not-metered' } : {}), ...(n > 0 ? adopted : {}) })));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const run = (...args) => spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8' });
  const table = run('--instance', root);
  assert.equal(table.status, 0, table.stderr);
  const lines = table.stdout.trimEnd().split('\n');
  assert.deepEqual(lines.slice(-3), ['Effects of adoptions as of rw-005', 'A-001  F-001  not-metered  recovered  since rw-001',
    'A-002  F-001  no-such-signal  unknown  since rw-001: the kit computes no signal no-such-signal']);
  const record = JSON.parse(run('--instance', root, '--json').stdout);
  assert.deepEqual(record.effects.map(effect => effect.verdict), ['recovered', 'unknown']);
  const quiet = instanceWith(runs(2));
  t.after(() => rmSync(quiet, { recursive: true, force: true }));
  assert.doesNotMatch(run('--instance', quiet).stdout, /Effects/, 'nothing printed without an adoption');
  assert.deepEqual(JSON.parse(run('--instance', quiet, '--json').stdout).effects, []);
  const broken = instanceWith(runs(2, n => n === 1 ? { readings: { adoptions: { problem: 'findings.json: no items list' } } } : {}));
  t.after(() => rmSync(broken, { recursive: true, force: true }));
  assert.match(run('--instance', broken).stdout, /\nEffects of adoptions not computed: the adoption reading of rw-001 has a problem: findings\.json: no items list\n$/);
  assert.equal(JSON.parse(run('--instance', broken, '--json').stdout).effectsProblem, 'the adoption reading of rw-001 has a problem: findings.json: no items list');
});

test('turns per call of a duty open a signal when they rise past the earlier runs, and only runs that hold turns count', () => {
  const turned = (n, turns) => ({ calls: [{ ...call('T-1', 'exec', 100), turns }, { ...call('T-1', 'check', 50), turns: 4 }] });
  const steady = runs(2 * WINDOW, n => turned(n, 10)), risen = runs(WINDOW, n => turned(n, 16), 2 * WINDOW);
  const last = timeline([...steady, ...risen]).at(-1), exec = last.find(signal => signal.id === 'turns-per-call-exec');
  assert.deepEqual([exec.state, exec.value, exec.bound], ['new', 16, 15]);
  assert.match(exec.detail, /^16 turns a call in the last 5 runs that hold the turns of their exec calls against 10 over 10 earlier$/);
  assert.equal(stateOf(last, 'turns-per-call-check'), null, 'a duty whose turns did not rise is no news');
  assert.equal(stateOf(timeline(steady).at(-1), 'turns-per-call-exec'), null);
  const old = runs(2 * WINDOW, () => ({ calls: [call('T-1', 'exec', 100)] }));
  assert.ok(!timeline(old).at(-1).some(signal => signal.id.startsWith('turns-per-call')), 'a history with no turns has no such row');
  const mixed = timeline([...old, ...runs(WINDOW, n => turned(n, 40), 2 * WINDOW)]).at(-1).find(signal => signal.id === 'turns-per-call-exec');
  assert.equal(mixed.state, 'unknown'); assert.match(mixed.reason, /^5 metered business runs that hold the turns of their exec calls/);
});

test('a restarted call adds its turns to its duty, and a run that holds the turns of only some of a duty\'s calls is left out', () => {
  const stopped = turns => [{ code: 'CALL_ABANDONED', ticket: 'T-1', duty: 'exec', attempt: 1, agentId: 'a-old', tokens: 40, turns }];
  const base = runs(2 * WINDOW, () => ({ calls: [{ ...call('T-1', 'exec', 100), turns: 10 }] }));
  const restarted = runs(WINDOW, () => ({ calls: [{ ...call('T-1', 'exec', 100), turns: 10 }], findings: stopped(8) }), 2 * WINDOW);
  assert.equal(timeline([...base, ...restarted]).at(-1).find(signal => signal.id === 'turns-per-call-exec').value, 18);
  const partial = runs(WINDOW, () => ({ calls: [{ ...call('T-1', 'exec', 100), turns: 99 }], findings: stopped(null) }), 2 * WINDOW);
  assert.equal(stateOf(timeline([...base, ...partial]).at(-1), 'turns-per-call-exec'), null, 'runs with a call of unknown turns are not in the figure: at 99 turns it would have opened');
});

test('turns are compared before rounding, and every duty with turns has its own row', () => {
  const perRun = [[2, 2], [2, 1], [2], [1], [1], [2], [3, 3], [3, 3], [2, 2], [2, 2], [2]];
  const close = runs(perRun.length, n => ({ calls: perRun[n].map((turns, i) => ({ ...call(`T-${i + 1}`, 'exec', 100), turns })), tickets: perRun[n].map((_, i) => `T-${i + 1}`) }));
  assert.deepEqual(states(close, 'turns-per-call-exec').slice(-2), ['new', 'same'], '22/9 is above 1.5 x 13/8 though both print as 2.44');
  const exact = [1, 1, 1, 1, 2, 1, 2, 2, 2, 2].map(turns => [turns]);
  const level = runs(exact.length, n => ({ calls: [{ ...call('T-1', 'exec', 100), turns: exact[n][0] }] }));
  assert.equal(states(level, 'turns-per-call-exec').at(-1), null, '9/5 is 1.5 x 6/5 exactly, which is not above it');
  const check = turns => ({ calls: [{ ...call('T-1', 'exec', 100), turns: 10 }, { ...call('T-1', 'check', 50), turns }] });
  const risen = [...runs(2 * WINDOW, () => check(4)), ...runs(WINDOW, () => check(9), 2 * WINDOW)];
  assert.deepEqual([...new Set(states(risen, 'turns-per-call-check'))], ['unknown', null, 'new', 'same'], 'the check row opens on its own turns');
  assert.deepEqual([...new Set(states(risen, 'turns-per-call-exec'))], ['unknown', null]);
});

const KIT_A = 'a'.repeat(40), KIT_B = 'b'.repeat(40);
const onKit = commit => ({ kit: { commit } });

test('the kits of the window and of the earlier runs are grouped by commit in the order they first appear, and never change a signal', () => {
  const short = historyOf(runs(3, n => onKit(n === 1 ? KIT_B : KIT_A)));
  assert.deepEqual(kitsOf(short), { window: [{ commit: KIT_A, runs: 2 }, { commit: KIT_B, runs: 1 }], earlier: [] });
  const make = n => n < 4 ? onKit(KIT_A) : n === 4 ? onKit(42) : onKit(KIT_B);
  const long = historyOf(runs(WINDOW + 3, make));
  assert.deepEqual(kitsOf(long), { window: [{ commit: KIT_A, runs: 1 }, { commit: null, runs: 1 }, { commit: KIT_B, runs: 3 }], earlier: [{ commit: KIT_A, runs: 3 }] });
  assert.deepEqual(kitsOf(historyOf(runs(2, n => n ? onKit(null) : { kit: { commit: { sha: KIT_A } } }))), { window: [{ commit: null, runs: 2 }], earlier: [] });
  assert.deepEqual(signalsOf(long), signalsOf(historyOf(runs(WINDOW + 3))), 'the kit commit changes no signal');
});

const adoptedOn = kit => runs(WINDOW + 1, n => ({ ...(n === 0 ? { settlement: 'not-metered' } : {}), ...(n > 0 ? { readings: { adoptions: { items: [{ id: 'A-001', finding: 'F-001', signal: 'not-metered' }] } } } : {}), ...onKit(kit(n)) }));

test('an effect names the kit commits before and since its adoption, and whether they changed; its verdict is the same', () => {
  const same = historyOf(adoptedOn(() => KIT_A)), [effect] = effectsOf(same).effects;
  assert.deepEqual(kitChangeOf(effect, same), { kitChanged: false, kitUnrecorded: false, kits: { before: [KIT_A], since: [KIT_A] } });
  const spanning = historyOf(adoptedOn(n => n < 3 ? KIT_A : KIT_B)), [changed] = effectsOf(spanning).effects;
  assert.deepEqual(kitChangeOf(changed, spanning), { kitChanged: true, kitUnrecorded: false, kits: { before: [KIT_A], since: [KIT_A, KIT_B] } });
  const unsaid = historyOf(adoptedOn(n => n ? KIT_A : null));
  assert.deepEqual(kitChangeOf(effectsOf(unsaid).effects[0], unsaid), { kitChanged: false, kitUnrecorded: true, kits: { before: [null], since: [KIT_A] } }, 'a run that names no kit is not a kit change');
  const old = historyOf(runs(WINDOW + 4, n => onKit(n ? KIT_B : KIT_A)));
  assert.deepEqual(kitChangeOf({ since: old[WINDOW + 2].runId }, old), { kitChanged: true, kitUnrecorded: false, kits: { before: [KIT_A, KIT_B], since: [KIT_B] } },
    'a signal may have opened on any earlier run: the whole history before the adoption counts');
  assert.deepEqual(changed, effect, 'the kit commit changes no verdict');
});

test('the command prints the kit commits after the header and a kit change after an effect, and puts both in --json', t => {
  const run = (...args) => spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8' });
  const spanning = instanceWith(adoptedOn(n => n < 3 ? KIT_A : n === 3 ? 7 : KIT_B));
  t.after(() => rmSync(spanning, { recursive: true, force: true }));
  const lines = run('--instance', spanning).stdout.trimEnd().split('\n');
  assert.equal(lines[1], 'Kit commits by archive order: last 5 run(s) aaaaaaaaaaaa x2, unrecorded x1, bbbbbbbbbbbb x2; earlier 1 run(s) aaaaaaaaaaaa x1');
  assert.equal(lines.at(-1), 'A-001  F-001  not-metered  recovered  since rw-001  kit changed: aaaaaaaaaaaa -> aaaaaaaaaaaa, unrecorded, bbbbbbbbbbbb');
  const record = JSON.parse(run('--instance', spanning, '--json').stdout);
  assert.deepEqual(record.kits, { window: [{ commit: KIT_A, runs: 2 }, { commit: null, runs: 1 }, { commit: KIT_B, runs: 2 }], earlier: [{ commit: KIT_A, runs: 1 }] });
  assert.deepEqual([record.effects[0].kitChanged, record.effects[0].kitUnrecorded, record.effects[0].kits], [true, true, { before: [KIT_A], since: [KIT_A, null, KIT_B] }]);
  const steady = instanceWith(adoptedOn(() => KIT_A));
  t.after(() => rmSync(steady, { recursive: true, force: true }));
  const quiet = run('--instance', steady).stdout.trimEnd().split('\n');
  assert.equal(quiet[1], 'Kit commits by archive order: last 5 run(s) aaaaaaaaaaaa x5; earlier 1 run(s) aaaaaaaaaaaa x1');
  assert.equal(quiet.at(-1), 'A-001  F-001  not-metered  recovered  since rw-001');
  assert.equal(JSON.parse(run('--instance', steady, '--json').stdout).effects[0].kitChanged, false);
  const unsaid = instanceWith(adoptedOn(n => n ? KIT_A : null)), moved = instanceWith(runs(WINDOW * 2, n => onKit(n < WINDOW ? KIT_A : KIT_B))), few = instanceWith(runs(2, () => onKit(KIT_A)));
  t.after(() => [unsaid, moved, few].forEach(dir => rmSync(dir, { recursive: true, force: true })));
  assert.equal(run('--instance', unsaid).stdout.trimEnd().split('\n').at(-1), 'A-001  F-001  not-metered  recovered  since rw-001  kit unrecorded for some runs');
  assert.equal(run('--instance', moved).stdout.split('\n')[1], 'Kit commits by archive order: last 5 run(s) bbbbbbbbbbbb x5; earlier 5 run(s) aaaaaaaaaaaa x5', 'a whole move to another kit shows');
  assert.equal(run('--instance', few).stdout.split('\n')[1], 'Kit commits by archive order: last 2 run(s) aaaaaaaaaaaa x2; no earlier run');
});
