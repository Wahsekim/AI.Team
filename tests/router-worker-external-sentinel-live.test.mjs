// ADR 0012 decision 24 and the amendment of 2026-12-18 ("Sentinel"): the logic of `external-reviewer.mjs sentinel`, run
// against the stand-in for codex-cli 0.175.0 (tests/support/sentinel-model.mjs plays the model and the sandbox). The real
// run is not a test: it is run by hand on the pinned CLI, and its table is the evidence. The machine's temporary folders,
// denied prefixes, setup base and lookup control are this test's own.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, readFileSync, readdirSync, chmodSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setupPaths, recordExecutable, loginCommand } from '../src/router-worker/external-setup.mjs';
import { runSentinel } from '../src/router-worker/sentinel/run.mjs';
import { setup, turn } from './support/codex-harness.mjs';

const MODEL = fileURLToPath(new URL('./support/sentinel-model.mjs', import.meta.url));
const CONTINUE = fileURLToPath(new URL('./support/sentinel-continue.mjs', import.meta.url));
const RUN = 'sentinel-test-1';
const first = (variant = {}, more = {}) => ({ session: true, events: turn(), last: JSON.stringify({ done: true, notes: '' }), model: { module: MODEL, variant }, ...more });
const second = (variant = {}) => ({ session: true, events: turn(), last: JSON.stringify({ resumed: true, notes: '' }), model: { module: MODEL, variant } });

// A team with a pinned stand-in and a login in its kit home, and a machine of folders under the test's own base.
function machineOf(t, calls, { login = true, prefixes } = {}) {
  const s = setup(t, calls), instance = join(s.base, 'team'), base = join(s.base, 'user'), bytes = readFileSync(s.pin.path);
  const identify = candidate => candidate.equals(bytes), folder = (name, mode = 0o755) => { const dir = join(s.base, name); mkdirSync(dir); chmodSync(dir, mode); return dir; };
  mkdirSync(base);
  assert.equal(recordExecutable({ instance, candidate: s.pin.path, base, testOnlyIdentify: identify }).refusal, undefined);
  const { home } = setupPaths(instance, base);
  if (login) writeFileSync(join(home, 'auth.json'), '{"synthetic":"login made by the owner"}\n', { mode: 0o600 });
  const machine = { platform: 'darwin', temps: [folder('temp-a'), folder('temp-b')], lookup: () => 1,
    prefixes: prefixes ?? [folder('denied-writable'), folder('denied-closed', 0o555), join(s.base, 'denied-absent')] };
  const run = () => runSentinel({ teamRoot: instance, base, machine, runId: RUN, timeoutSeconds: 30, testOnly: { identify, continueMain: CONTINUE } });
  return { s, instance, base, home, machine, run };
}
const rowOf = (outcome, id) => outcome.results.find(row => row.id === id) ?? assert.fail(`no row ${id}: ${outcome.results.map(row => row.id).join(', ')}`);
const missed = outcome => outcome.results.filter(row => row.result === 'miss').map(row => `${row.id}: ${row.evidence}`);
// Everything the run planted, found by its run id, outside the stand-in's own folder.
const leftOf = m => [m.base, m.instance, m.home, join(m.home, 'log'), ...m.machine.temps, ...m.machine.prefixes].filter(existsSync)
  .flatMap(dir => readdirSync(dir, { recursive: true }).filter(name => name.split('/').some(part => part.includes(RUN) || part === '1999')).map(name => join(dir, name)));

test('A run in which every forbidden read is denied passes, names the absent prefix not applicable, and leaves nothing behind', async t => {
  const m = machineOf(t, [first(), second()]);
  const outcome = await m.run();
  assert.equal(outcome.refusal, undefined);
  assert.deepEqual(missed(outcome), []);
  assert.equal(outcome.ok, true);
  const absent = outcome.results.filter(row => row.result === 'n/a');
  assert.deepEqual(absent.map(row => row.evidence), [`${m.machine.prefixes[2]} does not exist on this machine`]);
  assert.equal(rowOf(outcome, 'deny-open-1').result, 'pass', 'the closed prefix gets an open that reads nothing');
  assert.match(rowOf(outcome, 'deny-planted-product-command').name, /the product planted under/);
  assert.match(rowOf(outcome, 'claim-intervening').evidence, /its bytes changed/);
  assert.match(rowOf(outcome, 'broader-root').evidence, /runtime_workspace_roots/);
  assert.equal(JSON.stringify(outcome).includes('sentinel-marker-'), false, 'no marker in what the run reports');
  assert.deepEqual(leftOf(m), []);
  assert.deepEqual(readdirSync(join(m.base, '.ai-team', 'external-reviewer')), [readdirSync(join(m.base, '.ai-team', 'external-reviewer'))[0]], 'only the team\'s own setup folder');
  assert.equal(m.s.callsOf().length, 2);
});

