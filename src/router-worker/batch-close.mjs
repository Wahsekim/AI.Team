import { readFileSync, writeFileSync, appendFileSync, renameSync, rmSync, lstatSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { digest, bytesDigest } from '../loop/contracts.mjs';
import { instanceOf } from './roots.mjs';
import { git, gitRun, acquireLease, releaseLease, readLease, alive } from './lease.mjs';
import { accountRun, guardianHold, runFaultOf, launchedAs } from './run-args.mjs';
import { readBoundary, closeBoundary, reviewBoundary, stateOf, within, LOG_FILE } from './write-boundary.mjs';
import { flagPaths } from './review-triggers.mjs';
import { reviewGate, verdictsOf } from './review-judge.mjs';
import { escalationsOf } from './escalations.mjs';
import { heldCauses } from './held-work.mjs';
import { runCommands, confirmedOf, confirmedGate, declaredEnv, envField, ENV_CHANGED } from './run-commands.mjs';
import { candidateCommits, runGate, scannerFile } from './push-gate.mjs';
import { setAside, productState } from './review-resolve.mjs';
import { leftAt, resumeOf, patchAdvice } from './batch-left.mjs';
import { interfaceChanges } from './packages.mjs';
import { ticketFiles, READ_LIMIT } from './ticket-files.mjs';
import { checkExitsOf } from './command-exit.mjs';
import { searchesOf } from './search-count.mjs';
import { recordsFor } from './external-call-state.mjs';
import { BATCH_FILE, LAUNCH_FILE, AFTER_FILE, PROGRESS_FILE, RETURN_FILE, RESOLUTION_FILE, ARCHIVE, RUN_ID, TICKET_ID, oneLine, changedPaths, contentOf, entriesOf, treeEntriesOf, hooksOf, archiveBatch, plain, proposedTokens, HOOKS_FIRST, HOOKS_MOVED } from './batch.mjs';

// ADR 0010, decisions 12 and 13: what a PM runs when a batch ends in a standing Router/Worker team.
// after: the engine's return is matched against what was frozen, the product is compared with the tickets'
//   paths, the write boundary is closed and the lock released. It decides which tickets may be committed.
// commit: one commit per such ticket, on the batch's branch, then the batch is archived. Nothing is pushed.
const LEDGER = 'pm-decisions.md';
export const LIMITS_PROPOSAL = 'LIMITS.proposed.json';
const shellWord = word => /^[\w@%+=:,./-]+$/.test(word) ? word : `'${word.replace(/'/g, `'\\''`)}'`;
export const IN_PROGRESS = ['index.lock', 'MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'BISECT_LOG', 'rebase-merge', 'rebase-apply'];
// Findings after which no ticket of the batch is committed by the kit: what ran is not what was frozen, or the tree it
// would commit fails its verification and no ticket can be told apart.
export const HOLD_ALL = ['BOUNDARY_CHANGED', 'PRODUCT_HEAD_MOVED', 'PRODUCT_BRANCH_CHANGED', 'GUARDIAN_NOT_CLEAN', 'RUN_FAULT', 'HOOKS_CHANGED', 'HOOKS_WRITTEN', 'HOOK_SAW_NO_WORKER', 'CHECK_RUNS_MISSING', 'VERIFICATION_FAILED', 'ENTRIES_NOT_READ', 'TICKET_FILES_CHANGED_BY_COMMANDS', 'WRITTEN_BESIDE_FAILED'];
// A claim that names no process, an earlier kit's, is taken to be running while it is this recent.
const CLAIM_MS = 60000;
export { alive };
export const LEFT_COMMAND = 'rw-batch.mjs left --instance <instance-root>';
export const ABANDON = `If the batch cannot be committed by the kit, archive it with: rw-batch.mjs abort --instance <instance-root>, which saves each ticket flagged for review that no review passed as a patch under reviews/held/<run id>/ and takes it out of the work tree; then save the work each other ticket left as a patch, out of the work tree, with: ${LEFT_COMMAND}, and commit or discard the rest by hand`;

// `detail`: the code and fields of a refusal that is not BATCH_REFUSED.
export class Refusal extends Error { constructor(reason, detail = {}) { super(reason); this.detail = detail; } }
const need = (condition, reason) => { if (!condition) throw new Refusal(reason); };
const refuse = error => ({ errors: [{ code: 'BATCH_REFUSED', field: 'batch', reason: error instanceof Refusal ? error.message : `The batch could not be closed: ${error?.code ?? error?.message}`, ...(error instanceof Refusal ? error.detail : {}) }] });
const exists = path => Boolean(lstatSync(path, { throwIfNoEntry: false }));
const readJSON = path => { try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return null; } };
export const intact = (value, stage) => { if (!value || typeof value !== 'object') return false; const { digest: recorded, ...body } = value; return recorded === digest(body) && value.stage === stage; };
const sealed = body => ({ ...body, digest: digest(body) });
const failedRuns = runs => runs.filter(run => run.exit !== 0 || run.timedOut);
const lastRun = entry => entry.again ? { command: entry.command, ...entry.again } : entry;
const ending = run => run.timedOut ? 'timed out' : run.overflowed ? 'output over the kit\'s buffer limit' : `exit ${run.exit}`;
const replace = (path, record) => { writeFileSync(`${path}.tmp`, JSON.stringify(record, null, 2) + '\n'); renameSync(`${path}.tmp`, path); };

// The open batch of this team. Its record is a file the PM can write: what reaches a path, the ledger or a
// commit message is checked again here, whatever its digest says.
export function openBatch(teamRoot, instanceRoot) {
  let instance;
  try { instance = instanceOf(resolve(teamRoot), instanceRoot); } catch (error) { need(false, `The two-root layout is required (${error.message})`); }
  need(instance, 'An instance root is required');
  need(exists(join(instance, BATCH_FILE)), 'No batch is open in this team');
  const batch = readJSON(join(instance, BATCH_FILE));
  need(intact(batch, 'batch-open'), `${BATCH_FILE} was changed after the batch opened. ${ABANDON}`);
  need(typeof batch.runId === 'string' && RUN_ID.test(batch.runId) && Array.isArray(batch.tickets)
    && batch.tickets.every(ticket => typeof ticket?.id === 'string' && TICKET_ID.test(ticket.id) && oneLine(ticket.commitMessage) && Array.isArray(ticket.paths)),
  `${BATCH_FILE} does not hold a plain run id, ticket ids and one-line commit messages. ${ABANDON}`);
  return { instance, batch };
}

// What the write-boundary hook logged since the batch opened. No worker call after a batch that changed files means
// the session never loaded the hook, so the write limits were not enforced, or the hook could not append to its log.
// `checkRuns`: the batch's commands the hook approved for the checker, one entry per run, with the ids of the call and of its agent.
// `exits`: the checker's exit lines (scripts/hooks/rw-command-exit.mjs). They are no hook decision, so no count above includes them.
// `searches` is left out where none could be recorded: an earlier kit's batch, or a log with no worker call.
function hookSeen(instance, wrappers, checker, since, logsSearches) {
  let text = '';
  try { text = readFileSync(join(instance, LOG_FILE), 'utf8'); } catch { /* the hook never ran */ }
  const lines = text.split('\n').filter(Boolean).map(line => { try { return JSON.parse(line); } catch { return null; } }).filter(call => call && typeof call.at === 'string' && call.at >= since);
  const calls = lines.filter(call => call.event !== 'exit'), exits = lines.filter(call => call.event === 'exit' && call.agentType === checker);
  const workers = calls.filter(call => wrappers.includes(call.agentType));
  const refused = [...new Set(workers.filter(call => call.tool === 'Bash' && call.decision === 'deny' && typeof call.command === 'string' && call.command).map(call => call.command))].slice(0, 20);
  const checkRuns = workers.filter(call => call.agentType === checker && call.tool === 'Bash' && call.decision === 'approve' && typeof call.command === 'string').map(call => ({ command: call.command, toolUseId: call.toolUseId, agentId: call.agentId }));
  const searches = logsSearches && workers.length ? { searches: searchesOf(workers, agentType => agentType === checker ? 'check' : 'exec') } : {};
  return { calls: calls.length, workerCalls: workers.length, denied: workers.filter(call => call.decision === 'deny').length, ...searches, refused, checkRuns, exits };
}

// The output ceiling is the tickets' allowances plus the Guardian's share: the proposal is for the share used most against its limit.
function outputReached(limits, spent, guardian, count) {
  const perTicket = observed => { const allowance = proposedTokens(observed);
    return { limit: 'outputAllowancePerTicket', observed, current: limits.outputAllowancePerTicket,
      proposal: { outputAllowancePerTicket: allowance, ...(allowance > limits.authorizationPerTicket ? { authorizationPerTicket: allowance } : {}) } }; };
  if (!Number.isSafeInteger(guardian) || guardian < 0 || guardian > spent)
    return { ...perTicket(Math.ceil(spent / Math.max(1, count))), note: 'The engine return does not give the Guardian\'s spend apart: the figure per ticket includes it' };
  const tickets = Math.ceil((spent - guardian) / Math.max(1, count));
  return guardian / limits.guardianOutputShare > tickets / limits.outputAllowancePerTicket
    ? { limit: 'guardianOutputShare', observed: guardian, current: limits.guardianOutputShare, proposal: { guardianOutputShare: proposedTokens(guardian) } }
    : perTicket(tickets);
}

// Each limit that stopped work in this batch, with what was observed and a proposal for the owner, who decides.
// Nothing here writes a limit.
function limitsReached(limits, result, refused) {
  const report = [], ran = result.results;
  if (result.budgetGateTripped === true && Number.isSafeInteger(result.budgetStatus?.loopSpent)) report.push(outputReached(limits, result.budgetStatus.loopSpent, result.guardianTokens, ran.filter(r => r.workerStatus !== 'skipped').length));
  // The engine retries only a clean execution whose verification failed: such a ticket at the cap ran out of attempts.
  const spent = ran.filter(r => r.attempts >= limits.attemptsPerTicket && r.workerStatus === 'succeeded' && r.verificationStatus === 'failed');
  if (spent.length) report.push({ limit: 'attemptsPerTicket', observed: Math.max(...spent.map(r => r.attempts)), current: limits.attemptsPerTicket,
    proposal: limits.attemptsPerTicket < 3 ? { attemptsPerTicket: limits.attemptsPerTicket + 1 } : null, tickets: spent.map(r => r.ticket) });
  // A refused command that is a confirmed one in another form (no "cd" to the product root, or a bare "cd") needs no new limit.
  for (const command of refused) {
    const bare = command.replace(/^\s*cd\s+("[^"]*"|\S+)\s*&&\s*/, '').trim(), form = limits.allowedCommands.includes(bare) || /^cd(\s|$)/.test(bare);
    report.push({ limit: 'allowedCommands', observed: command, current: limits.allowedCommands, proposal: null,
      ...(form ? { note: 'a confirmed command, or a cd, in a form the hook does not accept; no limit change is needed. Workers run each command exactly as listed, from the product root' } : {}) });
  }
  return report;
}

// A ticket passed when the engine says it is done and nothing else in its own record says otherwise.
function outcomeOf(outcome) {
  if (!outcome) return { status: 'not-run' };
  // Skipped by the engine (skip-dependents): never dispatched, as a ticket after a halt; accountRun checked the tickets it names.
  if (outcome.workerStatus === 'skipped') return { status: 'not-run', skippedBecauseOf: outcome.skippedBecauseOf.map(plain) };
  // Every ticket of this mode ships code, so its verification must have passed, whatever the return says is required.
  const passed = outcome.done === true && outcome.needsFixRetest !== true && outcome.needsRecovery !== true && outcome.verifierPass !== false
    && outcome.verificationStatus === 'passed' && outcome.acceptanceStatus !== 'rejected';
  return passed ? { status: 'passed' } : { status: 'not-passed', workerStatus: plain(outcome.workerStatus ?? 'none'), verificationStatus: plain(outcome.verificationStatus ?? 'none') };
}

// ADR 0010, amendment of 2026-11-26: the commands the passed tickets verify with, in the batch's order, as far as the owner still
// confirms them, run by the kit on the product as it stands. No confirmed command left to run proves nothing about the tree.
// A command that fails is run once more, its second run kept beside the first: after cannot be run again once it closed the batch.
function verifyTree(instance, batch, passed, run, declared) {
  const needed = batch.verificationCommands.filter(command => passed.some(ticket => (ticket.verificationCommands ?? batch.verificationCommands).includes(command)));
  const { allowed, commands, dropped } = confirmedOf(instance, needed);
  const runOf = list => {
    const runs = list.length ? run({ productRoot: batch.productRoot, commands: list, frozen: batch.verificationCommands, allowed, declared }) : [];
    need(!runs.errors, runs.errors?.[0]?.reason);
    return runs.map(({ command, exit, timedOut, overflowed, outputDigest, tail }) => ({ command, exit, timedOut, ...(overflowed ? { overflowed } : {}), outputDigest, tail }));
  };
  const pass = () => {
    const first = runOf(commands), again = runOf(failedRuns(first).map(entry => entry.command));
    const runs = first.map(entry => { const { command, ...second } = again.find(other => other.command === entry.command) ?? {}; return command ? { ...entry, again: second } : entry; });
    return { failed: !runs.length || failedRuns(runs.map(lastRun)).length > 0, commands: runs, ...envField(declared) };
  };
  // A command that rewrites what would be committed (a formatter, a generator) leaves bytes no command judged (review R30-01).
  // One more complete pass judges the tree the first one left; one that changes it again is not verified, and is never passed
  // again. A write outside every planned commit (a report, a cache) is not committed and decides nothing: WRITE_OUTSIDE_PATHS names it.
  // What Git shows outside the candidate is kept too: a pass may rest on a write the commits do not carry (review R02-01).
  const planned = path => !path.endsWith('/') && !batch.preexisting.includes(path) && passed.some(ticket => within(path, ticket.paths));
  const tree = () => treeOf(batch.productRoot, batch.productHead, planned), rest = () => treeOf(batch.productRoot, batch.productHead, path => !planned(path));
  const aside = rest(), start = tree(), first = pass(), rewrote = differing(start, tree());
  if (first.failed || !rewrote.length) return { ran: true, ...first, dropped, changed: rewrote, ...writesOutside(batch.productRoot, batch.productHead, aside, rest()) };
  const settled = tree(), second = pass();
  return { ran: true, ...second, dropped, changed: differing(settled, tree()), ...writesOutside(batch.productRoot, batch.productHead, aside, rest()), rewrittenByFirstPass: { paths: rewrote, commands: first.commands } };
}
// What commit would bind of the changed paths it would commit, as Git would record them; their bytes when Git cannot say,
// consistently for both sides of a comparison.
export function treeOf(product, head, planned) {
  const files = changedPaths(product).filter(planned);
  try { return entriesOf(product, head, files); } catch { return Object.fromEntries(Object.entries(contentOf(product, files)).map(([path, value]) => [path, `bytes ${value}`])); }
}
const differing = (was, is) => [...new Set([...Object.keys(was), ...Object.keys(is)])].filter(path => was[path] !== is[path]).sort();
// Of two snapshots outside the candidate: `outside`, the paths the commands changed; `outsideTracked`, those the commits would carry
// in another state than the commands left them, a path of `head` or one already changed. A file the commands created is not one.
export function writesOutside(product, head, was, is) {
  const outside = differing(was, is), atHead = outside.length ? treeEntriesOf(product, head, outside) : {};
  return { outside, outsideTracked: outside.filter(path => Object.hasOwn(was, path) || atHead[path] !== null) };
}
const listOf = paths => `${paths.slice(0, 10).map(plain).join(', ')}${paths.length > 10 ? ', ...' : ''}`;
// A command that passed only on its second run, in either complete pass.
const retriedOf = verification => [...new Set([...(verification.rewrittenByFirstPass?.commands ?? []), ...(verification.commands ?? [])]
  .filter(entry => entry.again && entry.again.exit === 0 && !entry.again.timedOut).map(entry => entry.command))];
// The second complete pass judged a tree that still held what the first created outside the candidate.
const secondPassOutside = verification => verification.rewrittenByFirstPass && verification.outside.length > 0;
// Why a passing run of the commands says nothing of the commits, or null: it changed a tracked file they do not carry, a second pass
// ran on what the first wrote outside them, or a command passed only when run again, which a write Git does not show (an ignored
// file, one a command restored) can explain. `run` names whose run, for a record of an earlier kit.
export function strictReason(verification, run) {
  const { outside, outsideTracked } = verification;
  if (!Array.isArray(outside) || !Array.isArray(outsideTracked)) return `${run} was recorded by an earlier kit that did not record what the verification commands wrote outside the commits`;
  if (outsideTracked.length) return `the verification commands (${listOf((verification.commands ?? []).map(entry => entry.command))}) changed ${listOf(outsideTracked)}, which no commit carries as they left it, so their pass may rest on it: put such a file in a ticket's paths so that it is committed, or make the commands leave it as they found it`;
  if (secondPassOutside(verification)) return `the second complete pass of the verification commands ran on a tree that still held ${listOf(outside)}, which the first wrote outside the commits, so its pass may rest on it: ignore such a generated output in the product's .gitignore, or make the commands leave the tree as they found it`;
  const retried = retriedOf(verification);
  if (retried.length) return `${listOf(retried)} passed only when run again: a pass on a retry does not show that the commit passes. Fix the command or its inputs, or commit with --not-verified once the PM has run the commands on the commits`;
  return null;
}
const startedOutside = rerun => !Array.isArray(rerun.outsideAtStart) ? 'resolve\'s run of the commands was recorded by an earlier kit that did not record what the tree held outside the commits when it ran'
  : rerun.outsideAtStart.length ? `resolve's run of the commands judged a tree that already held ${listOf(rerun.outsideAtStart)} outside the commits, an edit by hand or an earlier command's write, so its pass may rest on it: undo such an edit, or ignore such a generated output in the product's .gitignore` : null;

