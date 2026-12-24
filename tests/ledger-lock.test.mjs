// One lock for every writer of agents/lifecycle.md: real commands at once, whatever a killed one left behind.
// Synthetic teams only: ids, names and texts are invented.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

const script = name => fileURLToPath(new URL(`../scripts/${name}.mjs`, import.meta.url));
const LOCK = '.lifecycle.lock', EARLIER = '.reconcile-lock', ROUNDS = 15;
const preload = code => ['--import', `data:text/javascript,${encodeURIComponent(`import fs from 'node:fs'; import { syncBuiltinESMExports } from 'node:module'; ${code}; syncBuiltinESMExports();`)}`];
// Every call on a lock takes a random few milliseconds, so that the gaps between two of them are met.
const SLOWED = preload(`for (const api of [fs, fs.promises]) for (const name of Object.keys(api)) { const real = api[name];
  if (/^(write|read|rm|unlink|mkdir|rmdir|stat|lstat)/.test(name) && typeof real === 'function') api[name] = (path, ...rest) => {
    if (String(path).includes('lock')) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Math.random() * 8); return real.call(api, path, ...rest); }; }`);
const KILLED_IN_THE_LOCK = preload(`fs.renameSync = () => { process.kill(process.pid, 'SIGKILL'); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 60000); }`);

const entry = n => `\n## [${n}] Developer (developer) - 2026-12-01T09:00:00Z\n- Ticket: T-07\n- Method: none\n- Estimated tokens: 30000\n- Status: spawned\n`;
const RUN = 'run-2026-12-02-001', DATE = '2026-12-02';
const RESULT = { runId: RUN, mainSessionTodo: { nextLifecycleNumberAfter: 42,
  lifecycleEntries: [`### BATCH ${DATE} ${RUN} — run-n-rounds N=1, dispatched 1, halt: count-complete`, '## [041] developer T-1 — verifier PASS, done'],
  messagesLogBlock: `## ${DATE} — run-n-rounds batch ${RUN} (N=1, dispatched 1, halt: count-complete)\n\n- [041] iter1 T-1: done` } };

