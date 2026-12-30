import { isDeepStrictEqual } from 'node:util';
import { runFaultOf } from './run-args.mjs';

// Whether the return of a batch, and the meter when there is one, show the resume the return names. Every value the engine
// (.claude/workflows/run-n-rounds.js) derives from the spend of the calls, from the resume or for the Guardian's gate has its
// relation in RELATIONS; such a field the engine adds goes there. A ticket's statuses and verification enter the relations
// as given: they are not checked against what its agents reported.
const listOf = value => Array.isArray(value) ? value : [];
const sumOf = figures => figures.reduce((total, { tokens }) => total + tokens, 0);
const past = (spent, ceiling) => spent >= 0.8 * ceiling;
const UNKNOWN_EFFECTS = ['error', 'null_result', 'invalid_worker_result'];
const EXECUTED = ['succeeded', 'terminal_stop', 'check_only'];

const figureOf = (entry, duty, attempt, tokens, made, reported) => ({ iter: entry?.iter, ticket: entry?.ticket ?? null, duty, attempt, tokens, made, reported: made && reported });
// The figure the engine wrote for each call, in the order it made them: null for a call that reported at no spend, never 0.
const figuresOf = ({ results, guardian, guardianTokens }) => [...listOf(results).flatMap(entry => [
  ...listOf(entry?.priorAttempts).flatMap(prior => [figureOf(entry, 'exec', prior?.attempt, prior?.workerTokens, true, true), figureOf(entry, 'check', prior?.attempt, prior?.verifierTokens, true, true)]),
  figureOf(entry, 'exec', entry?.attempts, entry?.workerTokens, !['check_only', 'skipped'].includes(entry?.workerStatus), Boolean(entry?.worker)),
  figureOf(entry, 'check', entry?.attempts, entry?.verifierTokens, entry?.verifierDispatched === true, Boolean(entry?.verifier))]),
figureOf(null, 'guard', null, guardianTokens, true, guardian?.status === 'ok')];
const madeOf = result => figuresOf(result).filter(figure => figure.made);
const ticketCallsOf = result => madeOf(result).filter(figure => figure.duty !== 'guard');
const asWritten = ({ tokens, made, reported }) => tokens === null ? reported : Number.isSafeInteger(tokens) && (reported ? tokens > 0 : made ? tokens >= 0 : tokens === 0);

// A resume replays the first calls of the run and none after a call that ran live.
function claimHolds(result) {
  const made = madeOf(result), missed = made.filter(figure => figure.tokens === null).length, live = made.findIndex(figure => figure.tokens > 0);
  return missed > 0 && live >= 0 && made.findLastIndex(figure => figure.tokens === null) < live && isDeepStrictEqual(result.budgetStatus.unmeasured, { calls: missed, cause: 'resumed-run' });
}

const retryRefused = (entry, most) => entry.verificationRequired === true && entry.deliveryRequired !== true && entry.workerStatus === 'succeeded' && entry.terminalStopRequested !== true
  && entry.ownershipViolation !== true && entry.verificationStatus === 'failed' && !entry.verifierGroundingFailure && entry.verifier?.pass === false && entry.attempts < most;
// The gate decisions the calls of the run imply, each with the spend and the replayed calls before it. Only a stop line reached keeps a call from being made.
function gatesOf(result) {
  const asked = result.results.flatMap(entry => {
    const own = figuresOf({ results: [entry] }).filter(({ duty, made, attempt }) => duty !== 'guard'
      && (made || (duty === 'check' && attempt === entry.attempts && entry.verificationRequired === true && ![...UNKNOWN_EFFECTS, 'skipped'].includes(entry.workerStatus))));
    return [...own, ...(retryRefused(entry, result.maxAttemptsPerTicket) ? [figureOf(entry, 'exec', entry.attempts + 1, 0, false, false)] : [])];
  });
  const last = result.results.at(-1), { ceiling, gateTrace } = result.budgetStatus;
  // The return does not say whether the ticket not reached was check-only, so either first call of it is accepted.
  const next = last && result.runIncomplete === true && past(sumOf(asked), ceiling) && last.workerStatus !== 'error' && last.terminalStopRequested !== true
    ? [figureOf({ iter: last.iter + 1 }, gateTrace.at(-1)?.spawn === 'verifier' ? 'check' : 'exec', 1, 0, false, false)] : [];
  return [...asked, ...next].map(({ duty, iter, attempt, made }, i, all) => {
    const before = all.slice(0, i), unmeasuredCalls = before.filter(figure => figure.tokens === null).length;
    return { spawn: duty === 'exec' ? 'worker' : 'verifier', iter, attempt, loopSpent: sumOf(before), dispatched: made, ...(unmeasuredCalls ? { unmeasuredCalls } : {}) };
  });
}
function gatesHold(result) {
  const gates = gatesOf(result);
  return isDeepStrictEqual(result.budgetStatus.gateTrace, gates) && gates.every(gate => gate.dispatched === !past(gate.loopSpent, result.budgetStatus.ceiling));
}

