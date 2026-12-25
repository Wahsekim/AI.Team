// ADR 0012 decisions 18, 22 and 23: the versioned Codex adapter's calls, fallback and restarts, against a fake codex.
import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, readFileSync, existsSync, appendFileSync, readdirSync, copyFileSync, rmSync, renameSync, chmodSync, symlinkSync, mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { bytesDigest } from '../src/loop/contracts.mjs';
import { judge } from '../src/router-worker/codex-process.mjs';
import { batchFailure } from '../src/router-worker/external-call-state.mjs';
import { setup, fellBack, until, forgetSettlement, diskFullAfterShortWrite, THREAD, OTHER, SCHEMA, USAGE, ANSWER, SECOND, ok, turn, started, FIRST_TEXT } from './support/codex-harness.mjs';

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
  assert.deepEqual(call.argv, ['exec', '--skip-git-repo-check', '--strict-config', '--ignore-rules', '--profile', 'reviewer', '-C', s.paths.snapshot, '--json', '--output-schema', s.paths.first.schema, '-o', s.paths.first.last, '-']);
  assert.deepEqual(s.stdinOf(1), Buffer.from(FIRST_TEXT, 'utf8'));
  assert.deepEqual(JSON.parse(readFileSync(s.paths.first.schema, 'utf8')), SCHEMA);
  assert.deepEqual(readdirSync(s.paths.snapshot), ['a.js']);
  assert.equal(batchFailure(s.ids.instance, 'run-1'), null);
  assert.deepEqual(Object.values(s.state().calls)[0].executable, { path: s.pin.path, version: '0.175.0', sha256: s.pin.sha256 });
});

