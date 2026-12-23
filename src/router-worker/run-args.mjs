import { readFileSync, realpathSync, lstatSync } from 'node:fs';
import { join, resolve, isAbsolute } from 'node:path';
import { canonical, digest, bytesDigest, parseJSON } from '../loop/contracts.mjs';
import { runWorkflow } from '../../scripts/lib/workflow-harness.mjs';
import { compile } from './compile.mjs';
import { rulesSection } from './worker-rules.mjs';
import { isSearch } from './search.mjs';

// Rollout gate G-05. Builds the complete arguments of the existing count engine
// from compiled previews and the roster, so count, Q5 ceiling, failure policy
// and Guardian are frozen facts of the run and not values a caller may omit.
const DUTIES = ['exec', 'check', 'guard'];
const RUN_FIELDS = ['rounds', 'date', 'nextLifecycleNumber', 'runId', 'budgetCeilingTokens', 'estimatedOutputTokens', 'guardianEstimateTokens'];
export const ENGINE = '.claude/workflows/run-n-rounds.js';
const ROSTER = 'agents/roster.md';
const WRAPPER = /^\.claude\/agents\/([A-Za-z0-9._-]+)\.md$/;
const UNRESOLVED = ['in-run-owner-stop-observation', 'guardian-runtime-prompt', 'runtime-isolation-and-lease-at-launch',
  'retry-continuation', 'real-usage-settlement', 'live-registry-and-session-freshness'];

class Refusal extends Error { constructor(code, reason) { super(reason); this.code = code; } }
const need = (condition, code, reason) => { if (!condition) throw new Refusal(code, reason); };
const positive = value => Number.isSafeInteger(value) && value >= 1;
const sum = values => values.reduce((total, n) => total + n, 0);
const readRegular = (root, path) => {
  need(lstatSync(join(root, path), { throwIfNoEntry: false })?.isFile(), 'INVALID_RUN', `${path} is missing from the team root`);
  return readFileSync(join(root, path));
};

function staffedWrappers(rosterText) {
  const rows = rosterText.split('\n').filter(line => line.startsWith('|')).map(line => line.split('|').slice(1, -1).map(cell => cell.trim()))
    .filter(cells => cells.length === 6 && cells[5] === 'active' && WRAPPER.test(cells[2]));
  return Object.fromEntries(rows.map(cells => [cells[0], WRAPPER.exec(cells[2])[1]]));
}

// parseJSON's own default bound, named here so the refusal can state it.
export const MAX_ARGS_BYTES = 1024 * 1024;
const OPTIONAL_RUN_FIELDS = ['launchManifestDigest', 'maxAttemptsPerTicket', 'dispatch'];
const DISPATCH = ['engine', 'main-session'];
// Owner decision 2026-11-16: retries are made by the same agents. The engine cannot resume an agent, so an
// engine run makes one attempt per ticket unless RUN.json asks for its fresh-agent retry; a main-session
// dispatch resumes its agents and allows one retry.
const DEFAULT_ATTEMPTS = { engine: 1, 'main-session': 2 };

function validateRun(run, count) {
  need(run && typeof run === 'object' && !Array.isArray(run)
    && Object.keys(run).every(key => RUN_FIELDS.includes(key) || OPTIONAL_RUN_FIELDS.includes(key))
    && RUN_FIELDS.every(key => key in run), 'INVALID_RUN',
  `run must carry exactly ${RUN_FIELDS.join(', ')} and optionally ${OPTIONAL_RUN_FIELDS.join(', ')}`);
  need(positive(run.rounds) && positive(run.nextLifecycleNumber) && positive(run.budgetCeilingTokens) && positive(run.estimatedOutputTokens) && positive(run.guardianEstimateTokens)
    && typeof run.date === 'string' && typeof run.runId === 'string'
    && (run.maxAttemptsPerTicket === undefined || [1, 2, 3].includes(run.maxAttemptsPerTicket))
    && (run.dispatch === undefined || DISPATCH.includes(run.dispatch)), 'INVALID_RUN', 'run fields have the wrong type');
  need(run.rounds === count, 'COUNT_MISMATCH', `the owner count ${run.rounds} must equal the ${count} frozen ticket(s); re-freeze a shorter or longer board`);
}

