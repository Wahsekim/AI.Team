import { readFileSync, writeFileSync, mkdirSync, readdirSync, lstatSync, realpathSync, symlinkSync, readlinkSync, chmodSync, rmSync, existsSync, openSync, fstatSync, statSync, closeSync, constants } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join, relative, dirname, resolve, isAbsolute, sep } from 'node:path';
import { digest, bytesDigest } from '../loop/contracts.mjs';
import { LISTING, LISTING_BYTES, searchableOf, secretName } from './search.mjs';
import { gitEnv } from './lease.mjs';
import { KitError, causeOf, reading } from './kit-error.mjs';
import { checkBytes, matchedTexts, maskOf } from './external-disclosure.mjs';
import { fold } from './batch-form.mjs';

// ADR 0012 decision 19: the read-only snapshot of the product, the only project content the external reviewer can read.
// Its file set is the workers' search set; the link rule, .git, the team root, the client's discovery folders and the files
// decision 20's check flags are its own. `leftOut` names each discovery or flagged path, by path and reason, never content;
// `unheld`, each other path Git listed that it does not hold, with the cause.
export const CONTROL = /[\x00-\x1f\x7f]/;
// Names are compared as `fold` gives them: the product may sit on a volume that finds `.Codex` as `.codex`, and a composed
// name as its decomposed form.
const discoveryName = path => { const [first, second] = fold(path).split('/'); return first === '.codex' || (first === '.agents' && second === 'skills'); };
const teamPrefixOf = (product, team) => { const rel = relative(product, team); return rel.startsWith('..') || isAbsolute(rel) ? null : rel.split(sep).join('/'); };
const underTeam = (prefix, path) => prefix !== null && (prefix === '' || path === prefix || path.startsWith(`${prefix}/`));
const NAME_RULES = [['secret-name', (prefix, path) => secretName(path)], ['control-character', (prefix, path) => CONTROL.test(path)],
  ['git-folder', (prefix, path) => path.split('/').includes('.git')], ['team-folder', underTeam]];
const excludedBy = (prefix, path) => NAME_RULES.find(([, excludes]) => excludes(prefix, path))?.[0] ?? null;

const kindOf = path => { try { return lstatSync(path, { throwIfNoEntry: false }); } catch { return undefined; } };

// The bytes of the regular file at `path` inside the product, read through one descriptor that is then checked to be that
// file: a link in any component, or a swap between the check and the read, gives null.
function insideBytes(product, path) {
  const absolute = join(product, path);
  let fd;
  try {
    fd = openSync(absolute, constants.O_RDONLY | constants.O_NOFOLLOW);
    const opened = fstatSync(fd);
    if (!opened.isFile()) return null;
    const bytes = readFileSync(fd), real = realpathSync.native(absolute), now = statSync(real);
    return real === absolute && now.ino === opened.ino && now.dev === opened.dev ? bytes : null;
  } catch { return null; } finally { if (fd !== undefined) closeSync(fd); }
}

// Each kind the disclosure check found in a file: its first lines and how many lines hold it, a bounded record.
const LINES_KEPT = 5;
const kindsOf = findings => [...new Set(findings.map(item => item.kind))].map(kind => { const lines = findings.filter(item => item.kind === kind).map(item => item.line); return { kind, lines: lines.slice(0, LINES_KEPT), count: lines.length }; });

function chmodTree(dir, mode) {
  for (const name of readdirSync(dir)) { const path = join(dir, name); if (lstatSync(path).isDirectory()) chmodTree(path, mode); }
  chmodSync(dir, mode);
}

// The workers' search set. What Git writes on its standard error is dropped, since it can hold a name the kit would mask.
function listedNow(product) {
  const run = spawnSync('git', ['-C', product, ...LISTING, '-z'], { encoding: 'utf8', maxBuffer: LISTING_BYTES, env: gitEnv(), stdio: ['ignore', 'pipe', 'ignore'] });
  const ended = run.error ? causeOf(run.error) : run.signal ? `stopped by ${run.signal}` : `exit ${run.status}`;
  if (run.error || run.status !== 0) throw new KitError(`Git did not list the product's files (${ended}); to see why, run in the product root: git ${LISTING.join(' ')}`);
  return searchableOf(run.stdout);
}

