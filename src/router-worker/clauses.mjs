// A checker's report gives one verdict per acceptance item of its ticket: `clauses`, each entry the 1-based position of an
// item in ticket.acceptance, its verdict and one line of evidence. The count engine keeps the same rule
// (.claude/workflows/run-n-rounds.js, verifier gate); tests/router-worker-clauses.test.mjs holds both to one fixture table.
export const CLAUSE_VERDICTS = ['pass', 'fail', 'unproven'];
export const MAX_EVIDENCE = 300;

// `count`: the number of acceptance items. Returns { verdict: 'pass' | 'fail' | 'unproven' } or { invalid: <reason> }.
export function clauseVerdict(report, count) {
  const clauses = report?.clauses;
  if (!Array.isArray(clauses) || !Number.isSafeInteger(count) || count < 1 || clauses.length !== count) return { invalid: `clauses must list one entry per acceptance item (${count})` };
  if (clauses.some(c => !c || typeof c !== 'object' || !Number.isInteger(c.clause) || c.clause < 1 || c.clause > count || !CLAUSE_VERDICTS.includes(c.verdict)
    || typeof c.evidence !== 'string' || !c.evidence.trim() || /[\r\n\u2028\u2029]/.test(c.evidence) || c.evidence.length > MAX_EVIDENCE))
    return { invalid: `each clause entry needs an index from 1 to ${count}, a verdict of ${CLAUSE_VERDICTS.join(', ')} and one line of evidence of at most ${MAX_EVIDENCE} characters` };
  if (new Set(clauses.map(c => c.clause)).size !== count) return { invalid: 'each acceptance item must be judged exactly once' };
  const verdicts = clauses.map(c => c.verdict);
  if (report.pass === true) return verdicts.every(v => v === 'pass') ? { verdict: 'pass' } : { invalid: 'pass=true with a clause that is not pass' };
  return { verdict: !verdicts.includes('fail') && verdicts.includes('unproven') ? 'unproven' : 'fail' };
}
