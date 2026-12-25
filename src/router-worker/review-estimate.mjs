import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { digest } from '../loop/contracts.mjs';
import { flagPaths } from './review-triggers.mjs';

// What a reviewer call of a batch will cost, estimated at "before" from the tickets it flags: a fixed part plus a part per
// flagged ticket. With no settled reviewer call of the team the parts are the kit's defaults, from a real instance's first
// reviews (a first ticket 45000 to 110000 tokens, each further one 20000 to 30000).
export const REVIEW_DEFAULT = { fixed: 60000, perTicket: 30000 };
// Only a reviewer's latest calls are fitted, so one heavy call lifts its line until it ages out instead of for good.
export const RECENT_CALLS = 10;
const readJSON = path => { try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return null; } };
const sealedAs = (value, stage) => Boolean(value) && typeof value === 'object' && value.stage === stage && (({ digest: recorded, ...body }) => recorded === digest(body))(value);
const count = value => Number.isSafeInteger(value) && value > 0;
const median = values => { const sorted = values.toSorted((a, b) => a - b), half = sorted.length / 2; return Math.round((sorted[Math.ceil(half) - 1] + sorted[Math.floor(half)]) / 2); };

// Every metered reviewer call of the archived batches, oldest settled first: its reviewer, the tickets its last brief held and
// the tokens it spent. A resumed reviewer's usage is counted on its last attempt, as settle counts it, with that attempt's tickets.
export function reviewHistory(instance, archiveIds) {
  const settled = archiveIds.map(id => ({ id, settlement: readJSON(join(instance, 'batches', id, 'settlement.json')) }))
    .filter(({ id, settlement }) => sealedAs(settlement, 'batch-settled') && settlement.runId === id && typeof settlement.settledAt === 'string' && Array.isArray(settlement.reviews))
    .sort((a, b) => a.settlement.settledAt.localeCompare(b.settlement.settledAt));
  return settled.flatMap(({ id, settlement }) => {
    const verdicts = readJSON(join(instance, 'batches', id, 'reviews.json'))?.entries;
    if (!Array.isArray(verdicts)) return [];
    return settlement.reviews.filter(call => count(call?.spentTokens)).flatMap(call => {
      const verdict = verdicts.find(entry => sealedAs(entry, 'review-verdict') && entry.reviewer === call.reviewer && entry.attempt === call.attempt);
      return verdict && Array.isArray(verdict.tickets) && verdict.tickets.length ? [{ reviewer: call.reviewer, tickets: verdict.tickets.length, tokens: call.spentTokens }] : [];
    });
  });
}

// The part per ticket is the least-squares slope of the reviewer's recent calls when they span two ticket counts or more, never
// below the default. The fixed part of the bound is then the least that puts every observed call on or under the line; the one of
// the typical figure is the median, which one heavy call does not lift, and may be below zero under a steep part per ticket.
function partsOf(observed) {
  if (!observed.length) return { ...REVIEW_DEFAULT, typicalFixed: REVIEW_DEFAULT.fixed, basis: 'default' };
  const mean = key => observed.reduce((sum, call) => sum + call[key], 0) / observed.length, n = mean('tickets'), t = mean('tokens');
  const spread = observed.reduce((sum, call) => sum + (call.tickets - n) ** 2, 0);
  const slope = spread ? observed.reduce((sum, call) => sum + (call.tickets - n) * (call.tokens - t), 0) / spread : 0;
  const perTicket = Math.max(REVIEW_DEFAULT.perTicket, Math.ceil(slope)), rests = observed.map(call => call.tokens - perTicket * call.tickets);
  return { fixed: Math.max(0, ...rests), typicalFixed: median(rests), perTicket, basis: 'history' };
}

// What a call of `tickets` usually costs: the median of the recent calls of that size, which calls of other sizes do not pull;
// with none of that size, the line, never below the default part per ticket.
const typicalOf = (observed, tickets, line) => { const sized = observed.filter(call => call.tickets === tickets).map(call => call.tokens); return sized.length ? median(sized) : Math.max(REVIEW_DEFAULT.perTicket * tickets, line); };

