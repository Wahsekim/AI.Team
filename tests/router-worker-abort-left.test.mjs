// abort of a batch after closed saves what each ticket left, as left does, in the same command.
import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { abortBatch } from '../src/router-worker/batch-abort.mjs';
import { AFTER_FILE } from '../src/router-worker/batch-files.mjs';
import { git } from './fixtures/router-worker/standing-team.mjs';
import { ticket, live, changed, runBatch, codePassed } from './fixtures/router-worker/review.mjs';

const abort = f => { const { status, stdout, stderr } = spawnSync(process.execPath, ['kit/scripts/rw-batch.mjs', 'abort', '--instance', '.'], { cwd: f.root, encoding: 'utf8' }); return { status, out: stdout ? JSON.parse(stdout) : null, stderr }; };
const LEFT_LINE = /^.*(node \S+rw-batch\.mjs left .*)$/m;
const pasted = (f, { stderr }) => spawnSync('sh', ['-c', LEFT_LINE.exec(stderr)[1]], { cwd: f.root, encoding: 'utf8' });
const FILES = { 'src/list/a.js': '// a\n', 'src/auth/x.js': '// x\n', 'notes.txt': 'scratch\n' };
// T-1 passed its review; T-2 waits for Security, so abort holds it.
async function closed(t) {
  const f = live(t), { open } = await runBatch(f, [ticket('T-1', ['src/list/a.js']), ticket('T-2', ['src/auth/x.js'])], FILES);
  codePassed(f); return { f, runId: open.runId, mine: `left/${open.runId}/T-1.patch`, held: `reviews/held/${open.runId}/T-2.patch` };
}

test('abort of a closed batch saves the work left runs for, takes it out of the tree and prints what left prints', async t => {
  const { f, runId, mine, held } = await closed(t), done = abort(f);
  assert.equal(done.status, 0, done.stderr); assert.equal(done.stderr, '');
  assert.deepEqual([done.out.stage, done.out.runId, done.out.left.stage, done.out.left.runId], ['batch-archived-without-commit', runId, 'left-work-saved', runId]);
  assert.deepEqual(done.out.left.tickets.map(entry => [entry.ticket, entry.state, entry.patch, entry.by, entry.resume]), [['T-1', 'patch', mine, 'left', mine], ['T-2', 'patch', held, 'abort', held]]);
  assert.deepEqual(changed(f), ['notes.txt'], 'only the path of no ticket is left'); assert.deepEqual(done.out.left.outside, ['notes.txt']);
  assert.equal(JSON.parse(f.read(`batches/${runId}/abandoned.json`)).digest, done.out.digest);
  const ledger = f.ledger(); assert.match(ledger, new RegExp(`BATCH ${runId} LEFT WORK SAVED by rw-batch\\.mjs left: T-1 ${mine}`));
});

test('when left refuses, abort exits 2, the archive stands, and the command it prints saves the work once the cause is gone', async t => {
  const { f, runId, mine } = await closed(t); git(f.product, 'checkout', '-q', '-b', 'elsewhere');
  const done = abort(f);
  assert.equal(done.status, 2); assert.equal(done.out.stage, 'batch-archived-without-commit'); assert.equal(existsSync(join(f.root, `batches/${runId}/abandoned.json`)), true);
  assert.match(done.stderr, /is archived/); assert.match(done.stderr, /not on the batch's branch/); assert.ok(changed(f).includes('src/list/a.js'));
  assert.match(LEFT_LINE.exec(done.stderr)[1], new RegExp(`left --instance \\. --run ${runId}$`));
  git(f.product, 'checkout', '-q', 'work');
  const saved = pasted(f, done); assert.equal(saved.status, 0, saved.stderr); assert.equal(existsSync(join(f.root, mine)), true); assert.deepEqual(changed(f), ['notes.txt']);
});

test('when a ticket\'s work stays in the tree, abort exits 2 and names the ticket, the cause and the left command', async t => {
  const { f, runId, mine } = await closed(t); mkdirSync(join(f.root, 'left', runId), { recursive: true }); writeFileSync(join(f.root, mine), 'another patch\n');
  const done = abort(f);
  assert.equal(done.status, 2); assert.match(done.stderr, new RegExp(`T-1 \\(${mine} already holds another patch`)); assert.doesNotMatch(done.stderr, /T-2/);
  assert.match(LEFT_LINE.exec(done.stderr)[1], new RegExp(`--run ${runId}$`));
  assert.deepEqual(changed(f), ['notes.txt', 'src/list/a.js']); assert.equal(f.read(mine), 'another patch\n');
});

test('an abort that finds no batch names left, with the run id while the newest archive is an aborted batch whose work is still in the tree', async t => {
  const { f, runId } = await closed(t), bare = /no batch to abort.*rw-batch\.mjs left --instance <instance-root>"/;
  assert.match(abort(live(t)).stderr, bare, 'nothing is archived');
  // An abort that died after it cleared the team's root and before it ran left.
  assert.equal(abortBatch(f.common).errors, undefined);
  const named = abort(f);
  assert.equal(named.status, 2); assert.match(named.stderr, new RegExp(`no batch to abort.*rw-batch\\.mjs left --instance <instance-root> --run ${runId}"`));
  assert.deepEqual(changed(f), ['notes.txt', 'src/list/a.js']);
  assert.equal(spawnSync(process.execPath, ['kit/scripts/rw-batch.mjs', 'left', '--instance', '.', '--run', runId], { cwd: f.root }).status, 0);
  assert.match(abort(f).stderr, bare, 'left handled that batch');
});

test('a batch whose after record was changed is archived as before: left is not run, and the work is to be saved by hand', async t => {
  const { f } = await closed(t); writeFileSync(join(f.root, AFTER_FILE), JSON.stringify({ ...JSON.parse(f.read(AFTER_FILE)), note: 'changed by hand' }));
  const tree = changed(f), done = abort(f);
  assert.equal(done.status, 0, done.stderr); assert.match(done.out.next, /save it by hand before the work tree is cleaned/); assert.equal(Object.hasOwn(done.out, 'left'), false); assert.deepEqual(changed(f), tree);
});
