// ADR 0012, decision 14: a ticket that resumes held work is reviewed by every role whose finding held it, whatever its
// triggers and declarations say, and that role's brief carries its earlier findings on the work.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, rmSync, mkdirSync, copyFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { AFTER_FILE } from '../src/router-worker/batch-files.mjs';
import { abortBatch } from '../src/router-worker/batch-abort.mjs';
import { markNotMetered } from '../src/router-worker/batch-settle.mjs';
import { proposeAcknowledge, acknowledgeEscalation } from '../src/router-worker/escalations.mjs';
import { heldFindings } from '../src/router-worker/held-work.mjs';
import { inputOf, workerRules } from '../src/router-worker/batch-input.mjs';
import { liveTeam } from '../src/router-worker/batch-admission.mjs';
import { searchScriptOf } from '../src/router-worker/write-boundary.mjs';
import { compile } from '../src/router-worker/compile.mjs';
import { bytesDigest, digest } from '../src/loop/contracts.mjs';
import { objectReview } from '../src/router-worker/review-objection.mjs';
import { git } from './fixtures/router-worker/standing-team.mjs';
import { live, ticket, batchOf, runBatch as openBatch, codePassed, reportOf, failing, transcriptOf, refusal, checker } from './fixtures/router-worker/review.mjs';
import { inputFixture } from './fixtures/router-worker/input.mjs';
import { contest, answerOf, continueWith, SECRET, BOUNDARIES } from './fixtures/router-worker/dialogue.mjs';

// No trigger flags src/list/: a ticket there is reviewed only when it declares itself sensitive, or by decision 14.
const PATH = 'src/list/a.js', SENSITIVE = { riskFlags: ['payments'] };
const replan = { cause: 'A reviewer held the work', feasible: 'The finding can be closed', change: 'The resumed work closes the finding' };
const EARLIER = '## Your earlier findings on the work these tickets resume';

// The code reviewer reads every change and passes it here: the tests are about the reviewers that decision 14 adds.
async function runBatch(f, ...batch) { const ran = await openBatch(f, ...batch); codePassed(f); return ran; }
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

// Batch 1: US-01 is flagged for Security and the code reviewer only; `review` seals each reviewer's answer. Returns its run and held patch.
async function heldOnce(f, review) {
  const { open } = await runBatch(f, [ticket('US-01', [PATH], SENSITIVE)], { [PATH]: '// first\n' });
  assert.deepEqual(required(f), { 'US-01': ['security', 'code'] });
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
  assert.deepEqual(required(f), { 'US-02': ['security', 'code'] });
  assert.deepEqual(reviewsOf(f), { security: ['US-02'], code: ['US-02'] });
  const made = f.brief('security');
  assert.match(made.brief, new RegExp(`Review: required \\(held by security's review of US-01 in batch ${one.runId} on src/list/a\\.js\\)`));
  assert.ok(made.brief.includes(EARLIER));
  quoted(made.brief, { ticket: 'US-01', batch: one.runId, id: 'S-US-01-1', rule: SECRET, file: PATH, line: 3, summary: 'the token leaks with the source', result: 'accepted-by-author' });
  assert.ok(refusal(f.commit()), 'no commit before Security judged it');
  assert.ok(refusal(f.resolve()), 'nor a resolve');
  assert.equal(f.judge('security', transcriptOf(f, made)).outcome, 'accepted');
  assert.deepEqual(close(f, open.runId).commits.map(commit => commit.ticket), ['US-02'], 'Security\'s pass lets it through');
});

test('a hold by a role that is not a reviewer of the batch is named by after, not dropped silently', async t => {
  const f = live(t), one = await heldOnce(f, () => sealFailing(f, 'security', 'US-01', SECRET));
  // A role the kit no longer names a reviewer of held the work.
  const outcomes = join(f.root, 'reviews/tickets.jsonl');
  writeFileSync(outcomes, readFileSync(outcomes, 'utf8').replaceAll('"reviewer":"security"', '"reviewer":"auditor"'));
  const { after } = await resumeIn(f, 'US-02', one.held);
  assert.deepEqual(required(f), { 'US-02': ['code'] });
  assert.ok(after.next.some(line => line.includes(`US-02 resumes work held by auditor's review of US-01 in batch ${one.runId}`)), JSON.stringify(after.next));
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
  assert.deepEqual(required(f), { 'US-02': ['security', 'code'] });
  quoted(f.brief('security').brief, { id: 'S-US-01-1', result: 'escalated', lastWord: 'the literal matches a live token format' });
});

test('a resume through a second ticket id is reviewed again with the findings of each batch of the chain', async t => {
  const f = live(t), one = await heldOnce(f, () => sealFailing(f, 'security', 'US-01', SECRET));
  const { open: two } = await resumeIn(f, 'US-02', one.held);
  sealFailing(f, 'security', 'US-02', SECRET);
  close(f, two.runId);
  acknowledge(f);
  await resumeIn(f, 'US-03', `reviews/held/${two.runId}/US-02.patch`, { ...replan, change: 'The third attempt closes both findings' });
  assert.deepEqual(required(f), { 'US-03': ['security', 'code'] });
  const { brief } = f.brief('security');
  quoted(brief, { ticket: 'US-01', batch: one.runId, id: 'S-US-01-1' });
  quoted(brief, { ticket: 'US-02', batch: two.runId, id: 'S-US-02-1' });
});