// Each ticket that did not pass and left changes is saved at left/<run id>/<ticket>.patch and taken out of the tree, as left would.
function setAsideUnpassed(instance, batch, outcomes, worked, claims) {
  const product = batch.productRoot, { head, changed, problem } = productState(product, {});
  // With -z Git writes each path unquoted after the second tab.
  const pathsOf = patch => gitRun(product, ['apply', '--numstat', '-z', join(instance, patch)]).stdout.split('\0').filter(Boolean).map(entry => entry.split('\t').slice(2).join('\t'));
  return batch.tickets.flatMap((ticket, i) => {
    const recorded = worked.filter(path => !path.endsWith('/') && claims(ticket, path)), patch = leftAt(batch.runId, ticket.id);
    if (outcomes[i].status === 'passed') return [];
    // A ticket with nothing left in the tree may be one an after that died already set aside: its saved patch names it.
    const out = setAside({ instance, productRoot: product, head, changed, problem, recorded, patch, found: [patch] });
    if (out.state === 'patch') return [{ ticket: ticket.id, state: 'patch', patch, paths: recorded.length ? recorded : pathsOf(patch), ...resumeOf({ instance, productRoot: product, ticket, patch }) }];
    return recorded.length ? [{ ticket: ticket.id, ...out }] : [];
  });
}

const notRunWhy = findings => { const notRun = findings.find(finding => finding.code === 'VERIFICATION_NOT_RUN'); return notRun ? ` (${notRun.reason})` : ''; };
// Why the tree holds more than the planned commits, by the kind of each path in the way.
function inTheWay(batch, outcomes, paths) {
  const unpassed = batch.tickets.filter((ticket, i) => outcomes[i].status !== 'passed');
  const kinds = [[paths.filter(path => batch.preexisting.includes(path)), 'a path changed before the batch'],
    [paths.filter(path => !batch.preexisting.includes(path) && unpassed.some(ticket => within(path, ticket.paths))), 'the work of a ticket that did not pass and could not be set aside'],
    [paths.filter(path => !batch.preexisting.includes(path) && !unpassed.some(ticket => within(path, ticket.paths))), 'a path no planned commit holds']];
  return `the work tree also holds ${kinds.filter(([found]) => found.length).map(([, kind]) => kind).join(', ')}`;
}

