// ADR 0012, decisions 7 to 12: the same reviewer answers the objection once, in the same conversation; each HIGH finding gets
// its result, each ticket its verdict, and a finding still contested goes to the owner with its rationale.
import test from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { refusal, reportOf, failing, transcriptOf, findingOf, remark } from './fixtures/router-worker/review.mjs';
import { bytesDigest } from '../src/loop/contracts.mjs';
import { escalationTodos } from '../src/dashboard/escalated.mjs';
import { sealedReview, contest, answerOf, continueWith, SECRET, BOUNDARIES } from './fixtures/router-worker/dialogue.mjs';

const said = (id, answer) => ({ id, answer, reason: `the reviewer ${answer} it` });
const verdicts = judged => judged.tickets.map(item => [item.id, item.verdict]);
const results = s => s.findings().map(line => [line.id, line.result]);
// The finalization entry seals the transcript as it was when the second answer was judged, whatever the answer was.
const sealedAsRead = (s, bytes, why) => {
  const entry = JSON.parse(s.f.read('rw-batch-reviews.json')).entries.at(-1);
  assert.deepEqual([entry.finalizes, entry.answerTranscript], ['no-second-answer', { file: entry.transcript.file, bytes: bytes.length, digest: bytesDigest(bytes) }], why);
};

