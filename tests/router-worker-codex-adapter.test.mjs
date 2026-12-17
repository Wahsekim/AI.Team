// ADR 0012 decisions 18, 22 and 23: the versioned Codex adapter's calls, fallback and restarts, against a fake codex.
import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, readFileSync, existsSync, appendFileSync, readdirSync, copyFileSync } from 'node:fs';
import { join } from 'node:path';
import { batchFailure } from '../src/router-worker/external-call-state.mjs';
import { setup, fellBack, until, forgetSettlement, THREAD, OTHER, SCHEMA, USAGE, ANSWER, SECOND, ok, turn, started, FIRST_TEXT } from './support/codex-harness.mjs';

const U = 'unavailable';
const usage = (input, cachedInput, output, cumulative = [input, cachedInput, output]) => ({ unit: 'codex-tokens', input, cachedInput, cacheWriteInput: U, output, reasoningOutput: U,
  cumulative: { input: cumulative[0], cachedInput: cumulative[1], cacheWriteInput: U, output: cumulative[2], reasoningOutput: U } });
const failedWith = message => ({ events: [...started(), { type: 'error', message }, { type: 'turn.failed', error: { message } }], exit: 1 });
const rollouts = s => readdirSync(join(s.home, 'sessions'), { recursive: true }).filter(name => name.endsWith('.jsonl')).map(name => join(s.home, 'sessions', name));

test('a first call: the exact argv, the payload byte for byte on standard input, the answer and its usage', async t => {
  const s = setup(t, [ok]);
  const result = await s.first();
  assert.equal(result.outcome, 'answered');
  assert.equal(result.session, THREAD);
  assert.deepEqual(result.usage, usage(1200, 300, 450));
  assert.deepEqual(result.message, { verdict: 'pass' });
  const [call] = s.callsOf();
  assert.deepEqual(call.argv, ['exec', '--skip-git-repo-check', '--sandbox', 'read-only', '-C', s.paths.snapshot, '--json', '--output-schema', s.paths.first.schema, '-o', s.paths.first.last, '-']);
  assert.deepEqual(s.stdinOf(1), Buffer.from(FIRST_TEXT, 'utf8'));
  assert.deepEqual(JSON.parse(readFileSync(s.paths.first.schema, 'utf8')), SCHEMA);
  assert.deepEqual(readdirSync(s.paths.snapshot), ['a.js']);
  assert.equal(batchFailure(s.ids.instance, 'run-1'), null);
  assert.deepEqual(Object.values(s.state().calls)[0].executable, { path: s.pin.path, version: '0.175.0', sha256: s.pin.sha256 });
});

test('the reviewer starts only after its process and deadline are recorded', async t => {
  const s = setup(t, [ok]);
  await s.first();
  const [call] = s.callsOf(), entry = Object.values(JSON.parse(call.recordAtStart).calls)[0];
  assert.equal(entry.process.pid, call.ppid, 'the recorded process is the one that started the reviewer');
  assert.equal(typeof entry.process.started, 'string');
  assert.ok(entry.process.deadline > Date.parse(entry.startedAt));
});

test('authentication wordings of 0.175.0: internal, no interactive login, later calls internal', async t => {
  for (const message of ['unexpected status 401 Unauthorized: {"error":"invalid_token"}',
    'Your access token could not be refreshed because your refresh token was already used. Please log out and sign in again.',
    'Your access token could not be refreshed because your refresh token has expired. Please log out and sign in again.',
    'Your access token could not be refreshed because your refresh token was revoked. Please log out and sign in again.',
    'The signed-in account no longer matches the workspace. Please sign in again.']) {
    const s = setup(t, [failedWith(message)]);
    fellBack(assert, await s.first(), 'authentication');
    assert.deepEqual(batchFailure(s.ids.instance, 'run-1'), { failure: 'authentication', reviewer: 'security', attempt: 1 }, message);
  }
});

test('limit wordings of 0.175.0 are provider failures', async t => {
  for (const message of ['You’ve hit your usage limit. Try again later.', 'Your workspace is out of credits. Add credits to continue.',
    'You hit your spend cap set in your workspace. Increase your spend cap to continue.', 'Your API project has reached its spend limit.',
    'Quota exceeded. Check your plan and billing details.']) {
    const s = setup(t, [failedWith(message)]);
    const result = await s.first();
    fellBack(assert, result, 'provider');
    assert.match(result.detail, /usage limit/, message);
  }
});

