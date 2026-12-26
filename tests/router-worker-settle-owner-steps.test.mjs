// Settle asks the owner about each open signal once per episode, and once about the queued candidates of deepening scans.
// Synthetic records only: the ids, titles and figures below are invented.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { digest } from '../src/loop/contracts.mjs';
import { collect } from '../src/dashboard/collect.mjs';
import { render } from '../src/dashboard/render.mjs';
import { holdsWork } from '../src/dashboard/todo-view.mjs';
import { answerPrompt } from '../src/dashboard/todo-answer.mjs';
import { closeTodo, updateRecord } from '../src/dashboard/todo-store.mjs';
import { DECISIONS_FILE } from '../src/router-worker/scan-decisions.mjs';
import { settledStepsOf } from '../src/router-worker/settle-owner-steps.mjs';
import { signalsAtSettle } from '../src/router-worker/settle-signals.mjs';
import { archived, writeArchive } from './fixtures/router-worker/archive.mjs';
import { live, runBatch, edits, codeReviewed, ticket } from './fixtures/router-worker/review.mjs';

const TODO = 'owner-todo.json', sealed = body => ({ ...body, digest: digest(body) });
const later = ms => new Date(Date.now() + ms).toISOString();
function team(t) {
  const root = mkdtempSync(join(tmpdir(), 'rw-owner-steps-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const batch = (runId, openedAt = '2030-01-01T00:00:00.000Z', extra = {}) => {
    mkdirSync(join(root, 'batches', runId), { recursive: true });
    writeFileSync(join(root, 'batches', runId, 'batch.json'), JSON.stringify(sealed({ stage: 'batch-open', runId, openedAt, tickets: [], ...extra })));
  };
  return { root, batch };
}
const items = f => existsSync(join(f.root, TODO)) ? JSON.parse(readFileSync(join(f.root, TODO), 'utf8')).items : [];
const open = f => items(f).filter(item => !item.doneAt);
const settled = (signals, extra = {}) => ({ stage: 'batch-settled', runId: 'rw-9', limits: [], upkeep: { signals }, ...extra });
// The batch settled is the latest of the history.
const told = (f, signals, extra) => { f.batch('rw-9', '2099-01-01T00:00:00.000Z'); return settledStepsOf(settled(signals, extra), f.root).ownerTodo; };
const signal = (extra = {}) => ({ id: 'first-pass-rate', state: 'new', value: 0.4, bound: 0.6, since: 'rw-1', reported: 0.4, detail: 'not first pass in the last 5: retried: 6', ...extra });
// Opened long before now, so a to-do asked now is asked while the signal is open.
const PAST = '2020-01-01T00:00:00.000Z';

test('an open signal gets one owner to-do that says what it is, its value and bound, since when, and what the owner decides', t => {
  const f = team(t); f.batch('rw-1', PAST);
  assert.match(told(f, [signal()]).join(), /recorded this as owner to-do 1/);
  const [todo, ...others] = items(f), text = JSON.stringify(todo); assert.deepEqual(others, []);
  assert.equal(todo.kind, 'decision');
  for (const said of [/first-pass-rate/, /share of tickets that passed on the first attempt/, /0\.4/, /not be below 0\.6/, /since batch rw-1/i, /not first pass in the last 5: retried: 6/]) assert.match(text, said);
  assert.match(todo.decisions[0].change, /looks for the cause/); assert.match(todo.decisions[0].ifRejected, /Nothing changes/);
  assert.equal(holdsWork(todo), false, 'the next batch runs either way, so it shows no lock');
  assert.match(render(collect(f.root, { now: new Date(), timezone: 'UTC' })), /todo 1: accept/, 'the dashboard shows it');
});

test('every signal the kit computes has plain words, and one the kit does not know is named by its id', t => {
  const f = team(t); f.batch('rw-1', PAST);
  const ids = ['tokens-per-ticket-exec', 'tokens-per-ticket-check', 'tokens-per-run-guard', 'turns-per-call-exec', 'unverified-commit', 'not-metered', 'review-rate', 'first-pass-rate', 'context-budget:duty:exec', 'tokens-per-dispatch:coach', 'later-signal'];
  told(f, ids.map(id => signal({ id })));
  assert.equal(items(f).length, ids.length);
  for (const item of items(f)) assert.equal(/It measures/.test(item.why), item.title !== 'Decide on the signal later-signal', item.title);
});

test('a signal settled again, the same, unknown, or open since before the kit asked adds no second to-do', t => {
  const f = team(t); f.batch('rw-1', PAST);
  told(f, [signal({ state: 'same' })]); assert.equal(items(f).length, 1, 'open with no to-do: a settle that died before it, or an older kit');
  const before = readFileSync(join(f.root, TODO), 'utf8');
  for (const state of ['new', 'same']) assert.equal(told(f, [signal({ state, value: 0.35 })]), undefined);
  assert.equal(told(f, [{ id: 'first-pass-rate', state: 'unknown', value: null, bound: null, since: 'rw-1', reported: 0.4, detail: null, reason: 'x' }]), undefined);
  assert.equal(readFileSync(join(f.root, TODO), 'utf8'), before);
});

test('a signal that grew worse replaces its open to-do, and an answer to the old number names the new one', t => {
  const f = team(t); f.batch('rw-1', PAST); told(f, [signal()]);
  assert.match(told(f, [signal({ state: 'worse', value: 0.1, reported: 0.1 })]).join(), /recorded this as owner to-do 2.*replaces owner to-do 1/);
  assert.deepEqual(items(f).map(item => [item.id, item.supersededBy, item.doneAt === null]), [[1, [2], false], [2, undefined, true]]);
  assert.match(open(f)[0].decisions[0].now, /0\.1/);
  assert.match(answerPrompt(f.root, 'todo 1: accept'), /answer the open one: 2/);
});

test('the owner\'s answer stands while the signal stays out of bounds, also when it grows worse', t => {
  for (const answer of ['accept', '1=no']) {
    const f = team(t); f.batch('rw-1', PAST); told(f, [signal()]); assert.match(answerPrompt(f.root, `todo 1: ${answer}`), /to-do 1 closed/);
    for (const extra of [{ state: 'same' }, { state: 'worse', reported: 0.1 }, { state: 'same', reported: 0.1 }]) assert.equal(told(f, [signal(extra)]), undefined);
    assert.equal(items(f).length, 1, answer);
  }
});

test('the answer stands when a late record moves the batch the signal opened at to an earlier one', t => {
  const f = team(t); f.batch('rw-1', PAST); f.batch('rw-0', '2019-01-01T00:00:00.000Z'); told(f, [signal()]); answerPrompt(f.root, 'todo 1: 1=no');
  assert.equal(told(f, [signal({ state: 'same', since: 'rw-0' })]), undefined); assert.equal(items(f).length, 1);
});

test('a signal that came back in bounds and went out again is asked again', t => {
  const f = team(t); f.batch('rw-1', PAST); told(f, [signal()]); answerPrompt(f.root, 'todo 1: 1=no');
  assert.equal(told(f, [signal({ state: 'cleared' })]), undefined);
  f.batch('rw-5', later(1000));
  assert.match(told(f, [signal({ since: 'rw-5' })]).join(), /owner to-do 2/); assert.equal(open(f).length, 1);
});

test('an unanswered to-do of an earlier episode is replaced, and settle says when its signal came back in bounds', t => {
  const f = team(t); f.batch('rw-1', PAST); told(f, [signal()]);
  assert.match(told(f, [signal({ state: 'cleared', value: 0.9 })]).join(), /first-pass-rate is back in bounds.*todo 1: 1=no/);
  assert.equal(open(f).length, 1, 'only the owner answers a decision');
  f.batch('rw-5', later(1000)); told(f, [signal({ since: 'rw-5' })]);
  assert.deepEqual(open(f).map(item => item.id), [2]); assert.deepEqual(items(f)[0].supersededBy, [2]);
});

test('an open to-do on a signal the kit no longer computes is closed at the next settle with no answer, and said once', t => {
  const f = team(t); f.batch('rw-1', PAST); told(f, [signal(), signal({ id: 'review-rate' })]);
  const file = join(f.root, TODO), record = JSON.parse(readFileSync(file, 'utf8'));
  record.items[0].source.id = 'method-not-selected since rw-1 at 3'; writeFileSync(file, JSON.stringify(record));
  assert.match(told(f, [signal({ id: 'review-rate', state: 'same' })]).join(), /The kit no longer computes the signal method-not-selected: owner to-do 1 is closed, with no answer needed/);
  assert.deepEqual(open(f).map(item => item.id), [2], 'the to-do of a signal the kit computes stays');
  assert.match(items(f)[0].withdrawn, /no longer computes/);
  assert.doesNotMatch(render(collect(f.root, { now: new Date(), timezone: 'UTC' })), /method-not-selected/);
  assert.equal(told(f, [signal({ id: 'review-rate', state: 'same' })]), undefined);
  assert.match(answerPrompt(f.root, 'todo 1: accept'), /already closed/);
});

// Real runs in the archive, one an hour, settled in any order: the signal is `not-metered`, over the last five.
const hour = n => new Date(Date.UTC(2020, 0, 1, n)).toISOString();
const runOf = (n, settlement = null, extra = {}) => archived({ runId: `rw-${n}`, openedAt: hour(n), settlement, ...extra });
const history = (f, ...ns) => writeArchive(f.root, ns.map(n => runOf(n)));
function seal(f, n, settlement) {
  const run = runOf(n, settlement), { signals } = signalsAtSettle({ instance: f.root, runId: run.runId, records: Object.fromEntries(Object.entries(run.records).map(([key, record]) => [key, record.value ?? null])) });
  writeArchive(f.root, [run]); return { ...run.records.settlement.value, limits: [], upkeep: { signals } };
}
const settle = (f, n, settlement = 'metered') => settledStepsOf(seal(f, n, settlement), f.root).ownerTodo;

test('batches settled out of order ask once about one episode, answered or not', t => {
  for (const answer of [null, '1=no']) {
    const f = team(t); history(f, 0, 1, 2); seal(f, 0, 'not-metered'); settle(f, 2, 'not-metered'); assert.match(open(f)[0].decisions[0].now, /^2;/);
    if (answer) answerPrompt(f.root, `todo 1: ${answer}`);
    const before = readFileSync(join(f.root, TODO), 'utf8');
    assert.equal(settle(f, 1), undefined); history(f, 3); assert.equal(settle(f, 3), undefined);
    assert.equal(readFileSync(join(f.root, TODO), 'utf8'), before);
  }
});

test('a late settlement that makes the signal worse now replaces the open to-do', t => {
  const f = team(t); history(f, 1, 2); settle(f, 2, 'not-metered'); settle(f, 1, 'not-metered');
  assert.deepEqual(items(f).map(item => item.supersededBy), [[2], undefined]); assert.match(open(f)[0].decisions[0].now, /^2;/);
});

// Batch 0 opens the signal, the owner answers in its hour, and 6 opens it anew: until 3 is settled, it was back in bounds in between.
function twoEpisodes(t, answer) {
  const f = team(t), file = join(f.root, TODO); history(f, 0); settle(f, 0, 'not-metered'); assert.match(answerPrompt(f.root, `todo 1: ${answer}`), /to-do 1 closed/);
  writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), items: items(f).map(item => ({ ...item, askedAt: hour(0) })) }));
  history(f, 1, 2, 3, 4, 5, 6); for (const n of [1, 2, 4, 5]) seal(f, n, 'metered');
  assert.match(settle(f, 6, 'not-metered').join(), /recorded this as owner to-do/); assert.match(open(f)[0].decisions[0].reason, /since batch rw-6/);
  return f;
}