test('two roles that held the work are both required, each brief carrying only its own findings', async t => {
  const f = live(t), one = await heldOnce(f, () => { sealFailing(f, 'security', 'US-01', SECRET); sealFailing(f, 'architect', 'US-01', BOUNDARIES, ['US-01']); });
  await resumeIn(f, 'US-02', one.held);
  assert.deepEqual(required(f), { 'US-02': ['security', 'architect', 'code'] });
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
  assert.deepEqual(required(f), { 'US-02': ['architect', 'code'] });
  assert.deepEqual(reviewsOf(f), { architect: ['US-02'], code: ['US-02'] });
});

test('a legacy rejected line with no finding results requires its role, and the brief quotes its finding', async t => {
  const f = live(t), one = await heldOnce(f, () => sealFailing(f, 'security', 'US-01', SECRET));
  rmSync(join(f.root, 'reviews/findings.jsonl'));
  await resumeIn(f, 'US-02', one.held);
  assert.deepEqual(required(f), { 'US-02': ['security', 'code'] });
  quoted(f.brief('security').brief, { ticket: 'US-01', batch: one.runId, summary: 'a token is written in code', result: 'rejected' });
});

test('a ticket that resumes nothing keeps the reviews its triggers give and a brief without earlier findings', async t => {
  const f = live(t);
  await heldOnce(f, () => sealFailing(f, 'security', 'US-01', SECRET));
  await runBatch(f, [ticket('US-05', ['src/list/b.js'], SENSITIVE), ticket('US-06', ['src/list/c.js'])], { 'src/list/b.js': '// b\n', 'src/list/c.js': '// c\n' });
  assert.deepEqual(required(f), { 'US-05': ['security', 'code'], 'US-06': ['code'] });
  assert.deepEqual(reviewsOf(f), { security: ['US-05'], code: ['US-05', 'US-06'] });
  const { brief } = passWith(f, 'security');
  assert.match(brief, /Review: required \(declared riskFlag:payments on src\/list\/b\.js\)\n/);
  assert.ok(!brief.includes(EARLIER));
});

const settle = (f, runId) => assert.equal(markNotMetered({ ...f.common, reason: 'not measured in this test', runId }).errors, undefined);
// Archives the open batch without a commit; abort saves each flagged ticket no review passed under reviews/held/.
function abortOf(f, runId) {
  const aborted = abortBatch(f.common);
  assert.equal(aborted.errors, undefined, JSON.stringify(aborted.errors));
  git(f.product, 'checkout', '-q', '--', '.'); git(f.product, 'clean', '-fdq');
  settle(f, runId);
  return aborted;
}
const third = { ...replan, change: 'The third attempt closes the finding' };
// The resumed work is reviewed by Security with US-01's finding in the brief, and commits only once Security passed it.
function securityAgain(f, runId, first) {
  assert.deepEqual(required(f), { 'US-03': ['security', 'code'] });
  const made = f.brief('security');
  quoted(made.brief, { ticket: 'US-01', batch: first, id: 'S-US-01-1' });
  assert.ok(refusal(f.commit()), 'no commit before Security judged it');
  assert.ok(refusal(f.resolve()), 'nor a resolve');
  assert.equal(f.judge('security', transcriptOf(f, made)).outcome, 'accepted');
  assert.deepEqual(close(f, runId).commits.map(commit => commit.ticket), ['US-03']);
}

test('a resume aborted before the role answered keeps the chain: the next resume is reviewed by that role with the first finding', async t => {
  const f = live(t), one = await heldOnce(f, () => sealFailing(f, 'security', 'US-01', SECRET));
  const { open: two } = await resumeIn(f, 'US-02', one.held);
  assert.deepEqual(required(f), { 'US-02': ['security', 'code'] });
  const saved = `reviews/held/${two.runId}/US-02.patch`;
  assert.deepEqual(abortOf(f, two.runId).held.map(entry => [entry.ticket, entry.reason, entry.patch]), [['US-02', 'not-reviewed', saved]]);
  const { open: three } = await resumeIn(f, 'US-03', saved, third);
  securityAgain(f, three.runId, one.runId);
});

