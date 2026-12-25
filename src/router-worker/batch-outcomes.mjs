import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gitRun } from './lease.mjs';
import { within, LOG_FILE } from './write-boundary.mjs';
import { setAside, productState } from './review-resolve.mjs';
import { leftAt, resumeOf } from './batch-left.mjs';
import { searchesOf } from './search-count.mjs';
import { plain } from './batch-files.mjs';

// What each ticket's result comes to, and which work is set aside.

// Findings after which no ticket of the batch is committed by the kit: what ran is not what was frozen, or the tree it
// would commit fails its verification and no ticket can be told apart.
export const HOLD_ALL = ['BOUNDARY_CHANGED', 'PRODUCT_HEAD_MOVED', 'PRODUCT_BRANCH_CHANGED', 'GUARDIAN_NOT_CLEAN', 'RUN_FAULT', 'HOOKS_CHANGED', 'HOOKS_WRITTEN', 'HOOK_SAW_NO_WORKER', 'CHECK_RUNS_MISSING', 'VERIFICATION_FAILED', 'ENTRIES_NOT_READ', 'TICKET_FILES_CHANGED_BY_COMMANDS', 'WRITTEN_BESIDE_FAILED'];

// What the write-boundary hook logged since the batch opened. No worker call after a batch that changed files means
// the session never loaded the hook, so the write limits were not enforced, or the hook could not append to its log.
// `checkRuns`: the batch's commands the hook approved for the checker, one entry per run, with its time and the ids of the call and of its agent.
// `exits`: the checker's exit lines (scripts/hooks/rw-command-exit.mjs). They are no hook decision, so no count above includes them.
// `searches` is left out where none could be recorded: an earlier kit's batch, or a log with no worker call.
function hookSeen(instance, wrappers, checker, since, logsSearches) {
  let text = '';
  try { text = readFileSync(join(instance, LOG_FILE), 'utf8'); } catch { /* the hook never ran */ }
  const lines = text.split('\n').filter(Boolean).map(line => { try { return JSON.parse(line); } catch { return null; } }).filter(call => call && typeof call.at === 'string' && call.at >= since);
  const calls = lines.filter(call => call.event !== 'exit'), exits = lines.filter(call => call.event === 'exit' && call.agentType === checker);
  const workers = calls.filter(call => wrappers.includes(call.agentType));
  const refused = [...new Set(workers.filter(call => call.tool === 'Bash' && call.decision === 'deny' && typeof call.command === 'string' && call.command).map(call => call.command))].slice(0, 20);
  const checkRuns = workers.filter(call => call.agentType === checker && call.tool === 'Bash' && call.decision === 'approve' && typeof call.command === 'string').map(call => ({ at: call.at, command: call.command, toolUseId: call.toolUseId, agentId: call.agentId }));
  const searches = logsSearches && workers.length ? { searches: searchesOf(workers, agentType => agentType === checker ? 'check' : 'exec') } : {};
  return { calls: calls.length, workerCalls: workers.length, denied: workers.filter(call => call.decision === 'deny').length, ...searches, refused, checkRuns, exits };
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
// Why the tree holds more than the planned commits, by the kind of each path in the way.
function inTheWay(batch, outcomes, paths) {
  const unpassed = batch.tickets.filter((ticket, i) => outcomes[i].status !== 'passed');
  const kinds = [[paths.filter(path => batch.preexisting.includes(path)), 'a path changed before the batch'],
    [paths.filter(path => !batch.preexisting.includes(path) && unpassed.some(ticket => within(path, ticket.paths))), 'the work of a ticket that did not pass and could not be set aside'],
    [paths.filter(path => !batch.preexisting.includes(path) && !unpassed.some(ticket => within(path, ticket.paths))), 'a path no planned commit holds']];
  return `the work tree also holds ${kinds.filter(([found]) => found.length).map(([, kind]) => kind).join(', ')}`;
}

export { hookSeen, outcomeOf, setAsideUnpassed, inTheWay };
