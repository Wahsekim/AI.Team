// A refusal of a batch command says what is missing and what to run next, so that the PM spends no turn finding out.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdirSync, rmSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { markNotMetered, settleBatch } from '../src/router-worker/batch-settle.mjs';
import { recordDelivery } from '../src/router-worker/batch-deliver.mjs';
import { abortBatch } from '../src/router-worker/batch-abort.mjs';
import { afterBatch } from '../src/router-worker/batch-close.mjs';
import { outsideBrief, judgeOutside, recordOutsideNoAnswer, planOutsideBaseline } from '../src/router-worker/review-periodic.mjs';
import { git, beforeBatch } from './fixtures/router-worker/standing-team.mjs';
import { refusal, ticket, batchOf, live, runBatch, engineRun, edits, transcriptOf, codePassed, codeReviewed } from './fixtures/router-worker/review.mjs';

const ONE = [ticket('US-01', ['src/list/a.js'])];
const reasons = result => (result.errors ?? []).map(error => error.reason);
const byHand = (f, path, text = 'ok\n') => { mkdirSync(join(f.product, path, '..'), { recursive: true }); writeFileSync(join(f.product, path), text); git(f.product, 'add', '--', path); git(f.product, 'commit', '-q', '-m', `add ${path} by hand`); return git(f.product, 'rev-parse', 'HEAD').trim(); };
const outsideOf = (command, reviewer, sha) => `rw-batch.mjs ${command} --reviewer ${reviewer}${command === 'outside' ? ' --transcript <agent-*.jsonl>' : ''}${sha ? ` --commit ${sha}` : ''} --instance <instance-root>`;
const heldBy = async f => { const held = refusal(await f.before(batchOf(ticket('US-99', ['src/next.js'])))); assert.equal(held.code, 'BATCH_REFUSED'); return held.reason; };
const archivedOne = async f => { const { open } = await runBatch(f, ONE, edits(['src/list/a.js'])); codeReviewed(f); assert.equal(f.commit().errors, undefined); assert.equal(markNotMetered({ ...f.common, reason: 'fixture', runId: open.runId }).errors, undefined); };
// Runs the brief command the refusal lists for this reviewer, word for word.
const runListed = (f, reason, reviewer) => {
  const words = new RegExp(`${reviewer} \\(no brief waiting\\): rw-batch\\.mjs (outside-brief .*?--instance) <instance-root>`).exec(reason)[1].split(' ');
  const run = spawnSync(process.execPath, [join(f.kit, 'scripts/rw-batch.mjs'), ...words, f.root], { encoding: 'utf8' }); assert.equal(run.status, 0, run.stdout + run.stderr);
  const brief = /Your brief is the file (\S+\.md)/.exec(run.stdout)?.[1];
  return brief ? { brief } : { outcome: JSON.parse(f.read('reviews/outside.jsonl').trim().split('\n').at(-1)).outcome };
};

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
  assert.match(refusal(await next()).reason, /architect \(briefed, not judged\)/, 'the verdict of another reviewer judges no brief of this one');
  assert.equal(recordOutsideNoAnswer({ ...f.common, reviewer: 'architect', reason: 'no report', projectsRoot: f.projectsRoot }).outcome, 'refused');
  const later = refusal(await next());
  assert.equal(later.code, 'BATCH_REFUSED'); assert.doesNotMatch(later.reason, /--reviewer security/, 'a reviewer with an outcome is not named');
  assert.ok(later.reason.includes(`architect (no brief waiting): ${outsideOf('outside-brief', 'architect')}`), 'a failed attempt is briefed again');

  const lines = f.read('reviews/outside.jsonl'); writeFileSync(join(f.root, 'reviews/outside.jsonl'), `${lines}{"id"`);
  const damaged = refusal(await next()); assert.equal(damaged.code, 'BATCH_REFUSED'); assert.match(damaged.reason, /^An outside review \(outside-\S+\) is not over/, 'a damaged record changes no refusal');
  writeFileSync(join(f.root, 'reviews/outside.jsonl'), lines);
  accept('architect', brief('architect')); accept('code', brief('code'));
  byHand(f, 'migrations/second.sql');
  const second = brief('security');
  assert.match(refusal(await next()).reason, /security \(briefed, not judged\)/, 'the verdict of an earlier review judges no brief of this one');
  accept('security', second); accept('architect', brief('architect')); accept('code', brief('code'));
  assert.equal((await next()).errors, undefined, 'with every outcome the batch opens, as before');
});

