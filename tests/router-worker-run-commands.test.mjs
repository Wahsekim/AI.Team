// runCommands and the processes a verification command starts: a stopped command leaves none behind, and a command that
// ends by itself keeps the record, the environment and the background processes it had.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as sleep } from 'node:timers/promises';
import { digest } from '../src/loop/contracts.mjs';
import { runCommands } from '../src/router-worker/run-commands.mjs';

const MODULE = new URL('../src/router-worker/run-commands.mjs', import.meta.url).href;
const HANG = 'sleep 300 & echo $! > child.pid; echo $$ > shell.pid; echo started; wait';
const alive = pid => { try { process.kill(pid, 0); return true; } catch (error) { return error.code !== 'ESRCH'; } };
const until = async (done, ms) => { for (const end = Date.now() + ms; !done() && Date.now() < end;) await sleep(20); return done(); };

function workspace(t) {
  const root = mkdtempSync(join(tmpdir(), 'run-commands-')), pidOf = name => Number(readFileSync(join(root, `${name}.pid`), 'utf8'));
  const written = name => existsSync(join(root, `${name}.pid`)) && pidOf(name) > 0;
  t.after(() => {
    for (const name of ['child', 'shell']) if (written(name)) try { process.kill(pidOf(name), 'SIGKILL'); } catch { /* already gone */ }
    rmSync(root, { recursive: true, force: true });
  });
  return { root, pidOf, written };
}
const run = (root, command, options = {}) => runCommands({ productRoot: root, commands: [command], frozen: [command], allowed: [command], ...options })[0];

test('a command stopped at the timeout leaves no process behind, and the caller and its group live on', async t => {
  const { root, pidOf } = workspace(t), bystander = spawn('sleep', ['300'], { stdio: 'ignore' });
  t.after(() => bystander.kill('SIGKILL'));
  const record = run(root, HANG, { timeoutMs: 1000 });
  assert.deepEqual(record, { command: HANG, exit: null, timedOut: true, outputDigest: digest('started\n'), tail: 'started\n' });
  assert.ok(await until(() => !alive(pidOf('shell')), 2000), 'the shell is gone');
  assert.ok(await until(() => !alive(pidOf('child')), 2000), 'the process the shell started is gone');
  await sleep(50);
  assert.ok(alive(bystander.pid) && bystander.signalCode === null, 'a process of the caller\'s own group lives');
});

test('a command stopped for too much output leaves no process behind', async t => {
  const { root, pidOf } = workspace(t);
  const record = run(root, 'sleep 300 & echo $! > child.pid; echo $$ > shell.pid; yes', { timeoutMs: 60000 });
  assert.equal(record.overflowed, true);
  assert.equal(record.timedOut, false);
  assert.ok(await until(() => !alive(pidOf('shell')) && !alive(pidOf('child')), 2000), 'the shell and the process it started are gone');
});

test('a command whose shell ended but whose child holds the output is stopped with that child', async t => {
  const { root, pidOf } = workspace(t);
  const record = run(root, 'sleep 300 & echo $! > child.pid', { timeoutMs: 1000 });
  assert.equal(record.timedOut, true);
  assert.ok(await until(() => !alive(pidOf('child')), 2000), 'the child is gone');
});

test('a command does not outlive a caller that is killed', async t => {
  const { root, pidOf, written } = workspace(t);
  const script = `import { runCommands } from ${JSON.stringify(MODULE)}; const c = [${JSON.stringify(HANG)}]; runCommands({ productRoot: ${JSON.stringify(root)}, commands: c, frozen: c, allowed: c });`;
  const caller = spawn(process.execPath, ['--input-type=module', '-e', script], { stdio: 'ignore' });
  t.after(() => caller.kill('SIGKILL'));
  assert.ok(await until(() => written('child') && written('shell'), 20000), 'the command started');
  caller.kill('SIGKILL');
  assert.ok(await until(() => !alive(pidOf('shell')) && !alive(pidOf('child')), 10000), 'the shell and the process it started are gone');
});

test('a command that ends by itself keeps its record, its environment and a process it left running', t => {
  const { root, pidOf } = workspace(t);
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

  assert.equal(run(root, 'sleep 300 >/dev/null 2>&1 & echo $! > child.pid').exit, 0);
  assert.ok(alive(pidOf('child')), 'a process left running by a command that ended is not touched');
});
