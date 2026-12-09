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

// A hold lasts the batch when caffeinate keeps it for ever, or for the session this command runs under.
const lasts = (hold, session) => {
  if (hold.owner !== 'caffeinate' || hold.kind !== 'PreventUserIdleSystemSleep') return false;
  const bound = BOUND.exec(hold.details ?? '');
  return hold.details === 'caffeinate asserting forever' || (bound !== null && session.has(Number(bound[1] ?? bound[2])));
};

const assertions = () => spawnSync('/usr/bin/pmset', ['-g', 'assertions'], { encoding: 'utf8', timeout: 5000 });
// The processes this command runs under, outside its own process group: the shell of the call, a wrapper around the
// command and the command itself end with it, and a hold tied to one of them ends there too. Null when ps fails.
function sessionAbove() {
  const listed = spawnSync('/bin/ps', ['-axo', 'pid=,ppid=,pgid='], { encoding: 'utf8', timeout: 5000 });
  if (listed.status !== 0 || listed.error) return null;
  const rows = new Map(listed.stdout.trim().split('\n').map(line => { const [pid, ppid, pgid] = line.trim().split(/\s+/).map(Number); return [pid, { ppid, pgid }]; }));
  if (!rows.has(process.pid)) return null;
  const group = rows.get(process.pid).pgid, seen = new Set(), above = new Set();
  for (let pid = process.pid; pid > 1 && rows.has(pid) && !seen.has(pid); pid = rows.get(pid).ppid) { seen.add(pid); if (rows.get(pid).pgid !== group) above.add(pid); }
  return above;
}

// The system-wide flags say nothing: powerd holds one while the display is on and the desktop app while it is busy.
// Null when the host stays awake, else the refusal.
export function canSleep({ platform = process.platform, read = assertions, above = sessionAbove } = {}) {
  if (platform !== 'darwin') return null;
  const listed = read();
  const session = above();
  if (listed.status !== 0 || listed.error || !session) return `This Mac's ${session ? 'sleep assertions (pmset -g assertions)' : 'processes (ps)'} cannot be read, so the kit cannot tell whether it stays awake for the batch`;
  if (sleepHolds(listed.stdout).some(hold => lasts(hold, session))) return null;
  return `Nothing keeps this Mac awake for the whole batch: a sleep mid-run ends the workers' calls and holds every commit. In a Bash call of the PM session run: ${AWAKE_COMMAND} & (it lasts as long as the session), then run before again, as it was. A caffeinate with -t does not count, nor one wrapped around this command or waiting on its shell ($$): it ends before the batch does. With the lid closed on battery a Mac sleeps whatever is held`;
}