test('a resume whose worker check failed keeps the chain: the work saved under left/ is reviewed again by the role that held it', async t => {
  const f = live(t), one = await heldOnce(f, () => sealFailing(f, 'security', 'US-01', SECRET));
  // after sets failed work aside only when another ticket passed.
  const { open: two, after } = await runBatch(f, [ticket('US-02', [PATH], { resume: one.held, replan }), ticket('US-09', ['src/list/z.js'])], { [PATH]: '// first\n// again\n', 'src/list/z.js': '// z\n' }, {}, checker(1));
  const saved = `left/${two.runId}/US-02.patch`;
  assert.deepEqual(after.setAside.map(entry => [entry.ticket, entry.patch]), [['US-02', saved]]);
  assert.equal(f.resolve().errors, undefined);
  assert.deepEqual(f.commit().commits.map(commit => commit.ticket), ['US-09']);
  settle(f, two.runId);
  const { open: three } = await resumeIn(f, 'US-03', saved, third);
  securityAgain(f, three.runId, one.runId);
});

test('a role that passed the resumed work is not required for it again; the role that then held it is', async t => {
  const f = live(t), one = await heldOnce(f, () => sealFailing(f, 'security', 'US-01', SECRET));
  const { open: two } = await resumeIn(f, 'US-02', one.held);
  passWith(f, 'security');
  sealFailing(f, 'architect', 'US-02', BOUNDARIES, ['US-02']);
  close(f, two.runId);
  acknowledge(f);
  await resumeIn(f, 'US-03', `reviews/held/${two.runId}/US-02.patch`, third);
  assert.deepEqual(required(f), { 'US-03': ['architect', 'code'] });
});

// US-01's only change is a file its follower US-02 commits; Security reviews both for US-01's declaration.
const SHARED = 'src/list/shared.js', OWN = 'src/list/b.js';
const sharedBatch = (ownerPaths = [SHARED]) => [ticket('US-01', ownerPaths, SENSITIVE), ticket('US-02', [OWN, SHARED], { sharedPaths: [SHARED], dependsOn: ['US-01'] })];
const sharedWork = { [SHARED]: '// shared\n', [OWN]: '// b\n' };
// A fresh ticket that resumes the follower's patch, on paths no trigger flags and with no declaration.
const resumeFollower = (f, held) => runBatch(f, [ticket('US-03', [OWN, SHARED], { resume: held, replan })], { [SHARED]: '// shared\n// again\n', [OWN]: '// b\n' });

test('the follower\'s patch carries the rejection of the owner whose shared-file edit it holds', async t => {
  const f = live(t), { open } = await runBatch(f, sharedBatch(), sharedWork);
  sealFailing(f, 'security', 'US-01', SECRET);
  assert.deepEqual(f.resolve().removed.map(entry => [entry.ticket, entry.reason]), [['US-02', 'dependency-held']]);
  close(f, open.runId);
  const { open: two } = await resumeFollower(f, `reviews/held/${open.runId}/US-02.patch`);
  securityAgain(f, two.runId, open.runId);
});

test('an abort that saves the owner and its follower apart leaves the owner\'s rejection on the follower\'s patch', async t => {
  const f = live(t), { open } = await runBatch(f, sharedBatch(['src/list/a.js', SHARED]), { ...sharedWork, 'src/list/a.js': '// a\n' });
  sealFailing(f, 'security', 'US-01', SECRET);
  const at = id => `reviews/held/${open.runId}/${id}.patch`;
  assert.deepEqual(abortOf(f, open.runId).held.map(entry => [entry.ticket, entry.reason, entry.patch]), [['US-01', 'rejected', at('US-01')], ['US-02', 'dependency-held', at('US-02')]]);
  const { open: two } = await resumeFollower(f, at('US-02'));
  securityAgain(f, two.runId, open.runId);
});

// Two tickets' saved patches with the same bytes, `first` saved before `second`; the ticket resumes a copy kept elsewhere.
function copyOfBoth(f, first, second) {
  assert.ok(first.localeCompare(second) < 0, 'the first saved patch is found first');
  assert.ok(readFileSync(join(f.root, first)).equals(readFileSync(join(f.root, second))), 'both patches hold the same bytes');
  mkdirSync(join(f.root, 'handoff'), { recursive: true });
  copyFileSync(join(f.root, second), join(f.root, 'handoff/work.patch'));
  return 'handoff/work.patch';
}
// Batch of `id` flagged for Security only, on the same edit as heldOnce; `review` seals the answers, or null aborts it.
async function savedBy(f, id, review) {
  const { open } = await runBatch(f, [ticket(id, [PATH], SENSITIVE)], { [PATH]: '// first\n' });
  if (review) { review(id); close(f, open.runId); } else abortOf(f, open.runId);
  return `reviews/held/${open.runId}/${id}.patch`;
}
const rejects = (f, reviewer, rule) => id => { if (reviewer !== 'security') passWith(f, 'security'); sealFailing(f, reviewer, id, rule, reviewer === 'security' ? undefined : [id]); };

test('a copy of bytes saved under two tickets is reviewed by Security when it rejected the later-found one', async t => {
  const f = live(t), first = await savedBy(f, 'US-01', null), second = await savedBy(f, 'US-02', rejects(f, 'security', SECRET));
  await resumeIn(f, 'US-03', copyOfBoth(f, first, second));
  assert.deepEqual(required(f), { 'US-03': ['security', 'code'] });
  quoted(f.brief('security').brief, { ticket: 'US-02', id: 'S-US-02-1' });
});

