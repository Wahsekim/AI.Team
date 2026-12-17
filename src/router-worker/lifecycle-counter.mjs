import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export const LIFECYCLE = 'agents/lifecycle.md';
// The number is on the counter's own line: an emptied counter must not take a number from the line below it.
const COUNTER = /Next NNN to assign[^\d\n]*(\d+)/g;
// The number of every counter line, as reconcile-run.mjs reads them; none when the ledger cannot be read.
export function lifecycleCounters(instance) {
  let text = ''; try { text = readFileSync(join(instance, LIFECYCLE), 'utf8'); } catch { return []; }
  return [...text.matchAll(COUNTER)].map(found => Number(found[1]));
}
export const nextLifecycleNumber = instance => lifecycleCounters(instance)[0] ?? null;
