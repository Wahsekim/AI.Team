import { readFileSync, writeFileSync, mkdirSync, readdirSync, lstatSync, realpathSync, symlinkSync, readlinkSync, chmodSync, rmSync, existsSync, openSync, fstatSync, statSync, closeSync, constants } from 'node:fs';
import { join, relative, dirname, resolve, isAbsolute, sep } from 'node:path';
import { digest, bytesDigest } from '../loop/contracts.mjs';
import { searchable, secretName } from './search.mjs';
import { checkBytes, matchedTexts } from './external-disclosure.mjs';
import { fold } from './batch-form.mjs';

// ADR 0012 decision 19: the read-only snapshot of the product, the only project content the external reviewer can read.
// Its file set is the workers' search set; the link rule, .git, the team root, the client's discovery folders and the files
// decision 20's check flags are its own. `leftOut` names each discovery or flagged path, by path and reason, never content.
export const CONTROL = /[\x00-\x1f\x7f]/;
// Names are compared as `fold` gives them: the product may sit on a volume that finds `.Codex` as `.codex`, and a composed
// name as its decomposed form.
const discoveryName = path => { const [first, second] = fold(path).split('/'); return first === '.codex' || (first === '.agents' && second === 'skills'); };
const teamPrefixOf = (product, team) => { const rel = relative(product, team); return rel.startsWith('..') || isAbsolute(rel) ? null : rel.split(sep).join('/'); };
const underTeam = (prefix, path) => prefix !== null && (prefix === '' || path === prefix || path.startsWith(`${prefix}/`));
const ownExcluded = (prefix, path) => secretName(path) || CONTROL.test(path) || path.split('/').includes('.git') || underTeam(prefix, path);
const nameExcluded = (prefix, path) => ownExcluded(prefix, path) || discoveryName(path);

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

// `scanner`: the team's disclosure scanner, or null. A file it cannot check is left out and named in `scanErrors`.
export function makeSnapshot({ productRoot, teamRoot, dir, scanner = null }) {
  const product = realpathSync.native(productRoot), prefix = teamPrefixOf(product, realpathSync.native(teamRoot));
  mkdirSync(dir, { recursive: true });
  if (readdirSync(dir).length) throw new Error(`The snapshot directory ${dir} is not empty`);
  const candidates = searchable(product).filter(path => !ownExcluded(prefix, path));
  const kinds = new Map(candidates.map(path => [path, kindOf(join(product, path))]));
  const leftOut = candidates.filter(path => discoveryName(path) && kinds.get(path)).map(path => ({ path, reason: 'discovery' }));
  const listed = candidates.filter(path => !discoveryName(path)), files = new Set(), entries = [], scanErrors = [], flagged = [];
  for (const path of listed.filter(item => kinds.get(item)?.isFile())) {
    // One read gives the bytes checked, copied and digested, so none of them can differ.
    const bytes = insideBytes(product, path);
    if (!bytes) continue;
    const checked = checkBytes(bytes, { scanner });
    if (checked.scanner.result === 'error') { scanErrors.push({ path, detail: checked.scanner.detail }); continue; }
    if (!checked.clean) { leftOut.push({ path, reason: 'flagged', digest: bytesDigest(bytes) }); flagged.push(...matchedTexts(bytes)); continue; }
    const at = join(dir, path);
    mkdirSync(dirname(at), { recursive: true }); writeFileSync(at, bytes, { mode: 0o444 });
    entries.push({ path, digest: bytesDigest(bytes) }); files.add(path);
  }
  const linkTarget = path => {
    try { const real = realpathSync(join(product, path)), rel = relative(product, real).split(sep).join('/'); return files.has(rel) ? rel : null; } catch { return null; }
  };
  for (const path of listed.filter(item => kinds.get(item)?.isSymbolicLink())) {
    const target = linkTarget(path), at = join(dir, path);
    if (!target) continue;
    mkdirSync(dirname(at), { recursive: true }); symlinkSync(relative(dirname(at), join(dir, target)), at);
    entries.push({ path, link: target });
  }
  chmodTree(dir, 0o555);
  return sealed(dir, product, prefix, entries, { leftOut, scanErrors, values: { texts: flagged, lost: [] } });
}

