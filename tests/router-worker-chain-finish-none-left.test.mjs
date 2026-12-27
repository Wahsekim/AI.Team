// `rw-batch.mjs finish` on a batch whose every ticket resolve held: one --past archives it, saves its work, measures and settles it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { abortBatch } from '../src/router-worker/batch-abort.mjs';
import { git } from './fixtures/router-worker/standing-team.mjs';
import { changed, ticket } from './fixtures/router-worker/review.mjs';
import { json, reseal, cli, answered, finish, pastIn, pastsIn, said, bounded, ready, linesIn, pasted, sessionOf, HIGH } from './fixtures/router-worker/chain.mjs';

const BATCH = 'kit/scripts/rw-batch.mjs', ROOT_FILES = ['rw-batch.json', 'rw-batch-after.json', 'rw-batch-resolution.json', 'rw-batch-reviews.json'];
const has = (f, file) => existsSync(join(f.root, file)), headOf = f => git(f.product, 'rev-parse', 'HEAD');
const settlement = runId => `batches/${runId}/settlement.json`;
// Both tickets rejected and the stop of the verdict passed, so that finish stops at resolve. `between`: what happens before resolve runs.
async function noneLeft(t, { between = () => {}, ...options } = {}) {
  const batch = await ready(t, options), { f, runId } = batch, high = finish(f, runId, '--review', `code=${answered(f, HIGH('T-1', 'T-2'))}`);
  between(f, runId); const stop = finish(f, runId, ...pastsIn(high));
  assert.equal(stop.status, 2, said(stop)); assert.match(stop.stdout, /STOPPED at resolve \(none-left\)/); return { ...batch, stop, line: linesIn(stop, ' finish ')[0] };
}
const archivedOnce = (f, runId) => assert.deepEqual(readdirSync(join(f.root, 'batches')), [runId]);

test('the stop names each held ticket with why, an escalation by its id, above one line that archives, measures and settles', async t => {
  const id = 'ESC-T-1-rw-x', raise = (f, runId) => { mkdirSync(join(f.root, 'reviews'), { recursive: true });
    appendFileSync(join(f.root, 'reviews/escalations.jsonl'), `${JSON.stringify({ id, kind: 'second-rejection', ticket: 'T-1', reviewer: 'code', runIds: ['rw-x', runId], paths: ['src/list/a.js'], findings: [], at: '2026-11-24T17:00:00.000Z' })}\n`); };
  const { f, runId, stop, line } = await noneLeft(t, { between: raise }), head = headOf(f), text = bounded(stop);
  const places = [new RegExp(`held T-1 \\(rejected; escalated as ${id}\\): reviews/held/${runId}/T-1\\.patch`), new RegExp(`held T-2 \\(rejected\\): reviews/held/${runId}/T-2\\.patch`), /finish .*--past resolve:[0-9a-f]{8}/].map(words => text.search(words));
  assert.ok(places.every((place, i) => place > (places[i - 1] ?? -1)), `${places}\n${text}`); assert.equal(linesIn(stop, ' finish ').length, 1); assert.deepEqual(linesIn(stop, ' abort '), []);
  assert.equal(has(f, 'batches'), false, 'nothing passes the stop unasked');
  const done = pasted(f, line); assert.match(done.stdout, /abort +done now/, said(done)); assert.match(done.stdout, /measure +done now[\s\S]*settle +done now/); assert.doesNotMatch(done.stdout, /^ commit +done/m); bounded(done);
  archivedOnce(f, runId); assert.equal(json(f, settlement(runId)).stage, 'batch-settled'); assert.equal(headOf(f), head); assert.deepEqual(changed(f), []);
  assert.match(done.stdout, new RegExp(`T-1 "resume": "reviews/held/${runId}/T-1\\.patch"`));
});

test('going on at none-left runs no verification command: no commit is left to verify', async t => {
  const counted = base => [`node -e "require('fs').appendFileSync('${base}/runs', 'x')"`];
  const { f, runId, line } = await noneLeft(t, { commands: counted }), runs = () => readFileSync(join(f.base, 'runs'), 'utf8').length, before = runs(); assert.ok(before > 0);
  const done = pasted(f, line); assert.match(done.stdout, /settle +done now/, said(done)); assert.equal(has(f, settlement(runId)), true); assert.equal(runs(), before);
});

