import { readFileSync, lstatSync, realpathSync } from 'node:fs';
import { join, posix, sep } from 'node:path';
import { digest } from '../loop/contracts.mjs';
import { gitRun, readLease } from './lease.mjs';
import { BATCH_FILE } from './batch-files.mjs';
import { secretName, binary, scopeOf } from './search.mjs';
import { relativePath } from './review-triggers.mjs';

// The diff form of the search (write-boundary.md, "The search"): what the open batch changed since the commit it opened at,
// for a checker that has no Git. It shows nothing the search would not read, on either side of a path.
const MAX_PATHS = 500, MAX_LINES = 400, MAX_CHARS = 300, MAX_BYTES = 1024 * 1024, MAX_SCOPE = 100, MAX_NAMED = 5, CUT = ' [cut]';
const HEAD = 40, CONTEXTS = [80, 40, 20, 10, 0], OVERFLOW_CONTEXT = 20, CLUSTERS = new Intl.Segmenter();
export const DIFF_USAGE = 'usage: rw-search.mjs diff [\'<path or glob>\' ...]; it takes no revision and no option';
const DIFF = ['-c', 'core.quotePath=false', '--literal-pathspecs', 'diff', '--no-ext-diff', '--no-textconv', '--no-color', '--no-renames'];
const MARKS = { untracked: 'untracked: read it with Read', link: 'link: no hunks', submodule: 'submodule: no hunks', oversized: 'over 1 MiB: no hunks', binary: 'binary: no hunks', unreadable: 'unreadable: no hunks',
  preexisting: 'changed before the batch opened: no hunks', copy: 'same content as a path left out: no hunks', flagged: 'index flag: its file is not compared, no hunks' };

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

function run(root, args, input) {
  const ran = gitRun(root, args, { input });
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

// Tracked paths whose index flag makes Git compare the index and not the file: an edit of one is in no comparison.
const flagged = root => nul(run(root, ['ls-files', '-v', '-z'])).filter(line => /^[a-zS] /.test(line)).map(line => line.slice(2));

// What stands at a path now; nothing when a file stands where one of its folders was.
const statOf = at => { try { return lstatSync(at, { throwIfNoEntry: false }); } catch (error) { if (error.code === 'ENOTDIR') return undefined; throw error; } };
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
  const stat = statOf(join(root, path));
  if (!stat) return true;
  if (!eligible.has(path)) return false;
  if (!stat.isSymbolicLink()) return true;
  try { const real = realpathSync(join(root, path)); return real.startsWith(root + sep) && eligible.has(real.slice(root.length + 1).split(sep).join('/')) && lstatSync(real).isFile(); } catch { return false; }
}

