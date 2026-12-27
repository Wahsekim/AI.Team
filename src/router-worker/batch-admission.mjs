import { join, resolve } from 'node:path';
import { digest } from '../loop/contracts.mjs';
import { instanceOf } from './roots.mjs';
import { limitsOf, missingLimits, LATER_LIMITS, boundLimits, GATE_PATH_OFF } from './switch.mjs';
import { exhaustion, overspending, spendSaid, runSaid } from './escalations.mjs';
import { heldAt } from './review-resolve.mjs';
import { leftAt } from './batch-left.mjs';
import { unusedSetup, setupDigest, setupProblem, OWNER_COMMAND as SETUP_COMMAND } from './setup.mjs';
import { reviewEstimate } from './review-estimate.mjs';
import { Refusal, need, needNone } from './refusals.mjs';
import { checkBatch, REPLAN } from './batch-form.mjs';
import { ARCHIVE, MODE_FILE, JOURNAL, LEDGER, exists, readJSON, plain } from './batch-files.mjs';
import { settles } from './batch-record.mjs';
import { declaredOf } from './declared-reasons.mjs';
import { limitsNotConfirmed, commandsNotConfirmed, setupNotConfirmed } from './owner-step.mjs';
import { allowanceOf, ceilingOf, nextUp } from './output-sizes.mjs';

// What before checks of the team, the tickets' form, the confirmations and the estimates.

// The team this command works on, or a refusal. Read again once the lock is held, so nothing changes under it.
function liveTeam(teamRoot, instanceRoot) {
  let instance;
  try { instance = instanceOf(resolve(teamRoot), instanceRoot); } catch (error) { need(false, `The two-root layout is required (${error.message})`); }
  need(instance, 'An instance root is required');
  const profile = readJSON(join(instance, MODE_FILE));
  need(profile?.mode === 'router-worker' && profile.status === 'live', 'The team is not live in Router/Worker mode');
  need(profile.dispatch === 'engine', 'This team is not set to run its batches through the count engine');
  // A team switched before the setting existed lacks it: off, the default. Anything else is a hand edit.
  need(profile.gatePath === undefined || profile.gatePath === false, `${MODE_FILE} sets gatePath to ${JSON.stringify(profile.gatePath)}; nothing was started. ${GATE_PATH_OFF}. Set it back to false; only the switch writes it`, 'GATE_PATH_REFUSED');
  need(!exists(join(instance, JOURNAL)), 'A mode switch was interrupted; roll it back first with: team-mode.mjs switch recover --instance <instance-root>');
  const productRoot = profile.spec?.project?.productRoot;
  need(typeof productRoot === 'string', 'The mode profile does not name the product repository');
  return { instance, profile, productRoot, limits: teamLimits(instance, profile) };
}

// The limits a batch of this team runs with, or a refusal.
function teamLimits(instance, profile) {
  let limits;
  try { limits = limitsOf({ limits: profile.limits }); } catch (error) { need(false, `The limits in ${MODE_FILE} are not valid (${error.message}); set them with: team-mode.mjs limits`); }
  const missing = missingLimits(profile.limits);
  need(missing.every(key => LATER_LIMITS.includes(key)), `${MODE_FILE} does not hold the limits of this team`);
  // Every batch may need a review, so every batch needs the authorization of a reviewer call.
  need(!missing.length, `${MODE_FILE} does not hold ${missing.join(', ')}, added to the kit after this team went live. Only the owner decides the limits; nothing was started. The owner adds it at an interactive terminal with: team-mode.mjs limits <LIMITS.json> --instance <instance-root>   (LIMITS.json: {} adds it at its default, or the value to set)`, 'LIMITS_NOT_BOUND', () => limitsNotConfirmed(instance));
  need(boundLimits(instance) === digest(profile.limits), `The limits in ${MODE_FILE} are not the limits the owner last confirmed: no line of ${LEDGER} binds them. They were edited by hand, or the team went live before limits were bound. Only the owner decides the limits; nothing was started. The owner confirms them at an interactive terminal with: team-mode.mjs limits <LIMITS.json> --instance <instance-root>   (LIMITS.json: {} re-confirms them as they stand, or the limits to change)`, 'LIMITS_NOT_BOUND', () => limitsNotConfirmed(instance));
  return limits;
}

// Where the PM reads why a ticket's earlier run was not committed.
const evidenceOf = (instance, { runId, ticket }) => [`${ARCHIVE}/${runId}/after.json (the status of ${ticket})`,
  ...(exists(join(instance, ARCHIVE, runId, 'return.json')) ? [`${ARCHIVE}/${runId}/return.json (the worker's and the checker's reports for ${ticket})`] : []),
  ...[leftAt(runId, ticket), heldAt(runId, ticket)].filter(path => exists(join(instance, path))).map(path => `${path} (the work it left)`)].join(', ');
