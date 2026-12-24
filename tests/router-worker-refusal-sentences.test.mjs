// A refusal of a batch command says what is missing and what to run next, so that the PM spends no turn finding out.
import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { markNotMetered, settleBatch } from '../src/router-worker/batch-settle.mjs';
import { recordDelivery } from '../src/router-worker/batch-deliver.mjs';
import { abortBatch } from '../src/router-worker/batch-abort.mjs';
import { afterBatch } from '../src/router-worker/batch-close.mjs';
import { outsideBrief, judgeOutside, recordOutsideNoAnswer } from '../src/router-worker/review-periodic.mjs';
import { git, beforeBatch } from './fixtures/router-worker/standing-team.mjs';
import { refusal, ticket, batchOf, live, runBatch, engineRun, edits, transcriptOf, codePassed, codeReviewed } from './fixtures/router-worker/review.mjs';

const ONE = [ticket('US-01', ['src/list/a.js'])];
const reasons = result => (result.errors ?? []).map(error => error.reason);
const outsideOf = (command, reviewer) => `rw-batch.mjs ${command} --reviewer ${reviewer}${command === 'outside' ? ' --transcript <agent-*.jsonl>' : ''} --instance <instance-root>`;

test('before, held by an outside review, names each reviewer with no outcome and the command each one waits for', async t => {
  const f = live(t), { open } = await runBatch(f, ONE, edits(['src/list/a.js']));
  codeReviewed(f); assert.equal(f.commit().errors, undefined);
  assert.equal(markNotMetered({ ...f.common, reason: 'fixture', runId: open.runId }).errors, undefined);
  mkdirSync(join(f.product, 'migrations'), { recursive: true }); writeFileSync(join(f.product, 'migrations/hand.sql'), 'select 1;\n');
  git(f.product, 'add', '--', 'migrations/hand.sql'); git(f.product, 'commit', '-q', '-m', 'add a migration by hand');
  const next = () => f.before(batchOf(ticket('US-99', ['src/next.js']))), brief = reviewer => outsideBrief({ ...f.common, reviewer });
  const accept = (reviewer, made) => assert.equal(judgeOutside({ ...f.common, reviewer, transcript: transcriptOf(f, made), projectsRoot: f.projectsRoot }).outcome, 'accepted');

  const security = brief('security'), held = refusal(await next());
  assert.equal(held.code, 'BATCH_REFUSED'); assert.match(held.reason, /^An outside review \(outside-\S+\) is not over: no batch opens until each reviewer has an outcome\./);
  assert.ok(held.reason.includes(`Still to review: security (briefed, not judged): ${outsideOf('outside', 'security')}; architect (no brief waiting): ${outsideOf('outside-brief', 'architect')}; code (no brief waiting): ${outsideOf('outside-brief', 'code')}`), held.reason);
  assert.match(held.reason, /a brief command that finds nothing to review records that as the outcome/);

  accept('security', security);
  const architect = brief('architect'); assert.equal(architect.errors, undefined);
  assert.equal(recordOutsideNoAnswer({ ...f.common, reviewer: 'architect', reason: 'no report', projectsRoot: f.projectsRoot }).outcome, 'refused');
  const later = refusal(await next());
  assert.equal(later.code, 'BATCH_REFUSED'); assert.doesNotMatch(later.reason, /--reviewer security/, 'a reviewer with an outcome is not named');
  assert.ok(later.reason.includes(`architect (no brief waiting): ${outsideOf('outside-brief', 'architect')}`), 'a failed attempt is briefed again');

  const lines = f.read('reviews/outside.jsonl'); writeFileSync(join(f.root, 'reviews/outside.jsonl'), `${lines}{"id"`);
  const damaged = refusal(await next()); assert.equal(damaged.code, 'BATCH_REFUSED'); assert.match(damaged.reason, /^An outside review \(outside-\S+\) is not over/, 'a damaged record changes no refusal');
  writeFileSync(join(f.root, 'reviews/outside.jsonl'), lines);
  accept('architect', brief('architect')); accept('code', brief('code'));
  assert.equal((await next()).errors, undefined, 'with every outcome the batch opens, as before');
});

test('settle --run of a batch still open in the team names the step that archives it', async t => {
  const f = live(t), { open, result } = await engineRun(f, ONE, edits(['src/list/a.js'])), runId = open.runId;
  const settle = id => refusal(settleBatch({ ...f.common, meter: {}, rules: {}, runId: id }));
  const unclosed = settle(runId);
  assert.equal(unclosed.code, 'BATCH_REFUSED'); assert.match(unclosed.reason, /^No archived batch of that id: it is still open in this team\. .*rw-batch\.mjs after RESULT\.json --instance <instance-root>/);
  assert.equal(afterBatch({ ...f.common, result }).errors, undefined);
  assert.match(settle(runId).reason, /still open in this team\. .*rw-batch\.mjs resolve --instance <instance-root>/);
  codeReviewed(f);
  const resolved = settle(runId).reason;
  assert.match(resolved, /still open in this team\. .*rw-batch\.mjs commit --instance <instance-root>/); assert.doesNotMatch(resolved, /abort/);
  const cli = spawnSync(process.execPath, [join(f.kit, 'scripts/rw-batch.mjs'), 'settle', '--not-metered', 'no meter', '--instance', f.root, '--run', runId], { encoding: 'utf8' });
  assert.equal(cli.status, 2); assert.match(cli.stdout + cli.stderr, /still open in this team/);
  for (const unknown of ['rw-none', runId.toLowerCase(), '../x']) assert.equal(settle(unknown).reason, 'No archived batch of that id');
  assert.equal(f.commit().errors, undefined);
  assert.doesNotMatch(settle(runId).reason, /No archived batch/, 'once archived it is found');
});