test('the same line finishes an abort that died between archiving the batch and clearing the team\'s root, with one archive', async t => {
  const { f, runId, line } = await noneLeft(t), kept = ROOT_FILES.map(file => [file, f.read(file)]);
  assert.equal(abortBatch(f.common).errors, undefined); for (const [file, text] of kept) writeFileSync(join(f.root, file), text);
  const done = pasted(f, line); assert.match(done.stdout, /abort +done now[\s\S]*settle +done now/, said(done));
  archivedOnce(f, runId); assert.equal(f.ledger().match(/ARCHIVED WITHOUT COMMIT/g).length, 1); for (const file of ROOT_FILES) assert.equal(has(f, file), false, file);
});

// Work of a held ticket that is in the tree again, as after a removal that did not happen.
const back = (f, runId) => git(f.product, 'apply', join(f.root, `reviews/held/${runId}/T-1.patch`));

test('finish runs left for a batch whose abort died before it, beside an archive that cannot be read: the work is out of the tree before the batch is settled, once', async t => {
  const { f, runId, line } = await noneLeft(t); assert.equal(abortBatch(f.common).errors, undefined); back(f, runId);
  const damaged = join(f.root, 'batches/rw-damaged'); mkdirSync(damaged); writeFileSync(join(damaged, 'batch.json'), '{');
  const done = pasted(f, line); rmSync(damaged, { recursive: true }); assert.match(done.stdout, /left +done now[\s\S]*settle +done now/, said(done)); assert.deepEqual(changed(f), []);
  const ledger = f.ledger(), sealed = f.read(settlement(runId)), again = pasted(f, line);
  assert.doesNotMatch(again.stdout, /(abort|left|settle) +done now/, said(again)); assert.equal(f.ledger(), ledger); assert.equal(f.read(settlement(runId)), sealed); archivedOnce(f, runId);
  back(f, runId); finish(f, runId); assert.deepEqual(changed(f), ['src/list/a.js'], 'work the PM brought back after the settlement is not taken out');
});

test('when left refuses inside abort, finish fails there with the command, settles nothing, and its line goes on once the cause is gone', async t => {
  const { f, runId, line } = await noneLeft(t); git(f.product, 'checkout', '-q', '-b', 'elsewhere');
  const failed = pasted(f, line); assert.equal(failed.status, 2, said(failed)); assert.match(failed.stdout, /FAILED at abort \(exit 2\)/); assert.match(failed.stderr, new RegExp(`left --instance \\. --run ${runId}[\\s\\S]*not on the batch's branch`));
  assert.equal(has(f, settlement(runId)), false); archivedOnce(f, runId);
  back(f, runId); const again = pasted(f, linesIn(failed, ' finish ')[0]); assert.match(again.stdout, /FAILED at left \(exit 2\)/, said(again)); assert.equal(has(f, settlement(runId)), false);
  git(f.product, 'checkout', '-q', 'work');
  const done = pasted(f, linesIn(again, ' finish ')[0]); assert.match(done.stdout, /left +done now[\s\S]*settle +done now/, said(done)); assert.deepEqual(changed(f), []);
});

test('a ticket left cannot take out stops finish before the settlement, by its id', async t => {
  const { f, runId, line } = await noneLeft(t); assert.equal(abortBatch(f.common).errors, undefined); back(f, runId);
  mkdirSync(join(f.root, 'left', runId), { recursive: true }); writeFileSync(join(f.root, 'left', runId, 'T-1.patch'), 'another patch\n');
  const run = pasted(f, line); assert.equal(run.status, 2); assert.match(run.stdout, /FAILED at left \(exit 2\)/, said(run)); assert.match(run.stderr, /T-1.*still in the product work tree/); assert.equal(has(f, settlement(runId)), false);
});

test('a none-left stop is passed only by its own digest, and a batch settled early is archived all the same', async t => {
  const { f, runId, stop } = await noneLeft(t); assert.match(pastIn(stop), /^resolve:/);
  const other = finish(f, runId, '--past', 'resolve:00000000'); assert.deepEqual([other.status, other.stdout], [2, '']); assert.equal(has(f, 'batches'), false);
  assert.equal(cli(f, [BATCH, 'settle', '--not-metered', 'the transcripts are gone', '--instance', '.']).status, 0);
  const done = finish(f, runId, ...pastsIn(stop)); assert.match(done.stdout, /abort +done now[\s\S]*settle +done earlier/, said(done)); archivedOnce(f, runId);
});

