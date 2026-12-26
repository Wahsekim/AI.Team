import { readFileSync, realpathSync } from 'node:fs';
import { bytesDigest, digest } from '../loop/contracts.mjs';
import { plain } from './batch-files.mjs';
import { Refusal } from './batch-record.mjs';
import { entriesOf, textOf, lastReportOf, checkFindings, said } from './review-judge.mjs';
import { finalize, firstOf } from './review-dialogue.mjs';
import { objectionHeading } from './review-objection.mjs';

// ADR 0012, decisions 7, 8 and 10: the second answer of the internal reviewer is read from the conversation its first answer was
// sealed from, continued with the kit's objection message. A seam for another reviewer's continuation is `continuedFrom`.
const ANSWERS = ['withdrawn', 'lowered', 'kept'];
const need = (condition, reason) => { if (!condition) throw new Refusal(reason); };
const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
const oneLine = text => typeof text === 'string' && Boolean(text.trim()) && !/[\r\n]/.test(text) && !/^<.*>$/.test(text.trim());
const NOT_YET = 'The reviewer has not answered the objection in this transcript yet; judge it once it has, or record that no answer came with review --no-answer "<reason>". Nothing was recorded';

// What follows the sealed cut of the transcript: { answer } or { said } for a final answer that holds no report, { refused } when
// the conversation is not the sealed one continued only by the kit's objection, the reviewer's tool calls and their results.
export function continuedFrom(bytes, { seal, objection, heading }) {
  const cut = seal.transcript.bytes;
  if (!(bytes.length >= cut && bytesDigest(bytes.subarray(0, cut)) === seal.transcript.digest)) return { refused: 'the transcript up to the sealed first answer is not the one sealed' };
  const turns = entriesOf(bytes.subarray(cut).toString('utf8')).filter(entry => entry.type === 'user' || entry.type === 'assistant');
  need(turns.length, NOT_YET);
  if (turns[0].type !== 'user') return { refused: 'the reviewer wrote after its first answer before any objection reached it' };
  const content = turns[0].message?.content, text = textOf(content).trim(), end = text.lastIndexOf('\nobjectionDigest: ');
  if (!((typeof content === 'string' || (Array.isArray(content) && content.length === 1 && content[0]?.type === 'text')) && text.startsWith(`${heading}\n`) && end !== -1 && text.slice(end + 1) === `objectionDigest: ${objection.objectionDigest}` && digest(text.slice(0, end)) === objection.objectionDigest))
    return { refused: 'the first message after the first answer is not the kit\'s objection message, alone and unchanged' };
  const rest = turns.slice(1);
  if (rest.some(entry => entry.type === 'user' && !(Array.isArray(entry.message?.content) && entry.message.content.length && entry.message.content.every(block => block?.type === 'tool_result'))))
    return { refused: 'a message other than the results of the reviewer\'s own tool calls reached the reviewer after the objection' };
  // The reviewer is still at work while its last message calls a tool other than the hand-back.
  const assistant = rest.filter(entry => entry.type === 'assistant' && Array.isArray(entry.message?.content)), lastId = assistant.at(-1)?.message.id;
  need(assistant.length && !assistant.filter(entry => entry.message.id === lastId).some(entry => entry.message.content.some(block => block?.type === 'tool_use' && block.name !== 'SubagentHandback')), NOT_YET);
  const { report, said: none } = lastReportOf(assistant);
  return report ? { answer: report } : { said: none };
}

// Decision 8: an answer for each contested id and only those, and new HIGH findings in the shape of decision 2.
export function invalidities(answer, { reviewer, objection, seal, brief }) {
  if (!(answer.schemaVersion === 1 && answer.reviewer === reviewer && answer.objectionDigest === objection.objectionDigest && Array.isArray(answer.answers) && Array.isArray(answer.findings)))
    return [`ANSWER_SHAPE: the answer is schemaVersion 1, reviewer ${reviewer}, objectionDigest ${objection.objectionDigest}, with the lists answers and findings`];
  const gaps = [], gap = (code, detail) => gaps.push(`${code}: ${detail}`), ids = answer.answers.map(entry => String(entry?.id));
  answer.answers.forEach((entry, i) => { if (!(typeof entry?.id === 'string' && ANSWERS.includes(entry.answer) && oneLine(entry.reason))) gap('ANSWER_FIELD', `answers[${i}] needs id, answer (${ANSWERS.join(', ')}) and one line of reason`); });
  const twice = ids.filter((id, i) => ids.findIndex(other => same(other, id)) !== i), foreign = ids.filter(id => !objection.contested.some(known => same(known, id)));
  const missing = objection.contested.filter(id => !ids.some(given => same(given, id)));
  if (twice.length) gap('ANSWER_DUPLICATE', `${twice.map(plain).join(', ')} answered more than once`);
  if (foreign.length) gap('ANSWER_FOREIGN', `${foreign.map(plain).join(', ')} not contested; answer only the contested ids`);
  if (missing.length) gap('ANSWER_MISSING', `no answer for ${missing.join(', ')}`);
  checkFindings(answer, reviewer, gap);
  for (const finding of answer.findings) {
    const name = plain(String(finding?.id));
    if (seal.high.some(id => same(id, finding?.id))) gap('REVIEW_FINDING_DUPLICATE', `${name} is already the id of a finding of the first answer`);
    if (!brief.tickets.some(item => same(item.id, finding?.ticket))) gap('REVIEW_FINDING_UNLINKED', `${name} names no ticket of the brief`);
    if (!brief.ruleIds.includes(finding?.rule)) gap('REVIEW_RULE_UNKNOWN', `${name} names a rule the brief does not hold`);
  }
  return gaps;
}