test('a copy of bytes saved under two tickets is reviewed by Security when it rejected the first-found one', async t => {
  const f = live(t), first = await savedBy(f, 'US-01', rejects(f, 'security', SECRET)), second = await savedBy(f, 'US-02', null);
  await resumeIn(f, 'US-03', copyOfBoth(f, first, second));
  assert.deepEqual(required(f), { 'US-03': ['security', 'code'] });
});

test('a copy of bytes Security rejected under one ticket and Architect under the other is reviewed by both', async t => {
  const f = live(t), first = await savedBy(f, 'US-01', rejects(f, 'security', SECRET)), second = await savedBy(f, 'US-02', rejects(f, 'architect', BOUNDARIES));
  await resumeIn(f, 'US-03', copyOfBoth(f, first, second));
  assert.deepEqual(required(f), { 'US-03': ['security', 'architect', 'code'] });
});

test('a hold whose reviewer gave no second answer quotes the PM\'s reason as such, not as the reviewer\'s last word', async t => {
  const f = live(t), one = await heldOnce(f, () => {
    sealFailing(f, 'security', 'US-01', SECRET);
    const objected = objectReview({ ...f.common, reviewer: 'security', objection: { contested: [contest('S-US-01-1', { evidence: [{ path: PATH, lines: [1, 1] }] })] } });
    assert.equal(objected.errors, undefined, JSON.stringify(objected.errors));
    assert.deepEqual(f.noAnswer('security', 'the reviewer agent was gone').tickets.map(item => item.verdict), ['held-for-owner']);
  });
  acknowledge(f);
  await resumeIn(f, 'US-02', one.held);
  const { brief } = f.brief('security');
  quoted(brief, { id: 'S-US-01-1', result: 'escalated', noAnswer: 'absent: the reviewer agent was gone' });
  assert.ok(!brief.includes('"lastWord"'), 'the PM\'s reason is not the reviewer\'s last word');
});

// A saved patch named by its place counts with every other saved patch of the same bytes.
const sameBytes = (f, a, b) => assert.ok(readFileSync(join(f.root, a)).equals(readFileSync(join(f.root, b))), 'both patches hold the same bytes');

test('a resume that names an unrejected saved patch by its place is reviewed by Security when Security rejected a saved patch of the same bytes', async t => {
  const f = live(t), first = await savedBy(f, 'US-01', null), second = await savedBy(f, 'US-02', rejects(f, 'security', SECRET));
  sameBytes(f, first, second);
  await resumeIn(f, 'US-03', first);
  assert.deepEqual(required(f), { 'US-03': ['security', 'code'] });
  quoted(f.brief('security').brief, { ticket: 'US-02', id: 'S-US-02-1' });
});

test('a resume that names an unrejected saved patch by its place is reviewed by Security when the same bytes sit under left/ after work Security rejected', async t => {
  const f = live(t), one = await heldOnce(f, () => sealFailing(f, 'security', 'US-01', SECRET));
  const again = { [PATH]: '// first\n// again\n' };
  const { open: two } = await runBatch(f, [ticket('US-02', [PATH], { resume: one.held, replan }), ticket('US-09', ['src/list/z.js'])], { ...again, 'src/list/z.js': '// z\n' }, {}, checker(1));
  const left = `left/${two.runId}/US-02.patch`;
  assert.equal(f.resolve().errors, undefined);
  assert.deepEqual(f.commit().commits.map(commit => commit.ticket), ['US-09']);
  settle(f, two.runId);
  const { open: three } = await runBatch(f, [ticket('US-05', [PATH], SENSITIVE)], again);
  abortOf(f, three.runId);
  const unrejected = `reviews/held/${three.runId}/US-05.patch`;
  sameBytes(f, left, unrejected);
  const { open: four } = await resumeIn(f, 'US-03', unrejected, third);
  securityAgain(f, four.runId, one.runId);
});

test('a resume reached partway through the walk that names an unrejected saved patch by its place carries the rejection of a saved patch of the same bytes', async t => {
  const f = live(t), first = await savedBy(f, 'US-01', null), second = await savedBy(f, 'US-02', rejects(f, 'security', SECRET));
  sameBytes(f, first, second);
  const { open: three } = await runBatch(f, [ticket('US-04', [PATH], { resume: first, replan, ...SENSITIVE })], { [PATH]: '// first\n// again\n' });
  abortOf(f, three.runId);
  await resumeIn(f, 'US-03', `reviews/held/${three.runId}/US-04.patch`, third);
  assert.deepEqual(required(f), { 'US-03': ['security', 'code'] });
  quoted(f.brief('security').brief, { ticket: 'US-02', id: 'S-US-02-1' });
});

