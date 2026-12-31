// ADR 0011, decision 7: a periodic review whose material is over one reviewer call's room is made in parts, planned once,
// and counted once each part has an outcome.
import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, mkdirSync, renameSync, rmSync } from 'node:fs';
import { join, basename } from 'node:path';
import { spawnSync } from 'node:child_process';
import { abortBatch } from '../src/router-worker/batch-abort.mjs';
import { recordDelivery } from '../src/router-worker/batch-deliver.mjs';
import { periodicBrief, judgePeriodic, recordPeriodicNoAnswer, periodicDue, scanBrief } from '../src/router-worker/review-periodic.mjs';
import { partition, estimateOf, capOf, CONTEXT_TOKENS, MEDIA_TOKENS } from '../src/router-worker/review-periodic-parts.mjs';
import { reviewEntryReport } from '../src/router-worker/review-entries.mjs';
import { git } from './fixtures/router-worker/standing-team.mjs';
import { refusal, ticket, batchOf, live, runBatch, edits, transcriptOf, codePassed } from './fixtures/router-worker/review.mjs';
import { markNotMetered } from '../src/router-worker/batch-settle.mjs';

const text = (path, size) => ({ path, kind: 'text', size }), entry = (id, ...files) => ({ id, files });
const plan = (tickets, more = {}) => partition({ tickets, partBytes: held => 40000 + 400 * held.length, authorization: 300000, ...more });
const numbers = ({ parts }) => parts.map(part => part.tickets);

test('the cap is half the authorization, and never over the room measured for one call', () => {
  assert.deepEqual([capOf(300000), capOf(386000), capOf(100000), capOf(null)], [150000, CONTEXT_TOKENS, 50000, CONTEXT_TOKENS]);
});

test('material that fits one call is one part, estimated from the text to open, the media and the brief', () => {
  const found = plan([entry('T-1', text('a.js', 100000)), entry('T-2', { path: 'logo.png', kind: 'media' })]);
  assert.deepEqual(found, { cap: 150000, parts: [{ number: 1, tickets: ['T-1', 'T-2'], estimate: 30000 + MEDIA_TOKENS + (40000 + 800) / 4 }] });
});

test('a path several tickets of a part changed counts once; a file the reading rule leaves closed counts nothing', () => {
  const closed = ['link', 'deleted', 'binary', 'misnamed', 'large'].map(kind => ({ path: `x.${kind}`, kind, size: 9e6 }));
  assert.equal(estimateOf([entry('T-1', text('a.js', 100000)), entry('T-2', text('a.js', 100000), ...closed)], 800), 30000 + 200);
});

test('a ticket joins the part where it adds least, and opens a new one when it fits in none', () => {
  const found = plan([entry('T-1', text('a.js', 250000)), entry('T-2', text('b.js', 250000), text('s.js', 40000)), entry('T-3', text('s.js', 40000), text('c.js', 10000)), entry('T-4', text('d.js', 10000))]);
  assert.deepEqual(numbers(found), [['T-1', 'T-4'], ['T-2', 'T-3']]);
});

test('a single ticket over the cap is a part of its own, flagged oversized', () => {
  const found = plan([entry('T-1', text('a.js', 1000)), entry('T-2', text('b.js', 250000), text('c.js', 250000)), entry('T-3', text('d.js', 1000))]);
  assert.deepEqual([numbers(found), found.parts.map(part => part.oversized)], [[['T-1', 'T-3'], ['T-2']], [undefined, true]]);
});

test('a smaller authorization makes more parts', () => {
  const tickets = [entry('T-1', text('a.js', 100000)), entry('T-2', text('b.js', 100000))];
  assert.deepEqual([numbers(plan(tickets)).length, numbers(plan(tickets, { authorization: 100000 })).length], [1, 2]);
});