test('when a late settlement joins two episodes, the answer to the first one stands and the open to-do is left as it is', t => {
  for (const answer of ['1=no', 'accept']) {
    const f = twoEpisodes(t, answer), before = readFileSync(join(f.root, TODO), 'utf8');
    assert.equal(settle(f, 3, 'not-metered'), undefined); assert.equal(items(f).length, 2);
    assert.equal(readFileSync(join(f.root, TODO), 'utf8'), before);
  }
});

test('an answer to wait settles nothing: the to-do that came back is replaced when the value is worse', t => {
  const f = twoEpisodes(t, '1=wait'), [last] = open(f);
  assert.match(settle(f, 3, 'not-metered').join(), new RegExp(`replaces owner to-do ${last.id}`)); assert.match(open(f)[0].decisions[0].now, /^2;/);
  const g = team(t); g.batch('rw-1', PAST); told(g, [signal()]); answerPrompt(g.root, 'todo 1: 1=wait'); assert.deepEqual(open(g).map(item => item.id), [2]);
  assert.equal(told(g, [signal({ state: 'same' })]), undefined);
  assert.match(told(g, [signal({ state: 'worse', value: 0.1, reported: 0.1 })]).join(), /owner to-do 3.*replaces owner to-do 2/);
});

// The times of asking as the clock gave them, all the same, and each earlier than the one before.
const CLOCKS = { 'as it ran': null, equal: () => hour(3), 'going back': id => new Date(Date.UTC(2019, 0, 1) - id * 3600e3).toISOString() };
function reclock(f, at) {
  const file = join(f.root, TODO);
  if (at) writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), items: items(f).map(item => ({ ...item, askedAt: at(item.id) })) }));
}

