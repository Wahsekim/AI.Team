import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export const LIFECYCLE = 'agents/lifecycle.md';
// The number is on the counter's own line: an emptied counter must not take a number from the line below it.
const COUNTER = /(Next NNN to assign[^\d\n]*)(\d+)/g;
// validate-team.sh counts every line that holds the phrase, with a number or without.
export const namesCounter = text => text.includes('Next NNN to assign');
export const readLifecycle = instance => { try { return readFileSync(join(instance, LIFECYCLE), 'utf8'); } catch { return null; } };
// The number of every counter line, as reconcile-run.mjs reads them; none when the ledger cannot be read.
export function lifecycleCounters(instance, text = readLifecycle(instance)) {
  return text === null ? [] : [...text.matchAll(COUNTER)].map(found => Number(found[2]));
}
export const nextLifecycleNumber = instance => lifecycleCounters(instance)[0] ?? null;
// The ledger with its one counter line set to `n`, three digits at least, as reconcile-run.mjs writes it.
export const withCounter = (text, n) => text.replace(new RegExp(COUNTER.source), `$1${String(n).padStart(3, '0')}`);
