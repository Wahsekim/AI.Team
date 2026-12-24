// runCommands and the processes a verification command starts: a stopped command leaves none behind, and a command that
// ends by itself keeps the record, the environment and the background processes it had.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { randomInt } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as sleep } from 'node:timers/promises';
import { digest } from '../src/loop/contracts.mjs';
import { runCommands } from '../src/router-worker/run-commands.mjs';

const MODULE = new URL('../src/router-worker/run-commands.mjs', import.meta.url).href;
const until = async (done, ms) => { for (const end = Date.now() + ms; !done() && Date.now() < end;) await sleep(20); return done(); };
const run = (root, command, options = {}) => runCommands({ productRoot: root, commands: [command], frozen: [command], allowed: [command], ...options })[0];
const callerOf = (root, command) => `import { runCommands } from ${JSON.stringify(MODULE)}; const c = [${JSON.stringify(command)}]; runCommands({ productRoot: ${JSON.stringify(root)}, commands: c, frozen: c, allowed: c });`;

// `nap` sleeps for a time no other process of the machine names, so every process of the test is found by its arguments.
function workspace(t) {
  const root = mkdtempSync(join(tmpdir(), 'run-commands-')), mark = `300.${process.pid}${randomInt(1e8, 1e9)}`, nap = `sleep ${mark}`;
  const left = (part = '') => {
    const { stdout, status } = spawnSync('ps', ['-axww', '-o', 'pid=,stat=,command='], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    assert.equal(status, 0, 'ps lists the processes');
    return stdout.split('\n').map(line => line.trim().split(/\s+/)).map(([pid, stat, ...words]) => ({ pid: Number(pid), stat, said: words.join(' ') }))
      .filter(({ stat, said }) => said.includes(mark) && said.includes(part) && !stat.startsWith('Z'));
  };
  const napping = () => left().filter(({ said }) => said === nap);
  t.after(() => {
    try { for (const { pid } of left()) try { process.kill(pid, 'SIGKILL'); } catch { /* already gone */ } }
    finally { rmSync(root, { recursive: true, force: true }); }
  });
  return { root, nap, left, napping };
}
function caller(t, root, command, { relative = false } = {}) {
  const home = join(root, "kit's side"), temporary = join(home, 'temporary'); mkdirSync(temporary, { recursive: true });
  const child = spawn(process.execPath, ['--input-type=module', '-e', callerOf(root, command)], { stdio: 'ignore', cwd: home, env: { ...process.env, TMPDIR: relative ? 'temporary' : temporary } });
  t.after(() => child.kill('SIGKILL'));
  return { child, markers: () => readdirSync(temporary) };
}

test('a command stopped at the timeout leaves no process behind, and the caller and its group live on', async t => {
  const { root, nap, left } = workspace(t), bystander = spawn('sleep', ['300'], { stdio: 'ignore' }), hang = `${nap} & echo started; wait`;
  t.after(() => bystander.kill('SIGKILL'));
  const record = run(root, hang, { timeoutMs: 1000 });
  assert.deepEqual(record, { command: hang, exit: null, timedOut: true, outputDigest: digest('started\n'), tail: 'started\n' });
  assert.ok(await until(() => !left().length, 2000), 'the shell and the process it started are gone');
  await sleep(50);
  assert.ok(bystander.exitCode === null && bystander.signalCode === null, 'a process of the caller\'s own group lives');
});

test('a command stopped for too much output leaves no process behind', async t => {
  const { root, nap, left } = workspace(t);
  const record = run(root, `${nap} & yes`, { timeoutMs: 60000 });
  assert.equal(record.overflowed, true);
  assert.equal(record.timedOut, false);
  assert.equal(record.groupLeft, undefined);
  assert.ok(await until(() => !left().length, 2000), 'the shell and the process it started are gone');
});

test('a command whose shell ended but whose child holds the output is stopped with that child', async t => {
  const { root, nap, left } = workspace(t);
  assert.equal(run(root, `${nap} &`, { timeoutMs: 1000 }).timedOut, true);
  assert.ok(await until(() => !left().length, 2000), 'the child is gone');
});

test('a stopped command whose process group is still there after the wait says so in its record', t => {
  // The child stays in the group as a zombie: its parent has left the group and never reaps it.
  const { root, nap } = workspace(t);
  const record = run(root, `perl -e 'my $child = fork; if (!$child) { sleep 300; exit } setpgrp(0, 0); $SIG{PIPE} = "IGNORE"; print "x" x (65 << 20); sleep 300' '${nap}'; :`, { timeoutMs: 60000 });
  assert.equal(record.overflowed, true);
  assert.equal(record.groupLeft, true);
});

test('a command does not outlive a caller that is killed', async t => {
  const { root, nap, left, napping } = workspace(t), { child, markers } = caller(t, root, `${nap} & wait`);
  assert.ok(await until(() => napping().length, 20000), 'the command started');
  child.kill('SIGKILL');
  assert.ok(await until(() => !left().length, 10000), 'the shell and the process it started are gone');
  assert.deepEqual(markers(), []);
});

test('a child that holds the output of a shell that ended does not outlive a caller that is killed', async t => {
  const { root, nap, left, napping } = workspace(t), { child, markers } = caller(t, root, `${nap} &`);
  assert.ok(await until(() => napping().length, 20000), 'the child started');
  await sleep(2500);
  assert.equal(child.exitCode, null, 'the caller still waits for the output');
  child.kill('SIGKILL');
  assert.ok(await until(() => !left().length, 10000), 'the child is gone');
  assert.deepEqual(markers(), []);
});

test('a temporary folder named relative to the caller still holds the marker the watcher looks at', async t => {
  const { root, nap, left, napping } = workspace(t), { child, markers } = caller(t, root, `${nap} &`, { relative: true });
  assert.ok(await until(() => napping().length, 20000), 'the child started');
  await sleep(2500);
  assert.equal(child.exitCode, null, 'the caller still waits for the output');
  child.kill('SIGKILL');
  assert.ok(await until(() => !left().length, 10000), 'the child is gone');
  assert.deepEqual(markers(), []);
});

test('after a command that ends by itself nothing of the kit is left, and a process it left running lives on', async t => {
  const { root, nap, left, napping } = workspace(t), { child, markers } = caller(t, root, `${nap} >/dev/null 2>&1 &`);
  assert.ok(await until(() => child.exitCode !== null, 20000), 'the caller ended');
  assert.equal(child.exitCode, 0);
  assert.deepEqual(markers(), []);
  assert.ok(await until(() => !left('kit-command').length, 5000), 'the watcher is gone');
  await sleep(1500);
  assert.equal(napping().length, 1, 'the process the command left running is not touched');
});

test('a command that ends by itself keeps its record and its environment', t => {
  const { root } = workspace(t);
  const record = run(root, 'printf out; printf err >&2; exit 3');
  const output = 'out\n[stderr]\nerr';
  assert.deepEqual(record, { command: 'printf out; printf err >&2; exit 3', exit: 3, timedOut: false, outputDigest: digest(output), tail: output });
  assert.equal(run(root, 'kill -s KILL $$').exit, null);

  const env = { PATH: process.env.PATH, SHLVL: '4', KEPT: 'a b' };
  for (const command of ['env', 'echo "$0 $#"', 'cat; echo end', 'no-such-command-here', 'if']) {
    const plain = spawnSync('/bin/sh', ['-c', command], { cwd: root, env: { ...env, ADDED: '1' }, encoding: 'utf8' });
    const expected = `${plain.stdout}${plain.stderr ? `\n[stderr]\n${plain.stderr}` : ''}`;
    const { tail, exit } = run(root, command, { env, declared: { ADDED: '1' } });
    assert.deepEqual({ tail, exit }, { tail: expected, exit: plain.status }, command);
  }
});