test('a deferred to-do of an episode that ended, answered or not while a later batch runs, does not silence the new breach', t => {
  for (const [clock, at] of Object.entries(CLOCKS)) for (const answered of [true, false]) {
    const f = team(t), said = `${clock}, ${answered ? 'answered' : 'left open'}`; history(f, 0); settle(f, 0, 'not-metered');
    for (const n of [1, 2, 3, 4, 5]) { history(f, n); settle(f, n); }
    history(f, 6); assert.match(answerPrompt(f.root, 'todo 1: 1=wait'), /to-do 1 closed/); if (answered) assert.match(answerPrompt(f.root, 'todo 2: 1=no'), /to-do 2 closed/);
    reclock(f, at); settle(f, 6, 'not-metered');
    assert.deepEqual(open(f).map(item => [item.id, item.source.id]), [[3, 'not-metered since rw-6 at 1']], said);
    assert.deepEqual(items(f)[1].supersededBy, answered ? undefined : [3], said);
    reclock(f, at); history(f, 7); settle(f, 7, 'not-metered');
    assert.deepEqual(open(f).map(item => [item.id, item.source.id]), [[4, 'not-metered since rw-6 at 2']], said); assert.deepEqual(items(f)[2].supersededBy, [4], said);
  }
});

test('an answer stands when a late record moves the opening to an earlier batch, whatever the clock said', t => {
  for (const [clock, at] of Object.entries(CLOCKS)) {
    const f = team(t); history(f, 1, 2); settle(f, 2, 'not-metered'); answerPrompt(f.root, 'todo 1: 1=no'); reclock(f, at);
    assert.equal(settle(f, 1, 'not-metered'), undefined, clock); assert.equal(items(f).length, 1, clock);
  }
});

