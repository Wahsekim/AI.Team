// The token limits that a batch reached, and the limits proposed to the owner.
import { plain } from './batch-files.mjs';
import { COMMAND_LIMIT_MS } from './compile.mjs';
import { OUTPUT_LIMIT, SIZES, nameOf, raisedTo, remedyOf, sized, sizeOf } from './output-sizes.mjs';

// A token limit proposed to the owner from what a batch used: a quarter more, rounded up to the next thousand above.
export const proposedTokens = observed => (Math.floor(observed * 5 / 4000) + 1) * 1000;
export const LIMITS_PROPOSAL = 'LIMITS.proposed.json';
const shellWord = word => /^[\w@%+=:,./-]+$/.test(word) ? word : `'${word.replace(/'/g, `'\\''`)}'`;

// The output of a ticket over all its attempts, or null when the return does not give it whole.
const spentOn = result => (parts => parts.every(Number.isSafeInteger) ? parts.reduce((sum, part) => sum + part, 0) : null)([result, ...(result.priorAttempts ?? [])].flatMap(attempt => [attempt.workerTokens, attempt.verifierTokens]));
function sizeReached(limits, { size, observed }, note) {
  const current = limits[OUTPUT_LIMIT][size], value = proposedTokens(observed), remedy = remedyOf(limits, size, observed), above = value > current;
  const notes = [note, above ? remedy : 'the figure of this batch is not above the limit in force, so nothing is proposed'].filter(Boolean);
  return { limit: nameOf(size), observed, current, proposal: above ? { [OUTPUT_LIMIT]: raisedTo(limits, size, value), ...(value > limits.authorizationPerTicket ? { authorizationPerTicket: value } : {}) } : null,
    ...(notes.length ? { note: notes.join('; ') } : {}) };
}
// The output ceiling is the tickets' allowances plus the Guardian's share: the proposal is for the one used most against its limit.
function outputReached(limits, tickets, ran, spent, guardian) {
  const apart = Number.isSafeInteger(guardian) && guardian >= 0 && guardian <= spent, uses = ran.map(result => ({ size: sizeOf(tickets.find(ticket => ticket.id === result.ticket)), observed: spentOn(result) }));
  const measured = apart && uses.length && uses.every(({ observed }) => observed !== null), share = ({ size, observed }) => observed / limits[OUTPUT_LIMIT][size];
  const most = measured ? uses.reduce((top, use) => share(use) > share(top) ? use : top)
    : { size: SIZES.findLast(size => tickets.some(ticket => sizeOf(ticket) === size)), observed: Math.ceil((apart ? spent - guardian : spent) / Math.max(1, ran.length)) };
  if (apart && guardian / limits.guardianOutputShare > share(most) && proposedTokens(guardian) > limits.guardianOutputShare) return { limit: 'guardianOutputShare', observed: guardian, current: limits.guardianOutputShare, proposal: { guardianOutputShare: proposedTokens(guardian) } };
  if (measured) return sizeReached(limits, most, null);
  const note = apart ? 'The engine return does not give the output of each ticket: the figure is the average of the batch' : 'The engine return does not give the Guardian\'s spend apart: the figure per ticket includes it';
  if (proposedTokens(most.observed) > limits[OUTPUT_LIMIT][most.size]) return sizeReached(limits, most, note);
  return { limit: OUTPUT_LIMIT, observed: most.observed, current: limits[OUTPUT_LIMIT], proposal: null,
    note: `${note}; it does not show which size reached its allowance, and its value for size ${most.size} is not above the limit in force, so nothing is proposed` };
}

// Each limit that stopped work in this batch, with what was observed and a proposal for the owner, who decides.
// Nothing here writes a limit. `neverEnded`: the commands of which no checker run ended, by the hook's log. The checker's report
// is not read for the cause: it can be wrong about the very command that was stopped.
function limitsReached({ limits: frozen, tickets, verificationCommands }, result, refused, neverEnded) {
  const limits = sized(frozen), report = [], ran = result.results;
  const unmeasured = result.budgetStatus?.unmeasured;
  if (result.budgetGateTripped === true && unmeasured) report.push({ limit: OUTPUT_LIMIT, observed: null, current: limits[OUTPUT_LIMIT], proposal: null,
    note: `the engine did not measure ${unmeasured.calls} call(s) of the run (${unmeasured.cause}), so its spend is only a part; nothing is proposed from it` });
  else if (result.budgetGateTripped === true && Number.isSafeInteger(result.budgetStatus?.loopSpent)) report.push(outputReached(limits, tickets, ran.filter(r => r.workerStatus !== 'skipped'), result.budgetStatus.loopSpent, result.guardianTokens));
  // The engine retries only a clean execution whose verification failed: such a ticket at the cap ran out of attempts.
  const spent = ran.filter(r => r.attempts >= limits.attemptsPerTicket && r.workerStatus === 'succeeded' && r.verificationStatus === 'failed');
  const stoppedOf = r => (tickets.find(ticket => ticket.id === r.ticket)?.verificationCommands ?? verificationCommands).filter(command => neverEnded.includes(command));
  const stopped = spent.filter(r => stoppedOf(r).length), others = spent.filter(r => !stopped.includes(r));
  const attempts = (list, rest) => ({ limit: 'attemptsPerTicket', observed: Math.max(...list.map(r => r.attempts)), current: limits.attemptsPerTicket, ...rest, tickets: list.map(r => r.ticket) });
  if (others.length) report.push(attempts(others, { proposal: limits.attemptsPerTicket < 3 ? { attemptsPerTicket: limits.attemptsPerTicket + 1 } : null }));
  if (stopped.length) report.push(attempts(stopped, { proposal: null,
    note: `${[...new Set(stopped.flatMap(stoppedOf))].map(plain).join(', ')} never ended within the ${COMMAND_LIMIT_MS / 1000} s limit of the checker's call in this batch; a further attempt would meet the same limit, and nothing is proposed from it` }));
  // A refused command that is a confirmed one in another form (no "cd" to the product root, or a bare "cd") needs no new limit.
  for (const command of refused) {
    const bare = command.replace(/^\s*cd\s+("[^"]*"|\S+)\s*&&\s*/, '').trim(), form = limits.allowedCommands.includes(bare) || /^cd(\s|$)/.test(bare);
    report.push({ limit: 'allowedCommands', observed: command, current: limits.allowedCommands, proposal: null,
      ...(form ? { note: 'a confirmed command, or a cd, in a form the hook does not accept; no limit change is needed. Workers run each command exactly as listed, from the product root' } : {}) });
  }
  return report;
}

export { shellWord, limitsReached };
