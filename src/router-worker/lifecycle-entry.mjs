import { readFileSync, writeFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { LIFECYCLE, readLifecycle, lifecycleCounters, withCounter } from './lifecycle-counter.mjs';
import { BATCH_FILE, oneLine, plain } from './batch.mjs';

// An entry of agents/lifecycle.md as agents/lifecycle.template.md lays it out: its header, then its fields in this order,
// a field's sub-bullets indented under it. The header never changes; a close fills the entry's own fields (rule 2).
const FIELDS = ['Ticket', 'Spawned by', 'Brief', 'Method', 'Review', 'Model', 'Reasoning', 'Estimated tokens', 'Sub-decision count', 'Status', 'Completed',
  'Tokens', 'Lessons', 'Variance', 'PM overhead', 'Outcome', 'Progress', 'Handoffs', 'Retry-of', 'Diverged-from', 'Round-trip', 'Notes'];
const CLOSE_FIELDS = ['Completed', 'Tokens', 'Variance', 'PM overhead', 'Outcome', 'Progress', 'Handoffs'];
const OPEN_STATUSES = ['spawned', 'running'], CLOSE_STATUSES = ['completed', 'failed', 'aborted'], PROGRESS = ['yes', 'no'];
const FIELD = new RegExp(`^- (${FIELDS.join('|')}):(?: |$)`), HEADER = /^## \[(\d+)\] /;

const refused = reason => ({ errors: [{ code: 'LIFECYCLE_REFUSED', field: 'lifecycle', reason }] });
const NNN = n => String(n).padStart(3, '0');
const count = value => typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : null;
const stamp = now => now.toISOString().replace(/\.\d{3}Z$/, 'Z');
const readJSON = path => { try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return null; } };
function write(instance, text) {
  const path = join(instance, LIFECYCLE), tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, text); renameSync(tmp, path);
}
// The first and last line of each entry numbered `n`.
const entriesOf = (lines, n) => lines.flatMap((line, start) => {
  const found = HEADER.exec(line);
  if (!found || Number(found[1]) !== n) return [];
  let end = start; while (end + 1 < lines.length && (FIELD.test(lines[end + 1]) || /^\s+\S/.test(lines[end + 1]))) end++;
  return [{ start, end }];
});
const fieldOf = (lines, { start, end }, name) => lines.slice(start + 1, end + 1).find(line => line.startsWith(`- ${name}:`))?.slice(name.length + 3).trim();
// The text values, each one line; the first that is not is named.
const unfit = values => Object.entries(values).find(([, value]) => value !== undefined && !oneLine(value))?.[0];
const COUNTER_TEXT = `a value would be read as the "Next NNN to assign" counter line: reword it; nothing was written`;

// Appends the entry the counter numbers, with Status spawned, and advances the counter.
export function openEntry({ instanceRoot, role, name, brief, method, estimate, subDecisions, ticket = 'none', review, model = 'per agents/roster.md', reasoning = 'per agents/roster.md', spawnedBy = 'PM', now = new Date() }) {
  const bad = unfit({ role, name, brief, method, ticket, review, model, reasoning, spawnedBy });
  if (bad) return refused(`${bad} must be one line of at most 200 characters, without control characters`);
  if (count(estimate) === null || count(subDecisions) === null) return refused('--estimate and --sub-decisions are whole numbers');
  const text = readLifecycle(instanceRoot);
  if (text === null) return refused(`${LIFECYCLE} cannot be read`);
  const counters = lifecycleCounters(instanceRoot, text);
  if (counters.length !== 1) return refused(`${LIFECYCLE} has ${counters.length} "Next NNN to assign" lines: leave one, with the number of the next entry`);
  const n = counters[0], lines = text.split('\n');
  if (entriesOf(lines, n).length) return refused(`${LIFECYCLE} already has an entry [${NNN(n)}], the number its counter gives: set the counter to the entry after the last`);
  const batch = readJSON(join(instanceRoot, BATCH_FILE));
  if (batch?.args?.nextLifecycleNumber === n) return refused(`The open batch ${plain(String(batch.runId))} holds the entries from [${NNN(n)}] until reconcile-run.mjs writes them: open this entry after that step`);
  const entry = [`## [${NNN(n)}] ${name} (${role}) - ${stamp(now)}`, `- Ticket: ${ticket}`, `- Spawned by: ${spawnedBy}`, `- Brief: ${brief}`, `- Method: ${method}`,
    ...(review === undefined ? [] : [`- Review: ${review}`]), `- Model: ${model}`, `- Reasoning: ${reasoning}`, `- Estimated tokens: ${count(estimate)}`,
    `- Sub-decision count: ${count(subDecisions)}`, '- Status: spawned'];
  if (lifecycleCounters(instanceRoot, entry.join('\n')).length) return refused(COUNTER_TEXT);
  write(instanceRoot, withCounter(`${text.replace(/\n*$/, '\n\n')}${entry.join('\n')}\n`, n + 1));
  return { entry: NNN(n), header: entry[0], next: NNN(n + 1) };
}

