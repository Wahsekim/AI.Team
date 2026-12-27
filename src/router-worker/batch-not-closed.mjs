import { within } from './write-boundary.mjs';
import { changedPaths, contentOf } from './product-state.mjs';
import { plain } from './batch-files.mjs';

// The work in the product tree of a batch no after closed: whose it is, told by the frozen paths.

const some = (paths, most = 3) => `${paths.slice(0, most).map(plain).join(', ')}${paths.length > most ? ` and ${paths.length - most} more` : ''}`;

// Per ticket the changed paths it may write, or null when there are none. A path before found changed is no ticket's work.
// `all`: with the resumed paths that still hold what before applied.
export function unclosedWork({ productRoot, batch, all }) {
  const applied = all ? {} : Object.assign({}, ...batch.tickets.map(ticket => ticket.resume?.content ?? {})), now = contentOf(productRoot, Object.keys(applied));
  const changed = changedPaths(productRoot).filter(path => !batch.preexisting.includes(path) && (!Object.hasOwn(applied, path) || applied[path] !== now[path]));
  return batch.tickets.map(ticket => ({ id: ticket.id, paths: changed.filter(path => within(path, ticket.paths)) })).filter(({ paths }) => paths.length).map(({ id, paths }) => `${id} (${some(paths)})`).join(', ') || null;
}

export const refusalOf = (work, claimed) => `After has not closed this batch, and the product work tree holds work of its tickets, which nothing would name once the batch record is gone: ${work}. Nothing was changed. `
  + 'If the engine returned, run: rw-batch.mjs after <engine output> --instance <instance-root> --receipt, then abort again: the batch is then archived, and its run counted and settled. '
  + 'If the engine gave no usable output, or after refuses it, run: rw-batch.mjs abort --instance <instance-root> --not-closed "<reason>": the kit then saves nothing; the work stays in the work tree, named per ticket in the output, for you to save by hand; '
  + (claimed ? 'the batch is archived without a result, and its settlement is still due' : 'this run is then in no ledger of runs and is not metered');

export const leftInTree = (work, unread) => `Abort saved nothing and did not touch the product work tree. ${unread ? 'Its state could not be read, so the work of its tickets is not named' : work ? `The changed paths of each ticket are still there: ${work}. Save the work of each ticket by hand before the work tree is cleaned` : 'No ticket has a changed path there'}`;
