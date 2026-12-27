// abort on a batch no after closed: it never drops which ticket the work in the product tree belongs to.
import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, readFileSync, existsSync, mkdirSync, rmSync, renameSync, copyFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { BATCH_FILE, AFTER_FILE, LAUNCH_FILE } from '../src/router-worker/batch-files.mjs';
import { abortBatch } from '../src/router-worker/batch-abort.mjs';
import { markNotMetered } from '../src/router-worker/batch-settle.mjs';
import { readLease } from '../src/router-worker/lease.mjs';
import { git } from './fixtures/router-worker/standing-team.mjs';
import { ticket, live, changed, runBatch, batchOf, codePassed, reportOf, failing, transcriptOf } from './fixtures/router-worker/review.mjs';
import { SECRET } from './fixtures/router-worker/dialogue.mjs';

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

test('abort --not-closed saves each ticket\'s work as a patch before takes as a resume, leaves the paths of no ticket, and ends the batch with its reason in the ledger', async t => {
  const f = live(t);
  const open = await opened(f, [ticket('T-1', ['src/app.js', 'src/a.js']), ticket('T-2', ['src/app.js', 'src/b.js'], { dependsOn: ['T-1'], sharedPaths: ['src/app.js'] }), ticket('T-3', ['src/c.js'])],
    { 'src/app.js': 'export const x = 2;\n', 'src/a.js': '// a\n', 'src/b.js': '// b\n', 'notes.txt': 'scratch\n' });
  const at = id => `left/${open.runId}/${id}.patch`, done = notClosed(f);
  assert.equal(done.status, 0, done.reason);
  assert.deepEqual(done.out.tickets, [{ ticket: 'T-1', state: 'patch', patch: at('T-1'), resume: at('T-1') }, { ticket: 'T-2', state: 'patch', patch: at('T-2'), resume: at('T-2') }]);
  assert.deepEqual(done.out.shared, [{ path: 'src/app.js', owner: 'T-1', follower: 'T-2' }]); assert.deepEqual(done.out.outside, ['notes.txt']);
  assert.match(done.out.next, new RegExp(`T-1 "resume": "${at('T-1')}", T-2 "resume": "${at('T-2')}"`)); assert.match(done.out.next, /src\/app\.js.*T-1.*in the patch of T-2/); assert.match(done.out.next, /no ticket's work.*notes\.txt/);
  assert.match(f.read(at('T-2')), /src\/app\.js/); assert.doesNotMatch(f.read(at('T-1')), /src\/app\.js/);
  assert.deepEqual(changed(f), ['notes.txt']); over(f); assert.equal(existsSync(join(f.root, 'batches', open.runId)), false);
  assert.match(f.ledger(), new RegExp(`BATCH ${open.runId} ABORTED by rw-batch\\.mjs abort.*${REASON}.*T-1 ${at('T-1')}, T-2 ${at('T-2')}`));

  rmSync(join(f.product, 'notes.txt'));
  const next = await opened(f, [ticket('T-1', ['src/a.js'], { resume: at('T-1') }), ticket('T-2', ['src/app.js', 'src/b.js'], { resume: at('T-2') })]);
  assert.deepEqual(next.tickets.map(entry => entry.resume.patch), [at('T-1'), at('T-2')]);
  assert.deepEqual([text(f, 'src/app.js'), text(f, 'src/a.js'), text(f, 'src/b.js')], ['export const x = 2;\n', '// a\n', '// b\n']);
});

test('a ticket abort --not-closed cannot save whole keeps the batch record and the lock, and a rerun goes on from what is saved', async t => {
  const f = live(t), open = await opened(f, [ticket('T-1', ['src/a.js']), ticket('T-2', ['src/b.js'])], { 'src/a.js': '// a\n', 'src/b.js': '// b\n' });
  const at = id => `left/${open.runId}/${id}.patch`;
  mkdirSync(join(f.root, 'left', open.runId), { recursive: true }); writeFileSync(join(f.root, at('T-2')), 'another patch\n');
  const stopped = notClosed(f);
  assert.equal(stopped.status, 2); assert.match(stopped.reason, /T-2 .*src\/b\.js.*already holds another patch/);
  assert.equal(f.read(at('T-2')), 'another patch\n'); assert.deepEqual(changed(f), ['src/b.js']);
  assert.ok(existsSync(join(f.root, BATCH_FILE))); assert.equal(readLease({ productRoot: f.product }).status, 'held');
  renameSync(join(f.root, at('T-2')), join(f.root, 'aside.patch'));
  const done = notClosed(f);
  assert.equal(done.status, 0, done.reason);
  assert.deepEqual(done.out.tickets.map(entry => [entry.ticket, entry.resume]), [['T-1', at('T-1')], ['T-2', at('T-2')]]);
  assert.deepEqual(changed(f), []); over(f);
});

test('a repository of its own inside a ticket\'s paths is no work a patch can hold: abort --not-closed removes nothing of that ticket', async t => {
  const f = live(t); await opened(f, [ticket('T-1', ['src/list/**'], { expectedPaths: ['src/list/a.js'] })], { 'src/list/sub/x.js': '// x\n' });
  git(join(f.product, 'src/list/sub'), 'init', '-q');
  assert.match(abort(f).reason, /T-1 \(src\/list\/sub\/\)/);
  assert.match(notClosed(f).reason, /T-1 .*src\/list\/sub\/ is a repository of its own/);
  assert.equal(text(f, 'src/list/sub/x.js'), '// x\n'); assert.ok(existsSync(join(f.root, BATCH_FILE)));
});

test('a removal that died part-way is finished by a rerun of abort --not-closed', async t => {
  const f = live(t), files = { 'src/a.js': '// a\n', 'src/b.js': '// b\n' }, open = await opened(f, [ticket('T-1', Object.keys(files))], files);
  const patch = `left/${open.runId}/T-1.patch`;
  git(f.product, 'add', '-A'); const whole = git(f.product, 'diff', '--cached', '--binary', '--full-index', 'HEAD'); git(f.product, 'reset', '-q');
  mkdirSync(join(f.root, 'left', open.runId), { recursive: true }); writeFileSync(join(f.root, patch), whole);
  rmSync(join(f.product, 'src/a.js'));
  const done = notClosed(f);
  assert.equal(done.status, 0, done.reason); assert.equal(f.read(patch), whole); assert.deepEqual(changed(f), []); over(f);
});

test('--not-closed is refused for a batch after closed, for no batch, off the batch\'s branch and without a one-line reason', async t => {
  const f = live(t);
  assert.match(notClosed(f).reason, /no batch/i);
  const { open } = await runBatch(f, [ticket('T-1', ['src/list/a.js'])], { 'src/list/a.js': '// a\n' });
  const before = stateOf(f), refused = notClosed(f);
  assert.equal(refused.status, 2); assert.match(refused.reason, /after closed this batch.*rw-batch\.mjs abort --instance <instance-root>/); assert.deepEqual(stateOf(f), before);
  codePassed(f); assert.equal(f.resolve().errors, undefined); assert.equal(f.commit().errors, undefined);
  assert.equal(markNotMetered({ ...f.common, reason: 'not measured in this test', runId: open.runId }).errors, undefined);
  await opened(f, [ticket('T-2', ['src/b.js'])], { 'src/b.js': '// b\n' });
  assert.match(notClosed(f, 'two\nlines').reason, /--not-closed takes a reason: one line/);
  git(f.product, 'checkout', '-q', '-b', 'elsewhere');
  const kept = stateOf(f); assert.match(notClosed(f).reason, /not on the batch's branch/); assert.deepEqual(stateOf(f), kept);
});

test('a resumed path that still holds what before applied does not stop abort; once a worker changed it, it does', async t => {
  const f = live(t), first = await opened(f, [ticket('T-1', ['src/a.js'])], { 'src/a.js': '// a\n' });
  assert.equal(notClosed(f).status, 0);
  const resume = `left/${first.runId}/T-1.patch`;
  await opened(f, [ticket('T-1', ['src/a.js'], { resume })]);
  assert.equal(abort(f).status, 0); assert.deepEqual(changed(f), ['src/a.js']); over(f);
  git(f.product, 'clean', '-fdq');
  await opened(f, [ticket('T-1', ['src/a.js'], { resume })], { 'src/a.js': '// a\n// more\n' });
  assert.match(abort(f).reason, /T-1 \(src\/a\.js\)/);
});

test('the claim of an after that died is refused as an open batch is, and --not-closed saves the work and archives the batch', async t => {
  const f = live(t), open = await opened(f, [ticket('T-1', ['src/a.js'])], { 'src/a.js': '// a\n' }), patch = `left/${open.runId}/T-1.patch`;
  deadClaim(f, open.runId);
  const before = stateOf(f), refused = abort(f);
  assert.equal(refused.status, 2); assert.match(refused.reason, /T-1 \(src\/a\.js\).*--not-closed/); assert.deepEqual(stateOf(f), before);
  const done = notClosed(f);
  assert.equal(done.status, 0, done.reason);
  assert.equal(done.out.stage, 'batch-archived-without-commit'); assert.deepEqual(done.out.tickets.map(entry => entry.resume), [patch]);
  assert.doesNotMatch(done.out.next, /by hand before the work tree is cleaned/); assert.match(done.out.next, new RegExp(`"resume": "${patch}"`));
  assert.match(f.ledger(), new RegExp(`BATCH ${open.runId} ARCHIVED WITHOUT COMMIT.*${REASON}.*T-1 ${patch}`));
  assert.deepEqual(changed(f), []); over(f);
  assert.equal(markNotMetered({ ...f.common, reason: 'the engine gave no return', runId: open.runId }).errors, undefined);
  await opened(f, [ticket('T-1', ['src/a.js'], { resume: patch })]); assert.equal(text(f, 'src/a.js'), '// a\n');
});

test('an abort that died between archiving the batch and clearing the team\'s root is finished by a rerun, which makes no second archive', async t => {
  const f = live(t), { open } = await runBatch(f, [ticket('T-1', ['src/list/a.js'])], { 'src/list/a.js': '// a\n' });
  codePassed(f);
  const kept = Object.fromEntries([BATCH_FILE, AFTER_FILE, LAUNCH_FILE].map(file => [file, f.read(file)])), first = abortBatch(f.common);
  assert.equal(first.errors, undefined, JSON.stringify(first.errors));
  const ledger = f.ledger();
  for (const [file, content] of Object.entries(kept)) writeFileSync(join(f.root, file), content);
  const again = abort(f);
  assert.equal(again.status, 0, again.reason); assert.equal(again.out.runId, open.runId); assert.equal(again.out.digest, first.digest);
  assert.deepEqual(readdirSync(join(f.root, 'batches')), [open.runId]); assert.equal(f.ledger(), ledger); over(f); assert.equal(existsSync(join(f.root, LAUNCH_FILE)), false);
});

test('work a reviewer held, resumed in a batch abort --not-closed ended, still goes back to that reviewer', async t => {
  const f = live(t), path = 'src/list/a.js', replan = { cause: 'A reviewer held the work', feasible: 'The finding can be closed', change: 'The resumed work closes the finding' };
  const { open } = await runBatch(f, [ticket('T-1', [path], { riskFlags: ['payments'] })], { [path]: '// first\n' });
  codePassed(f);
  const made = f.brief('security'), report = failing(reportOf(made), 'T-1', SECRET);
  assert.equal(f.judge('security', transcriptOf(f, made, { report })).outcome, 'accepted');
  assert.equal(f.resolve().errors, undefined); assert.equal(abortBatch(f.common).errors, undefined);
  assert.equal(markNotMetered({ ...f.common, reason: 'not measured in this test', runId: open.runId }).errors, undefined);
  const second = await opened(f, [ticket('T-2', [path], { resume: `reviews/held/${open.runId}/T-1.patch`, replan })], { [path]: '// first\n// again\n' });
  assert.equal(notClosed(f).status, 0);
  const copy = 'handoff/T-2.patch'; mkdirSync(join(f.root, 'handoff'), { recursive: true }); copyFileSync(join(f.root, `left/${second.runId}/T-2.patch`), join(f.root, copy));
  const { after } = await runBatch(f, [ticket('T-2', [path], { resume: copy, replan })], { [path]: '// first\n// again\n// more\n' });
  assert.deepEqual(after.tickets[0].review.required, ['security', 'code']);
});
