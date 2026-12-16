import { basisOf, seriesOf } from './signals.mjs';
import { kitOf } from './measures.mjs';

// The effect of an adoption (docs/kit-signals.md, "Effect of an adoption"): whether the signal it targeted recovered, judged on
// the adoptions each batch sealed as it opened, never on findings.json now. Recovery is reported; no cause is claimed.

const isText = value => typeof value === 'string' && value !== '';
const wellFormed = adoptions => adoptions !== null && typeof adoptions === 'object' && Object.keys(adoptions).join() === 'items' && Array.isArray(adoptions.items)
  && adoptions.items.every(item => item !== null && typeof item === 'object' && ['id', 'finding', 'signal'].every(key => isText(item[key])))
  && new Set(adoptions.items.map(item => item.id)).size === adoptions.items.length;
// A run's adoption reading as its batch sealed it: `{ items }`, `{ items: [] }` from a kit that sealed none, or `{ problem }`.
function adoptionsOf(run) {
  const sealed = run.batch.readings?.adoptions;
  if (sealed === undefined) return { items: [] };
  if (typeof sealed?.problem === 'string' && Object.keys(sealed).length === 1) return { problem: `the adoption reading of ${run.runId} has a problem: ${sealed.problem}` };
  return wellFormed(sealed) ? { items: sealed.items } : { problem: `the adoption reading of ${run.runId} is malformed` };
}

// The status of one signal after one step of the series, with the reason when it is unknown. As a baseline, a signal the fold
// holds open is open even when its reading there is unknown.
function statusAt(step, signal, { heldOpen = false } = {}) {
  if (heldOpen && Object.hasOwn(step.open, signal)) return { status: 'open' };
  if (!step.rows.includes(signal)) return { status: 'unknown', reason: `the kit computes no signal ${signal}` };
  const found = step.signals.find(entry => entry.id === signal);
  if (found?.state === 'unknown') return { status: 'unknown', reason: found.reason };
  return { status: Object.hasOwn(step.open, signal) ? 'open' : 'quiet' };
}

function verdictOf({ before, now, basis }) {
  if (now.status === 'unknown') return { verdict: 'unknown', reason: now.reason };
  if (!before) return { verdict: 'unknown', reason: 'no run before the adoption' };
  if (before.status === 'unknown') return { verdict: 'unknown', reason: `the signal could not be read at the run before the adoption: ${before.reason}` };
  if (before.status !== 'open') return { verdict: 'unknown', reason: 'the signal was not open before the adoption' };
  if (basis.fresh < basis.size) return { verdict: 'pending', reason: `${basis.fresh} of ${basis.size} measurements of the signal are from after the adoption` };
  return { verdict: now.status === 'open' ? 'not-recovered' : 'recovered' };
}

function effectOf(item, history, series) {
  const from = history.findIndex(run => (adoptionsOf(run).items ?? []).some(entry => entry.id === item.id));
  const now = statusAt(series.at(-1), item.signal), before = from > 0 ? statusAt(series[from - 1], item.signal, { heldOpen: true }) : null;
  const basis = basisOf(history, item.signal, from), { verdict, reason } = verdictOf({ before, now, basis });
  return { adoption: item.id, finding: item.finding, signal: item.signal, since: history[from].runId, fresh: basis?.fresh ?? null, size: basis?.size ?? null,
    before: before?.status ?? null, now: now.status, verdict, ...(reason ? { reason } : {}) };
}

// The effects at the last run of a history, for each adoption its own reading lists: `{ effects }`, or `{ effects: null, problem }`.
export function effectsOf(history, series = seriesOf(history)) {
  if (!history.length) return { effects: [] };
  const { items, problem } = adoptionsOf(history.at(-1));
  return problem ? { effects: null, problem } : { effects: items.map(item => effectOf(item, history, series)) };
}

// The kit commits of every run before an effect's adoption, any of which may hold what its signal was judged against, and of the
// runs since it; the verdict does not read them. A run that names no kit is not known to be another kit.
export function kitChangeOf(effect, history) {
  const from = history.findIndex(run => run.runId === effect.since), commits = runs => [...new Set(runs.map(kitOf))];
  const kits = { before: commits(history.slice(0, from)), since: commits(history.slice(from)) }, all = [...kits.before, ...kits.since];
  return { kitChanged: new Set(all.filter(commit => commit !== null)).size > 1, kitUnrecorded: all.includes(null), kits };
}