// The arguments of the engine for one run. The key order is part of the launch script (launchScript).
const argsOf = ({ run, standingBatch, workerRules, guard, allowed, plan }) => ({ rounds: run.rounds, date: run.date, nextLifecycleNumber: run.nextLifecycleNumber, runId: run.runId,
  // ADR 0010, amendment of 2026-12-03: in a standing batch a failed check skips its dependents only; after verifies the passed tickets alone.
  executionMode: 'wrappers', failurePolicy: standingBatch === true ? 'skip-dependents' : 'halt-on-failure', maxAttemptsPerTicket: run.maxAttemptsPerTicket ?? DEFAULT_ATTEMPTS[run.dispatch ?? 'engine'],
  budgetCeilingTokens: run.budgetCeilingTokens,
  ...(run.launchManifestDigest === undefined ? {} : { launchManifestDigest: run.launchManifestDigest }),
  // The workers' rules ride once per batch; the engine appends each duty's section to every prompt of that duty.
  ...(standingBatch === true ? { standingBatch: true, workerRules: { exec: rulesSection(workerRules, 'exec'), check: rulesSection(workerRules, 'check') }, guardRules: rulesSection(workerRules, 'guard') } : {}),
  guardianAgentType: guard, allowedAgentTypes: allowed, plan });

async function engineAccepts({ args, count, standingBatch, teamRoot }) {
  // The dry run reads the arguments as bounded JSON, and the launch script embeds them: a batch past that bound is refused by its size.
  const size = Buffer.byteLength(canonical(args)), rules = standingBatch === true ? Buffer.byteLength(canonical([args.workerRules, args.guardRules])) : 0;
  need(size <= MAX_ARGS_BYTES, 'ARGS_TOO_LARGE', `The frozen arguments are ${size} bytes, over the ${MAX_ARGS_BYTES} the engine's arguments may hold: ${count} ticket(s), whose briefs take ${size - rules} bytes, and the workers' rules ${rules} bytes. Move tickets to a later batch, or shorten the rules files`);
  // The real validator judges the arguments; the aborting agent keeps the dry run at zero dispatch.
  const dry = await runWorkflow({ scriptPath: join(teamRoot, ENGINE), args: parseJSON(canonical(args), MAX_ARGS_BYTES),
    agentImpl: () => { throw Error('freeze-abort: no dispatch while freezing') } });
  need(dry.result?.errorCode !== 'invalid-args', 'ENGINE_REJECTED',
    `The engine validator rejected the arguments: ${(dry.result?.validationErrors ?? []).join('; ').slice(0, 600)}`);
}
const refusalOf = error => ({ errors: [error instanceof Refusal ? { code: error.code, field: 'run', reason: error.message } : { code: 'INVALID_RUN', field: 'run', reason: 'Expected bounded, canonical JSON inputs' }] });

export const planOf = (items, dependsOn, checkOnly) => items.map((item, i) => ({ ...item, ...(dependsOn?.[i]?.length ? { dependsOn: dependsOn[i] } : {}), ...(checkOnly?.[i] ? { checkOnly: true } : {}) }));

// For plan-check: what a freeze refuses of the run's own fields and of the size, with the compiled items at hand; {} when nothing.
export async function draftRun({ run, count, plan, workerRules, wrappers, teamRoot }) {
  try {
    validateRun(run, count);
    readRegular(teamRoot, ENGINE);
    await engineAccepts({ args: argsOf({ run, standingBatch: true, workerRules, guard: wrappers.guard, allowed: Object.values(wrappers).sort(), plan }), count, standingBatch: true, teamRoot });
    return {};
  } catch (error) { return refusalOf(error); }
}