test('a kept finding the PM accepted requires its reviewer again, with the reviewer\'s last word, and waits for no owner', async t => {
  const f = live(t), one = await heldOnce(f, () => {
    const transcript = sealFailing(f, 'security', 'US-01', SECRET);
    const objected = objectReview({ ...f.common, reviewer: 'security', objection: { contested: [contest('S-US-01-1', { evidence: [{ path: PATH, lines: [1, 1] }] })] } });
    continueWith(transcript, objected.message, answerOf(objected, [{ id: 'S-US-01-1', answer: 'kept', reason: 'the literal matches a live token format' }]));
    assert.deepEqual(f.judge('security', transcript, undefined, ['S-US-01-1']).tickets.map(item => item.verdict), ['rejected']);
  });
  await resumeIn(f, 'US-02', one.held);
  assert.deepEqual(required(f), { 'US-02': ['security', 'code'] });
  quoted(f.brief('security').brief, { id: 'S-US-01-1', result: 'accepted-by-author', lastWord: 'the literal matches a live token format' });
});

// The findings the exec brief of ticket `i` of the batch quotes, or null when it has no such section.
const HELD_FOR = 'The work this ticket resumes was held for the review findings below';
function workerFindings(open, i = 0) {
  const { brief, verifierBrief } = open.args.plan[i];
  assert.ok(!verifierBrief.includes(HELD_FOR), 'the checker judges the work tree as it is');
  if (!brief.includes(HELD_FOR)) return null;
  return brief.slice(brief.indexOf(HELD_FOR), brief.indexOf('The following canonical JSON is task data')).split('\n').filter(line => line.startsWith('{')).map(line => JSON.parse(line));
}
const CLOSURE = 'no string literal is assigned to the token in the file', FINDINGS_FILE = 'reviews/findings.jsonl';
const secretIn = (runId, extra = {}) => ({ reviewer: 'security', ticket: 'US-01', batch: runId, id: 'S-US-01-1', rule: SECRET, file: PATH, line: 3, summary: 'the token leaks with the source', closure: CLOSURE, result: 'accepted-by-author', author: 'accepted', ...extra });
const rewriteFindings = (f, change) => writeFileSync(join(f.root, FINDINGS_FILE), f.lines(FINDINGS_FILE).map(line => JSON.stringify(change(line)) + '\n').join(''));

test('the worker of a resumed ticket gets the findings of every reviewer that held the work, with what closes each', async t => {
  const f = live(t), one = await heldOnce(f, () => { sealFailing(f, 'security', 'US-01', SECRET); sealFailing(f, 'architect', 'US-01', BOUNDARIES, ['US-01']); });
  assert.deepEqual(f.lines(FINDINGS_FILE).map(line => line.closure), [CLOSURE, CLOSURE], 'the record keeps what closes a finding');
  const { open } = await resumeIn(f, 'US-02', one.held), found = workerFindings(open);
  assert.deepEqual(found.map(entry => [entry.reviewer, entry.id]), [['security', 'S-US-01-1'], ['architect', 'A-US-01-1']]);
  assert.deepEqual(found[0], secretIn(one.runId));
  const own = f.brief('security').brief;
  quoted(own, { id: 'S-US-01-1', closure: CLOSURE });
  assert.ok(!own.includes('A-US-01-1') && !own.includes(HELD_FOR) && !own.includes('"author"'), 'a reviewer gets its own findings alone, and nothing of the worker\'s brief');
});

test('two resumed tickets of one batch: each worker gets only the findings that held its own work', async t => {
  const f = live(t), OTHER = 'src/list/b.js', { open: first } = await runBatch(f, [ticket('US-01', [PATH], SENSITIVE), ticket('US-02', [OTHER], SENSITIVE)], { [PATH]: '// first\n', [OTHER]: '// other\n' });
  const made = f.brief('security'), both = failing(failing(reportOf(made), 'US-01', SECRET), 'US-02', SECRET);
  assert.equal(f.judge('security', transcriptOf(f, made, { report: both })).outcome, 'accepted');
  close(f, first.runId);
  const again = (id, path, from) => ticket(id, [path], { resume: `reviews/held/${first.runId}/${from}.patch`, replan });
  const { open } = await runBatch(f, [again('US-03', PATH, 'US-01'), again('US-04', OTHER, 'US-02')], { [PATH]: '// first\n// again\n', [OTHER]: '// other\n// again\n' });
  assert.deepEqual([0, 1].map(i => workerFindings(open, i).map(entry => [entry.ticket, entry.id])), [[['US-01', 'S-US-01-1']], [['US-02', 'S-US-02-1']]]);
  assert.ok(!open.args.plan[0].brief.includes('S-US-02-1') && !open.args.plan[1].brief.includes('S-US-01-1'));
});

test('a closure is kept as one line of at most 300 characters', async t => {
  const f = live(t);
  await heldOnce(f, () => { const made = f.brief('security'); assert.equal(f.judge('security', transcriptOf(f, made, { report: failing(reportOf(made), 'US-01', SECRET, { closure: `  ${'c'.repeat(400)}` }) })).outcome, 'accepted'); });
  assert.deepEqual(f.lines(FINDINGS_FILE).map(line => line.closure), ['c'.repeat(300)]);
});