// `size` bytes of text that one Read returns whole.
const big = (size, mark = 'x') => `${mark.repeat(size / 100 - 1)}\n`.repeat(100);
const set = (f, path, change) => writeFileSync(join(f.root, path), change(f.read(path)));
const interval = (f, value) => set(f, 'charter.md', charter => charter.replace(/At counter = `[^`]*`/, `At counter = \`${value}\``));
const authorize = (f, tokens) => set(f, 'profiles/team-mode.json', profile => { const kept = JSON.parse(profile); return JSON.stringify({ ...kept, limits: { ...kept.limits, authorizationPerReviewerCall: tokens } }, null, 2); });
function byHand(f, path, content) {
  mkdirSync(join(f.product, path, '..'), { recursive: true }); writeFileSync(join(f.product, path), content);
  git(f.product, 'add', '--', path); git(f.product, 'commit', '-q', '-m', `add ${path}`);
  return git(f.product, 'rev-parse', 'HEAD').trim();
}
// A team with one ticket Security passed in its batch, `count` commits whose one file of `size` bytes fills a part, and a commit with no file.
async function split(t, { count = 3, size = 250000 } = {}) {
  const live_ = live(t), f = { ...live_, brief: live_.brief,
    make: (reviewer = 'security') => periodicBrief({ ...live_.common, reviewer }),
    periodic: (part, transcript, more = {}) => judgePeriodic({ ...live_.common, reviewer: 'security', transcript, projectsRoot: live_.projectsRoot, ...(part ? { part } : {}), ...more }),
    silent: (part, reason = 'the dispatch left no transcript') => recordPeriodicNoAnswer({ ...live_.common, reviewer: 'security', reason, projectsRoot: live_.projectsRoot, part }),
    kept: () => live_.lines('reviews/periodic.jsonl'),
    due: () => periodicDue({ instance: live_.root, reviewers: ['security'], kit: live_.kit }).due };
  interval(f, 2);
  const first = ticket('T-01', ['src/authz.js']), { open } = await runBatch(f, [first], edits(first.paths));
  assert.equal(f.judge('security', transcriptOf(f, f.brief('security'))).outcome, 'accepted');
  codePassed(f); assert.equal(f.resolve().errors, undefined);
  const done = f.commit(); assert.equal(done.errors, undefined, JSON.stringify(done.errors));
  assert.equal(markNotMetered({ ...f.common, reason: 'fixture', runId: open.runId }).errors, undefined);
  const shas = Array.from({ length: count }, (_, i) => byHand(f, `src/part${i + 1}.js`, big(size)));
  git(f.product, 'commit', '-q', '--allow-empty', '-m', 'no file');
  return { f, shas, excluded: [done.commits[0].sha, git(f.product, 'rev-parse', 'HEAD').trim()] };
}
const next = f => f.before(batchOf(ticket('T-99', ['src/next.js'])));
const accepted = (f, made) => { const judged = f.periodic(made.number, transcriptOf(f, made)); assert.equal(judged.outcome, 'accepted', JSON.stringify(judged)); return judged; };

test('a review over the cap is planned once and sealed, with a brief for each part that names that part only', async t => {
  const { f, shas, excluded } = await split(t), made = f.make();
  assert.equal(made.errors, undefined, JSON.stringify(made.errors));
  const [line, ...rest] = f.kept();
  assert.deepEqual(rest, [], 'one line, the plan');
  assert.deepEqual([line.outcome, line.briefAttempt, line.interval, line.intervalSource, line.authorization, line.cap], ['planned', null, 2, 'charter', 300000, 150000]);
  assert.deepEqual(line.parts.map(part => [part.number, part.counted, part.scope.map(item => [item.shas, item.changedPaths])]), shas.map((sha, i) => [i + 1, [sha], [[[sha], [`src/part${i + 1}.js`]]]]));
  assert.ok(line.parts.every(part => part.estimate > 75000 && part.estimate <= 150000 && !part.oversized), JSON.stringify(line.parts));
  assert.deepEqual(line.excluded, excluded);
  assert.deepEqual(made.parts.map(part => [part.number, part.of, basename(part.file), part.record.counted, part.record.part]), shas.map((sha, i) => [i + 1, 3, `security-${i + 1}.md`, [sha], { number: i + 1, of: 3, plan: line.digest }]));
  assert.ok(made.parts.every((part, i) => part.brief.includes(join(f.product, `src/part${i + 1}.js`)) && !part.brief.includes(shas[(i + 1) % 3]) && part.brief.includes(`part ${i + 1} of 3`)));
  assert.match(f.ledger(), /security PLANNED IN 3 PARTS/);
  assert.match(refusal(f.make()).reason, /no judged transcript.*periodic --reviewer security --part 1 /, 'each part waits for its judgment');
  assert.equal(f.kept().length, 1);
});

