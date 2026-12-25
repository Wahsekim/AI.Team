// Where `rw-batch.mjs finish` stops and what it says there: nothing later runs, and the way on it prints works.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { git } from './fixtures/router-worker/standing-team.mjs';
import { ticket, edits } from './fixtures/router-worker/review.mjs';
import { PAYMENTS, GATE, json, cli, close, returned, engineMetered, answered, running, finish, pastIn, pastsIn, said, bounded, ready, linesIn, pasted, HIGH, AMBER } from './fixtures/router-worker/chain.mjs';

const BATCH = 'kit/scripts/rw-batch.mjs', RESOLUTION = 'rw-batch-resolution.json';
const has = (f, file) => existsSync(join(f.root, file));

test('a HIGH finding stops before resolve, and an objection is still accepted afterwards', async t => {
  const { f, runId } = await ready(t), run = finish(f, runId, '--review', `code=${answered(f, HIGH('T-2'))}`), objection = join(f.base, 'OBJECTION.json');
  assert.equal(run.status, 2, said(run)); assert.match(run.stdout, /STOPPED at review-code \(high-finding\)/); assert.match(run.stdout, /C-T-2-1 HIGH \S+ src\/list\/b\.js:3 "the token leaks with the source"/);
  assert.equal(has(f, RESOLUTION), false);
  const [entry] = json(f, 'rw-batch-reviews.json').entries; assert.equal(entry.provisional, true);
  writeFileSync(objection, JSON.stringify({ contested: [{ id: entry.tickets[1].findings[0].id, reason: 'The value is a placeholder.', evidence: [{ path: 'src/list/b.js', lines: [1, 1] }] }] }));
  const [contest] = linesIn(run, '--object'), objected = pasted(f, contest.replace('OBJECTION.json', objection));
  assert.equal(objected.status, 0, objected.stderr);
  const second = finish(f, runId, ...pastsIn(run)); assert.deepEqual([second.status, second.stdout], [2, ''], 'the stop it passed is another one now');
  const waits = finish(f, runId); assert.equal(waits.status, 2); assert.match(waits.stdout, /\(objected\)[\s\S]*second answer/); assert.equal(pastIn(waits), undefined);
  const [answer] = linesIn(waits, '--transcript'), wrong = pasted(f, answer.replace(/"<.*>"/, 'no-such-file.jsonl')); assert.equal(wrong.status, 2, said(wrong)); assert.match(wrong.stderr, /"errors"/);
  assert.equal(has(f, RESOLUTION), false);
});

test('every review named is judged before the chain stops, and one line passes the stops of all of them', async t => {
  const { f, runId } = await ready(t, { tickets: PAYMENTS, commands: ['test -e src/list/b.js'] });
  const none = finish(f, runId); assert.equal(none.status, 2); assert.match(none.stdout, /review-security \(no-verdict\), review-code \(no-verdict\)[\s\S]*--no-answer/); assert.match(none.stdout, /--review 'security=<agent id>' --review 'code=<agent id>'/);
  const run = finish(f, runId, '--review', `code=${answered(f, HIGH('T-2'))}`, '--review', `security=${answered(f, AMBER, { reviewer: 'security' })}`);
  assert.equal(run.status, 2, said(run)); assert.match(run.stdout, /review-security \(amber\), review-code \(high-finding\)/); assert.match(run.stdout, /T-1 AMBER "a name is unclear"/); bounded(run);
  assert.equal(pastsIn(run).length, 4); assert.equal(has(f, RESOLUTION), false);
  const one = finish(f, runId, ...pastsIn(run).slice(0, 2)); assert.equal(one.status, 2); assert.match(one.stdout, /STOPPED at review-code/); assert.match(one.stdout, /review-security +done earlier.*\n +its stop \(amber\) was passed/); assert.equal(has(f, RESOLUTION), false);
  const held = pasted(f, linesIn(one, ' finish ')[0]); assert.equal(held.status, 2); assert.match(held.stdout, /STOPPED at resolve \(held\)/); assert.match(held.stdout, /held T-2 \(rejected\): reviews\/held\/.*T-2\.patch/);
  assert.deepEqual(pastsIn(held).filter(word => word !== '--past').map(word => word.split(':')[0]), ['resolve']); assert.equal(has(f, `batches/${runId}`), false);
  const again = finish(f, runId); assert.deepEqual([again.status, pastIn(again)], [2, pastIn(held)], 'the stop stays until it is passed');
  const reason = ['--not-verified', 'the test of T-1 alone passed'], empty = join(f.base, 'empty'); mkdirSync(empty);
  const unmetered = cli(f, [BATCH, 'finish', '--run', runId, '--instance', '.', '--session', empty, ...pastsIn(held), ...reason]); assert.match(unmetered.stdout, /FAILED at measure/); assert.match(unmetered.stdout, /commit +done now: T-1 [0-9a-f]{8} on/);
  assert.equal(pastIn(unmetered), undefined, 'commit ended the stop of resolve'); assert.doesNotMatch(unmetered.stdout, /finish .*--not-verified/);
  const done = finish(f, runId); assert.match(done.stdout, /settle +done now/); assert.doesNotMatch(finish(f, runId).stdout, /STOPPED at resolve/, 'commit ended the stop of resolve');
});

test('a --past of another verdict, or of one that changed, is refused and nothing runs', async t => {
  const { f, runId } = await ready(t), run = finish(f, runId, '--review', `code=${answered(f, () => null)}`); assert.equal(run.status, 2); assert.equal(pastIn(run), undefined, 'a refused report cannot be passed');
  close(f); const amber = finish(f, runId, '--review', `code=${answered(f, AMBER)}`), tree = f.tree(), [, past] = pastsIn(amber);
  assert.match(past, /^review-code:/);
  for (const other of ['review-code:00000000', past.replace('review-code', 'resolve'), past.replace('review-code', 'settle')]) { const refused = finish(f, runId, '--past', other); assert.deepEqual([refused.status, refused.stdout], [2, ''], other); assert.match(refused.stderr, new RegExp(other)); }
  assert.equal(f.tree(), tree); assert.equal(finish(f, runId, '--past', past).status, 0);
});

