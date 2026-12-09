// A Mac that sleeps mid-batch ends the workers' calls and the Guardian's: the batch is held whole and its spend is lost.
import { spawnSync } from 'node:child_process';

const KINDS = ['PreventUserIdleSystemSleep', 'PreventSystemSleep'];
export const AWAKE_COMMAND = 'caffeinate -i -w $PPID';

// The "Listed by owning process" part of pmset -g assertions: one line per assertion, its details on the lines under it.
export function sleepHolds(listing) {
  const holds = [];
  for (const line of listing.split('\n')) {
    const found = /^\s*pid \d+\(([^)]*)\): \[[^\]]*\] \S+ (\S+) named:/.exec(line);
    if (found) holds.push({ owner: found[1], kind: found[2], timed: false });
    else if (holds.length && line.includes('Timeout will fire')) holds[holds.length - 1] = { ...holds.at(-1), timed: true };
  }
  return holds;
}

const assertions = () => spawnSync('/usr/bin/pmset', ['-g', 'assertions'], { encoding: 'utf8', timeout: 5000 });

// The system-wide flags say nothing: powerd holds one while the display is on, the desktop app while it is busy, and a
// caffeinate with -t ends on its own. Only a caffeinate with no timer lasts a batch. Null when the host stays awake.
export function canSleep({ platform = process.platform, read = assertions } = {}) {
  if (platform !== 'darwin') return null;
  const listed = read();
  if (listed.status !== 0 || listed.error) return 'This Mac\'s sleep assertions cannot be read (pmset -g assertions failed), so the kit cannot tell whether it stays awake for the batch';
  if (sleepHolds(listed.stdout).some(hold => hold.owner === 'caffeinate' && KINDS.includes(hold.kind) && !hold.timed)) return null;
  return `Nothing keeps this Mac awake for the whole batch: a sleep mid-run ends the workers' calls and holds every commit. In a background Bash call of the PM session run: ${AWAKE_COMMAND} (it lasts as long as the session), then run before again. A caffeinate with -t does not count: it can end mid-batch. With the lid closed on battery a Mac sleeps whatever is held`;
}
