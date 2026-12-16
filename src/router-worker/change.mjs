import { readFileSync, lstatSync, realpathSync } from 'node:fs';
import { join, posix, sep } from 'node:path';
import { digest } from '../loop/contracts.mjs';
import { gitRun, readLease } from './lease.mjs';
import { BATCH_FILE } from './batch.mjs';
import { searchable, secretName, binary, scopeOf } from './search.mjs';
import { relativePath } from './review-triggers.mjs';

// The diff form of the search (write-boundary.md, "The search"): what the open batch changed since the commit it opened at,
// for a checker that has no Git. It shows nothing the search would not read, on either side of a path.
const MAX_PATHS = 500, MAX_LINES = 400, MAX_CHARS = 300, MAX_BYTES = 1024 * 1024;
export const DIFF_USAGE = 'usage: rw-search.mjs diff [\'<path or glob>\' ...]; it takes no revision and no option';
const DIFF = ['-c', 'core.quotePath=false', '--literal-pathspecs', 'diff', '--no-ext-diff', '--no-textconv', '--no-color', '--no-renames'];
const MARKS = { untracked: 'untracked: read it with Read', link: 'link: no hunks', submodule: 'submodule: no hunks', oversized: 'over 1 MiB: no hunks', binary: 'binary: no hunks', unreadable: 'unreadable: no hunks',
  preexisting: 'changed before the batch opened: no hunks' };