test('before, held by an outside review of a commit only --commit finds, lists each brief command with that --commit', async t => {
  const f = live(t), sha = byHand(f, 'src/early.js'), common = { ...f.common, projectsRoot: f.projectsRoot };
  const code = outsideBrief({ ...common, reviewer: 'code', commits: [sha.slice(0, 10)] }); assert.equal(code.errors, undefined);
  const held = await heldBy(f);
  assert.ok(held.includes(`Still to review: security (no brief waiting): ${outsideOf('outside-brief', 'security', sha)}; architect (no brief waiting): ${outsideOf('outside-brief', 'architect', sha)}; code (briefed, not judged): ${outsideOf('outside', 'code')}`), held);
  assert.doesNotMatch(held, /finds nothing to review/);
  assert.match(readFileSync(runListed(f, held, 'architect').brief, 'utf8'), new RegExp(sha.slice(0, 12)));
  assert.equal(recordOutsideNoAnswer({ ...common, reviewer: 'code', reason: 'no report' }).outcome, 'refused');
  assert.match(readFileSync(runListed(f, await heldBy(f), 'code').brief, 'utf8'), new RegExp(sha.slice(0, 12)), 'after a failed attempt too');
});

test('a commit older than every reviewer is listed with --commit when the review was started with it', async t => {
  const f = live(t); await archivedOne(f);
  const sha = byHand(f, 'migrations/old.sql');
  for (const reviewer of ['security', 'architect', 'code']) planOutsideBaseline({ instance: f.root, product: f.product, reviewer }).write();
  const security = outsideBrief({ ...f.common, reviewer: 'security', commits: [sha] }); assert.equal(security.errors, undefined);
  assert.equal(judgeOutside({ ...f.common, reviewer: 'security', transcript: transcriptOf(f, security), projectsRoot: f.projectsRoot }).outcome, 'accepted');
  const made = runListed(f, await heldBy(f), 'architect'); assert.ok(made.brief, `no brief: ${made.outcome} was recorded`);
  assert.match(readFileSync(made.brief, 'utf8'), new RegExp(sha.slice(0, 12)));
});

test('an outside review of commits the kit found lists the plain command, which records that a reviewer has nothing to review', async t => {
  const f = live(t); await archivedOne(f); byHand(f, 'src/later.js');
  assert.equal(outsideBrief({ ...f.common, reviewer: 'architect' }).outcome, 'not-triggered');
  assert.equal(outsideBrief({ ...f.common, reviewer: 'code' }).errors, undefined);
  const held = await heldBy(f);
  assert.ok(held.includes(`architect (no brief waiting): ${outsideOf('outside-brief', 'architect')}`), held);
  assert.match(held, /A reviewer with no brief waiting is briefed first; a brief command that finds nothing to review records that as the outcome$/); assert.doesNotMatch(held, /--commit/);
  assert.equal(runListed(f, held, 'architect').outcome, 'nothing-to-review');
});

test('when no record tells what an open outside review reads, the refusal gives both forms and when each applies', async t => {
  const f = live(t), sha = byHand(f, 'src/early.js');
  assert.equal(outsideBrief({ ...f.common, reviewer: 'code', commits: [sha] }).errors, undefined);
  rmSync(join(f.root, 'rw-outside-review-code.json'));
  const held = await heldBy(f);
  assert.ok(held.includes(`architect (no brief waiting): ${outsideOf('outside-brief', 'architect')}, or ${outsideOf('outside-brief', 'architect', '<sha>')}`), held);
  assert.match(held, /records do not tell whether this review was started with --commit.*if it was, each reviewer needs the same --commit/); assert.doesNotMatch(held, /finds nothing to review/);
});

