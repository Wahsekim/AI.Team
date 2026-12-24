import { within } from './write-boundary.mjs';
import { confirmedOf, envField } from './run-commands.mjs';
import { changedPaths, contentOf, entriesOf, treeEntriesOf } from './product-state.mjs';
import { plain } from './batch-files.mjs';
import { need } from './batch-record.mjs';

// The run of the verification commands on the product, and what they wrote.

const failedRuns = runs => runs.filter(run => run.exit !== 0 || run.timedOut);
const lastRun = entry => entry.again ? { command: entry.command, ...entry.again } : entry;
const ending = run => run.timedOut ? 'timed out' : run.overflowed ? 'output over the kit\'s buffer limit' : `exit ${run.exit}`;

// ADR 0010, amendment of 2026-11-26: the commands the passed tickets verify with, in the batch's order, as far as the owner still
// confirms them, run by the kit on the product as it stands. No confirmed command left to run proves nothing about the tree.
// A command that fails is run once more, its second run kept beside the first: after cannot be run again once it closed the batch.
function verifyTree(instance, batch, passed, run, declared) {
  const needed = batch.verificationCommands.filter(command => passed.some(ticket => (ticket.verificationCommands ?? batch.verificationCommands).includes(command)));
  const { allowed, commands, dropped } = confirmedOf(instance, needed);
  const runOf = list => {
    const runs = list.length ? run({ productRoot: batch.productRoot, commands: list, frozen: batch.verificationCommands, allowed, declared }) : [];
    need(!runs.errors, runs.errors?.[0]?.reason);
    return runs.map(({ command, exit, timedOut, overflowed, groupLeft, outputDigest, tail }) => ({ command, exit, timedOut, ...(overflowed ? { overflowed } : {}), ...(groupLeft ? { groupLeft } : {}), outputDigest, tail }));
  };
  const pass = () => {
    const first = runOf(commands), again = runOf(failedRuns(first).map(entry => entry.command));
    const runs = first.map(entry => { const { command, ...second } = again.find(other => other.command === entry.command) ?? {}; return command ? { ...entry, again: second } : entry; });
    return { failed: !runs.length || failedRuns(runs.map(lastRun)).length > 0, commands: runs, ...envField(declared) };
  };
  // A command that rewrites what would be committed (a formatter, a generator) leaves bytes no command judged (review R30-01).
  // One more complete pass judges the tree the first one left; one that changes it again is not verified, and is never passed
  // again. A write outside every planned commit (a report, a cache) is not committed and decides nothing: WRITE_OUTSIDE_PATHS names it.
  // What Git shows outside the candidate is kept too: a pass may rest on a write the commits do not carry (review R02-01).
  const planned = path => !path.endsWith('/') && !batch.preexisting.includes(path) && passed.some(ticket => within(path, ticket.paths));
  const tree = () => treeOf(batch.productRoot, batch.productHead, planned), rest = () => treeOf(batch.productRoot, batch.productHead, path => !planned(path));
  const aside = rest(), start = tree(), first = pass(), rewrote = differing(start, tree());
  if (first.failed || !rewrote.length) return { ran: true, ...first, dropped, changed: rewrote, ...writesOutside(batch.productRoot, batch.productHead, aside, rest()) };
  const settled = tree(), second = pass();
  return { ran: true, ...second, dropped, changed: differing(settled, tree()), ...writesOutside(batch.productRoot, batch.productHead, aside, rest()), rewrittenByFirstPass: { paths: rewrote, commands: first.commands } };
}
// What commit would bind of the changed paths it would commit, as Git would record them; their bytes when Git cannot say,
// consistently for both sides of a comparison.
export function treeOf(product, head, planned) {
  const files = changedPaths(product).filter(planned);
  try { return entriesOf(product, head, files); } catch { return Object.fromEntries(Object.entries(contentOf(product, files)).map(([path, value]) => [path, `bytes ${value}`])); }
}
const differing = (was, is) => [...new Set([...Object.keys(was), ...Object.keys(is)])].filter(path => was[path] !== is[path]).sort();
// Of two snapshots outside the candidate: `outside`, the paths the commands changed; `outsideTracked`, those the commits would carry
// in another state than the commands left them, a path of `head` or one already changed. A file the commands created is not one.
export function writesOutside(product, head, was, is) {
  const outside = differing(was, is), atHead = outside.length ? treeEntriesOf(product, head, outside) : {};
  return { outside, outsideTracked: outside.filter(path => Object.hasOwn(was, path) || atHead[path] !== null) };
}
const listOf = paths => `${paths.slice(0, 10).map(plain).join(', ')}${paths.length > 10 ? ', ...' : ''}`;
// A command that passed only on its second run, in either complete pass.
const retriedOf = verification => [...new Set([...(verification.rewrittenByFirstPass?.commands ?? []), ...(verification.commands ?? [])]
  .filter(entry => entry.again && entry.again.exit === 0 && !entry.again.timedOut).map(entry => entry.command))];
// The second complete pass judged a tree that still held what the first created outside the candidate.
const secondPassOutside = verification => verification.rewrittenByFirstPass && verification.outside.length > 0;
// Why a passing run of the commands says nothing of the commits, or null: it changed a tracked file they do not carry, a second pass
// ran on what the first wrote outside them, or a command passed only when run again, which a write Git does not show (an ignored
// file, one a command restored) can explain. `run` names whose run, for a record of an earlier kit.
export function strictReason(verification, run) {
  const { outside, outsideTracked } = verification;
  if (!Array.isArray(outside) || !Array.isArray(outsideTracked)) return `${run} was recorded by an earlier kit that did not record what the verification commands wrote outside the commits`;
  if (outsideTracked.length) return `the verification commands (${listOf((verification.commands ?? []).map(entry => entry.command))}) changed ${listOf(outsideTracked)}, which no commit carries as they left it, so their pass may rest on it: put such a file in a ticket's paths so that it is committed, or make the commands leave it as they found it`;
  if (secondPassOutside(verification)) return `the second complete pass of the verification commands ran on a tree that still held ${listOf(outside)}, which the first wrote outside the commits, so its pass may rest on it: ignore such a generated output in the product's .gitignore, or make the commands leave the tree as they found it`;
  const retried = retriedOf(verification);
  if (retried.length) return `${listOf(retried)} passed only when run again: a pass on a retry does not show that the commit passes. Fix the command or its inputs, or commit with --not-verified once the PM has run the commands on the commits`;
  return null;
}
const startedOutside = rerun => !Array.isArray(rerun.outsideAtStart) ? 'resolve\'s run of the commands was recorded by an earlier kit that did not record what the tree held outside the commits when it ran'
  : rerun.outsideAtStart.length ? `resolve's run of the commands judged a tree that already held ${listOf(rerun.outsideAtStart)} outside the commits, an edit by hand or an earlier command's write, so its pass may rest on it: undo such an edit, or ignore such a generated output in the product's .gitignore` : null;

const notRunWhy = findings => { const notRun = findings.find(finding => finding.code === 'VERIFICATION_NOT_RUN'); return notRun ? ` (${notRun.reason})` : ''; };

export { failedRuns, lastRun, ending, verifyTree, retriedOf, secondPassOutside, startedOutside, notRunWhy };
