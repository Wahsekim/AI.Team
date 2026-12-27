import { readFileSync, writeFileSync, renameSync, mkdirSync, lstatSync } from 'node:fs';
import { join } from 'node:path';
import { appendToLedger } from './ledger-append.mjs';
import { digest } from '../loop/contracts.mjs';
import { VERDICTS_FILE, plain } from './batch-files.mjs';
import { overlap } from './path-grants.mjs';
import { intact, Refusal } from './batch-record.mjs';
import { recordOutcomes, escalationId } from './escalations.mjs';
import { acquireLease, releaseLease, HOLDER_WAIT_MS } from './lease.mjs';
import { lockedIn } from './review-judge.mjs';
import { updateRecord } from '../dashboard/todo-store.mjs';
import { checkItem } from '../dashboard/todo.mjs';

// ADR 0012, decisions 4, 5 and 9 to 12: a batch review is briefed, then provisional once its first answer is sealed, then
// objected if the PM contests a HIGH finding, then final. Each reviewer's state is kept beside the verdicts in
// rw-batch-reviews.json and written with them, in one rename.
export const FINDINGS = 'reviews/findings.jsonl';
const LEDGER = 'pm-decisions.md';
// Each event: the states it leaves, and the state it enters. A state not listed for an event refuses it.
export const EVENTS = {
  seal: [['briefed'], 'provisional'],
  object: [['provisional'], 'objected'],
  resolve: [['provisional'], 'final'],
  'second-answer': [['objected'], 'final'],
  'no-second-answer': [['objected'], 'final'],
  abort: [['provisional', 'objected'], 'final'],
};
const ANSWERED = { withdrawn: 'withdrawn', lowered: 'lowered', kept: 'escalated' };
export const ACCEPTS = ', where --accept takes a contested finding kept or unanswered, or a HIGH finding first raised in that answer; any other of them goes to the owner';
const need = (condition, reason) => { if (!condition) throw new Refusal(reason); };
const exists = path => Boolean(lstatSync(path, { throwIfNoEntry: false }));
const readJSON = path => { try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return null; } };
const sealed = body => ({ ...body, digest: digest(body) });
const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
const linesOf = path => { try { return readFileSync(path, 'utf8').split('\n').filter(Boolean).map(line => { try { return JSON.parse(line); } catch { return null; } }).filter(Boolean); } catch { return []; } };

// The verdicts of the run and the state of each reviewer's review, each still as it was sealed. `path`: where they are kept,
// rw-batch-reviews.json while the batch is open, the archive's copy once an abort archived it.
export function keptOf(instance, runId, path = join(instance, VERDICTS_FILE)) {
  if (!exists(path)) return { schemaVersion: 1, runId, entries: [], reviews: {} };
  const kept = readJSON(path), reviews = kept?.reviews ?? {};
  need(kept?.runId === runId && Array.isArray(kept.entries) && kept.entries.every(entry => intact(entry, 'review-verdict') && entry.runId === runId)
    && typeof reviews === 'object' && Object.entries(reviews).every(([reviewer, record]) => intact(record, 'review-state') && record.runId === runId && record.reviewer === reviewer),
  `${VERDICTS_FILE} was changed, or belongs to another batch`);
  return { schemaVersion: 1, runId, entries: kept.entries, reviews };
}
export const writeKept = (instance, kept, path = join(instance, VERDICTS_FILE)) => { writeFileSync(`${path}.tmp`, JSON.stringify(kept, null, 2) + '\n'); renameSync(`${path}.tmp`, path); };
export const reviewStateOf = (kept, reviewer) => kept.reviews[reviewer]?.state ?? 'briefed';
export const firstOf = (kept, reviewer) => kept.entries.find(entry => entry.reviewer === reviewer && entry.provisional === true) ?? null;

// The verdicts after `event`: refused when the stored state is not one the event leaves, or a finalization is under way.
export function entered(kept, reviewer, event, fields = {}) {
  const [from, to] = EVENTS[event], now = reviewStateOf(kept, reviewer), { digest: _, intent, ...was } = kept.reviews[reviewer] ?? {};
  need(from.includes(now), `${reviewer}'s review of this batch is ${now}; ${event} needs it ${from.join(' or ')}`);
  need(!intent || intent.event === event, `${reviewer}'s review is being finalized (${intent?.event}); nothing else is done until that ends`);
  return { ...kept, reviews: { ...kept.reviews, [reviewer]: sealed({ ...was, ...fields, stage: 'review-state', runId: kept.runId, reviewer, state: to }) } };
}