test('settle --run of a batch still open in the team names the step that archives it', async t => {
  const f = live(t), { open, result } = await engineRun(f, ONE, edits(['src/list/a.js'])), runId = open.runId;
  const settle = id => refusal(settleBatch({ ...f.common, meter: {}, rules: {}, runId: id }));
  const unclosed = settle(runId);
  assert.equal(unclosed.code, 'BATCH_REFUSED'); assert.match(unclosed.reason, /^No archived batch of that id: it is still open in this team\. .*rw-batch\.mjs after RESULT\.json --instance <instance-root>/);
  assert.equal(afterBatch({ ...f.common, result }).errors, undefined);
  const unjudged = settle(runId).reason;
  assert.match(unjudged, /still open in this team\. .*code has no verdict.*rw-batch\.mjs review-brief --reviewer <reviewer>.*rw-batch\.mjs review --reviewer <reviewer>.*rw-batch\.mjs resolve --instance <instance-root>/);
  assert.ok(unjudged.includes(refusal(f.resolve()).reason), 'the words of the refusal resolve would give');
  codePassed(f);
  const judged = settle(runId).reason;
  assert.match(judged, /still open in this team\. .*rw-batch\.mjs resolve --instance <instance-root>/); assert.doesNotMatch(judged, /review-brief/);
  assert.equal(f.resolve().errors, undefined);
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
  const file = join(f.root, 'rw-batch-after.json'); writeFileSync(file, JSON.stringify({ ...JSON.parse(f.read('rw-batch-after.json')), closedAt: 'edited' }));
  assert.doesNotMatch(refusal(settleBatch({ ...f.common, meter: {}, rules: {}, runId: open.runId })).reason, /is held/, 'a changed record is not believed');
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

test('a text at its limit is accepted, and gets no length beside one over it', async t => {
  const f = live(t), long = n => 'x'.repeat(n), at = { title: long(120), commitMessage: long(200), acceptance: [long(4000)] };
  const beside = reasons(await f.before(batchOf(ticket('T-01', ['src/a.js'], { ...at, replan: { cause: long(200), feasible: 'fine', change: long(201) } }))));
  assert.equal(beside.length, 1, JSON.stringify(beside).slice(0, 2000)); assert.match(beside[0], /\(change: 201 given\)$/); assert.doesNotMatch(beside[0], /cause: 200/);
  assert.equal((await f.before(batchOf(ticket('T-01', ['src/a.js'], at)))).errors, undefined);
});

test('of more than five texts over the limit the refusal names five and says there are more', async t => {
  const f = live(t), items = n => Array.from({ length: n }, (_, i) => `${i}${'x'.repeat(4000)}`), said = async n => reasons(await f.before(batchOf(ticket('T-01', ['src/a.js'], { acceptance: items(n) }))))[0];
  assert.match(await said(5), /item 5: 4001 given\)$/); assert.match(await said(7), /\(item 1: 4001 given, .*item 5: 4001 given; \.\.\.\)$/);
});

test('an acceptance that is no list is refused with what it must be', async t => {
  const said = reasons(await live(t).before(batchOf(ticket('T-01', ['src/a.js'], { acceptance: 'it works' }))));
  assert.equal(said.length, 1); assert.match(said[0], /^Ticket T-01: acceptance must list 1 to .*no control character$/);
});

test('a run id, a file to read first and a moved or deleted path over their limits are refused with the length they have', async t => {
  const f = live(t), path = `src/${'x'.repeat(600)}.js`, said = async (extra, fields = {}) => reasons(await f.before({ ...batchOf(ticket('T-01', ['src/**'], { expectedPaths: ['src/a.js'], ...extra })), ...fields })).join('\n');
  assert.match(await said({}, { runId: 'r'.repeat(65) }), /at most 64 characters \(65 given\)/); assert.doesNotMatch(await said({}, { runId: 'run one' }), /given\)/);
  assert.match(await said({ readFirst: ['src/a.js', path] }), /readFirst must list .*at most 512 characters.*\(file 2: 607 given\)$/m);
  for (const extra of [{ moves: [{ from: 'src/a.js', to: path }] }, { deletes: [path] }]) assert.match(await said(extra), /is not one plain file path .*at most 512 characters.* \(607 given\)$/m);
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
    assert.match(refused.reason, /names the path src\/list\/new\.test\.js, which is in the paths of ticket US-02 and does not exist in the product's work tree/);
    assert.match(refused.reason, /have the owner confirm a command that passes on the base tree, or commit what it names outside the batch first.*rw-batch\.mjs outside-brief --reviewer <reviewer> --commit <sha> --instance <instance-root>/);
  }
  assert.doesNotMatch(refusal(await before(['src/unrelated.js'])).reason, /in the paths of ticket/, 'a path no ticket holds is not explained');
  byHand(f, 'src/list/new.test.js');
  assert.equal((await before(['src/list/new.test.js'])).errors, undefined, 'committed first, the command passes and the batch opens');
});