test('an answer about a batch that is no longer in the history does not silence the signal, which is asked about once more', t => {
  const f = team(t); history(f, 0, 1); settle(f, 0, 'not-metered'); answerPrompt(f.root, 'todo 1: 1=no');
  writeFileSync(join(f.root, 'batches/rw-0/batch.json'), '{'); settle(f, 1, 'not-metered');
  assert.deepEqual(open(f).map(item => item.source.id), ['not-metered since rw-1 at 1']); answerPrompt(f.root, 'todo 2: 1=no');
  history(f, 2); assert.equal(settle(f, 2, 'not-metered'), undefined); assert.equal(items(f).length, 2);
});

test('a signal whose opening batch is not in the history is asked about once, and an answer about another batch does not count', t => {
  const f = team(t); f.batch('rw-1', PAST); told(f, [signal()]); answerPrompt(f.root, 'todo 1: 1=no');
  assert.match(told(f, [signal({ since: 'rw-gone' })]).join(), /recorded this as owner to-do 2/); answerPrompt(f.root, 'todo 2: 1=no');
  assert.equal(told(f, [signal({ state: 'same', since: 'rw-gone' })]), undefined); assert.equal(items(f).length, 2);
});

test('a late settlement does not ask about a signal that is back in bounds by now', t => {
  const f = team(t); history(f, 0, 1, 2, 3, 4, 5, 6); seal(f, 0, 'not-metered'); for (const n of [2, 3, 4, 5, 6]) seal(f, n, 'metered');
  assert.equal(settle(f, 1), undefined); assert.deepEqual(items(f), []);
});

test('a clearance that settle could not say, or died before it said, is said by the next settle until the owner answers', t => {
  const f = team(t), file = join(f.root, TODO); history(f, 0); settle(f, 0, 'not-metered'); for (const n of [1, 2, 3, 4]) { history(f, n); seal(f, n, 'metered'); }
  const kept = readFileSync(file, 'utf8'), clearance = /not-metered is back in bounds.*todo 1: 1=no/;
  writeFileSync(file, kept.slice(0, 40)); history(f, 5);
  assert.match(settle(f, 5).join(), /could not read the owner to-dos \(owner-todo\.json[^)]*\).*next settle/);
  writeFileSync(file, kept); history(f, 6); seal(f, 6, 'metered');
  for (const n of [7, 8]) { history(f, n); assert.match(settle(f, n).join(), clearance); }
  answerPrompt(f.root, 'todo 1: 1=no'); history(f, 9); assert.equal(settle(f, 9), undefined);
});