// Decision 10: an external reviewer's second answer is the continuation of its own thread, judged by review with no transcript.
const internalOnly = (kept, reviewer) => need(firstOf(kept, reviewer)?.provider !== 'codex', `${reviewer}'s first answer came from the external reviewer, whose second answer is the continuation review --object launched. Judge it with: rw-batch.mjs review --reviewer ${reviewer} --instance <instance-root>; nothing was recorded`);
// The HIGH findings first raised in a valid second answer.
export const addedOf = (answer, brief) => answer.findings.map(finding => ({ ticket: brief.tickets.find(item => same(item.id, finding.ticket)).id, id: finding.id, rule: finding.rule, file: said(finding.file, Infinity), line: finding.line, summary: said(finding.risk) }));
// Each contested finding with the reviewer's word, or `unanswered` and why, as finalTickets takes the second answer.
const wordsOf = (contested, { answers, missing = {}, unavailable }) => contested.map(id => {
  const answer = answers?.find(entry => same(entry.id, id));
  return { id, word: answer?.answer ?? 'unanswered', reason: answer?.reason ?? missing[id] ?? unavailable };
});
const SHOWN = 200;
export const shownAnswers = (contested, how) => wordsOf(contested, how).map(({ id, word, reason }) => `${id} ${word}: ${said(reason, SHOWN)}`)
  .concat((how.added ?? []).map(finding => `${finding.id} new HIGH: ${said(finding.summary, SHOWN)}`));
export const openIn = (contested, how) => wordsOf(contested, how).filter(({ word }) => ['kept', 'unanswered'].includes(word)).map(({ id }) => id);
// What the PM accepts with --accept: contested findings kept or unanswered, and HIGH findings first raised in a valid second answer.
export function acceptedOf(accept, contested, how) {
  const may = [...openIn(contested, how), ...(how.added ?? []).map(finding => finding.id)], stray = accept.filter(id => !may.some(known => same(known, id)));
  need(!stray.length, `--accept ${stray.map(plain).join(', ')}: neither a contested finding kept or unanswered nor a HIGH finding first raised in a valid second answer; nothing was recorded. The answers: ${shownAnswers(contested, how).join('; ')}`);
  return may.filter(id => accept.some(given => same(given, id)));
}

// `how`: the second answer as finalTickets takes it, with the PM's `accept` as it was given.
export const finish = (context, reviewer, event, { accept = [], ...how }) => {
  const { contested } = context.kept.reviews[reviewer].objection, accepted = acceptedOf(accept, contested, how);
  const entry = finalize({ ...context, reviewer, event, ...how, accept: accepted }), held = entry.tickets.filter(item => item.verdict === 'held-for-owner').map(item => item.id);
  return { ...entry, answers: shownAnswers(contested, how), next: `${reviewer}'s review is final${held.length ? `; ${held.join(', ')} ${held.length > 1 ? 'are' : 'is'} held for the owner, with an owner to-do for each escalated finding; do not file ${held.length > 1 ? 'them' : 'it'} again before the owner answers` : ''}. Once every reviewer is judged, run: rw-batch.mjs resolve --instance <instance-root>, then rw-batch.mjs commit --instance <instance-root>` };
};

// The second answer of an objected review, judged once: an answer that is invalid, or a conversation not continued as decision 7
// says, leaves each contested finding unanswered. `accept`: as acceptedOf takes it.
export function judgeSecondAnswer({ reviewer, transcript, accept, ...context }) {
  const { batch, brief, kept } = context, record = kept.reviews[reviewer], { seal, objection } = record;
  internalOnly(kept, reviewer);
  let bytes, file; try { file = realpathSync(transcript); bytes = readFileSync(file); } catch { need(false, `${plain(transcript)} cannot be read; nothing was recorded`); }
  need(file === seal.transcript.file, `The second answer is read from the transcript the first answer was sealed from, ${plain(seal.transcript.file)}; nothing was recorded`);
  const read = continuedFrom(bytes, { seal, objection, heading: objectionHeading(reviewer, batch.runId, record.briefAttempt) });
  const answerTranscript = { file, bytes: bytes.length, digest: bytesDigest(bytes) };
  const gaps = read.refused ? null : read.answer ? invalidities(read.answer, { reviewer, objection, seal, brief }) : [`ANSWER_NO_REPORT: ${read.said}`];
  if (read.refused) return finish(context, reviewer, 'no-second-answer', { unavailable: `continuation refused: ${read.refused}`, accept, answerTranscript });
  if (gaps.length) return finish(context, reviewer, 'no-second-answer', { unavailable: `invalid: ${gaps.join('; ').slice(0, 1000)}`, accept, answerTranscript });
  return finish(context, reviewer, 'second-answer', { answers: read.answer.answers, added: addedOf(read.answer, brief), accept, answerTranscript });
}

// Decision 10: no second answer came; no other reviewer answers in its place.
export const noSecondAnswer = ({ reviewer, reason, accept, ...context }) => (internalOnly(context.kept, reviewer), finish(context, reviewer, 'no-second-answer', { unavailable: `absent: ${reason}`, accept }));
