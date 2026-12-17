// ADR 0012 decisions 18, 19, 22 and 23: the versioned Codex adapter, driven against a fake codex executable.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, realpathSync, copyFileSync, chmodSync, existsSync, readdirSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { resolveExecutable } from '../src/router-worker/codex-executable.mjs';
import { reviewPaths, batchFailure, EXTERNAL_FILE } from '../src/router-worker/external-call-state.mjs';
import { firstCall, continueCall } from '../src/router-worker/codex-calls.mjs';
import { FAILURES } from '../src/router-worker/external-call-shapes.mjs';
import { at } from './support/external-synthetic.mjs';

const FAKE = fileURLToPath(new URL('./support/fake-codex.mjs', import.meta.url));
const CALLS = fileURLToPath(new URL('../src/router-worker/codex-calls.mjs', import.meta.url));
const THREAD = '0199aaaa-0000-7000-8000-000000000001', OTHER = '0199aaaa-0000-7000-8000-000000000002';
const SCHEMA = { type: 'object', properties: { verdict: { type: 'string' } } }, SECOND_SCHEMA = { type: 'object', properties: { answers: { type: 'array' } } };
const USAGE = { input_tokens: 1200, cached_input_tokens: 300, output_tokens: 450 };
const RECORDED_USAGE = { unit: 'codex-tokens', input: 1200, cachedInput: 300, output: 450 };
const NO_USAGE = { unit: 'codex-tokens', input: 'unavailable', cachedInput: 'unavailable', output: 'unavailable' };
const SECRET = at('synthetic-', 'env-', 'value-', '7'.repeat(12));
const started = (thread = THREAD) => [{ type: 'thread.started', thread_id: thread }, { type: 'turn.started' }];
const turn = (thread = THREAD) => [...started(thread), { type: 'item.completed', item: { id: 'item_0', type: 'agent_message', text: '{}' } }, { type: 'turn.completed', usage: USAGE }];
const ANSWER = JSON.stringify({ verdict: 'pass' }), SECOND = JSON.stringify({ answers: [] });
const ok = { session: true, events: turn(), last: ANSWER };

function setup(t, calls, { version } = {}) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'rw-codex-')));
  t.after(() => {
    for (const record of callsOf()) try { process.kill(record.pid, 'SIGKILL'); } catch {}
    rmSync(base, { recursive: true, force: true });
  });
  const bin = join(base, 'bin'), instance = join(base, 'team');
  mkdirSync(bin); mkdirSync(instance);
  copyFileSync(FAKE, join(bin, 'codex')); chmodSync(join(bin, 'codex'), 0o755);
  writeFileSync(join(bin, 'scenario.json'), JSON.stringify({ version, calls }));
  const ids = { instance, runId: 'run-1', reviewer: 'security', attempt: 1 }, paths = reviewPaths(ids);
  mkdirSync(paths.snapshot, { recursive: true }); writeFileSync(join(paths.snapshot, 'a.js'), 'a\n');
  const callsOf = () => existsSync(join(bin, 'calls')) ? readdirSync(join(bin, 'calls')).sort().map(n => JSON.parse(readFileSync(join(bin, 'calls', n, 'call.json'), 'utf8'))) : [];
  const stdinOf = n => readFileSync(join(bin, 'calls', String(n), 'stdin.bin'));
  const executable = resolveExecutable({ command: join(bin, 'codex') });
  const payload = text => { const buffer = Buffer.from(text, 'utf8'); return { route: 'external', buffer, sha256: `sha256:${createHash('sha256').update(buffer).digest('hex')}`, bytes: buffer.length }; };
  const first = (over = {}) => firstCall({ ...ids, briefDigest: 'sha256:brief', payload: payload('Review é this, no newline at the end'), executable, schema: SCHEMA, timeoutSeconds: 1.5, env: { ...process.env, SYNTH_TOKEN: SECRET }, ...over });
  const second = (over = {}) => continueCall({ ...ids, payload: payload('Objection: line 3 is quoted data.\n'), executable, schema: SECOND_SCHEMA, timeoutSeconds: 1.5, env: { ...process.env, SYNTH_TOKEN: SECRET }, ...over });
  return { base, bin, ids, paths, executable, callsOf, stdinOf, first, second };
}
const recorded = s => readFileSync(join(s.ids.instance, EXTERNAL_FILE), 'utf8');
const fellBack = (result, failure) => { assert.equal(result.outcome, 'internal'); assert.equal(result.failure, failure); assert.equal(result.later, 'internal'); assert.equal(typeof result.detail, 'string'); };

