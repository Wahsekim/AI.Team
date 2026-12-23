// The token limits that a batch reached, and the limits proposed to the owner.

// A token limit proposed to the owner from what a batch used: a quarter more, rounded up to the next thousand above.
export const proposedTokens = observed => (Math.floor(observed * 5 / 4000) + 1) * 1000;
export const LIMITS_PROPOSAL = 'LIMITS.proposed.json';
const shellWord = word => /^[\w@%+=:,./-]+$/.test(word) ? word : `'${word.replace(/'/g, `'\\''`)}'`;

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
  const unmeasured = result.budgetStatus?.unmeasured;
  if (result.budgetGateTripped === true && unmeasured) report.push({ limit: 'outputAllowancePerTicket', observed: null, current: limits.outputAllowancePerTicket, proposal: null,
    note: `the engine did not measure ${unmeasured.calls} call(s) of the run (${unmeasured.cause}), so its spend is only a part; nothing is proposed from it` });
  else if (result.budgetGateTripped === true && Number.isSafeInteger(result.budgetStatus?.loopSpent)) report.push(outputReached(limits, result.budgetStatus.loopSpent, result.guardianTokens, ran.filter(r => r.workerStatus !== 'skipped').length));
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

export { shellWord, limitsReached };
