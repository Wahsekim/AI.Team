import { readFileSync, writeFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { LIFECYCLE, readLifecycle, lifecycleCounters, namesCounter, withCounter } from './lifecycle-counter.mjs';
import { BATCH_FILE, oneLine, plain, given } from './batch-files.mjs';
import { updateLocked } from '../record-file.mjs';
import { FINDINGS_FILE, readFindings, adoptFinding } from '../findings/record.mjs';
import { readArchive } from './measures.mjs';
import { historyOf } from './signals.mjs';

// An entry of agents/lifecycle.md as agents/lifecycle.template.md lays it out: its header, then its fields in this order,
// a field's sub-bullets indented under it. The header never changes; a close fills the entry's own fields (rule 2).
const FIELDS = ['Ticket', 'Spawned by', 'Brief', 'Method', 'Review', 'Model', 'Reasoning', 'Estimated tokens', 'Sub-decision count', 'Status', 'Completed',
  'Tokens', 'Lessons', 'Variance', 'PM overhead', 'Outcome', 'Progress', 'Handoffs', 'Adoptions', 'Retry-of', 'Diverged-from', 'Round-trip', 'Notes'];
const CLOSE_FIELDS = ['Completed', 'Tokens', 'Variance', 'PM overhead', 'Outcome', 'Progress', 'Handoffs', 'Adoptions'];
const OPEN_STATUSES = ['spawned', 'running'], CLOSE_STATUSES = ['completed', 'failed', 'aborted'], PROGRESS = ['yes', 'no'];
const FIELD = new RegExp(`^- (${FIELDS.join('|')}):(?: |$)`), HEADER = /^## \[(\d+)\] /;

const refused = reason => ({ errors: [{ code: 'LIFECYCLE_REFUSED', field: 'lifecycle', reason }] });
const NNN = n => String(n).padStart(3, '0');
const count = value => typeof value === 'string' && /^\d+$/.test(value) && Number.isSafeInteger(Number(value)) ? Number(value) : null;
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
// Why the first text value that is not one line is refused, or undefined.
const unfit = values => { const bad = Object.entries(values).find(([, value]) => value !== undefined && !oneLine(value));
  return bad && `${bad[0]} must be one line of at most 200 characters, without control characters${given(bad[1])}`; };
// The rule validate-team.sh lifecycle-method applies to the written line.
const METHOD = /^(none|[A-Za-z0-9][A-Za-z0-9._\/@-]*)[ \t]*(\(.*\))?[ \t]*(#.*)?$/;
const COUNTER_TEXT = `a value would be read as the "Next NNN to assign" counter line: reword it; nothing was written`;

// Appends the entry the counter numbers, with Status spawned, and advances the counter.
export function openEntry({ instanceRoot, role, name, brief, method, estimate, subDecisions, ticket = 'none', review, model = 'per agents/roster.md', reasoning = 'per agents/roster.md', spawnedBy = 'PM', now = new Date() }) {
  const bad = unfit({ role, name, brief, method, ticket, review, model, reasoning, spawnedBy });
  if (bad) return refused(bad);
  if (!count(estimate)) return refused(`--estimate is a whole number above zero, not ${plain(estimate)}: close computes the variance from it. For a reviewer call of a batch give the reviewer's estimate under reviewEstimate in ${BATCH_FILE}, also when the external reviewer answers it; for a call with none there, your own estimate. Nothing was written`);
  if (count(subDecisions) === null) return refused('--sub-decisions is a whole number');
  if (!METHOD.test(method)) return refused('--method is a method id or none, a reason may follow in parentheses (validate-team lifecycle-method: "- Method: <id> | none")');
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
  if (namesCounter(entry.join('\n'))) return refused(COUNTER_TEXT);
  write(instanceRoot, withCounter(`${text.replace(/\n*$/, '\n\n')}${entry.join('\n')}\n`, n + 1));
  return { entry: NNN(n), header: entry[0], next: NNN(n + 1) };
}

// docs/findings.md, "Adopted at the Coach's close": a Coach dispatch closes with what it adopted, or with none and why.
const COACH = 'coach';
const FORM = `--adoption '{"finding":"F-001","change":"<what changed, where>","signal":"<signal id>"}'`;
const FORMS = `${FORM} (once per adoption) or --no-adoption "<reason>"`;
const roleOf = header => /\(([^()]+)\) - \S+$/.exec(header)?.[1] ?? null;
const parsed = text => { try { return JSON.parse(text); } catch { return null; } };
const adoptionOf = text => { const value = parsed(text);
  return value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).sort().join() === 'change,finding,signal' && Object.values(value).every(field => typeof field === 'string') ? value : null; };
// The run of an adoption: the last batch settled when it was adopted, or null.
const lastSettled = instance => historyOf(readArchive(instance)).filter(run => run.settlement).at(-1)?.runId ?? null;
// One already recorded on the finding with the same change, signal and run is that adoption: a close given again adds nothing.
function adopt(instance, wanted, at) {
  const run = lastSettled(instance);
  return updateLocked({ path: join(instance, FINDINGS_FILE), load: () => readFindings(instance), caller: 'lifecycle-entry' }, before => wanted.reduce(({ record, said }, { finding, change, signal }) => {
    const same = record.items.find(item => item.id === finding)?.adoptions.find(entry => entry.change === change.trim() && entry.signal === signal && entry.run === run);
    if (same) return { record, said: [...said, same.id] };
    const next = adoptFinding(record, finding, { change, signal, run }, at);
    return { record: next.record, said: [...said, next.adoption.id] };
  }, { record: before, said: [] }));
}

// Fills the close fields of entry `entry`, still open, in its own block; the variance is from its estimate.
export function closeEntry({ instanceRoot, entry, status, tokens, outcome, progress, handoffs = [], pmOverhead, notes, adoptions = [], noAdoption, now = new Date() }) {
  if (!CLOSE_STATUSES.includes(status)) return refused(`--status is ${CLOSE_STATUSES.join(', ')}; not ${plain(String(status))}`);
  if (!PROGRESS.includes(progress)) return refused(`--progress is ${PROGRESS.join(' or ')}; not ${plain(String(progress))}`);
  if (count(entry) === null || count(tokens) === null || (pmOverhead !== undefined && count(pmOverhead) === null)) return refused('--entry, --tokens and --pm-overhead are whole numbers');
  const wanted = adoptions.map(adoptionOf), wrong = wanted.findIndex(value => value === null);
  if (wrong >= 0) return refused(`--adoption ${wrong + 1} is not ${FORM}: nothing was written`);
  const bad = unfit({ outcome, notes, noAdoption, ...Object.fromEntries(handoffs.map((handoff, i) => [`handoff ${i + 1}`, handoff])),
    ...Object.fromEntries(wanted.map((value, i) => [`the change of adoption ${i + 1}`, value.change.trim()])) });
  if (bad) return refused(bad);
  const text = readLifecycle(instanceRoot), n = count(entry);
  if (text === null) return refused(`${LIFECYCLE} cannot be read`);
  const lines = text.split('\n'), found = entriesOf(lines, n);
  if (found.length !== 1) return refused(found.length ? `${LIFECYCLE} has ${found.length} entries [${NNN(n)}]: one header per entry, repair the ledger by hand` : `${LIFECYCLE} has no entry [${NNN(n)}]`);
  const block = found[0], was = fieldOf(lines, block, 'Status')?.split(/\s/)[0], estimate = count(fieldOf(lines, block, 'Estimated tokens'));
  if (!OPEN_STATUSES.includes(was)) return refused(`Entry [${NNN(n)}] is ${was === undefined ? 'without a Status line' : `already closed (Status: ${plain(was)})`}: nothing was written`);
  const filled = CLOSE_FIELDS.filter(name => fieldOf(lines, block, name) !== undefined);
  if (filled.length) return refused(`Entry [${NNN(n)}] already has ${filled.join(', ')}: close it by hand`);
  if (!estimate) return refused(`Entry [${NNN(n)}] has no Estimated tokens above zero to compute the variance from`);
  const coach = roleOf(lines[block.start])?.toLowerCase() === COACH, given = wanted.length > 0 || noAdoption !== undefined;
  if (!coach && given) return refused(`--adoption and --no-adoption close only a Coach dispatch; entry [${NNN(n)}] is not one: nothing was written`);
  if (coach && wanted.length && noAdoption !== undefined) return refused(`A Coach close takes either ${FORMS}, not both: nothing was written`);
  if (coach && !given) return refused(`Entry [${NNN(n)}] is a Coach dispatch: its close names what was adopted, ${FORMS}; nothing was written`);
  const change = Math.round((count(tokens) - estimate) * 100 / estimate), variance = `${change < 0 ? '' : '+'}${change}%`;
  const closeWith = ids => [`- Completed: ${stamp(now)}`, `- Tokens: ${count(tokens)}`, `- Variance: ${variance}`, ...(pmOverhead === undefined ? [] : [`- PM overhead: ~${count(pmOverhead)} tok (est)`]),
    `- Outcome: ${outcome}`, `- Progress: ${progress}`, ...(handoffs.length ? ['- Handoffs:', ...handoffs.map(handoff => `    - ${handoff}`)] : ['- Handoffs: none']),
    ...(noAdoption !== undefined ? [`- Adoptions: none, ${noAdoption}`] : wanted.length ? ['- Adoptions:', ...wanted.map((value, i) => `    - ${ids[i]} on ${value.finding}: ${value.change.trim()} (signal ${value.signal})`)] : []),
    ...(notes === undefined ? [] : [`- Notes: ${notes}`])];
  if (namesCounter(closeWith(wanted.map(() => 'A-000')).join('\n'))) return refused(COUNTER_TEXT);
  let ids = [];
  try { if (wanted.length) ids = adopt(instanceRoot, wanted, now.toISOString()); } catch (error) { return refused(`${FINDINGS_FILE}: ${plain(error?.message ?? error)}; nothing was written`); }
  const close = closeWith(ids);
  const body = lines.slice(block.start, block.end + 1).map(line => line.startsWith('- Status:') ? `- Status: ${status}` : line);
  write(instanceRoot, [...lines.slice(0, block.start), ...body, ...close, ...lines.slice(block.end + 1)].join('\n'));
  return { entry: NNN(n), status, tokens: count(tokens), estimate, variance, ...(coach ? { adoptions: ids } : {}) };
}
