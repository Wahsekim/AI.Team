import { mkdirSync, writeFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { git } from './lease.mjs';
import { within } from './write-boundary.mjs';
import { setAside, productState } from './review-resolve.mjs';
import { leftAt, resumeOf, patchAdvice, LEFT } from './batch-left.mjs';
import { savedOriginsIn, ORIGINS_FILE } from './earlier-runs.mjs';
import { contentOf } from './product-state.mjs';
import { plain } from './batch-files.mjs';
import { need } from './refusals.mjs';

// The work in the product tree of a batch no after closed: whose it is, told by the frozen paths, and how abort saves it.

const some = (paths, most) => `${paths.slice(0, most).map(plain).join(', ')}${paths.length > most ? ` and ${paths.length - most} more` : ''}`;

// Whether a follower ran is not known here, so a shared file is its follower's, whose work comes last.
function workOf(batch, changed) {
  const follower = new Map(batch.tickets.flatMap(ticket => (ticket.sharedPaths ?? []).map(path => [path, ticket.id])));
  const holders = path => batch.tickets.filter(ticket => within(path, ticket.paths)).map(ticket => ticket.id), ownerOf = path => follower.get(path) ?? holders(path)[0];
  const mine = changed.filter(path => !batch.preexisting.includes(path));
  return { tickets: batch.tickets.map(ticket => ({ ticket, paths: mine.filter(path => ownerOf(path) === ticket.id) })),
    shared: mine.filter(path => follower.has(path)).map(path => ({ path, owner: holders(path).find(id => id !== follower.get(path)), follower: follower.get(path) })),
    outside: changed.filter(path => !mine.includes(path) || !ownerOf(path)) };
}

// Why abort does not end this batch as it stands, or null when no ticket's work would lose its ticket.
export function unsavedWork({ productRoot, batch, changed, claimed }) {
  const applied = Object.assign({}, ...batch.tickets.map(ticket => ticket.resume?.content ?? {})), now = contentOf(productRoot, Object.keys(applied));
  const found = workOf(batch, changed.filter(path => !Object.hasOwn(applied, path) || applied[path] !== now[path])).tickets.filter(({ paths }) => paths.length);
  return !found.length ? null : `After has not closed this batch, and the product work tree holds work of its tickets, which nothing would name once the batch record is gone: ${found.map(({ ticket, paths }) => `${ticket.id} (${some(paths, 3)})`).join(', ')}. Nothing was changed. `
    + 'If the engine returned, run: rw-batch.mjs after <engine output> --instance <instance-root> --receipt, then abort again: the batch is then archived, and its run counted and settled. '
    + `If the engine gave no usable output, or after refuses it, run: rw-batch.mjs abort --instance <instance-root> --not-closed "<reason>": it saves each ticket's work as a patch and takes it out of the work tree; ${claimed ? 'the batch is archived without a result: this run is counted as no run of its tickets, and before asks for its settlement' : 'this run is then in no ledger of runs and is not metered'}`;
}

// The product as --not-closed needs it, read before anything is changed.
export function savable(productRoot, batch) {
  const { problem, ...state } = productState(productRoot, {});
  need(!problem, `${problem}. Nothing was changed`);
  need(git(productRoot, 'symbolic-ref', '--short', '-q', 'HEAD')?.trim() === batch.branch, `The product repository is not on the batch's branch (${plain(batch.branch)}), where its work is saved from. Nothing was changed`);
  return state;
}

// No archive will name what these tickets resumed. A patch saved here stands for that work too, so that a reviewer who held it still judges it.
function keepOrigins(instance, batch) {
  const originsOf = savedOriginsIn(instance), resumed = ticket => originsOf(ticket.resume).filter(from => from.runId !== batch.runId);
  const before = (ticket, seen = new Set()) => (ticket.dependsOn ?? []).filter(id => !seen.has(id) && seen.add(id)).flatMap(id => batch.tickets.filter(entry => entry.id === id)).flatMap(entry => [...resumed(entry), ...before(entry, seen)]);
  const kept = Object.fromEntries(batch.tickets.map(ticket => [ticket.id, [...resumed(ticket), { runId: batch.runId, ticket: ticket.id }, ...before(ticket)]]).filter(([, origins]) => origins.length > 1));
  if (!Object.keys(kept).length) return;
  const folder = join(instance, LEFT, batch.runId), file = join(folder, ORIGINS_FILE);
  mkdirSync(folder, { recursive: true }); writeFileSync(`${file}.tmp`, JSON.stringify(kept, null, 2) + '\n'); renameSync(`${file}.tmp`, file);
}

// Saves each ticket's work as left does and takes it out of the tree. Stops at the first ticket that cannot be saved whole.
export function saveNotClosed({ instance, productRoot, batch, state: { head, changed }, claimed }) {
  const { tickets, shared, outside } = workOf(batch, changed), entries = [];
  if (!claimed) keepOrigins(instance, batch);
  for (const { ticket, paths } of tickets) {
    const patch = leftAt(batch.runId, ticket.id), nested = paths.find(path => path.endsWith('/'));
    const out = nested ? { state: 'in-tree', problem: `${plain(nested)} is a repository of its own, whose files no patch of the product holds` }
      : setAside({ instance, productRoot, head, changed, recorded: paths, patch, found: [patch], finish: true });
    need(out.state !== 'in-tree', `${ticket.id} could not be saved whole and taken out of the work tree (${some(paths, 3)}): ${out.problem}. The batch record stays${entries.length ? `; already saved: ${entries.map(entry => `${entry.ticket} ${entry.patch}`).join(', ')}` : ''}. Remove that cause, then run the same abort again: it goes on from what is saved`);
    if (out.state === 'patch') entries.push({ ticket: ticket.id, state: 'patch', patch, ...resumeOf({ instance, productRoot, ticket, patch }) });
  }
  const advice = patchAdvice(entries), next = [advice.ready, advice.refused,
    shared.length ? `These files are shared by two tickets, and all of the change is in the patch of the one that follows: ${shared.map(entry => `${plain(entry.path)} (of ${entry.owner} and ${entry.follower}) in the patch of ${entry.follower}`).join(', ')}` : '',
    outside.length ? `These changed paths are no ticket's work and were left as they are: ${some(outside, 10)}; commit or discard them by hand, or start the next batch as is` : ''].filter(Boolean);
  return { tickets: entries, shared, outside, next: next.join('. '), said: entries.length ? `saved as patches, out of the work tree: ${entries.map(entry => `${entry.ticket} ${entry.patch}`).join(', ')}` : 'no ticket had work in the work tree' };
}
