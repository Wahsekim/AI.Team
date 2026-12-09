// A Mac that sleeps mid-batch ends the workers' calls and the Guardian's: the batch is held whole and its spend is lost.
import { spawnSync } from 'node:child_process';

export const AWAKE_COMMAND = 'caffeinate -i -w $PPID';
const BOUND = /^caffeinate asserting on behalf of (?:Process ID (\d+)|'.*' \(pid (\d+)\))$/;

// The "Listed by owning process" part of pmset -g assertions: one line per assertion, its details on the lines under it.
export function sleepHolds(listing) {
  const holds = [];
  for (const line of listing.split('\n')) {
    const details = /^\s*Details: (.*)$/.exec(line);
    if (/^\s*pid \d+\(/.test(line)) {
      const found = /^\s*pid \d+\((.*)\): \[[^\]]*\] \S+ (\S+)/.exec(line);
      holds.push({ owner: found?.[1] ?? null, kind: found?.[2] ?? null, details: null });
    } else if (details && holds.length) holds[holds.length - 1] = { ...holds.at(-1), details: details[1].trim() };
  }
  return holds;
}

// A hold lasts the batch when caffeinate keeps it for ever, or for a process this one runs under (the PM session).
const lasts = (hold, own) => {
  if (hold.owner !== 'caffeinate' || hold.kind !== 'PreventUserIdleSystemSleep') return false;
  const bound = BOUND.exec(hold.details ?? '');
  return hold.details === 'caffeinate asserting forever' || (bound !== null && own.has(Number(bound[1] ?? bound[2])));
};

const assertions = () => spawnSync('/usr/bin/pmset', ['-g', 'assertions'], { encoding: 'utf8', timeout: 5000 });
function lineage() {
  const listed = spawnSync('/bin/ps', ['-axo', 'pid=,ppid='], { encoding: 'utf8', timeout: 5000 });
  const parent = new Map((listed.stdout ?? '').split('\n').map(line => line.trim().split(/\s+/).map(Number)));
  const own = new Set();
  for (let pid = process.pid; pid > 1 && !own.has(pid); pid = parent.get(pid)) own.add(pid);
  return own;
}

// The system-wide flags say nothing: powerd holds one while the display is on and the desktop app while it is busy.
// Null when the host stays awake, else the refusal.
export function canSleep({ platform = process.platform, read = assertions, own = lineage } = {}) {
  if (platform !== 'darwin') return null;
  const listed = read();
  if (listed.status !== 0 || listed.error) return 'This Mac\'s sleep assertions cannot be read (pmset -g assertions failed), so the kit cannot tell whether it stays awake for the batch';
  const running = own();
  if (sleepHolds(listed.stdout).some(hold => lasts(hold, running))) return null;
  return `Nothing keeps this Mac awake for the whole batch: a sleep mid-run ends the workers' calls and holds every commit. In a background Bash call of the PM session run: ${AWAKE_COMMAND} (it lasts as long as the session), then run before again. A caffeinate with -t, or one that waits on a process this session does not run under, does not count: it can end mid-batch. With the lid closed on battery a Mac sleeps whatever is held`;
}
