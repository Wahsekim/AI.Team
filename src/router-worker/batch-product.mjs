import { lstatSync, realpathSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { git, isRepositoryRoot } from './lease.mjs';
import { need } from './refusals.mjs';
import { fold, named } from './batch-form.mjs';
import { exists, plain } from './batch-files.mjs';
import { defaultBranches, changedPaths } from './product-state.mjs';

// What before checks of the product repository and of the files that a ticket names.

const IN_PROGRESS = ['index.lock', 'MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'BISECT_LOG', 'rebase-merge', 'rebase-apply'];

function checkProduct(product, startAsIs) {
  need(isRepositoryRoot(product), 'The product root is not the top of its own Git repository');
  const head = git(product, 'rev-parse', 'HEAD')?.trim(), branch = git(product, 'symbolic-ref', '--short', '-q', 'HEAD')?.trim();
  need(head, 'The product repository has no commit to start from');
  need(branch, 'The product repository is not on a branch; a batch works on a working branch');
  need(!defaultBranches(product).includes(branch), `The product repository is on its default branch (${branch}); create a working branch first`);
  const gitDir = git(product, 'rev-parse', '--absolute-git-dir')?.trim(), busy = IN_PROGRESS.filter(name => gitDir && exists(join(gitDir, name)));
  need(gitDir && !busy.length, `A Git operation is in progress in the product repository (${busy.join(', ')})`);
  const changed = changedPaths(product);
  need(!changed.length || startAsIs, `The product repository has uncommitted changes (${changed.slice(0, 10).join(', ')}${changed.length > 10 ? ', ...' : ''}); commit or discard them, or start as is`);
  return { head, branch, preexisting: changed };
}

// A move lands where nothing is, in a real folder of the product: a link would carry the file out of it. The native
// real path gives the case the file system stores, and the Unicode form, which may not be the ticket's composed one.
function landsInside(productRoot, path) {
  let folder = dirname(join(productRoot, path));
  while (!exists(folder)) folder = dirname(folder);
  return lstatSync(folder).isDirectory() && realpathSync.native(folder).normalize('NFC') === folder.normalize('NFC');
}
// Each path and folder Git tracks, by its folded form, with the spellings Git has for it.
export function trackedSpellings(entries) {
  const spellings = new Map();
  for (const entry of entries) entry.split('/').forEach((_, i, parts) => { const prefix = parts.slice(0, i + 1).join('/'), key = fold(prefix); spellings.set(key, (spellings.get(key) ?? new Set()).add(prefix)); });
  return spellings;
}
// Whether the file system folds case is read from what it does: .GIT reaching the repository's .git.
function productListings(productRoot) {
  const listed = git(productRoot, 'ls-files', '-z');
  need(listed !== null, 'The index of the product repository cannot be read');
  const [lower, upper] = ['.git', '.GIT'].map(name => lstatSync(join(productRoot, name), { throwIfNoEntry: false }));
  return { tracked: trackedSpellings(listed.split('\0').filter(Boolean)), names: folder => { try { return readdirSync(join(productRoot, folder)); } catch { return null; } },
    foldsCase: Boolean(lower && upper && lower.dev === upper.dev && lower.ino === upper.ino) };
}
// How the product spells `path` (a file, or a folder grant's folder), and which listing gave it; null when it is spelled so.
// Git reports a path, and after judges it, as Git spells it: Git decides each part it tracks, the disk only a part Git does not
// know. An exact name wins; a name in another case is the same file only where the file system folds case.
export function spelledIn(path, { tracked, names, foldsCase }) {
  if (!foldsCase) return null;
  const parts = path.split('/'), real = [], by = new Set();
  for (const part of parts) {
    const folder = real.join('/'), under = folder ? `${folder}/` : '';
    const known = [...(tracked.get(fold(under + part)) ?? [])].filter(entry => entry.startsWith(under)).map(entry => entry.slice(under.length));
    const listing = known.length ? known : names(folder) ?? [], exact = known.length ? other => other === part : other => other.normalize('NFC') === part.normalize('NFC');
    const name = listing.some(exact) ? part : listing.find(other => fold(other) === fold(part));
    if (name === undefined) break;
    if (name !== part) by.add(known.length ? 'Git' : 'the file system');
    real.push(name);
  }
  const spelled = [...real, ...parts.slice(real.length)].join('/');
  return spelled === path ? null : { spelled, by: [...by].join(' and ') };
}
function checkSpelling(product, ticket) {
  for (const named of [...ticket.paths, ...(ticket.expectedPaths ?? []), ...(ticket.moves ?? []).flatMap(move => [move.from, move.to]), ...(ticket.deletes ?? [])]) {
    const path = named.endsWith('/**') ? named.slice(0, -3) : named, spelling = spelledIn(path, product);
    need(spelling === null, `Ticket ${ticket.id} names ${plain(named)}, which the product spells ${plain(spelling?.spelled + named.slice(path.length))} (as ${spelling?.by} ${spelling?.by.includes(' and ') ? 'have' : 'has'} it): write it so, or after would find the work outside the ticket`);
  }
}
// The mode HEAD records at each of these paths; a path it does not hold as a file or a link is not in the map.
function headModes(productRoot, paths) {
  const listed = git(productRoot, '--literal-pathspecs', 'ls-tree', '-z', 'HEAD', '--', ...paths) ?? '';
  return new Map(listed.split('\0').filter(entry => /^\d{6} blob /.test(entry)).map(entry => [entry.slice(entry.indexOf('\t') + 1), entry.slice(0, 6)]));
}
// The paths whose index entry has assume-unchanged (a lowercase tag) or skip-worktree (S) set: git status is blind to them.
function hiddenFromGit(productRoot, paths) {
  const listed = git(productRoot, '--literal-pathspecs', 'ls-files', '-v', '-z', '--', ...paths);
  need(listed !== null, 'The index of the product repository cannot be read');
  return listed.split('\0').filter(entry => /^([a-z]|S) /.test(entry)).map(entry => entry.slice(2));
}
function checkFilesInProduct(productRoot, ticket) {
  const sources = [...(ticket.moves ?? []).map(move => move.from), ...(ticket.deletes ?? [])];
  if (!sources.length) return;
  const modes = headModes(productRoot, sources), untracked = sources.filter(path => !modes.has(path));
  need(!untracked.length, `Ticket ${ticket.id} moves or deletes ${plain(untracked[0])}, which is not a file tracked at the product's HEAD`);
  // A moved link could be reached through by a later path; git rm removes a link itself and never follows it.
  // The work tree is read too: the index can be told not to look at a path, which HEAD still records as a file.
  const linked = (ticket.moves ?? []).find(move => modes.get(move.from) === '120000' || lstatSync(join(productRoot, move.from), { throwIfNoEntry: false })?.isSymbolicLink());
  need(!linked, `Ticket ${ticket.id} moves ${plain(linked?.from)}, a symbolic link: a link is never moved in a batch, since a later path could reach through it out of the grant. Delete it, or move it outside a batch`);
  const hidden = hiddenFromGit(productRoot, named(ticket));
  need(!hidden.length, `Ticket ${ticket.id} moves or deletes ${plain(hidden[0])}, which Git is told not to look at (assume-unchanged or skip-worktree): what the work tree holds there is not what Git reports. Clear it with: git update-index --no-assume-unchanged --no-skip-worktree -- <path>`);
  const taken = (ticket.moves ?? []).map(move => move.to).filter(path => exists(join(productRoot, path)) || !landsInside(productRoot, path));
  need(!taken.length, `Ticket ${ticket.id} moves a file to ${plain(taken[0])}, which already exists or does not lie in a folder of the product (a link is not followed)`);
}

export { checkProduct, productListings, checkSpelling, hiddenFromGit, checkFilesInProduct };
