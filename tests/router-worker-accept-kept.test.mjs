// ADR 0012, decisions 9 and 10, amendment of 2026-12-26: after the second answer the PM accepts a contested HIGH finding the
// reviewer kept, or left unanswered, with --accept; one it does not name goes to the owner.
import test from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { refusal, reportOf, findingOf } from './fixtures/router-worker/review.mjs';
import { sealedReview, contest, answerOf, continueWith, SECRET } from './fixtures/router-worker/dialogue.mjs';
import { FINDINGS_FILE, readFindings } from '../src/findings/record.mjs';
import { finalTickets } from '../src/router-worker/review-dialogue.mjs';
import { registerAtSettle } from '../src/router-worker/settle-findings.mjs';

const said = (id, answer, reason = `the reviewer ${answer} it`) => ({ id, answer, reason });
const verdicts = judged => judged.tickets.map(item => [item.id, item.verdict]);
const results = s => s.findings().map(line => [line.id, line.result]);
const HELD = [['US-01', 'held-for-owner'], ['US-02', 'passed']], REJECTED = [['US-01', 'rejected'], ['US-02', 'passed']];
const nothingForOwner = s => { assert.deepEqual(s.todos(), []); assert.deepEqual(s.f.lines('reviews/escalations.jsonl'), []); };
async function answered(t, answers, { high = [['US-01', SECRET]], fresh = () => [] } = {}) {
  const s = await sealedReview(t, { high }), objected = s.object({ contested: answers.map(entry => contest(entry.id)) });
  assert.equal(objected.errors, undefined, JSON.stringify(objected.errors));
  continueWith(s.transcript, objected.message, answerOf(objected, answers, fresh(s)));
  return { ...s, objected };
}

test('a kept finding the PM accepts rejects its ticket, leaves nothing for the owner, and its record shows the dispute', async t => {
  const s = await answered(t, [said('S-US-01-1', 'kept')]), judged = s.answer(['s-us-01-1']);
  assert.equal(judged.errors, undefined, JSON.stringify(judged.errors));
  assert.deepEqual(verdicts(judged), REJECTED);
  nothingForOwner(s);
  const [line] = s.findings();
  assert.deepEqual([line.id, line.result, line.contested], ['S-US-01-1', 'accepted-by-author', 'kept']);
  assert.deepEqual(line.rationale, { summary: 'the token leaks with the source', reason: 'the reviewer kept it', transcript: { file: s.first.transcript.file, digest: s.first.transcript.digest } });
  assert.deepEqual(s.f.lines('reviews/tickets.jsonl').map(entry => [entry.ticket, entry.outcome]), [['US-01', 'rejected']]);
  assert.match(s.f.ledger(), /FINAL \(second-answer\): passed US-02; rejected US-01; held for the owner none; findings accepted by the author S-US-01-1, withdrawn none, lowered none, escalated none/);
  assert.equal(s.f.resolve().errors, undefined);
  assert.deepEqual(s.f.commit().held.map(entry => [entry.ticket, entry.reason]), [['US-01', 'rejected']]);
});

test('a kept finding the PM does not name is escalated, and its record carries no new field', async t => {
  const s = await answered(t, [said('S-US-01-1', 'kept')]);
  assert.deepEqual(verdicts(s.answer()), HELD);
  const [line] = s.findings();
  assert.equal(line.result, 'escalated'); assert.equal('contested' in line, false);
  assert.equal(s.todos().length, 1); assert.equal(s.f.lines('reviews/escalations.jsonl').length, 1);
});

test('on one ticket an accepted finding beside one not named holds for the owner; both accepted reject it', async t => {
  for (const [accept, verdict, todos] of [[['S-US-01-1'], 'held-for-owner', 1], [['S-US-01-1', 'S-US-01-2'], 'rejected', 0]]) {
    const s = await answered(t, [said('S-US-01-1', 'kept'), said('S-US-01-2', 'kept')], { high: [['US-01', SECRET], ['US-01', SECRET]] });
    assert.deepEqual(verdicts(s.answer(accept)), [['US-01', verdict], ['US-02', 'passed']]);
    assert.deepEqual(results(s), [['S-US-01-1', 'accepted-by-author'], ['S-US-01-2', accept.length === 2 ? 'accepted-by-author' : 'escalated']]);
    assert.equal(s.todos().length, todos);
  }
});

test('one list names a kept finding and a new one of the second answer', async t => {
  const s = await answered(t, [said('S-US-01-1', 'kept')], { fresh: ({ made }) => [findingOf(reportOf(made), 'US-02', SECRET, 1)] });
  assert.deepEqual(verdicts(s.answer(['S-US-01-1', 'S-US-02-1'])), [['US-01', 'rejected'], ['US-02', 'rejected']]);
  nothingForOwner(s);
});

