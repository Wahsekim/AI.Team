// ADR 0012 decision 18, note of 2026-12-30: a first external call whose final message is unusable is made once more, with the
// same sealed payload, before the review goes to the internal reviewer.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, readFileSync, existsSync, appendFileSync, readdirSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { routeBrief } from '../src/router-worker/review-route.mjs';
import { EXTERNAL_FILE, claimsOf, reviewPaths } from '../src/router-worker/external-call-state.mjs';
import { removeSnapshot } from '../src/router-worker/external-snapshot.mjs';
import { DEFAULT_SETTING } from '../src/router-worker/external-setting.mjs';
import { setupPaths, recordExecutable } from '../src/router-worker/external-setup.mjs';
import { externalOf } from '../src/router-worker/batch-settle.mjs';
import { externalAnswerOf } from '../src/router-worker/external-answer.mjs';
import { verdictsOf } from '../src/router-worker/review-judge.mjs';
import { live, ticket, runBatch } from './fixtures/router-worker/review.mjs';
import { setup, started, turn, THREAD, OTHER, USAGE } from './support/codex-harness.mjs';

const ROUTE = fileURLToPath(new URL('../src/router-worker/review-route.mjs', import.meta.url));
const ANSWER = fileURLToPath(new URL('./support/route-answer.mjs', import.meta.url));
const THIRD = '0199aaaa-0000-7000-8000-000000000003';
const answered = (thread = THREAD, variant = 'pass') => ({ session: true, events: turn(thread), answer: { module: ANSWER, variant } });
const NOT_JSON = { session: true, events: turn(THREAD), last: 'The change looks fine to me.' };
const CUT_STREAM = { session: true, events: started(THREAD), last: '{}' };
const LIMIT_HIT = { events: [...started(OTHER), { type: 'error', message: 'You’ve hit your usage limit. Try again later.' }], exit: 1 };
const NO_LOGIN = { events: [...started(OTHER), { type: 'error', message: '401 Unauthorized' }], stderr: '401 Unauthorized', exit: 1 };
const SLEEPS = { session: true, events: [], sleepMs: 20000 };
const SENSITIVE = { riskFlags: ['payments'] };
const small = f => runBatch(f, [ticket('T-01', ['src/list/f1.js'], SENSITIVE), ticket('T-02', ['src/list/f2.js'])], { 'src/list/f1.js': '// a\n', 'src/list/f2.js': '// b\n' });
const large = name => `// ${name}: a line of a synthetic module\n`.repeat(750);
const split = f => runBatch(f, [1, 2].map(n => ticket(`T-0${n}`, [`src/list/f${n}.js`])), { 'src/list/f1.js': large('f1'), 'src/list/f2.js': large('f2') });