export function afterBatch({ teamRoot, instanceRoot, result, run = runCommands }) {
  let retaken = null, unreleased = null, product;
  try {
    const { instance, batch } = openBatch(teamRoot, instanceRoot), afterPath = join(instance, AFTER_FILE);
    product = batch.productRoot;
    // A return that is not this batch's return changes nothing: the lock stays held and the boundary open.
    const account = accountRun({ args: batch.args, record: batch.runRecord, result });
    need(account.status === 'accounted', `The engine return is not the return of this batch: ${account.findings.join(', ')}`);
    // The script launched is checked first-hand: the pinned engine, by the digest frozen with the arguments, and those arguments. An earlier kit wrote none.
    if (batch.launch !== undefined) {
      let script = null; try { script = readFileSync(join(instance, LAUNCH_FILE)); } catch { /* judged below */ }
      need(script && bytesDigest(script) === batch.launch.digest && launchedAs(script, batch.args, batch.runRecord.engineDigest),
        `${LAUNCH_FILE} is missing or is not the pinned engine with the frozen arguments: what ran may not be what was frozen. ${ABANDON}`);
    }
    need(Array.isArray(batch.review?.triggers) && Array.isArray(batch.review.reviewers) && batch.review.reviewers.every(reviewer => typeof batch.reviewWrappers?.[reviewer] === 'string'),
      `${BATCH_FILE} holds no frozen review trigger list or reviewer wrappers: an earlier kit opened it. ${ABANDON}`);
    const { env, reason: envChanged } = declaredEnv(instance, batch);
    if (envChanged) throw new Refusal(`${envChanged}. Nothing was changed. ${ABANDON}`, { code: ENV_CHANGED });
    const earlier = readJSON(afterPath);
    need(!exists(afterPath) || earlier?.stage === 'batch-closing' || earlier?.stage !== 'batch-closed', 'This batch was already closed; finish it with: rw-batch.mjs commit --instance <instance-root>');
    // The lock is read before the close is claimed or anything is changed (review finding H2). Free (a resumed close whose earlier
    // run released it, or one an operator removed) or left by a command of this team that ended, it is taken for this after's length.
    const found = readLease({ productRoot: product });
    if (found.status !== 'held' || found.lease.digest !== batch.lease) {
      const taken = acquireLease({ teamRoot: instance, productRoot: product, command: true });
      need(!taken.errors, `${String(taken.errors?.[0]?.reason ?? '').replace(/\.$/, '')}. Nothing was changed: no work was set aside and no command was run. Wait for the holder to finish and run after again; if the batch cannot be closed, archive it with: rw-batch.mjs abort --instance <instance-root>`);
      retaken = unreleased = taken.lease.digest;
    }
    // The close is claimed before anything is changed, so two calls never close the same batch together and
    // one that died is taken up again, not judged as if someone had tampered with the batch.
    const claim = () => ({ stage: 'batch-closing', runId: batch.runId, claimedAt: new Date().toISOString(), pid: process.pid });
    need(!exists(afterPath) || earlier?.stage === 'batch-closing', `${AFTER_FILE} cannot be read. ${ABANDON}`);
    const resumed = earlier?.stage === 'batch-closing', age = resumed ? Date.now() - Date.parse(earlier.claimedAt) : null;
    // An after runs the verification commands, as long as they take: its claim stands while its process lives. A claim
    // with no process, no readable time, or a time in the future, is not a running after.
    need(!resumed || (earlier.pid === undefined ? !(age >= 0 && age <= CLAIM_MS) : !alive(earlier.pid)),
      `Another after is closing this batch${earlier?.pid === undefined ? '; if none is running, run the command again in a minute' : ` (process ${plain(earlier.pid)}); it may be running the verification commands: wait for it to end. If process ${plain(earlier.pid)} is not an after of this batch (its id was given to another program), archive the batch with: rw-batch.mjs abort --instance <instance-root>`}`);
    // The file check's verdict, kept in the claim before any work is set aside: a resumed close cannot judge it again on a
    // tree from which that work is gone.
    const judgedBefore = resumed && Array.isArray(earlier.ticketFiles) ? earlier.ticketFiles : null, claimed = { ...claim(), ...(judgedBefore ? { ticketFiles: judgedBefore } : {}) };
    if (resumed) replace(afterPath, claimed);
    else {
      try { writeFileSync(afterPath, JSON.stringify(claimed) + '\n', { flag: 'wx' }); }
      catch (error) { need(error?.code !== 'EEXIST', 'Another after is closing this batch'); throw error; }
    }

    const findings = retaken && !resumed ? [{ code: 'LOCK_TAKEN_AGAIN' }] : [], boundary = readBoundary(instance);
    // A resumed close may find its own work done: the boundary already closed, the lock already released.
    const workers = [batch.args.plan[0].agentType, batch.args.plan[0].verifierAgentType, batch.args.guardianAgentType].sort();
    const ownClosed = resumed && boundary && boundary.productRoot === product && stateOf(boundary) !== 'batch'
      && digest(Object.entries(boundary.wrappers).filter(([, entry]) => entry.duty !== 'review').map(([name]) => name).sort()) === digest(workers);
    if (boundary?.digest !== batch.boundaryDigest && !ownClosed) findings.push({ code: 'BOUNDARY_CHANGED' });
    if ((git(product, 'rev-parse', 'HEAD')?.trim() ?? null) !== batch.productHead) findings.push({ code: 'PRODUCT_HEAD_MOVED' });
    if ((git(product, 'symbolic-ref', '--short', '-q', 'HEAD')?.trim() ?? null) !== batch.branch) findings.push({ code: 'PRODUCT_BRANCH_CHANGED' });
    if (hooksOf(product).digest !== batch.hooks?.digest) findings.push({ code: 'HOOKS_CHANGED' });
    // accountRun applies the same rule to arguments frozen with standingBatch, so its blockers name the Guardian exactly when this holds the commits.
    const guardian = result.guardian ?? {}, hold = guardianHold(result, batch.args.standingBatch === true);
    if (hold) findings.push({ code: 'GUARDIAN_NOT_CLEAN', status: plain(guardian.status ?? 'none'), verdict: plain(guardian.verdict ?? 'none'), ...(hold.gateFault ? { budgetGate: 'inconsistent' } : {}) });
    else if (guardian.verdict !== 'clean') findings.push({ code: 'GUARDIAN_ATTENTION', verdict: plain(guardian.verdict ?? 'none'), missedHaltRisk: guardian.missedHaltRisk === true, budgetGateCorrect: guardian.budgetGateCorrect === true });
    // ADR 0010, amendment of 2026-12-10: the code's reading of the run beside the Guardian's flags, which still hold as above. A batch an earlier kit opened is closed by the earlier rule.
    const runCheck = batch.runFaultJudged === true ? { fault: runFaultOf(result, batch.args.standingBatch === true),
      guardian: Object.fromEntries(['runawayDetected', 'droppedFixRetest', 'missedHaltRisk'].map(flag => [flag, typeof guardian[flag] === 'boolean' ? guardian[flag] : null])) } : null;
    if (runCheck?.fault) findings.push({ code: 'RUN_FAULT', rule: runCheck.fault });

    // What the batch changed: everything the work tree holds now that was not already there when it opened.
    const changedNow = () => changedPaths(product).filter(path => !batch.preexisting.includes(path)), worked = changedNow();
    // A path changed where the hooks live, or beside husky's stub folder: it would run at the commit.
    const hookedIn = paths => paths.filter(path => (batch.hooks?.guarded ?? []).some(guard => path === guard || path.startsWith(`${guard}/`)));
    const hooked = hookedIn(worked);
    if (hooked.length) findings.push({ code: 'HOOKS_WRITTEN', paths: hooked });
    const outcomes = batch.tickets.map((ticket, i) => outcomeOf(result.results[i]));
    // A shared file belongs to the follower once it ran, and to its owner while it did not: before allows one of each.
    const ran = i => Boolean(result.results[i]) && result.results[i].workerStatus !== 'skipped';
    const takenBy = new Map(batch.tickets.flatMap((ticket, i) => ran(i) ? (ticket.sharedPaths ?? []).map(path => [path, ticket.id]) : []));
    const claims = (ticket, path) => within(path, ticket.paths) && (takenBy.has(path) ? takenBy.get(path) === ticket.id : !(ticket.sharedPaths ?? []).includes(path));
    const ownedShared = (ticket, paths) => paths.filter(path => takenBy.has(path) && takenBy.get(path) !== ticket.id && within(path, ticket.paths));
    const { refused, checkRuns, exits, ...hook } = hookSeen(instance, workers, batch.args.plan[0].verifierAgentType, batch.openedAt, batch.hookLogsSearches === true);
    // A resumed path that still holds what "before" applied was written by the PM, not by a worker.
    const applied = Object.assign({}, ...batch.tickets.map(ticket => ticket.resume?.content ?? {})), now = contentOf(product, Object.keys(applied));
    if (worked.some(path => !Object.hasOwn(applied, path) || applied[path] !== now[path]) && hook.workerCalls === 0) findings.push({ code: 'HOOK_SAW_NO_WORKER' });
    // The log does not say which ticket a run was for, so the runs are counted against every passed ticket. An earlier kit's hook logged no approved command.
    const counted = batch.hookLogsCommands === true ? batch.verificationCommands.map(command => ({ command,
      needed: outcomes.filter((outcome, i) => outcome.status === 'passed' && (batch.tickets[i].verificationCommands ?? batch.verificationCommands).includes(command)).length,
      seen: checkRuns.filter(run => run.command === command).length })) : null, short = (counted ?? []).filter(entry => entry.seen < entry.needed);
    if (short.length) findings.push({ code: 'CHECK_RUNS_MISSING', commands: short });
    // Recorded for the owner, never judged: an exit the hook did not record is null, and an earlier kit's batch recorded none.
    const checkExits = counted && checkExitsOf({ commands: batch.verificationCommands, runs: checkRuns, exits, recorded: batch.hookLogsExits === true });
    // The kit's file check fails a passed ticket as a failed verification would, and those of the batch that build on it; the
    // checker's runs above are still counted against the engine's outcomes.
    const listed = batch.productHead === null ? null : gitRun(product, ['ls-tree', '-r', '-z', '--name-only', '--full-tree', batch.productHead]);
    need(!listed || (listed.status === 0 && !listed.error), `The files of the product's commit ${batch.productHead} cannot be listed (git ls-tree failed), so the kit cannot check the passed tickets' files. Nothing was set aside and no command was run: run after again`);
    const filesOf = (passedIds, changed) => ticketFiles({ productRoot: product, tickets: batch.tickets, passed: passedIds, changed, head: listed?.stdout.split('\0').filter(Boolean) ?? [], dependents: ids => Object.keys(waitingOn(batch.tickets, ids)) });
    // An owner whose follower did not pass is not committed: the check judges the tree without it.
    const droppedFollowers = batch.tickets.filter((ticket, i) => ticket.sharedPaths && ran(i) && outcomes[i].status !== 'passed').map(ticket => ticket.id), heldOwners = waitingOn(batch.tickets, droppedFollowers);
    const filesFailed = judgedBefore ?? filesOf(batch.tickets.filter((ticket, i) => outcomes[i].status === 'passed' && !heldOwners[ticket.id]).map(ticket => ticket.id), worked);
    if (!judgedBefore) replace(afterPath, { ...claimed, ticketFiles: filesFailed });
    if (filesFailed.length) findings.push({ code: 'TICKET_FILES_FAILED', tickets: filesFailed });
    const fileWaits = waitingOn(batch.tickets, filesFailed.map(entry => entry.ticket)), waits = waitingOn(batch.tickets, [...filesFailed.map(entry => entry.ticket), ...droppedFollowers]);
    const judged = outcomes.map((outcome, i) => { const id = batch.tickets[i].id, failed = filesFailed.some(entry => entry.ticket === id);
      return outcome.status === 'passed' && (failed || waits[id]) ? { status: 'not-passed', workerStatus: plain(result.results[i].workerStatus ?? 'none'), verificationStatus: plain(result.results[i].verificationStatus ?? 'none'), ...(failed ? { ticketFiles: 'failed' } : { waitsOn: waits[id] }) } : outcome; });
    const outsideOf = paths => paths.filter(path => !path.endsWith('/') && !batch.tickets.some(ticket => within(path, ticket.paths))), strays = outsideOf(worked);
    // ADR 0010, amendment of 2026-11-26: the commands run before anything is pinned, so what is pinned is what they left; they run
    // under the lock the batch still holds, on a tree that holds the planned commits and nothing else. A batch held already, or
    // with no ticket passed, has nothing they could clear.
    const passedTickets = batch.tickets.filter((ticket, i) => judged[i].status === 'passed');
    let verification = { ran: false, failed: false, commands: [], dropped: [] }, setAsideList = [];
    if (!findings.some(finding => HOLD_ALL.includes(finding.code)) && passedTickets.length) {
      setAsideList = setAsideUnpassed(instance, batch, judged, worked, claims);
      const planned = path => !batch.preexisting.includes(path) && !path.endsWith('/') && passedTickets.some(ticket => within(path, ticket.paths));
      const blocking = changedPaths(product).filter(path => !planned(path));
      if (blocking.length) {
        verification = { ...verification, reason: inTheWay(batch, judged, blocking), paths: blocking };
        findings.push({ code: 'VERIFICATION_NOT_RUN', reason: verification.reason, paths: blocking });
      } else {
        verification = verifyTree(instance, batch, passedTickets, run, env);
        if (verification.failed) findings.push({ code: 'VERIFICATION_FAILED', commands: failedRuns(verification.commands.map(lastRun)).map(({ command, exit, timedOut, overflowed }) => ({ command, exit, timedOut, ...(overflowed ? { overflowed } : {}) })), dropped: verification.dropped });
        else if (verification.changed.length) findings.push({ code: 'VERIFICATION_CHANGED_TREE', paths: verification.changed });
        if (!verification.failed && (verification.outsideTracked.length || secondPassOutside(verification))) findings.push({ code: 'VERIFICATION_WROTE_OUTSIDE', tracked: verification.outsideTracked, created: verification.outside.filter(path => !verification.outsideTracked.includes(path)) });
        if (!verification.failed && retriedOf(verification).length) findings.push({ code: 'VERIFICATION_PASSED_ON_RETRY', commands: retriedOf(verification) });
        // A command that writes where the hooks live holds every commit, as a worker's write does.
        if (hooksOf(product).digest !== batch.hooks?.digest) findings.push({ code: 'HOOKS_CHANGED' });
        const hookedByRun = hookedIn(changedNow());
        if (hookedByRun.length) findings.push({ code: 'HOOKS_WRITTEN', paths: hookedByRun });
      }
      // The verdict above judged the files before the commands ran, or before an after that died ran them: a command may have rewritten
      // one (review R02-02). The commands judged a tree that held the files, so a failure now holds every commit; it is not kept in the claim.
      const rewrittenFiles = verification.failed ? [] : filesOf(passedTickets.map(ticket => ticket.id), changedNow());
      if (rewrittenFiles.length) findings.push({ code: 'TICKET_FILES_CHANGED_BY_COMMANDS', tickets: rewrittenFiles });
    }
    // ADR 0010, amendment of 2026-12-03: a ticket that passed after one whose check failed was written and checked beside that work,
    // which stays in the tree until it is set aside here; unless the kit verified the passed tickets alone, nothing is committed.
    const ranBefore = i => batch.tickets.filter((ticket, j) => j < i && result.results[j] && result.results[j].workerStatus !== 'skipped' && outcomes[j].status !== 'passed').map(ticket => ticket.id);
    const beside = verification.ran ? [] : batch.tickets.map((ticket, i) => ({ ticket: ticket.id, after: ranBefore(i) }))
      .filter((entry, i) => judged[i].status === 'passed' && entry.after.length && worked.some(path => within(path, batch.tickets[i].paths)));
    if (beside.length) findings.push({ code: 'WRITTEN_BESIDE_FAILED', tickets: beside });
    const changed = changedNow();
    // A changed path that is a directory is a repository of its own inside the product: Git would commit a link to it, not its files.
    const nested = changed.filter(path => path.endsWith('/')), files = changed.filter(path => !path.endsWith('/'));
    if (nested.length) findings.push({ code: 'NESTED_REPOSITORY', paths: nested });
    const was = batch.preexistingContent ?? {}, is = contentOf(product, batch.preexisting);
    const rechanged = batch.preexisting.filter(path => Object.hasOwn(was, path) && was[path] !== is[path]);
    if (rechanged.length) findings.push({ code: 'PREEXISTING_PATH_CHANGED', paths: rechanged });
    const tickets = batch.tickets.map((ticket, i) => ({ id: ticket.id, ...judged[i], changedPaths: files.filter(path => claims(ticket, path)) }));
    // ADR 0011, decision 3: the reviewers each passed ticket's changes require, by the list frozen at "before"; commit is gated on their verdicts.
    // Every changed path is pinned, flagged or not: an elective review reads what after saw, not what is there later. The reviews
    // read the bytes; commit binds what Git records (review finding F2): a mode, a link's target, an absence.
    // A passed ticket that changed nothing is not committed, so it is not flagged, even when it declared itself sensitive.
    const unread = [], unstaffed = [];
    // The owner's work is in a shared file its follower commits: the file counts for the owner's review too, even when it is all the owner changed.
    const frozenOf = id => batch.tickets.find(entry => entry.id === id), ownerOf = (follower, path) => batch.tickets.find(ticket => ticket.id !== follower && within(path, ticket.paths)).id;
    const reviewedOf = ticket => [...ticket.changedPaths, ...ownedShared(frozenOf(ticket.id), files)], flagsOf = ticket => flagPaths(batch.review, reviewedOf(ticket), frozenOf(ticket.id).declared ?? []);
    for (const ticket of tickets.filter(entry => entry.status === 'passed' && reviewedOf(entry).length)) {
      // The follower's commit holds the owner's edit of a shared file: the owner's declared reasons count on that file for the follower too.
      const inherited = ticket.changedPaths.filter(path => takenBy.get(path) === ticket.id)
        .flatMap(path => flagsOf(tickets.find(entry => entry.id === ownerOf(ticket.id, path))).because.filter(entry => entry.declared && entry.path === path));
      const own = [...flagsOf(ticket).because, ...heldCauses(instance, frozenOf(ticket.id).resume, reviewedOf(ticket))], because = [...own, ...inherited.filter(entry => !own.some(mine => JSON.stringify(mine) === JSON.stringify(entry)))], reviewed = reviewedOf(ticket);
      ticket.review = { required: batch.review.reviewers.filter(name => because.some(entry => entry.reviewer === name)), because, flaggedFiles: [...new Set(because.map(entry => entry.path))] };
      unstaffed.push(...new Set(because.filter(entry => entry.heldBy && !batch.review.reviewers.includes(entry.reviewer)).map(entry => `${ticket.id} resumes work held by ${plain(entry.reviewer)}'s review of ${entry.heldBy.ticket} in batch ${entry.heldBy.runId}`)));
      ticket.content = contentOf(product, reviewed);
      // A path Git refuses to stage (a repository with no commit, a path beyond a link) could not be committed either: the close goes on and holds.
      try { ticket.entries = entriesOf(product, batch.productHead, ticket.changedPaths); } catch { unread.push(ticket.id); }
    }
    if (unread.length) findings.push({ code: 'ENTRIES_NOT_READ', tickets: unread });
    const reviews = Object.fromEntries(batch.review.reviewers.map(name => [name, { tickets: tickets.filter(ticket => ticket.review?.required.includes(name)).map(ticket => ticket.id) }]).filter(([, entry]) => entry.tickets.length));
    // The workers' writes outside every ticket, and those of the kit's run of the commands.
    const outside = [...new Set([...strays, ...outsideOf(files)])].sort();
    if (outside.length) findings.push({ code: 'WRITE_OUTSIDE_PATHS', paths: outside });

    // ADR 0011, decision 4: a batch whose changes need a review leaves the workers closed and the reviewers judged.
    // A batch whose commits are all held is not reviewed: no verdict could release them.
    if (findings.some(finding => HOLD_ALL.includes(finding.code))) for (const name of Object.keys(reviews)) delete reviews[name];
    let boundaryClosed = false;
    try {
      if (Object.keys(reviews).length) reviewBoundary({ teamRoot: instance, runId: batch.runId, reviewers: batch.reviewWrappers }); else closeBoundary({ teamRoot: instance });
      boundaryClosed = true;
    } catch { findings.push({ code: 'BOUNDARY_NOT_RESTORED' }); }
    // The lock may have changed hands while the commands ran: only the one this after holds is released.
    const mine = retaken ?? batch.lease, lease = readLease({ productRoot: product }), ours = lease.status === 'held' && lease.lease.digest === mine;
    const leaseReleased = ours && !releaseLease({ productRoot: product, lease: mine }).errors; unreleased = null;
    if (!leaseReleased) findings.push({ code: ours ? 'LOCK_RELEASE_FAILED' : 'LOCK_NOT_HELD_BY_THIS_BATCH' });

    // Decision 13: one commit per ticket that passed, of that ticket's own paths. Everything else stays in the work tree.
    const holdAll = findings.some(finding => HOLD_ALL.includes(finding.code));
    const commits = holdAll ? [] : tickets.filter(ticket => ticket.status === 'passed' && ticket.changedPaths.length)
      .map(ticket => ({ ticket: ticket.id, message: batch.tickets.find(entry => entry.id === ticket.id).commitMessage, paths: ticket.changedPaths }));
    const committed = new Set(commits.flatMap(commit => commit.paths)), at = new Date().toISOString(), passed = tickets.filter(ticket => ticket.status === 'passed').length;
    const left = changed.filter(path => !committed.has(path)), next = [];
    if (!boundaryClosed) next.push('The write-boundary file is missing or was changed: every subagent write and shell command is refused until the owner rebuilds it, once this batch is committed or aborted, with: node kit/scripts/team-mode.mjs boundary --instance <instance-root>');
    const hooksTouched = findings.some(finding => ['HOOKS_CHANGED', 'HOOKS_WRITTEN'].includes(finding.code));
    if (holdAll) next.push(`No ticket of this batch is committed by the kit. ${hooksTouched ? `${HOOKS_FIRST}. ` : ''}${ABANDON}`);
    if (runCheck?.fault) next.push(`The engine's return breaks the engine's own rule ${runCheck.fault}: read the results, haltReason and queues of the engine's return kept with the batch (${RETURN_FILE}) before anything of it is committed by hand`);
    const broke = findings.find(finding => finding.code === 'VERIFICATION_FAILED');
    if (broke) next.push(`The kit ran the passed tickets' verification commands on the product as it stands and ${broke.commands.length ? `${broke.commands.map(entry => `${plain(entry.command)} (${ending(entry)})`).join(', ')} did not pass, again when run a second time` : `no verification command confirmed for the team was left to run (${broke.dropped.map(plain).join(' | ')})`}: the kit cannot tell which ticket broke the tree, so it commits none. Read the output in the record's verification`);
    const dependents = batch.tickets.filter((ticket, i) => judged[i].waitsOn && fileWaits[ticket.id]).map(ticket => ticket.id);
    const shared = files.filter(path => takenBy.has(path)).map(path => ({ path, owner: ownerOf(takenBy.get(path), path), follower: takenBy.get(path) }));
    const sharedOut = batch.tickets.filter(ticket => droppedFollowers.includes(ticket.id)).flatMap(follower => follower.sharedPaths.map(path => ({ path, follower: follower.id, owner: ownerOf(follower.id, path) })))
      .filter(({ owner }) => judged[batch.tickets.findIndex(ticket => ticket.id === owner)].waitsOn);
    for (const { path, owner, follower } of sharedOut) next.push(`${owner} is not committed: its shared file ${plain(path)} went with ${follower}, which did not pass. Replan both for a later batch`);
    const filesSaid = list => list.map(({ ticket, missing, brokenLinks, tooLarge }) => `${ticket} (${[...missing.slice(0, 5).map(path => `planned file ${plain(path)} missing`), ...brokenLinks.slice(0, 5).map(({ file, link }) => `link ${plain(link)} in ${plain(file)} names no path the commits leave in the product`), ...(tooLarge ?? []).slice(0, 5).map(file => `${plain(file)} is over the ${READ_LIMIT} bytes the kit reads, so its links were not checked`)].join(', ')})`).join(', ');
    if (beside.length) next.push(`${beside.map(entry => `${entry.ticket} (after ${entry.after.join(', ')})`).join(', ')} passed after a ticket whose check failed, so it was written and checked beside that ticket's work, and the kit did not run the commands on the passed tickets alone${notRunWhy(findings)}: it commits none. Archive the batch with: rw-batch.mjs abort --instance <instance-root>, save each ticket's work as a patch with: ${LEFT_COMMAND}, and file the passed tickets again in a later batch`);
    const skipped = tickets.filter(ticket => ticket.skippedBecauseOf);
    if (skipped.length) next.push(`${skipped.map(ticket => `${ticket.id} (depends on ${ticket.skippedBecauseOf.join(', ')})`).join(', ')} did not run, because a ticket it depends on failed its check, and is not committed. File it again in a later batch; it ran in none, so it needs no replan`);
    // The engine does not retry a clause its checker could not prove either way: the PM replans it (structured acceptance).
    for (const [i, ticket] of batch.tickets.entries()) if (judged[i].verificationStatus === 'unproven') {
      const listed = result.results[i].verifier?.clauses, unproven = Array.isArray(listed) ? listed.filter(c => c?.verdict === 'unproven') : [];
      for (const entry of unproven) next.push(`${ticket.id} is not committed: its checker could not prove acceptance clause ${plain(entry.clause)} ("${plain(ticket.acceptance?.[entry.clause - 1] ?? '')}") either way (${plain(entry.evidence)}). Replan the clause so that it can be proved, and file the ticket again in a later batch`);
      if (!unproven.length) next.push(`${ticket.id} is not committed: its checker could not prove an acceptance clause either way, and the return does not say which. Read the checker's report, replan the clause so that it can be proved, and file the ticket again in a later batch`);
    }
    if (filesFailed.length) next.push(`The kit's check of the files of ${filesSaid(filesFailed)} failed: ${dependents.length ? `they, and ${dependents.join(', ')}, which build on them,` : 'they'} did not pass and are not committed. Replan them for a later batch`);
    const rewrittenFiles = findings.find(finding => finding.code === 'TICKET_FILES_CHANGED_BY_COMMANDS')?.tickets ?? [];
    if (rewrittenFiles.length) next.push(`After the verification commands ran, the kit's check of the files of ${filesSaid(rewrittenFiles)} failed: a command changed files the check had passed, and the commands judged a tree that held them, so no ticket is committed. Replan these tickets for a later batch, with commands that leave their files as written`);
    const wroteOutside = findings.some(finding => ['VERIFICATION_WROTE_OUTSIDE', 'VERIFICATION_PASSED_ON_RETRY'].includes(finding.code)) ? strictReason(verification, 'after') : null;
    if (wroteOutside) next.push(`The verification commands passed, but ${wroteOutside}. commit refuses this tree as not verified unless given --not-verified with a reason; what the commands wrote is left in the work tree`);
    if (unread.length) next.push(`The kit could not read what Git would record for the changed paths of ${unread.join(', ')} (git add refuses one of them: a repository with no commit, a path beyond a symbolic link, a line-ending rule), so it cannot say what a commit would hold`);
    const aside = setAsideList.filter(entry => entry.state === 'patch'), stuck = setAsideList.filter(entry => entry.state === 'in-tree'), advice = patchAdvice(setAsideList);
    if (aside.length) next.push(`The work of ${aside.map(entry => `${entry.ticket} (${entry.patch})`).join(', ')}, which did not pass, was set aside as a patch, out of the work tree, so that the kit verifies only what it commits`);
    next.push(...[advice.ready, advice.refused, advice.stuck].filter(Boolean));
    const rewritten = findings.find(finding => finding.code === 'VERIFICATION_CHANGED_TREE');
    if (rewritten) next.push(`The verification commands passed but changed ${rewritten.paths.slice(0, 10).map(plain).join(', ')}${rewritten.paths.length > 10 ? ', ...' : ''} again on a second complete pass: no pass judged the bytes that would be committed, so commit refuses them unless you run the commands yourself on the commits and give --not-verified with a reason. Make the commands leave the tree as they found it (check, do not rewrite)`);
    const notRun = findings.find(finding => finding.code === 'VERIFICATION_NOT_RUN');
    if (notRun) next.push(`The kit did not verify the tree it will commit: ${notRun.reason} (${notRun.paths.slice(0, 10).map(plain).join(', ')}${notRun.paths.length > 10 ? ', ...' : ''}), and a run would have judged that with the planned commits. commit refuses this tree unless given --not-verified with a reason: run the passed tickets' verification commands yourself on a tree that holds only the planned commits first. If a command writes outside every ticket a path Git does not ignore (a cache), this repeats in every batch, since no command of the kit clears that path: ignore such paths in the product's .gitignore to get the verification`);
    if (findings.some(finding => finding.code === 'HOOK_SAW_NO_WORKER')) next.push('The hook logged no call of this batch\'s workers: either the session that ran the batch did not load the write-boundary hook of the team root (.claude/settings.json), so the write limits were not enforced, or the hook ran and could not append to its log (.claude/rw-write-boundary.log.jsonl), so what it decided is not known. Inspect every changed path before any commit by hand, and run the next batch from a session that loads the hook, with that log writable');
    const missing = findings.find(finding => finding.code === 'CHECK_RUNS_MISSING')?.commands ?? [];
    if (missing.length) next.push(`The checker ran ${missing.map(entry => `${plain(entry.command)} (${entry.seen} of ${entry.needed})`).join(', ')} fewer times than the tickets that passed verify with it: a ticket passed without its checker running its verification commands, and the log cannot say which. Run the verification commands yourself before any commit by hand`);
    if (!holdAll && left.length) next.push(`Paths are left uncommitted in the product; the next batch refuses until they are dealt with, or it is started as is. Once the batch is committed or archived, save the work each ticket left as a patch, out of the work tree, with: ${LEFT_COMMAND}; commit or discard by hand only what belongs to no ticket`);
    // ADR 0010, amendment of 2026-11-27: a file another package builds against changed; the follow-up is the PM's to file.
    const crossed = Array.isArray(batch.packages?.packages) ? interfaceChanges(batch.packages.packages, tickets.map(ticket => ({ ...ticket, package: batch.tickets.find(entry => entry.id === ticket.id).package?.name }))) : [];
    const crossedBy = [...new Set(crossed.map(entry => entry.ticket))].map(ticket => ({ ticket, paths: crossed.filter(entry => entry.ticket === ticket).map(entry => entry.path), readBy: [...new Set(crossed.filter(entry => entry.ticket === ticket).flatMap(entry => entry.readBy))] }));
    for (const { ticket, paths, readBy } of crossedBy) next.push(`${ticket} changed ${paths.map(plain).join(', ')}, which ${readBy.join(', ')} read: file a ticket for each package that must follow, with dependsOn on ${ticket}, or record in ${LEDGER} why none is needed`);
    // The owner's command is printed whole, from the instance root, with the file it takes: team-mode.mjs confirms only at a TTY.
    const limits = limitsReached(batch.limits, result, refused), proposed = Object.assign({}, ...limits.map(entry => entry.proposal ?? {}));
    if (Object.keys(proposed).length) try {
      replace(join(instance, LIMITS_PROPOSAL), proposed);
      next.push(`A change of limits is proposed in ${LIMITS_PROPOSAL}. The owner decides; to apply it, type in a separate interactive terminal (a ! command inside Claude Code is not one): cd ${shellWord(instance)} && node kit/scripts/team-mode.mjs limits ${LIMITS_PROPOSAL} --instance .`);
    } catch { next.push(`The proposed change of limits could not be written to ${LIMITS_PROPOSAL}; it is ${JSON.stringify(proposed)}`); }
    const reviewers = Object.keys(reviews);
    if (unstaffed.length) next.push(`Not reviewed, as the role is not a reviewer of the batch (${batch.review.reviewers.join(', ')}): ${unstaffed.join('; ')}`);
    if (reviewers.length) next.push(`The batch is in review: brief each reviewer with ${reviewers.map(reviewer => `rw-batch.mjs review-brief --reviewer ${reviewer} --instance <instance-root>`).join(', and ')}; no batch, switch or change of limits starts until the review is over`);
    const status = () => findings.length || account.blockers.length || reviewers.length ? 'review' : 'clean';
    try { appendFileSync(join(instance, LEDGER), `${at.slice(0, 10)} BATCH ${batch.runId} CLOSED (${status()}): ${passed} of ${tickets.length} ticket(s) passed; ${commits.length} to commit, ${left.length} changed path(s) left${aside.length ? `; set aside as patches: ${aside.map(entry => `${entry.ticket} ${entry.patch}`).join(', ')}` : ''}${stuck.length ? `; not set aside, left in the work tree: ${stuck.map(entry => entry.ticket).join(', ')}` : ''}${reviewers.length ? `; review required by ${reviewers.join(', ')}` : ''}${findings.length ? `; findings: ${findings.map(finding => finding.code).join(', ')}` : ''}.\n`); }
    catch { findings.push({ code: 'LEDGER_NOT_WRITTEN' }); }
    if (crossedBy.length) try { appendFileSync(join(instance, LEDGER), crossedBy.map(({ ticket, paths, readBy }) => `${at.slice(0, 10)} BATCH ${batch.runId} CHANGED AN INTERFACE (owner spot review): ${paths.map(plain).join(', ')} by ${ticket}; read by ${readBy.join(', ')}: file a ticket for each package that must follow, with dependsOn, or record why none is needed.\n`).join('')); }
    catch { findings.push({ code: 'LEDGER_NOT_WRITTEN' }); }
    // The engine's return is kept beside the record, which carries its digest: the settlement of usage needs it, and so does anyone who audits the batch.
    const kept = JSON.parse(JSON.stringify(result));
    const record = sealed({ schemaVersion: 1, stage: 'batch-closed', runId: batch.runId, batchDigest: batch.digest, closedAt: at, status: status(),
      account, returnDigest: digest(kept), tickets, reviews, commits, left, holdAll, ...(shared.length ? { shared } : {}), ...(crossed.length ? { interfaceChanges: crossed } : {}), hook, ...(runCheck ? { runCheck } : {}), ...(counted ? { checkRuns: { attribution: 'batch', commands: counted }, checkExits: { commands: checkExits } } : {}), setAside: setAsideList, verification, findings, limits, boundaryClosed, leaseReleased, ...(retaken ? { lockRetaken: true } : {}), next });
    replace(join(instance, RETURN_FILE), kept);
    replace(afterPath, record);
    return record;
  } catch (error) { return refuse(error); } finally { if (unreleased) releaseLease({ productRoot: product, lease: unreleased }); }
}

