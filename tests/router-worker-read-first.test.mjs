// readFirst: the files of the product the PM tells the exec worker to read before anything else (batch-reference.md,
// "Ticket fields"). Synthetic teams only: ids, paths and texts are invented.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { abortBatch } from '../src/router-worker/batch-abort.mjs';
import { BATCH_FILE } from '../src/router-worker/batch-files.mjs';
import { digest } from '../src/loop/contracts.mjs';
import { compile } from '../src/router-worker/compile.mjs';
import { RULES_NOTE } from '../src/router-worker/worker-rules.mjs';
import { inputFixture } from './fixtures/router-worker/input.mjs';
import { ticket, live, batchOf, refusal } from './fixtures/router-worker/review.mjs';

const taskData = brief => JSON.parse(brief.split('\n').find(line => line.startsWith('{"assignmentId"')));
const normalized = (f, brief) => brief.replace(`${RULES_NOTE}\n`, '').replaceAll(f.product, '<product>').replaceAll(f.root, '<team>').replace(/sha256:[a-f0-9]{64}/g, 'sha256:<d>').replace(/\b[a-f0-9]{40}\b/g, '<sha>');
// The briefs and the record entry of a ticket without readFirst, and the compiler's whole output, as the kit built them before the field existed.
const PINNED_BRIEFS = 'sha256:d26a6f8db06f510536477816a9e3081a93fbc6ce6f3b7654b0151e7b4fc2fe56';
const PINNED_ENTRY = ['id', 'title', 'goal', 'acceptance', 'size', 'commitMessage', 'paths', 'expectedPaths', 'dependsOn', 'moves', 'deletes', 'declared', 'earlierRuns'];
const PINNED_OFFLINE = 'sha256:981017d03d1a6d1a4c67608bf5aeb40d1f6f6102e59a6c1c62f28cb01a63d6de', PINNED_STANDING = 'sha256:8bda99b44dd350087ac0be5580b0441d5383ca03d24e595f370d6d02d86ca604';
const READ = ['src/list/sort.js', 'docs/list.md'];

test('a ticket without readFirst gets the briefs, the record entry and the compiler output it got before the field existed', async t => {
  const f = live(t), open = await f.before(batchOf(ticket('T-01', ['src/list/a.js'])));
  assert.equal(open.errors, undefined, JSON.stringify(open.errors));
  assert.equal(digest(open.args.plan.flatMap(item => [item.brief, item.verifierBrief]).map(brief => normalized(f, brief))), PINNED_BRIEFS);
  assert.deepEqual(Object.keys(open.tickets[0]), PINNED_ENTRY);
  assert.doesNotMatch(readFileSync(join(f.root, BATCH_FILE), 'utf8'), /readFirst|read-first/);
  assert.equal(digest(compile(inputFixture())), PINNED_OFFLINE);
  assert.equal(digest(compile(inputFixture({ standing: true }), { standingBatch: true })), PINNED_STANDING);
});

test('before seals readFirst with the ticket and puts it in the exec brief only, with the note that it grants no write', async t => {
  const f = live(t), open = await f.before(batchOf(ticket('T-01', ['src/list/a.js'], { readFirst: READ })));
  assert.equal(open.errors, undefined, JSON.stringify(open.errors));
  assert.deepEqual(open.tickets[0].readFirst, READ);
  assert.deepEqual(JSON.parse(readFileSync(join(f.root, BATCH_FILE), 'utf8')).tickets[0].readFirst, READ);
  const [{ brief, verifierBrief }] = open.args.plan;
  assert.deepEqual(taskData(brief).readFirst, READ);
  assert.match(taskData(brief).readFirstNote, /before anything else/);
  assert.match(taskData(brief).readFirstNote, /no write/);
  assert.deepEqual(taskData(brief).writePaths, ['src/list/a.js'], 'reading is not writing');
  assert.doesNotMatch(verifierBrief, /readFirst/);
});

test('before refuses a readFirst that is not 1 to 20 literal repository-relative files, each once, and names the ticket', async t => {
  const f = live(t);
  const bad = [[], Array.from({ length: 21 }, (_, n) => `src/${n}.js`), ['src/*.js'], ['src/list/**'], ['../outside.js'], ['src/../a.js'], ['/etc/hosts'], ['src/a.js', 'src/a.js'], [42], 'src/a.js', ['src/a.js '], ['src//a.js'], ['./a.js'], ['src\\a.js']];
  for (const readFirst of bad) {
    const reason = refusal(await f.before(batchOf(ticket('T-01', ['src/list/a.js'], { readFirst }))))?.reason ?? '';
    assert.match(reason, /^Ticket T-01: readFirst must list 1 to 20 files/, JSON.stringify(readFirst));
  }
  const most = Array.from({ length: 20 }, (_, n) => `src/${n}.js`), open = await f.before(batchOf(ticket('T-01', ['src/list/a.js'], { readFirst: most })));
  assert.equal(open.errors, undefined, JSON.stringify(open.errors));
  assert.equal(abortBatch(f.common).errors, undefined);
});

test('the compiler validates readFirst as literal paths, at most 20, and keeps it out of the check brief', () => {
  const of = readFirst => { const input = inputFixture({ standing: true }); input.ticket.readFirst = readFirst; return input; };
  const { renderedBriefs, errors } = compile(of(READ), { standingBatch: true });
  assert.equal(errors, undefined, JSON.stringify(errors));
  assert.deepEqual(taskData(renderedBriefs.exec).readFirst, READ);
  assert.doesNotMatch(renderedBriefs.check, /readFirst/);
  for (const readFirst of [[], Array.from({ length: 21 }, (_, n) => `src/${n}.js`), ['src/*.js'], ['../a.js'], ['a.js', 'a.js'], 'a.js'])
    assert.equal(compile(of(readFirst), { standingBatch: true }).errors?.[0].field.startsWith('ticket.readFirst'), true, JSON.stringify(readFirst));
});
