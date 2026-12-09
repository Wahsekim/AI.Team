// The CLI's before refuses on a Mac that nothing keeps awake (src/router-worker/host-awake.mjs): a test file that runs it
// holds a real assertion for the life of its process.
import { spawn, spawnSync } from 'node:child_process';
import { canSleep } from '../../src/router-worker/host-awake.mjs';

export function stayAwake() {
  if (process.platform !== 'darwin') return;
  spawn('caffeinate', ['-i', '-w', String(process.pid)], { stdio: 'ignore' }).unref();
  for (let tries = 0; canSleep() !== null; tries += 1) {
    if (tries === 100) throw new Error('caffeinate did not take a sleep assertion within 5 seconds');
    spawnSync('sleep', ['0.05']);
  }
}