// An abort that died clearing the team's root, whose batch the PM settled by hand and whose held work the PM then brought back.
const settledByHand = [['--not-metered', 'the transcripts are gone'], null];
for (const words of settledByHand) test(`finish after an abort that died clearing the root and a settlement by hand (${words ? words[0] : 'metered'}) clears the root, keeps the work brought back and names left for it`, async t => {
  const { f, runId, line } = await noneLeft(t), kept = ROOT_FILES.map(file => [file, f.read(file)]), archive = `batches/${runId}`;
  assert.equal(abortBatch(f.common).errors, undefined);
  if (words) assert.equal(cli(f, [BATCH, 'settle', ...words, '--instance', '.', '--run', runId]).status, 0);
  else { const meter = join(f.base, 'METER.json'), measured = cli(f, ['kit/scripts/measure-spawn.mjs', sessionOf(f), '--json'], { CLAUDE_CONFIG_DIR: f.base }); writeFileSync(meter, measured.stdout);
    const settled = cli(f, [BATCH, 'settle', meter, '--instance', '.', '--run', runId]); assert.match(settled.stdout, /"stage": "batch-settled"/, said(settled)); }
  for (const [file, text] of kept) writeFileSync(join(f.root, file), text);
  back(f, runId); const sealed = f.read(settlement(runId)), ledger = f.ledger();
  const done = pasted(f, line); assert.match(done.stdout, /abort +done now/, said(done)); for (const file of ROOT_FILES) assert.equal(has(f, file), false, file);
  assert.deepEqual(changed(f), ['src/list/a.js'], 'the work is still in the tree'); assert.equal(f.read(settlement(runId)), sealed); assert.equal(f.ledger(), ledger); assert.deepEqual(readdirSync(join(f.root, 'batches')), [runId]); assert.equal(has(f, `${archive}/abandoned.json`), true);
  const again = pasted(f, line); assert.doesNotMatch(again.stdout, /The work of each ticket is in its patch/, said(again)); assert.match(again.stdout, /T-1[^\n]*still in the product work tree/); assert.deepEqual(changed(f), ['src/list/a.js']);
  const [save] = linesIn(again, ' left '); assert.equal(pasted(f, save).status, 0); assert.deepEqual(changed(f), [], 'the left the PM types saves it');
  assert.match(pasted(f, line).stdout, /The work of each ticket is in its patch/);
});

test('with more held tickets than the stop shows, it gives the count of those left out and the path of the record that holds them all', async t => {
  const { f, runId } = await noneLeft(t), file = 'rw-batch-resolution.json';
  reseal(f, file, record => ({ ...record, removed: Array.from({ length: 14 }, (_, i) => ({ ...record.removed[0], ticket: `T-${i + 1}` })) }));
  const stop = finish(f, runId), text = bounded(stop), shown = text.match(/^ +held T-/gm).length;
  assert.ok(shown > 0 && shown < 14, text); assert.match(text, new RegExp(`and ${14 - shown} more line\\(s\\) in the record`)); assert.match(text, new RegExp(`Read the record: \\S*${file}`)); assert.equal(linesIn(stop, ' finish ').length, 1);
});

test('a follower held with an owner that has no commit of its own is shown with the verdict on that owner', async t => {
  const tickets = [ticket('T-1', ['src/list/a.js']), ticket('T-2', ['src/list/b.js', 'src/list/a.js'], { sharedPaths: ['src/list/a.js'], dependsOn: ['T-1'] })];
  const { f, runId } = await ready(t, { tickets }), high = finish(f, runId, '--review', `code=${answered(f, HIGH('T-1'))}`), stop = finish(f, runId, ...pastsIn(high));
  assert.match(stop.stdout, /STOPPED at resolve \(none-left\)/, said(stop)); assert.match(stop.stdout, /held T-2 \(dependency-held on T-1 \(rejected, no commit of its own\)\)/);
});