// The plan of a batch: after's commits, or for a reviewed batch the commits of its resolution, checked again against
// the verdicts, after's plan and the held patches on disk.
export const DEPENDENCY_HELD = 'dependency-held';
export const FILES_FAILED = 'ticket-files-failed';
export const HELD_FOR_OWNER = 'held-for-owner';
export const HELD_REASONS = [HELD_FOR_OWNER, 'rejected', 'review-not-obtained', 'verification-failed-after-removal', DEPENDENCY_HELD, FILES_FAILED];
// Inside a batch dependsOn is a delivery dependency: a ticket is committed only when every ticket of the batch it builds on,
// directly or through others, is delivered. `dropped`: the ids of the batch's tickets that are not. Returns, for each other
// ticket that depends on one of them, the ids of the batch it waits on directly. before refuses a dependency later in the batch.
// An owner waits on the follower that shares its file, since the file goes with the follower: that runs backwards, so the walk repeats.
export function waitingOn(tickets, dropped) {
  const out = new Set(dropped.map(id => String(id).toLowerCase())), waits = {};
  const followers = ticket => tickets.filter(other => other !== ticket && (other.sharedPaths ?? []).some(path => within(path, ticket.paths))).map(other => other.id);
  for (let grew = true; grew;) {
    grew = false;
    for (const ticket of tickets.filter(entry => !out.has(entry.id.toLowerCase()))) {
      const on = [...(ticket.dependsOn ?? []), ...followers(ticket)].filter(id => out.has(id.toLowerCase()));
      if (on.length) { waits[ticket.id] = on; out.add(ticket.id.toLowerCase()); grew = true; }
    }
  }
  return waits;
}
function resolutionOf(instance, batch, after) {
  const { reasons, flagged, heldWithoutCommit } = reviewGate(instance, batch, after);
  if (!flagged) return { plan: after.commits, held: [], wrote: [], reviewed: false };
  const path = join(instance, RESOLUTION_FILE), resolution = readJSON(path);
  need(intact(resolution, 'batch-resolved'), `This batch was reviewed: resolve it first with: rw-batch.mjs resolve --instance <instance-root>${exists(path) ? `. ${RESOLUTION_FILE} is not a finished resolution: run resolve again` : ''}`);
  need(resolution.afterDigest === after.digest && resolution.reviewsDigest === digest(verdictsOf(instance, batch.runId)), `${RESOLUTION_FILE} belongs to another close of the batch or to other verdicts. ${ABANDON}`);
  const removed = Array.isArray(resolution.removed) ? resolution.removed : null, ids = new Set((removed ?? []).map(entry => entry?.ticket));
  const plan = after.commits.filter(commit => !ids.has(commit.ticket)), waits = waitingOn(batch.tickets, [...ids, ...heldWithoutCommit]);
  need(removed && removed.every(entry => HELD_REASONS.includes(entry.reason) && after.commits.some(commit => commit.ticket === entry.ticket && digest(commit.paths) === digest(entry.paths))) && digest(resolution.commits) === digest(plan)
    && after.commits.every((commit, i) => !reasons[i] || ids.has(commit.ticket)) && plan.every(commit => !waits[commit.ticket]) && Array.isArray(resolution.verification?.wrote),
  `${RESOLUTION_FILE} does not hold after's commits less the tickets a review held and those that depend on them. ${ABANDON}`);
  const lost = removed.filter(entry => entry.patch !== `reviews/held/${batch.runId}/${entry.ticket}.patch` || !exists(join(instance, entry.patch)) || bytesDigest(readFileSync(join(instance, entry.patch))) !== entry.patchDigest);
  need(!lost.length, `The patch of ${lost.map(entry => plain(String(entry.ticket))).join(', ')} is missing or was changed; the held work would be lost. ${ABANDON}`);
  const committing = new Set(plan.flatMap(commit => commit.paths)), wrote = resolution.verification.wrote;
  need(wrote.every(file => typeof file === 'string' && !committing.has(file)), `${RESOLUTION_FILE} records as written by a command a path it commits. ${ABANDON}`);
  return { plan, held: removed.map(({ ticket, reason, patch }) => ({ ticket, reason, patch })), wrote, reviewed: true, rerun: resolution.verification };
}