const said = entry => `${entry.reviewer}${entry.provider ? ` (external reviewer ${entry.provider}; internal on fallback)` : ''}: ${entry.tickets.length} flagged ticket(s) (${entry.tickets.join(', ')}) are estimated at ${entry.estimate} tokens (${entry.fixed} + ${entry.perTicket} per ticket, ${entry.basis === 'history' ? `from the last ${entry.observations} settled reviewer call(s) of this team` : 'the kit default: no settled reviewer call of this team'})`;
const fitOf = ({ fixed, perTicket }, authorization) => Math.max(1, Math.ceil((authorization - fixed) / perTicket) - 1);

// `tickets`: [{ id, paths, declared }], paths being the granted and the expected ones. Each reviewer they flag, with its estimate;
// `over` are the ones at or past the authorization with two flagged tickets or more (one ticket cannot be split by moving tickets), `warnings`
// the lines for those at 80% of it or more otherwise. `routed`: the roles the frozen setting sends to the external reviewer, whose
// estimate is the internal reviewer's on a fallback. `estimate` is the bound, which alone decides `over`, `warnings` and what fits;
// `typical` is what a call of this size usually costs (typicalOf).
export function reviewEstimate({ review, tickets, authorization, history, routed = [] }) {
  const reviewers = review.reviewers.map(reviewer => {
    const flaggedIds = tickets.filter(ticket => flagPaths(review, ticket.paths, ticket.declared).required.includes(reviewer)).map(ticket => ticket.id);
    const observed = history.filter(call => call.reviewer === reviewer).slice(-RECENT_CALLS), { fixed, typicalFixed, perTicket, basis } = partsOf(observed);
    return { reviewer, ...(routed.includes(reviewer) ? { provider: 'codex' } : {}), tickets: flaggedIds, estimate: fixed + perTicket * flaggedIds.length, typical: typicalOf(observed, flaggedIds.length, typicalFixed + perTicket * flaggedIds.length), fixed, perTicket, basis, observations: observed.length };
  }).filter(entry => entry.tickets.length);
  const over = reviewers.filter(entry => entry.estimate >= authorization && entry.tickets.length > 1).map(entry => ({ ...entry,
    fit: fitOf(entry, authorization), said: said(entry) }));
  const warnings = reviewers.filter(entry => 5 * entry.estimate >= 4 * authorization && !over.some(other => other.reviewer === entry.reviewer))
    .map(entry => `${said(entry)}, 80% or more of the authorization per reviewer call of ${authorization}; a call of this size typically costs about ${entry.typical} tokens. A call past it is only found at settle; consider moving flagged tickets to a later batch`);
  return { authorization, reviewers, warnings, over };
}

// The typical figure `before` recorded for a reviewer's call (the bound in a record of an earlier kit, which holds no other), or,
// with none recorded, where the PM takes one from.
export function recordedEstimate(batch, reviewer) {
  const entry = batch.reviewEstimate?.reviewers?.find(entry => entry.reviewer === reviewer), estimate = entry?.typical ?? entry?.estimate;
  return estimate ? { estimate } : { estimate: null, pointer: `before made no estimate for ${reviewer} in this batch: give its latest spentTokens above zero in batches/<run id>/settlement.json, or your own estimate above zero when there is none` };
}

// For plan-check: the estimate with how many flagged tickets fit in one batch for each reviewer, and one line per reviewer.
export function estimateReport({ authorization, reviewers, warnings }) {
  // `fitOf` is never below 1, as a batch that flags one ticket is not refused: here 0 says that one alone reaches the authorization.
  const fitted = reviewers.map(entry => ({ ...entry, fit: entry.fixed + entry.perTicket >= authorization ? 0 : fitOf(entry, authorization) }));
  const fits = entry => (entry.fit ? `at most ${entry.fit} flagged ticket(s) fit in one batch`
    : `one flagged ticket alone is estimated at ${entry.fixed + entry.perTicket}, at or past the authorization per reviewer call of ${authorization}; a batch that flags one ticket is not refused for it`);
  return { authorization, reviewers: fitted, lines: fitted.map(entry => `${said(entry)}, the bound that is compared with the authorization; a call of this size typically costs about ${entry.typical} tokens, the estimate for its lifecycle entry; ${fits(entry)}`), warnings };
}
