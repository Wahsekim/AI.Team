import { readFileSync, rmSync, lstatSync, mkdtempSync, realpathSync, readdirSync } from 'node:fs';
import { join, resolve, relative, isAbsolute, sep } from 'node:path';
import { tmpdir } from 'node:os';
import { digest, bytesDigest } from '../loop/contracts.mjs';
import { git, gitRun } from './lease.mjs';
import { need } from './refusals.mjs';
import { plain } from './batch-files.mjs';

// What Git and the disk say of the product repository: its branches, changed paths, hooks, entries and operations in progress.

// A hook a batch planted runs at the PM's next commit, the kit's or one by hand.
export const HOOKS_FIRST = 'A commit by hand runs the repository\'s commit hooks as you: inspect the folder Git runs them from (git rev-parse --git-path hooks, git config core.hooksPath) and remove every hook the batch added or changed, before any commit by hand';
export const HOOKS_MOVED = `The repository's commit hooks were changed or moved since the batch opened. ${HOOKS_FIRST}`;

// The branches a batch never works on: every remote's default, the configured default, and the usual names.
export function defaultBranches(product) {
  const remotes = (git(product, 'for-each-ref', '--format=%(symref:short)', 'refs/remotes/*/HEAD') ?? '').split('\n').filter(Boolean).map(name => name.split('/').slice(1).join('/'));
  return [...new Set([...remotes, git(product, 'config', '--get', 'init.defaultBranch')?.trim(), 'main', 'master'].filter(Boolean))];
}
// Every path the work tree holds beyond HEAD, both sides of a rename, exactly as Git names them. Without the optional lock, status leaves the index file as it is.
export function changedPaths(product) {
  const status = git(product, '--no-optional-locks', 'status', '--porcelain', '-z', '--untracked-files=all');
  need(status !== null, 'The state of the product repository cannot be read');
  const fields = status.split('\0').filter(Boolean), paths = [];
  for (let i = 0; i < fields.length; i++) { paths.push(fields[i].slice(3)); if (/^[RC]/.test(fields[i]) || /^.[RC]/.test(fields[i])) paths.push(fields[++i]); }
  return [...new Set(paths)].sort();
}

// The repository's commit hooks: the folder Git runs them from, with links resolved, the paths inside the
// product a ticket must not write (the folder, and its parent when it is husky's `_` stub folder), and a
// digest of its files. Workers run as the PM's user: this finds a hook that was written or moved during a
// batch; it cannot find a hook that calls a script the worker edited.
export function hooksOf(product) {
  // Git itself says where it runs hooks from: the configured path, or the repository's own folder, also for a linked work tree.
  const configured = git(product, 'config', '--get', 'core.hooksPath')?.trim(), named = git(product, 'rev-parse', '--git-path', 'hooks')?.trim();
  let folder = named ? resolve(product, named) : null;
  try { folder = folder && realpathSync(folder); } catch { /* a folder that does not exist holds no hook */ }
  const inside = path => { const rel = relative(product, path); return rel && !rel.startsWith('..') && !isAbsolute(rel) ? rel.split(sep).join('/') : null; };
  const guarded = folder ? [inside(folder), folder.endsWith(`${sep}_`) ? inside(resolve(folder, '..')) : null, configured && !isAbsolute(configured) ? configured.replace(/\/+$/, '') : null].filter(Boolean) : [];
  let files = [];
  try { files = readdirSync(folder, { withFileTypes: true }).filter(entry => entry.isFile() || entry.isSymbolicLink()).map(entry => { try { return [entry.name, bytesDigest(readFileSync(join(folder, entry.name)))]; } catch { return [entry.name, null]; } }).sort(([a], [b]) => a.localeCompare(b)); } catch { /* no folder */ }
  return { configured: configured || null, guarded: [...new Set(guarded.filter(path => !path.startsWith('.git/') && path !== '.git'))], digest: digest({ configured: configured || null, files }) };
}
// The content of each path as it stands: a digest for a file, null for anything else.
export const contentOf = (product, paths) => Object.fromEntries(paths.map(path => {
  const stat = lstatSync(join(product, path), { throwIfNoEntry: false });
  return [path, stat?.isFile() ? bytesDigest(readFileSync(join(product, path))) : null];
}));
// What Git would record for each path: "<mode> <object id>", or null for a path it would not hold. `oidAt`: the field of the object id.
const entryLines = (text, oidAt) => Object.fromEntries(text.split('\0').filter(Boolean).map(line => { const tab = line.indexOf('\t'), fields = line.slice(0, tab).split(' '); return [line.slice(tab + 1), `${fields[0]} ${fields[oidAt]}`]; }));
const pick = (paths, found) => Object.fromEntries(paths.map(path => [path, found[path] ?? null]));
// Of the work tree, read by Git itself through an index of its own over `head`, so core.fileMode, core.symlinks and clean filters apply.
export function entriesOf(product, head, paths) {
  const dir = mkdtempSync(join(tmpdir(), 'rw-entries-')), env = { GIT_INDEX_FILE: join(dir, 'index') };
  try {
    // The whole index is listed and the paths picked from it: ls-files takes paths as arguments only, and a ticket may change more than a command line holds.
    const listed = () => gitRun(product, ['ls-files', '-s', '-z'], { env }), read = gitRun(product, ['read-tree', head], { env }), known = listed();
    // A path neither in the work tree nor in `head` matches nothing, which add refuses. The listing is parsed once, at the first missing path.
    let inHead = null;
    const addable = paths.filter(path => lstatSync(join(product, path), { throwIfNoEntry: false }) || Object.hasOwn(inHead ??= entryLines(known.stdout ?? '', 1), path));
    const added = addable.length ? gitRun(product, ['--literal-pathspecs', 'add', '-A', '--pathspec-from-file=-', '--pathspec-file-nul'], { env, input: addable.join('\0') }) : { status: 0 }, now = listed();
    need([read, known, added, now].every(step => step.status === 0 && !step.error), `What Git would record for ${paths.slice(0, 5).map(plain).join(', ')} could not be read`);
    return pick(paths, entryLines(now.stdout, 1));
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
// Of a commit's tree.
export function treeEntriesOf(product, sha, paths) {
  const listed = gitRun(product, ['ls-tree', '-r', '-z', sha]);
  need(listed.status === 0 && !listed.error, `The tree of commit ${plain(sha).slice(0, 8)} could not be read`);
  return pick(paths, entryLines(listed.stdout, 2));
}
export const IN_PROGRESS = ['index.lock', 'MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'BISECT_LOG', 'rebase-merge', 'rebase-apply'];
