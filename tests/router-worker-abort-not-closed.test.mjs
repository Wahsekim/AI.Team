// abort on a batch no after closed: it never drops which ticket the work in the product tree belongs to.
import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, writeFileSync, readFileSync, existsSync, mkdirSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { BATCH_FILE, AFTER_FILE, LAUNCH_FILE, PROGRESS_FILE } from '../src/router-worker/batch-files.mjs';
import { digest } from '../src/loop/contracts.mjs';
import { abortBatch } from '../src/router-worker/batch-abort.mjs';
import { markNotMetered } from '../src/router-worker/batch-settle.mjs';
import { readLease } from '../src/router-worker/lease.mjs';
import { git } from './fixtures/router-worker/standing-team.mjs';
import { ticket, live, changed, runBatch, batchOf, codePassed } from './fixtures/router-worker/review.mjs';

const REASON = 'the engine stopped and gave no return';
const cli = (f, ...args) => {
  const run = spawnSync(process.execPath, [join(f.kit, 'scripts/rw-batch.mjs'), ...args], { encoding: 'utf8' });
  return { status: run.status, out: run.stdout ? JSON.parse(run.stdout) : null, reason: run.stderr.startsWith('{') ? JSON.parse(run.stderr).errors[0].reason : run.stderr };
};
const abort = (f, ...args) => cli(f, 'abort', '--instance', f.root, ...args), notClosed = (f, reason = REASON) => abort(f, '--not-closed', reason);
const write = (f, files) => { for (const [path, text] of Object.entries(files)) { mkdirSync(join(f.product, path, '..'), { recursive: true }); writeFileSync(join(f.product, path), text); } };
const text = (f, path) => existsSync(join(f.product, path)) ? readFileSync(join(f.product, path), 'utf8') : null;
async function opened(f, tickets, files = {}, fields = {}) {
  const open = await f.before({ ...batchOf(...tickets), ...fields });
  assert.equal(open.errors, undefined, JSON.stringify(open.errors));
  write(f, files);
  return open;
}
const stateOf = f => ({ batch: f.read(BATCH_FILE), boundary: f.read('.claude/rw-write-boundary.json'), lease: readLease({ productRoot: f.product }), ledger: f.ledger(), tree: changed(f) });
const over = f => { assert.equal(existsSync(join(f.root, BATCH_FILE)), false); assert.equal(existsSync(join(f.root, AFTER_FILE)), false); assert.equal(readLease({ productRoot: f.product }).status, 'free'); assert.equal(f.state(), 'closed'); };
const deadClaim = (f, runId) => writeFileSync(join(f.root, AFTER_FILE), JSON.stringify({ stage: 'batch-closing', runId, claimedAt: '2020-01-01T00:00:00.000Z', pid: 2 ** 30 }));

test('abort refuses a batch no after closed while a ticket\'s work is in the product tree, changes nothing, and names the tickets, the paths and the two ways on', async t => {
  const f = live(t), many = [1, 2, 3, 4, 5].map(n => `src/list/${n}.js`);
  await opened(f, [ticket('T-1', ['src/app.js']), ticket('T-2', ['src/list/**'], { expectedPaths: [many[0]] }), ticket('T-3', ['src/other.js'])],
    { 'src/app.js': 'export const x = 2;\n', ...Object.fromEntries(many.map(path => [path, '// new\n'])), 'notes.txt': 'scratch\n' });
  const before = stateOf(f), refused = abort(f);
  assert.equal(refused.status, 2, JSON.stringify(refused.out));
  assert.match(refused.reason, /T-1 \(src\/app\.js\), T-2 \(src\/list\/1\.js, src\/list\/2\.js, src\/list\/3\.js and 2 more\)/);
  assert.doesNotMatch(refused.reason, /T-3|notes\.txt/);
  assert.match(refused.reason, /rw-batch\.mjs after <engine output> --instance <instance-root> --receipt.*archived.*counted and settled.*rw-batch\.mjs abort --instance <instance-root> --not-closed "<reason>".*in no ledger of runs.*not metered/s);
  assert.deepEqual(stateOf(f), before);
});

