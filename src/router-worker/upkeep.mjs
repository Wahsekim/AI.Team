import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { ARCHIVE } from './batch-files.mjs';
import { intact } from './batch-record.mjs';
import { hardeningInterval, archivedCommits, placeholderDefault, scanDue } from './review-periodic.mjs';
import { nextLifecycleNumber } from './lifecycle-counter.mjs';
import { undecidedConcernStep } from './amber-concerns.mjs';
import { undecidedStep } from './scan-decisions.mjs';

// The coaching and hardening loop of agents/pm.md steps 14 and 15, in a standing Router/Worker team. Lifecycle numbers
// tie the PM's memory counters to the batches: a batch opened after an entry has a first lifecycle number above it.
// COUNT_TRIGGER is what an earlier kit recorded on a count of lifecycle entries; a count calls no Coach now.
const COUNT_TRIGGER = 'LIFECYCLE_ENTRIES', COACH_STEP = 'Dispatch the Coach once', STALE_AFTER = 2, MEMORY = 'memory/pm.md', PROJECT = 'profiles/project.md', LIFECYCLE = 'agents/lifecycle.md', LIFECYCLE_ARCHIVE = 'agents/archive';
const SETTLED = ['batch-settled', 'batch-not-metered'];
// The Coach's wrapper may have no shell, so the PM runs the scripts and hands over their output (agents/coach.md, Lessons Regime).
const STATS = 'the output of `bash kit/scripts/lessons-stats.sh .`, of `node kit/scripts/kit-signals.mjs --instance .` and of `node kit/scripts/finding.mjs list --unadopted --instance .` in its brief';
export const COUNTERS = { last_coaching_lifecycle_entry: "the Coach's last dispatch", last_hardening_reset_entry: 'the last completed hardening recon' };
const readText = path => { try { return readFileSync(path, 'utf8'); } catch { return null; } };
const readJSON = path => { try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return null; } };
const NNN = n => String(n).padStart(3, '0');
const entryOf = n => n ? `[${NNN(n)}]` : 'none';