test('a contested finding with no usable second answer can be accepted: the answer invalid, the continuation refused, or none came', async t => {
  const cases = [
    ['invalid', (s, objected) => { continueWith(s.transcript, objected.message, answerOf(objected, [])); return s.answer(['S-US-01-1']); }, /^invalid: ANSWER_MISSING/],
    ['refused', (s, objected) => { continueWith(s.transcript, `${objected.message}\nmore`, answerOf(objected, [said('S-US-01-1', 'withdrawn')])); return s.answer(['S-US-01-1']); }, /^continuation refused: /],
    ['absent', s => s.f.noAnswer('security', 'the reviewer agent was gone', ['S-US-01-1']), /^absent: the reviewer agent was gone/],
  ];
  for (const [why, judge, reason] of cases) await t.test(why, async t => {
    const s = await sealedReview(t), judged = judge(s, s.object({ contested: [contest('S-US-01-1')] }));
    assert.equal(judged.errors, undefined, JSON.stringify(judged.errors));
    assert.equal(judged.finalizes, 'no-second-answer');
    assert.deepEqual(verdicts(judged), REJECTED);
    nothingForOwner(s);
    const [line] = s.findings();
    assert.deepEqual([line.result, line.contested], ['accepted-by-author', 'unanswered']); assert.match(line.rationale.reason, reason);
  });
});

test('--accept refuses a finding withdrawn, lowered, not contested or unknown, records nothing, and shows the answers', async t => {
  const high = [['US-01', SECRET], ['US-01', SECRET], ['US-01', SECRET], ['US-01', SECRET]];
  const s = await answered(t, [said('S-US-01-1', 'withdrawn'), said('S-US-01-2', 'lowered'), said('S-US-01-3', 'kept')], { high });
  for (const id of ['S-US-01-1', 'S-US-01-2', 'S-US-01-4', 'S-US-09-1']) {
    const { reason } = refusal(s.answer(['S-US-01-3', id]));
    assert.match(reason, new RegExp(`^--accept ${id}: .*nothing was recorded`)); assert.match(reason, /S-US-01-1 withdrawn: the reviewer withdrawn it/);
  }
  assert.deepEqual(s.findings(), []);
  assert.deepEqual(verdicts(s.answer(['S-US-01-3'])), REJECTED);
});

const refusedAsAnswered = (s, accept) => {
  const before = s.f.read('rw-batch-reviews.json'), { reason } = refusal(s.f.noAnswer('security', 'the reviewer timed out', accept));
  assert.match(reason, /valid second answer.*nothing was recorded/); assert.ok(reason.includes(`rw-batch.mjs review --reviewer security --transcript ${s.first.transcript.file} --instance <instance-root>`), reason);
  assert.equal(s.f.read('rw-batch-reviews.json'), before); assert.deepEqual(s.findings(), []);
};
for (const word of ['withdrawn', 'lowered', 'kept']) test(`--no-answer is refused while the transcript holds a valid second answer (${word}), with and without --accept, and judging holds the ticket of its new HIGH`, async t => {
  const s = await answered(t, [said('S-US-01-1', word)], { fresh: ({ made }) => [findingOf(reportOf(made), 'US-02', SECRET, 1)] });
  refusedAsAnswered(s, undefined);
  refusedAsAnswered(s, ['S-US-01-1']);
  assert.deepEqual(verdicts(s.answer()), [['US-01', word === 'kept' ? 'held-for-owner' : 'passed'], ['US-02', 'held-for-owner']]);
});

test('--no-answer is refused once a reply arrives after the wait for it was given up', async t => {
  const s = await sealedReview(t), objected = s.object({ contested: [contest('S-US-01-1')] });
  continueWith(s.transcript, objected.message, undefined);
  assert.match(refusal(s.answer()).reason, /has not answered the objection/);
  appendFileSync(s.transcript, JSON.stringify({ type: 'assistant', message: { id: 'msg_late', role: 'assistant', content: [{ type: 'text', text: `\`\`\`json\n${JSON.stringify(answerOf(objected, [said('S-US-01-1', 'withdrawn')]))}\n\`\`\`` }] } }) + '\n');
  refusedAsAnswered(s, ['S-US-01-1']);
  assert.deepEqual(verdicts(s.answer()), [['US-01', 'passed'], ['US-02', 'passed']]);
});

test('--no-answer records no answer while the reviewer has not replied, its reply is invalid, or its transcript is gone', async t => {
  for (const [why, write] of [['no reply', (s, objected) => continueWith(s.transcript, objected.message, undefined)],
    ['invalid', (s, objected) => continueWith(s.transcript, objected.message, answerOf(objected, []))],
    ['gone', s => rmSync(s.transcript)]]) {
    const s = await sealedReview(t); write(s, s.object({ contested: [contest('S-US-01-1')] }));
    assert.deepEqual(verdicts(s.f.noAnswer('security', 'the reviewer timed out')), HELD, why);
  }
});

