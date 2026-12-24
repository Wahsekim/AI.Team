// The length of a brief against maxBriefChars: before's refusal says what to cut, and plan-check counts the same brief on a draft
// (packages-checks-and-gaps.md, "What `plan-check` reports"). Synthetic teams only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { markNotMetered } from '../src/router-worker/batch-settle.mjs';
import { saveLeftWork } from '../src/router-worker/batch-left.mjs';
import { compile } from '../src/router-worker/compile.mjs';
import { digest } from '../src/loop/contracts.mjs';
import { inputFixture } from './fixtures/router-worker/input.mjs';
import { ticket, live, runBatch, batchOf, edits, checker, codeReviewed } from './fixtures/router-worker/review.mjs';

const LIMIT = 20000, FILE = 'src/a.js';
const REPLAN = { cause: 'A test failed', feasible: 'The goal fits the paths', change: 'The plan names the failing test first' };
const planCheck = (f, batch) => {
  const draft = join(f.base, 'draft.json');
  writeFileSync(draft, JSON.stringify(batch));
  const run = spawnSync(process.execPath, [join(f.kit, 'scripts/rw-batch.mjs'), 'plan-check', draft, '--instance', f.root], { encoding: 'utf8' });
  return { status: run.status, refused: run.stderr.split('\n').filter(Boolean), briefs: JSON.parse(run.stdout).briefs };
};
const refusals = result => (result.errors ?? []).map(error => `${error.code} ${error.reason}`);
const over = (id, duty, length) => `BATCH_REFUSED The batch cannot be frozen: renderedBriefs.${duty}: Brief exceeds policy: the ${duty} brief of ticket ${id} is ${length} characters and maxBriefChars is ${LIMIT}; re-scope without truncating mandatory rules`;
const counted = line => { const [, exec, check] = /: exec (\d+), check (\d+) of 20000 characters each/.exec(line).map(Number); return { exec, check }; };
const taskData = brief => JSON.parse(brief.split('\n').find(line => line.startsWith('{"assignmentId"')));
// A ticket whose acceptance holds `size` characters, in items the form allows.
const sized = (size, extra) => ticket('T-01', [FILE], { ...extra, acceptance: [...Array(Math.floor(size / 3000)).fill(3000), size % 3000].filter(Boolean).map((length, i) => `${i}`.padEnd(length, 'x')) });
// The acceptance size at which the exec brief of the ticket is `length` characters long.
// Asked twice: the first answer can hold another number of items, whose separators count too.
const sizeFor = (f, length, extra) => [0, 0].reduce(size => size + length - counted(planCheck(f, batchOf(sized(size, extra))).briefs.lines[0]).exec, 9500);
// T-01 failed its check once and its work is saved.
async function failed(f, extra) {
  const { open } = await runBatch(f, [ticket('T-01', [FILE], extra)], edits([FILE]), {}, checker(1));
  if (f.state() === 'review') codeReviewed(f);
  assert.equal(f.commit().errors, undefined); assert.equal(saveLeftWork(f.common).errors, undefined);
  assert.equal(markNotMetered({ ...f.common, reason: 'not measured in this test', runId: open.runId }).errors, undefined);
  return { resume: `left/${open.runId}/T-01.patch`, replan: REPLAN };
}
async function failedOnce(t) { const f = live(t); return { f, again: await failed(f) }; }

test('a brief over the limit is refused with the ticket, the duty, its length and the limit', () => {
  const input = inputFixture(), { exec, check } = compile(input).renderedBriefs;
  input.policy.maxBriefChars = exec.length - 1; input.mandate.policyDigest = digest(input.policy);
  const { errors } = compile(input);
  assert.deepEqual(errors, [{ code: 'BRIEF_LIMIT_EXCEEDED', field: 'renderedBriefs.exec', reason: `Brief exceeds policy: the exec brief of ticket ${input.ticket.id} is ${exec.length} characters and maxBriefChars is ${exec.length - 1}; re-scope without truncating mandatory rules`, briefChars: { exec: exec.length, check: check.length } }]);
});

test('plan-check refuses one character over the limit in the sentence of before, and counts the brief before freezes at the limit', async t => {
  const f = live(t), fits = sizeFor(f, LIMIT), long = batchOf(sized(fits + 1));
  const refused = planCheck(f, long);
  assert.deepEqual([refused.status, refused.refused], [1, [over('T-01', 'exec', LIMIT + 1)]]);
  assert.deepEqual(refusals(await f.before(long)), refused.refused);
  assert.match(refused.briefs.lines[0], /^T-01: exec 20001, check \d+ of 20000 characters each \(101%\)/);
  const passed = planCheck(f, batchOf(sized(fits))), opened = await f.before(batchOf(sized(fits)));
  assert.deepEqual([passed.status, passed.refused], [0, []]);
  const { brief, verifierBrief } = opened.args.plan[0];
  assert.deepEqual(counted(passed.briefs.lines[0]), { exec: brief.length, check: verifierBrief.length });
  assert.equal(brief.length, LIMIT);
});

test('plan-check prints one line per ticket, also for one over the limit and one that cannot be compiled, and names the ticket once', t => {
  const f = live(t), other = { execTokens: 500000, checkTokens: 6000, reworkTokens: 6000, outputTokens: 8000 };
  const { status, refused, briefs } = planCheck(f, batchOf(sized(20000), ticket('T-02', ['src/b.js']), ticket('T-03', ['src/c.js'], { estimate: other })));
  assert.equal(status, 1);
  assert.equal(refused[0], over('T-01', 'exec', counted(briefs.lines[0]).exec));
  assert.equal(briefs.limit, LIMIT);
  assert.equal(briefs.lines.length, 3);
  assert.match(briefs.lines[1], /^T-02: exec \d+, check \d+ of 20000 characters each \(\d+%\); first run: a run again adds at least \d+ to both .* a note of \d+ and its paths to exec, where a path of readFirst is then named once$/);
  assert.equal(briefs.lines[2], 'T-03: not counted, its brief cannot be compiled');
});