test('abort --not-closed ends the batch as abort did, saves nothing, and names each ticket\'s changed paths in the output and the reason in the ledger', async t => {
  const f = live(t), many = [1, 2, 3, 4, 5].map(n => `src/list/${n}.js`);
  const open = await opened(f, [ticket('T-1', ['src/app.js']), ticket('T-2', ['src/list/**'], { expectedPaths: [many[0]] }), ticket('T-3', ['src/other.js'])],
    { 'src/app.js': 'export const x = 2;\n', ...Object.fromEntries(many.map(path => [path, '// new\n'])), 'notes.txt': 'scratch\n' });
  const tree = changed(f), done = notClosed(f);
  assert.equal(done.status, 0, done.reason); assert.equal(done.out.stage, 'batch-aborted'); assert.equal(done.out.lockReleased, true);
  assert.match(done.out.next, /saved nothing and did not touch the product work tree.*T-1 \(src\/app\.js\), T-2 \(src\/list\/1\.js, src\/list\/2\.js, src\/list\/3\.js and 2 more\)\. Save the work of each ticket by hand/);
  assert.doesNotMatch(done.out.next, /T-3|notes\.txt/);
  assert.deepEqual(changed(f), tree); assert.equal(text(f, 'src/app.js'), 'export const x = 2;\n'); over(f);
  assert.equal(existsSync(join(f.root, 'left')), false); assert.equal(existsSync(join(f.root, 'batches', open.runId)), false);
  assert.match(f.ledger(), new RegExp(`BATCH ${open.runId} ABORTED by rw-batch\\.mjs abort.*--not-closed: ${REASON}`));
});

test('abort --not-closed with no ticket path changed ends the batch and says that there is none', async t => {
  const f = live(t); await opened(f, [ticket('T-1', ['src/a.js'])], { 'notes.txt': 'scratch\n' });
  const done = notClosed(f);
  assert.equal(done.status, 0, done.reason); assert.match(done.out.next, /No ticket has a changed path there/); over(f);
});

test('--not-closed is refused for a batch after closed, for no batch, for a changed batch record and without a one-line reason', async t => {
  const f = live(t), refusedAs = (reason, given) => { const before = stateOf(f), refused = notClosed(f, given); assert.equal(refused.status, 2); assert.match(refused.reason, reason); assert.deepEqual(stateOf(f), before); };
  assert.match(notClosed(f).reason, /rw-batch\.json is missing/);
  const { open } = await runBatch(f, [ticket('T-1', ['src/list/a.js'])], { 'src/list/a.js': '// a\n' });
  refusedAs(/after closed this batch.*rw-batch\.mjs abort --instance <instance-root>/);
  codePassed(f); assert.equal(f.resolve().errors, undefined); assert.equal(f.commit().errors, undefined);
  assert.equal(markNotMetered({ ...f.common, reason: 'not measured in this test', runId: open.runId }).errors, undefined);
  await opened(f, [ticket('T-2', ['src/b.js'])], { 'src/b.js': '// b\n' });
  refusedAs(/--not-closed takes a reason: one line/, 'two\nlines');
  writeFileSync(join(f.root, BATCH_FILE), JSON.stringify({ ...JSON.parse(f.read(BATCH_FILE)), tickets: [] }));
  refusedAs(/was changed after the batch opened.*Run abort without it/);
});

test('a resumed path that still holds what before applied does not stop abort; once a worker changed it, it does', async t => {
  const f = live(t), resume = 'handoff/T-1.patch';
  write(f, { 'src/a.js': '// a\n' }); git(f.product, 'add', '-A');
  mkdirSync(join(f.root, 'handoff')); writeFileSync(join(f.root, resume), git(f.product, 'diff', '--cached', '--binary', '--full-index', 'HEAD')); git(f.product, 'reset', '-q', '--hard');
  await opened(f, [ticket('T-1', ['src/a.js'], { resume })]);
  assert.equal(abort(f).status, 0); assert.deepEqual(changed(f), ['src/a.js']); over(f);
  git(f.product, 'clean', '-fdq');
  await opened(f, [ticket('T-1', ['src/a.js'], { resume })], { 'src/a.js': '// a\n// more\n' });
  assert.match(abort(f).reason, /T-1 \(src\/a\.js\)/);
});