// `{ words, scopes }` or `{ usage }`: a word that could be a Git option or a revision is refused.
export function parseDiffArgs(words) {
  const bad = words.find(word => word.startsWith('-') || /[~^]|@\{/.test(word) || (!relativePath(word) && word !== '.'));
  return bad === undefined ? { words, scopes: words.map(scopeOf) } : { usage: `${bad} is not a path or glob relative to the product root. ${DIFF_USAGE}` };
}

const unavailable = why => ({ unavailable: `The diff is unavailable: ${why}. A clause that needs the change stays unproven.` });
// The commit the open batch of this product started at, through the lease and the sealed batch record it names.
export function batchBase(root) {
  const held = readLease({ productRoot: root });
  if (held.status !== 'held') return unavailable(held.status === 'free' ? 'no batch is open for this product' : 'the lock on the product cannot be read');
  if (held.lease.commandPid !== undefined) return unavailable('no batch is open for this product; a command holds its lock');
  let record = null;
  try { record = JSON.parse(readFileSync(join(held.lease.teamRoot, BATCH_FILE), 'utf8')); } catch { /* judged below */ }
  const { digest: sealed, ...body } = record && typeof record === 'object' ? record : {};
  if (!sealed || sealed !== digest(body) || body.stage !== 'batch-open' || body.productRoot !== root || body.lease !== held.lease.digest) return unavailable('the record of the open batch cannot be verified');
  if (!/^[0-9a-f]{40,64}$/.test(body.productHead ?? '')) return unavailable('the batch opened on a repository with no commit');
  const head = gitRun(root, ['rev-parse', '--verify', '-q', 'HEAD^{commit}']);
  return head.status === 0 && head.stdout.trim() === body.productHead ? { base: body.productHead, preexisting: Array.isArray(body.preexisting) ? body.preexisting : [] } : unavailable('HEAD is no longer the commit the batch opened at');
}

function run(root, args) {
  const ran = gitRun(root, args);
  if (ran.status !== 0 || ran.error) throw Error(`git ${args.find(arg => !arg.startsWith('-') && !arg.includes('='))} failed`);
  return ran.stdout;
}
const nul = text => text.split('\0').filter(Boolean);
// Paths changed from `base` to the work tree, staged and unstaged, then untracked ones Git does not ignore, sorted.
function changesOf(root, base) {
  const listed = nul(run(root, [...DIFF, '--name-status', '-z', base, '--'])), found = new Map();
  for (let i = 0; i + 1 < listed.length; i += 2) found.set(listed[i + 1], { status: listed[i] === 'A' ? 'added' : listed[i] === 'D' ? 'deleted' : 'modified' });
  for (const path of nul(run(root, ['ls-files', '-o', '--exclude-standard', '-z']))) if (!found.has(path)) found.set(path, { status: 'added', untracked: true });
  return [...found].map(([path, change]) => ({ path, ...change })).sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
}
// Every path of the base tree with its mode, object and size.
function treeOf(root, base) {
  return new Map(nul(run(root, ['ls-tree', '-r', '-l', '-z', base])).map(line => { const at = line.indexOf('\t'), path = line.slice(at + 1), [mode, , object, size] = line.slice(0, at).split(/ +/); return [path, { mode, object, size: Number(size) }]; }));
}

const nameOk = path => !secretName(path) && !/[\x00-\x1f\x7f]/.test(path);
// A base-side link counts only when its target is a regular file of the base tree with an eligible name.
function baseOk(root, path, tree) {
  const entry = tree.get(path);
  if (!entry || entry.mode !== '120000') return true;
  const text = run(root, ['cat-file', 'blob', entry.object]), target = posix.normalize(posix.join(posix.dirname(path), text));
  return !text.startsWith('/') && !target.startsWith('../') && nameOk(target) && /^100/.test(tree.get(target)?.mode ?? '');
}
// The current side: absent, or listed by the search and, for a link, pointing at a file the search lists.
function currentOk(root, path, eligible) {
  const stat = lstatSync(join(root, path), { throwIfNoEntry: false });
  if (!stat) return true;
  if (!eligible.has(path)) return false;
  if (!stat.isSymbolicLink()) return true;
  try { const real = realpathSync(join(root, path)); return real.startsWith(root + sep) && eligible.has(real.slice(root.length + 1).split(sep).join('/')) && lstatSync(real).isFile(); } catch { return false; }
}

function currentKind(root, path) {
  const stat = lstatSync(join(root, path), { throwIfNoEntry: false });
  if (!stat) return 'text';
  if (stat.isSymbolicLink()) return 'link';
  if (stat.isDirectory()) return 'submodule';
  if (!stat.isFile()) return 'unreadable';
  if (stat.size > MAX_BYTES) return 'oversized';
  try { return binary(root, path) ? 'binary' : 'text'; } catch { return 'unreadable'; }
}
function kindOf(root, change, tree) {
  if (change.untracked) return 'untracked';
  const entry = tree.get(change.path), base = !entry ? 'text' : entry.mode === '120000' ? 'link' : entry.mode === '160000' ? 'submodule' : entry.size > MAX_BYTES ? 'oversized' : 'text';
  return base !== 'text' ? base : currentKind(root, change.path);
}
// The hunks of one text path, from the first @@ on; null when Git finds the file binary.
function hunksOf(root, base, path) {
  const lines = run(root, [...DIFF, '--unified=2', base, '--', path]).split('\n');
  if (lines.some(line => line.startsWith('Binary files '))) return null;
  const first = lines.findIndex(line => line.startsWith('@@'));
  return first < 0 ? [] : lines.slice(first).filter((line, i, all) => line || i < all.length - 1);
}

const clip = line => line.slice(0, MAX_CHARS);
// The lines to print: header, inventory, what was left out, then hunks, each cap said in a line.
// `preexisting`: the paths a batch started as it found the product records as changed before it opened; no ticket holds one.
export function changeLines({ root, base, preexisting = [], words = [], scopes = [] }) {
  const tree = treeOf(root, base), eligible = new Set(searchable(root));
  const inScope = changesOf(root, base).filter(({ path }) => !scopes.length || scopes.some(scope => scope(path)));
  const kept = inScope.filter(({ path }) => nameOk(path) && baseOk(root, path, tree) && currentOk(root, path, eligible));
  const shown = kept.slice(0, MAX_PATHS).map(change => ({ ...change, kind: preexisting.includes(change.path) ? 'preexisting' : kindOf(root, change, tree) }));
  const withHunks = shown.map(change => change.kind !== 'text' ? change : (hunks => hunks ? { ...change, hunks } : { ...change, kind: 'binary' })(hunksOf(root, base, change.path)));
  const scope = words.length ? words.map(word => `'${word}'`).join(' ') : 'every eligible path';
  const header = `The change of the whole batch so far (all its tickets: a change is not attributed to a ticket), from ${base.slice(0, 12)}, the commit the batch opened at, to the work tree, staged and unstaged; scope: ${scope}.`;
  const inventory = withHunks.map(({ status, path, kind }) => clip(`${status} ${path}${MARKS[kind] ? ` (${MARKS[kind]})` : ''}`));
  const patch = withHunks.filter(change => change.hunks?.length).flatMap(({ path, hunks }) => [`diff ${path}`, ...hunks]).map(clip);
  return [header, ...(kept.length ? inventory : ['No path changed.']),
    ...(kept.length > MAX_PATHS ? [`${kept.length - MAX_PATHS} more paths not shown: narrow the paths`] : []),
    ...(inScope.length > kept.length ? [`${inScope.length - kept.length} paths left out: a secret-looking name, an ignored file or a link to one; neither name nor content is shown`] : []),
    ...patch.slice(0, MAX_LINES), ...(patch.length > MAX_LINES ? [`${patch.length - MAX_LINES} more lines not shown: narrow the paths`] : [])];
}

// `{ exit, out }`: exit 0 with a diff or the line that says why there is none, 2 for a usage error.
export function runDiff({ cwd, argv }) {
  const query = parseDiffArgs(argv);
  if (query.usage) return { exit: 2, out: `${query.usage}\n` };
  let root;
  try { root = realpathSync(cwd); } catch { return { exit: 2, out: 'run the search from the product root, a Git work tree\n' }; }
  let found;
  try { found = batchBase(root); } catch { found = unavailable('the product root is not a Git work tree with an open batch'); }
  if (found.unavailable) return { exit: 0, out: `${found.unavailable}\n` };
  try { return { exit: 0, out: `${changeLines({ root, base: found.base, preexisting: found.preexisting, ...query }).join('\n')}\n` }; }
  catch (error) { return { exit: 0, out: `${unavailable(`Git could not compare the work tree (${error.message})`).unavailable}\n` }; }
}