// Decisions 9 and 11: each HIGH finding's result, and the ticket's verdict for this reviewer. `contested`: the ids objected to;
// `answers`: the second answer's, or null when there is none and `unavailable` says why; `missing`: for a
// split review, why by contested id, for the ids no call answered; `added`: the HIGH findings first raised
// in the second answer; `accept`: those of them, and of the contested findings kept or unanswered, the PM accepts, the others go to the owner. `answerTranscript`: the external
// reviewer's second stream, which a contested finding's rationale names beside the first (decision 12).
export function finalTickets(first, { contested = [], answers = null, added = [], accept = [], unavailable = null, missing = {}, transcript, answerTranscript }) {
  const key = { runId: first.runId, reviewer: first.reviewer, briefAttempt: first.briefAttempt };
  return first.tickets.map(item => {
    const own = (item.findings ?? []).map(finding => {
      if (!contested.some(id => same(id, finding.id))) return { ...finding, result: 'accepted-by-author' };
      const answer = answers?.find(entry => same(entry.id, finding.id)), result = answer ? ANSWERED[answer.answer] : 'escalated';
      if (result !== 'escalated') return { ...finding, result };
      const accepted = accept.some(id => same(id, finding.id));
      return { ...finding, result: accepted ? 'accepted-by-author' : result, ...(accepted ? { contested: answer ? 'kept' : 'unanswered' } : {}), rationale: { summary: finding.summary, reason: answer ? answer.reason : missing[finding.id] ?? unavailable, transcript, ...(answerTranscript ? { answerTranscript } : {}) } };
    });
    const fresh = added.filter(finding => same(finding.ticket, item.id)).map(finding => {
      const result = accept.some(id => same(id, finding.id)) ? 'accepted-by-author' : 'escalated';
      return { ...key, ticket: item.id, id: finding.id, rule: finding.rule, file: finding.file, line: finding.line, summary: finding.summary, raisedIn: 'second-answer', result,
        ...(result === 'escalated' ? { rationale: { summary: finding.summary } } : {}) };
    });
    const findings = [...own, ...fresh], has = result => findings.some(finding => finding.result === result);
    return { ...item, verdict: has('escalated') ? 'held-for-owner' : has('accepted-by-author') ? 'rejected' : 'passed', low: item.low + findings.filter(finding => finding.result === 'lowered').length, findings };
  });
}

const todoOf = (finding, runId) => ({ kind: 'other', title: `Review finding ${finding.id} of batch ${runId} (${finding.reviewer}) waits for your answer`,
  why: [finding.rationale.summary, finding.rationale.reason ? `The reviewer's last word: ${finding.rationale.reason}` : 'It was first raised in the reviewer\'s second answer.'].join(' '),
  blocks: [{ note: `Ticket ${finding.ticket} is held as a patch; the PM does not file it again before you answer` }],
  steps: [{ text: `Read ${finding.rule} at ${finding.file}:${finding.line}${finding.rationale.transcript ? ` and the review in ${finding.rationale.transcript.file} (${finding.rationale.transcript.digest})` : ''}${finding.rationale.answerTranscript ? ` and its second answer in ${finding.rationale.answerTranscript.file} (first ${finding.rationale.answerTranscript.bytes} bytes, ${finding.rationale.answerTranscript.digest})` : ''}, then tell the PM whether the finding stands` },
    { text: `Then lift the block on ${finding.ticket} and the tickets related to it, at an interactive terminal: node kit/scripts/team-mode.mjs acknowledge ${escalationId(finding.ticket, runId)} --instance <instance-root>` }] });
const ledgerOf = (runId, reviewer, { event, at, tickets }) => {
  const ids = result => tickets.flatMap(item => item.findings.filter(finding => finding.result === result).map(finding => finding.id)).join(', ') || 'none';
  const with_ = verdict => tickets.filter(item => item.verdict === verdict).map(item => item.id).join(', ') || 'none';
  return `${at.slice(0, 10)} REVIEW ${runId} ${reviewer} FINAL (${event}): passed ${with_('passed')}; rejected ${with_('rejected')}; held for the owner ${with_('held-for-owner')}; findings accepted by the author ${ids('accepted-by-author')}, withdrawn ${ids('withdrawn')}, lowered ${ids('lowered')}, escalated ${ids('escalated')}.\n`;
};

