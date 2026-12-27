import { statSync } from 'node:fs';
import { join } from 'node:path';

export const ARCHIVE = 'agents/archive';
// The logs a rotation covers and the bytes over which each is due. scripts/validate-team.sh (log-caps) reads the same table.
export const LOGS = Object.freeze({
  lifecycle: Object.freeze({ path: 'agents/lifecycle.md', cap: 100000 }),
  decisions: Object.freeze({ path: 'pm-decisions.md', cap: 100000 }),
  memory: Object.freeze({ path: 'memory/pm.md', cap: 40000 }),
});

// The validator's warnings. A log that is missing is another check's finding.
export const capWarnings = (instance, command) => Object.values(LOGS).flatMap(({ path, cap }) => {
  const size = statSync(join(instance, path), { throwIfNoEntry: false })?.size ?? 0;
  return size > cap ? [`${path} is ${size} bytes, over its cap of ${cap}: between batches, run ${command} for the plan, then again with --write`] : [];
});