// `scanner`: the team's disclosure scanner, or null. A file it cannot check is left out and named in `scanErrors`.
export function makeSnapshot({ productRoot, teamRoot, dir, scanner = null }) {
  const product = realpathSync.native(productRoot), prefix = teamPrefixOf(product, realpathSync.native(teamRoot));
  mkdirSync(dir, { recursive: true });
  if (readdirSync(dir).length) throw new KitError(`The snapshot directory ${dir} is not empty`);
  const candidates = listedNow(product).filter(path => !excludedBy(prefix, path));
  const kinds = new Map(candidates.map(path => [path, kindOf(join(product, path))]));
  const leftOut = candidates.filter(path => discoveryName(path) && kinds.get(path)).map(path => ({ path, reason: 'discovery' }));
  const listed = candidates.filter(path => !discoveryName(path)), files = new Set(), entries = [], scanErrors = [], flagged = [], unheld = [];
  for (const path of listed) { const kind = kinds.get(path); if (!kind) unheld.push({ path, cause: 'absent' }); else if (!kind.isFile() && !kind.isSymbolicLink()) unheld.push({ path, cause: 'not-regular' }); }
  for (const path of listed.filter(item => kinds.get(item)?.isFile())) {
    // One read gives the bytes checked, copied and digested, so none of them can differ.
    const bytes = insideBytes(product, path);
    if (!bytes) { unheld.push({ path, cause: 'unread' }); continue; }
    const checked = checkBytes(bytes, { scanner });
    if (checked.scanner.result === 'error') { const { detail } = checked.scanner; scanErrors.push({ path, detail }); unheld.push({ path, cause: 'scan-error', detail }); continue; }
    if (!checked.clean) {
      leftOut.push({ path, reason: 'flagged', digest: bytesDigest(bytes), findings: kindsOf(checked.findings), ...(checked.scanner.result === 'finding' ? { scanner: true } : {}) });
      flagged.push(...textsOf(path, bytes)); continue;
    }
    const at = join(dir, path);
    mkdirSync(dirname(at), { recursive: true }); writeFileSync(at, bytes, { mode: 0o444 });
    entries.push({ path, digest: bytesDigest(bytes) }); files.add(path);
  }
  const linkTarget = path => {
    try { const real = realpathSync(join(product, path)), rel = relative(product, real).split(sep).join('/'); return files.has(rel) ? rel : null; } catch { return null; }
  };
  for (const path of listed.filter(item => kinds.get(item)?.isSymbolicLink())) {
    const target = linkTarget(path), at = join(dir, path);
    if (!target) { unheld.push({ path, cause: 'link-target' }); continue; }
    mkdirSync(dirname(at), { recursive: true }); symlinkSync(relative(dirname(at), join(dir, target)), at);
    entries.push({ path, link: target });
  }
  chmodTree(dir, 0o555);
  return sealed(dir, product, prefix, entries, { leftOut, scanErrors, unheld, values: { texts: flagged, lost: [] } });
}

// Beside each snapshot, never on it, so no record made from it holds them: the texts matched in its flagged files, each
// with its file; the entries of the flagged files whose texts are not known, each with its cause; and `sealedNames`, whether
// its names were recorded masked, when every text was known.
const textsOf = (path, bytes) => matchedTexts(bytes).map(text => ({ text, from: path }));
const flaggedOf = new WeakMap();
export const flaggedValues = snapshot => flaggedOf.get(snapshot) ?? { texts: [], lost: snapshot.leftOut.filter(entry => entry.reason === 'flagged').map(entry => ({ entry, cause: 'not-kept' })) };

function sealed(dir, product, prefix, entries, { leftOut = [], scanErrors = [], unheld = [], values }) {
  const byPath = (a, b) => (a.path < b.path ? -1 : 1), sorted = entries.sort(byPath), frozen = list => Object.freeze(list.map(entry => Object.freeze({ ...entry, ...(entry.findings ? { findings: frozen(entry.findings) } : {}) })));
  const snapshot = Object.freeze({ dir, productRoot: product, teamPrefix: prefix, files: frozen(sorted), leftOut: frozen([...leftOut].sort(byPath)), scanErrors: frozen(scanErrors), unheld: unheld && frozen([...unheld].sort(byPath)),
    digest: digest({ files: sorted.map(entry => [entry.path, entry.digest ?? `link:${entry.link}`]) }) });
  flaggedOf.set(snapshot, values);
  return snapshot;
}

// An entry as a record may keep it: a name that holds a forbidden text is masked, and known again by the digest of the name
// and of its `fold`, which no two names share as they can share a mask.
const nameDigest = path => bytesDigest(Buffer.from(path));
export function recordedName(entry, mask) {
  const path = mask(entry.path);
  return path === entry.path ? { ...entry } : { ...entry, path, pathDigest: nameDigest(entry.path), foldDigest: nameDigest(fold(entry.path)) };
}
const isNamed = (entry, path) => entry.pathDigest ? entry.pathDigest === nameDigest(path) : entry.path === path;
const isSpelled = (entry, path) => entry.pathDigest ? entry.foldDigest === nameDigest(fold(path)) : fold(entry.path) === fold(path);