test('--accept on a review with no objection is refused with --no-answer as with a transcript, and no attempt is counted', async t => {
  const s = await sealedReview(t), before = s.f.read('rw-batch-reviews.json');
  assert.ok(refusal(s.f.noAnswer('security', 'gone', ['S-US-01-1'])));
  s.f.brief('architect', ['US-01']);
  assert.match(refusal(s.f.noAnswer('architect', 'gone', ['A-US-01-1'])).reason, /this review has no objection/);
  assert.equal(s.f.read('rw-batch-reviews.json'), before);
});

test('the command line takes --accept beside --no-answer', async t => {
  const s = await sealedReview(t); s.object({ contested: [contest('S-US-01-1')] });
  const run = spawnSync(process.execPath, [fileURLToPath(new URL('../scripts/rw-batch.mjs', import.meta.url)), 'review', '--no-answer', 'gone', '--accept', 'S-US-01-1', '--reviewer', 'security', '--instance', s.f.root], { encoding: 'utf8', cwd: join(s.f.root) });
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(verdicts(JSON.parse(run.stdout)), REJECTED);
});

test('judging prints one bounded line per contested finding, and the objection says how a kept one is accepted', async t => {
  const s = await answered(t, [said('S-US-01-1', 'kept', 'x'.repeat(900)), said('S-US-02-1', 'withdrawn')], { high: [['US-01', SECRET], ['US-02', SECRET]] });
  assert.match(s.objected.next, /--accept <id>/);
  const { answers } = s.answer(['S-US-01-1']);
  assert.equal(answers.length, 2);
  assert.match(answers[0], /^S-US-01-1 kept: x+$/); assert.ok(answers[0].length < 250, String(answers[0].length));
  assert.equal(answers[1], 'S-US-02-1 withdrawn: the reviewer withdrawn it');
  assert.equal('answers' in JSON.parse(s.f.read('rw-batch-reviews.json')).entries.at(-1), false, 'the exchange is shown, not recorded');
});

test('an answer line is bounded whatever the length of a finding id, and --accept takes the exact id', async t => {
  const n = '9'.repeat(2200), id = `S-US-02-${n}`, s = await answered(t, [said('S-US-01-1', 'withdrawn')], { fresh: ({ made }) => [findingOf(reportOf(made), 'US-02', SECRET, n)] });
  const { reason } = refusal(s.answer(['S-US-01-1']));
  assert.ok(reason.length < 1000, String(reason.length));
  assert.ok(refusal(s.answer([`${id}1`])).reason.length < 1000);
  const judged = s.answer([id]);
  assert.deepEqual(verdicts(judged), [['US-01', 'passed'], ['US-02', 'rejected']]);
  assert.match(judged.answers[1], /^S-US-02-9+\.\.\. new HIGH: /); assert.ok(judged.answers[1].length < 400, String(judged.answers[1].length));
});

test('settle names an accepted kept finding as a rejection, as one never contested', async t => {
  const s = await answered(t, [said('S-US-01-1', 'kept')], { high: [['US-01', SECRET], ['US-02', SECRET]] });
  s.answer(['S-US-01-1']);
  assert.equal(registerAtSettle({ instance: s.f.root, runId: s.open.runId, batch: null, after: null }).added, 2);
  const [kept, plain] = readFindings(s.f.root).items.map(item => item.title);
  assert.match(kept, /security rejected US-01 on S-US-01-1/); assert.match(plain, /security rejected US-02 on S-US-02-1/);
});

test('with no accept list the results are those recorded before the choice was there', () => {
  const finding = id => ({ id, ticket: 'US-01', summary: 'a risk' }), transcript = { file: 'a.jsonl', digest: 'sha256:0' };
  const first = { runId: 'r', reviewer: 'security', briefAttempt: 1, tickets: [{ id: 'US-01', verdict: 'rejected', low: 0, findings: ['S-1', 'S-2', 'S-3'].map(finding) }] };
  const [item] = finalTickets(first, { contested: ['S-1', 'S-2'], answers: [said('S-1', 'kept')], missing: { 'S-2': 'not obtained: stopped' }, transcript });
  assert.deepEqual(item, { id: 'US-01', verdict: 'held-for-owner', low: 0, findings: [
    { ...finding('S-1'), result: 'escalated', rationale: { summary: 'a risk', reason: 'the reviewer kept it', transcript } },
    { ...finding('S-2'), result: 'escalated', rationale: { summary: 'a risk', reason: 'not obtained: stopped', transcript } },
    { ...finding('S-3'), result: 'accepted-by-author' }] });
});
