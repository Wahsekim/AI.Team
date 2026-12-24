import { readFileSync, writeFileSync, mkdirSync, readdirSync, lstatSync, realpathSync, symlinkSync, readlinkSync, chmodSync, rmSync, existsSync, openSync, fstatSync, statSync, closeSync, constants } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join, relative, dirname, resolve, isAbsolute, sep } from 'node:path';
import { digest, bytesDigest } from '../loop/contracts.mjs';
import { LISTING, LISTING_BYTES, searchableOf, secretName } from './search.mjs';
import { gitEnv } from './lease.mjs';
import { KitError, causeOf, reading } from './kit-error.mjs';
import { maskOf } from './external-disclosure.mjs';
import { fold } from './batch-form.mjs';

// ADR 0012 decision 19: the read-only snapshot of the product, the only project content the external reviewer can read.
// Its file set is the workers' search set; the link rule, .git, the team root and the client's discovery folders are its own.
// `leftOut` names each discovery path, never content; `unheld`, each other path Git listed that it does not hold, with the cause.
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

export function makeSnapshot({ productRoot, teamRoot, dir }) {
  const product = realpathSync.native(productRoot), prefix = teamPrefixOf(product, realpathSync.native(teamRoot));
  mkdirSync(dir, { recursive: true });
  if (readdirSync(dir).length) throw new KitError(`The snapshot directory ${dir} is not empty`);
  const candidates = listedNow(product).filter(path => !excludedBy(prefix, path));
  const kinds = new Map(candidates.map(path => [path, kindOf(join(product, path))]));
  const leftOut = candidates.filter(path => discoveryName(path) && kinds.get(path)).map(path => ({ path, reason: 'discovery' }));
  const listed = candidates.filter(path => !discoveryName(path)), files = new Set(), entries = [], unheld = [];
  for (const path of listed) { const kind = kinds.get(path); if (!kind) unheld.push({ path, cause: 'absent' }); else if (!kind.isFile() && !kind.isSymbolicLink()) unheld.push({ path, cause: 'not-regular' }); }
  for (const path of listed.filter(item => kinds.get(item)?.isFile())) {
    // One read gives the bytes copied and digested, so they cannot differ.
    const bytes = insideBytes(product, path);
    if (!bytes) { unheld.push({ path, cause: 'unread' }); continue; }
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
  return sealed(dir, product, prefix, entries, { leftOut, unheld });
}

function sealed(dir, product, prefix, entries, { leftOut, unheld }) {
  const byPath = (a, b) => (a.path < b.path ? -1 : 1), sorted = entries.sort(byPath), frozen = list => Object.freeze(list.map(entry => Object.freeze({ ...entry })));
  return Object.freeze({ dir, productRoot: product, teamPrefix: prefix, files: frozen(sorted), leftOut: frozen([...leftOut].sort(byPath)), unheld: unheld && frozen([...unheld].sort(byPath)),
    digest: digest({ files: sorted.map(entry => [entry.path, entry.digest ?? `link:${entry.link}`]) }) });
}

// An entry as a record may keep it: a name that holds an absolute path is masked, and known again by the digest of the name
// and of its `fold`, which no two names share as they can share a mask.
const nameDigest = path => bytesDigest(Buffer.from(path));
export function recordedName(entry, mask) {
  const path = mask(entry.path);
  return path === entry.path ? { ...entry } : { ...entry, path, pathDigest: nameDigest(entry.path), foldDigest: nameDigest(fold(entry.path)) };
}
const isNamed = (entry, path) => entry.pathDigest ? entry.pathDigest === nameDigest(path) : entry.path === path;
const isSpelled = (entry, path) => entry.pathDigest ? entry.foldDigest === nameDigest(fold(path)) : fold(entry.path) === fold(path);

// The snapshot as its folder holds it now: each file's digest and each link's target, read from `dir`; `leftOut` and
// `unheld`, as the sealed manifest lists them (`unheld` null: an earlier kit sealed it without; an earlier kit's names are raw).
export function readSnapshot({ dir, productRoot, teamRoot, leftOut = [], unheld = [] }) {
  const product = realpathSync.native(productRoot), entries = [], mask = maskOf([product, dir]);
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
  return sealed(dir, product, teamPrefixOf(product, realpathSync.native(teamRoot)), entries, { leftOut, unheld });
}

export function removeSnapshot(dir) {
  if (!existsSync(dir)) return;
  chmodTree(dir, 0o755);
  rmSync(dir, { recursive: true, force: true });
}

const leftOutAs = (snapshot, path) => snapshot.leftOut.find(entry => isNamed(entry, path)) ?? snapshot.leftOut.find(entry => isSpelled(entry, path));
// One spelling per path, so Git and the file system cannot read a path the comparisons above do not see.
const canonical = path => typeof path === 'string' && !isAbsolute(path) && path.split('/').every(part => part && part !== '.' && part !== '..');

// Why a product path may not give the prompt evidence, or null when it may: its name is canonical and was not left out, and
// the snapshot holds it or it is gone from the product and its name is not one the snapshot excludes.
function outsideCause(snapshot, path) {
  if (!canonical(path)) return { cause: 'not-canonical' };
  if (discoveryName(path)) return { cause: 'discovery' };
  const entry = leftOutAs(snapshot, path);
  if (entry) return { cause: entry.reason };
  if (snapshot.files.some(entry => entry.path === path)) return null;
  const present = reading(`${path} cannot be read`, () => lstatSync(join(snapshot.productRoot, path), { throwIfNoEntry: false })), rule = excludedBy(snapshot.teamPrefix, path);
  if (rule) return { cause: rule };
  if (!present) return null;
  return snapshot.unheld ? snapshot.unheld.find(item => isNamed(item, path)) ?? { cause: 'not-listed' } : { cause: 'not-recorded' };
}
export const eligible = (snapshot, path) => outsideCause(snapshot, path) === null;

// `flagged` and `scan-error` stand only in a manifest an earlier kit sealed.
const CAUSES = {
  'not-canonical': 'the path is not written in its one canonical form, relative to the product root',
  discovery: 'it is in a configuration folder of the reviewer\'s client (.codex or .agents/skills at the product root)',
  flagged: 'the disclosure check of an earlier kit flagged it',
  'secret-name': 'its name looks like a secret (an environment file, a key or a credentials file)',
  'control-character': 'its name holds a control character',
  'git-folder': 'it is in a .git folder',
  'team-folder': 'it is in the team folder',
  absent: 'it was not in the product when the snapshot was made',
  'not-regular': 'it is not a regular file or a link',
  unread: 'it could not be read as a regular file of the product when the snapshot was made',
  'scan-error': 'the team\'s scanner could not check it for an earlier kit',
  'link-target': 'it is a link whose target is not a file of the snapshot',
  'not-listed': 'the product\'s file listing (tracked files, and untracked ones Git does not ignore) did not give this name when the snapshot was made',
  'not-recorded': 'the snapshot holds no record of why',
};
export function whyOutside(snapshot, path) { const found = outsideCause(snapshot, path); return found && CAUSES[found.cause]; }
// A path the snapshot has a record of is shown as recorded, not as given.
function shownName(snapshot, path, mask) {
  const entry = leftOutAs(snapshot, path) ?? snapshot.unheld?.find(item => isNamed(item, path));
  return mask(entry ? entry.path : path);
}
export const withCauses = (snapshot, paths, mask) => paths.map(path => `${shownName(snapshot, path, mask)} (${whyOutside(snapshot, path)})`).join(', ');

const CAUSES_SHOWN = 5;
const COUNTED = { discovery: 'in a configuration folder of the reviewer\'s client', 'not-canonical': 'not in canonical form' };
// The first of `paths`, each one `leftOutChanged` gave, with its cause, then how many more there are of each cause.
export function leftOutCauses(snapshot, paths, mask) {
  const rest = paths.slice(CAUSES_SHOWN).map(path => outsideCause(snapshot, path).cause), count = cause => rest.filter(item => item === cause).length;
  const more = Object.keys(COUNTED).filter(count).map(cause => `${count(cause)} ${COUNTED[cause]}`).join(', ');
  return `${withCauses(snapshot, paths.slice(0, CAUSES_SHOWN), mask)}${rest.length ? `, and ${rest.length} more: ${more}` : ''}`;
}

// The paths a ticket of the batch changed (old and new names of a rename included) that a snapshot leaves out, by `fold`.
export const leftOutChanged = changedPaths => [...new Set(changedPaths.filter(path => typeof path === 'string' && discoveryName(path)))];
