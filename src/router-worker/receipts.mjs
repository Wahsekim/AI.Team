// What `after` and `settle` print with --receipt: what the PM decides from. Each record stays whole in the file named.
const SHOWN = 5;
const firstOf = (list, file) => list.length > SHOWN ? { count: list.length, first: list.slice(0, SHOWN), more: `...and ${list.length - SHOWN} more in ${file}` } : list;
// A run that exited 0 in time gives the size of what it printed; one that failed or timed out keeps the text.
const shown = ({ outputDigest, tail, again, ...run }) => ({ ...run, ...(run.exit === 0 && run.timedOut !== true ? { tailBytes: Buffer.byteLength(tail ?? '') } : { tail }), ...(again ? { again: shown(again) } : {}) });

// The engine's own account of the run, for the PM's report to the owner; the return is whole in its file.
const runOf = result => ({
  haltReason: result?.haltReason,
  tickets: (Array.isArray(result?.results) ? result.results : []).map(entry => ({ ticket: entry?.ticket, worker: entry?.workerStatus, check: entry?.verificationStatus, done: entry?.done })),
  budget: { ceiling: result?.budgetStatus?.ceiling, loopSpent: result?.budgetStatus?.loopSpent, tripped: result?.budgetStatus?.tripped, ...(result?.budgetStatus?.unmeasured ? { unmeasured: result.budgetStatus.unmeasured } : {}) },
  guardian: { status: result?.guardian?.status, verdict: result?.guardian?.verdict, findings: Array.isArray(result?.guardian?.findings) ? result.guardian.findings.length : 0 },
});

// Left out: the digests, each ticket's content and entry digests and the path-by-path reasons of its review, the counts
// of hook calls and check runs, and what a verification command that exited 0 printed (its size is given). Counted: paths.
export function afterReceipt(record, { result, recordFile, returnFile }) {
  const { schemaVersion, stage, runId, status, closedAt, batchDigest, returnDigest, digest, hook, checkRuns, checkExits, ...kept } = record;
  return { runId, status, record: recordFile, return: returnFile, run: runOf(result), ...kept,
    tickets: record.tickets.map(({ content, entries, review, changedPaths, ...ticket }) => ({ ...ticket, changedPaths: changedPaths.length, ...(review?.required?.length ? { review: review.required } : {}) })),
    commits: record.commits.map(({ paths, ...commit }) => ({ ...commit, paths: paths.length })),
    left: firstOf(record.left, recordFile),
    verification: { ...record.verification, commands: record.verification.commands.map(shown),
      ...(record.verification.rewrittenByFirstPass ? { rewrittenByFirstPass: { ...record.verification.rewrittenByFirstPass, commands: record.verification.rewrittenByFirstPass.commands.map(shown) } } : {}) } };
}

// Left out: the retry journal, usage ledger and settlement of each ticket (`ticketRecords`).
export function settleReceipt(record, recordFile) {
  const { ticketRecords, ...kept } = record;
  return { ...kept, record: recordFile };
}

// Printed beside a settlement, not sealed in it: who reviewed, in words for the PM's report to the owner.
export function reviewRoutes({ reviews, external }) {
  if (!reviews?.length) return {};
  const said = ({ provider, fallback }) => provider ? 'external reviewer'
    : fallback ? `internal reviewer, in place of the external reviewer (${fallback.row}${fallback.code === 'batch-failure' ? ', in an earlier review of the batch' : ''})`
    : `internal reviewer${external?.problem ? ` (whether it replaced the external reviewer is not known: the external records were ${external.incomplete ? 'read and hold no answered call for a verdict of the external reviewer' : 'not read'})` : ''}`;
  return { reviewRoutes: reviews.map(review => `${review.reviewer} attempt ${review.attempt}: ${said(review)}`) };
}
