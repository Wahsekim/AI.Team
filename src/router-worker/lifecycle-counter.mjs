import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export const LIFECYCLE = 'agents/lifecycle.md';
const COUNTER = /Next NNN to assign[^\d]*(\d+)/;
// The next lifecycle number, read from the counter line as reconcile-run.mjs reads it; null when there is none.
export function nextLifecycleNumber(instance) {
  let text = ''; try { text = readFileSync(join(instance, LIFECYCLE), 'utf8'); } catch { return null; }
  const found = COUNTER.exec(text);
  return found ? Number(found[1]) : null;
}