function estimateHolds(estimate, { id, kind, tokens, made }) {
  if (estimate === null) return true;
  const { estimatedTokens } = estimate;
  return made && tokens !== null && isDeepStrictEqual(estimate, { id, kind, estimatedTokens, measuredTokens: tokens, variancePct: Math.round(((tokens - estimatedTokens) / estimatedTokens) * 100000) / 1000 + 0 });
}
const estimatesHold = result => result.results.every(entry => { const id = kind => `${result.runId}:iter${entry.iter}:${kind}`;
  return estimateHolds(entry.estimates.worker, { id: id('worker'), kind: 'worker', tokens: entry.workerTokens, made: !['check_only', 'skipped'].includes(entry.workerStatus) })
    && estimateHolds(entry.estimates.verifier, { id: id('verifier'), kind: 'verifier', tokens: entry.verifierTokens, made: entry.verifierDispatched === true }); });
function coachingHolds({ results, coaching }) {
  const observations = results.flatMap(entry => [entry.estimates.worker, entry.estimates.verifier]).filter(Boolean).map(estimate => ({ ...estimate, beyondThreshold: Math.abs(estimate.variancePct) > 50 }));
  return isDeepStrictEqual(coaching.observations, observations) && coaching.beyondThresholdCount === observations.filter(entry => entry.beyondThreshold).length;
}

function haltHolds(result) {
  const last = result.results.at(-1), { ceiling } = result.budgetStatus, spent = sumOf(ticketCallsOf(result)), named = /^token-burnout Q5: loop-spent (\d+) \(session baseline \d+ excluded\) >= 80% of (\d+)$/.exec(result.haltReason);
  const stopped = Boolean(last) && past(spent, ceiling) && last.workerStatus !== 'error' && last.terminalStopRequested !== true;
  return stopped ? Boolean(named) && Number(named[1]) === spent && Number(named[2]) === ceiling : !result.haltReason.startsWith('token-burnout Q5');
}

const countsHold = result => { const { results } = result, count = test => results.filter(test).length;
  return Object.entries({ dispatchedCount: results.length, itersRun: results.length, remainingRounds: result.rounds - results.length,
    workerSucceededCount: count(entry => ['succeeded', 'terminal_stop'].includes(entry.workerStatus)), verificationRequiredCount: count(entry => entry.verificationRequired),
    verificationPassedCount: count(entry => entry.verificationStatus === 'passed'), doneCount: count(entry => entry.done),
    deliveryPendingCount: count(entry => ['pending', 'failed'].includes(entry.deliveryStatus)), recoveryRequiredCount: count(entry => entry.needsRecovery) }).every(([name, value]) => result[name] === value); };

function flagsHold(result) {
  const { results, guardian, budgetStatus: { tripped }, haltRequiresAcknowledgement: halted } = result, clean = guardian.status === 'ok' && guardian.verdict === 'clean', queued = result.fixRetestQueue.length + result.recoveryQueue.length > 0;
  const allPassed = results.length > 0 && clean && !queued && results.every(entry => EXECUTED.includes(entry.workerStatus) && entry.sideEffects !== 'unknown' && entry.done && (!entry.verificationRequired || entry.verificationStatus === 'passed'));
  return result.budgetGateTripped === tripped && result.allPassed === allPassed && result.nextInvocationBlocked === (!clean || queued || tripped || halted)
    && result.safeToContinue === (allPassed && !result.runIncomplete && !result.planShortfall && !tripped && !halted);
}

const said = (tokens, kind) => tokens === null ? `tokens not measured${kind ? ` (${kind})` : ''}` : `~${tokens} tok${kind ? ` ${kind}` : ''}`;
function lifecycleLineHolds(line, entry, most) {
  if (entry.workerStatus === 'skipped') return line.endsWith(', not dispatched');
  if (entry.workerStatus === 'check_only') return line.endsWith(`, check only: the worker was not dispatched, ${said(entry.verifierTokens, 'verifier')}`);
  const earlier = entry.priorAttempts.map(prior => `${said(prior.workerTokens, 'worker')} / ${said(prior.verifierTokens, 'verifier')}`).join(', ');
  return line.includes(`, ${said(entry.workerTokens, 'worker')}${entry.verifier ? ` / ${said(entry.verifierTokens, 'verifier')}` : ''}${earlier ? ` (attempt ${entry.attempts} of ${most}; earlier attempts ${earlier})` : ''}, `);
}
function logsHold({ results, mainSessionTodo, haltReason, guardianTokens, maxAttemptsPerTicket }) {
  const [header, ...lines] = mainSessionTodo.lifecycleEntries, halt = `, dispatched ${results.length}, halt: ${haltReason}`;
  return header.includes(halt) && mainSessionTodo.messagesLogBlock.includes(halt) && lines.length === results.length + 1
    && results.every((entry, i) => lifecycleLineHolds(lines[i], entry, maxAttemptsPerTicket)) && lines.at(-1).endsWith(`, ${said(guardianTokens)}`);
}