function team(t) {
  const root = mkdtempSync(join(tmpdir(), 'ledger-lock-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'agents'));
  writeFileSync(join(root, 'agents/lifecycle.md'), `# Agent Lifecycle Log\n\nNext NNN to assign: **041**\n\n---\n${entry('039')}${entry('040')}`);
  writeFileSync(join(root, 'result.json'), JSON.stringify(RESULT));
  const run = (args, flags = []) => new Promise(done => {
    const child = spawn(process.execPath, [...flags, ...args]), said = { out: '', err: '' };
    child.stdout.on('data', data => { said.out += data; }); child.stderr.on('data', data => { said.err += data; });
    child.on('close', (status, signal) => done({ status, signal, ...said }));
  });
  return { root, ledger: () => readFileSync(join(root, 'agents/lifecycle.md'), 'utf8'),
    open: (name, flags) => run([script('lifecycle-entry'), 'open', '--instance', root, '--role', 'developer', '--name', name, '--brief', 'the filter', '--method', 'none', '--estimate', '100', '--sub-decisions', '1'], flags),
    close: (number, flags) => run([script('lifecycle-entry'), 'close', '--instance', root, '--entry', number, '--status', 'completed', '--tokens', '100', '--outcome', `closed ${number}`, '--progress', 'yes'], flags),
    reconcile: flags => run([script('reconcile-run'), join(root, 'result.json'), root], flags) };
}
// The lock a command killed while it wrote leaves.
async function killedInside(f) {
  const text = f.ledger();
  assert.equal((await f.open('Killed', KILLED_IN_THE_LOCK)).signal, 'SIGKILL');
  assert.equal(f.ledger(), text); assert.ok([LOCK, EARLIER].some(name => existsSync(join(f.root, name))), 'the killed command left its lock');
}
function noneLost(f, opened) {
  const text = f.ledger(), done = opened.filter(({ status }) => status === 0);
  for (const { status, err } of opened) if (status !== 0) { assert.equal(status, 2, err); assert.match(err, /LIFECYCLE_REFUSED/); }
  for (const { name, out } of done) assert.ok(text.includes(`\n## [${JSON.parse(out).entry}] ${name} (`), `${name} exited 0 and is not in\n${text}`);
  assert.equal(new Set(done.map(({ out }) => JSON.parse(out).entry)).size, done.length, 'each has its own number');
  assert.ok(!existsSync(join(f.root, LOCK)), 'nothing is left of the lock');
  return done.length;
}
const NAMES = ['P0', 'P1', 'P2', 'P3'];
const opens = (f, names) => Promise.all(names.map(async name => ({ name, ...await f.open(name, SLOWED) })));

test('commands that meet the lock of a killed one lose no entry and give no number twice', { timeout: 120000 }, async t => {
  for (let round = 0; round < ROUNDS; round++) {
    const f = team(t);
    await killedInside(f);
    assert.ok(noneLost(f, await opens(f, NAMES)) > 0, 'the lock of a killed command is taken over');
  }
});

test('reconcile-run.mjs and the entry commands that meet the lock of a killed one lose nothing of each other', { timeout: 120000 }, async t => {
  for (let round = 0; round < ROUNDS; round++) {
    const f = team(t);
    await killedInside(f);
    writeFileSync(join(f.root, 'rw-batch.json'), JSON.stringify({ runId: RUN, args: { nextLifecycleNumber: 41 } }));
    const [reconciled, opened, ...closed] = await Promise.all([delay(20 + Math.random() * 60).then(() => f.reconcile(SLOWED)), opens(f, NAMES.slice(0, 2)), f.close('039', SLOWED), f.close('040', SLOWED)]);
    assert.equal(reconciled.status, 0, reconciled.err);
    const text = f.ledger();
    assert.ok(text.includes(`\n${RESULT.mainSessionTodo.lifecycleEntries.join('\n')}\n`), `the block of the reconcile is not in\n${text}`);
    for (const [i, { status, err }] of closed.entries()) { assert.equal(status, 0, err); assert.match(text, new RegExp(`^- Outcome: closed 0${39 + i}$`, 'm')); }
    noneLost(f, opened);
  }
});

test('every writer refuses while a living process holds the lock, names it and writes nothing', { timeout: 60000 }, async t => {
  const f = team(t), text = f.ledger(), claim = `${process.pid}.${randomUUID()}`;
  mkdirSync(join(f.root, LOCK)); writeFileSync(join(f.root, LOCK, claim), '');
  const [opened, closed, reconciled] = await Promise.all([f.open('P0'), f.close('040'), f.reconcile()]);
  assert.deepEqual([opened.status, closed.status, reconciled.status], [2, 2, 1]);
  for (const { err } of [opened, closed, reconciled]) { assert.ok(err.includes(`${LOCK}/${claim}`), err); assert.match(err, /Wait for that command to end, then run this one again/); }
  assert.equal(f.ledger(), text); assert.ok(!existsSync(join(f.root, 'messages'))); assert.deepEqual(readdirSync(join(f.root, LOCK)), [claim]);
});

test('a lock folder left before its owner was named holds nobody', async t => {
  const f = team(t);
  mkdirSync(join(f.root, LOCK));
  const opened = await f.open('P0');
  assert.equal(opened.status, 0, opened.err); assert.ok(!existsSync(join(f.root, LOCK)));
});

test('every writer refuses at the lock folder of an earlier kit, says what to do and leaves it there', async t => {
  const f = team(t), text = f.ledger(), left = join(f.root, EARLIER);
  mkdirSync(left); writeFileSync(join(left, 'owner.json'), JSON.stringify({ pid: 999999999, startedAt: 'crashed' }));
  for (const { status, err } of [await f.open('P0'), await f.close('040'), await f.reconcile()]) {
    assert.notEqual(status, 0); assert.ok(err.includes(EARLIER), err); assert.match(err, /earlier kit.*When no kit command is running, remove that folder/);
  }
  assert.equal(f.ledger(), text); assert.ok(existsSync(join(left, 'owner.json')));
  rmSync(left, { recursive: true });
  assert.equal((await f.reconcile()).status, 0);
});

test('a reconcile that refuses its result leaves no lock behind', async t => {
  const f = team(t);
  writeFileSync(join(f.root, 'agents/lifecycle.md'), f.ledger().replace('**041**', '**044**'));
  const run = await f.reconcile();
  assert.equal(run.status, 1); assert.match(run.err, /^FAIL - lifecycle counter is 044/); assert.deepEqual(readdirSync(f.root).filter(name => /lock/.test(name)), []);
});

test('a root that is no team is refused in one line', async t => {
  const f = team(t);
  rmSync(f.root, { recursive: true });
  const run = await f.open('P0');
  assert.equal(run.status, 2, run.err); assert.match(run.err, /LIFECYCLE_REFUSED/);
});
