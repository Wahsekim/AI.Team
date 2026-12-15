import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// The context reading a batch seals when it opens (docs/kit-signals.md, "context-budget"): `{ sets: [{ key, tokens, budget }] }`,
// or `{ problem }` when none can be taken. Taken by the serving kit's own script, whatever the team root holds.
const SCRIPT = fileURLToPath(new URL('../../scripts/measure-context.sh', import.meta.url));
export const READING_TIMEOUT_MS = 30000, READING_MAX_BYTES = 1024 * 1024;
const LABELS = [[/^PM wake set$/, () => 'pm'], [/^Router\/Worker runbook$/, () => 'runbook'],
  [/^Batch duty read set \((.+)\)$/, ([, duty]) => `duty:${duty}`], [/^Worker read set \((.+)\)$/, ([, path]) => `wrapper:${path}`]];
const VALID = ['RESULT: CONTEXT-BUDGETS-OK', 'RESULT: CONTEXT-BUDGET-EXCEEDED'];

const problem = text => ({ problem: text.replace(/\s+/g, ' ').trim().slice(0, 200) });
const keyOf = label => { for (const [pattern, key] of LABELS) { const found = label.match(pattern); if (found) return key(found); } return null; };

// The sets measure-context.sh printed, from its stable lines; the first line it cannot trust is the problem.
function readingOf(output) {
  const lines = output.split('\n'), sets = [];
  for (const line of lines) {
    const label = line.match(/^== (.+) ==$/)?.[1], total = line.match(/^ {2}TOTAL ~(\d+) tokens \(budget (\d+)\)$/);
    if (/^FAIL - /.test(line) && !sets.length) return problem(line);
    if (label !== undefined) {
      const key = keyOf(label);
      if (!key) return problem(`measure-context.sh measured an unknown set "${label}"`);
      if (sets.some(entry => entry.key === key)) return problem(`measure-context.sh measured twice: ${key}`);
      sets.push({ key, tokens: null, budget: null });
    } else if (total && sets.length) sets[sets.length - 1] = { ...sets.at(-1), tokens: Number(total[1]), budget: Number(total[2]) };
  }
  const result = lines.findLast(line => line.startsWith('RESULT: '));
  if (!result) return problem('measure-context.sh printed no RESULT line');
  if (!VALID.some(valid => result === valid || result.startsWith(`${valid} `))) return problem(result);
  const untotalled = sets.find(entry => entry.tokens === null);
  return untotalled ? problem(`measure-context.sh printed no TOTAL line: ${untotalled.key}`) : { sets };
}

export function contextReading(root, { script = SCRIPT, timeout = READING_TIMEOUT_MS } = {}) {
  const ran = spawnSync('bash', [script, root], { encoding: 'utf8', timeout, maxBuffer: READING_MAX_BYTES, killSignal: 'SIGKILL', env: { PATH: process.env.PATH, HOME: process.env.HOME, LC_ALL: 'C' } });
  if (ran.error) return problem(`measure-context.sh ${ran.error.code === 'ETIMEDOUT' ? `gave no answer within ${timeout} ms` : `could not be read (${ran.error.code ?? ran.error.message})`}`);
  return readingOf(ran.stdout);
}
