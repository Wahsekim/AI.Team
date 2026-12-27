import { lstatSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { ARCHIVE as BATCHES, BATCH_FILE, AFTER_FILE, exists, readJSON } from '../router-worker/batch-files.mjs';
import { Refusal } from '../router-worker/batch-record.mjs';
import { reconciledOf } from '../router-worker/chain-state.mjs';
import { ESCALATIONS, escalationsOf, numberedEscalations } from '../router-worker/escalations.mjs';
import { readArchive, trusted } from '../router-worker/measures.mjs';
import { monitoringOf } from '../router-worker/monitoring.mjs';
import { openOf } from '../router-worker/review-outside-rest.mjs';
import { openIn } from '../router-worker/review-resolve.mjs';
import { currentMode } from '../router-worker/switch.mjs';
import { COUNTERS, counterOf, entryNumbers } from '../router-worker/upkeep.mjs';
import { ARCHIVE } from './caps.mjs';

// Kept by hand beside the counters upkeep.mjs reads.
const BY_HAND = ['last_audit_lifecycle_entry'], VALUES = ['coaching_triggers_queued', 'feature_cycles_since_hardening'];
const said = error => error?.code ?? error?.message;

export const batchOpen = instance => exists(join(instance, BATCH_FILE)) || exists(join(instance, AFTER_FILE));

// The text of a file as its bytes are, or null when there is none: bytes that are no UTF-8 would not come back the same.
export function readExact(instance, path) {
  let bytes; try { bytes = readFileSync(join(instance, path)); } catch (error) { if (error.code === 'ENOENT') return null; throw new Refusal(`${path} cannot be read (${error.code}): make it readable, then run this command again`); }
  const text = bytes.toString('utf8');
  if (!Buffer.from(text, 'utf8').equals(bytes)) throw new Refusal(`${path} is not UTF-8 text: repair it, then run this command again`);
  return text;
}
function archivesOf(instance) {
  const folder = join(instance, ARCHIVE);
  if (!lstatSync(folder, { throwIfNoEntry: false })) return [];
  let names; try { names = readdirSync(folder); } catch (error) { throw new Refusal(`${ARCHIVE} cannot be listed (${error.code}): make it a readable folder, then run this command again`); }
  return names.filter(name => /^(lifecycle|pm-decisions-archive|pm-archive)-.*\.md$/.test(name)).sort().map(name => ({ name, text: readExact(instance, `${ARCHIVE}/${name}`) }));
}

// Why the kit's own test does not show the run as finished, or null. What cannot be decided is not finished.
function unfinishedIn(instance, runs) {
  return id => {
    if (monitoringOf(instance, id).status === 'missing') return 'has no attestation';
    const run = runs.find(entry => entry.runId === id), record = `(${BATCHES}/${id}/return.json)`;
    if (!run || run.records.result.state === 'missing') return `has no return record ${record}, so nothing shows that it is reconciled,`;
    const { result } = trusted(run);
    if (!result) return `has a return record that its close does not confirm ${record}`;
    try { return reconciledOf(instance, id, result) ? null : 'is not reconciled: its message block is not in its day file under messages/,'; }
    catch (error) { return `has a day file under messages/ that cannot be read (${said(error)})`; }
  };
}
function unfinishedReviews(instance, runs) {
  return runs.map(run => run.runId).filter(id => { const path = join(instance, BATCHES, id, 'reviews.json'); if (!exists(path)) return false; const kept = readJSON(path); return kept === null || openIn(kept).length > 0; });
}
function outsideReview(instance) {
  try { return openOf(instance)?.id ?? null; } catch (error) { throw new Refusal(`the open outside review cannot be read (${said(error)}): repair its records or end it with rw-batch.mjs abort, then run this command again`); }
}

// What the records of the team say, as the cuts of the logs take it.
export function stateOf(instance, today) {
  readExact(instance, ESCALATIONS);
  const runs = readArchive(instance), unfinished = unfinishedReviews(instance, runs);
  const escalations = [...numberedEscalations(instance).filter(item => item.open).map(item => item.entry), ...unfinished.flatMap(id => escalationsOf(instance, id))];
  return { today, archives: archivesOf(instance), unfinishedRun: unfinishedIn(instance, runs), entries: entryNumbers(instance),
    counters: [...Object.keys(COUNTERS), ...BY_HAND].map(name => ({ name, n: counterOf(instance, name)?.n })).filter(counter => counter.n), counterNames: [...Object.keys(COUNTERS), ...BY_HAND, ...VALUES],
    live: currentMode(instance).name === 'router-worker', unfinished: new Set(unfinished), escalations: new Set(escalations.map(entry => entry.id)), outside: outsideReview(instance) };
}