test('findings recorded before closures were kept reach the worker and the reviewer without one', async t => {
  const f = live(t), one = await heldOnce(f, () => sealFailing(f, 'security', 'US-01', SECRET));
  rewriteFindings(f, ({ closure, ...line }) => line);
  const { open } = await resumeIn(f, 'US-02', one.held), { closure, ...earlier } = secretIn(one.runId), { reviewer, author, ...own } = earlier;
  assert.deepEqual(workerFindings(open), [earlier]);
  assert.ok(f.brief('security').brief.split('\n').includes(JSON.stringify(own)), 'the reviewer\'s line is the one it was before');
});

test('the worker is told that a finding was contested, with the reviewer\'s last word, also from a record that does not mark it', async t => {
  const f = live(t), word = 'the literal matches a live token format', one = await heldOnce(f, () => {
    const transcript = sealFailing(f, 'security', 'US-01', SECRET);
    const objected = objectReview({ ...f.common, reviewer: 'security', objection: { contested: [contest('S-US-01-1', { evidence: [{ path: PATH, lines: [1, 1] }] })] } });
    continueWith(transcript, objected.message, answerOf(objected, [{ id: 'S-US-01-1', answer: 'kept', reason: word }]));
    assert.deepEqual(f.judge('security', transcript, undefined, ['S-US-01-1']).tickets.map(item => item.verdict), ['rejected']);
  });
  const expected = [secretIn(one.runId, { author: 'contested', lastWord: word })], patch = { patch: one.held, digest: bytesDigest(readFileSync(join(f.root, one.held))) };
  assert.equal(f.lines(FINDINGS_FILE)[0].contested, 'kept');
  assert.deepEqual(linesOf(heldFindings(f.root, patch)), expected);
  rewriteFindings(f, ({ contested, ...line }) => line);
  assert.deepEqual(workerFindings((await resumeIn(f, 'US-02', one.held)).open), expected);
});

test('a legacy rejected line with no finding results gives the worker its summary alone', async t => {
  const f = live(t), one = await heldOnce(f, () => sealFailing(f, 'security', 'US-01', SECRET));
  rmSync(join(f.root, FINDINGS_FILE));
  const { open } = await resumeIn(f, 'US-02', one.held);
  assert.deepEqual(workerFindings(open), [{ reviewer: 'security', ticket: 'US-01', batch: one.runId, summary: 'a token is written in code', result: 'rejected' }]);
});

test('an edited copy of a held patch, and a ticket that resumes nothing, give the worker no findings; an unedited copy in the same batch does', async t => {
  const f = live(t), OTHER = 'src/list/c.js', { open: first } = await runBatch(f, [ticket('US-01', [PATH], SENSITIVE), ticket('US-05', [OTHER], SENSITIVE)], { [PATH]: '// first\n', [OTHER]: '// first\n' });
  const made = f.brief('security');
  assert.equal(f.judge('security', transcriptOf(f, made, { report: failing(failing(reportOf(made), 'US-01', SECRET), 'US-05', SECRET) })).outcome, 'accepted');
  close(f, first.runId);
  mkdirSync(join(f.root, 'handoff'), { recursive: true });
  const copy = (id, change) => { writeFileSync(join(f.root, `handoff/${id}.patch`), change(f.read(`reviews/held/${first.runId}/${id}.patch`))); return { resume: `handoff/${id}.patch`, continues: id, replan }; };
  const { open } = await runBatch(f, [ticket('US-02', [PATH], copy('US-01', text => text.replace('+// first', '+// edited'))), ticket('US-03', ['src/list/b.js']), ticket('US-04', [OTHER], copy('US-05', text => text))],
    { [PATH]: '// again\n', 'src/list/b.js': '// b\n', [OTHER]: '// first\n// again\n' });
  assert.deepEqual([0, 1].map(i => workerFindings(open, i)), [null, null]);
  assert.deepEqual(workerFindings(open, 2), [secretIn(first.runId, { ticket: 'US-05', id: 'S-US-05-1', file: OTHER })]);
});

// What the compiler gets for the ticket that resumes `patch`, and the exec brief of the fixture's ticket with `margin` characters
// spare beside what it holds without findings.
const heldFor = (f, patch) => heldFindings(f.root, { patch, digest: bytesDigest(readFileSync(join(f.root, patch))) });
const linesOf = held => held.findings.map(({ line }) => JSON.parse(line));
function compiledFor(held, margin) {
  const compiled = (max, extra) => { const input = inputFixture({ standing: true }); input.policy.maxBriefChars = max; input.mandate.policyDigest = digest(input.policy); Object.assign(input.mandate, extra); return compile(input, { standingBatch: true }); };
  const plain = compiled(100000).renderedBriefs.exec.length, result = compiled(plain + margin, { heldFindings: held });
  return { ...result, plain, exec: result.renderedBriefs?.exec };
}
// US-01 is rejected and US-02, which depends on it, is held with it; US-09 is rejected in the same batch and has no part in either.
async function heldDependency(t) {
  const f = live(t), { open } = await runBatch(f, [...sharedBatch(), ticket('US-09', ['src/list/c.js'], SENSITIVE)], { ...sharedWork, 'src/list/c.js': '// c\n' });
  const made = f.brief('security');
  assert.equal(f.judge('security', transcriptOf(f, made, { report: failing(failing(reportOf(made), 'US-01', SECRET), 'US-09', SECRET) })).outcome, 'accepted');
  close(f, open.runId);
  return { f, runId: open.runId, patch: `reviews/held/${open.runId}/US-02.patch` };
}