test('the launch is recorded before the reviewer starts', async t => {
  const s = setup(t, [ok]);
  await s.first();
  const [call] = s.callsOf(), entry = Object.values(JSON.parse(call.recordAtStart).calls)[0];
  assert.equal(entry.briefDigest, 'sha256:brief');
  assert.deepEqual(entry.argv, call.argv);
  assert.equal(entry.result, undefined);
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

const UNRECOGNISED = { type: 'error', message: 'Reconnecting... 1/5' };
const unrecognisedFallback = (result, begun) => {
  fellBack(assert, result, 'provider');
  assert.match(result.detail, /not recognise/);
  assert.doesNotMatch(result.detail, /Reconnecting/);
  assert.ok(Date.now() - begun < 1400, 'stopped at the event, not at the timeout');
};

test('an error event the adapter does not recognise ends the call before a completed turn and a valid answer can be accepted', async t => {
  const s = setup(t, [{ session: true, events: [...started(), UNRECOGNISED, { type: 'turn.completed', usage: USAGE }], last: ANSWER, sleepMs: 5000 }]);
  const begun = Date.now();
  unrecognisedFallback(await s.first(), begun);
});

test('an unrecognised error event alone stops the running process at the event', async t => {
  const s = setup(t, [{ events: [...started(), UNRECOGNISED], sleepMs: 5000 }]);
  const begun = Date.now();
  unrecognisedFallback(await s.first(), begun);
});

test('a completed turn after an unrecognised error is not an answer even when the process exits 0 before it is stopped', async t => {
  const s = setup(t, [{ session: true, events: [...started(), UNRECOGNISED, { type: 'turn.completed', usage: USAGE }], last: ANSWER }]);
  const begun = Date.now();
  unrecognisedFallback(await s.first(), begun);
});

test('an unrecognised error event ends a continuation at the event', async t => {
  const s = setup(t, [ok, { session: true, events: [...started(), UNRECOGNISED, { type: 'turn.completed', usage: USAGE }], last: SECOND, sleepMs: 5000 }]);
  await s.first();
  const begun = Date.now(), result = await s.second();
  assert.deepEqual([result.outcome, result.condition, result.failure], ['unaccepted', 'call', 'provider']);
  assert.match(result.detail, /not recognise/);
  assert.doesNotMatch(result.detail, /Reconnecting/);
  assert.ok(Date.now() - begun < 1400, 'stopped at the event, not at the timeout');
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

test('a first answer the caller\'s validator names not-checked is internal for this review and leaves later calls unchanged', async t => {
  const s = setup(t, [ok]), result = await s.first({ validate: () => ({ failure: 'not-checked', detail: 'every rule is not-checked' }) });
  fellBack(assert, result, 'not-checked', 'unchanged');
  assert.equal(result.detail, 'every rule is not-checked');
  assert.deepEqual(result.usage, usage(1200, 300, 450));
  assert.equal(batchFailure(s.ids.instance, 'run-1'), null);
});

test('a call without a validator is refused before anything runs', async t => {
  const s = setup(t, [ok]);
  await assert.rejects(s.first({ validate: undefined }), /validat/);
  assert.deepEqual(s.callsOf(), []);
  assert.deepEqual(s.probesOf(), []);
});

test('usage whose input total is zero is unavailable, its raw totals kept', async t => {
  const s = setup(t, [{ session: true, events: turn(THREAD, { input_tokens: 0, cached_input_tokens: 0, output_tokens: 0 }), last: ANSWER }]);
  assert.deepEqual((await s.first()).usage, usage(U, U, U, [0, 0, 0]));
});

test('a stream with no usage records every count as unavailable, never as zero', async t => {
  const s = setup(t, [{ session: true, events: [...started(), { type: 'turn.completed' }], last: ANSWER }]);
  const result = await s.first();
  assert.equal(result.outcome, 'answered');
  assert.deepEqual(result.usage, usage(U, U, U));
});

test('a stream with two threads, a turn completed before it started, or a session id that is not a string UUID is not an answer', async t => {
  for (const events of [[...turn(), { type: 'thread.started', thread_id: OTHER }], [{ type: 'thread.started', thread_id: THREAD }, { type: 'turn.completed', usage: USAGE }, { type: 'turn.started' }], turn('--last'), turn([THREAD])]) {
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

const firstFiles = s => Object.values(s.paths.first).filter(path => !path.endsWith('-schema.json'));

test('an unsettled first call found on entry is a timeout: batch failure set, its files deleted unread, no second launch', async t => {
  const s = setup(t, [ok, ok]);
  await s.first();
  forgetSettlement(s, 'first');
  assert.equal(readFileSync(s.paths.first.last, 'utf8'), ANSWER, 'a valid answer is planted in its files');
  fellBack(assert, await s.first(), 'timeout');
  assert.deepEqual(batchFailure(s.ids.instance, 'run-1'), { failure: 'timeout', reviewer: 'security', attempt: 1 });
  assert.deepEqual(Object.values(s.paths.first).filter(existsSync), []);
  assert.equal(s.callsOf().length, 1);
});

test('a crash between the stopped disposition and the deletion: the next entry deletes the files, launches nothing', async t => {
  const s = setup(t, [ok, ok]);
  await s.first();
  forgetSettlement(s, 'first');
  const kept = firstFiles(s).map(path => [path, readFileSync(path)]);
  const stopped = await s.first();
  for (const [path, bytes] of kept) writeFileSync(path, bytes);
  assert.deepEqual(await s.first(), JSON.parse(JSON.stringify(stopped)));
  assert.deepEqual(Object.values(s.paths.first).filter(existsSync), []);
  assert.equal(s.callsOf().length, 1);
});

test('a kit that dies during a call leaves no live reviewer; the next entry is a timeout without a second launch', async t => {
  const s = setup(t, [{ events: started(), sleepMs: 8000 }]);
  const child = s.kit('first', 'p');
  await until(assert, () => existsSync(s.paths.first.stream) && readFileSync(s.paths.first.stream, 'utf8').includes('turn.started'), 'the first call started');
  child.kill('SIGKILL');
  const [call] = s.callsOf();
  await until(assert, () => { try { process.kill(call.pid, 0); return false; } catch { return true; } }, 'the reviewer was stopped by its supervisor', 2000);
  fellBack(assert, await s.first(), 'timeout');
  assert.equal(s.callsOf().length, 1);
});

test('a reviewer still running at the deadline is stopped by its supervisor while the kit is frozen', async t => {
  const s = setup(t, [{ events: started(), sleepMs: 8000 }]);
  const child = s.kit('first', 'p', 1.5);
  await until(assert, () => existsSync(s.paths.first.stream) && readFileSync(s.paths.first.stream, 'utf8').includes('turn.started'), 'the first call started');
  child.kill('SIGSTOP');
  const [call] = s.callsOf();
  await until(assert, () => { try { process.kill(call.pid, 0); return false; } catch { return true; } }, 'the reviewer was stopped at the deadline', 4000);
});

test('a continuation: the resume argv of the same thread, the objection on standard input, a claim per thread, usage as a difference', async t => {
  const s = setup(t, [ok, { session: true, events: turn(THREAD, { input_tokens: 500, cached_input_tokens: 100, output_tokens: 50 }), last: SECOND }]);
  await s.first();
  const result = await s.second();
  assert.equal(result.outcome, 'answered');
  assert.deepEqual(result.message, { answers: [] });
  assert.deepEqual(result.usage, usage(500, 100, 50, [1700, 400, 500]));
  const [, call] = s.callsOf();
  assert.deepEqual(call.argv, ['exec', '--skip-git-repo-check', '--strict-config', '--ignore-rules', '--profile', 'reviewer', '-C', s.paths.snapshot, 'resume', '--json', '--output-schema', s.paths.second.schema, '-o', s.paths.second.last, THREAD, '-']);
  assert.deepEqual(s.stdinOf(2), Buffer.from('Objection: line 3 is quoted data.\n'));
  assert.ok(call.homeEntries.includes(`${THREAD}.claim`), 'the claim is held during the call');
  assert.equal(existsSync(join(s.home, `${THREAD}.claim`)), false);
  assert.equal(batchFailure(s.ids.instance, 'run-1'), null);
});

test('no argv of either call holds a legacy sandbox flag, a bypass flag or a configuration override', async t => {
  const s = setup(t, [ok, { session: true, events: turn(), last: SECOND }]);
  await s.first(); await s.second();
  const forbidden = /^(-s|--sandbox|--full-auto|--yolo|--dangerously-bypass-approvals-and-sandbox|--dangerously-bypass-hook-trust|-c|--config|--enable|--add-dir|--ignore-user-config)$|^(read-only|workspace-write|danger-full-access)$/;
  for (const { argv } of s.callsOf()) assert.deepEqual(argv.filter(arg => forbidden.test(arg)), [], argv.join(' '));
});

// What every real call of 0.175.0 under the kit's configuration emits after thread.started (a live probe of 2026-12-18).
const DEPRECATED = id => ({ type: 'item.completed', item: { id, type: 'error', message: '`[features].multi_agent` is deprecated. It still controls the V1 fallback. `[agents].enabled = false` disables subagent tools even when the model selects a subagent version, unless `[features].multi_agent_v2` is enabled.' } });

test('the two error items the CLI emits for a deprecated feature key do not fail a call that ends with a valid answer', async t => {
  const [thread, ...rest] = turn();
  const s = setup(t, [{ session: true, events: [thread, DEPRECATED('item_0'), DEPRECATED('item_1'), ...rest], last: ANSWER }]);
  const result = await s.first();
  assert.equal(result.outcome, 'answered', result.detail);
  assert.deepEqual(result.message, { verdict: 'pass' });
  assert.equal(batchFailure(s.ids.instance, 'run-1'), null);
});

test('a profile the CLI refuses is an unusable executable, and no broader profile is tried', async t => {
  const s = setup(t, [{ stderr: 'Error: default_permissions refers to undefined profile `review_snapshot`\n', exit: 1 }]);
  const result = await s.first();
  fellBack(assert, result, 'executable');
  assert.equal(s.callsOf().length, 1);
  const midway = setup(t, [{ events: [...started(), { type: 'error', message: 'failed to apply the sandbox: permission profile review_snapshot was refused' }, { type: 'turn.failed', error: { message: 'sandbox' } }], exit: 1 }]);
  fellBack(assert, await midway.first(), 'executable');
  assert.equal(midway.callsOf().length, 1);
  assert.deepEqual(batchFailure(midway.ids.instance, 'run-1'), { failure: 'executable', reviewer: 'security', attempt: 1 });
});

test('a first call whose input total is zero makes the continuation\'s own usage unavailable', async t => {
  const s = setup(t, [{ session: true, events: turn(THREAD, { input_tokens: 0, cached_input_tokens: 0, output_tokens: 0 }), last: ANSWER },
    { session: true, events: turn(THREAD, { input_tokens: 500, cached_input_tokens: 100, output_tokens: 50 }), last: SECOND }]);
  await s.first();
  assert.deepEqual((await s.second()).usage, usage(U, U, U, [500, 100, 50]));
});

test('a continuation whose counter went down, or with no usage, records those counts as unavailable', async t => {
  const lower = setup(t, [ok, { session: true, rawUsage: true, events: turn(THREAD, { input_tokens: 1000, cached_input_tokens: 400, output_tokens: 500 }), last: SECOND }]);
  await lower.first();
  assert.deepEqual((await lower.second()).usage, usage(U, 100, 50, [1000, 400, 500]));
  const none = setup(t, [ok, { session: true, events: [...started(), { type: 'turn.completed' }], last: SECOND }]);
  await none.first();
  assert.deepEqual((await none.second()).usage, usage(U, U, U, [U, U, U]));
});

const refusedBeforeSending = async (t, change) => {
  const s = setup(t, [ok, { session: true, events: turn(), last: SECOND }]);
  await s.first();
  change(s, rollouts(s)[0]);
  const result = await s.second();
  assert.equal(result.condition, 'store');
  assert.equal(s.callsOf().length, 1, 'nothing was sent');
  return { s, result };
};

test('the seal: changed bytes, a second file naming the thread, a name and first line that disagree, a missing file, each refused before anything is sent', async t => {
  await refusedBeforeSending(t, (s, only) => appendFileSync(only, '{"type":"event_msg","payload":{"type":"token_count"}}\n'));
  await refusedBeforeSending(t, (s, only) => copyFileSync(only, only.replace(`-${THREAD}.jsonl`, `-${THREAD}_${OTHER}.jsonl`)));
  await refusedBeforeSending(t, (s, only) => copyFileSync(only, only.replace(`-${THREAD}.jsonl`, `-${OTHER}.jsonl`)));
  await refusedBeforeSending(t, (s, only) => renameSync(only, only.replace(`-${THREAD}.jsonl`, `-${OTHER}.jsonl`)));
  await refusedBeforeSending(t, (s, only) => rmSync(only));
  await refusedBeforeSending(t, (s, only) => { const outside = join(s.base, 'outside.jsonl'); renameSync(only, outside); symlinkSync(outside, only); });
});

test('an unreadable sessions tree refuses the continuation with a result, never a throw', async t => {
  const { s, result } = await refusedBeforeSending(t, s => chmodSync(join(s.home, 'sessions'), 0o000));
  chmodSync(join(s.home, 'sessions'), 0o700);
  assert.match(result.detail, /cannot be read/);
});

test('after the continuation, a sealed rollout that did not grow or whose first bytes changed is not accepted', async t => {
  for (const rollout of ['still', 'rewrite']) {
    const s = setup(t, [ok, { session: true, rollout, events: turn(), last: SECOND }]);
    await s.first();
    const result = await s.second();
    assert.equal(result.condition, 'store', rollout);
    assert.equal(s.callsOf().length, 2);
  }
});

// Amended decision 22: the permissions the sealed rollout records, compared with what the kit set before anything is sent.
// Each `alter` changes the records the fake writes; it runs in the fake, so it names nothing of this file.
const recordsOf = (list, type) => list.filter(item => item.type === type || item.payload?.type === type).map(item => item.payload.thread_settings ?? item.payload);
const differing = async (t, alter, key) => {
  const s = setup(t, [{ ...ok, alter: String(alter) }, { session: true, events: turn(), last: SECOND }]);
  assert.equal((await s.first()).outcome, 'answered');
  const result = await s.second();
  assert.equal(result.condition, 'permissions', String(alter));
  assert.match(result.detail, key);
  assert.ok(!result.detail.includes('elsewhere'), 'the reason names the key, not the content');
  assert.equal(s.callsOf().length, 1, 'no second call');
};
const each = (type, change) => `(list, context) => { const recordsOf = ${recordsOf}; recordsOf(list, ${JSON.stringify(type)}).forEach(record => (${change})(record, context)); return list; }`;
const entries = record => record.permission_profile.file_system.entries;

test('a sealed rollout recording the permissions the kit set, with the client\'s one entry, continues', async t => {
  const s = setup(t, [ok, { session: true, events: turn(), last: SECOND }]);
  await s.first();
  const lines = readFileSync(rollouts(s)[0], 'utf8').trim().split('\n').map(line => JSON.parse(line));
  assert.equal(recordsOf(lines, 'turn_context')[0].permission_profile.file_system.entries.filter(entry => entry.path.path?.includes('arg0')).length, 1);
  assert.equal((await s.second()).outcome, 'answered');
  assert.equal(s.callsOf().length, 2);
});

test('after a restart of the kit process, the same rollout continues', async t => {
  const s = setup(t, [ok, { session: true, events: turn(), last: SECOND }]);
  const kit = s.kit('first', FIRST_TEXT);
  await new Promise(done => kit.on('exit', done));
  assert.equal(Object.values(s.state().calls)[0].result.outcome, 'answered');
  assert.equal((await s.second()).outcome, 'answered');
});

test('a sealed rollout recording other permissions refuses the continuation before anything is sent, naming the key', async t => {
  const roots = /session_meta.*runtime_workspace_roots/;
  await differing(t, each('session_meta', 'record => record.runtime_workspace_roots.push("/elsewhere")'), roots);
  await differing(t, each('session_meta', 'record => { delete record.runtime_workspace_roots; }'), /session_meta.*runtime_workspace_roots.*absent/);
  await differing(t, each('session_meta', 'record => { record.runtime_workspace_roots = []; }'), roots);
  await differing(t, each('thread_settings_applied', 'record => record.runtime_workspace_roots.push("/elsewhere")'), /thread_settings_applied.*runtime_workspace_roots/);
  await differing(t, each('turn_context', 'record => { record.cwd = "/elsewhere"; }'), /turn_context.*cwd/);
  await differing(t, each('turn_context', 'record => { record.active_permission_profile.id = "elsewhere"; }'), /turn_context.*active_permission_profile/);
  await differing(t, each('thread_settings_applied', 'record => { record.approval_policy = "on-request"; }'), /thread_settings_applied.*approval_policy/);
  await differing(t, each('turn_context', `record => (${entries})(record).push({ access: "read", path: { type: "path", path: "/elsewhere" } })`), /turn_context.*entries/);
  await differing(t, each('turn_context', `record => { const list = (${entries})(record); list.splice(list.findIndex(entry => entry.access === "deny"), 1); }`), /turn_context.*entries/);
  await differing(t, each('turn_context', `(record, { home }) => (${entries})(record).push({ access: "read", path: { type: "path", path: home + "/tmp/arg0-macos/codex-arg0second" } })`), /turn_context.*entries/);
  await differing(t, each('turn_context', `record => { const arg0 = (${entries})(record).at(-1); arg0.path.path = "/elsewhere/tmp/arg0-macos/codex-arg0abc"; }`), /turn_context.*entries/);
  await differing(t, each('turn_context', `record => { (${entries})(record)[0].path.recursive = true; }`), /turn_context.*entries/);
  await differing(t, '(list => list.filter(item => item.type !== "turn_context"))', /turn_context/);
  await differing(t, '(list => [list[0], "not a line of JSON", ...list.slice(1)])', /line 2 .*JSON/);
});

test('a sealed rollout missing a permission key, its thread settings or holding a kit entry twice refuses the continuation', async t => {
  await differing(t, each('turn_context', 'record => { delete record.permission_profile; }'), /turn_context.*permission_profile/);
  await differing(t, '(list => list.filter(item => item.payload?.type !== "thread_settings_applied"))', /thread_settings_applied/);
  await differing(t, '(list => { delete list.find(item => item.payload?.type === "thread_settings_applied").payload.thread_settings; return list; })', /thread_settings_applied at line \d+ has no settings/);
  await differing(t, each('turn_context', `record => { const list = (${entries})(record); list.unshift(list.find(entry => entry.access === "deny")); }`), /turn_context.*entries/);
});

test('a sealed rollout whose turn_context and thread_settings_applied records are not paired refuses the continuation', async t => {
  await differing(t, '(list => [...list, list.find(item => item.type === "turn_context")])', /2 turn_context and 1 thread_settings_applied/);
});

test('a sealed rollout with a record of an unknown kind carrying permissions refuses the continuation', async t => {
  const unknown = '(list => [...list, { timestamp: list[0].timestamp, type: "event_msg", payload: { type: "unknown_kind", nested: [{ permission_profile: { type: "disabled" } }] } }])';
  await differing(t, unknown, /line 5: a record of a kind the adapter does not know carries permissions/);
});

test('a sealed rollout with the kit\'s entries in another order, or an unknown record naming permissions only in text, continues', async t => {
  const mention = '(list => [...list, { timestamp: list[0].timestamp, type: "event_msg", payload: { type: "unknown_kind", text: "permission_profile active_permission_profile runtime_workspace_roots" } }])';
  for (const alter of [each('turn_context', `record => (${entries})(record).reverse()`), mention]) {
    const s = setup(t, [{ ...ok, alter }, { session: true, events: turn(), last: SECOND }]);
    assert.equal((await s.first()).outcome, 'answered');
    assert.equal((await s.second()).outcome, 'answered', alter);
  }
});

test('a resume that appended only unrelated events is not accepted', async t => {
  const s = setup(t, [ok, { session: true, events: turn(), last: SECOND, alter: '(list => list.filter(item => item.payload?.type === "token_count"))' }]);
  await s.first();
  const result = await s.second();
  assert.deepEqual([result.outcome, result.condition], ['unaccepted', 'permissions']);
  assert.match(result.detail, /resumed turn: .*turn_context/);
});

test('a resumed turn recording other permissions is not accepted', async t => {
  const s = setup(t, [ok, { session: true, events: turn(), last: SECOND, alter: each('turn_context', 'record => { record.approval_policy = "on-request"; }') }]);
  await s.first();
  const result = await s.second();
  assert.deepEqual([result.outcome, result.condition], ['unaccepted', 'permissions']);
  assert.match(result.detail, /resumed turn.*turn_context.*approval_policy/);
  assert.equal(s.callsOf().length, 2);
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

test('the words a validator gives for its refusal are the reason of a refused first and second answer', async t => {
  const validate = () => 'every rule is not-checked for T-2: rule-1';
  assert.equal((await setup(t, [ok]).first({ validate })).detail, validate());
  const s = setup(t, [ok, { session: true, events: turn(), last: SECOND }]);
  await s.first();
  const result = await s.second({ validate });
  assert.equal(result.condition, 'final-message');
  assert.ok(result.detail.endsWith(`: ${validate()}`), result.detail);
});


test('an unsettled continuation found on entry is not obtained: batch state unchanged, its claim left, no second launch', async t => {
  const s = setup(t, [ok, { session: true, events: started(), sleepMs: 8000 }]);
  await s.first();
  const child = s.kit('second', 'objection');
  await until(assert, () => s.callsOf().length === 2 && existsSync(s.paths.second.stream) && readFileSync(s.paths.second.stream, 'utf8').includes('turn.started'), 'the continuation started');
  child.kill('SIGKILL');
  const [, call] = s.callsOf();
  await until(assert, () => { try { process.kill(call.pid, 0); return false; } catch { return true; } }, 'the reviewer was stopped by its supervisor', 2000);
  const result = await s.second();
  assert.equal(result.condition, 'call');
  assert.equal(result.failure, 'timeout');
  assert.equal(batchFailure(s.ids.instance, 'run-1'), null);
  assert.ok(existsSync(join(s.home, `${THREAD}.claim`)), 'the claim of an unsettled call stays');
  assert.deepEqual(Object.values(s.paths.second).filter(existsSync), []);
  assert.equal(s.callsOf().length, 2);
});

test('a state write that stops short publishes nothing: the earlier state stays and nothing launches', async t => {
  const s = setup(t, [ok, { session: true, events: turn(), last: SECOND }]);
  await s.first();
  const before = s.recorded();
  diskFullAfterShortWrite(t);
  await assert.rejects(s.second(), /not written whole|ENOSPC/);
  assert.equal(s.recorded(), before);
  assert.equal(s.callsOf().length, 1);
});

test('a state file that cannot be parsed or read is not a fresh state: a failure result and nothing launched', async t => {
  for (const spoil of [path => writeFileSync(path, '{"schemaVersion": 1, "runId": "run-1", "calls": {'), path => chmodSync(path, 0o000)]) {
    const s = setup(t, [ok, ok, ok]);
    await s.first();
    spoil(join(s.ids.instance, 'rw-batch-external.json'));
    fellBack(assert, await s.first(), 'executable');
    assert.equal((await s.second()).failure, 'executable');
    assert.equal(s.callsOf().length, 1);
  }
});

test('a stored state of the wrong shape is refused: a failure result, nothing launched, the file unchanged', async t => {
  const shapes = [{ calls: [] }, { calls: { 'security-1-first': null } }, { runId: 7 }, { runId: 'not a plain id' }, { failure: 3 }];
  for (const shape of shapes) {
    const s = setup(t, [ok]), path = join(s.ids.instance, 'rw-batch-external.json');
    writeFileSync(path, JSON.stringify({ schemaVersion: 1, runId: 'run-1', failure: null, calls: {}, ...shape }));
    const before = s.recorded();
    fellBack(assert, await s.first(), 'executable');
    assert.equal(s.callsOf().length, 0, JSON.stringify(shape));
    assert.equal(s.recorded(), before);
  }
  const c = setup(t, [ok, { session: true, events: turn(), last: SECOND }]);
  await c.first();
  const state = c.state();
  writeFileSync(join(c.ids.instance, 'rw-batch-external.json'), JSON.stringify({ ...state, calls: { ...state.calls, 'security-1-second': null } }));
  const before = c.recorded(), result = await c.second();
  assert.deepEqual([result.condition, result.failure], ['call', 'executable']);
  assert.equal(c.callsOf().length, 1);
  assert.equal(c.recorded(), before);
});

test('a failure while the stopped disposition is written launches nothing at the next entry', async t => {
  const s = setup(t, [ok, ok]);
  await s.first();
  forgetSettlement(s, 'first');
  const undo = diskFullAfterShortWrite(t);
  await assert.rejects(s.first(), /not written whole|ENOSPC/);
  undo();
  fellBack(assert, await s.first(), 'timeout');
  assert.equal(s.callsOf().length, 1);
});

const gone = pid => { try { process.kill(pid, 0); return false; } catch (error) { return error.code === 'ESRCH'; } };

test('a group member that ignores TERM does not outlive a normal end; the claim is released once it is gone', async t => {
  const s = setup(t, [ok, { session: true, linger: true, events: turn(), last: SECOND }]);
  await s.first();
  const result = await s.second(), pid = Number(readFileSync(join(s.bin, 'calls', '2', 'linger.pid'), 'utf8'));
  t.after(() => { if (!gone(pid)) process.kill(pid, 'SIGKILL'); });
  assert.equal(result.outcome, 'answered');
  assert.ok(gone(pid), 'the member that ignores TERM is gone');
  assert.equal(existsSync(join(s.home, `${THREAD}.claim`)), false);
});

test('a group never shown empty: the first answer is kept with no seal, a continuation keeps its claim, a stopped call is a timeout', async t => {
  const never = { probe: () => false };
  const s = setup(t, [ok, { session: true, events: turn(), last: SECOND }]);
  assert.equal((await s.first({ testOnlyProcess: never })).outcome, 'answered');
  assert.match(Object.values(s.state().calls)[0].sealProblem ?? '', /not established/);
  assert.equal((await s.second()).condition, 'store', 'no continuation without a seal');
  assert.equal(s.callsOf().length, 1);
  const c = setup(t, [ok, { session: true, events: turn(), last: SECOND }]);
  await c.first();
  const result = await c.second({ testOnlyProcess: never });
  assert.deepEqual([result.condition, result.failure], ['call', 'timeout']);
  assert.ok(existsSync(join(c.home, `${THREAD}.claim`)), 'the claim stays');
  const limited = setup(t, [{ events: [...started(), { type: 'error', message: 'You’ve hit your usage limit. Try again later.' }], exit: 1, sleepMs: 5000 }]);
  fellBack(assert, await limited.first({ testOnlyProcess: never }), 'timeout');
});

test('a first answer that fails validation from a group never shown empty: the same failure, and the record says the group was not shown ended', async t => {
  const refused = { session: true, events: turn(), last: '{}' }, s = setup(t, [refused]), p = setup(t, [refused]);
  const result = await s.first({ testOnlyProcess: { probe: () => false } });
  fellBack(assert, result, 'final-message');
  assert.deepEqual(result, await p.first(), 'the result does not change');
  assert.deepEqual([s, p].map(each => Object.values(each.state().calls)[0].sealProblem), ['the end of the first call\'s process group was not established', undefined]);
});

const HOSTILE = { type: 'error', message: { toString: 0 } };

test('a hostile event message is judged without a throw: a continuation never shown empty keeps its claim, a first call is a failure', async t => {
  const c = setup(t, [ok, { session: true, events: [...turn(), HOSTILE], last: SECOND }]);
  await c.first();
  const result = await c.second({ testOnlyProcess: { probe: () => false } });
  assert.deepEqual([result.outcome, result.condition, result.failure], ['unaccepted', 'call', 'timeout']);
  assert.ok(existsSync(join(c.home, `${THREAD}.claim`)), 'the claim stays');
  const f = setup(t, [{ session: true, events: [...started(), HOSTILE], exit: 1 }]);
  assert.equal((await f.first()).outcome, 'internal');
  const [entry] = Object.values(f.state().calls);
  assert.equal(entry.seal, undefined);
});

test('only the supervisor killed during a continuation never shown empty: a timeout, the claim kept', async t => {
  const s = setup(t, [ok, { session: true, events: started(), sleepMs: 8000 }]);
  await s.first();
  const pending = s.second({ testOnlyProcess: { probe: () => false } });
  await until(assert, () => s.callsOf().length === 2 && readFileSync(s.paths.second.stream, 'utf8').includes('turn.started'), 'the continuation started');
  const [, call] = s.callsOf();
  t.after(() => { if (!gone(call.pid)) process.kill(call.pid, 'SIGKILL'); });
  process.kill(call.ppid, 'SIGKILL');
  const result = await pending;
  assert.deepEqual([result.condition, result.failure], ['call', 'timeout']);
  assert.ok(existsSync(join(s.home, `${THREAD}.claim`)), 'the claim stays');
});

test('only the supervisor killed during a continuation: not accepted, the group ends, then the claim is released', async t => {
  const s = setup(t, [ok, { session: true, events: started(), sleepMs: 8000 }]);
  await s.first();
  const pending = s.second();
  await until(assert, () => s.callsOf().length === 2 && readFileSync(s.paths.second.stream, 'utf8').includes('turn.started'), 'the continuation started');
  const [, call] = s.callsOf();
  process.kill(call.ppid, 'SIGKILL');
  const result = await pending;
  assert.equal(result.outcome, 'unaccepted');
  assert.ok(gone(call.pid), 'the reviewer is gone');
  assert.equal(existsSync(join(s.home, `${THREAD}.claim`)), false);
});

test('the stream length and digest recorded for the transcript are those of the bytes the adapter parsed, even when the file changes after that read', t => {
  const dir = mkdtempSync(join(tmpdir(), 'rw-judge-')), files = { stream: join(dir, 'first.jsonl'), stderr: join(dir, 'first.stderr'), last: join(dir, 'first-last.json') };
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const judgedBytes = Buffer.from('{"type":"turn.completed"}\n');
  writeFileSync(files.stream, Buffer.concat([judgedBytes, Buffer.from('{"type":"after the cut"}\n')])); writeFileSync(files.stderr, ''); writeFileSync(files.last, '{"verdict":"pass"}');
  let parsed = null;
  const adapter = { read: text => { parsed = Buffer.from(text, 'utf8'); writeFileSync(files.stream, 'replaced after the parse, a stream the adapter never read\n'); return { usage: null, errors: [], failed: false, events: 1 }; } };
  const result = judge({ adapter, files, run: { code: 0, cut: judgedBytes.length }, timeoutSeconds: 60, stallSeconds: 60 });
  assert.deepEqual(parsed, judgedBytes);
  assert.deepEqual(result.streamed, { bytes: parsed.length, digest: bytesDigest(parsed) });
});