test('material that fits one call writes no plan', async t => {
  const { f } = await split(t, { count: 1 }), made = f.make();
  assert.ok(made.prompt && !made.parts); assert.deepEqual(f.kept(), []);
  const dispatched = transcriptOf(f, made);
  assert.match(refusal(f.periodic(1, dispatched)).reason, /is not in parts.*without --part/);
  assert.equal(f.periodic(null, dispatched).outcome, 'accepted');
  assert.ok(!('part' in f.kept()[0]));
});

test('one part accepted leaves the reviewer due: before refuses, and an abort with the interval raised discharges nothing', async t => {
  const { f } = await split(t), made = f.make(), judged = accepted(f, made.parts[0]);
  assert.match(judged.next, /security, part 2 of 3 \(briefed, not judged\): rw-batch\.mjs periodic --reviewer security --part 2 --transcript/);
  assert.equal(f.state(), 'review');
  const open = refusal(await next(f)).reason;
  assert.match(open, /security, part 3 of 3 \(briefed, not judged\).*--part 3 /); assert.doesNotMatch(open, /--part 1 /);
  assert.equal(abortBatch(f.common).errors, undefined); interval(f, 75);
  assert.deepEqual(f.due(), [{ reviewer: 'security', pending: 5, unfinished: { left: 2, of: 3 } }]);
  const refused = refusal(await next(f));
  assert.equal(refused.code, 'PERIODIC_REVIEW_DUE'); assert.match(refused.reason, /security \(its review in 3 parts is unfinished: 2 left\)/);
});

test('after an abort the plan is taken up under a new period id, only its unfinished parts are briefed, and the last one moves the count', async t => {
  const { f, shas } = await split(t), made = f.make();
  accepted(f, made.parts[1]); assert.equal(f.silent(3).outcome, 'refused');
  assert.equal(abortBatch(f.common).errors, undefined); interval(f, 75);
  const later = byHand(f, 'src/later.js', 'later\n'), again = f.make();
  assert.equal(again.errors, undefined, JSON.stringify(again.errors));
  assert.notEqual(again.parts[0].record.id, made.parts[0].record.id);
  assert.deepEqual(again.parts.map(part => [part.number, part.record.attempt, part.record.interval, part.record.counted]), [[1, 1, 2, [shas[0]]], [3, 2, 2, [shas[2]]]]);
  assert.deepEqual(again.parts.map(part => /This attempt is the last one/.test(part.brief)), [false, true], 'the refused attempt of part 3 stands');
  assert.equal(f.kept().filter(line => line.outcome === 'planned').length, 1);
  accepted(f, again.parts[1]);
  assert.equal(f.due()[0].pending, 6, 'nothing of the plan is counted yet');
  const last = accepted(f, again.parts[0]);
  assert.deepEqual([last.part.number, last.counted], [1, [shas[0]]]);
  interval(f, 1);
  assert.deepEqual(f.due(), [{ reviewer: 'security', pending: 1 }], 'the excluded commits are counted with the parts');
  assert.equal(f.state(), 'closed', 'the review is over');
  assert.deepEqual(f.make().record.counted, [later]);
});