test('a verification command that failed at the brief stops before resolve, and resolve still judges it once passed', async t => {
  const { f, runId, engine } = await returned(t, { commands: GATE, after: true }), gate = join(f.base, 'gate-fails'); engineMetered(engine); writeFileSync(gate, '');
  assert.equal(close(f, '--past', pastIn(close(f))).status, 0); rmSync(gate);
  const run = finish(f, runId, '--review', `code=${answered(f)}`);
  assert.equal(run.status, 2, said(run)); assert.match(run.stdout, /STOPPED at review-code \(verification-failed\)/); assert.match(run.stdout, /failedRuns: .*gate-fails/); assert.equal(has(f, RESOLUTION), false);
  const refused = finish(f, runId, ...pastsIn(run)); assert.equal(refused.status, 2); assert.match(refused.stdout, /FAILED at resolve \(exit 2\)/); assert.match(refused.stderr, /A verification command failed/); assert.equal(has(f, RESOLUTION), false);
});

test('once a batch with a held ticket is aborted, the line that goes on no longer passes the stop of resolve', async t => {
  const { f, runId } = await ready(t), high = finish(f, runId, '--review', `code=${answered(f, HIGH('T-2'))}`), held = finish(f, runId, ...pastsIn(high)), past = pastIn(held); assert.match(past, /^resolve:/);
  const aborted = cli(f, [BATCH, 'abort', '--instance', '.']); assert.equal(aborted.status, 0, said(aborted)); running(f, 'one');
  const run = finish(f, runId, '--past', past); assert.match(run.stdout, /STOPPED at measure \(unfinished\)/, said(run)); assert.match(run.stdout, /resolve +does not apply/);
  assert.deepEqual(pastsIn(run).filter(word => word !== '--past').map(word => word.split(':')[0]), ['measure'], said(run));
  pasted(f, linesIn(run, ' finish ')[0]); assert.equal(has(f, `batches/${runId}/settlement.json`), true);
});

test('when resolve held every commit, commit is not run and cannot be asked for: abort is named, and finish settles after it', async t => {
  const { f, runId } = await ready(t), head = git(f.product, 'rev-parse', 'HEAD'), high = finish(f, runId, '--review', `code=${answered(f, HIGH('T-1', 'T-2'))}`), run = finish(f, runId, ...pastsIn(high));
  assert.equal(run.status, 2); assert.match(run.stdout, /STOPPED at resolve \(none-left\)[\s\S]*abort --instance/); assert.equal(pastIn(run), undefined);
  const forced = finish(f, runId, '--past', `resolve:${json(f, RESOLUTION).digest.slice(7, 15)}`); assert.deepEqual([forced.status, forced.stdout], [2, '']); assert.equal(has(f, `batches/${runId}`), false);
  const [abort] = linesIn(run, ' abort '); assert.equal(pasted(f, abort).status, 0, abort);
  const settled = finish(f, runId); assert.match(settled.stdout, /settle +done now/); assert.match(settled.stdout, /left --instance \. --run/); assert.equal(git(f.product, 'rev-parse', 'HEAD'), head);
});

test('with 20 tickets rejected by three reviewers at once each stop stays in its bound, shows a finding of each and counts the rest', async t => {
  const tickets = Array.from({ length: 20 }, (_, i) => ({ ...ticket(`TICKET-WITH-A-LONG-NAME-${i + 1}`, [`src/part-${i + 1}/file.js`]), riskFlags: ['payments'] })), files = edits(tickets.map(item => item.paths[0]));
  const { f, runId, engine } = await returned(t, { tickets, files, commands: GATE, limits: { authorizationPerReviewerCall: 5000000 }, after: true }), all = HIGH(...tickets.map(item => item.id)); engineMetered(engine, { tickets: 20 });
  writeFileSync(join(f.base, 'gate-fails'), ''); let closed = close(f); while (pastIn(closed)) closed = close(f, '--past', pastIn(closed)); assert.equal(closed.status, 0, said(closed));
  assert.equal(cli(f, [BATCH, 'review-brief', '--reviewer', 'architect', '--instance', '.', ...tickets.flatMap(item => ['--ticket', item.id])]).status, 0);
  const names = ['security', 'architect', 'code'], long = (report, made) => JSON.parse(JSON.stringify(all(report, made)).replaceAll('the token leaks with the source', `${made.record.reviewer} ${'x'.repeat(250)}`));
  const run = finish(f, runId, ...names.flatMap(name => ['--review', `${name}=${answered(f, long, { reviewer: name })}`]));
  assert.equal(run.status, 2, said(run)); bounded(run); assert.equal(pastsIn(run).length, 6);
  for (const name of names) {
    const shown = run.stdout.split('\n').filter(line => / HIGH /.test(line) && line.includes(`"${name} xxx`)).length, [, left] = new RegExp(`(\\d+) more line\\(s\\) of ${name} in rw-batch-reviews\\.json`).exec(run.stdout) ?? [];
    assert.ok(shown >= 1, `no finding of ${name}\n${run.stdout}`); assert.ok(Number(left) >= 20 - shown, `${name}: ${left} left out, ${shown} shown`);
  }
  const held = finish(f, runId, ...pastsIn(run)); assert.equal(held.status, 2); assert.match(bounded(held), /none-left/);
});