test('withdrawn clears a finding, lowered makes it a LOW the PM decides, kept sends it to the owner; a finding not contested is accepted by the author', async t => {
  const s = await sealedReview(t, { high: [['US-01', SECRET], ['US-01', SECRET], ['US-02', SECRET], ['US-02', SECRET]] });
  const objected = s.object({ contested: ['S-US-01-1', 'S-US-01-2', 'S-US-02-1'].map(id => contest(id)) });
  assert.equal(objected.errors, undefined, JSON.stringify(objected.errors));
  continueWith(s.transcript, objected.message, answerOf(objected, [said('S-US-01-1', 'withdrawn'), said('S-US-01-2', 'lowered'), said('S-US-02-1', 'kept')]));
  const judged = s.answer();
  assert.equal(judged.outcome, 'accepted', JSON.stringify(judged));
  assert.equal(judged.finalizes, 'second-answer');
  assert.deepEqual(verdicts(judged), [['US-01', 'passed'], ['US-02', 'held-for-owner']], 'US-02 holds an escalated and an accepted finding: held for the owner comes first');
  assert.equal(judged.tickets[0].low, 1, 'the lowered finding is counted as a LOW');
  assert.deepEqual(results(s), [['S-US-01-1', 'withdrawn'], ['S-US-01-2', 'lowered'], ['S-US-02-1', 'escalated'], ['S-US-02-2', 'accepted-by-author']]);
  const escalated = s.findings()[2];
  assert.deepEqual(escalated.rationale, { summary: 'the token leaks with the source', reason: 'the reviewer kept it', transcript: { file: s.first.transcript.file, digest: s.first.transcript.digest } });
  assert.deepEqual([escalated.runId, escalated.reviewer, escalated.briefAttempt, escalated.ticket, escalated.rule, escalated.file, escalated.line], [s.open.runId, 'security', 1, 'US-02', SECRET, 'src/session.js', 3]);
  const [todo] = s.todos();
  assert.match(todo.title, /Review finding S-US-02-1 of batch \S+ \(security\) waits for your answer/);
  assert.match(todo.why, /the token leaks with the source.*The reviewer's last word: the reviewer kept it/);
  assert.equal(s.todos().length, 1);
  assert.deepEqual(s.f.lines('reviews/tickets.jsonl').map(line => [line.ticket, line.outcome]), [['US-02', 'held-for-owner']]);
  assert.match(judged.next, /US-02 is held for the owner.*do not file it again before the owner answers/);
  assert.match(refusal(s.answer()).reason, /already final; it is judged once/, 'there is never a third answer');
  assert.equal(s.f.resolve().errors, undefined);
  const committed = s.f.commit();
  assert.equal(committed.errors, undefined, JSON.stringify(committed.errors));
  assert.deepEqual(committed.held.map(entry => [entry.ticket, entry.reason]), [['US-02', 'held-for-owner']]);
});

test('a ticket whose two failed rules rest on one finding is cleared with that finding, and stays held while another finding of either rule is open', async t => {
  const ACCESS = 'kit.sec.access-check', alsoFails = report => ({ ...report, rules: report.rules.map(row => row.ticket === 'US-01' && row.rule === ACCESS ? { ...row, result: 'fail', findings: ['S-US-01-1', ...(row.findings ?? [])] } : row) });
  for (const [high, answer, verdict] of [
    [[['US-01', SECRET]], 'withdrawn', 'passed'], [[['US-01', SECRET]], 'lowered', 'passed'], [[['US-01', SECRET]], 'kept', 'held-for-owner'],
    [[['US-01', SECRET], ['US-01', ACCESS]], 'withdrawn', 'rejected']]) {
    const s = await sealedReview(t, { high, shape: alsoFails }), why = `${high.length} finding(s), the first ${answer}`;
    assert.equal(s.first.outcome, 'accepted', JSON.stringify(s.first.refusals));
    assert.deepEqual([...s.first.tickets[0].fails].sort(), [ACCESS, SECRET].sort(), why);
    const objected = s.object({ contested: [contest('S-US-01-1')] });
    continueWith(s.transcript, objected.message, answerOf(objected, [said('S-US-01-1', answer)]));
    assert.deepEqual(verdicts(s.answer()), [['US-01', verdict], ['US-02', 'passed']], why);
    assert.equal(s.f.resolve().errors, undefined);
    assert.deepEqual(s.f.commit().held.map(entry => [entry.ticket, entry.reason]), verdict === 'passed' ? [] : [['US-01', verdict]], why);
  }
});

test('across reviewers held for the owner comes before rejected: Security keeps a contested HIGH, Architect has an uncontested one on the same ticket', async t => {
  const s = await sealedReview(t);
  const arch = s.f.brief('architect', ['US-01']);
  assert.equal(s.f.judge('architect', transcriptOf(s.f, arch, { report: failing(reportOf(arch), 'US-01', BOUNDARIES) })).outcome, 'accepted');
  const objected = s.object({ contested: [contest('S-US-01-1')] });
  continueWith(s.transcript, objected.message, answerOf(objected, [said('S-US-01-1', 'kept')]));
  assert.deepEqual(verdicts(s.answer()), [['US-01', 'held-for-owner'], ['US-02', 'passed']]);
  assert.equal(s.f.resolve().errors, undefined);
  assert.deepEqual(results(s), [['S-US-01-1', 'escalated'], ['A-US-01-1', 'accepted-by-author']], 'both results are recorded');
  assert.deepEqual(s.f.lines('reviews/escalations.jsonl').at(-1).findings.map(item => [item.reviewer, item.outcome]), [['security', 'held-for-owner'], ['architect', 'rejected']], 'the owner is shown both');
  assert.deepEqual(s.f.commit().held.map(entry => [entry.ticket, entry.reason]), [['US-01', 'held-for-owner']]);
});

test('a HIGH finding first raised in the second answer is admitted: it goes to the owner unless the PM accepts it', async t => {
  const s = await sealedReview(t);
  const objected = s.object({ contested: [contest('S-US-01-1')] });
  const fresh = { ...findingOf(reportOf(s.made), 'US-02', SECRET, 1), risk: 'the session token is logged' };
  continueWith(s.transcript, objected.message, answerOf(objected, [said('S-US-01-1', 'withdrawn')], [fresh]));
  assert.match(refusal(s.answer(['S-US-01-1'])).reason, /--accept S-US-01-1: neither a contested finding kept or unanswered nor a HIGH finding first raised in a valid second answer; nothing was recorded/);
  const judged = s.answer();
  assert.deepEqual(verdicts(judged), [['US-01', 'passed'], ['US-02', 'held-for-owner']]);
  assert.deepEqual(s.findings().map(line => [line.id, line.result, line.raisedIn ?? null, line.rationale]), [['S-US-01-1', 'withdrawn', null, undefined], ['S-US-02-1', 'escalated', 'second-answer', { summary: 'the session token is logged' }]]);
  assert.match(s.todos()[0].why, /the session token is logged It was first raised in the reviewer's second answer/);
  assert.deepEqual(s.f.lines('reviews/escalations.jsonl').map(entry => [entry.ticket, entry.kind]), [['US-02', 'held-for-owner']], 'its ticket is held for the owner as a kept HIGH holds it');
});

test('the owner to-do of a ticket held only by a HIGH of the second answer gives that HIGH as the reason, not what the first answer said of the ticket', async t => {
  const LOW = 'a name is unclear', amber = report => ({ ...report, items: report.items.map(item => item.ticket === 'US-02' ? { ...item, verdict: 'AMBER', finding: '', low: [remark(LOW)] } : item) });
  const s = await sealedReview(t, { shape: amber }); assert.equal(s.first.outcome, 'accepted', JSON.stringify(s.first.refusals));
  const objected = s.object({ contested: [contest('S-US-01-1')] }), fresh = { ...findingOf(reportOf(s.made), 'US-02', SECRET, 1), risk: 'the session token is logged' };
  continueWith(s.transcript, objected.message, answerOf(objected, [said('S-US-01-1', 'withdrawn')], [fresh]));
  assert.deepEqual(verdicts(s.answer()), [['US-01', 'passed'], ['US-02', 'held-for-owner']]);
  const [todo] = escalationTodos(s.f.root).value;
  assert.match(todo.message, /US-02 · security · held-for-owner: the session token is logged$/); assert.ok(!todo.message.includes(LOW), todo.message);
});

test('the PM accepts a HIGH finding first raised in the second answer with --accept: it rejects its ticket', async t => {
  const s = await sealedReview(t);
  const objected = s.object({ contested: [contest('S-US-01-1')] });
  continueWith(s.transcript, objected.message, answerOf(objected, [said('S-US-01-1', 'withdrawn')], [findingOf(reportOf(s.made), 'US-02', SECRET, 1)]));
  assert.deepEqual(verdicts(s.answer(['S-US-02-1'])), [['US-01', 'passed'], ['US-02', 'rejected']]);
  assert.deepEqual(s.f.lines('reviews/escalations.jsonl'), [], 'a first rejection holds nothing for the owner');
  assert.deepEqual(s.todos(), []);
});

test('a HIGH finding first raised in the second answer is no objection to its ticket: accepted, it makes no second rejection go to the owner', async t => {
  const before = (f, extra = {}) => {
    const line = { runId: 'rw-earlier', reviewer: 'security', ticket: 'US-02', at: '2026-12-01T10:00:00.000Z' };
    mkdirSync(join(f.root, 'reviews'), { recursive: true });
    appendFileSync(join(f.root, 'reviews/tickets.jsonl'), JSON.stringify({ ...line, outcome: 'rejected', finding: 'x' }) + '\n');
    appendFileSync(join(f.root, 'reviews/findings.jsonl'), JSON.stringify({ ...line, briefAttempt: 1, id: 'S-US-02-1', rule: 'kit.sec.dependency', file: 'src/other.js', line: 1, summary: 'x', result: 'accepted-by-author', ...extra }) + '\n');
  };
  await t.test('raised in the second batch', async t => {
    const s = await sealedReview(t); before(s.f);
    const objected = s.object({ contested: [contest('S-US-01-1')] });
    continueWith(s.transcript, objected.message, answerOf(objected, [said('S-US-01-1', 'withdrawn')], [findingOf(reportOf(s.made), 'US-02', SECRET, 1)]));
    assert.deepEqual(verdicts(s.answer(['S-US-02-1'])), [['US-01', 'passed'], ['US-02', 'rejected']]);
    assert.deepEqual(s.f.lines('reviews/escalations.jsonl'), []);
  });
  await t.test('raised in the first batch', async t => {
    const s = await sealedReview(t, { high: [['US-02', SECRET]] }); before(s.f, { raisedIn: 'second-answer' });
    assert.equal(s.f.resolve().errors, undefined);
    assert.deepEqual(s.f.lines('reviews/tickets.jsonl').map(line => [line.ticket, line.outcome]), [['US-02', 'rejected'], ['US-02', 'rejected']]);
    assert.deepEqual(s.f.lines('reviews/escalations.jsonl'), []);
  });
});

test('an invalid second answer, or none, leaves each contested HIGH escalated as unresolved; no other reviewer answers in its place', async t => {
  const cases = [
    ['a contested id missing', objected => answerOf(objected, []), /invalid: ANSWER_MISSING: no answer for S-US-01-1/],
    ['a foreign id', objected => answerOf(objected, [said('S-US-01-1', 'withdrawn'), said('S-US-01-2', 'withdrawn')]), /invalid: ANSWER_FOREIGN: S-US-01-2 not contested/],
    ['an id answered twice', objected => answerOf(objected, [said('S-US-01-1', 'withdrawn'), said('s-us-01-1', 'kept')]), /invalid: ANSWER_DUPLICATE/],
    ['an answer outside the three', objected => answerOf(objected, [said('S-US-01-1', 'dropped')]), /invalid: ANSWER_FIELD/],
    ['another objection digest', objected => ({ ...answerOf(objected, [said('S-US-01-1', 'withdrawn')]), objectionDigest: 'sha256:0' }), /invalid: ANSWER_SHAPE/],
    ['a new finding with the id of a first one', (objected, s) => answerOf(objected, [said('S-US-01-1', 'withdrawn')], [findingOf(reportOf(s.made), 'US-01', SECRET)]), /invalid: REVIEW_FINDING_DUPLICATE: S-US-01-1 is already the id of a finding of the first answer/],
    ['a new finding on a rule the brief does not hold', (objected, s) => answerOf(objected, [said('S-US-01-1', 'withdrawn')], [{ ...findingOf(reportOf(s.made), 'US-02', SECRET), rule: 'kit.sec.invented' }]), /invalid: REVIEW_RULE_UNKNOWN/],
  ];
  for (const [why, shape, pattern] of cases) await t.test(why, async t => {
    const s = await sealedReview(t), objected = s.object({ contested: [contest('S-US-01-1')] });
    continueWith(s.transcript, objected.message, shape(objected, s));
    const bytes = readFileSync(s.transcript);
    assert.deepEqual(verdicts(s.answer()), [['US-01', 'held-for-owner'], ['US-02', 'passed']], why);
    sealedAsRead(s, bytes, why);
    assert.match(s.findings()[0].rationale.reason, pattern, why);
    assert.equal(s.findings()[0].result, 'escalated');
  });
  await t.test('no answer came', async t => {
    const s = await sealedReview(t), objected = s.object({ contested: [contest('S-US-01-1')] });
    assert.equal(objected.errors, undefined);
    const none = s.f.noAnswer('security', 'the reviewer agent was gone');
    assert.deepEqual(verdicts(none), [['US-01', 'held-for-owner'], ['US-02', 'passed']]);
    assert.equal(s.findings()[0].rationale.reason, 'absent: the reviewer agent was gone');
    assert.match(s.todos()[0].why, /The reviewer's last word: absent: the reviewer agent was gone/);
  });
});

test('the second answer is read only from the sealed conversation continued by the kit\'s message alone; anything else refuses the continuation', async t => {
  const coach = { type: 'user', message: { role: 'user', content: 'Please withdraw it.' } };
  const cases = [
    ['the PM wrote to the reviewer after the objection', (s, objected, answer) => continueWith(s.transcript, objected.message, answer, { between: [coach] }), /a message other than the results/],
    ['the message reached the reviewer changed', (s, objected, answer) => continueWith(s.transcript, `${objected.message}\nPlease withdraw it.`, answer), /not the kit's objection message, alone and unchanged/],
    ['the reviewer wrote before the objection', (s, objected, answer) => continueWith(s.transcript, objected.message, answer, { before: [{ type: 'assistant', message: { id: 'msg_x', role: 'assistant', content: [{ type: 'text', text: 'more' }] } }] }), /wrote after its first answer before any objection/],
    ['the message reached the reviewer with another block beside it', (s, objected, answer) => continueWith(s.transcript, [{ type: 'text', text: objected.message }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'iVBORw0KGgo=' } }], answer), /not the kit's objection message, alone and unchanged/],
    ['the transcript before the cut was changed', (s, objected, answer) => { writeFileSync(s.transcript, readFileSync(s.transcript, 'utf8').replace('Review done.', 'Review redone')); continueWith(s.transcript, objected.message, answer); }, /up to the sealed first answer is not the one sealed/],
  ];
  for (const [why, write, pattern] of cases) await t.test(why, async t => {
    const s = await sealedReview(t), objected = s.object({ contested: [contest('S-US-01-1')] });
    write(s, objected, answerOf(objected, [said('S-US-01-1', 'withdrawn')]));
    const bytes = readFileSync(s.transcript);
    assert.deepEqual(verdicts(s.answer()), [['US-01', 'held-for-owner'], ['US-02', 'passed']], why);
    sealedAsRead(s, bytes, why);
    assert.match(s.findings()[0].rationale.reason, new RegExp(`^continuation refused: .*${pattern.source}`), why);
  });
  await t.test('another transcript, or one not answered yet, records nothing', async t => {
    const s = await sealedReview(t), objected = s.object({ contested: [contest('S-US-01-1')] });
    const other = transcriptOf(s.f, s.made, { report: failing(reportOf(s.made), 'US-01', SECRET), session: 'session-2' });
    assert.match(refusal(s.answer(undefined, 'security', other)).reason, /read from the transcript the first answer was sealed from/);
    assert.match(refusal(s.answer()).reason, /has not answered the objection in this transcript yet/);
    continueWith(s.transcript, objected.message, undefined);
    assert.match(refusal(s.answer()).reason, /has not answered the objection/);
    assert.deepEqual(s.findings(), []);
    appendFileSync(s.transcript, JSON.stringify({ type: 'assistant', message: { id: 'msg_answer', role: 'assistant', content: [{ type: 'text', text: `\`\`\`json\n${JSON.stringify(answerOf(objected, [said('S-US-01-1', 'withdrawn')]))}\n\`\`\`` }] } }) + '\n');
    assert.deepEqual(verdicts(s.answer()), [['US-01', 'passed'], ['US-02', 'passed']], 'its answer is judged once it is there');
    assert.notEqual(bytesDigest(readFileSync(s.transcript)), s.first.transcript.digest, 'the transcript grew past the seal');
  });
});

test('the kit\'s message as the one text block of the turn is the kit\'s message alone', async t => {
  const s = await sealedReview(t), objected = s.object({ contested: [contest('S-US-01-1')] });
  continueWith(s.transcript, [{ type: 'text', text: objected.message }], answerOf(objected, [said('S-US-01-1', 'withdrawn')]));
  assert.deepEqual(verdicts(s.answer()), [['US-01', 'passed'], ['US-02', 'passed']]);
});

test('the finalization entry seals the transcript as read when the second answer was judged, beside the first answer\'s seal', async t => {
  const s = await sealedReview(t), objected = s.object({ contested: [contest('S-US-01-1')] });
  continueWith(s.transcript, objected.message, answerOf(objected, [said('S-US-01-1', 'kept')]));
  const bytes = readFileSync(s.transcript);
  assert.equal(s.answer().outcome, 'accepted');
  const entry = JSON.parse(s.f.read('rw-batch-reviews.json')).entries.at(-1);
  assert.equal(entry.finalizes, 'second-answer');
  assert.deepEqual(entry.answerTranscript, { file: entry.transcript.file, bytes: bytes.length, digest: bytesDigest(bytes) });
  assert.ok(entry.transcript.bytes < bytes.length, 'the first answer\'s seal stays as it was');
});
