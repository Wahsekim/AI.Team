// Where `rw-batch.mjs finish` stops and what it says there: nothing later runs, and the way on it prints works.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { git } from './fixtures/router-worker/standing-team.mjs';
import { ticket, edits } from './fixtures/router-worker/review.mjs';
import { PAYMENTS, STRAY, GATE, json, cli, close, returned, engineMetered, briefed, answered, running, finish, pastIn, pastsIn, HIGH, AMBER } from './fixtures/router-worker/chain.mjs';

const BATCH = 'kit/scripts/rw-batch.mjs', RESOLUTION = 'rw-batch-resolution.json';
const has = (f, file) => existsSync(join(f.root, file));
const said = run => `${run.stdout}${run.stderr}`;
const bounded = run => { const text = said(run); assert.ok(text.length <= 6000 && text.trimEnd().split('\n').length <= 40, `${text.length} characters, ${text.split('\n').length} lines\n${text}`); return text; };
const ready = async (t, options, ...more) => { const batch = await briefed(t, options, ...more); assert.equal(batch.closed.status, 0, said(batch.closed)); return batch; };

test('a HIGH finding stops before resolve, and an objection is still accepted afterwards', async t => {
  const { f, runId } = await ready(t), run = finish(f, runId, '--review', `code=${answered(f, HIGH('T-2'))}`), objection = join(f.base, 'OBJECTION.json');
  assert.equal(run.status, 2, said(run)); assert.match(run.stdout, /STOPPED at review-code \(high-finding\)/); assert.match(run.stdout, /C-T-2-1 HIGH \S+ src\/list\/b\.js:3 "the token leaks with the source"/);
  assert.match(run.stdout, /contest it once: .*--object/); assert.equal(has(f, RESOLUTION), false);
  const [entry] = json(f, 'rw-batch-reviews.json').entries; assert.equal(entry.provisional, true);
  writeFileSync(objection, JSON.stringify({ contested: [{ id: entry.tickets[1].findings[0].id, reason: 'The value is a placeholder.', evidence: [{ path: 'src/list/b.js', lines: [1, 1] }] }] }));
  const objected = cli(f, [BATCH, 'review', '--object', objection, '--reviewer', 'code', '--instance', '.'], { CLAUDE_CONFIG_DIR: f.base });
  assert.equal(objected.status, 0, objected.stderr);
  const second = finish(f, runId, ...pastsIn(run)); assert.deepEqual([second.status, second.stdout], [2, ''], 'the stop it passed is another one now');
  const waits = finish(f, runId); assert.equal(waits.status, 2); assert.match(waits.stdout, /\(objected\)[\s\S]*second answer/); assert.equal(pastIn(waits), undefined);
  assert.equal(has(f, RESOLUTION), false);
});

