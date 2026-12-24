import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

// `command`: a program and its arguments. The shell it starts from leads a process group of its own (`detached`, which spawnSync
// honours but does not document), so Ctrl-C at the kit's terminal no longer reaches it: a watcher in the group kills the group once the kit is gone. It lives
// while the run's marker folder does, whatever the shell does, so the group's id is not reused before the kit's own kill.
// Only who removes the folder decides: a kit that ended after its run took it, and the watcher then kills nothing.
// The command replaces the shell, so its pid, exit status, output and environment are the command's.
const LED = `( ( while /bin/sleep 1 && [ -d "$2" ]; do kill -s 0 "$1" || { /bin/rmdir "$2" && kill -s KILL -- -$$; }; done ) </dev/null >/dev/null 2>&1 & )
shift 2
exec "$@"`;
const GONE_MS = 2000, GONE_EVERY_MS = 20;
// Whether the group is gone in time. Any failure but "no such process" is asked again: macOS answers EPERM while a killed
// member is not yet reaped.
function killGroup(pgid) {
  for (const until = Date.now() + GONE_MS; Date.now() < until; Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, GONE_EVERY_MS)) {
    try { process.kill(-pgid, 'SIGKILL'); } catch (error) { if (error.code === 'ESRCH') return true; }
  }
  return false;
}
export function runLed(command, options) {
  const marker = mkdtempSync(join(resolve(tmpdir()), 'kit-command-'));
  try {
    const run = spawnSync('/bin/sh', ['-c', LED, 'kit-command', String(process.pid), marker, ...command], { ...options, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, killSignal: 'SIGKILL', detached: true });
    // A shell that never started has pid 0, and a signal to group 0 would reach the kit itself.
    return { ...run, groupLeft: Boolean(run.error) && run.pid > 1 && !killGroup(run.pid) };
  } finally { rmSync(marker, { recursive: true, force: true }); }
}