// A counter of memory/pm.md that names a lifecycle entry, bare or in quotes: `{ n }` (0 for none), `{ unreadable, line }` for a
// value that names neither, null when the line is missing.
export function counterOf(instance, name) {
  const lines = (readText(join(instance, MEMORY)) ?? '').split('\n'), at = lines.findIndex(line => line.startsWith(`${name}:`));
  if (at < 0) return null;
  const raw = lines[at].slice(name.length + 1).trim(), value = /^(["'`]?)\[?([0-9]+|none)\]?\1(?=\s|$)/.exec(raw)?.[2];
  return value === undefined ? { unreadable: raw.replace(/[ \t]#.*$/, '').slice(0, 60), line: at + 1 } : { n: value === 'none' ? 0 : Number(value) };
}
// The numbers of the `## [NNN]` entries in the lifecycle log and its rotated archives.
export function entryNumbers(instance) {
  let archives; try { archives = readdirSync(join(instance, LIFECYCLE_ARCHIVE)).filter(name => /^lifecycle-.*\.md$/.test(name)).map(name => join(LIFECYCLE_ARCHIVE, name)); } catch { archives = []; }
  return new Set([LIFECYCLE, ...archives].flatMap(path => [...(readText(join(instance, path)) ?? '').matchAll(/^## \[(\d+)\]/gm)].map(found => Number(found[1]))));
}
// A memory counter is the PM's to write. One at or above the log's counter, or naming no entry, would hide a due coaching or
// recon forever, so the kit ignores it and counts from the start of the log; `problem` says so and how to fix it.
function checkedCounter(instance, name, next) {
  const found = counterOf(instance, name);
  if (found?.unreadable !== undefined) return { n: 0, ignored: `${name} ${JSON.stringify(found.unreadable)}`,
    problem: `${name} in ${MEMORY} line ${found.line} reads ${JSON.stringify(found.unreadable)}, which names no lifecycle entry, so the kit ignored it and counted from the start of the log: write the entry as [064] (bare or in quotes), or none` };
  const n = found?.n;
  if (!n) return { n: 0, problem: null };
  const why = next !== null && n >= next ? `at or above the lifecycle counter (Next NNN to assign: ${NNN(next)})` : entryNumbers(instance).has(n) ? null : `naming no entry in ${LIFECYCLE} or ${LIFECYCLE_ARCHIVE}/lifecycle-*.md`;
  return why ? { n: 0, ignored: `${name} ${entryOf(n)}`, problem: `${name} is ${entryOf(n)} in ${MEMORY}, ${why}, so the kit ignored it and counted from the start of the log: set it to the lifecycle entry of ${COUNTERS[name]}, or to none` } : { n, problem: null };
}
// coaching_triggers_queued in memory/pm.md: triggers the PM queued by hand (agents/pm.md step 14), pending until the Coach runs.
function queuedByPm(instance) {
  const found = /^coaching_triggers_queued:[ \t]*(.*)((?:\n[ \t]+-.*)*)/m.exec(readText(join(instance, MEMORY)) ?? '');
  const value = found ? `${found[1].replace(/[ \t]#.*$/, '')}${found[2]}`.replace(/\s+/g, ' ').trim() : '';
  return /^(0|none|\[\]|""|''|)$/.test(value) ? null : { code: 'PM_QUEUED', detail: `coaching_triggers_queued in ${MEMORY}: ${value.slice(0, 200)}` };
}
// WF-18's status line in profiles/project.md, which governs the hardening counter; an unfilled placeholder stands for its default.
export function hardeningWorkflow(instance) {
  const line = /^[ \t]*WF-18:[ \t]*(.*)$/m.exec(readText(join(instance, PROJECT)) ?? '')?.[1] ?? '';
  const raw = (/^(["'])(.*?)\1/.exec(line)?.[2] ?? line.replace(/[ \t]#.*$/, '')).trim();
  return (placeholderDefault(raw) ?? raw).trim() || 'not recorded';
}
const enabled = status => /^enabled\b/.test(status);

// The archived batches, oldest first, with their sealed settlement and the commits the kit made.
function archived(instance) {
  let ids; try { ids = readdirSync(join(instance, ARCHIVE)).filter(id => !id.startsWith('.')); } catch { ids = []; }
  return ids.map(id => ({ id, batch: readJSON(join(instance, ARCHIVE, id, 'batch.json')), settlement: readJSON(join(instance, ARCHIVE, id, 'settlement.json')) }))
    .filter(entry => intact(entry.batch, 'batch-open') && entry.batch.runId === entry.id)
    .sort((a, b) => a.batch.openedAt.localeCompare(b.batch.openedAt))
    .map(entry => ({ ...entry, settled: SETTLED.some(stage => intact(entry.settlement, stage)) && entry.settlement.runId === entry.id,
      first: entry.batch.args?.nextLifecycleNumber, commits: archivedCommits(instance, entry.id)?.commits.length ?? 0 }));
}
// A batch whose first lifecycle number is unknown counts as after the entry: the count errs toward a review.
const after = (entry, n) => !Number.isSafeInteger(entry.first) || entry.first > n;
const triggersOf = entry => (entry.settled ? entry.settlement.upkeep?.coaching?.triggers ?? [] : []).filter(item => item.code !== COUNT_TRIGGER);
// The hardening count of this mode: one per ticket a batch committed, since the last hardening reset.
const committedSince = (batches, n) => batches.filter(entry => after(entry, n)).reduce((total, entry) => total + entry.commits, 0);

// ADR 0011, amendment of 2026-12-15: a due deepening scan holds no batch, so settle names it as a step.
function scanStep(instance) {
  let found; try { found = scanDue(instance); } catch (error) { return `The deepening scan's count could not be derived (${error.message}); the next settle counts again`; }
  return found.due ? `A deepening scan is due: ${found.pending} committed ticket(s) since the last, every ${found.interval}. Run: rw-batch.mjs scan-brief --instance <instance-root>, dispatch the Architect wrapper with the prompt it prints, unchanged, then: rw-batch.mjs scan --transcript <agent-*.jsonl> --instance <instance-root> (or scan --no-answer "<reason>" --instance <instance-root>)` : null;
}

// What `settle` records and prints: the coaching triggers this batch fired, those of earlier batches no coaching drained,
// and the hardening count. `triggers` are the batch's own: [{ code, detail }].
export function upkeepOf({ instance, runId, triggers }) {
  const batches = archived(instance), next = nextLifecycleNumber(instance);
  const coach = checkedCounter(instance, 'last_coaching_lifecycle_entry', next), reset = checkedCounter(instance, 'last_hardening_reset_entry', next);
  const byPm = queuedByPm(instance), own = [...triggers, ...(byPm ? [byPm] : [])];
  const queued = batches.filter(entry => entry.id !== runId && after(entry, coach.n)).map(entry => ({ runId: entry.id, triggers: triggersOf(entry) })).filter(entry => entry.triggers.length);
  const workflow = hardeningWorkflow(instance), sinceReset = committedSince(batches, reset.n), interval = hardeningInterval(instance).value;
  const coaching = { due: own.length + queued.length > 0, lastCoaching: entryOf(coach.n), triggers: own, queued };
  const hardening = { workflow, lastReset: entryOf(reset.n), committedTicketsSinceReset: sinceReset, interval, due: enabled(workflow) && sinceReset >= interval };
  const ignored = [coach, reset].filter(counter => counter.problem);
  const todo = [...ignored.map(counter => counter.problem),
    coaching.due ? `${COACH_STEP} with every trigger listed${queued.length ? ', the queued ones included,' : ''} and ${STATS}; then set last_coaching_lifecycle_entry in memory/pm.md to the Coach's lifecycle entry${byPm ? ' and coaching_triggers_queued to 0' : ''}` : null,
    enabled(workflow) ? `Set feature_cycles_since_hardening in memory/pm.md to ${sinceReset}` : null,
    hardening.due ? `Dispatch the Auditor's light recon (charter, Hardening Wave); once it completes, set last_hardening_reset_entry in memory/pm.md to its lifecycle entry and feature_cycles_since_hardening to 0` : null,
    scanStep(instance), undecidedStep(instance), undecidedConcernStep(instance),
    !enabled(workflow) && sinceReset ? `WF-18 is "${workflow}" in profiles/project.md while batches committed ${sinceReset} ticket(s), so no hardening counter runs: ask the owner to set it to enabled, or to disabled with a reason` : null].filter(Boolean);
  return { coaching, hardening, ...(ignored.length ? { ignored: ignored.map(counter => counter.ignored) } : {}), next: todo };
}

// The steps of a kept settlement that still stand: its Coach step does not when only a count of an earlier kit called for it.
export function stepsStanding(upkeep) {
  const { triggers = [], queued = [] } = upkeep?.coaching ?? {}, fired = [...triggers, ...queued.flatMap(entry => entry.triggers)];
  const onCount = fired.length > 0 && fired.every(item => item.code === COUNT_TRIGGER);
  return [upkeep?.next ?? []].flat().filter(text => !(onCount && text.startsWith(COACH_STEP)));
}

// The validator's warnings for a deployed team: a memory counter the kit ignores, a coaching trigger left undrained across
// batches, and a deferred hardening workflow while batches commit code.
export function upkeepWarnings(instance) {
  const batches = archived(instance), settled = batches.filter(entry => entry.settled), next = nextLifecycleNumber(instance);
  const coach = checkedCounter(instance, 'last_coaching_lifecycle_entry', next), reset = checkedCounter(instance, 'last_hardening_reset_entry', next);
  const warnings = [coach, reset].filter(counter => counter.problem).map(counter => counter.problem);
  const first = settled.findIndex(entry => after(entry, coach.n) && triggersOf(entry).length), later = settled.length - 1 - first;
  if (first >= 0 && later >= STALE_AFTER) warnings.push(`batch ${settled[first].id} settled with coaching due (${triggersOf(settled[first]).map(item => item.code).join(', ')}) and ${later} batch(es) settled after it with no coaching recorded since (last_coaching_lifecycle_entry: ${entryOf(coach.n)}): dispatch the Coach once with the triggers the next settle lists and ${STATS}, then set last_coaching_lifecycle_entry in memory/pm.md to the Coach's lifecycle entry`);
  const workflow = hardeningWorkflow(instance), committed = committedSince(batches, 0);
  if (/^deferred\b/.test(workflow) && committed) warnings.push(`WF-18 is "${workflow}" in profiles/project.md while batches committed ${committed} ticket(s), so the hardening counter does not run: have the owner set it to enabled, or to disabled with a reason`);
  return warnings;
}
