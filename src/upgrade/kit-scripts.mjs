import { spawnSync } from 'node:child_process';
import { closeSync, mkdirSync, openSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { gitEnv } from '../router-worker/lease.mjs';
import { SCRATCH, scratch } from './changes.mjs';

const WIDTH = 300, SHOWN = 10;

// A step that needs someone: why, what to do next (one line or several), and the file with the whole output.
export class Stop extends Error {
  constructor(reason, next, log = null) { super(reason); this.next = [next].flat(); this.log = log; }
}
export const cut = text => text.length > WIDTH ? `${text.slice(0, WIDTH - 3)}...` : text;
export const some = (list, joint = ', ', most = SHOWN) => list.slice(0, most).join(joint) + (list.length > most ? `${joint}and ${list.length - most} more` : '');
export const lastLine = text => cut((text ?? '').trim().split('\n').at(-1));
// The lines a kit script prints as "FAIL - <check>: ..." or "WARN - <check>: ...".
export const linesOf = (word, text) => text.split('\n').filter(line => line.startsWith(`${word} - `)).map(cut);

// Runs the scripts of the kit that is in kit/ at that moment, one at a time, each with its output in a file of this run's folder.
export function scriptsOf(root) {
  let folder = null;
  function claim() {
    if (folder) return folder;
    scratch(root);
    const kept = join(root, SCRATCH, 'upgrade'); mkdirSync(kept, { recursive: true });
    for (let n = 1 + Math.max(0, ...readdirSync(kept).map(Number).filter(Number.isInteger)); !folder; n++) {
      try { mkdirSync(join(kept, String(n))); folder = join(kept, String(n)); } catch (error) { if (error.code !== 'EEXIST') throw error; }
    }
    return folder;
  }
  return function run(name, command, ...args) {
    const log = join(claim(), `${name}.out`), errors = join(claim(), `${name}.err`), files = [log, errors].map(file => openSync(file, 'w'));
    let done; try { done = spawnSync(command, args, { cwd: root, env: gitEnv(), stdio: ['ignore', ...files] }); } finally { files.forEach(closeSync); }
    const err = readFileSync(errors, 'utf8') || (done.error?.message ?? '');
    return { code: done.status, out: readFileSync(log, 'utf8'), err, log: err && done.status !== 0 ? `${log}, ${errors}` : log };
  };
}
