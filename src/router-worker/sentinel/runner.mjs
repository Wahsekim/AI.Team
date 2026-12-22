import { existsSync } from 'node:fs';
import { spawn, execFileSync } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { groupGone } from '../codex-process.mjs';
import { alive } from '../lease.mjs';

const END_MS = 10000, LOOK_EVERY_MS = 50, CLAIM_EVERY_MS = 10;

const processes = () => execFileSync('ps', ['-Ao', 'pid=,ppid=,pgid=,command='], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).split('\n').flatMap(line => {
  const [, pid, ppid, pgid, command] = /^\s*(\d+)\s+(\d+)\s+(\d+)\s(.*)$/.exec(line) ?? [];
  return pid ? [{ pid: Number(pid), ppid: Number(ppid), pgid: Number(pgid), command }] : [];
});
export const survivorsOf = place => processes().filter(({ command }) => command.includes(place)).length;

// The kit's own words for a call it could not watch to the end of its group; a call with no record was never launched.
const UNPROVED = /process group was not established/;
const shownEmpty = record => !record || (Boolean(record.result) && ![record.result.detail, record.sealProblem].some(text => UNPROVED.test(text ?? '')));

// What a call's process started. The process is frozen first, so it starts nothing between the look and its end; its end
// closes the lifeline, and the supervisor then ends the reviewer's group.
function halt(child) {
  child.kill('SIGSTOP');
  try { return processes().filter(({ ppid }) => ppid === child.pid); } finally { child.kill('SIGKILL'); }
}

// The sentinel's calls, one at a time, each in a process of its own running `main`. `recordOf` gives the kit's record of a
// call. `end` stops the one that runs and says whether every reviewer the calls started is shown gone.
export function callRunner({ main, place, recordOf, gone = groupGone }) {
  let active = null, ending = false, unproved = false, led = false;
  const settled = kind => { try { return shownEmpty(recordOf(kind)); } catch { return false; } };
  // The call's result and exit code; with `claim`, whether that file was there while the call ran and is there after it.
  const run = (kind, input, claim = null) => new Promise((resolve, reject) => {
    if (ending) { reject(new Error('the sentinel is ending')); return; }
    const child = spawn(process.execPath, [main, JSON.stringify({ ...input, kind })], { stdio: ['pipe', 'pipe', 'ignore'] });
    let out = '', claimSeen = false;
    active = child;
    const watch = claim && setInterval(() => { claimSeen ||= existsSync(claim); }, CLAIM_EVERY_MS);
    child.stdin.on('error', () => { /* the call is gone; its end is judged */ });
    child.stdout.on('data', chunk => { out += chunk; });
    child.once('error', () => { /* judged as a call that did not run */ });
    child.once('close', code => {
      clearInterval(watch);
      active = null;
      // `end` watches the group of a supervisor it saw; without one, only the kit's record shows the group ended.
      unproved ||= !led && !settled(kind);
      if (ending) { reject(new Error('the call was stopped')); return; }
      let result = null;
      try { result = JSON.parse(out.trim().split('\n').at(-1)); } catch { /* no result */ }
      resolve({ pid: result?.pid ?? null, code, result, claimSeen, claimGone: claim !== null && !existsSync(claim) });
    });
  });
  async function end() {
    ending = true;
    try {
      const started = active ? halt(active) : [];
      led = started.some(({ pid, pgid }) => pgid === pid);
      const ended = ({ pid, pgid }) => (pgid === pid ? gone(pgid) : !alive(pid));
      for (const until = Date.now() + END_MS; ;) {
        if (!active && started.every(ended) && !survivorsOf(place)) return !unproved;
        if (Date.now() >= until) return false;
        await sleep(LOOK_EVERY_MS);
      }
    } catch { return false; }
  }
  return { run, end };
}
