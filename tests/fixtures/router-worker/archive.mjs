// Synthetic archived batches of a Router/Worker team, as measures.mjs reads them. The ids, paths and figures are invented.
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { digest } from '../../../src/loop/contracts.mjs';

export const seal = body => ({ ...body, digest: digest(body) });
export const read = value => ({ state: 'read', value });
export const call = (ticket, duty, tokens) => ({ ticket, duty, attempt: duty === 'guard' ? null : 1, agentId: `a-${ticket}-${duty}`, tokens, finished: true });
export const passed = (ticket, at = 0) => ({ iter: at + 1, ticket, attempts: 1, workerStatus: 'succeeded', verificationStatus: 'passed', workerTokens: 10, verifierTokens: 5, needsFixRetest: false, priorAttempts: [] });
export const ticketCalls = (ticket, exec, check) => [call(ticket, 'exec', exec), call(ticket, 'check', check)];

// One archived run as the reader returns it. `results` and `afterTickets` default to every ticket passing on its first attempt;
// `methods`, when given, is the method choice recorded for every ticket of the batch; `readings`, `planChecks`, `args` and `kit`, when given, the batch's readings, plan checks, arguments and kit;
// `upkeep`, when given, is sealed in its settlement; `held`, when given, the tickets its commit or abandoned record holds ({ ticket, reason, patch }).
export function archived({ runId, openedAt, methods, tickets = ['T-1'], results, afterTickets, reviews = {}, settlement = 'metered', calls = [], reviewCalls = [],
  committed = tickets, held = [], committedTree = 'verified', exception, halt = 'count-complete', aborted = false, made = [], findings = [], guardian = 3, upkeep, readings, planChecks, args, kit }) {
  const plan = tickets.map(ticket => ({ ticket, agentType: 'sample-exec', verifierAgentType: 'sample-check', brief: 'Sample brief.' }));
  const batch = seal({ schemaVersion: 1, stage: 'batch-open', runId, ...(openedAt ? { openedAt } : {}), branch: 'sample/work', limits: { attemptsPerTicket: 1 }, ceiling: { outputTokens: 100, stopLine: 80 },
    tickets: tickets.map(id => ({ id, title: `Sample ticket ${id}`, goal: `Sample goal of ${id}`, acceptance: ['It works.'], ...(methods ? { methods } : {}) })), ...(readings ? { readings } : {}), ...(planChecks ? { planChecks } : {}), args: { rounds: tickets.length, maxAttemptsPerTicket: 1, plan, ...args }, ...(kit !== undefined ? { kit } : {}) });
  const result = { runId, itersRun: (results ?? tickets).length, haltReason: halt, haltRequiresAcknowledgement: halt !== 'count-complete', budgetStatus: { loopSpent: 18 }, guardian: { status: 'ok', verdict: 'clean' }, fixRetestQueue: [], ...(guardian === null ? {} : { guardianTokens: guardian }), results: results ?? tickets.map(passed) };
  const after = seal({ schemaVersion: 1, stage: 'batch-closed', runId, batchDigest: batch.digest, ...(openedAt ? { closedAt: openedAt } : {}), returnDigest: digest(result), reviews, holdAll: false, next: [], account: { blockers: [] }, commits: [], findings: [],
    tickets: afterTickets ?? tickets.map(id => ({ id, status: 'passed', changedPaths: [`src/${id}.txt`] })) });
  const spentOn = list => list.reduce((total, entry) => total + entry.tokens, 0);
  const usage = { ...(openedAt ? { settledAt: openedAt } : {}), tickets: tickets.map(ticket => ({ ticket, spentTokens: spentOn(calls.filter(entry => entry.ticket === ticket)), authorizedTokens: 200000 })), run: { totalTokens: spentOn(calls) }, reviewCost: 0, mainSessionTokens: null, ticketRecords: [] };
  const settled = settlement === 'metered' ? seal({ schemaVersion: 1, stage: 'batch-settled', runId, batchDigest: batch.digest, afterDigest: after.digest, ...usage, calls, reviews: reviewCalls, findings, ...(upkeep ? { upkeep } : {}) })
    : settlement === 'not-metered' ? seal({ schemaVersion: 1, stage: 'batch-not-metered', runId, reason: 'transcripts gone', ...(upkeep ? { upkeep } : {}) }) : null;
  const verification = { committedTree, ...(committedTree === 'verified' ? {} : { reason: 'no command was run', ...(exception ? { exception } : {}) }) };
  const commit = aborted ? null : seal({ schemaVersion: 1, stage: 'batch-committed', runId, batchDigest: batch.digest, afterDigest: after.digest, ...(openedAt ? { committedAt: openedAt } : {}), commits: committed.map(ticket => ({ ticket, sha: 'f'.repeat(40) })), ...(held.length ? { held } : {}), verification });
  const abandoned = aborted ? seal({ schemaVersion: 1, stage: 'batch-archived-without-commit', runId, ...(openedAt ? { archivedAt: openedAt } : {}), next: 'Plan the sample tickets again.', commitsMade: made.map(ticket => `${ticket} ${'f'.repeat(8)}`), ...(held.length ? { held } : {}) }) : null;
  const missing = { state: 'missing' };
  return { runId, records: { batch: read(batch), after: read(after), result: read(result), settlement: settled ? read(settled) : missing,
    commit: commit ? read(commit) : missing, abandoned: abandoned ? read(abandoned) : missing } };
}

// An instance root whose batches folder holds the given runs; the caller removes it.
export function instanceWith(runs) {
  const root = mkdtempSync(join(tmpdir(), 'kit-archive-'));
  writeArchive(root, runs);
  return root;
}
// The given runs written to the batches folder of an instance root.
export function writeArchive(root, runs) {
  const files = { batch: 'batch.json', after: 'after.json', result: 'return.json', settlement: 'settlement.json', commit: 'commit.json', abandoned: 'abandoned.json' };
  for (const { runId, records } of runs) {
    mkdirSync(join(root, 'batches', runId), { recursive: true });
    for (const [key, record] of Object.entries(records)) if (record.state === 'read') writeFileSync(join(root, 'batches', runId, files[key]), JSON.stringify(record.value));
  }
}
