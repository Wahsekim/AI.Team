// A team, a review folder and the fake codex of fake-codex.mjs, for the Codex adapter tests.
import fs, { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, realpathSync, chmodSync, existsSync, readdirSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { reviewPaths, EXTERNAL_FILE } from '../../src/router-worker/external-call-state.mjs';
import { firstCall, continueCall } from '../../src/router-worker/codex-calls.mjs';
import { removeSnapshot } from '../../src/router-worker/external-snapshot.mjs';

const FAKE = fileURLToPath(new URL('./fake-codex.mjs', import.meta.url));
const CALLS = fileURLToPath(new URL('../../src/router-worker/codex-calls.mjs', import.meta.url));
export const THREAD = '0199aaaa-0000-7000-8000-000000000001', OTHER = '0199aaaa-0000-7000-8000-000000000002';
export const SCHEMA = { type: 'object', required: ['verdict'], properties: { verdict: { type: 'string' } } };
export const SECOND_SCHEMA = { type: 'object', required: ['answers'], properties: { answers: { type: 'array' } } };
export const validFirst = value => typeof value.verdict === 'string', validSecond = value => Array.isArray(value.answers);
export const USAGE = { input_tokens: 1200, cached_input_tokens: 300, output_tokens: 450 };
export const started = (thread = THREAD) => [{ type: 'thread.started', thread_id: thread }, { type: 'turn.started' }];
export const turn = (thread = THREAD, usage = USAGE) => [...started(thread), { type: 'item.completed', item: { id: 'item_0', type: 'agent_message', text: '{}' } }, { type: 'turn.completed', usage }];
export const ANSWER = JSON.stringify({ verdict: 'pass' }), SECOND = JSON.stringify({ answers: [] });
export const ok = { session: true, events: turn(), last: ANSWER };
export const FIRST_TEXT = 'Review é this, no newline at the end';
const sha = bytes => `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
export const payloadOf = text => { const buffer = Buffer.from(text, 'utf8'); return { route: 'external', buffer, sha256: sha(buffer), bytes: buffer.length }; };
// The fake is a script, not a native executable: tests accept exactly its bytes in place of the native check.
const SCRIPT_HEADER = 'const testOnlyIdentify = bytes => bytes.subarray(0, 2).toString() === "#!";';

export function setup(t, calls, { version, under = tmpdir() } = {}) {
  const base = realpathSync(mkdtempSync(join(under, 'rw-codex-')));
  const bin = join(base, 'bin'), instance = join(base, 'team'), home = join(base, 'codex-home');
  // A call counts once the stand-in has written its record: its folder exists while it still reads standard input.
  const callsOf = () => existsSync(join(bin, 'calls')) ? readdirSync(join(bin, 'calls')).sort((a, b) => a - b).map(n => join(bin, 'calls', n, 'call.json')).filter(existsSync).map(file => JSON.parse(readFileSync(file, 'utf8'))) : [];
  const probesOf = () => existsSync(join(bin, 'probes')) ? readdirSync(join(bin, 'probes')).map(n => JSON.parse(readFileSync(join(bin, 'probes', n), 'utf8'))) : [];
  t.after(() => removeSnapshot(base));
  mkdirSync(bin); mkdirSync(instance); mkdirSync(home, { mode: 0o700 });
  writeFileSync(join(home, 'auth.json'), '{"synthetic":"login made by the owner"}\n', { mode: 0o600 });
  const bytes = Buffer.from(`#!${process.execPath}\n${readFileSync(FAKE, 'utf8').replace(/^#!.*\n/, '')}`);
  writeFileSync(join(bin, 'codex'), bytes); chmodSync(join(bin, 'codex'), 0o755);
  writeFileSync(join(bin, 'scenario.json'), JSON.stringify({ version, calls }));
  const ids = { instance, runId: 'run-1', reviewer: 'security', attempt: 1 }, paths = reviewPaths({ ...ids, base });
  mkdirSync(paths.snapshot, { recursive: true }); writeFileSync(join(paths.snapshot, 'a.js'), 'a\n');
  const pin = { path: join(bin, 'codex'), sha256: sha(bytes) };
  const common = { ...ids, base, pin, home, testOnlyIdentify: candidate => candidate.equals(bytes), timeoutSeconds: 1.5 };
  const first = (over = {}) => firstCall({ ...common, briefDigest: 'sha256:brief', payload: payloadOf(FIRST_TEXT), schema: SCHEMA, validate: validFirst, ...over });
  const second = (over = {}) => continueCall({ ...common, payload: payloadOf('Objection: line 3 is quoted data.\n'), schema: SECOND_SCHEMA, validate: validSecond, ...over });
  const stdinOf = n => readFileSync(join(bin, 'calls', String(n), 'stdin.bin'));
  const recorded = () => readFileSync(join(instance, EXTERNAL_FILE), 'utf8');
  const state = () => JSON.parse(recorded());
  // A kit process of its own that runs one call; the test ends or freezes it while the reviewer runs.
  const kit = (kind, text, timeoutSeconds = 30) => {
    const runner = `import { firstCall, continueCall } from ${JSON.stringify(CALLS)}; ${SCRIPT_HEADER}
      const input = JSON.parse(process.argv[1]), buffer = Buffer.from(input.text);
      const ok = input.kind === 'first' ? v => typeof v.verdict === 'string' : v => Array.isArray(v.answers);
      await (input.kind === 'first' ? firstCall : continueCall)({ ...input, testOnlyIdentify, validate: ok, payload: { route: 'external', buffer, sha256: 'sha256:x', bytes: buffer.length } });`;
    const child = spawn(process.execPath, ['--input-type=module', '-e', runner, JSON.stringify({ ...common, testOnlyIdentify: undefined, kind, text, briefDigest: 'sha256:brief', schema: kind === 'first' ? SCHEMA : SECOND_SCHEMA, timeoutSeconds })], { stdio: 'ignore' });
    t.after(() => child.kill('SIGKILL'));
    return child;
  };
  return { base, bin, home, ids, paths, pin, callsOf, probesOf, stdinOf, first, second, recorded, state, kit };
}

