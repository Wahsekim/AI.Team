import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { lockedIn } from './claim-lock.mjs';
import { Refusal } from './batch-record.mjs';

// At the root: a root with no agents/ folder is refused by the reader of the ledger, which says what is missing.
export const LOCKED = '.lifecycle';
const EARLIER = '.reconcile-lock';
// A hold takes milliseconds. Two claims made at once both withdraw, so a writer that did not wait could refuse with nobody inside.
const WAIT_MS = 5000;

// Runs `change`, which is synchronous, while no other writer of agents/lifecycle.md runs one: each reads and rewrites it whole.
// Throws a Refusal when the lock is not had. The earlier kit's lock is never removed here: a command of that kit may have made it anew.
export function underLedger(instance, change) {
  let entered = false;
  try {
    return lockedIn(instance, () => {
      entered = true;
      if (existsSync(join(instance, EARLIER))) throw new Refusal(`${EARLIER} exists: a reconcile or entry command of an earlier kit made it. When no kit command is running, remove that folder under the instance root, then run this command again`);
      return change();
    }, LOCKED, { waitMs: WAIT_MS });
  } catch (error) {
    if (entered || error instanceof Refusal) throw error;
    throw new Refusal(`The lock ${LOCKED}.lock could not be made under the instance root (${error?.code})`);
  }
}
