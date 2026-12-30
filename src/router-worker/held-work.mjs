import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { savedOriginsIn } from './earlier-runs.mjs';
import { ARCHIVE, plain } from './batch-files.mjs';
import { TICKETS, linesOf, contested } from './escalations.mjs';
import { FINDINGS } from './review-dialogue.mjs';
import { finalOf } from './review-judge.mjs';
import { recordedCalls, splitIn } from './external-call-state.mjs';

// ADR 0012, decision 14: a ticket that resumes held work, as ADR 0011's amendment "a rejection counts with the work it resumes"
// recognizes it, is reviewed by every role whose outcome held that work, and that role's brief carries its findings on it.
// A `rejected` line is an `accepted-by-author` finding's or the legacy value; `held-for-owner` is an `escalated` finding's.
const HELD = ['rejected', 'held-for-owner'];
export const HELD_BY = ['accepted-by-author', 'escalated'];
const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
const readJSON = path => { try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return null; } };
const verdictsIn = (instance, runId) => { const entries = readJSON(join(instance, ARCHIVE, runId, 'reviews.json'))?.entries; return Array.isArray(entries) ? entries : []; };

// The outcome lines that held the work `resume` ({ patch, digest }) names. From each saved patch it walks to the ticket and batch
// that saved it, and on to the work that ticket resumed, as its batch record froze it or its outcome lines name it, and to the
// tickets of that batch it depends on. A role's holds count until a review of that role passed the work.
function heldBy(instance, resume, originsOf = savedOriginsIn(instance)) {
  const lines = linesOf(join(instance, TICKETS)), found = new Set(), seen = new Set();
  const visit = ({ runId, ticket }, done) => {
    const key = JSON.stringify([runId, ticket.toLowerCase(), [...done].sort()]);
    if (seen.has(key)) return;
    seen.add(key);
    const tickets = readJSON(join(instance, ARCHIVE, runId, 'batch.json'))?.tickets, frozen = Array.isArray(tickets) ? tickets.find(entry => same(entry?.id, ticket)) : null;
    const here = lines.filter(line => line.runId === runId && same(line.ticket, ticket)), verdicts = verdictsIn(instance, runId);
    for (const line of here) if (HELD.includes(line.outcome) && !done.has(line.reviewer)) found.add(line);
    // Work held because of a ticket it depends on, a shared file's owner included, carries that ticket's holds, whatever passed it.
    for (const on of Array.isArray(frozen?.dependsOn) ? frozen.dependsOn : []) visit({ runId, ticket: on }, done);
    const passed = new Set([...done, ...verdicts.map(entry => entry.reviewer).filter(reviewer => finalOf(verdicts, reviewer)?.tickets?.find?.(item => same(item?.id, ticket))?.verdict === 'passed')]);
    for (const from of [...originsOf(frozen?.resume), ...here.map(line => line.resumedFrom).filter(from => typeof from?.runId === 'string' && typeof from.ticket === 'string')]) visit(from, passed);
  };
  for (const from of originsOf(resume)) visit(from, new Set());
  return [...found];
}

// The review causes of a ticket that resumes held work: each role that held it, on each path the ticket changed.
export const heldCauses = (instance, resume, paths) => heldBy(instance, resume)
  .flatMap(line => paths.map(path => ({ reviewer: line.reviewer, heldBy: { runId: line.runId, ticket: line.ticket }, path })));

// The answers the saved continuations of a split review gave, or null for a review with one call. Some of its findings can have none.
function splitAnswers(instance, runId, reviewer, attempt) {
  const { state } = recordedCalls(join(instance, ARCHIVE, runId, 'external.json'), runId), split = state ? splitIn(state, { reviewer, attempt }) : null;
  return split && split.seconds.flatMap(call => call?.result?.message?.answers ?? []);
}

// A record can be damaged or edited: a value that is not text is left out, and text is one line within the bound its writer keeps.
// Its end is not trimmed again: the writer's own cut can end in a space.
const textIn = (entry, bounds) => Object.fromEntries(Object.entries(bounds).filter(([key]) => typeof entry[key] === 'string').map(([key, max]) => [key, plain(entry[key].trimStart()).slice(0, max)]));
const atOf = entry => typeof entry.at === 'string' ? entry.at : '';

