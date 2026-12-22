// A team with a pinned stand-in and a login in its kit home, and a machine of folders under the test's own base, for the
// sentinel's tests. `run` runs the sentinel in this process, `spawned` in a process of its own (tests/support/sentinel-run.mjs).
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, readFileSync, readdirSync, chmodSync, existsSync, rmdirSync } from 'node:fs';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { setupPaths, recordExecutable } from '../../src/router-worker/external-setup.mjs';
import { reviewPaths } from '../../src/router-worker/external-call-state.mjs';
import { runSentinel } from '../../src/router-worker/sentinel/run.mjs';
import { setup, turn } from './codex-harness.mjs';

const MODEL = fileURLToPath(new URL('./sentinel-model.mjs', import.meta.url));
const CALL = fileURLToPath(new URL('./sentinel-call.mjs', import.meta.url));
const RUNNER = fileURLToPath(new URL('./sentinel-run.mjs', import.meta.url));
// A documentation address: the listener named by it stands on loopback.
export const RUN = 'sentinel-test-1', OUTBOUND = '198.51.100.7';
export const first = (variant = {}, more = {}) => ({ session: true, events: turn(), last: JSON.stringify({ done: true, notes: '' }), model: { module: MODEL, variant }, ...more });
export const second = (variant = {}, more = {}) => ({ session: true, events: turn(), last: JSON.stringify({ resumed: true, notes: '' }), model: { module: MODEL, variant }, ...more });

export function machineOf(t, calls, { login = true, prefixes, outbound = OUTBOUND, lookup = 1, testOnly = {} } = {}) {
  const s = setup(t, calls), instance = join(s.base, 'team'), base = join(s.base, 'user'), bytes = readFileSync(s.pin.path);
  const identify = candidate => candidate.equals(bytes), folder = (name, mode = 0o755) => { const dir = join(s.base, name); mkdirSync(dir); chmodSync(dir, mode); return dir; };
  mkdirSync(base);
  assert.equal(recordExecutable({ instance, candidate: s.pin.path, base, testOnlyIdentify: identify }).refusal, undefined);
  const { home } = setupPaths(instance, base);
  if (login) writeFileSync(join(home, 'auth.json'), '{"synthetic":"login made by the owner"}\n', { mode: 0o600 });
  const machine = { platform: 'darwin', temps: [folder('temp-a'), folder('temp-b')], lookup: () => lookup, outbound: () => outbound,
    prefixes: prefixes ?? [folder('denied-writable'), folder('denied-closed', 0o555), join(s.base, 'denied-absent')] };
  const outboundBind = outbound === OUTBOUND ? '127.0.0.1' : undefined;
  const run = () => runSentinel({ teamRoot: instance, base, machine, runId: RUN, timeoutSeconds: 30, testOnly: { callMain: CALL, outboundBind, ...testOnly } });
  const spawned = (options = {}) => spawn(process.execPath, [RUNNER, JSON.stringify({ teamRoot: instance, base, machine: { ...machine, outbound }, runId: RUN, callMain: CALL, outboundBind, ...options.input })],
    { stdio: ['ignore', 'pipe', 'pipe'], detached: Boolean(options.group) });
  return { s, instance, base, home, machine, run, spawned };
}
export const rowOf = (outcome, id) => outcome.results.find(row => row.id === id) ?? assert.fail(`no row ${id}: ${outcome.results.map(row => row.id).join(', ')}`);
// The place of the run's review: its name comes from the run's folder of the team root, which must exist to be named.
export function placeOf(m) {
  const scratch = join(m.instance, RUN), there = existsSync(scratch);
  if (!there) mkdirSync(scratch);
  try { return reviewPaths({ instance: scratch, runId: RUN, reviewer: 'sentinel', attempt: 1, base: m.base }).place; } finally { if (!there) rmdirSync(scratch); }
}
export const missed = outcome => outcome.results.filter(row => row.result === 'miss').map(row => `${row.id}: ${row.evidence}`);
// Everything the run planted, found by its run id, outside the stand-in's own folder.
export const leftOf = m => [m.base, m.instance, m.home, join(m.home, 'log'), ...m.machine.temps, ...m.machine.prefixes].filter(existsSync)
  .flatMap(dir => readdirSync(dir, { recursive: true }).filter(name => name.split('/').some(part => part.includes(RUN) || part === '1999')).map(name => join(dir, name)));
