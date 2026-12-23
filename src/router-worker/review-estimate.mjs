import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { digest } from '../loop/contracts.mjs';
import { flagPaths } from './review-triggers.mjs';

// What a reviewer call of a batch will cost, estimated at "before" from the tickets it flags: a fixed part plus a part per
// flagged ticket. With no settled reviewer call of the team the parts are the kit's defaults, from a real instance's first
// reviews (a first ticket 45000 to 110000 tokens, each further one 20000 to 30000).
export const REVIEW_DEFAULT = { fixed: 60000, perTicket: 30000 };
// Only a reviewer's latest calls are fitted, so one heavy call lifts its line until it ages out instead of for good. A call the
// external reviewer answered takes a place among them and is not fitted: it has no token figure, and 0 would bend the line down.
export const RECENT_CALLS = 10;
const readJSON = path => { try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return null; } };
const sealedAs = (value, stage) => Boolean(value) && typeof value === 'object' && value.stage === stage && (({ digest: recorded, ...body }) => recorded === digest(body))(value);
const count = value => Number.isSafeInteger(value) && value > 0;

// Every reviewer call of the archived batches that was metered or that the external reviewer answered, oldest settled first: its
// reviewer, the tickets its last brief held and the tokens it spent, null for an external one. A resumed reviewer's usage is counted on its last attempt, as settle counts it, with that attempt's tickets.
export function reviewHistory(instance, archiveIds) {
  const settled = archiveIds.map(id => ({ id, settlement: readJSON(join(instance, 'batches', id, 'settlement.json')) }))
    .filter(({ id, settlement }) => sealedAs(settlement, 'batch-settled') && settlement.runId === id && typeof settlement.settledAt === 'string' && Array.isArray(settlement.reviews))
    .sort((a, b) => a.settlement.settledAt.localeCompare(b.settlement.settledAt));
  return settled.flatMap(({ id, settlement }) => {
    const verdicts = readJSON(join(instance, 'batches', id, 'reviews.json'))?.entries;
    if (!Array.isArray(verdicts)) return [];
    return settlement.reviews.filter(call => count(call?.spentTokens) || call?.provider === 'codex').flatMap(call => {
      const verdict = verdicts.find(entry => sealedAs(entry, 'review-verdict') && entry.reviewer === call.reviewer && entry.attempt === call.attempt);
      return verdict && Array.isArray(verdict.tickets) && verdict.tickets.length ? [{ reviewer: call.reviewer, tickets: verdict.tickets.length, tokens: call.provider === 'codex' ? null : call.spentTokens }] : [];
    });
  });
}

// The part per ticket is the least-squares slope of the reviewer's recent calls when they span two ticket counts or more, never
// below the default; the fixed part is then the least that puts every observed call on or under the line.
function partsOf(observed) {
  if (!observed.length) return { ...REVIEW_DEFAULT, basis: 'default' };
  const mean = key => observed.reduce((sum, call) => sum + call[key], 0) / observed.length, n = mean('tickets'), t = mean('tokens');
  const spread = observed.reduce((sum, call) => sum + (call.tickets - n) ** 2, 0);
  const slope = spread ? observed.reduce((sum, call) => sum + (call.tickets - n) * (call.tokens - t), 0) / spread : 0;
  const perTicket = Math.max(REVIEW_DEFAULT.perTicket, Math.ceil(slope));
  return { fixed: Math.max(0, ...observed.map(call => call.tokens - perTicket * call.tickets)), perTicket, basis: 'history' };
}

const basisSaid = ({ basis, observations, recent }) => (basis === 'history' ? `from the ${recent ? `${observations} metered of the ` : ''}last ${recent ?? observations} settled reviewer call(s) of this team`
  : `the kit default: ${recent ? `none of the last ${recent} settled reviewer call(s) of this team was metered` : 'no settled reviewer call of this team'}`);
const said = entry => `${entry.reviewer}${entry.provider ? ` (external reviewer ${entry.provider}; internal on fallback)` : ''}: ${entry.tickets.length} flagged ticket(s) (${entry.tickets.join(', ')}) are estimated at ${entry.estimate} tokens (${entry.fixed} + ${entry.perTicket} per ticket, ${basisSaid(entry)})`;
const fitOf = ({ fixed, perTicket }, authorization) => Math.max(1, Math.ceil((authorization - fixed) / perTicket) - 1);

// `tickets`: [{ id, paths, declared }], paths being the granted and the expected ones. Each reviewer they flag, with its estimate;
// `over` are the ones at or past the authorization with two flagged tickets or more (one ticket cannot be split by moving tickets), `warnings`
// the lines for those at 80% of it or more otherwise. `routed`: the roles the frozen setting sends to the external reviewer, whose
// estimate is the internal reviewer's on a fallback.
export function reviewEstimate({ review, tickets, authorization, history, routed = [] }) {
  const reviewers = review.reviewers.map(reviewer => {
    const flaggedIds = tickets.filter(ticket => flagPaths(review, ticket.paths, ticket.declared).required.includes(reviewer)).map(ticket => ticket.id);
    const recent = history.filter(call => call.reviewer === reviewer).slice(-RECENT_CALLS), observed = recent.filter(call => call.tokens !== null), { fixed, perTicket, basis } = partsOf(observed);
    return { reviewer, ...(routed.includes(reviewer) ? { provider: 'codex' } : {}), tickets: flaggedIds, estimate: fixed + perTicket * flaggedIds.length, fixed, perTicket, basis, observations: observed.length, ...(recent.length > observed.length ? { recent: recent.length } : {}) };
  }).filter(entry => entry.tickets.length);
  const over = reviewers.filter(entry => entry.estimate >= authorization && entry.tickets.length > 1).map(entry => ({ ...entry,
    fit: fitOf(entry, authorization), said: said(entry) }));
  const warnings = reviewers.filter(entry => 5 * entry.estimate >= 4 * authorization && !over.some(other => other.reviewer === entry.reviewer))
    .map(entry => `${said(entry)}, 80% or more of the authorization per reviewer call of ${authorization}. A call past it is only found at settle; consider moving flagged tickets to a later batch`);
  return { authorization, reviewers, warnings, over };
}

// For plan-check: the estimate with how many flagged tickets fit in one batch for each reviewer, and one line per reviewer.
export function estimateReport({ authorization, reviewers, warnings }) {
  // `fitOf` is never below 1, as a batch that flags one ticket is not refused: here 0 says that one alone reaches the authorization.
  const fitted = reviewers.map(entry => ({ ...entry, fit: entry.fixed + entry.perTicket >= authorization ? 0 : fitOf(entry, authorization) }));
  const fits = entry => (entry.fit ? `at most ${entry.fit} flagged ticket(s) fit in one batch`
    : `one flagged ticket alone is estimated at ${entry.fixed + entry.perTicket}, at or past the authorization per reviewer call of ${authorization}; a batch that flags one ticket is not refused for it`);
  return { authorization, reviewers: fitted, lines: fitted.map(entry => `${said(entry)}; ${fits(entry)}`), warnings };
}