test('every review named is judged before the chain stops, and one line passes the stops of all of them', async t => {
  const { f, runId } = await ready(t, { tickets: PAYMENTS });
  const none = finish(f, runId); assert.equal(none.status, 2); assert.match(none.stdout, /review-security \(no-verdict\), review-code \(no-verdict\)[\s\S]*--no-answer/); assert.match(none.stdout, /--review 'security=<agent id>' --review 'code=<agent id>'/);
  const run = finish(f, runId, '--review', `code=${answered(f, HIGH('T-2'))}`, '--review', `security=${answered(f, AMBER, { reviewer: 'security' })}`);
  assert.equal(run.status, 2, said(run)); assert.match(run.stdout, /review-security \(amber\), review-code \(high-finding\)/); assert.match(run.stdout, /T-1 AMBER "a name is unclear"/); bounded(run);
  assert.equal(pastsIn(run).length, 4); assert.equal(has(f, RESOLUTION), false);
  const one = finish(f, runId, ...pastsIn(run).slice(0, 2)); assert.equal(one.status, 2); assert.match(one.stdout, /STOPPED at review-code/); assert.match(one.stdout, /review-security +done earlier.*\n +its stop \(amber\) was passed/); assert.equal(has(f, RESOLUTION), false);
  const held = finish(f, runId, ...pastsIn(run)); assert.equal(held.status, 2); assert.match(held.stdout, /STOPPED at resolve \(held\)/); assert.match(held.stdout, /held T-2 \(rejected\): reviews\/held\/.*T-2\.patch/);
  assert.deepEqual(pastsIn(held).filter(word => word !== '--past').map(word => word.split(':')[0]), ['resolve']); assert.equal(has(f, `batches/${runId}`), false);
  const again = finish(f, runId); assert.deepEqual([again.status, pastIn(again)], [2, pastIn(held)], 'the stop stays until it is passed');
  const done = finish(f, runId, ...pastsIn(held), '--not-verified', 'npm test with T-1 alone passed'); assert.match(done.stdout, /commit +done now: T-1 [0-9a-f]{8} on/); assert.match(done.stdout, /settle +done now/); assert.doesNotMatch(finish(f, runId).stdout, /STOPPED at resolve/, 'commit ended the stop of resolve');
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

test('when resolve held every commit, commit is not run and cannot be asked for: abort is named, and finish settles after it', async t => {
  const { f, runId } = await ready(t), head = git(f.product, 'rev-parse', 'HEAD'), high = finish(f, runId, '--review', `code=${answered(f, HIGH('T-1', 'T-2'))}`), run = finish(f, runId, ...pastsIn(high));
  assert.equal(run.status, 2); assert.match(run.stdout, /STOPPED at resolve \(none-left\)[\s\S]*abort --instance/); assert.equal(pastIn(run), undefined);
  const forced = finish(f, runId, '--past', `resolve:${json(f, RESOLUTION).digest.slice(7, 15)}`); assert.deepEqual([forced.status, forced.stdout], [2, '']); assert.equal(has(f, `batches/${runId}`), false);
  assert.equal(cli(f, [BATCH, 'abort', '--instance', '.']).status, 0);
  const settled = finish(f, runId); assert.match(settled.stdout, /settle +done now/); assert.match(settled.stdout, /left --instance \. --run/); assert.equal(git(f.product, 'rev-parse', 'HEAD'), head);
});

test('an unfinished agent stops before settle, and only the ids it named are passed', async t => {
  const { f, runId } = await ready(t); running(f, 'one');
  const settled = () => has(f, `batches/${runId}/settlement.json`), run = finish(f, runId, '--review', `code=${answered(f)}`);
  assert.equal(run.status, 2, said(run)); assert.match(run.stdout, /STOPPED at measure \(unfinished\)/); assert.match(run.stdout, /"agent":"one"/); assert.equal(settled(), false);
  running(f, 'two');
  const other = finish(f, runId, ...pastsIn(run)); assert.equal(other.status, 2); assert.match(other.stdout, /measure:[0-9a-f]{8}, given to --past, names another stop.*passed nothing/); assert.match(other.stdout, /"agent":"two"/); assert.equal(settled(), false);
  const passed = finish(f, runId, ...pastsIn(other)); assert.equal(settled(), true); assert.match(passed.stdout, /its stop \(unfinished\) was passed/);
});

test('a settlement in review, or one that proposes a limit, stops after settle until it is passed', async t => {
  for (const [why, first] of [['review', 200000], ['limit', 160000]]) {
    const { f, runId, engine } = await returned(t); engineMetered(engine, { first }); assert.equal(close(f).status, 0);
    const run = finish(f, runId, '--review', `code=${answered(f)}`), file = `batches/${runId}/settlement.json`;
    assert.equal(run.status, 2, said(run)); assert.match(run.stdout, new RegExp(`STOPPED at settle \\(${why}\\)[\\s\\S]*authorizationPerTicket`)); assert.ok(run.stdout.includes(file)); const text = f.read(file);
    assert.equal(finish(f, runId).status, 2); const done = finish(f, runId, ...pastsIn(run)); assert.equal(done.status, 0, said(done)); assert.match(done.stdout, new RegExp(`its stop \\(${why}\\) was passed`)); assert.equal(f.read(file), text);
  }
});

test('commit refuses a tree the kit did not verify, and the way on gives the reason flag only then', async t => {
  const { f, runId, engine } = await returned(t, { files: STRAY }); engineMetered(engine); assert.equal(close(f, '--past', pastIn(close(f))).status, 0);
  const run = finish(f, runId, '--review', `code=${answered(f)}`);
  assert.equal(run.status, 2, said(run)); assert.match(run.stdout, /FAILED at commit \(exit 2\)[\s\S]*finish .*--not-verified "<reason>"/); assert.match(run.stderr, /did not verify the tree/);
  const done = finish(f, runId, '--not-verified', 'npm test on the planned commits passed'); assert.match(done.stdout, /committed tree not-verified; left in the work tree: 1 path/); assert.match(done.stdout, /left --instance \. --run/);
  const clean = await ready(t), needless = finish(clean.f, clean.runId, '--review', `code=${answered(clean.f)}`, '--not-verified', 'not needed');
  assert.match(needless.stdout, /FAILED at commit/); assert.doesNotMatch(needless.stdout, /finish .*--not-verified/); assert.equal(finish(clean.f, clean.runId).status, 0);
});

test('with 20 tickets rejected by two reviewers each stop stays in 40 lines and 6,000 characters and prints the way on', async t => {
  const tickets = Array.from({ length: 20 }, (_, i) => ({ ...ticket(`TICKET-WITH-A-LONG-NAME-${i + 1}`, [`src/part-${i + 1}/file.js`]), riskFlags: ['payments'] })), files = edits(tickets.map(item => item.paths[0]));
  const { f, runId, engine } = await returned(t, { tickets, files, limits: { authorizationPerReviewerCall: 5000000 } }), all = HIGH(...tickets.map(item => item.id)); engineMetered(engine, { tickets: 20 }); assert.equal(close(f).status, 0);
  const run = finish(f, runId, '--review', `code=${answered(f, all)}`, '--review', `security=${answered(f, all, { reviewer: 'security' })}`);
  assert.equal(run.status, 2, said(run)); assert.match(bounded(run), /more line\(s\)/); assert.equal(pastsIn(run).length, 4);
  const held = finish(f, runId, ...pastsIn(run)); assert.equal(held.status, 2); assert.match(bounded(held), /none-left/);
});
