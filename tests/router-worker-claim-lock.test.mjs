// The lock around "read, compare, append": one judge at a time among real processes, whatever dies, stops or sleeps.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, readdirSync, existsSync, utimesSync, statSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawn, spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { lockedIn } from '../src/router-worker/review-judge.mjs';
import { Refusal } from '../src/router-worker/batch-record.mjs';

const RECORD = 'record', MODULE = new URL('../src/router-worker/review-judge.mjs', import.meta.url).href;
// Every call on the lock takes a random few milliseconds, so that the gaps between two of them are met.
const WORKER = `import fs, { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { createInterface } from 'node:readline';
const [folder] = process.argv.slice(2), pause = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const read = readFileSync, write = writeFileSync, append = appendFileSync, log = what => append(folder + '/log', what + ' ' + process.pid + '\\n');
for (const name of ['writeFileSync', 'readFileSync', 'lstatSync', 'rmSync', 'unlinkSync', 'mkdirSync', 'rmdirSync', 'readdirSync']) {
  const real = fs[name];
  fs[name] = (path, ...rest) => { if (String(path).includes('.lock')) pause(Math.random() * 8); return real(path, ...rest); };
}
syncBuiltinESMExports();
const { lockedIn } = await import(${JSON.stringify(MODULE)});
const round = fault => lockedIn(folder, () => {
  log('in');
  const count = Number(read(folder + '/counter', 'utf8'));
  pause(3);
  if (fault === 'die') { log('died'); process.kill(process.pid, 'SIGKILL'); pause(60000); }
  if (fault === 'stop') { log('stopped'); process.kill(process.pid, 'SIGSTOP'); }
  write(folder + '/counter', String(count + 1));
  log('out');
}, '${RECORD}');
console.log('ready');
for await (const line of createInterface({ input: process.stdin })) {
  const { rounds, fault, at } = JSON.parse(line);
  while (Date.now() < at) pause(1);
  for (let i = 1; i <= rounds; i++) round(i === rounds ? fault : null);
  console.log('done');
}
`;

function setup(t) {
  const folder = mkdtempSync(join(tmpdir(), 'claim-lock-')), script = join(folder, 'worker.mjs'), lock = join(folder, `${RECORD}.lock`), children = [];
  writeFileSync(script, WORKER); writeFileSync(join(folder, 'counter'), '0'); writeFileSync(join(folder, 'log'), '');
  t.after(async () => {
    for (const { child, ended } of children) { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); await ended; }
    rmSync(folder, { recursive: true, force: true });
  });
  const worker = async () => {
    const child = spawn(process.execPath, [script, folder], { stdio: ['pipe', 'pipe', 'inherit'] }), ended = new Promise(resolve => child.on('close', (code, signal) => resolve(signal ?? code)));
    children.push({ child, ended });
    const said = createInterface({ input: child.stdout })[Symbol.asyncIterator](), heard = async word => assert.equal((await said.next()).value, word);
    await heard('ready');
    return { child, ended, run: (rounds, { fault = null, at = 0 } = {}) => { child.stdin.write(`${JSON.stringify({ rounds, fault, at })}\n`); return fault === 'die' ? ended : heard('done'); } };
  };
  const log = () => readFileSync(join(folder, 'log'), 'utf8').split('\n').filter(Boolean).map(line => line.split(' '));
  // Makes whatever claim stands two minutes old: its age must say nothing about its holder.
  const age = () => {
    const past = new Date(Date.now() - 120000), old = path => { try { utimesSync(path, past, past); } catch (error) { assert.equal(error.code, 'ENOENT'); } };
    let names = []; try { names = readdirSync(lock); } catch (error) { assert.ok(['ENOENT', 'ENOTDIR'].includes(error.code), error.code); }
    for (const name of names) old(join(lock, name));
    old(lock);
  };
  const oneAtATime = rounds => {
    let inside = null;
    for (const [what, pid] of log()) {
      assert.equal(inside, what === 'in' ? null : pid, `${what} ${pid} while ${inside ?? 'nobody'} is inside`);
      if (what === 'in') inside = pid; else if (what !== 'stopped') inside = null;
    }
    assert.equal(log().filter(([what]) => what === 'out').length, rounds);
    assert.equal(Number(readFileSync(join(folder, 'counter'), 'utf8')), rounds);
    assert.equal(existsSync(lock), false, 'nothing is left of the lock');
  };
  return { folder, lock, worker, log, age, oneAtATime };
}
const seen = async (f, what) => { for (let i = 0; i < 3000; i++) { if (f.log().some(([word]) => word === what)) return; await delay(10); } assert.fail(`no worker logged ${what}`); };
const deadPid = () => spawnSync(process.execPath, ['-e', '']).pid;
const refused = run => { let error; try { run(); } catch (thrown) { error = thrown; } assert.ok(error instanceof Refusal, `refused, not ${error ?? 'run'}`); return error.message; };