// What the settlement of a run holds for its ticket; null for a run marked not metered. Each settlement is read once.
function spendingIn(instance) {
  const read = new Map();
  return ({ runId, ticket }) => {
    if (!read.has(runId)) { const settlement = readJSON(join(instance, ARCHIVE, runId, 'settlement.json')); read.set(runId, settles(settlement, runId) ? settlement.tickets : null); }
    const entry = read.get(runId)?.find(item => item.ticket === ticket);
    return entry && Number.isSafeInteger(entry.spentTokens) ? entry.spentTokens : null;
  };
}
// ADR 0010, amendment of 2026-11-27: a ticket that ran before and was not committed is replanned, not handed out again. One whose
// runs without a commit reached the cap, or spent over the token bound, goes to the owner; the others carry a replan unlike the one the latest run of their own line froze.
function checkRunsAgain(instance, tickets, ran, { authorizationPerTicket: authorization }) {
  tickets.forEach((ticket, i) => need(!ran[i].stranger, `Ticket ${ticket.id}: continues names ${plain(ran[i].stranger)}, and no archived batch holds a ticket of that id. Name the id of the earlier ticket as its batch filed it, or leave the field out`));
  const at = new Date().toISOString(), spentIn = spendingIn(instance), filed = tickets.map((ticket, i) => ({ ticket, runs: ran[i].every.map(run => ({ ...run, spentTokens: spentIn(run) })) }));
  const raisedBy = check => filed.map(item => ({ ...item, entry: check({ instance, runs: item.runs, authorization, at }) })).filter(({ entry }) => entry), spent = raisedBy(exhaustion), over = raisedBy(overspending);
  const raisedSaid = list => `Nothing was started. The kit raised ${[...new Set(list.map(({ entry }) => entry.id))].join(', ')} for the owner: report it and replan without the ticket; a batch without it opens. The owner reviews it and lifts it at an interactive terminal with: team-mode.mjs acknowledge <escalation id> --instance <instance-root>; then it may be filed again with a replan`;
  needNone([
    ...(spent.length ? [new Refusal(`${spent.map(({ ticket, runs }) => `Ticket ${ticket.id} ran ${runs.length} times by the engine without a commit: ${runs.map(run => runSaid({ ...run, as: ticket.id })).join(', ')}`).join('; ')}. The initial run and two retries are spent. ${raisedSaid(spent)}`, 'TICKET_ATTEMPTS_EXHAUSTED')] : []),
    ...(over.length ? [new Refusal(`${over.map(({ ticket, runs, entry }) => `Ticket ${ticket.id} ${spendSaid({ ...entry, runs, ticket: ticket.id })}`).join('; ')}. ${raisedSaid(over)}`, 'TICKET_TOKENS_EXHAUSTED')] : []),
  ]);
  tickets.forEach((ticket, i) => {
    const { count, runs, line, replan } = ran[i], last = runs.at(-1), own = line.at(-1) ?? last;
    need(count || ticket.replan === undefined, `Ticket ${ticket.id} carries a replan, but it never ran before in a batch the kit did not commit; a replan answers an earlier run. Leave the field out`);
    if (!count) return;
    need(ticket.replan, `Ticket ${ticket.id} ran before and the kit did not commit it: ${count} earlier run(s), the latest in batch ${last.runId} as ${last.ticket} (${last.status}). A ticket that ran before, under its id, as the ticket it continues, as the one whose saved patch it resumes or as another ticket that takes up the same work, is replanned, not handed out again. Read the evidence of that run: ${evidenceOf(instance, last)}. Decide whether it can be done, then add "replan": {"cause": "<why that run was not committed>", "feasible": "<why the ticket can be done as it is now written>", "change": "<what is different this time: the plan, the paths, the estimate, a split, a resumed patch>"}, each one line, and report it to the owner`);
    need(!replan || REPLAN.some(key => replan[key] !== ticket.replan[key]), `Ticket ${ticket.id}: its replan is the one batch ${own.runId} froze for it, and that run was not committed; a ticket is not handed out again unchanged. Read the evidence of that run (${evidenceOf(instance, own)}) and write what is different this time`);
  });
}

const asDrafted = problem => `The owner cannot confirm them as they are drafted, so correct the draft: ${plain(problem)}`;
// Why the owner's confirmation would refuse these commands added to the list, or null.
const additionProblem = (limits, commands) => { try { limitsOf({ limits: { ...limits, allowedCommands: [...limits.allowedCommands, ...commands] } }); return null; } catch (error) { return error.message; } };

