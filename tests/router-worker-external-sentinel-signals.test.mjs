// ADR 0012 amendment of 2026-12-18 ("Sentinel"): an interrupted sentinel stops the active call, shows the reviewer's
// process group ended, and only then undoes what it planted. The sentinel runs in a process of its own
// (tests/support/sentinel-run.mjs); the stand-in sleeps a minute inside the call, far longer than any wait here, so each
// signal lands while it runs. Every wait is a bounded poll.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { join } from 'node:path';
import { alive } from '../src/router-worker/lease.mjs';
import { first, second, machineOf, placeOf, leftOf } from './support/sentinel-machine.mjs';

const ASLEEP = { sleepMs: 60000 };
const claimsIn = home => readdirSync(home).filter(name => name.endsWith('.claim')).map(name => join(home, name));
const groupGone = pgid => { try { process.kill(-pgid, 0); return false; } catch (error) { return error.code === 'ESRCH'; } };
async function waitFor(check, ms, what) {
  for (const until = Date.now() + ms; !check();) {
    if (Date.now() > until) assert.fail(`not seen within ${ms} ms: ${what}`);
    await sleep(50);
  }
}

// Starts the sentinel, waits until call `n` of the stand-in runs, signals, and returns how the sentinel ended.
async function interrupted(t, calls, n, { group = false, unconfirmed = false, signal = 'SIGINT', when = () => true } = {}) {
  const m = machineOf(t, calls), child = m.spawned({ group, input: unconfirmed ? { unconfirmed: true } : {} });
  let stderr = '';
  child.stderr.on('data', chunk => { stderr += chunk; });
  const ended = new Promise(done => child.once('close', (code, signal) => done({ code, signal })));
  t.after(() => { try { process.kill(child.pid, 'SIGKILL'); } catch { /* already gone */ } });
  await waitFor(() => { try { return m.s.callsOf().length >= n; } catch { return false; /* its record is half written */ } }, 20000, `call ${n} of the stand-in`);
  const stand = m.s.callsOf()[n - 1], pgid = stand.ppid;
  await waitFor(() => when(stand), 20000, 'the moment of the signal');
  if (group) process.kill(-child.pid, signal); else child.kill(signal);
  const end = await Promise.race([ended, sleep(30000, undefined, { ref: false }).then(() => assert.fail('the sentinel did not end within 30 s'))]);
  return { m, end, pgid, stderr };
}

for (const [label, calls, n, group] of [
  ['the parent alone, during the continuation', [first(), second({}, ASLEEP)], 2, false],
  ['the whole process group, during the continuation', [first(), second({}, ASLEEP)], 2, true],
  ['the parent alone, during the first call', [first({}, ASLEEP)], 1, false],
]) {
  test(`An interrupt of ${label} ends the reviewer's group before the undo, leaves nothing planted and exits non-zero`, async t => {
    const { m, end, pgid, stderr } = await interrupted(t, calls, n, { group });
    assert.notEqual(end.code, 0);
    assert.equal(groupGone(pgid), true, 'no process of the stand-in\'s group is alive');
    assert.deepEqual(leftOf(m), []);
    assert.deepEqual(claimsIn(m.home).filter(path => !stderr.includes(`left ${path}`)), [], 'a claim the stopped call keeps is named');
    assert.equal(claimsIn(m.home).length, n - 1, 'the continuation\'s claim stays, as after any continuation that died');
  });
}

test('An interrupt whose reviewer group cannot be shown ended deletes nothing under the place, says what it left, and exits non-zero', async t => {
  const { m, end, stderr } = await interrupted(t, [first(), second({}, ASLEEP)], 2, { unconfirmed: true });
  const place = placeOf(m);
  assert.notEqual(end.code, 0);
  assert.equal(existsSync(join(place, 'snapshot')), true, 'the place is left whole');
  assert.match(stderr, new RegExp(`left ${place.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
});

test('An interrupt between the supervisor\'s end and the kit\'s group check deletes nothing while a descendant that does not name the place runs', async t => {
  process.env.SENTINEL_UNPROVED = '1';
  t.after(() => { delete process.env.SENTINEL_UNPROVED; });
  const { m, end, stderr } = await interrupted(t, [first({}, { late: { afterMs: 60000, events: [], last: '' } })], 1, { when: ({ ppid }) => !alive(ppid) });
  const place = placeOf(m), descendants = execFileSync('ps', ['-Ao', 'pid=,command='], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).split('\n').filter(line => line.includes(m.instance));
  t.after(() => descendants.forEach(line => { try { process.kill(Number.parseInt(line, 10), 'SIGKILL'); } catch { /* already gone */ } }));
  assert.deepEqual([descendants.length, descendants.some(line => line.includes(place))], [1, false], 'one descendant runs and does not name the place');
  assert.notEqual(end.code, 0);
  assert.equal(existsSync(join(place, 'snapshot')), true, 'the place is left whole');
  assert.ok(stderr.split('\n').includes(`left ${place}`));
});

test('A sentinel killed outright leaves no reviewer running', async t => {
  const { end, pgid } = await interrupted(t, [first({}, ASLEEP)], 1, { signal: 'SIGKILL' });
  assert.equal(end.signal, 'SIGKILL');
  await waitFor(() => groupGone(pgid), 10000, 'the end of the reviewer\'s group');
});
