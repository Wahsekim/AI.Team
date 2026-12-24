// before runs the batch's verification commands on the base tree, under the lock and before the write boundary opens:
// a batch is never planned on a command that cannot pass there. A pass is kept by command and HEAD.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, writeFileSync, mkdtempSync, rmSync, chmodSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { BATCH_FILE } from '../src/router-worker/batch-files.mjs';
import { abortBatch } from '../src/router-worker/batch-abort.mjs';
import { BASELINE_FILE, checkBase } from '../src/router-worker/baseline.mjs';
import { readLease } from '../src/router-worker/lease.mjs';
import { git, beforeBatch } from './fixtures/router-worker/standing-team.mjs';
import { refusal, ticket, live, changed, batchOf } from './fixtures/router-worker/review.mjs';

const ONE = [ticket('US-01', ['src/list/a.js'])];
const before = f => beforeBatch({ ...f.common, batch: { ...batchOf(...ONE), verificationCommands: f.commands } });
const nothingOpened = (f, tree) => {
  assert.equal(existsSync(join(f.root, BATCH_FILE)), false, 'no batch record');
  assert.equal(f.state(), 'closed', 'the write boundary stays closed');
  assert.equal(readLease({ productRoot: f.product }).status, 'free', 'the lock is released');
  if (tree) assert.equal(f.tree(), tree, 'the instance is as it was');
};

test('a command that fails on the base tree refuses before, naming the command, its exit code and its output; nothing is opened', async t => {
  const f = live(t, { commands: ['echo no coverage driver >&2; exit 3', 'echo verified-by-kit'] }), tree = f.tree();
  const refused = refusal(await before(f));
  assert.equal(refused?.code, 'BASE_TREE_NOT_VERIFIED', JSON.stringify(refused));
  assert.match(refused.reason, /echo no coverage driver >&2; exit 3 exited with 3 on the base tree/);
  assert.match(refused.reason, /no coverage driver/); assert.match(refused.reason, /base tree must pass every verification command before tickets run/);
  nothingOpened(f, tree); assert.deepEqual(changed(f), []);
});

test('a pass is recorded and not run again at the same HEAD; a new HEAD runs it again', async t => {
  const f = live(t, { commands: base => [`echo ran >> ${base}/runs.txt`] }), runs = () => readFileSync(join(f.base, 'runs.txt'), 'utf8').split('\n').filter(Boolean).length;
  const head = git(f.product, 'rev-parse', 'HEAD').trim();
  const first = await before(f);
  assert.equal(first.errors, undefined, JSON.stringify(first.errors)); assert.equal(runs(), 1);
  const record = JSON.parse(f.read(BASELINE_FILE));
  assert.deepEqual(record.passes.map(pass => [pass.command, pass.head, pass.tree]), [[f.commands[0], head, null]]);
  assert.equal(abortBatch(f.common).errors, undefined);
  assert.equal((await before(f)).errors, undefined); assert.equal(runs(), 1, 'the same HEAD is not verified again');
  assert.equal(abortBatch(f.common).errors, undefined);
  git(f.product, 'commit', '-q', '--allow-empty', '-m', 'next');
  assert.equal((await before(f)).errors, undefined); assert.equal(runs(), 2, 'a new HEAD is verified again');
  assert.deepEqual(JSON.parse(f.read(BASELINE_FILE)).passes.map(pass => pass.head), [git(f.product, 'rev-parse', 'HEAD').trim()], 'only the current HEAD\'s passes are kept');
});

test('a command that passes but writes into the tree refuses before and names what it wrote, which is left in the product', async t => {
  const f = live(t, { commands: ['mkdir -p coverage && echo report > coverage/index.html && echo built > build.txt'] });
  const refused = refusal(await before(f));
  assert.equal(refused?.code, 'BASE_TREE_NOT_VERIFIED', JSON.stringify(refused));
  assert.match(refused.reason, /passed on the base tree but wrote build\.txt, coverage\/index\.html, and the product is left so/);
  assert.match(refused.reason, /Make Git ignore what the command writes/);
  nothingOpened(f); assert.equal(existsSync(join(f.root, BASELINE_FILE)), false, 'a write is no pass');
  assert.deepEqual(changed(f), ['build.txt', 'coverage/index.html']);
});