test('a usage limit stops the process at the event, not at the timeout', async t => {
  const s = setup(t, [{ events: [...started(), { type: 'error', message: 'You’ve hit your usage limit. Try again later.' }], exit: 1, sleepMs: 5000 }]);
  const begun = Date.now();
  fellBack(assert, await s.first(), 'provider');
  assert.ok(Date.now() - begun < 1400);
});

test('a provider error is a provider failure', async t => {
  const s = setup(t, [failedWith('stream disconnected before completion')]);
  fellBack(assert, await s.first(), 'provider');
});

test('a context-window refusal is internal for this review and leaves later calls unchanged', async t => {
  const s = setup(t, [failedWith('Codex ran out of room in the model\'s context window. Start a new thread or clear earlier history before retrying.')]);
  fellBack(assert, await s.first(), 'context', 'unchanged');
  assert.equal(batchFailure(s.ids.instance, 'run-1'), null);
});

test('a generic error event followed by a completed turn is an answer', async t => {
  const s = setup(t, [{ session: true, events: [...started(), { type: 'error', message: 'Reconnecting... 1/5' }, { type: 'turn.completed', usage: USAGE }], last: ANSWER }]);
  assert.equal((await s.first()).outcome, 'answered');
});

test('a timeout stops the process; output after it is ignored, also on a restart', async t => {
  const s = setup(t, [{ events: started(), late: { afterMs: 900, events: [{ type: 'turn.completed', usage: USAGE }], last: ANSWER }, sleepMs: 5000 }]);
  const begun = Date.now(), result = await s.first({ timeoutSeconds: 0.6 });
  fellBack(assert, result, 'timeout');
  assert.ok(Date.now() - begun < 1500);
  await until(assert, () => readFileSync(s.paths.first.last, 'utf8') === ANSWER, 'the late output arrived');
  assert.deepEqual(await s.first(), JSON.parse(JSON.stringify(result)));
  assert.equal(s.callsOf().length, 1);
});

test('a stalled stream stops the process before the timeout', async t => {
  const s = setup(t, [{ events: started(), sleepMs: 5000 }]);
  const begun = Date.now(), result = await s.first({ timeoutSeconds: 1.8, stallSeconds: 0.4 });
  fellBack(assert, result, 'timeout');
  assert.match(result.detail, /stall/);
  assert.ok(Date.now() - begun < 1500);
});

test('a missing or malformed final message is a final-message failure, with the usage the stream recorded', async t => {
  const missing = setup(t, [{ events: turn() }]), result = await missing.first();
  fellBack(assert, result, 'final-message');
  assert.deepEqual(result.usage, usage(1200, 300, 450));
  fellBack(assert, await setup(t, [{ events: turn(), last: '{"verdict": ' }]).first(), 'final-message');
});

test('a first answer the caller\'s validator rejects is a final-message failure and sets the batch failure', async t => {
  const s = setup(t, [{ session: true, events: turn(), last: '{"verdict": 7}' }]);
  fellBack(assert, await s.first(), 'final-message');
  assert.deepEqual(batchFailure(s.ids.instance, 'run-1'), { failure: 'final-message', reviewer: 'security', attempt: 1 });
});

test('a call without a validator is refused before anything runs', async t => {
  const s = setup(t, [ok]);
  await assert.rejects(s.first({ validate: undefined }), /validat/);
  assert.deepEqual(s.callsOf(), []);
  assert.deepEqual(s.probesOf(), []);
});

test('a stream with no usage records every count as unavailable, never as zero', async t => {
  const s = setup(t, [{ session: true, events: [...started(), { type: 'turn.completed' }], last: ANSWER }]);
  const result = await s.first();
  assert.equal(result.outcome, 'answered');
  assert.deepEqual(result.usage, usage(U, U, U));
});

test('a stream with two threads, a turn completed before it started, or a session id that is not a UUID is not an answer', async t => {
  for (const events of [[...turn(), { type: 'thread.started', thread_id: OTHER }], [{ type: 'thread.started', thread_id: THREAD }, { type: 'turn.completed', usage: USAGE }, { type: 'turn.started' }], turn('--last')]) {
    const result = await setup(t, [{ session: true, events, last: ANSWER }]).first();
    fellBack(assert, result, 'final-message');
    assert.equal(result.session, undefined);
  }
});

test('an exit with no event stays executable and says the cause is uncertain; a line that is not an event is named', async t => {
  const silent = await setup(t, [{ exit: 3, stderr: 'boom' }]).first();
  fellBack(assert, silent, 'executable');
  assert.match(silent.detail, /uncertain/);
  const garbled = await setup(t, [{ events: ['not json', ...started()], exit: 1 }]).first();
  assert.match(garbled.detail, /not an event/);
});