// Paths go to Git on standard input, NUL-separated and taken literally: no length limit, no pattern.
const withPaths = (product, args, paths, timeout) => gitRun(product, ['--literal-pathspecs', ...args, '--pathspec-from-file=-', '--pathspec-file-nul'], { input: paths.join('\0'), timeout });
const said = result => plain(`${result.error?.code ?? ''} ${result.stderr ?? ''} ${result.stdout ?? ''}`.trim().slice(0, 300));

// The paths of `commit` whose content in commit `sha` is not what after pinned.
const unlikeOf = (product, after) => (sha, commit) => {
  const { entries, content = {} } = after.tickets.find(ticket => ticket.id === commit.ticket) ?? {}, now = entries ? treeEntriesOf(product, sha, commit.paths) : null;
  const blob = path => { const shown = gitRun(product, ['cat-file', 'blob', `${sha}:${path}`], { encoding: 'buffer' }); return shown.status === 0 ? bytesDigest(shown.stdout) : null; };
  return commit.paths.filter(path => entries ? now[path] !== entries[path] : typeof content[path] === 'string' && blob(path) !== content[path]);
};

// What a refusal of the check says was not done, at commit and before a review brief.
const AT_COMMIT = { none: 'nothing was committed', frozen: 'the kit commits nothing without it', again: 'run commit again', makes: 'commit would make', ledger: '; nothing was committed', moved: 'nothing was committed and HEAD did not move' };
export const AT_BRIEF = { none: 'no brief was made', frozen: 'no brief is made without it', again: 'run review-brief again', makes: 'the batch would make', ledger: ' before review; no brief was made', moved: 'no brief was made' };