test('a signal that cannot be read once its opening batch is damaged is not said to be back in bounds', t => {
  const context = { sets: [{ key: 'duty:exec', tokens: 20, budget: 10 }] };
  for (const [id, extra] of [['unverified-commit', { committedTree: 'not-verified' }], ['context-budget:duty:exec', { readings: { context } }]]) {
    const f = team(t), now = () => settledStepsOf(settled([], { runId: 'rw-late' }), f.root).ownerTodo;
    writeArchive(f.root, [runOf(0, null, extra)]); assert.match(now().join(), /owner to-do 1/); assert.equal(open(f)[0].title, `Decide on the signal ${id}`);
    history(f, 1); rmSync(join(f.root, 'batches/rw-1/commit.json')); writeFileSync(join(f.root, 'batches/rw-0/batch.json'), '{');
    const before = readFileSync(join(f.root, TODO), 'utf8');
    assert.equal(now(), undefined, id); assert.equal(readFileSync(join(f.root, TODO), 'utf8'), before);
  }
});

test('with a to-do file that cannot be read, a late settlement names the signals out of bounds now, or says that they cannot be read', t => {
  const damaged = t => { const f = team(t); writeFileSync(join(f.root, TODO), '{'); return f; };
  const back = damaged(t); history(back, 1, 2, 3, 4, 5, 6); for (const n of [2, 3, 4, 5, 6]) seal(back, n, 'metered');
  const said = settle(back, 1, 'not-metered').join(); assert.match(said, /could not read the owner to-dos/); assert.doesNotMatch(said, /not-metered/);
  const out = damaged(t); history(out, 1, 2); seal(out, 2, 'not-metered'); assert.match(settle(out, 1).join(), /signals out of bounds \(not-metered\)/);
  assert.match(told(damaged(t), null).join(), /signals out of bounds, which could not be read either,/);
});

test('a to-do file that cannot be read is said with the signals it holds back, which the next settle records', t => {
  const f = team(t); f.batch('rw-1', PAST); writeFileSync(join(f.root, TODO), '{');
  assert.match(told(f, [signal()]).join(), /nothing was recorded on the signals out of bounds \(first-pass-rate\)/);
  rmSync(join(f.root, TODO)); told(f, [signal({ state: 'same' })]); assert.equal(items(f).length, 1);
});

test('with a clock that went back a to-do is not replaced by itself, and its answer stands', t => {
  const f = team(t); f.batch('rw-1', later(3600e3)); told(f, [signal()]);
  assert.equal(told(f, [signal({ state: 'same' })]), undefined); assert.equal(items(f)[0].supersededBy, undefined);
  assert.match(answerPrompt(f.root, 'todo 1: 1=no'), /to-do 1 closed/); assert.equal(told(f, [signal({ state: 'same' })]), undefined); assert.equal(items(f).length, 1);
});

test('each signal has a to-do of its own, for a batch marked not metered too', t => {
  const f = team(t); f.batch('rw-1', PAST);
  told(f, [signal(), signal({ id: 'not-metered', value: 1, bound: 0, reported: 1, detail: 'rw-1' })], { stage: 'batch-not-metered', limits: undefined });
  assert.deepEqual(open(f).map(item => item.title), ['Decide on the signal first-pass-rate', 'Decide on the signal not-metered']);
});

test('signals that were not computed, a refused settle and an unwritable record cost nothing', t => {
  const f = team(t); f.batch('rw-1', PAST);
  assert.equal(told(f, null), undefined);
  assert.deepEqual(settledStepsOf({ errors: [{ code: 'BATCH_REFUSED' }] }, f.root), {});
  mkdirSync(join(f.root, TODO));
  for (const signals of [[signal()], []]) assert.match(told(f, signals).join(), /could not read the owner to-dos/);
});

const SCAN = 'scan-2030-01-01T00-00-00-000Z';
let clock = 0;
function decide(f, n, outcome = 'queued') {
  mkdirSync(join(f.root, 'reviews'), { recursive: true });
  appendFileSync(join(f.root, DECISIONS_FILE), JSON.stringify(sealed({ schemaVersion: 1, stage: 'scan-decision', scan: SCAN, candidate: `C-${n}`, title: `Candidate ${n}`, outcome, reason: 'x', at: new Date(Date.UTC(2030, 0, 1) + ++clock * 1000).toISOString() })) + '\n');
}
function committed(f, n) {
  const runId = `rw-c${n}`; f.batch(runId, PAST, { tickets: [{ id: `T-${n}`, origin: { scan: SCAN, candidate: `C-${n}` } }] });
  writeFileSync(join(f.root, 'batches', runId, 'commit.json'), JSON.stringify(sealed({ stage: 'batch-committed', runId, committedAt: PAST, commits: [{ ticket: `T-${n}`, sha: String(n).padEnd(40, 'a') }] })));
}
const close = (f, id) => updateRecord(f.root, record => ({ record: closeTodo(record, id, null, new Date().toISOString()).record }));
const namesIn = item => [...JSON.stringify(item.steps).matchAll(/Candidate \d+/g)].map(found => found[0]);

