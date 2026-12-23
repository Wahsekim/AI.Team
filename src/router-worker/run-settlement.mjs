import { digest, requireThat } from '../loop/contracts.mjs';

// Run-level view of usage in input+cache_creation: the per-ticket settlements of
// one frozen run plus the Guardian call, which belongs to the run and to no ticket.
const UNIT = 'input+cache_creation';
const UNRESOLVED = ['call-accounting-authenticity', 'meter-read-authenticity', 'guardian-call-to-transcript-binding', 'governance-usage', 'main-session-usage'];
const expect = (condition, message) => requireThat(condition, 'INVALID_RUN_SETTLEMENT', message);
const selfDigested = value => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const { digest: recorded, ...body } = value;
  return recorded === digest(body);
};
const count = value => Number.isSafeInteger(value) && value >= 0;

// `output`: for a run the engine's gate did not measure whole, the output read from the transcripts ({tokens, complete}), set against the
// gate's own stop line. Tokens that are not complete are a lower bound: they can reach the line and never clear it. Left out for a run the engine measured.
export function settleRun({ record, account, tickets, guardian, output }) {
  expect(selfDigested(record) && record.stage === 'run-args-frozen-offline' && record.tickets?.unit === UNIT && record.guardian?.unit === UNIT
    && Array.isArray(record.items), 'A frozen run record with its own digest is required');
  expect(Array.isArray(tickets) && tickets.every(entry => selfDigested(entry) && entry.stage === 'offline-settlement' && entry.unit === UNIT),
    'Each ticket entry must be an unaltered ticket settlement');
  // The engine dispatches the plan in order and may halt early: only the first `calls.tickets` tickets ran.
  expect(account?.status === 'accounted' && Number.isSafeInteger(account.calls?.tickets) && account.calls.tickets >= 0 && account.calls.tickets <= record.items.length,
    'The call accounting of this run (accountRun, status accounted) is required');
  // A ticket the engine skipped (skip-dependents) has a record of zero attempts: it made no call, so it is not dispatched and has nothing to settle.
  const all = record.items.map(item => item.ticket), ran = all.slice(0, account.calls.tickets), settled = tickets.map(entry => entry.ticketId);
  const skipped = ran.filter((_, i) => account.attempts?.[i] === 0), planned = ran.filter(id => !skipped.includes(id));
  expect(new Set(settled).size === settled.length && settled.every(id => planned.includes(id)), 'Ticket settlements must be distinct tickets this run dispatched');
  expect(guardian === null || (guardian && typeof guardian.agentId === 'string' && count(guardian.harnessEq) && [true, false, null].includes(guardian.finished)),
    'guardian must be a measure-spawn subagent row or null');

  // A main-session dispatch makes no Guardian call.
  const guarded = record.dispatch !== 'main-session';
  expect(guarded || guardian === null, 'A main-session run has no Guardian call to settle');
  const estimate = record.guardian.estimated, guardianTokens = guardian?.harnessEq ?? null;
  const stopLine = record.budget?.stopLine ?? null, wholeOutput = output === undefined ? null
    : { unit: 'output', spentTokens: output.complete ? output.tokens : null, ...(output.complete ? {} : { measuredTokens: output.tokens }), stopLine,
      reached: stopLine === null ? null : output.tokens >= stopLine ? true : output.complete ? false : null };
  const blocked = [...tickets.filter(entry => entry.budgetGate === 'blocked').map(entry => `ticket-gate-blocked:${entry.ticketId}`),
    guardian?.finished === true && guardianTokens > estimate ? 'guardian-over-estimate' : null, wholeOutput?.reached === true ? 'output-stop-line-reached' : null].filter(Boolean);
  const unknown = [...planned.filter(id => !settled.includes(id)).map(id => `ticket-unsettled:${id}`),
    ...tickets.filter(entry => entry.budgetGate === 'unknown').map(entry => `ticket-gate-unknown:${entry.ticketId}`),
    !guarded ? null : guardian === null ? 'guardian-usage-missing' : guardian.finished !== true ? 'guardian-usage-partial' : null, wholeOutput?.reached === null ? 'output-not-measured' : null].filter(Boolean);
  const ticketTokens = tickets.reduce((total, entry) => total + entry.spentTokens, 0);
  const body = { schemaVersion: 1, stage: 'offline-run-settlement', launchable: false, unit: UNIT, recordDigest: record.digest,
    authorizedTokens: record.tickets.authorized, guardianEstimateTokens: estimate, ticketTokens, guardianTokens, totalTokens: ticketTokens + (guardianTokens ?? 0),
    runGate: blocked.length ? 'blocked' : unknown.length ? 'unknown' : 'clear', reasons: [...blocked, ...unknown],
    ...(wholeOutput ? { wholeOutput } : {}),
    undispatchedTickets: all.slice(account.calls.tickets), skippedTickets: skipped,
    tickets: tickets.map(entry => ({ ticketId: entry.ticketId, spentTokens: entry.spentTokens, budgetGate: entry.budgetGate, settlementDigest: entry.digest })),
    unresolved: UNRESOLVED };
  return { ...body, digest: digest(body) };
}
