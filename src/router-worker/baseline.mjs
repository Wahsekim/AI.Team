import { readFileSync, writeFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { digest } from '../loop/contracts.mjs';
import { runCommands } from './run-commands.mjs';
import { changedPaths, contentOf, hooksOf, plain } from './batch.mjs';

// "before" runs each verification command of the batch on the base tree, as "after" runs it, so that no batch is planned
// on a command that cannot pass there. A pass is kept by command and tree: the product's HEAD and, for a batch started as
// is, the content of the paths already changed. Only the current HEAD's passes are kept.
export const BASELINE_FILE = 'rw-baseline.json';
const NEXT = 'The base tree must pass every verification command before tickets run: fix the product or its environment, or have the owner confirm other commands, then run before again';

const readPasses = (instance, head) => {
  try { const record = JSON.parse(readFileSync(join(instance, BASELINE_FILE), 'utf8')); return record?.schemaVersion === 1 && Array.isArray(record.passes) ? record.passes.filter(pass => pass?.head === head) : []; } catch { return []; }
};
const writePasses = (instance, passes) => {
  const file = join(instance, BASELINE_FILE), staging = `${file}.tmp`;
  writeFileSync(staging, JSON.stringify({ schemaVersion: 1, passes }, null, 2) + '\n'); renameSync(staging, file);
};
const stateOf = productRoot => ({ paths: contentOf(productRoot, changedPaths(productRoot)), hooks: hooksOf(productRoot).digest });
const differing = (was, is) => [...new Set([...Object.keys(was), ...Object.keys(is)])].filter(path => was[path] !== is[path]).sort();

// Returns the refusal's reason, or null when every command passed on this tree, now or at an earlier "before".
export function checkBase({ instance, productRoot, head, preexisting, commands, allowed, run = runCommands }) {
  const tree = preexisting.length ? digest(contentOf(productRoot, preexisting)) : null, passes = readPasses(instance, head);
  for (const command of commands) {
    if (passes.some(pass => pass.command === command && pass.tree === tree)) continue;
    const was = stateOf(productRoot), runs = run({ productRoot, commands: [command], frozen: commands, allowed });
    if (runs.errors) return runs.errors[0].reason;
    const [{ exit, timedOut, overflowed, outputDigest, tail }] = runs, is = stateOf(productRoot);
    if (exit !== 0 || timedOut) return `The verification command ${plain(command)} ${timedOut ? 'timed out' : `exited with ${exit}`} on the base tree (${head.slice(0, 8)}). ${NEXT}. Its output ends with: ${plain(tail.slice(-1000).trim().replace(/\s*\n\s*/g, ' | '))}`;
    const wrote = differing(was.paths, is.paths);
    if (wrote.length || was.hooks !== is.hooks) return `The verification command ${plain(command)} passed on the base tree but ${wrote.length ? `wrote ${wrote.slice(0, 10).map(plain).join(', ')}${wrote.length > 10 ? ', ...' : ''}` : 'changed the repository\'s commit hooks'}, and the product is left so. "after" would find such a write in the way of its own run of the commands. Make Git ignore what the command writes, or change the command, discard the write, then run before again`;
    passes.push({ command, head, tree, at: new Date().toISOString(), outputDigest, ...(overflowed ? { overflowed } : {}) });
    writePasses(instance, passes);
  }
  return null;
}