// `dependsOn`: standing batch only, per input the ids of earlier tickets of this run it builds on.
// `checkOnly`: standing batch only, per input whether the engine dispatches the checker alone (the kit decides it, batch.mjs).
export async function freezeRun({ inputs, run, teamRoot, methodBundle, standingBatch, dependsOn, checkOnly }) {
  try {
    need(typeof teamRoot === 'string' && isAbsolute(teamRoot) && resolve(teamRoot) === teamRoot
      && lstatSync(teamRoot, { throwIfNoEntry: false })?.isDirectory() && realpathSync(teamRoot) === teamRoot, 'INVALID_RUN', 'A canonical team root is required');
    need(Array.isArray(inputs) && inputs.length >= 1 && inputs.length <= 300, 'INVALID_RUN', 'inputs must list 1 to 300 compiler inputs');
    need(dependsOn === undefined || (standingBatch === true && Array.isArray(dependsOn) && dependsOn.length === inputs.length
      && dependsOn.every(ids => Array.isArray(ids) && ids.every(id => typeof id === 'string'))), 'INVALID_RUN', 'dependsOn is given only for a standing batch, one list of ticket ids per input');
    need(checkOnly === undefined || (standingBatch === true && Array.isArray(checkOnly) && checkOnly.length === inputs.length && checkOnly.every(flag => typeof flag === 'boolean')), 'INVALID_RUN', 'checkOnly is given only for a standing batch, one boolean per input');
    const frozen = inputs.map(input => parseJSON(canonical(input))), previews = frozen.map(input => compile(input, { methodBundle, standingBatch }));
    const failed = previews.find(preview => preview.errors);
    if (failed) return { errors: failed.errors };
    validateRun(run, frozen.length);
    const tickets = frozen.map(input => input.ticket.id);
    need(new Set(tickets).size === tickets.length, 'DUPLICATE_TICKET', 'A ticket appears twice in one run');
    const policy = frozen[0].policy, policyDigest = digest(policy);
    need(frozen.every(input => digest(input.policy) === policyDigest), 'POLICY_MISMATCH', 'Every ticket of one run must carry the same policy');

    const roster = readRegular(teamRoot, ROSTER), staffed = staffedWrappers(roster.toString('utf8'));
    for (const duty of DUTIES) need(staffed[`worker-${duty}`] === policy.profiles[duty].wrapper, 'DUTY_NOT_STAFFED',
      `The roster has no active worker-${duty} row staffed by the policy wrapper`);

    const estimated = sum(frozen.map(input => input.proposal.estimate.execTokens + input.proposal.estimate.checkTokens));
    const authorized = sum(frozen.map(input => input.mandate.budgetTokens));
    // The engine meters output tokens of the turn (the runtime's budget.spent()) and stops dispatching at 80% of the
    // ceiling. Ticket estimates and authorizations are in input+cache_creation and are never compared with it.
    need(5 * run.estimatedOutputTokens < 4 * run.budgetCeilingTokens, 'BUDGET_BELOW_ESTIMATE',
      'The output estimate reaches the 80% line at which the engine stops; the run could not finish on estimate');
    need(run.budgetCeilingTokens <= 3 * run.estimatedOutputTokens, 'BUDGET_CEILING_TOO_LOOSE',
      'The ceiling is more than three times the output estimate; it would not stop a runaway');

    const args = argsOf({ run, standingBatch, workerRules: policy.workerRules, guard: policy.profiles.guard.wrapper, allowed: Object.values(staffed).sort(),
      plan: planOf(previews.map(preview => preview.enginePlanItem), dependsOn, checkOnly) });
    const engine = readRegular(teamRoot, ENGINE);
    await engineAccepts({ args, count: frozen.length, standingBatch, teamRoot });

    const body = { schemaVersion: 1, stage: 'run-args-frozen-offline', launchable: false, argsDigest: digest(args), dispatch: run.dispatch ?? 'engine', maxAttemptsPerTicket: args.maxAttemptsPerTicket,
      engineDigest: bytesDigest(engine), rosterDigest: bytesDigest(roster), policyDigest,
      items: frozen.map((input, i) => ({ ticket: tickets[i], inputDigest: digest(input), previewDigest: previews[i].manifest.digest, authorizedTokens: input.mandate.budgetTokens })),
      // Only the count engine meters output tokens. A main-session dispatch is bounded by its attempt cap and, per ticket, by the authorization the dispatch gate enforces.
      budget: { unit: 'output', enforced: (run.dispatch ?? 'engine') === 'engine', ceiling: run.budgetCeilingTokens, stopLine: Math.floor(run.budgetCeilingTokens * 4 / 5), estimatedOutput: run.estimatedOutputTokens },
      tickets: { unit: 'input+cache_creation', estimated, authorized },
      // The Guardian belongs to the run, not to a ticket; run settlement compares its measured usage with this.
      guardian: { unit: 'input+cache_creation', estimated: run.guardianEstimateTokens }, unresolved: UNRESOLVED };
    return { args, record: { ...body, digest: digest(body) } };
  } catch (error) {
    return refusalOf(error);
  }
}

