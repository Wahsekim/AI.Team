// The token limits that a batch reached, and the limits proposed to the owner.
import { plain } from './batch-files.mjs';
import { listedCommand } from './write-boundary.mjs';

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

// Exits of a command that a time limit stopped (the timeout utility) or that the shell could not run.
const NOT_JUDGED = [124, 126, 127];
const listOf = value => Array.isArray(value) ? value : [];
// The commands a text names whole: after white space, a quote, an opening bracket or the start, and before closing quotes or
// brackets and the punctuation that ends a phrase, then white space or the end. A longer command is read before one it contains,
// and takes its text away from that one however it stands there.
function namedIn(text, commands) {
  const longestFirst = [...new Set(commands)].filter(command => command.trim()).sort((a, b) => b.length - a.length);
  const found = [];
  let rest = String(text);
  for (const command of longestFirst) {
    const literal = command.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (new RegExp(`(?<=^|[\\s"'\`(\\[])${literal}(?=["'\`)\\]]*[.,:;]*(?:\\s|$))`).test(rest)) found.push(command);
    rest = rest.replaceAll(command, '\0');
  }
  return found;
}
// The commands a failed check failed on, when none of them judged the work: `stopped` names those that ran to the limit of the
// checker's call. Empty when another command failed, or a clause whose evidence names none of them. The checker's brief has it
// leave a command it did not see end out of commandsRun and name it, so such a command counts once the log shows it stopped.
function notJudgedBy({ verifier, verifierGroundingFailure }, { stopped, listed, productRoot }) {
  if (verifierGroundingFailure) return [];
  const reported = listOf(verifier?.commandsRun).map(run => { const text = String(run?.command ?? ''); return { command: listedCommand(listed, text, productRoot) ?? text.trim(), exitCode: run?.exitCode }; });
  const known = [...listed, ...reported.map(run => run.command)], clauses = listOf(verifier?.clauses).filter(entry => entry?.verdict !== 'pass');
  const said = [verifier?.summary, ...listOf(verifier?.failures), ...clauses.map(entry => entry?.evidence)].flatMap(text => namedIn(text ?? '', known));
  const unseen = listed.filter(command => stopped.includes(command) && said.includes(command) && !reported.some(run => run.command === command));
  const failed = reported.filter(run => run.exitCode !== 0), commands = [...new Set([...failed.map(run => run.command), ...unseen])];
  const otherClause = clauses.some(entry => entry?.verdict === 'fail' && !namedIn(entry.evidence, known).some(command => commands.includes(command)));
  return !otherClause && failed.every(run => run.command && (NOT_JUDGED.includes(run.exitCode) || stopped.includes(run.command))) ? commands : [];
}

// Each limit that stopped work in this batch, with what was observed and a proposal for the owner, who decides.
// Nothing here writes a limit. `listed`: the verification commands of each ticket, in the order of the results.
function limitsReached(limits, result, refused, { stopped, listed, productRoot }) {
  const report = [], ran = result.results;
  const unmeasured = result.budgetStatus?.unmeasured;
  if (result.budgetGateTripped === true && unmeasured) report.push({ limit: 'outputAllowancePerTicket', observed: null, current: limits.outputAllowancePerTicket, proposal: null,
    note: `the engine did not measure ${unmeasured.calls} call(s) of the run (${unmeasured.cause}), so its spend is only a part; nothing is proposed from it` });
  else if (result.budgetGateTripped === true && Number.isSafeInteger(result.budgetStatus?.loopSpent)) report.push(outputReached(limits, result.budgetStatus.loopSpent, result.guardianTokens, ran.filter(r => r.workerStatus !== 'skipped').length));
  // The engine retries only a clean execution whose verification failed: such a ticket at the cap ran out of attempts.
  const spent = ran.filter(r => r.attempts >= limits.attemptsPerTicket && r.workerStatus === 'succeeded' && r.verificationStatus === 'failed');
  const unjudged = new Map(spent.map(r => [r, notJudgedBy(r, { stopped, listed: listed[ran.indexOf(r)], productRoot })]).filter(([, commands]) => commands.length)), judged = spent.filter(r => !unjudged.has(r));
  const attempts = (list, rest) => ({ limit: 'attemptsPerTicket', observed: Math.max(...list.map(r => r.attempts)), current: limits.attemptsPerTicket, ...rest, tickets: list.map(r => r.ticket) });
  if (judged.length) report.push(attempts(judged, { proposal: limits.attemptsPerTicket < 3 ? { attemptsPerTicket: limits.attemptsPerTicket + 1 } : null }));
  if (unjudged.size) report.push(attempts([...unjudged.keys()], { proposal: null,
    note: `${[...new Set([...unjudged.values()].flat())].map(plain).join(', ')} was stopped at a time limit or could not run, so the check did not judge the work; another attempt would meet the same cause, and nothing is proposed from it` }));
  // A refused command that is a confirmed one in another form (no "cd" to the product root, or a bare "cd") needs no new limit.
  for (const command of refused) {
    const bare = command.replace(/^\s*cd\s+("[^"]*"|\S+)\s*&&\s*/, '').trim(), form = limits.allowedCommands.includes(bare) || /^cd(\s|$)/.test(bare);
    report.push({ limit: 'allowedCommands', observed: command, current: limits.allowedCommands, proposal: null,
      ...(form ? { note: 'a confirmed command, or a cd, in a form the hook does not accept; no limit change is needed. Workers run each command exactly as listed, from the product root' } : {}) });
  }
  return report;
}

export { shellWord, limitsReached };