test('attempts are counted per part: a refused attempt of one part is not one of another, and two make that part not obtained', async t => {
  const { f, shas } = await split(t), made = f.make();
  assert.deepEqual([f.periodic(2, transcriptOf(f, made.parts[1], { reads: [] })).outcome, f.silent(1).outcome], ['refused', 'refused']);
  const again = f.make();
  assert.deepEqual(again.parts.map(part => [part.number, part.record.attempt]), [[1, 4], [2, 5]], 'part 3 still waits for its judgment');
  assert.match(again.listing, /part 3 of 3: briefed before and not judged; its brief is \S+security-3\.md/);
  assert.match(again.parts[1].brief, /REVIEW_TRANSCRIPT_NO_OPEN.*This attempt is the last one/);
  const second = f.silent(2);
  assert.deepEqual([second.outcome, second.attempt, second.briefAttempt], ['not-obtained', 2, 5]);
  assert.match(f.ledger(), /security NOT OBTAINED \(part 2 of 3, attempt 5\)/);
  accepted(f, again.parts[0]);
  const last = accepted(f, made.parts[2]);
  assert.match(last.next, new RegExp(`not obtained for 1 ticket\\(s\\): commit-${shas[1].slice(0, 12)}.*report .* to the owner`));
  interval(f, 1); assert.deepEqual(f.due(), [], 'a part not obtained stops nothing');
});

test('a judgment names its part: none, an unknown one and one that is over are refused with the parts and their state', async t => {
  const { f } = await split(t), made = f.make(), dispatched = transcriptOf(f, made.parts[0]);
  const said = part => refusal(f.periodic(part, dispatched)).reason;
  for (const [part, pattern] of [[undefined, /name one with --part <k>/], [7, /has no part 7/], ['one', /has no part one/]]) {
    assert.match(said(part), pattern); assert.match(said(part), /part 1 \(briefed, not judged\), part 2 \(briefed, not judged\), part 3/);
  }
  assert.match(refusal(f.silent(undefined)).reason, /name one with --part/);
  assert.equal(f.kept().length, 1, 'nothing is recorded');
  assert.equal(f.periodic(1, dispatched).outcome, 'accepted');
  assert.match(said(1), /Part 1 .* is over \(accepted\).*part 1 \(accepted\), part 2/);
});

test('parts dispatched together are judged in any order, each from its own transcript', async t => {
  const { f } = await split(t), made = f.make(), files = made.parts.map(part => transcriptOf(f, part));
  assert.deepEqual([3, 1, 2].map(part => f.periodic(part, files[part - 1]).outcome), ['accepted', 'accepted', 'accepted']);
  assert.deepEqual(f.kept().slice(1).map(line => [line.part.number, line.briefAttempt]), [[3, 3], [1, 1], [2, 2]]);
  assert.match(refusal(f.make()).reason, /is over \(each of its 3 parts has an outcome\)/);
  interval(f, 1); assert.deepEqual(f.due(), []);
});

test('the authorization is the one the plan froze; a part grown over the cap is flagged and not planned again; a lost commit keeps its paths', async t => {
  const { f, shas } = await split(t, { count: 2, size: 100000 });
  git(f.product, 'commit', '-q', '--allow-empty', '-m', 'to be lost');
  authorize(f, 100000);
  const made = f.make();
  assert.deepEqual(made.parts.map(part => [part.number, part.oversized]), [[1, undefined], [2, undefined]]);
  assert.equal(abortBatch(f.common).errors, undefined);
  git(f.product, 'reset', '-q', '--hard', shas[0]); writeFileSync(join(f.product, 'src/part1.js'), big(200000)); authorize(f, 300000);
  const again = f.make();
  assert.deepEqual(again.parts.map(part => [part.number, part.oversized, part.record.tickets.map(item => item.changedPaths)]), [[1, true, [['src/part1.js']]], [2, undefined, [['src/part2.js']]]]);
  assert.match(again.parts[1].brief, /src\/part2\.js \(deleted since: nothing to open\)/);
  assert.equal(accepted(f, again.parts[1]).authorizedTokens, 100000);
});