// The engine's one read of the runtime's `args`. A launch script is the engine with this expression replaced by the frozen
// arguments as a JSON literal, so the PM launches it by path and never retypes the arguments.
const ARGS_READ = "(typeof args === 'string' ? JSON.parse(args) : args) || {}";
// Null when the engine does not read its arguments in exactly that one place.
export function launchScript(engine, args) {
  const parts = engine.toString('utf8').split(ARGS_READ);
  return parts.length === 2 ? parts.join(JSON.stringify(args)) : null;
}
// The script is the engine of `engineDigest` with exactly `args` in the place of the read: the inverse of launchScript.
export function launchedAs(script, args, engineDigest) {
  const parts = script.toString('utf8').split(JSON.stringify(args));
  return parts.length === 2 && bytesDigest(Buffer.from(parts.join(ARGS_READ), 'utf8')) === engineDigest;
}

const SPAWNS = ['worker', 'verifier'];

// The engine's own figures, and for a standing batch its trace of every gate decision. Returns the rule that failed, or null.
function gateFaultOf(result, standing) {
  const budget = result.budgetStatus ?? {}, past = spent => spent >= 0.8 * budget.ceiling;
  if (!(Number.isFinite(budget.ceiling) && Number.isFinite(budget.loopSpent) && budget.tripped === past(budget.loopSpent))) return 'tripped-not-at-stop-line';
  if (!standing) return null;
  const trace = budget.gateTrace;
  if (!Array.isArray(trace) || !trace.every(entry => entry && SPAWNS.includes(entry.spawn) && positive(entry.iter) && positive(entry.attempt)
    && Number.isFinite(entry.loopSpent) && typeof entry.dispatched === 'boolean')) return 'trace-missing';
  if (trace.some(entry => entry.dispatched && past(entry.loopSpent))) return 'dispatched-at-stop-line';
  if (trace.some(entry => !entry.dispatched && !past(entry.loopSpent))) return 'declined-below-stop-line';
  const calls = callsOf(result.results), traced = spawn => trace.filter(entry => entry.dispatched && entry.spawn === spawn).length;
  return traced('worker') === calls.exec && traced('verifier') === calls.check ? null : 'calls-not-traced';
}

// The engine's own rules, as .claude/workflows/run-n-rounds.js applies them to a result (ADR 0010, amendment of 2026-12-10).
const UNKNOWN_EFFECTS = ['error', 'null_result', 'invalid_worker_result'];
// 'unproven': no clause failed and one could not be proved; the engine keeps it out of fix-retest and in recovery, and does not retry it.
const fixRetestOf = r => r.workerStatus !== 'skipped' && r.verificationRequired === true && !['passed', 'unproven'].includes(r.verificationStatus);
const deliveryPending = r => r.deliveryStatus === 'pending' || r.deliveryStatus === 'failed';
const recoveryOf = r => r.workerStatus !== 'skipped' && (fixRetestOf(r) || r.verificationStatus === 'unproven' || [...UNKNOWN_EFFECTS, 'blocked', 'no_progress'].includes(r.workerStatus)
  || r.scopeDrift === true || r.ownershipViolation === true || deliveryPending(r));