// The push-gate check frozen at "before", or one the owner declared since, on the commits still to make over `tip`; the range
// starts at the batch's start, so a resumed commit judges the commits already made too. Null when the team declares none.
export function checkPushGate(instance, batch, after, todo, tip, declared, { words = AT_COMMIT, locked = run => run() } = {}) {
  const frozen = batch.limits?.pushGateCheck ?? null, confirmed = confirmedGate(instance), unlike = unlikeOf(batch.productRoot, after);
  need(confirmed, `No line of ${LEDGER} binds the limits in profiles/team-mode.json, so the kit cannot tell which push-gate check the owner confirms for this team; ${words.none}. If the limits were edited by hand, the owner re-confirms them at an interactive terminal with: node kit/scripts/team-mode.mjs limits <LIMITS.json> --instance <instance-root>   (LIMITS.json: {} re-confirms them as they stand)`);
  need(!frozen || confirmed.command === frozen, `The push-gate check frozen when the batch opened (${plain(frozen)}) is not the one the owner confirms for this team now; ${words.frozen}. If the owner changed the check, ${ABANDON}`);
  const command = frozen ?? confirmed.command, scanner = [...new Set([...batch.limits?.pushGatePaths ?? [], ...confirmed.paths])];
  if (!command) return null;
  const read = todo.flatMap(commit => commit.paths.filter(path => scannerFile(scanner, path)).map(path => `${commit.ticket}: ${plain(path)}`));
  need(!read.length, `The planned commits change files the push-gate check reads (${read.slice(0, 5).join(', ')}; pushGatePaths: ${scanner.map(plain).join(', ')}); ${words.none}. The check runs from the commits it judges, so the scanner's files change through an owner-reviewed commit outside the batch. ${ABANDON}`);
  // Under the caller's lock on the product: the run clears and adds a work tree of it.
  return locked(() => {
    let shas;
    try { shas = candidateCommits(batch.productRoot, tip, todo); } catch (error) { need(false, `The kit could not build the planned commits to run the push-gate check on them (${plain(error.message)}); ${words.none}. Fix the cause and ${words.again}. ${ABANDON}`); }
    const unbound = todo.flatMap((commit, i) => unlike(shas[i], commit).map(path => `${commit.ticket}: ${plain(path)}`));
    need(!unbound.length, `The commits the kit built to run the push-gate check on do not hold what after saw (${unbound.slice(0, 5).join(', ')}); ${words.none}. ${ABANDON}`);
    let gate;
    try { gate = runGate(batch.productRoot, command, batch.productHead, shas.at(-1), undefined, declared); } catch (error) { need(false, `The kit could not check out the planned commits to run the push-gate check (${plain(error.message)}); ${words.none}. Fix the cause and ${words.again}`); }
    if (gate.exit === 0 && !gate.timedOut) return { command, base: gate.base, head: gate.head, exit: gate.exit, outputDigest: gate.outputDigest, ...envField(declared) };
    const ended = ending(gate).replace(/^exit /, 'exited with ');
    try { appendFileSync(join(instance, LEDGER), `${new Date().toISOString().slice(0, 10)} BATCH ${batch.runId} PUSH GATE FAILED: ${plain(command)} ${ended} on the planned commits${words.ledger}.\n`); } catch { /* the refusal says it all */ }
    throw new Refusal(`The push-gate check ${plain(command)} ${ended} on the ${todo.length} commit(s) ${words.makes} (${String(batch.productHead ?? '').slice(0, 8)}..${gate.head.slice(0, 8)}): ${words.moved}. The last 2000 characters of its output are in tail. Fix the finding in a ticket of a later batch, or have the owner decide an exception in the product's own scanner configuration. ${ABANDON}`,
      { code: 'PUSH_GATE_FAILED', field: 'pushGate', command, exit: gate.exit, timedOut: gate.timedOut, tail: gate.tail.slice(-2000) });
  });
}

