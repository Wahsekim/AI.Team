import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { ARCHIVE } from './batch.mjs';
import { intact } from './batch-close.mjs';
import { hardeningInterval, archivedCommits } from './review-periodic.mjs';
import { nextLifecycleNumber } from './smoke-plan.mjs';

// The coaching and hardening loop of agents/pm.md steps 14 and 15, in a standing Router/Worker team. Lifecycle numbers
// tie the PM's memory counters to the batches: a batch opened after an entry has a first lifecycle number above it.
const COACH_EVERY = 10, STALE_AFTER = 2, MEMORY = 'memory/pm.md', PROJECT = 'profiles/project.md';
const readText = path => { try { return readFileSync(path, 'utf8'); } catch { return null; } };
const readJSON = path => { try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return null; } };
const entryOf = n => n ? `[${String(n).padStart(3, '0')}]` : 'none';

// A counter of memory/pm.md that names a lifecycle entry: its number, 0 for none, null when the line is missing.
export function counterOf(instance, name) {
  const value = new RegExp(`^${name}:[ \\t]*\\[?([0-9]+|none)\\]?`, 'm').exec(readText(join(instance, MEMORY)) ?? '')?.[1];
  return value === undefined ? null : value === 'none' ? 0 : Number(value);
}
// WF-18's status line in profiles/project.md, which governs the hardening counter.
export const hardeningWorkflow = instance => /^[ \t]*WF-18:[ \t]*"?([^"\n#]*)/m.exec(readText(join(instance, PROJECT)) ?? '')?.[1]?.trim() || 'not recorded';
const enabled = status => /^enabled\b/.test(status);

// The archived batches, oldest first, with their sealed settlement and the commits the kit made.
function archived(instance) {
  let ids; try { ids = readdirSync(join(instance, ARCHIVE)).filter(id => !id.startsWith('.')); } catch { ids = []; }
  return ids.map(id => ({ id, batch: readJSON(join(instance, ARCHIVE, id, 'batch.json')), settlement: readJSON(join(instance, ARCHIVE, id, 'settlement.json')) }))
    .filter(entry => intact(entry.batch, 'batch-open') && entry.batch.runId === entry.id)
    .sort((a, b) => a.batch.openedAt.localeCompare(b.batch.openedAt))
    .map(entry => ({ ...entry, first: entry.batch.args?.nextLifecycleNumber, commits: archivedCommits(instance, entry.id)?.commits.length ?? 0 }));
}
// A batch whose first lifecycle number is unknown counts as after the entry: the count errs toward a review.
const after = (entry, n) => !Number.isSafeInteger(entry.first) || entry.first > n;
const triggersOf = entry => intact(entry.settlement, 'batch-settled') && entry.settlement.runId === entry.id ? entry.settlement.upkeep?.coaching?.triggers ?? [] : [];
// The hardening count of this mode: one per ticket a batch committed, since the last hardening reset.
const committedSince = (batches, n) => batches.filter(entry => after(entry, n)).reduce((total, entry) => total + entry.commits, 0);

// What `settle` records and prints: the coaching triggers this batch fired, those of earlier batches no coaching drained,
// and the hardening count. `triggers` are the batch's own: [{ code, detail }].
export function upkeepOf({ instance, runId, triggers }) {
  const batches = archived(instance), lastCoaching = counterOf(instance, 'last_coaching_lifecycle_entry'), next = nextLifecycleNumber(instance);
  const entriesSince = next === null ? null : Math.max(0, next - 1 - (lastCoaching ?? 0));
  const own = [...triggers, ...(entriesSince >= COACH_EVERY ? [{ code: 'LIFECYCLE_ENTRIES', detail: `${entriesSince} lifecycle entries since the last coaching (${entryOf(lastCoaching)})` }] : [])];
  const queued = batches.filter(entry => entry.id !== runId && after(entry, lastCoaching ?? 0)).map(entry => ({ runId: entry.id, triggers: triggersOf(entry) })).filter(entry => entry.triggers.length);
  const workflow = hardeningWorkflow(instance), lastReset = counterOf(instance, 'last_hardening_reset_entry'), sinceReset = committedSince(batches, lastReset ?? 0), interval = hardeningInterval(instance).value;
  const coaching = { due: own.length + queued.length > 0, lastCoaching: entryOf(lastCoaching), entriesSince, triggers: own, queued };
  const hardening = { workflow, lastReset: entryOf(lastReset), committedTicketsSinceReset: sinceReset, interval, due: enabled(workflow) && sinceReset >= interval };
  const todo = [
    coaching.due ? `Dispatch the Coach once with every trigger listed${queued.length ? ', the queued ones included' : ''}; then set last_coaching_lifecycle_entry in memory/pm.md to the Coach's lifecycle entry` : null,
    enabled(workflow) ? `Set feature_cycles_since_hardening in memory/pm.md to ${sinceReset}` : null,
    hardening.due ? `Dispatch the Auditor's light recon (charter, Hardening Wave); once it completes, set last_hardening_reset_entry in memory/pm.md to its lifecycle entry and feature_cycles_since_hardening to 0` : null,
    !enabled(workflow) && sinceReset ? `WF-18 is "${workflow}" in profiles/project.md while batches committed ${sinceReset} ticket(s), so no hardening counter runs: ask the owner to set it to enabled, or to disabled with a reason` : null].filter(Boolean);
  return { coaching, hardening, next: todo };
}

// The validator's warnings for a deployed team: a coaching trigger left undrained across batches, and a deferred hardening
// workflow while batches commit code.
export function upkeepWarnings(instance) {
  const batches = archived(instance), settled = batches.filter(entry => intact(entry.settlement, 'batch-settled')), lastCoaching = counterOf(instance, 'last_coaching_lifecycle_entry') ?? 0;
  const warnings = [], first = settled.findIndex(entry => after(entry, lastCoaching) && triggersOf(entry).length), later = settled.length - 1 - first;
  if (first >= 0 && later >= STALE_AFTER) warnings.push(`batch ${settled[first].id} settled with coaching due (${triggersOf(settled[first]).map(item => item.code).join(', ')}) and ${later} batch(es) settled after it with no coaching recorded since (last_coaching_lifecycle_entry: ${entryOf(lastCoaching)}): dispatch the Coach once with the triggers the next settle lists, then set last_coaching_lifecycle_entry in memory/pm.md to the Coach's lifecycle entry`);
  const workflow = hardeningWorkflow(instance), committed = committedSince(batches, 0);
  if (/^deferred\b/.test(workflow) && committed) warnings.push(`WF-18 is "${workflow}" in profiles/project.md while batches committed ${committed} ticket(s), so the hardening counter does not run: have the owner set it to enabled, or to disabled with a reason`);
  return warnings;
}