// What the engine compares two failed checks by, uncleaned. Equal keys are the same failure to the engine; unequal keys may still
// be, since it cleans the text first (redaction, whitespace, a cut at 300 characters), which the return cannot settle.
function failureKey(verifier) {
  const failing = (Array.isArray(verifier?.commandsRun) ? verifier.commandsRun : []).filter(c => c && c.exitCode !== 0 && !isSearch(c)).map(c => JSON.stringify(c.command) ?? '').sort();
  return JSON.stringify(failing.length ? { failing } : { summary: verifier?.summary });
}
const failureAfter = (r, policy) => policy === 'skip-dependents' && r.done !== true && r.verificationStatus !== 'unproven' ? failureKey(r.verifier) : null;
// The halt the engine's rules require after a dispatched result, in the engine's order; the budget gate is judged by gateFaultOf.
// 'repeated-failure-undecided': the engine may have read this failure as the one before it.
function haltOf(r, policy, lastFailure) {
  if (r.workerStatus === 'error') return 'worker-error';
  if (r.terminalStopRequested === true) return 'terminal-stop';
  if (policy === 'skip-dependents' && r.verifierGroundingFailure) return 'broken-checker';
  const checkFailed = ['failed', 'unproven'].includes(r.verificationStatus) && r.ownershipViolation !== true && r.scopeDrift !== true && !deliveryPending(r);
  if (recoveryOf(r) && (policy === 'halt-on-failure' || (policy === 'skip-dependents' && !checkFailed))) return 'failure-policy-halt';
  const failure = failureAfter(r, policy);
  return failure === null || lastFailure === null ? null : failure === lastFailure ? 'repeated-failure' : 'repeated-failure-undecided';
}
const HALT_REASON = { 'worker-error': 'agent\\(\\) threw', 'terminal-stop': 'terminal-stop', 'broken-checker': 'broken-checker halt', 'failure-policy-halt': 'failure-policy halt', 'repeated-failure': 'repeated-failure halt' };
const sameRecords = (queue, records) => Array.isArray(queue) && queue.length === records.length && queue.every((entry, i) => JSON.stringify(entry) === JSON.stringify(records[i]));