async function routed(t, { calls, batch = small, reviewer = 'security', timeoutSeconds = 60, maxPromptBytes = 100000, process: seam } = {}) {
  const f = live(t);
  t.after(() => removeSnapshot(join(f.root, 'reviews/external')));
  const { open } = await batch(f), s = setup(t, calls), base = join(s.base, 'user'), bytes = readFileSync(s.pin.path), identify = candidate => candidate.equals(bytes);
  mkdirSync(base);
  assert.equal(recordExecutable({ instance: f.root, candidate: s.pin.path, base, testOnlyIdentify: identify }).refusal, undefined);
  const { home } = setupPaths(f.root, base);
  mkdirSync(home, { recursive: true, mode: 0o700 }); writeFileSync(join(home, 'auth.json'), '{"synthetic":"login made by the owner"}\n', { mode: 0o600 });
  const setting = { ...DEFAULT_SETTING, roles: ['security', 'architect', 'code'], timeoutSeconds, maxPromptBytes, released: true, profiled: true };
  const testOnly = { setting, base, platform: 'darwin', identify, process: seam }, ids = { instance: f.root, runId: open.runId, reviewer, attempt: 1 };
  const state = () => JSON.parse(f.read(EXTERNAL_FILE));
  return { f, s, base, setting, ids, state, open, route: (who = reviewer, over = {}) => routeBrief({ ...f.common, reviewer: who, ...over, testOnly }),
    launched: () => s.callsOf().length, paths: part => reviewPaths({ ...ids, part, base }), claims: (who = reviewer) => claimsOf(f.root, { ...ids, reviewer: who }),
    rewrite: change => writeFileSync(join(f.root, EXTERNAL_FILE), JSON.stringify(change(state()), null, 2) + '\n'),
    listed: () => externalOf(join(f.root, EXTERNAL_FILE), open.runId, true, verdictsOf(f.root, open.runId)).external };
}
const accepted = done => assert.deepEqual([done.verdict?.outcome, done.verdict?.provider], ['accepted', 'codex'], JSON.stringify(done.errors ?? done.fallback));
// The review went internal as a first call that failed as `code`; the reason recorded with the claim.
const wentInternal = (r, done, code) => {
  assert.equal(done.errors, undefined, JSON.stringify(done.errors)); assert.match(done.prompt ?? '', /^# Batch review brief: /);
  const claim = r.claims().at(-1);
  assert.deepEqual([claim.route, claim.reason.code, verdictsOf(r.f.root, r.open.runId).length], ['internal', code, 0], claim.reason?.detail);
  return claim.reason.detail;
};
const nextIsInternal = async r => {
  const before = r.launched();
  assert.match((await r.route('architect', { tickets: ['T-01'] })).fallback, /batch-failure/); assert.equal(r.launched(), before);
};

// A kit process of its own, killed after the `nth` write of the external state: the claim, the manifest, the first launch, its
// failure, the retry, the retry's launch and its result.
const FAILED = 4, RETRY_RECORDED = 5, RETRY_LAUNCHED = 6, RETRY_SETTLED = 7;
async function killedAfter(t, r, nth) {
  const runner = `import fs from 'node:fs'; import { syncBuiltinESMExports } from 'node:module'; import { routeBrief } from ${JSON.stringify(ROUTE)};
    const input = JSON.parse(process.argv[1]), bytes = fs.readFileSync(input.codex), rename = fs.renameSync; let n = 0;
    fs.renameSync = (from, to) => { rename(from, to); if (String(to).endsWith('/' + input.file) && ++n === input.nth) process.kill(process.pid, 'SIGKILL'); };
    syncBuiltinESMExports();
    await routeBrief({ ...input.options, testOnly: { setting: input.setting, base: input.base, platform: 'darwin', identify: candidate => candidate.equals(bytes) } });`;
  const child = spawn(process.execPath, ['--input-type=module', '-e', runner, JSON.stringify({ codex: r.s.pin.path, file: EXTERNAL_FILE, nth, setting: r.setting, base: r.base, options: { ...r.f.common, reviewer: r.ids.reviewer } })], { stdio: 'ignore' });
  t.after(() => child.kill('SIGKILL'));
  assert.equal(await new Promise(done => child.on('exit', (code, signal) => done(signal ?? code))), 'SIGKILL');
}

for (const [name, unusable] of Object.entries({ 'is not JSON': NOT_JSON, 'the validator refuses': answered(THREAD, 'refused'), 'came with an incomplete stream': CUT_STREAM }))
  test(`a first call whose final message ${name} is made once more, and the valid answer is the external verdict`, async t => {
    const r = await routed(t, { calls: [unusable, answered(OTHER), answered(THIRD)] });
    accepted(await r.route());
    assert.equal(r.launched(), 2); assert.deepEqual(r.s.stdinOf(2), r.s.stdinOf(1), 'the same payload, no word added');
    assert.deepEqual(r.claims().map(claim => claim.route), ['external']); assert.equal(r.state().failure, null);
    assert.deepEqual(r.listed().calls.map(call => [call.call, call.outcome]), [['first', 'internal'], ['first', 'answered']]);
    accepted(await r.route('architect', { tickets: ['T-01'] }));
    assert.equal(r.launched(), 3);
  });

test('the usage of a retried review is the sum of both calls, in its lifecycle usage and in the settlement\'s list', async t => {
  const r = await routed(t, { calls: [NOT_JSON, answered(OTHER)] });
  accepted(await r.route());
  const { usage, startedAt } = externalAnswerOf(r.f.root, `${r.open.runId} security attempt 1`);
  assert.deepEqual([usage.input, usage.output], [2 * USAGE.input_tokens, 2 * USAGE.output_tokens]);
  assert.deepEqual(r.listed().calls.map(call => [call.usage.input, call.usage.output]), [1, 2].map(() => [USAGE.input_tokens, USAGE.output_tokens]));
  assert.ok(startedAt < r.state().calls['security-1-first'].startedAt, 'the review started with its first call');
});

test('the verdict of a retried review is sealed on the stream of the retry, and the stream of the first call is kept', async t => {
  const r = await routed(t, { calls: [NOT_JSON, answered(OTHER)] }), done = await r.route();
  accepted(done);
  assert.match(readFileSync(done.verdict.transcript.file, 'utf8'), new RegExp(OTHER));
  assert.match(readFileSync(r.paths().first.stream, 'utf8'), new RegExp(THREAD));
  assert.deepEqual(readdirSync(r.paths().root).filter(name => /payload/.test(name)), [], 'the kept payload is deleted once the retry is settled');
});

const VAIN = {
  'an unusable answer': [answered(OTHER, 'refused'), /\(final-message\): .*REVIEW_ITEM_MISSING/],
  'a usage limit': [LIMIT_HIT, /\(provider\): .*usage limit/],
  'a timeout': [SLEEPS, /\(timeout\): .*time limit/, 4],
};
for (const [name, [second, said, timeoutSeconds]] of Object.entries(VAIN)) test(`a retry that ends in ${name} leaves the first failure: internal, later calls internal, both reasons on record`, async t => {
  const r = await routed(t, { calls: [NOT_JSON, second, answered(THIRD)], timeoutSeconds }), detail = wentInternal(r, await r.route(), 'final-message');
  assert.match(detail, /the final message is not JSON/); assert.match(detail, said);
  assert.equal(r.launched(), 2); assert.equal(r.state().failure.failure, 'final-message');
  assert.equal(r.listed().calls.length, 2);
  await nextIsInternal(r);
});

for (const [code, call, timeoutSeconds] of [['provider', LIMIT_HIT], ['authentication', NO_LOGIN], ['timeout', SLEEPS, 1.5], ['not-checked', answered(THREAD, 'unchecked')]])
  test(`a first call that fails as ${code} is not retried`, async t => {
    const r = await routed(t, { calls: [call, answered(OTHER)], timeoutSeconds });
    assert.doesNotMatch(wentInternal(r, await r.route(), code), /retry/); assert.equal(r.launched(), 1);
  });

test('an unusable answer of a reviewer whose process group was not shown ended is not retried', async t => {
  const r = await routed(t, { calls: [NOT_JSON, answered(OTHER)], process: { probe: () => false } });
  wentInternal(r, await r.route(), 'final-message'); assert.equal(r.launched(), 1); assert.equal(r.state().failure.failure, 'final-message');
});

for (const part of [1, 2]) test(`in a split review only call ${part}, whose answer is unusable, is made again`, async t => {
  const calls = part === 1 ? [NOT_JSON, answered(THIRD), answered(OTHER)] : [answered(THIRD), NOT_JSON, answered(OTHER)];
  const r = await routed(t, { calls, batch: split, reviewer: 'code' }), done = await r.route();
  accepted(done);
  assert.equal(r.launched(), 3); assert.deepEqual(r.s.stdinOf(part + 1), r.s.stdinOf(part));
  assert.deepEqual(done.verdict.tickets.map(item => item.id), ['T-01', 'T-02']);
  assert.deepEqual(r.listed().calls.map(call => [call.part, call.outcome]), part === 1 ? [[1, 'internal'], [1, 'answered'], [2, 'answered']] : [[1, 'answered'], [2, 'internal'], [2, 'answered']]);
  assert.equal(externalAnswerOf(r.f.root, `${r.open.runId} code attempt 1`).usage.input, 3 * USAGE.input_tokens);
});

for (const [name, nth] of [['recorded', RETRY_RECORDED], ['launched', RETRY_LAUNCHED]]) test(`a command cut once the retry was ${name} makes no third call: the review goes internal with both reasons`, async t => {
  const r = await routed(t, { calls: [NOT_JSON, answered(OTHER), answered(THIRD)] });
  await killedAfter(t, r, nth);
  const before = r.launched(), detail = wentInternal(r, await r.route(), 'final-message');
  assert.match(detail, /not JSON.*\(timeout\): the kit stopped/); assert.equal(r.launched(), before);
  assert.equal(r.state().failure.failure, 'final-message'); await nextIsInternal(r);
  assert.deepEqual(r.listed().calls.map(call => call.outcome), ['internal', 'stopped']);
});

test('a command cut after the retry was answered judges that answer with no new call', async t => {
  const r = await routed(t, { calls: [NOT_JSON, answered(OTHER)] });
  await killedAfter(t, r, RETRY_SETTLED);
  assert.equal(verdictsOf(r.f.root, r.open.runId).length, 0);
  accepted(await r.route()); assert.equal(r.launched(), 2);
});

test('a command cut after the first failure was recorded and before the retry makes the retry once when it is run again', async t => {
  const r = await routed(t, { calls: [NOT_JSON, answered(OTHER)] });
  await killedAfter(t, r, FAILED);
  assert.equal(r.launched(), 1); assert.equal(r.state().failure, null);
  accepted(await r.route());
  assert.equal(r.launched(), 2); assert.deepEqual(r.s.stdinOf(2), r.s.stdinOf(1));
});

test('a retry made after a cut is held to the files the payload holds whole, as the first call was', async t => {
  const big = 'src/list/big.js', flagged = 'src/list/token.js', capped = f => runBatch(f, [ticket('T-01', [flagged, big])], { [flagged]: '// a\n', [big]: large('big').repeat(3) });
  const r = await routed(t, { batch: capped, maxPromptBytes: DEFAULT_SETTING.maxPromptBytes, calls: [NOT_JSON, answered(OTHER, 'flagged-only')] });
  await killedAfter(t, r, FAILED);
  assert.match(wentInternal(r, await r.route(), 'final-message'), /does not list as read src\/list\/big\.js/); assert.equal(r.launched(), 2);
});

const CHANGED = {
  'the kept payload': r => appendFileSync(r.paths().retry.payload, 'one more line'),
  'the snapshot': r => { const file = join(r.paths().snapshot, 'src/list/f1.js'); chmodSync(file, 0o644); writeFileSync(file, '// changed\n'); },
};
for (const [name, change] of Object.entries(CHANGED)) test(`after a cut, ${name} changed: the retry is not made and the review goes internal`, async t => {
  const r = await routed(t, { calls: [NOT_JSON, answered(OTHER)] });
  await killedAfter(t, r, FAILED); change(r);
  assert.match(wentInternal(r, await r.route(), 'final-message'), /not JSON.*not retried: .*(payload|snapshot)/);
  assert.equal(r.launched(), 1); await nextIsInternal(r);
});

test('after a cut, a failure of another reviewer\'s call in between makes the waiting retry internal, as any later call of the batch', async t => {
  const r = await routed(t, { calls: [NOT_JSON, LIMIT_HIT, answered(THIRD)] });
  await killedAfter(t, r, FAILED);
  assert.match((await r.route('architect', { tickets: ['T-01'] })).fallback, /\(provider\)/);
  assert.match(wentInternal(r, await r.route(), 'final-message'), /not retried: /); assert.equal(r.launched(), 2);
});

// A split review's writes: the claim, the manifest, then two for each call.
test('a split review cut after its last call failed makes that call again; cut after an earlier one failed it goes internal', async t => {
  const last = await routed(t, { calls: [answered(THIRD), NOT_JSON, answered(OTHER)], batch: split, reviewer: 'code' });
  await killedAfter(t, last, 6);
  accepted(await last.route()); assert.equal(last.launched(), 3);
  const early = await routed(t, { calls: [NOT_JSON, answered(OTHER)], batch: split, reviewer: 'code' });
  await killedAfter(t, early, 4);
  assert.match(wentInternal(early, await early.route(), 'final-message'), /^call 1 of 2: .*not JSON.*not retried/); assert.equal(early.launched(), 1);
  await nextIsInternal(early);
});

// The record an earlier kit left: the failure settled with the batch's, and nothing said of a retry.
const asEarlierKit = state => {
  const { retryDue: _due, ...call } = state.calls['security-1-first'];
  return { ...state, failure: { failure: 'final-message', reviewer: 'security', attempt: 1 }, calls: { 'security-1-first': call } };
};
test('a first call an earlier kit settled as an unusable answer is not retried and reads as before', async t => {
  const r = await routed(t, { calls: [NOT_JSON, answered(OTHER)] });
  await killedAfter(t, r, FAILED); r.rewrite(asEarlierKit);
  const before = r.state().calls;
  assert.equal(wentInternal(r, await r.route(), 'final-message'), 'the final message is not JSON');
  assert.deepEqual(r.state().calls, before); assert.equal(r.launched(), 1);
  assert.deepEqual(r.listed().calls.map(call => [call.call, call.outcome, call.usage.input]), [['first', 'internal', USAGE.input_tokens]]);
  assert.match((await r.route()).fallback, /not JSON/); await nextIsInternal(r);
  assert.equal(r.launched(), 1); assert.ok(!existsSync(r.paths().retry.stream));
});