test('the claim of an after that died is refused as an open batch is, and --not-closed archives the batch, names the work and leaves its settlement due', async t => {
  const f = live(t), open = await opened(f, [ticket('T-1', ['src/a.js'])], { 'src/a.js': '// a\n' });
  deadClaim(f, open.runId);
  const before = stateOf(f), refused = abort(f);
  assert.equal(refused.status, 2); assert.match(refused.reason, /T-1 \(src\/a\.js\).*--not-closed.*settlement is still due/); assert.doesNotMatch(refused.reason, /not metered/); assert.deepEqual(stateOf(f), before);
  const done = notClosed(f);
  assert.equal(done.status, 0, done.reason);
  assert.equal(done.out.stage, 'batch-archived-without-commit'); assert.match(done.out.next, /saved nothing.*T-1 \(src\/a\.js\)/); assert.doesNotMatch(done.out.next, /no command of the kit can tell/);
  assert.match(f.ledger(), new RegExp(`BATCH ${open.runId} ARCHIVED WITHOUT COMMIT.*--not-closed: ${REASON}`));
  assert.deepEqual(changed(f), ['src/a.js']); over(f);
  git(f.product, 'clean', '-fdq');
  assert.match(JSON.stringify((await f.before(batchOf(ticket('T-1', ['src/a.js'])))).errors), /settle/);
  assert.equal(markNotMetered({ ...f.common, reason: 'the engine gave no return', runId: open.runId }).errors, undefined);
  await opened(f, [ticket('T-1', ['src/a.js'])]);
});

test('an abort that died between archiving the batch and clearing the team\'s root is finished by a rerun, which makes no second archive', async t => {
  const f = live(t), { open } = await runBatch(f, [ticket('T-1', ['src/list/a.js'])], { 'src/list/a.js': '// a\n' });
  codePassed(f);
  const kept = Object.fromEntries([BATCH_FILE, AFTER_FILE, LAUNCH_FILE].map(file => [file, f.read(file)])), first = abortBatch(f.common);
  assert.equal(first.errors, undefined, JSON.stringify(first.errors));
  for (const [file, content] of Object.entries(kept)) writeFileSync(join(f.root, file), content);
  const again = abort(f);
  assert.equal(again.status, 0, again.reason); assert.equal(again.out.runId, open.runId); assert.equal(again.out.digest, first.digest);
  assert.deepEqual(readdirSync(join(f.root, 'batches')), [open.runId]); assert.equal(f.ledger().match(/ARCHIVED WITHOUT COMMIT/g).length, 1); over(f); assert.equal(existsSync(join(f.root, LAUNCH_FILE)), false);
});

test('an abort that died with only the progress file left in the team\'s root is finished by a rerun', async t => {
  const f = live(t), { open } = await runBatch(f, [ticket('T-1', ['src/list/a.js'])], { 'src/list/a.js': '// a\n' });
  codePassed(f);
  const progress = JSON.stringify({ runId: open.runId, commits: [] }); writeFileSync(join(f.root, PROGRESS_FILE), progress);
  const first = abortBatch(f.common); assert.equal(first.errors, undefined, JSON.stringify(first.errors));
  writeFileSync(join(f.root, PROGRESS_FILE), progress);
  const again = abort(f);
  assert.equal(again.status, 0, again.reason); assert.equal(again.out.digest, first.digest);
  assert.equal(existsSync(join(f.root, PROGRESS_FILE)), false); assert.equal(f.ledger().match(/ARCHIVED WITHOUT COMMIT/g).length, 1); over(f);
});