test('waiters released at once onto a dead holder\'s claim enter one at a time', { timeout: 120000 }, async t => {
  const f = setup(t), waiters = await Promise.all([1, 2, 3, 4].map(f.worker)), TIMES = 10;
  for (let i = 0; i < TIMES; i++) {
    assert.equal(await (await f.worker()).run(1, { fault: 'die' }), 'SIGKILL');
    f.age();
    const at = Date.now() + 50;
    await Promise.all(waiters.map(waiter => waiter.run(1, { at })));
  }
  f.oneAtATime(TIMES * waiters.length);
});

test('a holder stopped past any age is waited for, and goes on alone', { timeout: 120000 }, async t => {
  const f = setup(t), [holder, ...waiters] = await Promise.all([1, 2, 3].map(f.worker));
  const held = holder.run(1, { fault: 'stop' });
  await seen(f, 'stopped'); f.age();
  const waiting = waiters.map(waiter => waiter.run(2));
  await delay(1000);
  const during = f.log().length, wake = setInterval(() => holder.child.kill('SIGCONT'), 100);
  try { await Promise.all([held, ...waiting]); } finally { clearInterval(wake); }
  assert.equal(during, 2, 'nobody entered while the holder was stopped');
  f.oneAtATime(5);
});

test('many rounds of many processes lose no count when one is killed inside', { timeout: 120000 }, async t => {
  const f = setup(t), [dying, ...others] = await Promise.all([1, 2, 3, 4, 5].map(f.worker));
  const killed = dying.run(5, { fault: 'die' }).then(f.age);
  await Promise.all([killed, ...others.map(worker => worker.run(15))]);
  f.oneAtATime(4 + 4 * 15);
});

test('a live holder is waited for up to the bound, then the refusal names its process and its lock file', { timeout: 60000 }, async t => {
  const f = setup(t), holder = await f.worker(), held = holder.run(1, { fault: 'stop' });
  await seen(f, 'stopped'); f.age();
  const reason = refused(() => lockedIn(f.folder, () => {}, RECORD, { waitMs: 200 })), file = reason.match(/record\.lock\S*/)[0];
  assert.match(reason, new RegExp(`process ${holder.child.pid}\\b`, 'i')); assert.match(reason, /Wait for that command to end/); assert.match(reason, /not a kit command, remove/);
  assert.ok(statSync(join(f.folder, file)).isFile(), 'the file named is there to remove');
  rmSync(join(f.folder, file));
  assert.equal(lockedIn(f.folder, () => 'entered', RECORD, { waitMs: 200 }), 'entered');
  const wake = setInterval(() => holder.child.kill('SIGCONT'), 100);
  try { await held; } finally { clearInterval(wake); }
});

test('the earlier kit\'s lock file holds while its process lives, and is never removed: once its process is gone the refusal says to remove it', t => {
  const f = setup(t), left = pid => writeFileSync(f.lock, `${pid} ${Date.now()} 0.5`), enter = () => lockedIn(f.folder, () => 'entered', RECORD, { waitMs: 200 });
  left(process.ppid); f.age();
  assert.match(refused(enter), new RegExp(`process ${process.ppid}\\b.*record\\.lock`, 'i'));
  assert.equal(readFileSync(f.lock, 'utf8').split(' ')[0], String(process.ppid), 'it is left as it was');
  // This process made no such file: its id is one an ended process had before it.
  for (const pid of [deadPid(), process.pid]) {
    left(pid);
    assert.match(refused(enter), /record\.lock of this team was left by an earlier kit.*no kit command is running, remove that file/);
    assert.equal(readFileSync(f.lock, 'utf8').split(' ')[0], String(pid), 'an earlier kit\'s command may have made it since it was read');
  }
  rmSync(f.lock);
  assert.equal(enter(), 'entered');
});

test('the earlier kit\'s lock file with no content is one being written, and is not removed however old', t => {
  const f = setup(t), enter = () => lockedIn(f.folder, () => 'entered', RECORD, { waitMs: 200 });
  writeFileSync(f.lock, '');
  assert.match(refused(enter), /names no process/); assert.equal(existsSync(f.lock), true);
  f.age();
  assert.match(refused(enter), /was left by an earlier kit/); assert.equal(existsSync(f.lock), true);
});

test('the lock is released when the judge throws, and a second record has a lock of its own', t => {
  const f = setup(t);
  assert.throws(() => lockedIn(f.folder, () => { throw Error('judged badly'); }, RECORD), /judged badly/);
  assert.equal(existsSync(f.lock), false);
  assert.equal(lockedIn(f.folder, () => lockedIn(f.folder, () => 'both', 'other', { waitMs: 200 }), RECORD), 'both');
});