test('a first call: the exact argv, the payload byte for byte on standard input, a kit-owned home and the answer with its usage', async t => {
  const s = setup(t, [ok]);
  assert.equal(s.executable.usable, true);
  assert.equal(s.executable.version, '0.175.0');
  assert.equal(s.executable.path, realpathSync(join(s.bin, 'codex')));
  assert.equal(s.executable.sha256, `sha256:${createHash('sha256').update(readFileSync(FAKE)).digest('hex')}`);
  const result = await s.first();
  assert.equal(result.outcome, 'answered');
  assert.equal(result.session, THREAD);
  assert.deepEqual(result.usage, RECORDED_USAGE);
  assert.deepEqual(result.message, { verdict: 'pass' });
  const [call] = s.callsOf();
  assert.deepEqual(call.argv, ['exec', '--skip-git-repo-check', '--sandbox', 'read-only', '-C', s.paths.snapshot, '--json', '--output-schema', s.paths.first.schema, '-o', s.paths.first.last, '-']);
  assert.deepEqual(s.stdinOf(1), Buffer.from('Review é this, no newline at the end', 'utf8'));
  assert.equal(call.home, s.paths.home);
  assert.deepEqual(call.homeEntries, []);
  assert.deepEqual(JSON.parse(readFileSync(s.paths.first.schema, 'utf8')), SCHEMA);
  assert.match(readFileSync(s.paths.first.stream, 'utf8'), /thread\.started/);
  assert.deepEqual(readdirSync(s.paths.snapshot), ['a.js']);
  assert.equal(batchFailure(s.ids.instance, 'run-1'), null);
  const state = JSON.parse(recorded(s));
  assert.deepEqual(Object.values(state.calls)[0].executable, { path: s.executable.path, version: '0.175.0', sha256: s.executable.sha256 });
  assert.ok(!recorded(s).includes(SECRET) && !JSON.stringify(result).includes(SECRET), 'no environment value is recorded');
});

test('a missing executable is unusable: internal at once, nothing launched, later calls internal', async t => {
  const s = setup(t, [ok]);
  const missing = resolveExecutable({ command: join(s.base, 'nowhere', 'codex') });
  assert.equal(missing.usable, false);
  fellBack(await s.first({ executable: missing }), 'executable');
  assert.equal(existsSync(s.paths.first.stream), false);
  assert.deepEqual(batchFailure(s.ids.instance, 'run-1'), { failure: 'executable', reviewer: 'security', attempt: 1 });
  assert.equal(batchFailure(s.ids.instance, 'run-2'), null, 'the next batch tries again');
});

test('a CLI version the adapter has no entry for is unusable and never run for a review', async t => {
  const s = setup(t, [ok], { version: '9.9.9' });
  assert.equal(s.executable.usable, false);
  assert.match(s.executable.detail, /9\.9\.9/);
  fellBack(await s.first(), 'executable');
  assert.deepEqual(s.callsOf(), []);
});

test('an executable changed after it was resolved is refused before launch', async t => {
  const s = setup(t, [ok]);
  appendFileSync(join(s.bin, 'codex'), '// changed\n');
  fellBack(await s.first(), 'executable');
  assert.deepEqual(s.callsOf(), []);
});

test('authentication refused: internal, no interactive login, later calls internal', async t => {
  const s = setup(t, [{ events: [...started(), { type: 'error', message: 'unexpected status 401 Unauthorized' }, { type: 'turn.failed', error: { message: 'unexpected status 401 Unauthorized' } }], exit: 1 }]);
  const result = await s.first();
  fellBack(result, 'authentication');
  assert.deepEqual(batchFailure(s.ids.instance, 'run-1'), { failure: 'authentication', reviewer: 'security', attempt: 1 });
});