// The product's paths whose name digest a masked entry holds, by that digest. Read from the folders and not from Git, which
// does not list a file it ignores since. A masked name is the raw one up to its first mask, so the search starts there.
function namesAgain(product, masked) {
  const wanted = new Set(masked.map(entry => entry.pathDigest)), names = new Map();
  const walk = folder => {
    let items;
    try { items = readdirSync(join(product, folder), { withFileTypes: true }); } catch { return; }
    for (const item of items) {
      if (names.size === wanted.size) return;
      const path = `${folder}${item.name}`;
      if (item.isDirectory()) { if (item.name !== '.git') walk(`${path}/`); } else if (wanted.has(nameDigest(path))) names.set(nameDigest(path), path);
    }
  };
  for (const folder of new Set(masked.map(({ path }) => path.slice(0, path.lastIndexOf('/', path.indexOf('[')) + 1)))) walk(folder);
  return names;
}

// The texts of each flagged file found again in the product, when it still holds the bytes the snapshot checked.
function valuesAgain(product, leftOut) {
  const flagged = leftOut.filter(entry => entry.reason === 'flagged'), texts = [], lost = [];
  const names = namesAgain(product, flagged.filter(entry => entry.pathDigest));
  for (const entry of flagged) {
    const path = entry.pathDigest ? names.get(entry.pathDigest) : entry.path, bytes = canonical(path) ? insideBytes(product, path) : null;
    if (bytes && bytesDigest(bytes) === entry.digest) texts.push(...textsOf(path, bytes));
    else lost.push({ entry, cause: path === undefined ? 'not-found' : bytes ? 'changed' : 'unread' });
  }
  return { texts, lost };
}

// The snapshot as its folder holds it now: each file's digest and each link's target, read from `dir`; `leftOut` and
// `unheld`, as the sealed manifest lists them (`unheld` null: an earlier kit sealed it without; an earlier kit's names are raw).
export function readSnapshot({ dir, productRoot, teamRoot, leftOut = [], unheld = [] }) {
  const product = realpathSync.native(productRoot), entries = [], values = { ...valuesAgain(product, leftOut), sealedNames: unheld !== null };
  const mask = maskOf({ flagged: values.texts, incomplete: values.lost.length > 0 });
  const walk = folder => {
    for (const name of readdirSync(folder)) {
      const at = join(folder, name), kind = lstatSync(at), path = relative(dir, at).split(sep).join('/');
      if (kind.isDirectory()) walk(at);
      else if (kind.isSymbolicLink()) {
        const raw = readlinkSync(at), link = relative(dir, resolve(dirname(at), raw)).split(sep).join('/');
        if (raw !== relative(dirname(at), join(dir, link))) throw new KitError(`The snapshot link ${mask(path)} is not the link makeSnapshot writes`);
        entries.push({ path, link });
      } else if (kind.isFile()) entries.push({ path, digest: bytesDigest(readFileSync(at)) });
      else throw new KitError(`The snapshot holds ${mask(path)}, a special file`);
    }
  };
  walk(dir);
  return sealed(dir, product, teamPrefixOf(product, realpathSync.native(teamRoot)), entries, { leftOut, unheld, values });
}

export function removeSnapshot(dir) {
  if (!existsSync(dir)) return;
  chmodTree(dir, 0o755);
  rmSync(dir, { recursive: true, force: true });
}

const leftOutAs = (snapshot, path) => snapshot.leftOut.find(entry => isNamed(entry, path)) ?? snapshot.leftOut.find(entry => isSpelled(entry, path));
const isLeftOut = (snapshot, path) => discoveryName(path) || leftOutAs(snapshot, path) !== undefined;
// One spelling per path, so Git and the file system cannot read a path the comparisons above do not see.
const canonical = path => typeof path === 'string' && !isAbsolute(path) && path.split('/').every(part => part && part !== '.' && part !== '..');

// Why a product path may not give the prompt evidence, or null when it may: its name is canonical and was not left out, and
// the snapshot holds it or it is gone from the product and its name is not one the snapshot excludes.
function outsideCause(snapshot, path) {
  if (!canonical(path)) return { cause: 'not-canonical' };
  if (discoveryName(path)) return { cause: 'discovery' };
  const entry = leftOutAs(snapshot, path);
  if (entry) return { ...entry, cause: entry.reason, respelled: !isNamed(entry, path) };
  if (snapshot.files.some(entry => entry.path === path)) return null;
  const present = reading(`${path} cannot be read`, () => lstatSync(join(snapshot.productRoot, path), { throwIfNoEntry: false })), rule = excludedBy(snapshot.teamPrefix, path);
  if (rule) return { cause: rule };
  if (!present) return null;
  return snapshot.unheld ? snapshot.unheld.find(item => isNamed(item, path)) ?? { cause: 'not-listed' } : { cause: 'not-recorded' };
}
export const eligible = (snapshot, path) => outsideCause(snapshot, path) === null;

