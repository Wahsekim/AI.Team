// The CLI's before refuses on a Mac that nothing keeps awake for the session above it (src/router-worker/host-awake.mjs).
// A test file that runs it stands for that session: it holds a real assertion for the life of its own process, and
// spawns the CLI with AS_SESSION, in a process group of its own, as a PM session's shell call is.
import { spawn, spawnSync } from 'node:child_process';
import { sleepHolds } from '../../src/router-worker/host-awake.mjs';

export const AS_SESSION = { detached: true };

export function stayAwake() {
  if (process.platform !== 'darwin') return;
  spawn('caffeinate', ['-i', '-w', String(process.pid)], { stdio: 'ignore' }).unref();
  const held = () => sleepHolds(spawnSync('/usr/bin/pmset', ['-g', 'assertions'], { encoding: 'utf8' }).stdout).some(hold => hold.details === `caffeinate asserting on behalf of Process ID ${process.pid}`);
  for (let tries = 0; !held(); tries += 1) {
    if (tries === 200) throw new Error('caffeinate did not take a sleep assertion within 10 seconds');
    spawnSync('sleep', ['0.05']);
  }
}