test('a usage limit is a provider failure, internal at once', async t => {
  const s = setup(t, [{ events: [...started(), { type: 'error', message: "You've hit your usage limit. Try again later." }], exit: 1, sleepMs: 5000 }]);
  const begun = Date.now(), result = await s.first();
  fellBack(result, 'provider');
  assert.match(result.detail, /usage limit/);
  assert.ok(Date.now() - begun < 1400, 'stopped at the failure event, not at the timeout');
});

test('a provider error is a provider failure', async t => {
  const s = setup(t, [{ events: [...started(), { type: 'turn.failed', error: { message: 'stream disconnected before completion' } }], exit: 1 }]);
  fellBack(await s.first(), 'provider');
});

test('a timeout stops the process; output after it is ignored, also on a restart', async t => {
  const s = setup(t, [{ events: started(), late: { afterMs: 900, events: [{ type: 'turn.completed', usage: USAGE }], last: ANSWER }, sleepMs: 5000 }]);
  const begun = Date.now(), result = await s.first({ timeoutSeconds: 0.6 });
  fellBack(result, 'timeout');
  assert.ok(Date.now() - begun < 1500);
  await new Promise(done => setTimeout(done, 700));
  assert.equal(readFileSync(s.paths.first.last, 'utf8'), ANSWER, 'the late output did arrive');
  assert.deepEqual(await s.first(), JSON.parse(JSON.stringify(result)));
  assert.equal(s.callsOf().length, 1);
});

test('a stalled stream stops the process before the timeout', async t => {
  const s = setup(t, [{ events: started(), sleepMs: 5000 }]);
  const begun = Date.now(), result = await s.first({ timeoutSeconds: 1.8, stallSeconds: 0.4 });
  fellBack(result, 'timeout');
  assert.match(result.detail, /stall/);
  assert.ok(Date.now() - begun < 1500);
});

test('no final message is a final-message failure, with the usage the stream recorded', async t => {
  const s = setup(t, [{ events: turn() }]);
  const result = await s.first();
  fellBack(result, 'final-message');
  assert.deepEqual(result.usage, RECORDED_USAGE);
});

test('a malformed final message is a final-message failure', async t => {
  const s = setup(t, [{ events: turn(), last: '{"verdict": ' }]);
  fellBack(await s.first(), 'final-message');
});

test('a stream with no usage records it as unavailable, never as zero', async t => {
  const s = setup(t, [{ session: true, events: [...started(), { type: 'turn.completed' }], last: ANSWER }]);
  const result = await s.first();
  assert.equal(result.outcome, 'answered');
  assert.deepEqual(result.usage, NO_USAGE);
});

test('every failure class maps onto one row of the fallback table, each internal for later calls', () => {
  assert.deepEqual(Object.keys(FAILURES), ['executable', 'authentication', 'provider', 'timeout', 'final-message']);
  assert.ok(Object.values(FAILURES).every(entry => entry.later === 'internal' && typeof entry.row === 'string'));
  assert.ok(Object.isFrozen(FAILURES));
});

test('a restart after a finished first call returns its result and makes no second first call', async t => {
  const s = setup(t, [ok, ok]);
  const result = await s.first();
  assert.deepEqual(await s.first(), JSON.parse(JSON.stringify(result)));
  assert.equal(s.callsOf().length, 1);
});

