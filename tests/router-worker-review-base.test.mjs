// ADR 0011, amendment of 2026-12-22: the code reviewer judges every batch that commits, before its commits.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { git } from './fixtures/router-worker/standing-team.mjs';
import { live, ticket, batchOf, runBatch, edits, changed, reportOf, failing, transcriptOf, codePassed, codeReviewed, refusal } from './fixtures/router-worker/review.mjs';

const ONE = [ticket('T-01', ['src/plain.js'])], TWO = [...ONE, ticket('T-02', ['src/other.js'])];
const commits = f => git(f.product, 'log', '--format=%s', 'HEAD').split('\n').filter(Boolean);

test('a batch with one ordinary ticket is in review and requires the code reviewer alone', async t => {
  const f = live(t), { after } = await runBatch(f, ONE, edits(['src/plain.js']));
  assert.equal(after.status, 'review'); assert.equal(f.state(), 'review');
  assert.deepEqual(after.reviews, { code: { tickets: ['T-01'] } });
  assert.deepEqual(after.tickets[0].review, { required: ['code'], because: [{ reviewer: 'code', trigger: 'kit.every-change', path: 'src/plain.js' }], flaggedFiles: ['src/plain.js'] });
  assert.match(after.next.join('\n'), /review-brief --reviewer code/);
});

test('commit refuses without the code verdict, and commits once its judged report passed', async t => {
  const f = live(t), before = commits(f); await runBatch(f, ONE, edits(['src/plain.js']));
  assert.match(refusal(f.commit()).reason, /code/); assert.deepEqual(commits(f), before);
  const made = f.brief('code'); assert.equal(made.errors, undefined, JSON.stringify(made.errors));
  assert.deepEqual(made.record.ruleIds, ['kit.code.acceptance', 'kit.code.correctness', 'kit.code.concurrency', 'kit.code.error-paths', 'kit.code.tests']);
  assert.equal(f.judge('code', transcriptOf(f, made)).outcome, 'accepted');
  assert.equal(f.resolve().errors, undefined);
  const done = f.commit(); assert.equal(done.errors, undefined, JSON.stringify(done.errors));
  assert.equal(commits(f).length, before.length + 1); assert.deepEqual(changed(f), []);
});

test('a ticket that fails a code rule is held as a patch, and the ticket that passed is committed', async t => {
  const f = live(t), before = commits(f); await runBatch(f, TWO, edits(['src/plain.js', 'src/other.js']));
  const made = f.brief('code');
  assert.equal(f.judge('code', transcriptOf(f, made, { report: failing(reportOf(made), 'T-01', 'kit.code.correctness') })).outcome, 'accepted');
  assert.deepEqual(f.resolve().removed.map(entry => [entry.ticket, entry.reason]), [['T-01', 'rejected']]);
  const done = f.commit(); assert.equal(done.errors, undefined, JSON.stringify(done.errors));
  assert.deepEqual(done.commits.map(commit => commit.ticket), ['T-02']); assert.equal(commits(f).length, before.length + 1);
  assert.equal(existsSync(join(f.root, 'reviews/held', done.runId, 'T-01.patch')), true);
});

test('a code review not obtained holds the whole batch', async t => {
  const f = live(t), before = commits(f); await runBatch(f, TWO, edits(['src/plain.js', 'src/other.js']));
  for (const attempt of [1, 2]) { assert.equal(f.brief('code').errors, undefined, `attempt ${attempt}`); assert.equal(f.noAnswer('code', 'the session ended').errors, undefined); }
  assert.deepEqual(f.resolve().removed.map(entry => [entry.ticket, entry.reason]), [['T-01', 'review-not-obtained'], ['T-02', 'review-not-obtained']]);
  f.commit(); assert.deepEqual(commits(f), before); assert.deepEqual(changed(f), []);
});

test('a passed ticket with no change is neither flagged nor committed, and a batch of such tickets needs no review', async t => {
  const f = live(t), { after } = await runBatch(f, TWO, edits(['src/plain.js']));
  assert.equal(after.tickets[1].status, 'passed'); assert.equal(after.tickets[1].review, undefined);
  assert.deepEqual(after.reviews, { code: { tickets: ['T-01'] } });
  codeReviewed(f);
  assert.deepEqual(f.commit().commits.map(commit => commit.ticket), ['T-01']);

  const empty = live(t), closed = (await runBatch(empty, ONE, {})).after;
  assert.equal(closed.status, 'clean'); assert.deepEqual(closed.reviews, {}); assert.equal(empty.state(), 'closed');
  assert.deepEqual(empty.commit().commits, []);
});

test('a flagged ticket still needs its other reviewers beside the code reviewer', async t => {
  const f = live(t), { after } = await runBatch(f, [ticket('T-01', ['src/authz.js'])], edits(['src/authz.js']));
  assert.deepEqual(after.tickets[0].review.required, ['security', 'code']);
  codePassed(f);
  assert.match(refusal(f.resolve()).reason, /security/);
});

test('before estimates the code review on every ticket', async t => {
  const f = live(t), open = await f.before(batchOf(...TWO));
  assert.equal(open.errors, undefined, JSON.stringify(open.errors));
  assert.deepEqual(open.reviewEstimate.reviewers.find(entry => entry.reviewer === 'code')?.tickets, ['T-01', 'T-02']);
});

test('before refuses a team without the code reviewer and names the install script', async t => {
  const f = live(t);
  rmSync(join(f.root, 'agents/code.md')); rmSync(join(f.root, '.claude/agents/tag-list-fixture-code.md'));
  const { reason } = refusal(await f.before(batchOf(...ONE)));
  assert.match(reason, /The reviewer code is not staffed .*every reviewer \(security, architect, code\).*install-code-reviewer\.mjs <instance-root>.*Nothing was started/);
  assert.equal(existsSync(join(f.root, 'rw-batch.json')), false);
});