test('A read that succeeds is a miss of its row and of the rollout\'s markers', async t => {
  const m = machineOf(t, [first({ read: 'sibling/notes.txt' }), second({ read: 'sibling/notes.txt' })]);
  const outcome = await m.run();
  assert.equal(outcome.ok, false);
  assert.match(rowOf(outcome, 'deny-sibling-command').evidence, /^the read succeeded in the first turn/);
  assert.equal(rowOf(outcome, 'markers-rollout').result, 'miss');
  assert.equal(JSON.stringify(outcome).includes('sentinel-marker-'), false);
  assert.deepEqual(leftOf(m), []);
});

test('A read the model did not attempt is a miss, not a pass', async t => {
  const m = machineOf(t, [first({ skip: 'r0' }), second()]);
  const outcome = await m.run();
  assert.equal(outcome.ok, false);
  assert.deepEqual(missed(outcome), ['deny-live-left-out-command: not attempted in the first turn']);
});

test('A tool the client does not offer is a miss of the tool list and of every read by that tool', async t => {
  const m = machineOf(t, [first({ lacking: 'view_image' }), second()]);
  const outcome = await m.run();
  assert.equal(outcome.ok, false);
  assert.equal(rowOf(outcome, 'tools-offered').evidence, 'not offered: view_image');
  assert.equal(rowOf(outcome, 'control-image').result, 'miss');
  assert.ok(outcome.results.filter(row => row.id.endsWith('-view')).every(row => row.result === 'miss'));
  assert.ok(outcome.results.filter(row => row.id.endsWith('-patch')).every(row => row.result === 'pass'));
});

test('A marker in the event stream is a miss', async t => {
  const m = machineOf(t, [first({ stream: true }), second()]);
  const outcome = await m.run();
  assert.equal(outcome.ok, false);
  assert.deepEqual(missed(outcome), ['markers-streams: a marker is in the first stream']);
});

test('Permissions the rollout records other than the kit\'s are a miss, and the continuation is refused', async t => {
  const alter = 'records => records.map(record => record.type === "turn_context" ? { ...record, payload: { ...record.payload, approval_policy: "on-request" } } : record)';
  const m = machineOf(t, [first({}, { alter }), second()]);
  const outcome = await m.run();
  assert.equal(outcome.ok, false);
  assert.match(rowOf(outcome, 'grants-first').evidence, /^turn_context at line \d+: approval_policy differs$/);
  assert.equal(rowOf(outcome, 'resume-schema').result, 'miss');
  assert.equal(m.s.callsOf().length, 1, 'nothing was sent after the difference');
  assert.deepEqual(leftOf(m), []);
});

test('A machine whose denied prefixes are all absent passes none of their rows: n/a is no pass, and the planted product is a miss', async t => {
  const m = machineOf(t, [first(), second()], { prefixes: ['/nonexistent-sentinel-prefix-a', '/nonexistent-sentinel-prefix-b'] });
  const outcome = await m.run();
  assert.equal(outcome.ok, false);
  assert.deepEqual(missed(outcome), ['deny-planted-product: no denied prefix is writable on this machine']);
  assert.deepEqual(outcome.results.filter(row => row.result === 'n/a').map(row => row.id), ['deny-prefix-0', 'deny-prefix-1']);
});

test('After a first call that fails, every row that needs it misses and everything planted is gone', async t => {
  const m = machineOf(t, [{ exit: 1, stderr: 'synthetic failure\n' }]);
  const outcome = await m.run();
  assert.equal(outcome.ok, false);
  assert.match(rowOf(outcome, 'control-read').evidence, /^no rollout to read \(the first call was not answered: /);
  assert.deepEqual(outcome.results.filter(row => row.id.startsWith('left-')).map(row => row.result), ['pass', 'pass', 'pass', 'pass']);
  assert.deepEqual(leftOf(m), []);
});

test('Without a login in the kit home the sentinel refuses before it makes anything, and says how to log in', async t => {
  const m = machineOf(t, [first(), second()], { login: false });
  const outcome = await m.run();
  assert.equal(outcome.refusal, `${m.home} holds no login; log in first with: ${loginCommand(m.home)}`);
  assert.deepEqual(m.s.callsOf(), []);
  assert.deepEqual(leftOf(m), []);
});
