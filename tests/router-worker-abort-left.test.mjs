// abort of a batch after closed saves what each ticket left, as left does, in the same command.
import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, readFileSync, existsSync, mkdirSync, utimesSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { abortBatch } from '../src/router-worker/batch-abort.mjs';
import { AFTER_FILE } from '../src/router-worker/batch-files.mjs';
import { acquireLease, readLease, releaseLease } from '../src/router-worker/lease.mjs';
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

// abort in a process of its own, killed (SIGKILL) when its left has saved the patch `mine` and still holds the lock.
const killedInLeft = (f, mine) => spawnSync(process.execPath, ['--input-type=module', '-e', `import fs from 'node:fs'; import { syncBuiltinESMExports } from 'node:module';
const rename = fs.renameSync; fs.renameSync = (from, to) => { rename(from, to); if (String(to).endsWith(${JSON.stringify(mine)})) process.kill(process.pid, 'SIGKILL'); };
syncBuiltinESMExports();
const { abortAndSave } = await import(${JSON.stringify(new URL('../src/router-worker/batch-abort-left.mjs', import.meta.url).href)}); abortAndSave(${JSON.stringify(f.common)});`], { encoding: 'utf8' });

test('after a left that was killed holding the lock, abort adds no ledger line, frees the lock and names the left command, which saves the work', async t => {
  const { f, runId, mine } = await closed(t), died = killedInLeft(f, mine);
  assert.equal(died.signal, 'SIGKILL', died.stderr); assert.equal(existsSync(join(f.root, `batches/${runId}/abandoned.json`)), true);
  assert.equal(readLease({ productRoot: f.product }).lease.commandPid, died.pid, 'the killed left still holds the lock');
  const ledger = f.ledger(), again = abort(f);
  assert.equal(again.status, 2, JSON.stringify(again.out)); assert.match(again.stderr, new RegExp(`no batch to abort.*rw-batch\\.mjs left --instance <instance-root> --run ${runId}"`)); assert.equal(f.ledger(), ledger);
  assert.equal(readLease({ productRoot: f.product }).status, 'free', 'another team can take the product'); assert.ok(changed(f).includes('src/list/a.js'));
  const saved = spawnSync(process.execPath, ['kit/scripts/rw-batch.mjs', 'left', '--instance', '.', '--run', runId], { cwd: f.root, encoding: 'utf8' });
  assert.equal(saved.status, 0, saved.stderr); assert.deepEqual(changed(f), ['notes.txt']); assert.equal(existsSync(join(f.root, mine)), true);
});

test('a command that still runs keeps its lock when abort finds no batch, beside work left to save', async t => {
  const { f } = await closed(t); assert.equal(abortBatch(f.common).errors, undefined);
  const taken = acquireLease({ teamRoot: f.root, productRoot: f.product, command: true }), ledger = f.ledger(), refused = abort(f);
  assert.equal(refused.status, 2); assert.match(refused.stderr, /still running/); assert.equal(f.ledger(), ledger); assert.equal(readLease({ productRoot: f.product }).lease.digest, taken.lease.digest);
  releaseLease({ productRoot: f.product, lease: taken.lease.digest });
});

test('an archived record whose opening is no date is passed over, as one that cannot be read: the work of the newest batch is still named', async t => {
  const { f, runId } = await closed(t); assert.equal(abortBatch(f.common).errors, undefined);
  const damaged = join(f.root, 'batches/rw-damaged'); mkdirSync(damaged);
  for (const openedAt of ['bad-date', 'x 1']) { writeFileSync(join(damaged, 'batch.json'), JSON.stringify({ openedAt })); assert.match(abort(f).stderr, new RegExp(`--run ${runId}"`), openedAt); }
});

test('an abort that only looks for unsaved work leaves the index of the product as it is', async t => {
  const { f } = await closed(t); assert.equal(abortBatch(f.common).errors, undefined);
  const tracked = git(f.product, 'ls-files').split('\n')[0], index = join(f.product, '.git/index');
  // The same content with another time: an ordinary git status would write what it read into the index.
  utimesSync(join(f.product, tracked), new Date(1e12), new Date(1e12));
  const before = readFileSync(index); assert.match(abort(f).stderr, /no batch to abort/); assert.deepEqual(readFileSync(index), before);
});

test('abort typed again after one that died clearing the root and a settlement by hand leaves the work in the tree and names left', async t => {
  const { f, runId } = await closed(t), root = ['rw-batch.json', AFTER_FILE].map(file => [file, f.read(file)]);
  assert.equal(abortBatch(f.common).errors, undefined);
  const kit = (...words) => spawnSync(process.execPath, ['kit/scripts/rw-batch.mjs', ...words, '--instance', '.', '--run', runId], { cwd: f.root, encoding: 'utf8' });
  assert.equal(kit('settle', '--not-metered', 'the transcripts are gone').status, 0);
  for (const [file, text] of root) writeFileSync(join(f.root, file), text);
  const tree = changed(f), done = abort(f);
  assert.equal(done.status, 0, done.stderr); assert.match(done.out.leftNotRun, new RegExp(`settled after it was archived.*left --instance \\. --run ${runId}$`)); assert.deepEqual(changed(f), tree); assert.equal(existsSync(join(f.root, AFTER_FILE)), false);
  assert.equal(kit('left').status, 0); assert.deepEqual(changed(f), ['notes.txt']);
});