// The engine's return read against the engine's own rules, for a standing batch: no ticket dispatched after a result at which they
// stop the loop, a halt reason the results explain, and every result they send to fix-retest or recovery in that queue. Whether two
// failures that differ in text are one failure is not judged. Returns the rule that failed, or null.
export function runFaultOf(result, standing) {
  if (!standing) return null;
  const results = result.results, policy = result.failurePolicy;
  if (!Array.isArray(results) || !results.every(r => r && typeof r === 'object')) return 'results-unreadable';
  let lastFailure = null, halt = null;
  for (const [i, r] of results.entries()) {
    if (r.workerStatus === 'skipped') continue;
    // The engine retries only a clean execution whose check failed, on a ticket with no landing step.
    if (Array.isArray(r.priorAttempts) && r.priorAttempts.length && !(r.verificationRequired === true && r.deliveryRequired !== true
      && r.priorAttempts.every(a => a?.workerStatus === 'succeeded' && a?.verificationStatus === 'failed'))) return 'retry-not-retryable';
    halt = haltOf(r, policy, lastFailure);
    if (halt && halt !== 'repeated-failure-undecided' && i < results.length - 1) return `dispatched-after-${halt}`;
    lastFailure = failureAfter(r, policy);
  }
  const reason = String(result.haltReason), n = results.length, named = kind => new RegExp(`^${HALT_REASON[kind]} at iter ${n}(?!\\d)`).test(reason);
  if (halt === 'repeated-failure-undecided') halt = named('repeated-failure') ? 'repeated-failure' : null;
  if (halt === 'worker-error' || halt === 'terminal-stop' || (halt && !reason.startsWith('token-burnout Q5'))) {
    if (!named(halt)) return 'halt-reason-not-the-halt';
  } else if (!halt && !reason.startsWith('token-burnout Q5')) {
    if (reason === 'count-complete') { if (result.planShortfall !== false || n !== result.rounds) return 'count-complete-not-complete'; }
    else if (!(reason.startsWith('board-exhausted') && result.planShortfall === true && result.runIncomplete === false)) return 'halt-reason-without-cause';
  }
  const acknowledge = reason !== 'count-complete' && !reason.startsWith('board-exhausted');
  if (result.haltRequiresAcknowledgement !== acknowledge || (acknowledge && result.nextInvocationBlocked !== true)) return 'halt-not-acknowledged';
  if (!sameRecords(result.fixRetestQueue, results.filter(fixRetestOf)) || !results.every(r => r.needsFixRetest === fixRetestOf(r))) return 'fix-retest-queue-mismatch';
  if (!sameRecords(result.recoveryQueue, results.filter(recoveryOf)) || !results.every(r => r.needsRecovery === recoveryOf(r))) return 'recovery-queue-mismatch';
  return (result.fixRetestQueue.length || result.recoveryQueue.length) && result.nextInvocationBlocked !== true ? 'queue-not-blocking' : null;
}

// ADR 0010, amendments of 2026-11-25 and 2026-11-26: what holds a standing batch's commits is a problem in the run itself.
// The budget gate is judged from the engine's own figures, not from the Guardian's view of the ceiling, which is the owner's limits.
// `standing`: the arguments were frozen with standingBatch. Returns null when nothing holds the commits.
export function guardianHold(result, standing) {
  const gateFault = gateFaultOf(result, standing), guardian = result.guardian ?? {};
  return guardian.status !== 'ok' || guardian.verdict === 'halt-and-investigate' || guardian.runawayDetected !== false || guardian.droppedFixRetest !== false || gateFault ? { gateFault } : null;
}

// Arguments frozen without standingBatch keep the earlier rule: settlement recomputes the account and compares it with the one the batch was closed with.
function blockersOf(result, standing) {
  const held = standing ? guardianHold(result, true) !== null : result.guardian.verdict !== 'clean';
  const specific = [
    result.guardian.status !== 'ok' ? 'guardian-unavailable' : held ? 'guardian-not-clean' : null,
    result.budgetGateTripped ? 'budget-gate' : null,
    result.fixRetestQueue.length ? 'fix-retest-pending' : null,
    result.recoveryQueue.length ? 'recovery-pending' : null,
    result.runIncomplete ? 'run-incomplete' : null,
    result.haltRequiresAcknowledgement ? 'halt-requires-acknowledgement' : null,
  ].filter(Boolean);
  // The engine's safeToContinue also requires a clean verdict; in a standing batch the verdict counts only through the hold above.
  const safe = standing ? result.dispatchedCount > 0 && result.doneCount === result.dispatchedCount && result.planShortfall === false : result.safeToContinue === true;
  return specific.length || safe ? specific : ['not-safe-to-continue'];
}

// Every call of an engine return is matched to the frozen arguments. 'accounted'
// says the return is consistent with them; it says nothing about quality:
// read `blockers` for that.
// An engine return from before verifierDispatched carried a verifier estimate for every checker call.
export const checkerCalled = r => r.verifierDispatched ?? (r.estimates?.verifier != null);
// A retried ticket made `attempts` exec calls, and every attempt before the last was verified. A check-only ticket's one attempt has no exec call.
const callsOf = results => ({ exec: sum(results.map(r => (r.workerStatus === 'check_only' ? 0 : r.attempts))), check: sum(results.map(r => Math.max(0, r.attempts - 1) + (checkerCalled(r) ? 1 : 0))) });