test('a settled first call is returned from its record without a new process', async t => {
  const s = setup(t, [ok, ok]);
  const result = await s.first();
  assert.deepEqual(await s.first(), JSON.parse(JSON.stringify(result)));
  assert.equal(s.callsOf().length, 1);
});

test('a crash after a valid answer and before settlement: the answer is recovered, sealed, and resumed exactly once', async t => {
  const s = setup(t, [ok, { session: true, events: turn(THREAD, { input_tokens: 500, cached_input_tokens: 100, output_tokens: 50 }), last: SECOND }]);
  const before = await s.first();
  forgetSettlement(s, 'first');
  assert.deepEqual(await s.first(), JSON.parse(JSON.stringify(before)));
  const second = await s.second();
  assert.equal(second.outcome, 'answered');
  assert.equal(s.callsOf().length, 2);
  assert.deepEqual(await s.second(), JSON.parse(JSON.stringify(second)));
  assert.equal(s.callsOf().length, 2);
});

test('a crash at settlement of a failed call: the restart writes the result and the batch failure together', async t => {
  const s = setup(t, [failedWith('stream disconnected')]);
  await s.first();
  forgetSettlement(s, 'first');
  assert.equal(batchFailure(s.ids.instance, 'run-1'), null);
  fellBack(assert, await s.first(), 'provider');
  assert.deepEqual(s.state().failure, { failure: 'provider', reviewer: 'security', attempt: 1 });
});

test('a recovered answer whose rollout holds another turn stands, and its continuation is refused without a call', async t => {
  const s = setup(t, [ok, { session: true, events: turn(), last: SECOND }]);
  await s.first();
  forgetSettlement(s, 'first');
  const [rollout] = rollouts(s);
  appendFileSync(rollout, JSON.stringify({ timestamp: 'x', type: 'event_msg', payload: { type: 'user_message', message: 'an intervening turn' } }) + '\n');
  assert.equal((await s.first()).outcome, 'answered');
  const result = await s.second();
  assert.equal(result.outcome, 'unaccepted');
  assert.equal(result.condition, 'store');
  assert.equal(s.callsOf().length, 1);
});

test('a recovered answer the validator rejects is a final-message failure', async t => {
  const s = setup(t, [{ session: true, events: turn(), last: '{"verdict": 7}' }]);
  await s.first({ validate: () => true });
  forgetSettlement(s, 'first');
  fellBack(assert, await s.first(), 'final-message');
});

test('a restart while the reviewer outlives its kit stops it first, ignores its output, and makes no second first call', async t => {
  const s = setup(t, [{ events: started(), late: { afterMs: 1500, events: [{ type: 'turn.completed', usage: USAGE }], last: ANSWER }, sleepMs: 8000 }]);
  const child = s.kit('first', 'p');
  await until(assert, () => existsSync(s.paths.first.stream) && readFileSync(s.paths.first.stream, 'utf8').includes('turn.started'), 'the first call started');
  child.kill('SIGKILL');
  await new Promise(done => child.once('exit', done));
  const [call] = s.callsOf();
  fellBack(assert, await s.first(), 'timeout');
  assert.throws(() => process.kill(call.pid, 0), 'the orphan was stopped');
  assert.equal(s.callsOf().length, 1);
});

test('a restart after the first file of a call was made, before the others, judges it without throwing', async t => {
  const s = setup(t, [ok]);
  writeFileSync(s.paths.first.last, '');
  fellBack(assert, await s.first(), 'executable');
  assert.deepEqual(s.callsOf(), []);
});

test('a continuation: the resume argv of the same thread, the objection on standard input, a claim per thread, usage as a difference', async t => {
  const s = setup(t, [ok, { session: true, events: turn(THREAD, { input_tokens: 500, cached_input_tokens: 100, output_tokens: 50 }), last: SECOND }]);
  await s.first();
  const result = await s.second();
  assert.equal(result.outcome, 'answered');
  assert.deepEqual(result.message, { answers: [] });
  assert.deepEqual(result.usage, usage(500, 100, 50, [1700, 400, 500]));
  const [, call] = s.callsOf();
  assert.deepEqual(call.argv, ['exec', '--skip-git-repo-check', '--sandbox', 'read-only', '-C', s.paths.snapshot, 'resume', '--json', '--output-schema', s.paths.second.schema, '-o', s.paths.second.last, THREAD, '-']);
  assert.deepEqual(s.stdinOf(2), Buffer.from('Objection: line 3 is quoted data.\n'));
  assert.ok(call.homeEntries.includes(`${THREAD}.claim`), 'the claim is held during the call');
  assert.equal(existsSync(join(s.home, `${THREAD}.claim`)), false);
  assert.equal(batchFailure(s.ids.instance, 'run-1'), null);
});