test('the lifecycle entry of a part names the call by its brief, so that no two parts share one', async t => {
  const { f } = await split(t), made = f.make();
  made.parts.forEach(part => accepted(f, part));
  const { id } = made.parts[0].record, today = new Date().toISOString().slice(0, 10);
  const log = calls => writeFileSync(join(f.root, 'agents/lifecycle.md'), `Review entries required from: ${today}\n${calls.map((n, i) => `\n## [00${i}] review\n- Review: ${id} security attempt ${n}\n`).join('')}`);
  const between = () => reviewEntryReport(f.root).find(line => line.includes(id) || line.startsWith('PASS')) ?? '';
  rmSync(join(f.root, 'batches'), { recursive: true });
  log([1, 2]); assert.match(between(), new RegExp(`^WARN 1 of 3 .*${id} security attempt 3`));
  log([1, 2, 3]); assert.match(between(), /^PASS each of the 3/);
});

test('the commands print the parts and take --part', async t => {
  const { f } = await split(t);
  const run = (...argv) => spawnSync(process.execPath, [join(f.kit, 'scripts/rw-batch.mjs'), ...argv, '--instance', f.root], { encoding: 'utf8', env: { ...process.env, CLAUDE_CONFIG_DIR: f.base } });
  const printed = run('periodic-brief', '--reviewer', 'security');
  assert.equal(printed.status, 0, printed.stderr);
  assert.match(printed.stdout, /part 1 of 3: commit-[a-f0-9]{12}; about \d+ tokens/);
  assert.equal(printed.stdout.match(/^# Periodic review brief: security, period \S+, attempt \d$/gm).length, 3);
  const missing = run('periodic', '--no-answer', 'none came', '--reviewer', 'security');
  assert.equal(missing.status, 2); assert.match(missing.stderr, /name one with --part <k>/);
  const silent = run('periodic', '--no-answer', 'none came', '--reviewer', 'security', '--part', '2');
  assert.deepEqual([silent.status, JSON.parse(silent.stdout).part.number], [2, 2], silent.stderr);
  assert.equal(run('outside', '--no-answer', 'none came', '--reviewer', 'security', '--part', '2').status, 1, 'only a periodic review is made in parts');
});

test('a review of one ticket over the cap is a plan of one oversized part, due until that part has an outcome, whatever an abort or the interval says', async t => {
  const { f, shas, excluded } = await split(t, { count: 1 }); authorize(f, 100000);
  const made = f.make(); assert.equal(made.errors, undefined, JSON.stringify(made.errors));
  const [line, ...rest] = f.kept();
  assert.deepEqual([line?.outcome, line?.cap, line?.parts.map(part => [part.number, part.counted, part.oversized]), line?.excluded, rest], ['planned', 50000, [[1, shas, true]], excluded, []]);
  assert.match(made.listing, /part 1 of 1: commit-[a-f0-9]{12}; about \d+ tokens, OVERSIZED/);
  assert.match(refusal(f.periodic(null, transcriptOf(f, made.parts[0]))).reason, /name one with --part <k>/);
  assert.equal(abortBatch(f.common).errors, undefined); interval(f, 75); authorize(f, 300000);
  assert.deepEqual(f.due(), [{ reviewer: 'security', pending: 3, unfinished: { left: 1, of: 1 } }]);
  assert.equal(refusal(await next(f))?.code, 'PERIODIC_REVIEW_DUE');
  const again = f.make();
  assert.deepEqual([again.parts.length, again.parts[0].record.part.plan, f.kept().length], [1, line.digest, 1]);
  accepted(f, again.parts[0]);
  interval(f, 1); assert.deepEqual(f.due(), []); assert.equal(f.state(), 'closed');
});

test('an authorization under the fixed text of the brief alone still seals a plan, each ticket an oversized part', async t => {
  for (const count of [1, 2]) {
    const { f, shas } = await split(t, { count, size: 1000 }); authorize(f, 1);
    const made = f.make(); assert.equal(made.errors, undefined, JSON.stringify(made.errors));
    assert.deepEqual([f.kept()[0]?.cap, f.kept()[0]?.parts.map(part => [part.counted, part.oversized])], [0, shas.map(sha => [[sha], true])]);
    made.parts.forEach(part => accepted(f, part));
    interval(f, 1); assert.deepEqual(f.due(), []);
  }
});

const tokensOf = (size, made) => Math.ceil(size * 0.3 + Buffer.byteLength(made.brief) / 4);

test('the estimate is that of the brief written: a whole brief exactly at the cap is not divided, one token over it is', async t => {
  const { f } = await split(t, { count: 1 }), whole = f.make(), estimate = tokensOf(250000, whole);
  for (const [authorization, planned] of [[2 * estimate, false], [2 * estimate - 2, true]]) {
    assert.equal(abortBatch(f.common).errors, undefined); authorize(f, authorization);
    const made = f.make(); assert.equal(made.errors, undefined, JSON.stringify(made.errors));
    assert.deepEqual([Boolean(made.parts), f.kept().length], [planned, planned ? 1 : 0], `authorization ${authorization}`);
  }
});

test('the estimate of a part, in the plan and in the listing, is that of the brief written for it', async t => {
  const { f } = await split(t), made = f.make(), expected = made.parts.map(part => tokensOf(250000, part));
  assert.deepEqual(made.parts.map(part => part.estimate), expected);
  assert.deepEqual(f.kept()[0].parts.map(part => part.estimate), expected);
});

test('the transcript of another part is refused before anything is recorded, and is still judged for its own part', async t => {
  const { f } = await split(t), made = f.make(), first = transcriptOf(f, made.parts[0]);
  const reason = refusal(f.periodic(2, first))?.reason ?? 'recorded';
  assert.match(reason, /is the dispatch of part 1, .*rw-batch\.mjs periodic --part 1 --reviewer security --transcript \S+agent-\S+\.jsonl --instance <instance-root>.*Nothing was recorded/);
  assert.equal(f.kept().length, 1, 'the plan only');
  assert.match(refusal(f.silent(1)).reason, /holds a report/, 'part 1 has its answer');
  assert.equal(f.periodic(1, first).outcome, 'accepted');
  assert.deepEqual([f.silent(2)].map(line => [line.outcome, line.attempt]), [['refused', 1]], 'part 2 has both its attempts');
});

test('after a rebrief has moved the numbers of the briefs, the transcript of another part is still told by its heading or its file', async t => {
  const { f } = await split(t), made = f.make();
  assert.equal(f.silent(1).outcome, 'refused');
  const [again] = f.make().parts, byPath = transcriptOf(f, again, { prompt: `Read ${again.file} and follow it.` });
  assert.deepEqual([again.number, again.record.attempt], [1, 4]);
  for (const given of [byPath, transcriptOf(f, again)]) assert.match(refusal(f.periodic(2, given))?.reason ?? 'recorded', /is the dispatch of part 1, .*periodic --part 1 /);
  const third = transcriptOf(f, made.parts[2]);
  writeFileSync(join(f.product, 'src/part3.js'), 'changed since\n');
  assert.deepEqual(f.make().parts.map(part => [part.number, part.record.attempt]), [[3, 5]]);
  assert.match(refusal(f.periodic(2, third))?.reason ?? 'recorded', /is the dispatch of part 3, under its brief 3.*brief 5/, 'a brief made again since');
  assert.equal(f.kept().length, 2, 'the plan and the attempt without an answer');
});

test('a review ledger that is there and cannot be read is not an empty one: before and the periodic commands refuse and name it', async t => {
  const { f } = await split(t), made = f.make(), dispatched = transcriptOf(f, made.parts[1]);
  accepted(f, made.parts[0]); assert.equal(abortBatch(f.common).errors, undefined); interval(f, 75);
  for (const file of ['reviews/periodic.jsonl', 'reviews/outside.jsonl']) {
    const path = join(f.root, file), aside = `${path}.aside`, there = file.includes('periodic');
    if (there) renameSync(path, aside);
    mkdirSync(path);
    for (const refused of [await next(f), ...(there ? [f.make(), f.periodic(2, dispatched)] : [])]) assert.ok(refusal(refused)?.reason.includes(`${file} cannot be read (EISDIR) though it is there`), JSON.stringify(refused.errors ?? refused));
    rmSync(path, { recursive: true }); if (there) renameSync(aside, path);
  }
  assert.equal(refusal(await next(f)).code, 'PERIODIC_REVIEW_DUE', 'read again, the plan is unfinished');
});

test('an unreadable scan ledger refuses the scan and holds no batch; a ledger that is absent is an empty one', async t => {
  const { f } = await split(t); interval(f, 75);
  mkdirSync(join(f.root, 'reviews/scan.jsonl'), { recursive: true });
  assert.match(refusal(scanBrief(f.common)).reason, /reviews\/scan\.jsonl cannot be read \(EISDIR\) though it is there/);
  rmSync(join(f.root, 'reviews/periodic.jsonl'), { force: true });
  assert.deepEqual(f.due(), []);
  const opened = await next(f); assert.equal(opened.errors, undefined, JSON.stringify(opened.errors));
});

test('a smoke batch runs beside a review in parts, which refuses its commands meanwhile and has its boundary back', async t => {
  const { f } = await split(t), made = f.make(), boundary = '.claude/rw-write-boundary.json';
  accepted(f, made.parts[0]);
  const held = f.read(boundary), second = transcriptOf(f, made.parts[1]), kept = f.kept(), note = 'docs/kit-smoke/note-20261202t100001.md';
  const { open } = await runBatch(f, [ticket('SMOKE-1', [note])], edits([note]));
  assert.equal(JSON.parse(f.read(boundary)).suspended.runId, made.parts[0].record.id);
  for (const refused of [f.make(), f.periodic(2, second), f.silent(3)]) assert.ok(refusal(refused).reason.startsWith(`A batch is open, the smoke ${open.runId};`), refusal(refused).reason);
  codePassed(f); assert.equal(f.resolve().errors, undefined);
  assert.equal(f.read(boundary), held);
  assert.equal(f.commit().errors, undefined);
  assert.deepEqual([f.kept(), f.due()], [kept, [{ reviewer: 'security', pending: 5, unfinished: { left: 2, of: 3 } }]]);
  assert.equal(f.periodic(2, second).outcome, 'accepted'); accepted(f, made.parts[2]);
  assert.deepEqual(f.due(), []);
});

test('a delivery abandoned during a plan leaves the plan as it was sealed, and its reviewer due until each part has an outcome', async t => {
  const { f } = await split(t, { count: 1 }); interval(f, 75);
  const { open } = await runBatch(f, [ticket('T-02', ['src/list/view.js'])], { 'src/list/view.js': big(250000) });
  codePassed(f); assert.equal(f.resolve().errors, undefined); const done = f.commit(); assert.equal(done.errors, undefined, JSON.stringify(done.errors));
  assert.equal(markNotMetered({ ...f.common, reason: 'fixture', runId: open.runId }).errors, undefined);
  interval(f, 4); const made = f.make(), part = made.parts.find(entry => entry.record.tickets[0].id === 'T-02');
  assert.equal(made.parts.length, 2); accepted(f, made.parts.find(entry => entry !== part));
  assert.equal(abortBatch(f.common).errors, undefined);
  assert.equal(recordDelivery({ ...f.common, runId: open.runId, state: 'abandoned', note: 'scratch branch deleted' }).errors, undefined);
  assert.deepEqual(f.due(), [{ reviewer: 'security', pending: 3, unfinished: { left: 1, of: 2 } }], 'under the interval, and due');
  const again = f.make();
  assert.deepEqual(again.parts.map(entry => [entry.number, entry.record.counted]), [[part.number, [done.commits[0].sha]]]);
  accepted(f, again.parts[0]);
  interval(f, 1); assert.deepEqual(f.due(), []);
});

test('a whole brief waiting at the upgrade is judged as it was made, though its material is now over the cap; refused, it is made again in parts', async t => {
  for (const outcome of ['accepted', 'refused']) {
    const { f, shas } = await split(t, { count: 2, size: 200000 }), made = f.make();
    assert.ok(made.prompt && !made.parts); authorize(f, 200000);
    assert.match(refusal(f.make()).reason, /brief 1 has no judged transcript/);
    const judged = f.periodic(null, transcriptOf(f, made, outcome === 'refused' ? { reads: [] } : {}));
    assert.deepEqual([judged.outcome, judged.part, f.kept().length], [outcome, undefined, 1], JSON.stringify(judged));
    if (outcome === 'accepted') { interval(f, 1); assert.deepEqual(f.due(), []); continue; }
    assert.deepEqual(f.make().parts.map(part => [part.number, part.record.attempt, part.record.counted]), shas.map((sha, i) => [i + 1, i + 2, [sha]]));
    assert.deepEqual([f.silent(1)].map(line => [line.outcome, line.attempt]), [['refused', 1]]);
  }
});