// Fills the close fields of entry `entry`, still open, in its own block; the variance is from its estimate.
export function closeEntry({ instanceRoot, entry, status, tokens, outcome, progress, handoffs = [], pmOverhead, notes, now = new Date() }) {
  if (!CLOSE_STATUSES.includes(status)) return refused(`--status is ${CLOSE_STATUSES.join(', ')}; not ${plain(String(status))}`);
  if (!PROGRESS.includes(progress)) return refused(`--progress is ${PROGRESS.join(' or ')}; not ${plain(String(progress))}`);
  if (count(entry) === null || count(tokens) === null || (pmOverhead !== undefined && count(pmOverhead) === null)) return refused('--entry, --tokens and --pm-overhead are whole numbers');
  const bad = unfit({ outcome, notes, ...Object.fromEntries(handoffs.map((handoff, i) => [`handoff ${i + 1}`, handoff])) });
  if (bad) return refused(`${bad} must be one line of at most 200 characters, without control characters`);
  const text = readLifecycle(instanceRoot), n = count(entry);
  if (text === null) return refused(`${LIFECYCLE} cannot be read`);
  const lines = text.split('\n'), found = entriesOf(lines, n);
  if (found.length !== 1) return refused(found.length ? `${LIFECYCLE} has ${found.length} entries [${NNN(n)}]: one header per entry, repair the ledger by hand` : `${LIFECYCLE} has no entry [${NNN(n)}]`);
  const block = found[0], was = fieldOf(lines, block, 'Status')?.split(/\s/)[0], estimate = count(fieldOf(lines, block, 'Estimated tokens'));
  if (!OPEN_STATUSES.includes(was)) return refused(`Entry [${NNN(n)}] is ${was === undefined ? 'without a Status line' : `already closed (Status: ${plain(was)})`}: nothing was written`);
  const filled = CLOSE_FIELDS.filter(name => fieldOf(lines, block, name) !== undefined);
  if (filled.length) return refused(`Entry [${NNN(n)}] already has ${filled.join(', ')}: close it by hand`);
  if (!estimate) return refused(`Entry [${NNN(n)}] has no Estimated tokens above zero to compute the variance from`);
  const change = Math.round((count(tokens) - estimate) * 100 / estimate), variance = `${change < 0 ? '' : '+'}${change}%`;
  const close = [`- Completed: ${stamp(now)}`, `- Tokens: ${count(tokens)}`, `- Variance: ${variance}`, ...(pmOverhead === undefined ? [] : [`- PM overhead: ~${count(pmOverhead)} tok (est)`]),
    `- Outcome: ${outcome}`, `- Progress: ${progress}`, ...(handoffs.length ? ['- Handoffs:', ...handoffs.map(handoff => `    - ${handoff}`)] : ['- Handoffs: none']), ...(notes === undefined ? [] : [`- Notes: ${notes}`])];
  if (lifecycleCounters(instanceRoot, close.join('\n')).length) return refused(COUNTER_TEXT);
  const body = lines.slice(block.start, block.end + 1).map(line => line.startsWith('- Status:') ? `- Status: ${status}` : line);
  write(instanceRoot, [...lines.slice(0, block.start), ...body, ...close, ...lines.slice(block.end + 1)].join('\n'));
  return { entry: NNN(n), status, tokens: count(tokens), estimate, variance };
}