test('a list with no room in the brief names the record, and the ticket, batch and id of each finding left out, the resumed work\'s only', async t => {
  const { f, runId, patch } = await heldDependency(t);
  assert.deepEqual(f.lines(FINDINGS_FILE).map(line => line.ticket), ['US-01', 'US-09']);
  for (const legacy of [false, true]) {
    if (legacy) rmSync(join(f.root, FINDINGS_FILE));
    const held = heldFor(f, patch), named = legacy ? `reviews/tickets.jsonl US-01@${runId}` : `${FINDINGS_FILE} US-01@${runId}: S-US-01-1`;
    for (const margin of legacy ? [200] : [200, 610]) {
      const { exec, plain, errors } = compiledFor(held, margin);
      assert.equal(errors, undefined, JSON.stringify(errors));
      assert.ok(exec.length <= plain + margin);
      assert.ok(exec.includes(named), `${margin} characters spare name ${named}`);
      assert.ok(!exec.includes('US-09'), 'the finding of a ticket the work has no part in is not named');
      assert.ok(!exec.split('\n').some(line => line.startsWith('{"reviewer"')));
    }
  }
});

test('ids that do not all fit are counted, then one sentence gives the count, the record and the resumed ticket, and with no room for it the brief is refused', async t => {
  const { f, runId, patch } = await heldDependency(t), [first, ...rest] = f.lines(FINDINGS_FILE);
  writeFileSync(join(f.root, FINDINGS_FILE), [...Array.from({ length: 30 }, (_, i) => ({ ...first, id: `S-US-01-${i + 1}` })), ...rest].map(line => JSON.stringify(line) + '\n').join(''));
  const held = heldFor(f, patch), some = compiledFor(held, 300), last = compiledFor(held, 160), none = compiledFor(held, 20);
  const ids = some.exec.match(/S-US-01-\d+/g);
  assert.ok(ids.length > 1 && ids.length < 30);
  assert.ok(some.exec.includes(`${30 - ids.length} more`), 'the rest are counted');
  assert.match(last.exec, new RegExp(`30 review findings .*US-02@${runId}.*reviews/findings\\.jsonl`));
  assert.ok(!last.exec.includes('S-US-01-1'));
  assert.equal(none.errors?.[0].code, 'BRIEF_LIMIT_EXCEEDED');
  assert.match(none.errors[0].reason, /characters of it name the review findings that held the work it resumes/);
  assert.ok(none.errors[0].briefChars.exec > none.plain + 20);
});

test('a record of more findings than any brief can list gives the newest of them and counts the others', async t => {
  const f = live(t), one = await heldOnce(f, () => sealFailing(f, 'security', 'US-01', SECRET)), [kept] = f.lines(FINDINGS_FILE), long = '"'.repeat(300);
  const many = Array.from({ length: 1400 }, (_, i) => ({ ...kept, id: `S-US-01-${i + 1}`, summary: long, closure: long, at: new Date(Date.UTC(2026, 0, 1) + i * 1000).toISOString() }));
  writeFileSync(join(f.root, FINDINGS_FILE), many.map(line => JSON.stringify(line) + '\n').join(''));
  const { exec, errors, heldFindings: counts } = compiledFor(heldFor(f, one.held), 3000);
  assert.equal(errors, undefined, JSON.stringify(errors));
  assert.equal(counts.shown + counts.leftOut, 1400);
  assert.ok(exec.includes(`${counts.leftOut} of the 1400 findings are not shown`));
  const shown = exec.split('\n').filter(line => line.startsWith('{"reviewer"')).map(line => Number(JSON.parse(line).id.split('-').at(-1)));
  assert.ok(shown.length > 0 && shown.every(n => n > 1300), `the newest are shown: ${shown}`);
});

test('a record is read as data: text is one bounded line, a field that is not text is dropped, and a line that is no object is skipped', async t => {
  const f = live(t), one = await heldOnce(f, () => sealFailing(f, 'security', 'US-01', SECRET)), [kept] = f.lines(FINDINGS_FILE);
  const written = entries => writeFileSync(join(f.root, FINDINGS_FILE), entries.map(entry => JSON.stringify(entry) + '\n').join(''));
  written([5, 'text', ['list'], { ...kept, summary: `a\nb${'s'.repeat(5000)}`, closure: { do: 'this' }, rule: ['r'], file: 7, line: 'three', rationale: { reason: { say: 'so' } } },
    { ...kept, id: { a: 1 }, summary: 9, closure: `c\u2028${'c'.repeat(5000)}`, contested: 'kept', rationale: { reason: `w\nw${'w'.repeat(5000)}` } }]);
  const [first, second, ...more] = linesOf(heldFor(f, one.held)), base = { reviewer: 'security', ticket: 'US-01', batch: one.runId };
  assert.deepEqual(more, []);
  assert.deepEqual(first, { ...base, id: 'S-US-01-1', summary: `a?b${'s'.repeat(297)}`, result: 'accepted-by-author', author: 'accepted' });
  assert.deepEqual(second, { ...base, rule: SECRET, file: PATH, line: 3, closure: `c?${'c'.repeat(298)}`, result: 'accepted-by-author', author: 'contested', lastWord: `w?w${'w'.repeat(997)}` });
});