// Why a ticket is not passed. The first answer's text says nothing of a HIGH finding raised after it.
function reasonOf({ finding, findings }) {
  const adverse = findings.filter(entry => ['escalated', 'accepted-by-author'].includes(entry.result));
  return adverse.every(entry => entry.raisedIn === 'second-answer') ? adverse.map(entry => entry.summary).join('; ') : finding;
}

// Decision 5, from the history on: each write skips what is already there, so a finalization that died is finished by the next command.
function complete({ instance, batch, after, kept, reviewer, keptAt }) {
  const record = kept.reviews[reviewer], { event, at, tickets, answerTranscript } = record.intent, first = firstOf(kept, reviewer), runId = kept.runId;
  const outcomes = tickets.filter(item => item.verdict !== 'passed').map(item => ({ ticket: item.id, outcome: item.verdict, finding: reasonOf(item) }));
  // A shared file the ticket owns is its own path, though its follower carries the edit.
  const shared = ticket => batch.tickets.filter(other => other.id !== ticket.id).flatMap(other => other.sharedPaths ?? []).filter(path => ticket.paths.some(own => overlap(own, path)));
  const changed = batch.tickets.map(ticket => ({ id: ticket.id, paths: [...new Set([...(after.tickets.find(entry => entry.id === ticket.id)?.changedPaths ?? ticket.paths), ...shared(ticket)])], resume: ticket.resume }));
  const findings = tickets.flatMap(item => item.findings), seen = linesOf(join(instance, FINDINGS));
  const fresh = findings.filter(finding => !seen.some(line => line.runId === runId && line.reviewer === reviewer && line.briefAttempt === finding.briefAttempt && same(line.id, finding.id)));
  mkdirSync(join(instance, 'reviews'), { recursive: true });
  // Before the outcomes: a rejection without its finding lines reads as one from before findings were kept, and escalates.
  if (fresh.length) appendToLedger(join(instance, FINDINGS), fresh.map(finding => JSON.stringify({ ...finding, at }) + '\n').join(''));
  const escalated = outcomes.length || findings.length ? recordOutcomes({ instance, runId, reviewer, outcomes, tickets: changed, findings: [...seen, ...findings], productRoot: batch.productRoot, at }) : [];
  const todos = findings.filter(finding => finding.result === 'escalated').map(finding => checkItem(todoOf(finding, runId)));
  if (todos.length) updateRecord(instance, todo => {
    const missing = todos.filter(item => !todo.items.some(entry => entry.title === item.title));
    let id = Math.max(0, ...todo.items.map(entry => entry.id));
    return { record: missing.length ? { ...todo, items: [...todo.items, ...missing.map(item => ({ id: ++id, ...item, askedAt: at, doneAt: null }))] } : todo, said: '' };
  });
  const line = ledgerOf(runId, reviewer, record.intent), ledger = exists(join(instance, LEDGER)) ? readFileSync(join(instance, LEDGER), 'utf8') : '';
  if (!ledger.includes(line)) appendToLedger(join(instance, LEDGER), line);
  const entry = sealed({ schemaVersion: 1, stage: 'review-verdict', runId, reviewer, attempt: first.attempt, briefAttempt: first.briefAttempt, briefDigest: first.briefDigest,
    outcome: 'accepted', finalizes: event, refusals: [], transcript: first.transcript, ...(answerTranscript ? { answerTranscript } : {}), reportDigest: first.reportDigest, tickets, judgedAt: at });
  writeKept(instance, entered({ ...kept, entries: [...kept.entries, entry] }, reviewer, event), keptAt);
  return { ...entry, escalated };
}