test('queued candidates open one to-do that names five and counts the rest; undecided, rejected and shelved ones are not in it', t => {
  const f = team(t); for (let n = 1; n <= 7; n++) decide(f, n);
  decide(f, 8, 'rejected'); decide(f, 9, 'shelved');
  assert.match(told(f, []).join(), /owner to-do 1/);
  const [todo, ...others] = items(f); assert.deepEqual(others, []);
  assert.equal(holdsWork(todo), false, 'no lock');
  assert.deepEqual(namesIn(todo), [1, 2, 3, 4, 5].map(n => `Candidate ${n}`)); assert.match(JSON.stringify(todo.steps), /and 2 more/); assert.match(todo.why, /7 of its proposals/);
  assert.equal(told(f, []), undefined); assert.equal(items(f).length, 1);
});

test('a changed set replaces the to-do, whether a candidate was queued, rejected or committed', t => {
  const f = team(t); decide(f, 1); decide(f, 2); told(f, []);
  decide(f, 3); assert.match(told(f, []).join(), /owner to-do 2.*replaces owner to-do 1/);
  decide(f, 1, 'rejected'); told(f, []); committed(f, 2); told(f, []);
  assert.deepEqual(open(f).map(item => [item.id, ...namesIn(item)]), [[4, 'Candidate 3']]);
});

test('closing the to-do silences it until another candidate is queued; a candidate queued twice is the same one', t => {
  const f = team(t); decide(f, 1); decide(f, 2); told(f, []); close(f, 1);
  decide(f, 1); assert.equal(told(f, []), undefined); decide(f, 2, 'rejected'); assert.equal(told(f, []), undefined); assert.equal(items(f).length, 1);
  decide(f, 3); told(f, []); assert.deepEqual(open(f).map(namesIn), [['Candidate 1', 'Candidate 3']]);
});

test('once no candidate waits for an answer, settle says to close the open to-do', t => {
  const f = team(t); decide(f, 1); told(f, []); decide(f, 1, 'shelved');
  assert.match(told(f, []).join(), /owner-todo\.mjs done 1 /); close(f, 1);
  assert.equal(told(f, []), undefined);
});

test('a damaged decisions file is said, and the signals beside it are still recorded', t => {
  const f = team(t); f.batch('rw-1', PAST); decide(f, 1); appendFileSync(join(f.root, DECISIONS_FILE), '{"changed":true}\n');
  const lines = told(f, [signal()]); assert.match(lines.join('\n'), /queued scan candidates could not be read \(reviews\/scan-decisions\.jsonl was changed/); assert.equal(items(f).length, 1);
});

test('a decisions file that cannot be read is not an empty one: its to-do stays, and settle says why', t => {
  const f = team(t); decide(f, 1); told(f, []); const path = join(f.root, DECISIONS_FILE), kept = readFileSync(path, 'utf8'); rmSync(path); mkdirSync(path);
  const [line, ...more] = told(f, []); assert.deepEqual(more, []); assert.match(line, /could not be read \(reviews\/scan-decisions\.jsonl could not be read \(EISDIR\)/); assert.doesNotMatch(line, /done 1/);
  rmSync(path, { recursive: true }); writeFileSync(path, kept); assert.equal(told(f, []), undefined); assert.equal(open(f).length, 1);
});

test('the settle command records the to-do of a signal the batch opened, beside the settlement and not in it', async t => {
  const f = live(t); await runBatch(f, [ticket('T-1', ['src/a.js'])], edits(['src/a.js'])); codeReviewed(f);
  const run = spawnSync(process.execPath, [join(f.kit, 'scripts/rw-batch.mjs'), 'settle', '--not-metered', 'no meter here', '--instance', f.root], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr); const { ownerTodo, ...record } = JSON.parse(run.stdout);
  assert.match(ownerTodo.join(), /recorded this as owner to-do 1/); assert.equal(items(f)[0].title, 'Decide on the signal not-metered');
  assert.equal(JSON.parse(f.read('rw-batch-settlement.json')).ownerTodo, undefined); assert.ok(record.upkeep);
});