export const fellBack = (assert, result, failure, later = 'internal') => {
  assert.equal(result.outcome, 'internal'); assert.equal(result.failure, failure); assert.equal(result.later, later); assert.equal(typeof result.detail, 'string');
};
export const until = async (assert, check, what, ms = 3000) => {
  for (let waited = 0; !check(); waited += 50) { assert.ok(waited < ms, what); await new Promise(done => setTimeout(done, 50)); }
};
// A crash after the call's files were complete and before its result was written.
export function forgetSettlement(s, kind) {
  const state = s.state(), key = Object.keys(state.calls).find(name => name.endsWith(`-${kind}`));
  const { result, seal, sealProblem, stopped, ...rest } = state.calls[key];
  writeFileSync(join(s.ids.instance, EXTERNAL_FILE), JSON.stringify({ ...state, failure: null, calls: { ...state.calls, [key]: rest } }));
  return result;
}

// The state file's next write stops halfway and the disk is then full; other writes pass. Returns the undo.
export function diskFullAfterShortWrite(t) {
  const real = fs.writeSync;
  let cut = false;
  fs.writeSync = (fd, data, ...args) => {
    const bytes = Buffer.from(data);
    if (!bytes.includes('"schemaVersion"')) return real(fd, data, ...args);
    if (cut) throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' });
    cut = true;
    const left = Buffer.isBuffer(data) ? bytes.subarray(args[0] ?? 0) : bytes;
    return real(fd, left.subarray(0, left.length >> 1));
  };
  syncBuiltinESMExports();
  const undo = () => { fs.writeSync = real; syncBuiltinESMExports(); };
  t.after(undo);
  return undo;
}
