// ADR 0012, decision 14: a ticket that resumes held work is reviewed by every role whose finding held it, whatever its
// triggers and declarations say, and that role's brief carries its earlier findings on the work.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { AFTER_FILE } from '../src/router-worker/batch.mjs';
import { markNotMetered } from '../src/router-worker/batch-settle.mjs';
import { proposeAcknowledge, acknowledgeEscalation } from '../src/router-worker/escalations.mjs';
import { objectReview } from '../src/router-worker/review-objection.mjs';
import { git } from './fixtures/router-worker/standing-team.mjs';
import { live, ticket, runBatch, reportOf, failing, transcriptOf, refusal } from './fixtures/router-worker/review.mjs';
import { contest, answerOf, continueWith, SECRET, BOUNDARIES } from './fixtures/router-worker/dialogue.mjs';

// No trigger flags src/list/: a ticket there is reviewed only when it declares itself sensitive, or by decision 14.
const PATH = 'src/list/a.js', SENSITIVE = { riskFlags: ['payments'] };
const replan = { cause: 'A reviewer held the work', feasible: 'The finding can be closed', change: 'The resumed work closes the finding' };
const EARLIER = '## Your earlier findings on the work these tickets resume';

const required = f => Object.fromEntries(JSON.parse(f.read(AFTER_FILE)).tickets.map(entry => [entry.id, entry.review?.required ?? []]));
const reviewsOf = f => Object.fromEntries(Object.entries(JSON.parse(f.read(AFTER_FILE)).reviews).map(([name, entry]) => [name, entry.tickets]));
const quoted = (brief, fields) => assert.ok(brief.split('\n').some(row => Object.entries(fields).every(([key, value]) => row.includes(`${JSON.stringify(key)}:${JSON.stringify(value)}`))), `the brief quotes ${JSON.stringify(fields)}`);
const sealFailing = (f, reviewer, id, rule, tickets) => {
  const made = f.brief(reviewer, tickets), transcript = transcriptOf(f, made, { report: failing(reportOf(made), id, rule) });
  assert.equal(f.judge(reviewer, transcript).outcome, 'accepted');
  return transcript;
};
const passWith = (f, reviewer) => { const made = f.brief(reviewer); assert.equal(f.judge(reviewer, transcriptOf(f, made)).outcome, 'accepted'); return made; };
// Resolves and commits what the reviews let through, then leaves the product clean for the next batch.
function close(f, runId) {
  assert.equal(f.resolve().errors, undefined);
  const committed = f.commit();
  assert.equal(committed.errors, undefined, JSON.stringify(committed.errors));
  git(f.product, 'checkout', '-q', '--', '.'); git(f.product, 'clean', '-fdq');
  assert.equal(markNotMetered({ ...f.common, reason: 'not measured in this test', runId }).errors, undefined);
  return committed;
}
const acknowledge = f => { for (const { id } of f.lines('reviews/escalations.jsonl')) assert.equal(acknowledgeEscalation({ ...f.common, id, confirm: proposeAcknowledge({ ...f.common, id }).digest, atTerminal: true }).errors, undefined); };

// Batch 1: US-01 is flagged for Security only; `review` seals each reviewer's answer. Returns its run and held patch.
async function heldOnce(f, review) {
  const { open } = await runBatch(f, [ticket('US-01', [PATH], SENSITIVE)], { [PATH]: '// first\n' });
  assert.deepEqual(required(f), { 'US-01': ['security'] });
  review();
  close(f, open.runId);
  const held = `reviews/held/${open.runId}/US-01.patch`;
  assert.ok(existsSync(join(f.root, held)), 'the rejected work is held as a patch');
  return { runId: open.runId, held };
}
// Batch 2: a ticket that resumes `held` on a path no trigger flags, with no declaration.
const resumeIn = (f, id, held, plan = replan) => runBatch(f, [ticket(id, [PATH], { resume: held, replan: plan })], { [PATH]: '// first\n// again\n' });

test('a patch Security rejected is reviewed again by Security, with its finding in the brief, and nothing commits without its pass', async t => {
  const f = live(t), one = await heldOnce(f, () => sealFailing(f, 'security', 'US-01', SECRET));
  const { open } = await resumeIn(f, 'US-02', one.held);
  assert.deepEqual(required(f), { 'US-02': ['security'] });
  assert.deepEqual(reviewsOf(f), { security: ['US-02'] });
  const made = f.brief('security');
  assert.match(made.brief, new RegExp(`Review: required \\(held by security's review of US-01 in batch ${one.runId} on src/list/a\\.js\\)`));
  assert.ok(made.brief.includes(EARLIER));
  quoted(made.brief, { ticket: 'US-01', batch: one.runId, id: 'S-US-01-1', rule: SECRET, file: PATH, line: 3, summary: 'the token leaks with the source', result: 'accepted-by-author' });
  assert.ok(refusal(f.commit()), 'no commit before Security judged it');
  assert.ok(refusal(f.resolve()), 'nor a resolve');
  assert.equal(f.judge('security', transcriptOf(f, made)).outcome, 'accepted');
  assert.deepEqual(close(f, open.runId).commits.map(commit => commit.ticket), ['US-02'], 'Security\'s pass lets it through');
});