test('a restart after a first call that died mid-stream judges its files and makes no second first call', async t => {
  const s = setup(t, [{ events: started(), sleepMs: 8000 }]);
  const runner = `import { firstCall } from ${JSON.stringify(CALLS)}; import { resolveExecutable } from ${JSON.stringify(CALLS.replace('codex-calls', 'codex-executable'))};
    const input = JSON.parse(process.argv[1]), buffer = Buffer.from(input.text);
    await firstCall({ ...input, executable: resolveExecutable({ command: input.command }), payload: { route: 'external', buffer, sha256: 'sha256:x', bytes: buffer.length } });`;
  const child = spawn(process.execPath, ['--input-type=module', '-e', runner, JSON.stringify({ ...s.ids, briefDigest: 'sha256:brief', text: 'p', command: join(s.bin, 'codex'), schema: SCHEMA, timeoutSeconds: 30 })], { stdio: 'ignore' });
  t.after(() => child.kill('SIGKILL'));
  for (let waited = 0; !(existsSync(s.paths.first.stream) && readFileSync(s.paths.first.stream, 'utf8').includes('turn.started')); waited += 50) {
    assert.ok(waited < 1800, 'the first call started');
    await new Promise(done => setTimeout(done, 50));
  }
  child.kill('SIGKILL');
  await new Promise(done => child.once('exit', done));
  fellBack(await s.first(), 'final-message');
  assert.equal(s.callsOf().length, 1);
});

test('a continuation: the resume argv of the same thread, the objection on standard input, the claim removed after', async t => {
  const s = setup(t, [ok, { session: true, events: turn(), last: SECOND }]);
  await s.first();
  const result = await s.second();
  assert.equal(result.outcome, 'answered');
  assert.deepEqual(result.message, { answers: [] });
  assert.deepEqual(result.usage, RECORDED_USAGE);
  const [, call] = s.callsOf();
  assert.deepEqual(call.argv, ['exec', '--skip-git-repo-check', '--sandbox', 'read-only', '-C', s.paths.snapshot, 'resume', '--json', '--output-schema', s.paths.second.schema, '-o', s.paths.second.last, THREAD, '-']);
  assert.deepEqual(s.stdinOf(2), Buffer.from('Objection: line 3 is quoted data.\n'));
  assert.ok(call.homeEntries.includes(s.paths.claim.split('/').at(-1)), 'the claim is held during the call');
  assert.equal(existsSync(s.paths.claim), false);
  assert.equal(batchFailure(s.ids.instance, 'run-1'), null);
});

test('a continuation refuses a session store changed after the first call, without a call', async t => {
  const s = setup(t, [ok, { session: true, events: turn(), last: SECOND }]);
  await s.first();
  appendFileSync(join(s.paths.home, 'sessions', 'rollout.jsonl'), 'an intervening turn\n');
  const result = await s.second();
  assert.equal(result.outcome, 'unaccepted');
  assert.equal(result.condition, 'store');
  assert.equal(s.callsOf().length, 1);
  assert.equal(existsSync(s.paths.claim), false);
});

test('a continuation whose stream names another thread is not accepted', async t => {
  const s = setup(t, [ok, { session: true, events: turn(OTHER), last: SECOND }]);
  await s.first();
  const result = await s.second();
  assert.equal(result.outcome, 'unaccepted');
  assert.equal(result.condition, 'thread');
});

test('a continuation with two turns is not accepted', async t => {
  const s = setup(t, [ok, { session: true, events: [...turn(), { type: 'turn.started' }, { type: 'turn.completed', usage: USAGE }], last: SECOND }]);
  await s.first();
  const result = await s.second();
  assert.equal(result.outcome, 'unaccepted');
  assert.equal(result.condition, 'turns');
});

test('a continuation finds the claim file already held: no call, the claim left as it was', async t => {
  const s = setup(t, [ok, { session: true, events: turn(), last: SECOND }]);
  await s.first();
  writeFileSync(s.paths.claim, 'held by another\n');
  const result = await s.second();
  assert.equal(result.outcome, 'unaccepted');
  assert.equal(result.condition, 'claim');
  assert.equal(s.callsOf().length, 1);
  assert.equal(readFileSync(s.paths.claim, 'utf8'), 'held by another\n');
});

test('a continuation that fails names the failure class and leaves the batch state unchanged', async t => {
  const s = setup(t, [ok, { events: [...started(), { type: 'turn.failed', error: { message: 'stream disconnected' } }], exit: 1 }]);
  await s.first();
  const result = await s.second();
  assert.equal(result.outcome, 'unaccepted');
  assert.equal(result.condition, 'call');
  assert.equal(result.failure, 'provider');
  assert.equal(batchFailure(s.ids.instance, 'run-1'), null);
});