test('plan-check counts a ticket that runs again as before renders it, and refuses the draft only its first run fits', async t => {
  const { f, again } = await failedOnce(t), fits = sizeFor(f, LIMIT, again), long = batchOf(sized(fits + 1, again));
  const refused = planCheck(f, long);
  assert.deepEqual([refused.status, refused.refused], [1, [over('T-01', 'exec', LIMIT + 1)]]);
  assert.deepEqual(refusals(await f.before(long)), refused.refused);
  const { briefs: { lines: [line] } } = planCheck(f, batchOf(sized(fits, again))), opened = await f.before(batchOf(sized(fits, again)));
  const { brief, verifierBrief } = opened.args.plan[0];
  assert.deepEqual(taskData(brief).resumedPaths, [FILE]);
  assert.deepEqual(counted(line), { exec: brief.length, check: verifierBrief.length });
  assert.match(line, /\(100%\); a run again, counted with what the earlier run left$/);
});

test('the least a run again adds, as plan-check prints it, is never more than what it adds', async t => {
  const { f, again } = await failedOnce(t), first = planCheck(f, batchOf(ticket('T-02', [FILE]))).briefs.lines[0];
  const least = Number(/adds at least (\d+) to both/.exec(first)[1]), { resume, ...replanned } = again;
  const ran = counted(planCheck(f, batchOf(ticket('T-01', [FILE], replanned))).briefs.lines[0]), base = counted(first);
  assert.ok(least > 300 && ran.check - base.check >= least && ran.exec - base.exec >= least, `${least}: ${JSON.stringify({ ran, base })}`);
});

test('plan-check says what it left out of the count of a ticket that runs again', async t => {
  const { f, again } = await failedOnce(t), line = extra => planCheck(f, batchOf(ticket('T-01', [FILE], extra))).briefs.lines[0];
  assert.match(line({}), /; a run again, not counted: ranBefore, since the ticket carries no replan$/);
  assert.match(line({ ...again, resume: 'left/none.patch' }), /; a run again, not counted: resumedPaths, since Ticket T-01 resumes left\/none\.patch, which is not a file of the team root/);
});

test('plan-check counts what it can of a ticket whose patch cannot be read, and says so', { skip: process.getuid?.() === 0 }, async t => {
  const { f, again } = await failedOnce(t), patch = join(f.root, again.resume);
  chmodSync(patch, 0o000); t.after(() => chmodSync(patch, 0o600));
  assert.match(planCheck(f, batchOf(ticket('T-01', [FILE], again))).briefs.lines[0], /; a run again, not counted: resumedPaths, since EACCES/);
});

test('plan-check counts a ticket when the saved patch of another ticket cannot be read, and says so', { skip: process.getuid?.() === 0 }, async t => {
  const { f, again } = await failedOnce(t), other = join(f.root, again.resume.replace('T-01.patch', 'T-02.patch'));
  writeFileSync(other, 'x', { mode: 0o000 }); t.after(() => chmodSync(other, 0o600));
  assert.match(planCheck(f, batchOf(ticket('T-01', [FILE], again))).briefs.lines[0], /^T-01: exec \d+, check \d+ .*; a run again, not counted: ranBefore, since EACCES on reading a saved patch$/);
});

test('plan-check does not take for a first run a ticket whose earlier runs it could not read', { skip: process.getuid?.() === 0 }, async t => {
  const { f, again } = await failedOnce(t), { resume } = await failed(f, again), other = join(f.root, resume.replace('T-01.patch', 'T-02.patch'));
  writeFileSync(other, 'x', { mode: 0o000 }); t.after(() => chmodSync(other, 0o600));
  for (const extra of [{}, { replan: REPLAN }]) assert.match(planCheck(f, batchOf(ticket('T-01', [FILE], extra))).briefs.lines[0], /^T-01: exec \d+, check \d+ .*; a run again, not counted: ranBefore, since EACCES on reading a saved patch$/);
});

test('a file of readFirst the resumed patch changes is named once in the brief', async t => {
  const { f, again } = await failedOnce(t);
  const opened = await f.before(batchOf(ticket('T-01', [FILE], { ...again, readFirst: [FILE, 'README.md'] })));
  assert.equal(opened.errors, undefined, JSON.stringify(opened.errors));
  const both = taskData(opened.args.plan[0].brief);
  assert.deepEqual([both.resumedPaths, both.readFirst], [[FILE], ['README.md']]);
  assert.match(both.resumed, /read them first/); assert.ok(both.readFirstNote);
});

test('a readFirst that lists only resumed files leaves no empty list, and one without a resumed patch is rendered whole', () => {
  const task = (readFirst, resumedPaths) => {
    const input = inputFixture({ standing: true }); input.ticket.readFirst = readFirst; if (resumedPaths) input.mandate.resumedPaths = resumedPaths;
    const { errors, renderedBriefs } = compile(input, { standingBatch: true });
    assert.equal(errors, undefined, JSON.stringify(errors));
    return taskData(renderedBriefs.exec);
  };
  const [path] = inputFixture({ standing: true }).proposal.expectedPaths, resumed = task([path], [path]);
  assert.deepEqual([resumed.resumedPaths, Object.hasOwn(resumed, 'readFirst'), Object.hasOwn(resumed, 'readFirstNote')], [[path], false, false]);
  assert.deepEqual(task([path]).readFirst, [path]);
});