// Beside each snapshot, never on it, so no record made from it holds them: the texts matched in its flagged files, and
// the flagged files whose texts could not be found again.
const flaggedOf = new WeakMap();
export const flaggedValues = snapshot => flaggedOf.get(snapshot) ?? { texts: [], lost: snapshot.leftOut.filter(entry => entry.reason === 'flagged').map(entry => entry.path) };

function sealed(dir, product, prefix, entries, { leftOut = [], scanErrors = [], values }) {
  const byPath = (a, b) => (a.path < b.path ? -1 : 1), sorted = entries.sort(byPath), frozen = list => Object.freeze(list.map(entry => Object.freeze({ ...entry })));
  const snapshot = Object.freeze({ dir, productRoot: product, teamPrefix: prefix, files: frozen(sorted), leftOut: frozen([...leftOut].sort(byPath)), scanErrors: frozen(scanErrors),
    digest: digest({ files: sorted.map(entry => [entry.path, entry.digest ?? `link:${entry.link}`]) }) });
  flaggedOf.set(snapshot, values);
  return snapshot;
}

// The texts of each flagged file found again in the product, when it still holds the bytes the snapshot checked.
function valuesAgain(product, leftOut) {
  const texts = [], lost = [];
  for (const { path, reason, digest: checked } of leftOut.filter(entry => entry.reason === 'flagged')) {
    const bytes = canonical(path) ? insideBytes(product, path) : null;
    if (bytes && bytesDigest(bytes) === checked) texts.push(...matchedTexts(bytes)); else lost.push(path);
  }
  return { texts, lost };
}

// The snapshot as its folder holds it now: each file's digest and each link's target, read from `dir`; `leftOut`, as the
// sealed manifest lists it.
export function readSnapshot({ dir, productRoot, teamRoot, leftOut = [] }) {
  const product = realpathSync.native(productRoot), entries = [];
  const walk = folder => {
    for (const name of readdirSync(folder)) {
      const at = join(folder, name), kind = lstatSync(at), path = relative(dir, at).split(sep).join('/');
      if (kind.isDirectory()) walk(at);
      else if (kind.isSymbolicLink()) {
        const raw = readlinkSync(at), link = relative(dir, resolve(dirname(at), raw)).split(sep).join('/');
        if (raw !== relative(dirname(at), join(dir, link))) throw new Error(`The snapshot link ${path} is not the link makeSnapshot writes`);
        entries.push({ path, link });
      } else if (kind.isFile()) entries.push({ path, digest: bytesDigest(readFileSync(at)) });
      else throw new Error(`The snapshot holds ${path}, a special file`);
    }
  };
  walk(dir);
  return sealed(dir, product, teamPrefixOf(product, realpathSync.native(teamRoot)), entries, { leftOut, values: valuesAgain(product, leftOut) });
}

export function removeSnapshot(dir) {
  if (!existsSync(dir)) return;
  chmodTree(dir, 0o755);
  rmSync(dir, { recursive: true, force: true });
}

const isLeftOut = (snapshot, path) => discoveryName(path) || snapshot.leftOut.some(entry => fold(entry.path) === fold(path));
// One spelling per path, so Git and the file system cannot read a path the comparisons above do not see.
const canonical = path => typeof path === 'string' && !isAbsolute(path) && path.split('/').every(part => part && part !== '.' && part !== '..');

// Whether a product path may give the prompt evidence: its name is canonical and was not left out, and the snapshot holds
// it or it is gone from the product and its name is not one the snapshot excludes.
export function eligible(snapshot, path) {
  if (!canonical(path) || isLeftOut(snapshot, path)) return false;
  if (snapshot.files.some(entry => entry.path === path)) return true;
  return !lstatSync(join(snapshot.productRoot, path), { throwIfNoEntry: false }) && !nameExcluded(snapshot.teamPrefix, path);
}

// The paths a ticket of the batch changed (old and new names of a rename included) that the snapshot left out, by `fold`.
export const leftOutChanged = (snapshot, changedPaths) => [...new Set(changedPaths.filter(path => typeof path === 'string' && isLeftOut(snapshot, path)))];