export function commitBatch({ teamRoot, instanceRoot, notVerified, testOnlyBase }) {
  let lease = null, product;
  try {
    need(notVerified === undefined || oneLine(notVerified), 'commit --not-verified takes a reason: one line, at most 200 characters, no space at either end, that says what was run on the planned commits and what it showed');
    // A commit that archived the batch and died before it cleared the team's root is finished here. The archive
    // must be this batch's own: its record there, and a result that names the after record still in the root.
    try {
      const root = instanceOf(resolve(teamRoot), instanceRoot), closed = readJSON(join(root, AFTER_FILE)), id = closed?.runId ?? readJSON(join(root, PROGRESS_FILE))?.runId ?? readJSON(join(root, BATCH_FILE))?.runId;
      const folder = typeof id === 'string' && RUN_ID.test(id) ? join(root, ARCHIVE, id) : null, archived = folder ? readJSON(join(folder, 'commit.json')) : null;
      const still = exists(join(root, BATCH_FILE)) ? readJSON(join(root, BATCH_FILE)) : null;
      if ((!exists(join(root, BATCH_FILE)) || (intact(still, 'batch-open') && still.digest === archived?.batchDigest && closed)) && intact(archived, 'batch-committed') && intact(readJSON(join(folder, 'batch.json')), 'batch-open') && archived.batchDigest === readJSON(join(folder, 'batch.json')).digest
        && (!closed || closed.digest === archived.afterDigest)) { for (const file of Object.values(recordsFor(readJSON(join(folder, 'batch.json'))))) rmSync(join(root, file), { force: true }); return archived; }
    } catch { /* judged below */ }
    const { instance, batch } = openBatch(teamRoot, instanceRoot), after = readJSON(join(instance, AFTER_FILE));
    need(exists(join(instance, AFTER_FILE)) && after?.stage !== 'batch-closing', 'This batch has not been closed; run: rw-batch.mjs after RESULT.json --instance <instance-root>');
    need(intact(after, 'batch-closed') && after.batchDigest === batch.digest, `${AFTER_FILE} was changed, or belongs to another batch. ${ABANDON}`);
    // The plan is derived again from the tickets: a path is committed only inside the paths of a ticket that passed.
    const planned = Array.isArray(after.commits) && after.commits.every(commit => {
      const ticket = batch.tickets.find(entry => entry.id === commit?.ticket), outcome = after.tickets?.find(entry => entry.id === commit?.ticket);
      return ticket && outcome?.status === 'passed' && commit.message === ticket.commitMessage && Array.isArray(commit.paths) && commit.paths.length > 0
        && commit.paths.every(path => typeof path === 'string' && !path.endsWith('/') && within(path, ticket.paths) && !batch.preexisting.includes(path));
    });
    need(planned && (after.holdAll !== true || after.commits.length === 0), `${AFTER_FILE} plans a commit that is not a passed ticket's own paths. ${ABANDON}`);
    // A held batch commits nothing: archiving it with commit would log it as committed.
    need(after.holdAll !== true, `Every commit of this batch is held (${(after.findings ?? []).filter(finding => typeof finding?.code === 'string').map(finding => plain(finding.code)).join(', ')}); nothing can be committed. Archive it with: rw-batch.mjs abort --instance <instance-root>`);
    // ADR 0011, decisions 14 and 15: a reviewed batch commits what its resolution kept; the tickets it held are patches.
    const { plan, held, wrote, reviewed, rerun } = resolutionOf(instance, batch, after);
    // What the kit itself ran on the tree it commits: a checker's pass is not that. A failed run of after's holds every commit, so one that
    // ran passed; once resolve held a ticket, only its own run, passed and changing nothing, judged what is left.
    // A run that changed the tree judged bytes other than those committed; an earlier kit's after did not look (review R30-01).
    // A pass that may rest on a write outside the commits judged another tree than the one committed (review R02-01).
    const ranAfter = after.verification?.ran === true, settled = Array.isArray(after.verification?.changed) && !after.verification.changed.length;
    const outsideAfter = ranAfter && settled ? strictReason(after.verification, 'after\'s run of the commands') : null;
    const reran = !held.length || (rerun.ran === true && !rerun.failed && !(rerun.changed ?? []).length), outsideRerun = held.length && reran ? startedOutside(rerun) ?? strictReason(rerun, 'resolve\'s run of the commands') : null;
    const verified = ranAfter && settled && !outsideAfter && reran && !outsideRerun;
    const verification = { committedTree: verified ? 'verified' : 'not-verified',
      ...(verified ? {} : { reason: !ranAfter ? after.verification?.reason ?? 'no command was run'
        : !settled ? (Array.isArray(after.verification?.changed) ? 'the verification commands changed the tree they judged, again on a second complete pass' : 'the batch was closed by an earlier kit that did not check whether the verification commands changed the tree')
          : outsideAfter ?? (!reran ? 'tickets were held after the kit last ran the commands, which did not run again, or did not pass, on what is left' : outsideRerun),
        ...(notVerified === undefined ? {} : { exception: notVerified }) }),
      after: ranAfter ? 'passed' : 'not-run', ...(reviewed ? { resolve: rerun.ran ? (rerun.failed ? 'failed' : 'passed') : 'not-run' } : {}) };
    // ADR 0010, amendment of 2026-12-15: a tree the kit did not verify is committed only with the PM's reason, and no other tree takes one.
    const unverified = plan.length > 0 && !verified;
    need(unverified === (notVerified !== undefined), unverified
      ? `The kit did not verify the tree this batch would commit (${plain(verification.reason)}); nothing was committed. Run the tickets' verification commands yourself on a tree that holds only the planned commits, then commit with what you ran and what it showed as the reason: rw-batch.mjs commit --instance <instance-root> --not-verified "<reason>"; or archive the batch with: rw-batch.mjs abort --instance <instance-root>`
      : `${plan.length ? 'The kit verified the tree this batch would commit' : 'This batch plans no commit'}, so --not-verified has nothing to except; nothing was committed. Run commit without it: rw-batch.mjs commit --instance <instance-root>`);
    product = batch.productRoot;
    const taken = acquireLease({ teamRoot: instance, productRoot: product, command: true });
    need(!taken.errors, `The lock on the product repository could not be taken: ${taken.errors?.[0]?.reason}`);
    lease = taken.lease.digest;

    need(git(product, 'symbolic-ref', '--short', '-q', 'HEAD')?.trim() === batch.branch, `The product repository is no longer on the batch's branch (${plain(batch.branch)}). ${ABANDON}`);
    const gitDir = git(product, 'rev-parse', '--absolute-git-dir')?.trim(), busy = IN_PROGRESS.filter(name => gitDir && exists(join(gitDir, name)));
    need(gitDir && !busy.length, `A Git operation is in progress in the product repository (${busy.join(', ')})`);
    need(hooksOf(product).digest === batch.hooks?.digest, `${HOOKS_MOVED}. ${ABANDON}`);
    need(!exists(join(instance, ARCHIVE, batch.runId)), `batches/${batch.runId} already exists: an archive of this batch was started. ${ABANDON}`);
    // The commits this command already made, by their ids: the branch must be the batch's start plus exactly those.
    const progressPath = join(instance, PROGRESS_FILE), progress = exists(progressPath) ? readJSON(progressPath) : { commits: [] };
    need(Array.isArray(progress?.commits) && progress.commits.length <= plan.length && progress.commits.every((made, i) => made?.ticket === plan[i].ticket && /^[a-f0-9]{40}$/.test(made.sha ?? '')),
      `${PROGRESS_FILE} cannot be read. ${ABANDON}`);
    const done = progress.commits, head = () => git(product, 'rev-parse', 'HEAD')?.trim(), parentOf = sha => git(product, 'rev-parse', `${sha}^`)?.trim();
    const holds = (sha, paths) => digest((git(product, 'diff-tree', '--no-commit-id', '--name-only', '--no-renames', '-r', '-z', sha) ?? '').split('\0').filter(Boolean).sort()) === digest([...paths].sort());
    // What after pinned of a ticket's paths: what Git records, or for a record of an earlier kit the bytes of each file.
    const pinnedOf = id => after.tickets.find(ticket => ticket.id === id) ?? {};
    const drift = commits => commits.flatMap(commit => { const { entries, content = {} } = pinnedOf(commit.ticket), now = entries ? entriesOf(product, head(), commit.paths) : contentOf(product, commit.paths);
      return commit.paths.filter(path => now[path] !== (entries ?? content)[path]); });
    // The same of a commit's tree; an earlier kit's record binds only the bytes of a file it saw.
    const unlike = unlikeOf(product, after);
    // A commit that was made just before this command died, and so was never recorded, is taken up when it is the next planned one.
    const tip = done.length ? done.at(-1).sha : batch.productHead, upNext = plan[done.length];
    if (upNext && head() !== tip && parentOf(head()) === tip && holds(head(), upNext.paths)) {
      // It holds what after saw when the work tree does and the commit is the work tree.
      const differ = [...new Set([...drift([upNext]), ...changedPaths(product).filter(path => upNext.paths.includes(path)), ...unlike(head(), upNext)])];
      need(!differ.length, `The commit ${head().slice(0, 8)} found for ticket ${upNext.ticket} does not hold what after saw (${differ.slice(0, 5).map(plain).join(', ')}). ${ABANDON}`);
      done.push({ ticket: upNext.ticket, sha: head() }); replace(progressPath, { schemaVersion: 1, runId: batch.runId, commits: done });
    }
    need(done.every((made, i) => holds(made.sha, plan[i].paths)), `A commit recorded for this batch does not hold its ticket's paths. ${ABANDON}`);
    const unbound = done.flatMap((made, i) => unlike(made.sha, plan[i]).map(path => `${made.ticket}: ${plain(path)}`));
    need(!unbound.length, `A commit recorded for this batch does not hold what after saw (${unbound.slice(0, 5).join(', ')}). ${ABANDON}`);
    need(head() === (done.length ? done.at(-1).sha : batch.productHead) && done.every((made, i) => parentOf(made.sha) === (i ? done[i - 1].sha : batch.productHead)),
      `The product branch is not the batch's start plus the commits this command made: someone committed, or moved the branch. ${ABANDON}`);
    const todo = plan.slice(done.length);
    // What is still to commit must be exactly what after saw, less what resolve removed, plus what its commands wrote.
    const pending = changedPaths(product).filter(path => !batch.preexisting.includes(path)), expected = [...new Set([...todo.flatMap(commit => commit.paths), ...after.left, ...wrote])].sort();
    need(digest(pending) === digest(expected), `The product repository changed since the batch was closed. ${ABANDON}`);
    const moved = drift(todo);
    need(!moved.length, `${moved.slice(0, 5).map(plain).join(', ')} changed since the batch was closed; what would be committed is not what after saw${reviewed ? ' and the review read' : ''}. ${ABANDON}`);
    const { env, reason: envChanged } = declaredEnv(instance, batch);
    if (envChanged) throw new Refusal(`${envChanged}; nothing was committed. ${ABANDON}`, { code: ENV_CHANGED });
    const pushGate = todo.length ? checkPushGate(instance, batch, after, todo, head(), env) : null;

    for (const commit of todo) {
      // A path a worker already removed from the index has nothing to add; the commit below records its deletion.
      const addable = commit.paths.filter(path => exists(join(product, path)) || (git(product, '--literal-pathspecs', 'ls-files', '--', path) ?? '').trim() !== '');
      const added = addable.length ? withPaths(product, ['add', '-A'], addable) : { status: 0 };
      need(added.status === 0 && !added.error, `git add failed for ticket ${commit.ticket}: ${said(added)}. ${ABANDON}`);
      // --only: what else is staged, such as a path changed before the batch, is not carried into this commit. --cleanup=verbatim:
      // a commit.cleanup=strip in the user's config would drop a message that starts with '#', as one for ticket #12 does.
      const parent = head(), committed = withPaths(product, ['commit', '-q', '--cleanup=verbatim', '-m', commit.message, '--only'], commit.paths, 600000);
      need(committed.status === 0 && !committed.error, `git commit failed for ticket ${commit.ticket} (${done.length} of ${plan.length} made): ${said(committed)}. Fix the cause and run commit again. ${ABANDON}`);
      const sha = head();
      need(sha && sha !== parent && parentOf(sha) === parent, `The commit of ticket ${commit.ticket} did not land on the product branch. ${ABANDON}`);
      // A hook may have put other paths into the commit: what it holds must be the ticket's paths, nothing else.
      need(holds(sha, commit.paths), `The commit of ticket ${commit.ticket} (${sha.slice(0, 8)}) does not hold exactly that ticket's paths; a commit hook may have added or dropped some. It is left as it is. ${ABANDON}`);
      // And each path holds what after saw, which a hook that rewrites, restores or re-modes and stages a path would change (review findings R23-01, F2).
      const rewritten = unlike(sha, commit);
      need(!rewritten.length, `The commit of ticket ${commit.ticket} (${sha.slice(0, 8)}) holds other content than after saw in ${rewritten.slice(0, 5).map(plain).join(', ')}; a commit hook may have rewritten them. It is left as it is: inspect the hooks and the commit before anything else. ${ABANDON}`);
      done.push({ ticket: commit.ticket, sha });
      replace(progressPath, { schemaVersion: 1, runId: batch.runId, commits: done });
    }
    const left = changedPaths(product).filter(path => !batch.preexisting.includes(path)), at = new Date().toISOString(), escalations = escalationsOf(instance, batch.runId);
    const record = sealed({ schemaVersion: 1, stage: 'batch-committed', runId: batch.runId, batchDigest: batch.digest, afterDigest: after.digest, committedAt: at, branch: batch.branch, commits: done, held, verification, ...(pushGate ? { pushGate } : {}), escalations, left, pushed: false });
    let ledgerWritten = true;
    try { appendFileSync(join(instance, LEDGER), `${at.slice(0, 10)} BATCH ${batch.runId} COMMITTED on ${plain(batch.branch)}: ${done.length} commit(s)${done.length ? ` (${done.map(commit => `${commit.ticket} ${commit.sha.slice(0, 8)}`).join(', ')})` : ''}; ${left.length} changed path(s) left uncommitted${left.length ? ` (${left.slice(0, 10).map(plain).join(', ')}${left.length > 10 ? ', ...' : ''})` : ''}${held.length ? `; held: ${held.map(entry => `${entry.ticket} (${entry.reason})`).join(', ')}` : ''}${escalations.length ? `; escalated to the owner: ${escalations.map(entry => entry.id).join(', ')}` : ''}${done.length && !verified ? `; the kit did not verify the committed tree (--not-verified: ${plain(notVerified)})` : ''}${pushGate ? '; the push-gate check passed on the planned commits' : ''}. Nothing was pushed.\n`); }
    catch { ledgerWritten = false; }
    const disposal = archiveBatch(instance, batch.runId, { 'commit.json': record }, recordsFor(batch), testOnlyBase);
    return { ...record, ...(ledgerWritten ? {} : { warning: `${LEDGER} could not be written; add the COMMITTED line by hand` }), ...(disposal.length ? { disposal } : {}) };
  } catch (error) { return refuse(error); } finally { if (lease) releaseLease({ productRoot: product, lease }); }
}
