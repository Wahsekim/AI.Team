import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { savedOriginsIn } from './earlier-runs.mjs';
import { ARCHIVE } from './batch-files.mjs';
import { TICKETS, linesOf } from './escalations.mjs';
import { FINDINGS } from './review-dialogue.mjs';
import { finalOf } from './review-judge.mjs';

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
function heldBy(instance, resume) {
  const lines = linesOf(join(instance, TICKETS)), found = new Set(), seen = new Set(), originsOf = savedOriginsIn(instance);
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

// `reviewer`'s findings that held the work of `held` ([{ runId, ticket }]). A withdrawn or lowered finding held nothing.
// A line with no finding results, as an archive from before them holds, gives its one-line finding.
export function earlierFindings(instance, reviewer, held) {
  const findings = linesOf(join(instance, FINDINGS)), outcomes = linesOf(join(instance, TICKETS));
  return held.flatMap(({ runId, ticket }) => {
    const mine = entry => entry.runId === runId && entry.reviewer === reviewer && same(entry.ticket, ticket);
    const own = findings.filter(entry => mine(entry) && HELD_BY.includes(entry.result));
    // A finding's reason is the reviewer's only from its second answer; otherwise it says why none came. One with no `contested`
    // has only its review's event to tell.
    const unmarked = finalOf(verdictsIn(instance, runId), reviewer)?.finalizes === 'second-answer' ? 'lastWord' : 'noAnswer';
    const saidOf = entry => ({ kept: 'lastWord', unanswered: 'noAnswer' })[entry.contested] ?? unmarked;
    if (own.length) return own.map(entry => ({ ticket, batch: runId, id: entry.id, rule: entry.rule, file: entry.file, line: entry.line, summary: entry.summary, result: entry.result,
      ...(entry.rationale?.reason ? { [saidOf(entry)]: entry.rationale.reason } : {}) }));
    const legacy = outcomes.find(entry => mine(entry) && HELD.includes(entry.outcome));
    return legacy ? [{ ticket, batch: runId, summary: legacy.finding, result: legacy.outcome }] : [];
  });
}
