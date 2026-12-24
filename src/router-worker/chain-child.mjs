import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { closeSync, mkdirSync, openSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { constants } from 'node:os';
import { join } from 'node:path';
import { SCRIPTS, whole } from './chain-summary.mjs';

// The commands one run of a chain starts, one at a time: where their output is kept, and the signals passed on to them.
const LOGS = '.rw-chain', SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'];
export const exitOf = signal => 128 + constants.signals[signal];

export function commandsOf(instance, runId) {
  const kept = join(instance, LOGS, runId);
  let folder = null, child = null, stopped = null;
  for (const signal of SIGNALS) process.on(signal, () => { stopped = signal; child?.kill(signal); });

  // The folder of this run of the chain. Making it claims its number: of two chains at once, one gets the next.
  function claim() {
    if (folder) return folder;
    mkdirSync(kept, { recursive: true }); writeFileSync(join(instance, LOGS, '.gitignore'), '*\n');
    for (let n = 1 + Math.max(0, ...readdirSync(kept).map(Number).filter(Number.isInteger)); !folder; n++) {
      try { mkdirSync(join(kept, String(n))); folder = join(kept, String(n)); } catch (error) { if (error.code !== 'EEXIST') throw error; }
    }
    return folder;
  }
  // `to`: the file its standard output goes to, when a later command reads it.
  async function run(name, [script, ...rest], to) {
    const log = join(claim(), name), out = to ?? `${log}.out`, err = `${log}.err`, files = [out, err].map(file => openSync(file, 'w'));
    writeFileSync(`${log}.command`, `${whole([script, ...rest])}\n`);
    try {
      child = spawn(process.execPath, [join(SCRIPTS, script), ...rest], { stdio: ['ignore', ...files] });
      const [code, signal] = await once(child, 'close');
      return { code: code ?? exitOf(signal), out, err, stderr: readFileSync(err, 'utf8') };
    } finally { child = null; files.forEach(closeSync); }
  }
  return { claim, run, folder: () => folder, stopped: () => stopped };
}
