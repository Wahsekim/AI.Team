import { readFileSync, writeFileSync, renameSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { LIFECYCLE, readLifecycle, lifecycleCounters, namesCounter, withCounter } from './lifecycle-counter.mjs';
import { BATCH_FILE, oneLine, plain, given } from './batch-files.mjs';
import { updateLocked } from '../record-file.mjs';
import { FINDINGS_FILE, readFindings, adoptFinding } from '../findings/record.mjs';
import { readArchive } from './measures.mjs';
import { historyOf } from './signals.mjs';
import { linkedEntries } from './review-entries.mjs';
import { externalAnswerOf } from './external-answer.mjs';
import { USAGE_COUNTS } from './external-call-shapes.mjs';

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

// reconcile-run.mjs holds this lock too, and names its process in the same way: every writer of the ledger reads and rewrites it whole.
const LOCK = '.reconcile-lock', LOCK_POLL_MS = 20;
const gone = pid => { try { process.kill(pid, 0); return false; } catch (error) { return error.code === 'ESRCH'; } };
export function underLedger(instance, change, { waitMs = 0 } = {}) {
  const lock = join(instance, LOCK), owner = join(lock, 'owner.json'), giveUp = Date.now() + waitMs;
  for (;;) {
    try { mkdirSync(lock); break; } catch (error) {
      if (error.code !== 'EEXIST') return refused(`${lock} could not be made (${error.code}). Nothing was written`);
      const pid = readJSON(owner)?.pid;
      if (Number.isInteger(pid) && gone(pid)) { rmSync(lock, { recursive: true, force: true }); continue; }
      if (Date.now() >= giveUp) return refused(`${lock} exists: a reconcile or another entry command is writing the ledger; run this after it ends. When none is running, remove that folder. Nothing was written`);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, LOCK_POLL_MS);
    }
  }
  try { writeFileSync(owner, JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() })); return change(); }
  finally { rmSync(lock, { recursive: true, force: true }); }
}

// The ledger and the number its counter gives to the next entry, or why none can be appended.
function placeIn(instanceRoot) {
  const text = readLifecycle(instanceRoot);
  if (text === null) return refused(`${LIFECYCLE} cannot be read`);
  const counters = lifecycleCounters(instanceRoot, text);
  if (counters.length !== 1) return refused(`${LIFECYCLE} has ${counters.length} "Next NNN to assign" lines: leave one, with the number of the next entry`);
  const n = counters[0];
  if (entriesOf(text.split('\n'), n).length) return refused(`${LIFECYCLE} already has an entry [${NNN(n)}], the number its counter gives: set the counter to the entry after the last`);
  const batch = readJSON(join(instanceRoot, BATCH_FILE));
  if (batch?.args?.nextLifecycleNumber === n) return refused(`The open batch ${plain(String(batch.runId))} holds the entries from [${NNN(n)}] until reconcile-run.mjs writes them: open this entry after that step`);
  return { text, n };
}
const append = (instance, { text, n }, entry) => write(instance, withCounter(`${text.replace(/\n*$/, '\n\n')}${entry.join('\n')}\n`, n + 1));
const fill = (instance, lines, block, status, close) => write(instance, [...lines.slice(0, block.start),
  ...lines.slice(block.start, block.end + 1).map(line => line.startsWith('- Status:') ? `- Status: ${status}` : line), ...close, ...lines.slice(block.end + 1)].join('\n'));

export const externalCommand = review => `node kit/scripts/lifecycle-entry.mjs external --instance <instance-root> --review "${review}"`;
// Records that cannot be read do not keep the PM from an entry by hand.
const answeredExternally = (instance, review) => { try { return externalAnswerOf(instance, review) !== null; } catch { return false; } };
const kitWrites = review => refused(`The external reviewer answered ${plain(review)}: the kit writes its entry, from the records of the call, or closes the one that is open, with: ${externalCommand(review)}. Nothing was written`);