// Review R02-03: on a start as is, a pass is never kept nor reused; a mode or a link's target is not in the bytes of a file.
function bare(t, seed) {
  const root = mkdtempSync(join(tmpdir(), 'rw-base-')), instance = mkdtempSync(join(tmpdir(), 'rw-base-inst-'));
  t.after(() => { rmSync(root, { recursive: true, force: true }); rmSync(instance, { recursive: true, force: true }); });
  git(root, 'init', '-q'); seed(root); git(root, 'add', '.'); git(root, 'commit', '-qm', 'start');
  const runs = join(instance, 'runs.txt'), options = (command, preexisting) => ({ instance, productRoot: root, head: git(root, 'rev-parse', 'HEAD').trim(), preexisting, commands: [command], allowed: [command] });
  return { root, instance, options, count: () => existsSync(runs) ? readFileSync(runs, 'utf8').split('\n').filter(Boolean).length : 0, counted: command => `echo ran >> ${runs} && ${command}` };
}

test('a start as is with an executable bit removed since the last before runs the command again, and it refuses', t => {
  const b = bare(t, root => writeFileSync(join(root, 'tool.sh'), 'original\n'));
  writeFileSync(join(b.root, 'tool.sh'), 'changed\n'); chmodSync(join(b.root, 'tool.sh'), 0o755);
  const options = b.options('test -x tool.sh', ['tool.sh']);
  assert.equal(checkBase(options), null);
  chmodSync(join(b.root, 'tool.sh'), 0o644);
  assert.match(checkBase(options) ?? '', /test -x tool\.sh exited with 1 on the base tree/);
  assert.equal(spawnSync('/bin/sh', ['-c', 'test -x tool.sh'], { cwd: b.root }).status, 1);
  assert.equal(existsSync(join(b.instance, BASELINE_FILE)), false, 'a start as is keeps no pass');
});

test('a start as is with a symbolic link retargeted runs the command again', t => {
  const b = bare(t, root => writeFileSync(join(root, 'target.txt'), 'x\n'));
  symlinkSync('target.txt', join(b.root, 'link'));
  const options = b.options(b.counted('test -e link'), ['link']);
  assert.equal(checkBase(options), null); assert.equal(b.count(), 1);
  rmSync(join(b.root, 'link')); symlinkSync('missing.txt', join(b.root, 'link'));
  assert.match(checkBase(options) ?? '', /exited with 1 on the base tree/); assert.equal(b.count(), 2);
});

test('a clean start at the same HEAD reuses its pass', t => {
  const b = bare(t, root => writeFileSync(join(root, 'tool.sh'), 'original\n'));
  const options = b.options(b.counted('true'), []);
  assert.equal(checkBase(options), null); assert.equal(checkBase(options), null); assert.equal(b.count(), 1);
});

test('a pass whose process group was left after the kill says so in the record, and is a pass', t => {
  const b = bare(t, root => writeFileSync(join(root, 'tool.sh'), 'original\n'));
  const run = () => [{ exit: 0, timedOut: false, overflowed: true, groupLeft: true, outputDigest: 'sha256:run', tail: '' }];
  assert.equal(checkBase({ ...b.options('true', []), run }), null);
  assert.equal(JSON.parse(readFileSync(join(b.instance, BASELINE_FILE), 'utf8')).passes[0].groupLeft, true);
});

test('a command that only changes a mode of a path changed before the batch wrote it: before refuses', t => {
  const b = bare(t, root => writeFileSync(join(root, 'tool.sh'), 'original\n'));
  writeFileSync(join(b.root, 'tool.sh'), 'changed\n');
  assert.match(checkBase(b.options('chmod +x tool.sh', ['tool.sh'])) ?? '', /passed on the base tree but wrote tool\.sh/);
});