test('an archive whose abandonment note names another run does not finish an abort', async t => {
  const f = live(t), { open } = await runBatch(f, [ticket('T-1', ['src/list/a.js'])], { 'src/list/a.js': '// a\n' });
  codePassed(f);
  const kept = Object.fromEntries([BATCH_FILE, AFTER_FILE].map(file => [file, f.read(file)])); assert.equal(abortBatch(f.common).errors, undefined);
  const path = join(f.root, 'batches', open.runId, 'abandoned.json'), { digest: _, ...note } = JSON.parse(readFileSync(path, 'utf8')), other = { ...note, runId: 'rw-other' };
  writeFileSync(path, JSON.stringify({ ...other, digest: digest(other) }));
  for (const [file, content] of Object.entries(kept)) writeFileSync(join(f.root, file), content);
  const again = abort(f);
  assert.equal(again.status, 0, again.reason); assert.notEqual(again.out.runId, 'rw-other'); assert.equal(readdirSync(join(f.root, 'batches')).length, 2);
});

test('when Git cannot read the product work tree, abort refuses and names --not-closed, which ends the batch and says the work is not named', async t => {
  const f = live(t), open = await opened(f, [ticket('T-1', ['src/app.js'])], { 'src/app.js': 'export const x = 2;\n' });
  writeFileSync(join(f.product, '.git/index'), 'not an index');
  const refused = abort(f);
  assert.equal(refused.status, 2); assert.match(refused.reason, /cannot be read.*Nothing was changed.*--not-closed "<reason>"/);
  assert.equal(existsSync(join(f.root, BATCH_FILE)), true);
  const done = notClosed(f);
  assert.equal(done.status, 0, done.reason); assert.equal(done.out.lockReleased, true);
  assert.match(done.out.next, /saved nothing and did not touch the product work tree.*could not be read, so the work of its tickets is not named/);
  assert.equal(existsSync(join(f.root, BATCH_FILE)), false); assert.equal(text(f, 'src/app.js'), 'export const x = 2;\n');
  assert.match(f.ledger(), new RegExp(`BATCH ${open.runId} ABORTED by rw-batch\\.mjs abort.*--not-closed: ${REASON}`));
});

test('a batch record that changes while abort reads the product work tree is left alone, with its lock', async t => {
  const f = live(t), open = await opened(f, [ticket('T-1', ['src/app.js'])]);
  const first = f.read(BATCH_FILE), other = JSON.stringify({ ...JSON.parse(first), runId: 'rw-other' }), swap = join(f.root, 'swap.sh');
  writeFileSync(join(f.root, 'next-batch.json'), other);
  writeFileSync(swap, `#!/bin/sh\ncp "${join(f.root, 'next-batch.json')}" "${join(f.root, BATCH_FILE)}"\n`); chmodSync(swap, 0o755);
  git(f.product, 'config', 'core.fsmonitor', swap);
  for (const end of [abort, notClosed]) {
    writeFileSync(join(f.root, BATCH_FILE), first);
    const run = end(f);
    assert.equal(run.status, 2); assert.match(run.reason, /changed while abort read the product work tree\. Nothing was changed/);
    assert.equal(f.read(BATCH_FILE), other); assert.equal(readLease({ productRoot: f.product }).status, 'held');
  }
  assert.doesNotMatch(f.ledger(), new RegExp(`BATCH ${open.runId} ABORTED`));
});

test('a claim an after left unreadable counts as no after: abort refuses for the work in the tree and --not-closed ends the batch', async t => {
  const f = live(t); await opened(f, [ticket('T-1', ['src/app.js'])], { 'src/app.js': 'export const x = 2;\n' });
  writeFileSync(join(f.root, AFTER_FILE), '{"stage":"batch-clo');
  const refused = abort(f);
  assert.equal(refused.status, 2); assert.match(refused.reason, /T-1 \(src\/app\.js\)/);
  assert.equal(notClosed(f).status, 0);
});