test('settle --run of an open batch whose every commit is held names abort', async t => {
  const f = live(t), { open, result } = await engineRun(f, ONE, edits(['src/list/a.js']));
  const failing = ({ commands }) => commands.map(command => ({ command, exit: 1, timedOut: false, outputDigest: 'sha256:run', tail: '' }));
  assert.equal(afterBatch({ ...f.common, result, run: failing }).holdAll, true);
  const reason = refusal(settleBatch({ ...f.common, meter: {}, rules: {}, runId: open.runId })).reason;
  assert.match(reason, /still open in this team\. Every commit of it is held.*rw-batch\.mjs abort --instance <instance-root>/); assert.doesNotMatch(reason, /rw-batch\.mjs commit/);
  assert.equal(abortBatch(f.common).errors, undefined);
});

test('a text of a ticket over its limit is refused with the length it has', async t => {
  const f = live(t), long = n => 'x'.repeat(n);
  const said = reasons(await f.before(batchOf(
    ticket('T-01', ['src/a.js'], { replan: { cause: long(201), feasible: 'fine', change: long(340) }, commitMessage: long(205) }),
    ticket('T-02', ['src/b.js'], { title: long(230), acceptance: ['short', long(4100)], setupCommands: [long(301)] }),
    ticket(`T-${long(50)}`, ['src/d.js']),
    ticket('T-03', [`src/${long(600)}.js`]))));
  for (const ending of [/T-01: replan .*at most 200 characters.*\(cause: 201 given, change: 340 given\)$/, /T-01: commitMessage .*at most 200 characters.*\(205 given\)$/, /T-02: title .*at most 120 characters.*\(230 given\)$/,
    /T-02: acceptance .*at most 4000 characters.*\(item 2: 4100 given\)$/, /T-02: setupCommands .*at most 300 characters.*\(command 1: 301 given\)$/, /T-03: paths .*at most 512 characters.*\(path 1: 607 given\)$/, /^Ticket 3: the id must be 1 to 40 letters.*\(52 given\)$/])
    assert.ok(said.some(reason => ending.test(reason)), `${ending} in ${JSON.stringify(said).slice(0, 3000)}`);
  const other = reasons(await f.before(batchOf(ticket('T-01', ['src/a.js'], { replan: { cause: 'two\nlines', feasible: 'fine', change: 'a change' } }))));
  assert.match(other[0], /with no space at either end$/, 'a text refused for another reason is given no length');
});

test('a reason or a note over 200 characters is refused with the length it has', async t => {
  const f = live(t), long = 'x'.repeat(260), { open } = await runBatch(f, ONE, edits(['src/list/a.js']));
  assert.match(refusal(f.commit(long)).reason, /^commit --not-verified takes a reason: one line, at most 200 characters \(260 given\)/);
  assert.match(refusal(markNotMetered({ ...f.common, reason: long })).reason, /at most 200 characters \(260 given\)$/);
  codePassed(f); assert.equal(f.resolve().errors, undefined); assert.equal(f.commit().errors, undefined);
  const deliver = extra => refusal(recordDelivery({ ...f.common, runId: open.runId, state: 'pushed', ...extra })).reason;
  assert.match(deliver({ ref: long }), /^--ref .*200 characters \(260 given\)$/); assert.match(deliver({ note: long }), /^--note .*200 characters \(260 given\)$/);
});

test('a failed command that names a file only a ticket of the batch creates is refused as before, and the refusal says so', async t => {
  const f = live(t, { commands: ['cat src/list/new.test.js', 'echo verified-by-kit'] });
  const before = paths => beforeBatch({ ...f.common, batch: { ...batchOf(ticket('US-01', ['src/other.js']), ticket('US-02', paths)), verificationCommands: f.commands } });
  for (const paths of [['src/list/new.test.js'], ['src/list/**', 'src/list.js']]) {
    const refused = refusal(await before(paths));
    assert.equal(refused?.code, 'BASE_TREE_NOT_VERIFIED', JSON.stringify(refused)); assert.equal(f.state(), 'closed');
    assert.match(refused.reason, /cat src\/list\/new\.test\.js exited with 1 on the base tree/);
    assert.match(refused.reason, /names src\/list\/new\.test\.js, which is in the paths of ticket US-02 and does not exist on the base tree/);
    assert.match(refused.reason, /have the owner confirm a command that passes on the base tree, or commit the file outside the batch first.*rw-batch\.mjs outside-brief/);
  }
  assert.doesNotMatch(refusal(await before(['src/unrelated.js'])).reason, /in the paths of ticket/, 'a path no ticket holds is not explained');
  mkdirSync(join(f.product, 'src/list'), { recursive: true }); writeFileSync(join(f.product, 'src/list/new.test.js'), 'ok\n');
  git(f.product, 'add', '--', 'src/list/new.test.js'); git(f.product, 'commit', '-q', '-m', 'add the test first');
  assert.equal((await before(['src/list/new.test.js'])).errors, undefined, 'committed first, the command passes and the batch opens');
});

test('a failed command that names a file of a ticket which exists on the base tree gets no such sentence', async t => {
  const f = live(t, { commands: ['grep -q absent-word src/app.js'] });
  mkdirSync(join(f.product, 'src'), { recursive: true }); writeFileSync(join(f.product, 'src/app.js'), 'present\n');
  git(f.product, 'add', '--', 'src/app.js'); git(f.product, 'commit', '-q', '-m', 'the file');
  const refused = refusal(await beforeBatch({ ...f.common, batch: { ...batchOf(ticket('US-01', ['src/app.js'])), verificationCommands: f.commands } }));
  assert.equal(refused?.code, 'BASE_TREE_NOT_VERIFIED'); assert.doesNotMatch(refused.reason, /in the paths of ticket/);
});