// The findings that held the work of `held` ([{ runId, ticket, reviewer }]), each with the file that records it and when it was
// written: [{ finding, record, at }]. A withdrawn or lowered finding held nothing.
// A line with no finding results, as an archive from before them holds, gives its one-line finding, and no `author`: it does not say.
function findingsOf(instance, held) {
  const findings = linesOf(join(instance, FINDINGS)), outcomes = linesOf(join(instance, TICKETS));
  return held.flatMap(({ runId, ticket, reviewer }) => {
    const mine = entry => entry.runId === runId && entry.reviewer === reviewer && same(entry.ticket, ticket);
    const own = findings.filter(entry => mine(entry) && HELD_BY.includes(entry.result));
    // A finding's reason is the reviewer's only from its second answer; otherwise it says why none came. One with no `contested`
    // has only its review's event to tell, and in a split review the saved answers.
    const final = finalOf(verdictsIn(instance, runId), reviewer), second = final?.finalizes === 'second-answer', answers = second && own.length ? splitAnswers(instance, runId, reviewer, final.briefAttempt) : null;
    const unmarked = entry => second && (!answers || answers.some(answer => same(answer.id, entry.id) && answer.reason === entry.rationale.reason)) ? 'lastWord' : 'noAnswer';
    const saidOf = entry => ({ kept: 'lastWord', unanswered: 'noAnswer' })[entry.contested] ?? unmarked(entry);
    if (own.length) return own.map(entry => {
      const reason = typeof entry.rationale?.reason === 'string' ? plain(entry.rationale.reason.trimStart()) : '', { closure, ...text } = textIn(entry, { id: Infinity, rule: Infinity, file: Infinity, summary: 300, closure: 300 });
      return { record: FINDINGS, at: atOf(entry), finding: { reviewer, ticket, batch: runId, id: text.id, rule: text.rule, file: text.file, ...(Number.isInteger(entry.line) ? { line: entry.line } : {}), summary: text.summary, ...(closure ? { closure } : {}), result: entry.result,
        author: contested(entry) || reason ? 'contested' : 'accepted', ...(reason ? { [saidOf(entry)]: reason } : {}) } };
    });
    const legacy = outcomes.find(entry => mine(entry) && HELD.includes(entry.outcome));
    return legacy ? [{ record: TICKETS, at: atOf(legacy), finding: { reviewer, ticket, batch: runId, summary: textIn(legacy, { finding: 300 }).finding, result: legacy.outcome } }] : [];
  });
}

// `reviewer`'s own of them, as its brief quotes them.
export const earlierFindings = (instance, reviewer, held) => findingsOf(instance, held.map(work => ({ ...work, reviewer }))).map(({ finding: { reviewer: _, author, ...line } }) => line);

// The worker's list has a bound of its own, far under the compiler's input limit: more than a brief has room for, and each value cut.
// An identifier over its bound is left out: two that differ only past it would read as one.
const MOST = 40, LONGEST = { file: 512, lastWord: 1000, noAnswer: 1000 }, IDENTIFIERS = ['id', 'rule', 'file'];
const within = (key, value) => { const max = LONGEST[key] ?? 300; return value.length <= max ? value : IDENTIFIERS.includes(key) ? undefined : value.slice(0, max); };
const lineOf = finding => JSON.stringify(finding, (key, value) => typeof value === 'string' ? within(key, value) : value);

// Every reviewer's, for the worker of the ticket that resumes the work, or null: the newest MOST of `findings`, in the order of the
// walk, each a JSON line with the file that records it, its work as ticket@runId and its id (null when it has none); how many are
// `omitted`; the `records` of all; and the work `resumed`.
export function heldFindings(instance, resume) {
  const originsOf = savedOriginsIn(instance), all = findingsOf(instance, heldBy(instance, resume, originsOf));
  if (!all.length) return null;
  const newest = new Set([...all].sort((a, b) => a.at < b.at ? 1 : a.at > b.at ? -1 : 0).slice(0, MOST)), [from] = originsOf(resume);
  return { resumed: `${from.ticket}@${from.runId}`, records: [...new Set(all.map(({ record }) => record))], omitted: all.length - newest.size,
    findings: all.filter(entry => newest.has(entry)).map(({ finding, record }) => ({ line: lineOf(finding), record, work: `${finding.ticket}@${finding.batch}`, id: within('id', finding.id ?? '') || null })) };
}