test('a continuation whose counter went down, or with no usage, records those counts as unavailable', async t => {
  const lower = setup(t, [ok, { session: true, rawUsage: true, events: turn(THREAD, { input_tokens: 1000, cached_input_tokens: 400, output_tokens: 500 }), last: SECOND }]);
  await lower.first();
  assert.deepEqual((await lower.second()).usage, usage(U, 100, 50, [1000, 400, 500]));
  const none = setup(t, [ok, { session: true, events: [...started(), { type: 'turn.completed' }], last: SECOND }]);
  await none.first();
  assert.deepEqual((await none.second()).usage, usage(U, U, U, [U, U, U]));
});

test('a continuation refuses a changed rollout, or a thread that maps to two rollouts, without a call', async t => {
  const changed = setup(t, [ok, { session: true, events: turn(), last: SECOND }]);
  await changed.first();
  appendFileSync(rollouts(changed)[0], '{"type":"event_msg","payload":{"type":"task_started"}}\n');
  assert.equal((await changed.second()).condition, 'store');
  const twice = setup(t, [ok, { session: true, events: turn(), last: SECOND }]);
  await twice.first();
  const [only] = rollouts(twice);
  copyFileSync(only, only.replace(`-${THREAD}.jsonl`, `-${THREAD}_${OTHER}.jsonl`));
  assert.equal((await twice.second()).condition, 'store');
  assert.equal(changed.callsOf().length + twice.callsOf().length, 2);
});

test('a continuation whose stream names another thread is not accepted', async t => {
  const s = setup(t, [ok, { session: true, events: turn(OTHER), last: SECOND }]);
  await s.first();
  assert.equal((await s.second()).condition, 'thread');
});

test('a continuation with two turns is not accepted', async t => {
  const s = setup(t, [ok, { session: true, events: [...turn(), { type: 'turn.started' }, { type: 'turn.completed', usage: USAGE }], last: SECOND }]);
  await s.first();
  assert.equal((await s.second()).condition, 'turns');
});

test('a continuation finds the thread\'s claim already held: no call, the claim left as it was', async t => {
  const s = setup(t, [ok, { session: true, events: turn(), last: SECOND }]);
  await s.first();
  writeFileSync(join(s.home, `${THREAD}.claim`), 'held by another\n');
  assert.equal((await s.second()).condition, 'claim');
  assert.equal(s.callsOf().length, 1);
  assert.equal(readFileSync(join(s.home, `${THREAD}.claim`), 'utf8'), 'held by another\n');
});

test('a continuation that fails, or that the validator rejects, is not accepted and leaves the batch state unchanged', async t => {
  const failed = setup(t, [ok, failedWith('stream disconnected')]);
  await failed.first();
  const result = await failed.second();
  assert.equal(result.condition, 'call');
  assert.equal(result.failure, 'provider');
  assert.equal(batchFailure(failed.ids.instance, 'run-1'), null);
  const rejected = setup(t, [ok, { session: true, events: turn(), last: '{"answers": "no"}' }]);
  await rejected.first();
  assert.equal((await rejected.second()).condition, 'final-message');
  assert.equal(batchFailure(rejected.ids.instance, 'run-1'), null);
});

test('a restart while the continuation outlives its kit stops it before its claim is released', async t => {
  const s = setup(t, [ok, { session: true, events: started(), sleepMs: 8000 }]);
  await s.first();
  const child = s.kit('second', 'objection');
  await until(assert, () => s.callsOf().length === 2 && existsSync(s.paths.second.stream) && readFileSync(s.paths.second.stream, 'utf8').includes('turn.started'), 'the continuation started');
  child.kill('SIGKILL');
  await new Promise(done => child.once('exit', done));
  assert.ok(existsSync(join(s.home, `${THREAD}.claim`)));
  const [, call] = s.callsOf(), result = await s.second();
  assert.equal(result.condition, 'call');
  assert.equal(result.failure, 'timeout');
  assert.throws(() => process.kill(call.pid, 0), 'the orphan was stopped');
  assert.equal(existsSync(join(s.home, `${THREAD}.claim`)), false);
});