const linesSaid = ({ kind, lines, count }) => `${kind} (line${count > 1 ? 's' : ''} ${lines.join(', ')}${count > lines.length ? ` and ${count - lines.length} more` : ''})`;
// What flagged a file left out: each kind with its lines in that file, never the text.
const flaggedFor = ({ findings = [], scanner }) => [...findings.map(linesSaid), ...(scanner ? ['the team\'s scanner flagged it, which gives no kind or line'] : [])].join(', ') || 'no kind or line was recorded';
const CAUSES = {
  'not-canonical': () => 'the path is not written in its one canonical form, relative to the product root',
  discovery: () => 'it is in a configuration folder of the reviewer\'s client (.codex or .agents/skills at the product root)',
  flagged: entry => `${entry.respelled ? 'it was named here in another case or Unicode form, and ' : ''}the disclosure check flagged it: ${flaggedFor(entry)}`,
  'secret-name': () => 'its name looks like a secret (an environment file, a key or a credentials file)',
  'control-character': () => 'its name holds a control character',
  'git-folder': () => 'it is in a .git folder',
  'team-folder': () => 'it is in the team folder',
  absent: () => 'it was not in the product when the snapshot was made',
  'not-regular': () => 'it is not a regular file or a link',
  unread: () => 'it could not be read as a regular file of the product when the snapshot was made',
  'scan-error': ({ detail }) => `the team's scanner could not check it: ${detail}`,
  'link-target': () => 'it is a link whose target is not a file of the snapshot',
  'not-listed': () => 'the product\'s file listing (tracked files, and untracked ones Git does not ignore) did not give this name when the snapshot was made',
  'not-recorded': () => 'the snapshot holds no record of why',
};
export function whyOutside(snapshot, path) { const found = outsideCause(snapshot, path); return found && CAUSES[found.cause](found); }
// A path the snapshot has a record of is shown as recorded, not as given: the mask may know less than when it was sealed.
const recordedAs = (snapshot, entry, mask) => flaggedValues(snapshot).sealedNames ? entry.path : mask(entry.path);
function shownName(snapshot, path, mask) {
  const entry = leftOutAs(snapshot, path) ?? snapshot.unheld?.find(item => isNamed(item, path));
  return entry ? recordedAs(snapshot, entry, mask) : mask(path);
}
export const withCauses = (snapshot, paths, mask) => paths.map(path => `${shownName(snapshot, path, mask)} (${whyOutside(snapshot, path)})`).join(', ');

const CAUSES_SHOWN = 5;
// The flagged file `path` a text comes from, as a refusal names it.
export const flaggedSource = (snapshot, path, mask) => `${shownName(snapshot, path, mask)}, left out as flagged: ${flaggedFor(leftOutAs(snapshot, path))}`;
const LOST = { changed: 'its content changed since the snapshot', unread: 'it is gone or cannot be read as a regular file',
  'not-found': 'no file of the product has its name any more: it is gone, was renamed, or is in a folder that cannot be listed', 'not-kept': 'its texts were not kept' };
export const lostCauses = (snapshot, mask) => flaggedValues(snapshot).lost.slice(0, CAUSES_SHOWN).map(({ entry, cause }) => `${recordedAs(snapshot, entry, mask)} (${LOST[cause]})`).join(', ');
const COUNTED = { flagged: 'flagged by the disclosure check', discovery: 'in a configuration folder of the reviewer\'s client', 'not-canonical': 'not in canonical form' };
// The first of `paths`, each one `leftOutChanged` gave, with its cause, then how many more there are of each cause.
export function leftOutCauses(snapshot, paths, mask) {
  const rest = paths.slice(CAUSES_SHOWN).map(path => outsideCause(snapshot, path).cause), count = cause => rest.filter(item => item === cause).length;
  const more = Object.keys(COUNTED).filter(count).map(cause => `${count(cause)} ${COUNTED[cause]}`).join(', ');
  return `${withCauses(snapshot, paths.slice(0, CAUSES_SHOWN), mask)}${rest.length ? `, and ${rest.length} more: ${more}` : ''}`;
}

// The paths a ticket of the batch changed (old and new names of a rename included) that the snapshot left out, by `fold`.
export const leftOutChanged = (snapshot, changedPaths) => [...new Set(changedPaths.filter(path => typeof path === 'string' && isLeftOut(snapshot, path)))];
