import { join } from 'node:path';
import { resumedFrom } from './earlier-runs.mjs';
import { TICKETS, linesOf, chainOf } from './escalations.mjs';
import { FINDINGS } from './review-dialogue.mjs';

// ADR 0012, decision 14: a ticket that resumes held work, as ADR 0011's amendment "a rejection counts with the work it resumes"
// recognizes it, is reviewed by every role whose outcome held that work, and that role's brief carries its findings on it.
// A `rejected` line is an `accepted-by-author` finding's or the legacy value; `held-for-owner` is an `escalated` finding's.
const HELD = ['rejected', 'held-for-owner'], HELD_BY = ['accepted-by-author', 'escalated'];
const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();

// The outcome lines that held the work `resume` ({ patch, digest }) names, down the chain of resumes.
function heldBy(instance, resume) {
  const from = resumedFrom(instance, resume);
  if (!from) return [];
  const lines = linesOf(join(instance, TICKETS)), ids = chainOf(lines, from.ticket);
  return lines.filter(line => HELD.includes(line.outcome) && ids.some(id => same(line.ticket, id)));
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
    if (own.length) return own.map(entry => ({ ticket, batch: runId, id: entry.id, rule: entry.rule, file: entry.file, line: entry.line, summary: entry.summary, result: entry.result,
      ...(entry.rationale?.reason ? { lastWord: entry.rationale.reason } : {}) }));
    const legacy = outcomes.find(entry => mine(entry) && HELD.includes(entry.outcome));
    return legacy ? [{ ticket, batch: runId, summary: legacy.finding, result: legacy.outcome }] : [];
  });
}