// ADR 0010, amendment of 2026-12-01: the setup commands of a batch run only on the owner's confirmation of exactly those
// commands, typed at a terminal and not yet used by a batch.
function setupConfirmation(instance, batch) {
  const setup = batch.tickets.filter(ticket => ticket.setupCommands);
  if (!setup.length) return null;
  const commands = setup.flatMap(ticket => ticket.setupCommands), proposal = unusedSetup(instance, commands);
  if (!proposal) setupConfirmable(batch);
  need(proposal, `${unconfirmedSetup(setup)} The owner confirms them at an interactive terminal with: ${SETUP_COMMAND}`, 'SETUP_NOT_CONFIRMED', () => setupNotConfirmed(instance, commands));
  return { proposal, commandsDigest: setupDigest(commands), tickets: setup.map(ticket => ticket.id) };
}
const unconfirmedSetup = setup => `The setup commands of ${setup.map(ticket => ticket.id).join(', ')} (${[...new Set(setup.flatMap(ticket => ticket.setupCommands))].map(plain).join(' | ')}) have no confirmation by the owner that a batch has not used: a confirmation covers exactly its commands, for one batch. Nothing was started.`;
// Commands the owner's confirmation would refuse, whatever the ledger holds.
function setupConfirmable(batch) {
  const setup = batch.tickets.filter(ticket => ticket.setupCommands), problem = setup.length ? setupProblem(setup.flatMap(ticket => ticket.setupCommands)) : null;
  need(!problem, `${unconfirmedSetup(setup)} ${asDrafted(problem)}, over all the tickets of the batch`, 'SETUP_NOT_CONFIRMED');
}

// In a batch a worker's shell runs the commands the owner confirmed for the team, and no other.
function confirmedOnly(instance, batch, limits) {
  const unconfirmed = batch.verificationCommands.filter(command => !limits.allowedCommands.includes(command)), problem = unconfirmed.length ? additionProblem(limits, unconfirmed) : null;
  need(!unconfirmed.length, `These verification commands are not among the commands the owner confirmed for this team (${unconfirmed.slice(0, 5).map(plain).join(' | ')}); the workers could not run them. ${problem ? asDrafted(problem) : 'The owner adds them at an interactive terminal with: node kit/scripts/team-mode.mjs limits <LIMITS.json> --instance <instance-root>   (LIMITS.json: {"allowedCommands": [...]}, the whole list)'}`, undefined, problem ? null : () => commandsNotConfirmed(instance, unconfirmed));
}

// A batch planned past the engine's stop line spends a run and leaves written work unchecked behind the gate.
function withinOutput(batch, limits) {
  const share = limits.guardianOutputShare, owner = 'Raising a limit is the owner\'s decision, at an interactive terminal with team-mode.mjs limits, and not the default remedy';
  needNone(batch.tickets.filter(ticket => ticket.estimate.outputTokens >= allowanceOf(limits, ticket)).map(ticket => {
    const allowance = allowanceOf(limits, ticket), next = nextUp(limits, ticket.size, ticket.estimate.outputTokens);
    return new Refusal(`Ticket ${ticket.id} is estimated at ${ticket.estimate.outputTokens} output tokens, which reaches the output allowance of ${allowance} for its size, ${ticket.size}. ${next ? `Give it size ${next.size}, with an allowance of ${next.allowance}, or split` : 'Split'} it into smaller tickets, each estimated below ${allowance}: by document section or by component, with "dependsOn" to keep their order. ${owner}`, 'TICKET_OUTPUT_OVER_ALLOWANCE');
  }));
  const ceiling = ceilingOf(limits, batch.tickets), stopLine = Math.floor(ceiling * 4 / 5), total = batch.tickets.reduce((sum, ticket) => sum + ticket.estimate.outputTokens, 0);
  need(5 * (total + share) < 4 * ceiling, `The tickets are estimated at ${total} output tokens; with the Guardian's share of ${share} that is ${total + share}, which reaches the engine's stop line of ${stopLine} (80% of the ceiling of ${ceiling}), where it stops dispatching and a check of written work is refused. Move tickets to a later batch, or split them into smaller tickets with "dependsOn" to keep their order. ${owner}`, 'BATCH_OUTPUT_OVER_STOP_LINE');
}
const checkForm = (batch, archived) => checkBatch(batch, new Set(archived.map(entry => entry.id.toLowerCase())));

const plannedPaths = ticket => [...ticket.paths, ...(ticket.expectedPaths ?? [])];
const reviewOf = (batch, review, authorization, history, routed) => reviewEstimate({ review, tickets: batch.tickets.map(ticket => ({ id: ticket.id, paths: plannedPaths(ticket), declared: declaredOf(ticket, batch.sensitivePaths) })), authorization, history, routed });

// A reviewer call past its authorization is only found at settle, after the work: a batch whose flagged tickets are estimated
// to reach it is split before it runs. No review is lowered or skipped to make a batch fit.
function withinReview(batch, review, authorization, history, routed) {
  const { over, ...estimate } = reviewOf(batch, review, authorization, history, routed);
  need(!over.length, `${over.map(entry => `${entry.said}, which reaches the authorization per reviewer call of ${authorization}. Move flagged tickets to a later batch: at most ${entry.fit} of them fit in one batch for ${entry.reviewer}`).join('; ')}. Nothing was started. Raising the authorization is the owner's decision, at an interactive terminal with team-mode.mjs limits, and not the default remedy`, 'REVIEW_OVER_AUTHORIZATION');
  return estimate;
}

export { liveTeam, teamLimits, checkRunsAgain, setupConfirmation, setupConfirmable, confirmedOnly, withinOutput, checkForm, plannedPaths, reviewOf, withinReview };
