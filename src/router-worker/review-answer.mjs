import { readFileSync, realpathSync } from 'node:fs';
import { bytesDigest, digest } from '../loop/contracts.mjs';
import { plain, EXTERNAL_FILE } from './batch-files.mjs';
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

// Whether a transcript still begins with the bytes it was sealed with: a later answer only adds to them.
export const beginsAsSealed = (bytes, { bytes: cut, digest: sealed }) => bytes.length >= cut && bytesDigest(bytes.subarray(0, cut)) === sealed;
// What follows the sealed cut of the transcript: { answer } or { said } for a final answer that holds no report, { refused } when
// the conversation is not the sealed one continued only by the kit's objection, the reviewer's tool calls and their results.
export function continuedFrom(bytes, { seal, objection, heading }) {
  const cut = seal.transcript.bytes;
  if (!beginsAsSealed(bytes, seal.transcript)) return { refused: 'the transcript up to the sealed first answer is not the one sealed' };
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
const SHOWN = 200, ID_SHOWN = 100, printable = id => id.length <= ID_SHOWN, shownId = id => printable(id) ? id : `${id.slice(0, ID_SHOWN)}...`;
export const shownAnswers = (contested, how) => wordsOf(contested, how).map(({ id, word, reason }) => `${shownId(id)} ${word}: ${said(reason, SHOWN)}`)
  .concat((how.added ?? []).map(finding => `${shownId(finding.id)} new HIGH: ${said(finding.summary, SHOWN)}`));
// What the PM may accept with --accept: contested findings kept or unanswered, and HIGH findings first raised in a valid second answer.
const openIn = (contested, how) => [...wordsOf(contested, how).filter(({ word }) => ['kept', 'unanswered'].includes(word)), ...(how.added ?? [])].map(({ id }) => id);
// The sentence that offers them after `command`. An id is whole or left out, since a cut one names no finding.
export function acceptForm(command, contested, how) {
  const open = openIn(contested, how), ids = open.filter(printable), long = open.length - ids.length;
  return (ids.length ? `. To accept a finding, which rejects its ticket, name it: ${command} ${ids.map(id => `--accept ${id}`).join(' ')}` : '')
    + (long ? `. ${long} more finding${long > 1 ? 's' : ''} can be accepted, whose id is too long to print here: copy it whole from ${EXTERNAL_FILE}, or from contested in this output, after --accept` : '');
}
export function acceptedOf(accept, contested, how) {
  const may = openIn(contested, how), stray = accept.filter(id => !may.some(known => same(known, id)));
  need(!stray.length, `--accept ${stray.map(id => shownId(plain(id))).join(', ')}: neither a contested finding kept or unanswered nor a HIGH finding first raised in a valid second answer; nothing was recorded. The answers: ${shownAnswers(contested, how).join('; ')}`);
  return may.filter(id => accept.some(given => same(given, id)));
}

// `how`: the second answer as finalTickets takes it, with the PM's `accept` as it was given.
export const finish = (context, reviewer, event, { accept = [], ...how }) => {
  const { contested } = context.kept.reviews[reviewer].objection, accepted = acceptedOf(accept, contested, how);
  const entry = finalize({ ...context, reviewer, event, ...how, accept: accepted }), held = entry.tickets.filter(item => item.verdict === 'held-for-owner').map(item => item.id);
  return { ...entry, answers: shownAnswers(contested, how), next: `${reviewer}'s review is final${held.length ? `; ${held.join(', ')} ${held.length > 1 ? 'are' : 'is'} held for the owner, with an owner to-do for each escalated finding; do not file ${held.length > 1 ? 'them' : 'it'} again before the owner answers` : ''}. Once every reviewer is judged, run: rw-batch.mjs resolve --instance <instance-root>, then rw-batch.mjs commit --instance <instance-root>` };
};

// The valid second answer that `bytes`, the reviewer's transcript, hold, or why there is none: it is invalid, or the conversation
// was not continued as decision 7 says. Refuses while the reviewer has not answered.
function secondAnswerIn(bytes, { batch, brief, kept }, reviewer) {
  const { seal, objection, briefAttempt } = kept.reviews[reviewer], read = continuedFrom(bytes, { seal, objection, heading: objectionHeading(reviewer, batch.runId, briefAttempt) });
  if (read.refused) return { unavailable: `continuation refused: ${read.refused}` };
  const gaps = read.answer ? invalidities(read.answer, { reviewer, objection, seal, brief }) : [`ANSWER_NO_REPORT: ${read.said}`];
  return gaps.length ? { unavailable: `invalid: ${gaps.join('; ').slice(0, 1000)}` } : { answer: read.answer };
}

// The second answer of an objected review, judged once: with no valid one each contested finding is unanswered.
// `accept`: as acceptedOf takes it.
export function judgeSecondAnswer({ reviewer, transcript, accept, ...context }) {
  const { brief, kept } = context, { seal } = kept.reviews[reviewer];
  internalOnly(kept, reviewer);
  let bytes, file; try { file = realpathSync(transcript); bytes = readFileSync(file); } catch { need(false, `${plain(transcript)} cannot be read; nothing was recorded`); }
  need(file === seal.transcript.file, `The second answer is read from the transcript the first answer was sealed from, ${plain(seal.transcript.file)}; nothing was recorded`);
  const { answer, unavailable } = secondAnswerIn(bytes, context, reviewer), answerTranscript = { file, bytes: bytes.length, digest: bytesDigest(bytes) };
  if (!answer) return finish(context, reviewer, 'no-second-answer', { unavailable, accept, answerTranscript });
  return finish(context, reviewer, 'second-answer', { answers: answer.answers, added: addedOf(answer, brief), accept, answerTranscript });
}

// Whether the sealed transcript now holds a second answer that judging would take. One that is gone holds none.
function answeredIn(context, reviewer) {
  let bytes; try { bytes = readFileSync(context.kept.reviews[reviewer].seal.transcript.file); } catch (error) { if (error.code === 'ENOENT') return false; throw error; }
  try { return Boolean(secondAnswerIn(bytes, context, reviewer).answer); } catch (error) { if (error instanceof Refusal) return false; throw error; }
}
// Decision 10: no second answer came; no other reviewer answers in its place. One that is there is judged: it can hold a new HIGH.
export function noSecondAnswer({ reviewer, reason, accept, ...context }) {
  internalOnly(context.kept, reviewer);
  need(!answeredIn(context, reviewer), `The transcript of ${reviewer} holds a valid second answer, so --no-answer does not apply. Judge it with: rw-batch.mjs review --reviewer ${reviewer} --transcript ${plain(context.kept.reviews[reviewer].seal.transcript.file)} --instance <instance-root> [--accept <id> ...]; nothing was recorded`);
  return finish(context, reviewer, 'no-second-answer', { unavailable: `absent: ${reason}`, accept });
}