// The base check of a batch whose one ticket may write under src/, with the real command runner.
const baseOf = async (t, command, prepare = () => {}) => {
  const f = live(t, { commands: [command] }); prepare(f);
  const refused = refusal(await beforeBatch({ ...f.common, batch: { ...batchOf(ticket('US-01', ['src/**'], { expectedPaths: ['src/a.js'] })), verificationCommands: f.commands } }));
  assert.equal(refused?.code, 'BASE_TREE_NOT_VERIFIED', JSON.stringify(refused)); assert.ok(refused.reason.includes(`The verification command ${command} exited with `), refused.reason);
  return refused.reason;
};

test('a path the kit cannot look up changes no refusal of the base tree', async t => {
  const long = `src/${'a'.repeat(262)}.js`;
  for (const [command, prepare, output] of [['cat src/tool/new.js', f => byHand(f, 'src/tool'), 'Not a directory'], [`cat ${long}`, undefined, 'File name too long'],
    ['cat src/loop/new.js', f => { mkdirSync(join(f.product, 'src'), { recursive: true }); symlinkSync('loop', join(f.product, 'src/loop')); git(f.product, 'add', '--', 'src/loop'); git(f.product, 'commit', '-q', '-m', 'a link to itself'); }, 'symbolic links']]) {
    const reason = await baseOf(t, command, prepare);
    assert.match(reason, new RegExp(`Its output ends with: .*${output}`));
    assert.equal(/in the paths of ticket US-01/.test(reason), command.includes('src/tool/'), 'only a path under a file is known not to exist');
  }
});

test('a quoted path is recognised, and of more than five the refusal names five and says there are more', async t => {
  assert.match(await baseOf(t, "cat 'src/new.js'"), /names the path src\/new\.js, which/);
  const many = await baseOf(t, 'cat src/1.js src/2.js src/3.js src/4.js src/5.js src/6.js');
  assert.match(many, /src\/5\.js, which is in the paths of ticket US-01 and does not exist in the product's work tree; \.\.\.\. For/); assert.doesNotMatch(many, /src\/6\.js, which/);
});

test('the outside review the refusal names can be made for a commit by hand before the first batch and after it', async t => {
  const f = live(t, { commands: ['cat src/new.js'] });
  const reason = refusal(await beforeBatch({ ...f.common, batch: { ...batchOf(ticket('US-01', ['src/new.js'])), verificationCommands: f.commands } })).reason;
  const follow = sha => { const words = /\(rw-batch\.mjs (outside-brief [^)]*)\)/.exec(reason)[1].split(' ').map(word => ({ '<reviewer>': 'code', '<sha>': sha, '<instance-root>': f.root })[word] ?? word);
    const run = spawnSync(process.execPath, [join(f.kit, 'scripts/rw-batch.mjs'), ...words], { encoding: 'utf8' }); assert.equal(run.status, 0, run.stdout + run.stderr); return readFileSync(/Your brief is the file (\S+\.md)/.exec(run.stdout)[1], 'utf8'); };
  const first = byHand(f, 'src/new.js'); assert.match(follow(first), new RegExp(first.slice(0, 12)), 'no batch is archived');
  assert.equal(abortBatch(f.common).errors, undefined);
  const { open } = await runBatch(f, ONE, edits(['src/list/a.js'])); codeReviewed(f); assert.equal(f.commit().errors, undefined);
  assert.equal(markNotMetered({ ...f.common, reason: 'fixture', runId: open.runId }).errors, undefined);
  const later = byHand(f, 'src/later.js'); assert.match(follow(later), new RegExp(later.slice(0, 12)), 'a batch is archived');
});

test('a failed command that names a file of a ticket which exists on the base tree gets no such sentence', async t => {
  const f = live(t, { commands: ['grep -q absent-word src/app.js'] });
  mkdirSync(join(f.product, 'src'), { recursive: true }); writeFileSync(join(f.product, 'src/app.js'), 'present\n');
  git(f.product, 'add', '--', 'src/app.js'); git(f.product, 'commit', '-q', '-m', 'the file');
  const refused = refusal(await beforeBatch({ ...f.common, batch: { ...batchOf(ticket('US-01', ['src/app.js'])), verificationCommands: f.commands } }));
  assert.equal(refused?.code, 'BASE_TREE_NOT_VERIFIED'); assert.doesNotMatch(refused.reason, /in the paths of ticket/);
});