test('a hold from a finding the reviewer kept is reviewed again by that reviewer once the owner acknowledged it, with its last word', async t => {
  const f = live(t), one = await heldOnce(f, () => {
    const transcript = sealFailing(f, 'security', 'US-01', SECRET);
    const objected = objectReview({ ...f.common, reviewer: 'security', objection: { contested: [contest('S-US-01-1', { evidence: [{ path: PATH, lines: [1, 1] }] })] } });
    assert.equal(objected.errors, undefined, JSON.stringify(objected.errors));
    continueWith(transcript, objected.message, answerOf(objected, [{ id: 'S-US-01-1', answer: 'kept', reason: 'the literal matches a live token format' }]));
    assert.deepEqual(f.judge('security', transcript).tickets.map(item => item.verdict), ['held-for-owner']);
  });
  acknowledge(f);
  await resumeIn(f, 'US-02', one.held);
  assert.deepEqual(required(f), { 'US-02': ['security'] });
  quoted(f.brief('security').brief, { id: 'S-US-01-1', result: 'escalated', lastWord: 'the literal matches a live token format' });
});

test('a resume through a second ticket id is reviewed again with the findings of each batch of the chain', async t => {
  const f = live(t), one = await heldOnce(f, () => sealFailing(f, 'security', 'US-01', SECRET));
  const { open: two } = await resumeIn(f, 'US-02', one.held);
  sealFailing(f, 'security', 'US-02', SECRET);
  close(f, two.runId);
  acknowledge(f);
  await resumeIn(f, 'US-03', `reviews/held/${two.runId}/US-02.patch`, { ...replan, change: 'The third attempt closes both findings' });
  assert.deepEqual(required(f), { 'US-03': ['security'] });
  const { brief } = f.brief('security');
  quoted(brief, { ticket: 'US-01', batch: one.runId, id: 'S-US-01-1' });
  quoted(brief, { ticket: 'US-02', batch: two.runId, id: 'S-US-02-1' });
});

test('two roles that held the work are both required, each brief carrying only its own findings', async t => {
  const f = live(t), one = await heldOnce(f, () => { sealFailing(f, 'security', 'US-01', SECRET); sealFailing(f, 'architect', 'US-01', BOUNDARIES, ['US-01']); });
  await resumeIn(f, 'US-02', one.held);
  assert.deepEqual(required(f), { 'US-02': ['security', 'architect'] });
  const security = f.brief('security').brief, architect = f.brief('architect').brief;
  quoted(security, { id: 'S-US-01-1' }); quoted(architect, { id: 'A-US-01-1', rule: BOUNDARIES });
  assert.ok(!security.includes('A-US-01-1') && !architect.includes('S-US-01-1'), 'a brief carries no other reviewer\'s finding');
});

test('a role whose finding was withdrawn is not required by the rule; the role whose finding held the work is', async t => {
  const f = live(t), one = await heldOnce(f, () => {
    const transcript = sealFailing(f, 'security', 'US-01', SECRET);
    sealFailing(f, 'architect', 'US-01', BOUNDARIES, ['US-01']);
    const objected = objectReview({ ...f.common, reviewer: 'security', objection: { contested: [contest('S-US-01-1', { evidence: [{ path: PATH, lines: [1, 1] }] })] } });
    assert.equal(objected.errors, undefined, JSON.stringify(objected.errors));
    continueWith(transcript, objected.message, answerOf(objected, [{ id: 'S-US-01-1', answer: 'withdrawn', reason: 'the literal is a placeholder' }]));
    assert.deepEqual(f.judge('security', transcript).tickets.map(item => item.verdict), ['passed']);
  });
  await resumeIn(f, 'US-02', one.held);
  assert.deepEqual(required(f), { 'US-02': ['architect'] });
  assert.deepEqual(reviewsOf(f), { architect: ['US-02'] });
});

test('a legacy rejected line with no finding results requires its role, and the brief quotes its finding', async t => {
  const f = live(t), one = await heldOnce(f, () => sealFailing(f, 'security', 'US-01', SECRET));
  rmSync(join(f.root, 'reviews/findings.jsonl'));
  await resumeIn(f, 'US-02', one.held);
  assert.deepEqual(required(f), { 'US-02': ['security'] });
  quoted(f.brief('security').brief, { ticket: 'US-01', batch: one.runId, summary: 'a token is written in code', result: 'rejected' });
});

test('a ticket that resumes nothing keeps the reviews its triggers give and a brief without earlier findings', async t => {
  const f = live(t);
  await heldOnce(f, () => sealFailing(f, 'security', 'US-01', SECRET));
  await runBatch(f, [ticket('US-05', ['src/list/b.js'], SENSITIVE), ticket('US-06', ['src/list/c.js'])], { 'src/list/b.js': '// b\n', 'src/list/c.js': '// c\n' });
  assert.deepEqual(required(f), { 'US-05': ['security'], 'US-06': [] });
  assert.deepEqual(reviewsOf(f), { security: ['US-05'] });
  const { brief } = passWith(f, 'security');
  assert.match(brief, /Review: required \(declared riskFlag:payments on src\/list\/b\.js\)\n/);
  assert.ok(!brief.includes(EARLIER));
});