// Both texts word for word as the engine writes them.
const INCONSISTENT = "guardian verdict 'clean' without all four flags explicitly at passing values (runaway=false, missedHalt=false, budgetGate=true, droppedFixRetest=false) — demoted to main-session-action-required (fail-closed)";
const gateUnverified = ({ budgetStatus }) => `budget-gate-unverified:resumed-run: ${budgetStatus.unmeasured.calls} call(s) not measured (the run was resumed and took these results from its log); loopSpent is a lower bound, and the whole spend is known only from the transcripts`;
function demotionHolds({ guardian, guardianConsistencyFailure: failure }) {
  const passing = guardian.runawayDetected === false && guardian.missedHaltRisk === false && guardian.budgetGateCorrect === true && guardian.droppedFixRetest === false;
  return failure === null ? guardian.verdict !== 'clean' || passing
    : failure === INCONSISTENT && guardian.status === 'ok' && !passing && guardian.verdict === 'main-session-action-required' && guardian.findings.includes(INCONSISTENT);
}

const RELATIONS = {
  figures: result => figuresOf(result).every(asWritten),
  unmeasured: claimHolds,
  loopSpent: result => result.budgetStatus.loopSpent === sumOf(madeOf(result)),
  overshootTokens: ({ budgetStatus }) => budgetStatus.overshootTokens === Math.max(0, budgetStatus.loopSpent - budgetStatus.ceiling),
  tripped: ({ budgetStatus }) => budgetStatus.tripped === past(budgetStatus.loopSpent, budgetStatus.ceiling),
  gateTrace: gatesHold,
  estimates: estimatesHold,
  coaching: coachingHolds,
  haltReason: haltHolds,
  haltAndQueues: result => runFaultOf(result, true) === null,
  counts: countsHold,
  flags: flagsHold,
  logs: logsHold,
  guardianError: ({ guardian, guardianError }) => guardian.status === 'ok' ? guardianError === null : guardian.status === 'unavailable' && typeof guardianError?.code === 'string',
  guardianConsistencyFailure: demotionHolds,
  budgetFinding: result => result.guardian.budgetGateCorrect === true || result.guardian.findings.at(-1) === gateUnverified(result),
};
// A field that is absent or of another type makes its relation throw or compare unequal: either way the relation does not hold.
const holds = (relation, result) => { try { return relation(result) === true; } catch { return false; } };
export const brokenRelations = result => Object.keys(RELATIONS).filter(name => !holds(RELATIONS[name], result));

// `calls` is what the meter showed, absent without one: a replayed call had finished, and a call was cut at the first live call or before it.
// `startedBefore` names the call made next after a refused agent, when that is another call than its own.
function meterAgrees({ result, findings, calls }) {
  const made = madeOf(result), live = made.findIndex(figure => figure.tokens > 0), same = (a, b) => a.ticket === b.ticket && a.duty === b.duty && a.attempt === b.attempt;
  return !calls || (calls.length === made.length && calls.every((call, i) => same(call, made[i]) && (made[i].tokens !== null || call.finished === true))
    && findings.filter(finding => finding.code === 'CALL_ABANDONED').every(cut => made.findIndex(figure => same(cut.startedBefore ?? cut, figure)) <= live));
}
// The engine's own findings and no other: any other list may hold a ground of the Guardian's own.
const onlyTheGate = result => { const { guardian } = result, own = [...(result.guardianConsistencyFailure === null ? [] : [INCONSISTENT]), gateUnverified(result)];
  return guardian.budgetGateCorrect === false && guardian.verdict === 'main-session-action-required' && ['runawayDetected', 'missedHaltRisk', 'droppedFixRetest'].every(flag => guardian[flag] === false)
    && Array.isArray(guardian.newPatternCandidates) && !guardian.newPatternCandidates.length && isDeepStrictEqual(guardian.findings, own); };
// The output is not measured whole for the cut agents alone: any other reading, and a missing one, stays a ground of its own.
const onlyTheCut = findings => { const cut = findings.filter(finding => finding.code === 'CALL_ABANDONED').map(finding => finding.agentId), unread = findings.filter(finding => finding.code === 'OUTPUT_NOT_MEASURED');
  return unread.length > 0 && unread.every(finding => Array.isArray(finding.readings) && finding.readings.every(entry => entry.reading === 'partial' && cut.includes(entry.agentId))); };
// The codes that a resume alone caused: none unless every relation holds and the meter agrees.
export const resumeCaused = ({ result, findings, calls }) => brokenRelations(result).length || !meterAgrees({ result, findings, calls }) ? []
  : ['CALL_ABANDONED', ...(onlyTheGate(result) ? ['GUARDIAN_ATTENTION'] : []), ...(onlyTheCut(findings) ? ['OUTPUT_NOT_MEASURED'] : [])];
