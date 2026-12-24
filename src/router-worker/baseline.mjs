import { readFileSync, writeFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { runCommands } from './run-commands.mjs';
import { digest } from '../loop/contracts.mjs';
import { changedPaths, contentOf, entriesOf, hooksOf } from './product-state.mjs';
import { plain, exists } from './batch-files.mjs';
import { isPath } from './compile.mjs';
import { within } from './write-boundary.mjs';

// "before" runs each verification command of the batch on the base tree, as "after" runs it, so that no batch is planned
// on a command that cannot pass there. A pass is kept by command and the product's HEAD, for a clean start only: a batch
// started as is runs every command, since a key of its changed paths' bytes misses a mode, a link's target (review R02-03).
// Only the current HEAD's passes are kept; a pass under a declared environment is kept by its digest and reused only under it.
export const BASELINE_FILE = 'rw-baseline.json';
const NEXT = 'The base tree must pass every verification command before tickets run: fix the product or its environment, or have the owner confirm other commands, then run before again';

const readPasses = (instance, head) => {
  try { const record = JSON.parse(readFileSync(join(instance, BASELINE_FILE), 'utf8')); return record?.schemaVersion === 1 && Array.isArray(record.passes) ? record.passes.filter(pass => pass?.head === head) : []; } catch { return []; }
};
const writePasses = (instance, passes) => {
  const file = join(instance, BASELINE_FILE), staging = `${file}.tmp`;
  writeFileSync(staging, JSON.stringify({ schemaVersion: 1, passes }, null, 2) + '\n'); renameSync(staging, file);
};
// The bytes, and what Git would record (mode, type, object, absence) where Git can say: a command that only changes a mode wrote.
const stateOf = (productRoot, head) => { const changed = changedPaths(productRoot); let entries = null; try { entries = entriesOf(productRoot, head, changed); } catch { /* bytes only */ }
  return { paths: contentOf(productRoot, changed), entries, hooks: hooksOf(productRoot).digest }; };
const differing = (was, is) => [...new Set([...Object.keys(was), ...Object.keys(is)])].filter(path => was[path] !== is[path]).sort();

// A path under a file does not exist either. One that cannot be looked up is not called absent: the refusal stands without it.
const absent = path => { try { return !exists(path); } catch (error) { return error?.code === 'ENOTDIR'; } };
// The arguments of a command, a quoted part whole and without its quotes. Nothing is expanded: an escape stays, and makes the word no path.
const QUOTED = /'([^']*)'|"((?:[^"\\]|\\.)*)"/g, WORD = new RegExp(`(?:${QUOTED.source}|\\\\.|[^\\s'"\\\\])+`, 'g');
const wordsOf = command => (command.match(WORD) ?? []).map(word => word.replace(QUOTED, '$1$2'));
// The paths a failed command names that only a ticket would create. An argument counts only when it is, letter for letter, a path
// inside a ticket's paths, and holds no white space: a quoted script does. Whatever goes wrong here, the refusal stands without this sentence.
function notYetMade(productRoot, command, tickets) { try { return missingPaths(productRoot, command, tickets); } catch { return ''; } }
function missingPaths(productRoot, command, tickets) {
  const words = [...new Set(wordsOf(command))].filter(word => isPath(word) && !/\s/.test(word));
  const made = words.flatMap(path => { const ticket = tickets.find(entry => within(path, entry.paths)); return ticket && absent(join(productRoot, path)) ? [{ path, id: ticket.id }] : []; });
  return !made.length ? '' : ` The command names the path ${made.slice(0, 5).map(({ path, id }) => `${plain(path)}, which is in the paths of ticket ${id} and does not exist in the product's work tree`).join('; ')}${made.length > 5 ? '; ...' : ''}. For such a path, either have the owner confirm a command that passes on the base tree, or commit what it names outside the batch first, and brief each reviewer on that commit in an outside review (rw-batch.mjs outside-brief --reviewer <reviewer> --commit <sha> --instance <instance-root>): the reviewers its triggers call for read it.`;
}

// Returns the refusal's reason, or null when every command passed on this tree, now or at an earlier "before".
export function checkBase({ instance, productRoot, head, preexisting, commands, allowed, declared = {}, tickets = [], run = runCommands }) {
  const clean = !preexisting.length, passes = readPasses(instance, head), env = Object.keys(declared).length ? digest(declared) : undefined;
  for (const command of commands) {
    if (clean && passes.some(pass => pass.command === command && pass.tree === null && pass.env === env)) continue;
    const was = stateOf(productRoot, head), runs = run({ productRoot, commands: [command], frozen: commands, allowed, declared });
    if (runs.errors) return runs.errors[0].reason;
    const [{ exit, timedOut, overflowed, groupLeft, outputDigest, tail }] = runs, is = stateOf(productRoot, head);
    if (exit !== 0 || timedOut) return `The verification command ${plain(command)} ${timedOut ? 'timed out' : `exited with ${exit}`} on the base tree (${head.slice(0, 8)}). ${NEXT}.${notYetMade(productRoot, command, tickets)} Its output ends with: ${plain(tail.slice(-1000).trim().replace(/\s*\n\s*/g, ' | '))}`;
    const wrote = [...new Set([...differing(was.paths, is.paths), ...(was.entries && is.entries ? differing(was.entries, is.entries) : [])])].sort();
    if (wrote.length || was.hooks !== is.hooks) return `The verification command ${plain(command)} passed on the base tree but ${wrote.length ? `wrote ${wrote.slice(0, 10).map(plain).join(', ')}${wrote.length > 10 ? ', ...' : ''}` : 'changed the repository\'s commit hooks'}, and the product is left so. "after" would find such a write in the way of its own run of the commands. Make Git ignore what the command writes, or change the command, discard the write, then run before again`;
    if (!clean) continue;
    passes.push({ command, head, tree: null, ...(env ? { env } : {}), at: new Date().toISOString(), outputDigest, ...(overflowed ? { overflowed } : {}), ...(groupLeft ? { groupLeft } : {}) });
    writePasses(instance, passes);
  }
  return null;
}