test('text of a record that starts with blank space reaches the worker without it, so that the bound cuts none of what was said', async t => {
  const f = live(t), one = await heldOnce(f, () => sealFailing(f, 'security', 'US-01', SECRET)), [kept] = f.lines(FINDINGS_FILE), blank = ' '.repeat(1000);
  writeFileSync(join(f.root, FINDINGS_FILE), JSON.stringify({ ...kept, summary: `${blank}said`, closure: `${blank}do this`, contested: 'kept', rationale: { reason: `${blank}because` } }) + '\n');
  const [{ summary, closure, lastWord }] = linesOf(heldFor(f, one.held));
  assert.deepEqual([summary, closure, lastWord], ['said', 'do this', 'because']);
});

test('an identifier of a record longer than its bound is left out of the worker\'s list, not cut into the same text as another', async t => {
  const f = live(t), one = await heldOnce(f, () => sealFailing(f, 'security', 'US-01', SECRET)), [kept] = f.lines(FINDINGS_FILE);
  const written = entries => writeFileSync(join(f.root, FINDINGS_FILE), entries.map(entry => JSON.stringify(entry) + '\n').join(''));
  const over = n => ({ ...kept, id: `${'i'.repeat(300)}${n}`, rule: `${'r'.repeat(300)}${n}`, file: `${'f'.repeat(512)}${n}` }), base = secretIn(one.runId), { id, rule, file, ...rest } = base;
  written([over(1), over(2)]);
  const long = heldFor(f, one.held);
  assert.deepEqual(linesOf(long), [rest, rest]); assert.deepEqual(long.findings.map(entry => entry.id), [null, null]);
  const most = { id: 'i'.repeat(300), rule: 'r'.repeat(300), file: 'f'.repeat(512) };
  written([{ ...kept, ...most }]);
  const fits = heldFor(f, one.held);
  assert.deepEqual(linesOf(fits), [{ ...base, ...most }]); assert.equal(fits.findings[0].id, most.id);
});

test('a finding whose text was cut at a space reaches the reviewer and the worker as it is recorded', async t => {
  const cutAtSpace = `${'c'.repeat(299)} and more`, f = live(t);
  const one = await heldOnce(f, () => { const made = f.brief('security'); assert.equal(f.judge('security', transcriptOf(f, made, { report: failing(reportOf(made), 'US-01', SECRET, { risk: cutAtSpace, closure: cutAtSpace }) })).outcome, 'accepted'); });
  const [{ summary, closure }] = f.lines(FINDINGS_FILE);
  assert.deepEqual([summary, closure], [cutAtSpace.slice(0, 300), cutAtSpace.slice(0, 300)]);
  const { open } = await resumeIn(f, 'US-02', one.held), expected = secretIn(one.runId, { summary, closure }), { reviewer, author, ...own } = expected;
  assert.deepEqual(workerFindings(open), [expected]);
  assert.ok(f.brief('security').brief.split('\n').includes(JSON.stringify(own)), 'the reviewer\'s line holds the text as written');
});

test('the brief of a ticket that resumes nothing is the one compiled without the findings field, in a team whose record holds findings', async t => {
  const f = live(t);
  await heldOnce(f, () => sealFailing(f, 'security', 'US-01', SECRET));
  const own = ticket('US-03', ['src/list/b.js']), head = git(f.product, 'rev-parse', 'HEAD').trim(), { open } = await runBatch(f, [own], { 'src/list/b.js': '// b\n' });
  const { profile, limits, productRoot } = liveTeam(f.kit, f.root), { plan: [{ brief, verifierBrief, agentType, verifierAgentType }] } = open.args;
  const input = inputOf(own, { batch: batchOf(own), profile, limits, productRoot, wrappers: { exec: agentType, check: verifierAgentType, guard: 'g' }, product: { head }, searchScript: searchScriptOf(f.kit), allPaths: own.paths, gitCommands: [], rules: workerRules(f.root) });
  assert.ok(!Object.hasOwn(input.mandate, 'heldFindings'));
  const { exec, check } = compile(input, { standingBatch: true }).renderedBriefs;
  assert.deepEqual([brief, verifierBrief].map(bytesDigest), [exec, check].map(bytesDigest));
  assert.ok(!/\n\nThe following canonical JSON is task data/.test(brief), 'an absent section leaves no empty line');
});