function currentKind(root, path) {
  const stat = statOf(join(root, path));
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
// Of `paths`, those whose content is that of a base file the search leaves out: a move or a copy of one.
function copiesOf(root, tree, paths) {
  const secret = new Set([...tree].filter(([path, entry]) => !nameOk(path) && /^100/.test(entry.mode)).map(([, entry]) => entry.object));
  const files = paths.filter(path => !path.startsWith('"') && statOf(join(root, path))?.isFile());
  if (!secret.size || !files.length) return new Set();
  const ids = run(root, ['hash-object', '--stdin-paths'], `${files.join('\n')}\n`).split('\n');
  return new Set(files.filter((_, i) => secret.has(ids[i])));
}
// The hunks of exactly this path, from the first @@ on: the pathspec also selects what lay under a folder of that name.
// null when Git finds the file binary, undefined when the part of this path cannot be told from the rest.
function hunksOf(root, base, path) {
  const lines = run(root, [...DIFF, '--unified=2', base, '--', path]).replace(/\n$/, '').split('\n'), parts = line => line.startsWith('diff --git ');
  const start = lines.indexOf(`diff --git a/${path} b/${path}`), next = lines.findIndex((line, i) => i > start && parts(line));
  if (start < 0) return lines.some(parts) ? undefined : [];
  const own = lines.slice(start + 1, next < 0 ? lines.length : next), first = own.findIndex(line => line.startsWith('@@'));
  return own.some(line => line.startsWith('Binary files ')) ? null : first < 0 ? [] : own.slice(first);
}

// The places a text may be cut at, around an index: the start of the character (grapheme) it falls in, and the end.
function boundsOf(text) {
  const clusters = CLUSTERS.segment(text);
  return { from: at => at <= 0 ? 0 : clusters.containing(at)?.index ?? text.length,
    to: at => { const found = clusters.containing(at); return !found ? text.length : found.index === at ? at : found.index + found.segment.length; } };
}
function countOf(text) { let count = 0; for (const _ of CLUSTERS.segment(text)) count += 1; return count; }
const cutHead = (line, room = MAX_CHARS) => line.length <= room ? line : `${line.slice(0, boundsOf(line).from(room - CUT.length))}${CUT}`;
// The added line that replaced each removed one before `limit`, by index: a run of removed lines pairs in order with as many added ones after it.
function pairsOf(lines, limit) {
  const pairs = [], after = (at, mark) => { while (lines[at]?.startsWith(mark)) at += 1; return at; };
  for (let at = 0; at < limit;) {
    const removed = at, end = after(removed, '-'), added = after(end, '\\'), next = after(added, '+'); // "\ No newline at end of file" stands between the two lines of a pair
    if (end - removed === next - added) for (let n = 0; removed + n < Math.min(end, limit); n += 1) pairs.push([removed + n, added + n]);
    at = Math.max(next, at + 1);
  }
  return pairs;
}
// Where two texts differ, as `[start, end]` in each: cell by cell when both have as many `|`, else from the first difference to the last.
function spansOf(before, after) {
  const cells = [before, after].map(text => text.split('|')), [olds, news] = cells[0].length === cells[1].length ? cells : [[before], [after]], spans = [[], []];
  let a = 0, b = 0;
  olds.forEach((old, n) => {
    const now = news[n], least = Math.min(old.length, now.length);
    if (old !== now) {
      let head = 0, tail = 0;
      while (head < least && old[head] === now[head]) head += 1;
      while (tail < least - head && old.at(-1 - tail) === now.at(-1 - tail)) tail += 1;
      spans[0].push([a + head, a + old.length - tail]); spans[1].push([b + head, b + now.length - tail]);
    }
    a += old.length + 1; b += now.length + 1;
  });
  return spans;
}
// The parts of a text to show, in order: its head and each span with its context, widened to whole characters; shared text no longer than its mark is shown.
function partsOf(text, spans, context) {
  const { from, to } = boundsOf(text), parts = [];
  for (const [start, end] of [[0, from(HEAD)], ...spans.map(([first, last]) => [from(first - context), to(last + context)])]) {
    const last = parts.at(-1);
    if (last && start - last[1] <= CUT.length + 1) parts.splice(-1, 1, [last[0], Math.max(last[1], end)]); else parts.push([start, end]);
  }
  const [start, end] = parts.at(-1);
  if (text.length - end <= CUT.length) parts.splice(-1, 1, [start, text.length]);
  return { text, parts, from };
}
const whole = ({ text, parts }) => `${parts.map(([start, end]) => text.slice(start, end)).join(`${CUT} `)}${parts.at(-1)[1] < text.length ? CUT : ''}`;
// The parts as far as they fit, for changed text wider than the room.
function clipped({ text, parts, from }, room) {
  const mark = count => ` [cut: ${count} characters not shown]`, total = countOf(text), budget = room - mark(total).length;
  let out = '', shown = 0;
  for (const [start, end] of parts) {
    const lead = out ? `${CUT} ` : '', stop = Math.min(end, from(Math.min(end, start + budget - out.length - lead.length)));
    if (stop > start) { out += lead + text.slice(start, stop); shown += countOf(text.slice(start, stop)); }
    if (stop < end) break;
  }
  return out + mark(total - shown);
}
// The first `limit` lines of one hunk text, each within the width: a line that was replaced is cut around what changed, any other at its head.
export function fitHunk(lines, limit = lines.length) {
  const room = MAX_CHARS - 1, out = lines.slice(0, limit).map(line => line.slice(0, 1) + cutHead(line.slice(1), room));
  for (const pair of pairsOf(lines, limit)) {
    const texts = pair.map(at => lines[at].slice(1)), wide = [0, 1].filter(side => texts[side].length > room);
    if (!wide.some(side => pair[side] < limit) || texts[0] === texts[1]) continue;
    const spans = spansOf(...texts), at = (side, context) => partsOf(texts[side], spans[side], context);
    const fits = (side, context) => whole(at(side, context)).length <= room;
    const shared = CONTEXTS.find(context => wide.every(side => fits(side, context)));
    for (const side of wide.filter(one => pair[one] < limit)) {
      const context = shared ?? CONTEXTS.find(own => fits(side, own));
      out[pair[side]] = lines[pair[side]][0] + (context === undefined ? clipped(at(side, OVERFLOW_CONTEXT), room) : whole(at(side, context)));
    }
  }
  return out;
}

// The lines to print: header, inventory, what was left out or is missing, then hunks; each cap and each cut is said in a line.
// `preexisting`: the paths a batch started as it found the product records as changed before it opened; no ticket holds one.
export function changeLines({ root, base, preexisting = [], words = [], scopes = [] }) {
  const tree = treeOf(root, base), eligible = new Set(nul(run(root, ['ls-files', '-co', '--exclude-standard', '-z'])).filter(nameOk));
  const within = path => !scopes.length || scopes.some(scope => scope(path));
  const inScope = changesOf(root, base).filter(({ path }) => within(path));
  const kept = inScope.filter(({ path }) => nameOk(path) && baseOk(root, path, tree) && currentOk(root, path, eligible));
  const copies = copiesOf(root, tree, kept.slice(0, MAX_PATHS).map(({ path }) => path)), inventory = [], patch = [];
  const unseen = flagged(root), flags = new Set(unseen);
  let more = 0, wide = 0;
  const counted = (line, cut) => { if (cut !== line) wide += 1; return cut; }, fit = (line, room) => counted(line, cutHead(line, room));
  for (const change of kept.slice(0, MAX_PATHS)) {
    const found = preexisting.includes(change.path) ? 'preexisting' : flags.has(change.path) ? 'flagged' : copies.has(change.path) ? 'copy' : kindOf(root, change, tree);
    const hunks = found === 'text' ? hunksOf(root, base, change.path) : [], kind = hunks === null ? 'binary' : hunks === undefined ? 'unreadable' : found;
    const name = `${change.status} ${change.path}`, mark = MARKS[kind] ? ` (${MARKS[kind]})` : '';
    inventory.push(`${fit(name, MAX_CHARS - mark.length)}${mark}`);
    if (!hunks?.length) continue;
    const left = MAX_LINES - patch.length, shown = left ? [fit(`diff ${change.path}`), ...fitHunk(hunks, left - 1).map((line, n) => counted(hunks[n], line))] : [];
    patch.push(...shown);
    more += 1 + hunks.length - shown.length;
  }
  const hidden = unseen.filter(path => within(path) && eligible.has(path)), listed = words.map(word => `'${word}'`).join(' ');
  const scope = !words.length ? 'every eligible path' : listed.length > MAX_SCOPE ? `${words.length} paths or globs` : listed;
  return [`The change of the whole batch so far (all its tickets: a change is not attributed to a ticket), from ${base.slice(0, 12)}, the commit the batch opened at, to the work tree, staged and unstaged; scope: ${scope}.`,
    ...(inScope.length ? inventory : [scopes.length ? 'No path changed in this scope.' : 'No path changed.']),
    ...(kept.length > MAX_PATHS ? [`${kept.length - MAX_PATHS} more paths not shown: narrow the paths`] : []),
    ...(inScope.length > kept.length ? [`${inScope.length - kept.length} paths left out: a secret-looking name, an ignored file or a link to one; neither name nor content is shown`] : []),
    ...(hidden.length ? [fit(`${hidden.length} tracked paths carry an index flag (assume-unchanged or skip-worktree) that hides an edit from this comparison; the diff is incomplete for them: ${hidden.slice(0, MAX_NAMED).join(', ')}${hidden.length > MAX_NAMED ? ', ...' : ''}`)] : []),
    ...patch, ...(more ? [`${more} more lines not shown: narrow the paths`] : []),
    ...(wide ? [`${wide} lines cut at ${MAX_CHARS} characters and marked${CUT}: read the file for the whole line. A replaced line (as many lines removed as added in one run) is cut around what changed:${CUT} there leaves out text both lines share, [cut: N characters not shown] changed text too`] : [])];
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
