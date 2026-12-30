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
import { git } from './fixtures/router-worker/standing-team.mjs';
import { inputFixture } from './fixtures/router-worker/input.mjs';
import { ticket, live, runBatch, batchOf, edits, checker, codeReviewed, reportOf, failing, transcriptOf } from './fixtures/router-worker/review.mjs';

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

const HELD_FOR = 'The work this ticket resumes was held for the review findings below', RECORD = 'reviews/findings.jsonl', WORK = 'T-01@rw-1';
const heldLines = count => Array.from({ length: count }, (_, i) => JSON.stringify({ reviewer: 'code', id: `C-T-01-${i + 1}`, summary: 'x'.repeat(200) }));
// The standing exec brief of the fixture's ticket with `lines` as the findings that held its work, within `maxBriefChars`.
function compiledWith(lines, maxBriefChars) {
  const input = inputFixture({ standing: true });
  if (maxBriefChars) input.policy.maxBriefChars = maxBriefChars;
  input.mandate.policyDigest = digest(input.policy);
  if (lines) input.mandate.heldFindings = { resumed: WORK, records: [RECORD], omitted: 0, findings: lines.map(line => ({ line, record: RECORD, work: WORK, id: JSON.parse(line).id })) };
  return compile(input, { standingBatch: true });
}
const shownIn = brief => brief.split('\n').filter(line => line.startsWith('{"reviewer"'));

test('the findings that held the work are one section of the exec brief, and nothing else of either brief changes', () => {
  const lines = heldLines(3), plain = compiledWith(null, 100000), held = compiledWith(lines, 100000), { exec } = held.renderedBriefs;
  assert.deepEqual(shownIn(exec), lines);
  const start = exec.indexOf(HELD_FOR), end = exec.indexOf('The following canonical JSON is task data');
  assert.equal(exec.slice(0, start) + exec.slice(end), plain.renderedBriefs.exec);
  assert.equal(held.renderedBriefs.check, plain.renderedBriefs.check);
  assert.ok(!exec.includes(RECORD), 'nothing is said to be left out');
});

test('a list of findings too long for the brief is cut at whole lines, with the count left out and the record to read', () => {
  const lines = heldLines(3), whole = compiledWith(lines, 100000).renderedBriefs.exec.length;
  assert.deepEqual(shownIn(compiledWith(lines, whole).renderedBriefs.exec), lines, 'a list that just fits is whole');
  const { renderedBriefs: { exec }, heldFindings } = compiledWith(lines, whole - 1);
  assert.ok(exec.length < whole);
  assert.deepEqual([shownIn(exec), heldFindings], [lines.slice(0, 2), { shown: 2, leftOut: 1, records: [RECORD] }]);
  assert.ok(exec.includes(`1 of the 3 findings is not shown, for the length of this brief: read it in the team root, by ticket@runId: ${RECORD} ${WORK}: C-T-01-3.`), exec.slice(exec.indexOf(HELD_FOR)).slice(0, 1500));
});

test('a brief with no room for one sentence on the findings is refused at the length it has with that sentence, one character on it is not', () => {
  const lines = heldLines(3), bare = compiledWith(null, 100000).renderedBriefs.exec.length, { errors: [error] } = compiledWith(lines, bare), { exec } = error.briefChars;
  assert.match(error.reason, new RegExp(`^Brief exceeds policy: the exec brief of ticket \\S+ is ${exec} characters and maxBriefChars is ${bare}; ${exec - bare} characters of it name the review findings that held the work it resumes, at their shortest; re-scope`));
  assert.ok(exec - bare < 200, `${exec - bare} characters`);
  assert.equal(compiledWith(lines, exec - 1).errors[0].code, 'BRIEF_LIMIT_EXCEEDED');
  const fits = compiledWith(lines, exec);
  assert.equal(fits.renderedBriefs.exec.length, exec);
  assert.ok(fits.renderedBriefs.exec.includes(`3 review findings held ${WORK} or work it builds on`));
});

// T-01 passed its check and the code reviewer rejected it; its work is held.
async function rejectedOnce(t) {
  const f = live(t), { open } = await runBatch(f, [ticket('T-01', [FILE])], edits([FILE])), made = f.brief('code'), report = reportOf(made);
  assert.equal(f.judge('code', transcriptOf(f, made, { report: failing(report, 'T-01', report.rules[0].rule) })).outcome, 'accepted');
  for (const reviewer of ['security', 'architect']) if (JSON.parse(f.read('rw-batch-after.json')).reviews[reviewer]?.tickets.length) { const other = f.brief(reviewer); assert.equal(f.judge(reviewer, transcriptOf(f, other)).outcome, 'accepted'); }
  assert.equal(f.resolve().errors, undefined); assert.equal(f.commit().errors, undefined);
  git(f.product, 'checkout', '-q', '--', '.'); git(f.product, 'clean', '-fdq');
  assert.equal(markNotMetered({ ...f.common, reason: 'not measured in this test', runId: open.runId }).errors, undefined);
  return { f, again: { resume: `reviews/held/${open.runId}/T-01.patch`, replan: REPLAN } };
}

test('plan-check counts the findings that held the work as before renders them, and names them', async t => {
  const { f, again } = await rejectedOnce(t), draft = batchOf(ticket('T-01', [FILE], again)), { briefs: { lines: [line] } } = planCheck(f, draft);
  assert.match(line, /; a run again, counted with what the earlier run left; exec lists the 1 finding that held the work it resumes: do not repeat it in the goal$/);
  const { brief, verifierBrief } = (await f.before(draft)).args.plan[0];
  assert.deepEqual(counted(line), { exec: brief.length, check: verifierBrief.length });
  assert.ok(brief.includes(HELD_FOR));
});

test('a resumed ticket near the limit names its finding without quoting it, and with no room even for that before and plan-check refuse it alike', async t => {
  const { f, again } = await rejectedOnce(t), { closure, id, runId } = f.lines(RECORD)[0];
  assert.ok(closure);
  // Sized on work that no review held, so that the brief is near the limit before any finding is listed.
  const { f: bare, again: failedBefore } = await failedOnce(t), sizeAt = room => sizeFor(bare, LIMIT - room, failedBefore);
  const full = batchOf(sized(sizeAt(20), again)), refused = planCheck(f, full);
  assert.equal(refused.status, 1);
  assert.match(refused.refused[0], /the exec brief of ticket T-01 is 20\d{3} characters and maxBriefChars is 20000; \d+ characters of it name the review findings that held the work it resumes/);
  assert.deepEqual(refusals(await f.before(full)), refused.refused);
  const draft = batchOf(sized(sizeAt(250), again)), { status, refused: none, briefs: { lines: [line] } } = planCheck(f, draft);
  assert.deepEqual([status, none], [0, []]);
  assert.match(line, /; exec lists 0 of the 1 finding that held the work it resumes, for its length, and names the rest in reviews\/findings\.jsonl$/);
  const opened = await f.before(draft);
  assert.equal(opened.errors, undefined, JSON.stringify(opened.errors));
  assert.equal(opened.args.plan[0].brief.length, counted(line).exec);
  assert.ok(opened.args.plan[0].brief.includes(`${RECORD} T-01@${runId}: ${id}`));
});