// Appends the entry the counter numbers, with Status spawned, and advances the counter.
export function openEntry({ instanceRoot, role, name, brief, method, estimate, subDecisions, ticket = 'none', review, model = 'per agents/roster.md', reasoning = 'per agents/roster.md', spawnedBy = 'PM', now = new Date() }) {
  const bad = unfit({ role, name, brief, method, ticket, review, model, reasoning, spawnedBy });
  if (bad) return refused(bad);
  if (!count(estimate)) return refused(`--estimate is a whole number above zero, not ${plain(estimate)}: close computes the variance from it. For a reviewer call of a batch give the reviewer's estimate under reviewEstimate in ${BATCH_FILE}; for a call with none there, your own estimate. Nothing was written`);
  if (count(subDecisions) === null) return refused('--sub-decisions is a whole number');
  if (!METHOD.test(method)) return refused('--method is a method id or none, a reason may follow in parentheses (validate-team lifecycle-method: "- Method: <id> | none")');
  if (answeredExternally(instanceRoot, review)) return kitWrites(review);
  const place = placeIn(instanceRoot), { n } = place;
  if (place.errors) return place;
  const entry = [`## [${NNN(n)}] ${name} (${role}) - ${stamp(now)}`, `- Ticket: ${ticket}`, `- Spawned by: ${spawnedBy}`, `- Brief: ${brief}`, `- Method: ${method}`,
    ...(review === undefined ? [] : [`- Review: ${review}`]), `- Model: ${model}`, `- Reasoning: ${reasoning}`, `- Estimated tokens: ${count(estimate)}`,
    `- Sub-decision count: ${count(subDecisions)}`, '- Status: spawned'];
  if (namesCounter(entry.join('\n'))) return refused(COUNTER_TEXT);
  append(instanceRoot, place, entry);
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
  const review = fieldOf(lines, block, 'Review')?.replace(/\s+#.*$/, '');
  if (answeredExternally(instanceRoot, review)) return kitWrites(review);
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
  fill(instanceRoot, lines, block, status, closeWith(ids));
  return { entry: NNN(n), status, tokens: count(tokens), estimate, variance, ...(coach ? { adoptions: ids } : {}) };
}

// "none" keeps the call out of the variance scan (agents/pm.md step 10): its usage is in the provider's unit (ADR 0012, decision 23).
const NOT_KIT_TOKENS = 'none (external call)';
const isOpen = text => OPEN_STATUSES.includes(/^- Status: (\w+)/m.exec(text)?.[1]);
function externalOutcome({ outcome, tickets, refusals }) {
  if (outcome !== 'accepted') return `external report refused (${[...new Set(refusals.map(item => item.code))].join(', ')})`;
  const passed = tickets.filter(item => item.verdict === 'passed').length;
  return `external first answer accepted: ${passed} passed, ${tickets.length - passed} rejected`;
}
// The entry of a call the external reviewer answered, from the kit's records of it: closed when the PM opened one, left as it is
// when it is closed, else appended opened and closed in one write, so that no stop leaves half of it.
export function writeExternalEntry({ instanceRoot, review }) {
  let answer; try { answer = externalAnswerOf(instanceRoot, review); } catch (error) { return refused(`The records of ${plain(review)} cannot be read: ${plain(error?.message ?? error)}. Nothing was written`); }
  if (!answer) return refused(`There is no external answer on record for ${plain(review)}: --review is "<run id> <reviewer> attempt <n>", as its pm-decisions.md line names it. The entry of an internal reviewer's call is opened with open. Nothing was written`);
  const { verdict, usage, startedAt } = answer, { runId, reviewer, attempt } = verdict, call = `${runId} ${reviewer} attempt ${attempt}`;
  const linked = linkedEntries(instanceRoot).filter(entry => entry.id === runId && entry.reviewer === reviewer && entry.attempt === attempt), known = linked.find(entry => !isOpen(entry.text)) ?? linked[0];
  if (known && !isOpen(known.text)) return { entry: /^\d+/.exec(known.text)[0], review: call, state: 'already closed' };
  const status = verdict.outcome === 'accepted' ? 'completed' : 'failed';
  const close = [`- Completed: ${stamp(new Date(verdict.judgedAt))}`, `- Tokens: ${NOT_KIT_TOKENS}`, `- Variance: ${NOT_KIT_TOKENS}`, `- Outcome: ${externalOutcome(verdict)}`, `- Progress: ${status === 'completed' ? 'yes' : 'no'}`,
    '- Handoffs: none', `- Notes: first call in ${usage.unit}: ${USAGE_COUNTS.map(name => `${name} ${usage[name]}`).join(', ')}`];
  if (known) {
    const lines = (readLifecycle(instanceRoot) ?? '').split('\n'), number = /^\d+/.exec(known.text)[0], found = entriesOf(lines, Number(number));
    const filled = found.length === 1 ? CLOSE_FIELDS.filter(name => fieldOf(lines, found[0], name) !== undefined) : [];
    if (found.length !== 1 || filled.length) return refused(`Entry [${number}] of ${call} is open and ${filled.length ? `already has ${filled.join(', ')}` : `is not there once in ${LIFECYCLE}`}: repair it by hand. Nothing was written`);
    fill(instanceRoot, lines, found[0], status, close);
    return { entry: number, review: call, state: 'closed' };
  }
  const place = placeIn(instanceRoot);
  if (place.errors) return place;
  append(instanceRoot, place, [`## [${NNN(place.n)}] External reviewer (${reviewer}) - ${stamp(new Date(startedAt))}`, '- Ticket: none', '- Spawned by: rw-batch.mjs review-brief', `- Brief: batch review, brief ${verdict.briefAttempt}`,
    '- Method: none', `- Review: ${call}`, '- Model: codex', `- Reasoning: ${NOT_KIT_TOKENS}`, `- Estimated tokens: ${NOT_KIT_TOKENS}`, '- Sub-decision count: 0', `- Status: ${status}`, ...close]);
  return { entry: NNN(place.n), review: call, state: 'written' };
}
