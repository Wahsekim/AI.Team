import { join } from 'node:path';
import { AFTER_FILE, BATCH_FILE, readJSON, RETURN_FILE, SETTLE_FILE } from './batch-files.mjs';
import { readArchive } from './measures.mjs';
import { historyOf, newsOf, seriesOf } from './signals.mjs';
import { effectsOf } from './effects.mjs';

const stated = records => Object.fromEntries(Object.entries(records).map(([key, value]) => [key, value ? { state: 'read', value } : { state: 'missing' }]));

// The history as the records stand now. A settled batch still in the team's root is part of it: an old batch settled late is not the latest then.
export function historyNow(instance) {
  const archive = readArchive(instance), [batch, after, result, settlement] = [BATCH_FILE, AFTER_FILE, RETURN_FILE, SETTLE_FILE].map(file => readJSON(join(instance, file)));
  const waits = batch?.runId && settlement?.runId === batch.runId && !archive.some(run => run.runId === batch.runId);
  return historyOf([...archive, ...(waits ? [{ runId: batch.runId, records: stated({ batch, after, result, settlement }) }] : [])]);
}

// The signals and the effects of adoptions as of a batch being settled; apart from signals.mjs, which effects.mjs imports. Its records
// are those settle read, from the team's root or from its archive, and its settlement the one about to be written; the archive gives
// the rest of the history. A batch not in the history, a smoke or one not trusted, has no signals or effects of its own. `records` holds the batch, after, result and settlement records, null for one missing.
export function signalsAtSettle({ instance, runId, records }) {
  const archive = readArchive(instance), kept = archive.find(run => run.runId === runId)?.records ?? {};
  const history = historyOf([...archive.filter(run => run.runId !== runId), { runId, records: { ...kept, ...stated(records) } }]), at = history.findIndex(run => run.runId === runId);
  if (at < 0) return { signals: [], news: [], effects: { effects: [] } };
  const past = history.slice(0, at + 1), series = seriesOf(past), signals = series.at(-1).signals;
  return { signals, news: newsOf({ signals, earlier: history.slice(0, at).map(run => run.settlement?.upkeep?.signals) }), effects: effectsOf(past, series) };
}