// A skipped record is explained when each ticket it names failed its check earlier in the run and the frozen dependsOn lead to it.
function skipExplained(args, results, i) {
  const r = results[i], reach = new Set(), walk = ticket => (args.plan.find(item => item.ticket === ticket)?.dependsOn ?? [])
    .forEach(on => { if (!reach.has(on)) { reach.add(on); walk(on); } });
  walk(args.plan[i].ticket);
  return args.failurePolicy === 'skip-dependents' && r.done === false && Array.isArray(r.skippedBecauseOf) && r.skippedBecauseOf.length > 0
    && r.skippedBecauseOf.every(ticket => { const j = results.findIndex(other => other.ticket === ticket);
      return reach.has(ticket) && j >= 0 && j < i && results[j].done === false && ['failed', 'unproven'].includes(results[j].verificationStatus); });
}

export function accountRun({ args, record, result }) {
  const findings = [], check = (condition, code) => { if (!condition) findings.push(code); };
  try {
    const { digest: recorded, ...body } = record;
    check(recorded === digest(body) && record.argsDigest === digest(args), 'ARGS_NOT_THE_FROZEN_ARGS');
    check(result.runId === args.runId && result.rounds === args.rounds && result.executionMode === 'wrappers'
      && result.failurePolicy === args.failurePolicy && (result.launchManifestDigest ?? null) === (args.launchManifestDigest ?? null)
      && result.budgetStatus?.ceiling === args.budgetCeilingTokens && result.maxAttemptsPerTicket === (args.maxAttemptsPerTicket ?? 1), 'RUN_IDENTITY_MISMATCH');
    const results = result.results;
    check(Array.isArray(results) && results.length <= args.plan.length && result.dispatchedCount === results.length, 'DISPATCH_COUNT_MISMATCH');
    check(results.every((r, i) => r.iter === i + 1 && r.ticket === args.plan[i]?.ticket && r.agentType === args.plan[i]?.agentType), 'CALL_NOT_IN_PLAN');
    // One record per ticket; a retried ticket made `attempts` exec calls, and every attempt before the last was verified. A skipped ticket made none.
    check(results.every(r => Number.isSafeInteger(r.attempts) && r.attempts >= (r.workerStatus === 'skipped' ? 0 : 1) && r.attempts <= (r.workerStatus === 'skipped' ? 0 : args.maxAttemptsPerTicket ?? 1)
      && Array.isArray(r.priorAttempts) && r.priorAttempts.length === Math.max(0, r.attempts - 1)), 'ATTEMPTS_NOT_IN_CAP');
    check(results.every((r, i) => r.workerStatus !== 'skipped' || skipExplained(args, results, i)), 'SKIP_NOT_A_DEPENDENT');
    // The frozen plan decides which tickets run the checker alone; such a record is one attempt with no worker report.
    check(results.every((r, i) => (r.workerStatus === 'check_only' ? args.plan[i]?.checkOnly === true && r.attempts === 1 && r.worker === null : args.plan[i]?.checkOnly !== true || r.workerStatus === 'skipped')), 'CHECK_ONLY_NOT_PLANNED');
    check(typeof result.guardian?.status === 'string', 'GUARDIAN_RECORD_MISSING');
    const todo = result.mainSessionTodo;
    check(todo.lifecycleEntries.length === results.length + 2
      && todo.nextLifecycleNumberAfter === args.nextLifecycleNumber + results.length + 1, 'LIFECYCLE_COUNT_MISMATCH');
    if (findings.length) return { status: 'unaccounted', findings };
    return { status: 'accounted', findings,
      calls: { tickets: results.length, ...callsOf(results), guard: 1 },
      attempts: results.map(r => r.attempts),
      nextLifecycleNumberAfter: todo.nextLifecycleNumberAfter,
      blockers: blockersOf(result, args.standingBatch === true) };
  } catch { return { status: 'unaccounted', findings: [...findings, 'RETURN_UNREADABLE'] }; }
}
