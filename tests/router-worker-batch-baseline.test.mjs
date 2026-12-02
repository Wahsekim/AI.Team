// before runs the batch's verification commands on the base tree, under the lock and before the write boundary opens:
// a batch is never planned on a command that cannot pass there. A pass is kept by command and HEAD.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { BATCH_FILE, beforeBatch, abortBatch } from '../src/router-worker/batch.mjs';
import { BASELINE_FILE } from '../src/router-worker/baseline.mjs';
import { readLease } from '../src/router-worker/lease.mjs';
import { git } from './fixtures/router-worker/standing-team.mjs';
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