// Decision 5: the intent (finding results, outcomes and escalations) first, then the history, then the verdicts and the state.
// `how`: what finalTickets takes besides the first answer and the objection. `answerTranscript`: the transcript as read when
// the second answer was judged ({ file, bytes, digest }), kept beside the first answer's seal.
export function finalize({ instance, batch, after, kept, reviewer, event, answerTranscript, keptAt, ...how }) {
  const record = kept.reviews[reviewer], first = firstOf(kept, reviewer);
  need(record && first, `${reviewer}'s review of this batch has no sealed first answer`);
  const transcript = { file: record.seal.transcript.file, digest: record.seal.transcript.digest };
  const second = first.provider === 'codex' && answerTranscript ? { answerTranscript: { file: answerTranscript.file, bytes: answerTranscript.bytes, digest: answerTranscript.digest } } : {};
  const tickets = finalTickets(first, { contested: record.objection?.contested ?? [], transcript, ...second, ...how });
  entered(kept, reviewer, event);
  const { digest: _, ...was } = record, next = { ...kept, reviews: { ...kept.reviews, [reviewer]: sealed({ ...was, intent: { event, at: new Date().toISOString(), tickets, ...(answerTranscript ? { answerTranscript } : {}) } }) } };
  writeKept(instance, next, keptAt);
  return complete({ instance, batch, after, kept: next, reviewer, keptAt });
}

// Nothing could be sent for the objection: `unsent` ({ unavailable, missing }) stays with the review until it is finalized, as its reason.
export function keepUnsent(instance, kept, reviewer, unsent) {
  const { digest: _, ...was } = kept.reviews[reviewer];
  writeKept(instance, { ...kept, reviews: { ...kept.reviews, [reviewer]: sealed({ ...was, unsent }) } });
}

// Taken before the judging claim, never under it: the command waited for may need that claim to end.
export function underLease(instance, productRoot, run, { waitMs = HOLDER_WAIT_MS } = {}) {
  const taken = acquireLease({ teamRoot: instance, productRoot, command: true, waitMs });
  need(!taken.errors, `The lock on the product repository could not be taken: ${taken.errors?.[0]?.reason}`);
  try { return run(); } finally { releaseLease({ productRoot, lease: taken.lease.digest }); }
}

// Finishes every finalization under way, then finalizes each provisional review as unobjected. `cause`: resolve refuses an
// objection still waiting for its second answer before it finalizes any review; abort finalizes it as not obtained (decision 10).
// abort takes the lease here; resolve holds it already.
// `ready`: a check run once, when a review is to be finalized, before the first is. `keptAt`: as keptOf takes it.
export function settleOpen({ instance, batch, after, cause, ready = () => {}, keptAt }) {
  const settle = () => lockedIn(instance, () => {
    const reviewers = batch.review.reviewers, done = reviewers.map(reviewer => completeOpen({ instance, batch, after, reviewer, keptAt })).filter(Boolean);
    const kept = keptOf(instance, batch.runId, keptAt), waiting = reviewers.find(reviewer => reviewStateOf(kept, reviewer) === 'objected');
    const judging = waiting && firstOf(kept, waiting)?.provider === 'codex' ? `rw-batch.mjs review --reviewer ${waiting} --instance <instance-root> [--accept <id> ...]${ACCEPTS}`
      : `rw-batch.mjs review --reviewer ${waiting} --transcript ${plain(kept.reviews[waiting]?.seal.transcript.file)} --instance <instance-root> [--accept <id> ...], or record that none came with: rw-batch.mjs review --no-answer "<reason>" --reviewer ${waiting} --instance <instance-root> [--accept <id> ...]${ACCEPTS}`;
    need(cause === 'abort' || !waiting, `${waiting}'s review has an objection waiting for its second answer. Judge it with: ${judging}`);
    const open = reviewers.filter(reviewer => ['provisional', 'objected'].includes(reviewStateOf(kept, reviewer)));
    if (open.length) ready();
    for (const reviewer of open)
      done.push(finalize({ instance, batch, after, kept: keptOf(instance, batch.runId, keptAt), reviewer, keptAt, event: cause === 'abort' ? 'abort' : 'resolve', unavailable: 'not obtained: the batch was aborted before the second answer was judged', ...kept.reviews[reviewer].unsent }));
    return done;
  });
  // abort and the next before do not wait: what they cannot finalize now, a later before does.
  return cause === 'abort' ? underLease(instance, batch.productRoot, settle, { waitMs: 0 }) : settle();
}

// Finishes a finalization under way for one reviewer; any command on that review runs it first.
export function completeOpen({ instance, batch, after, reviewer, keptAt }) {
  const kept = keptOf(instance, batch.runId, keptAt);
  return kept.reviews[reviewer]?.intent ? complete({ instance, batch, after, kept, reviewer, keptAt }) : null;
}
