import { readFileSync, writeFileSync, mkdirSync, readdirSync, lstatSync, realpathSync, symlinkSync, readlinkSync, chmodSync, rmSync, existsSync, openSync, fstatSync, statSync, closeSync, constants } from 'node:fs';
import { join, relative, dirname, resolve, isAbsolute, sep } from 'node:path';
import { digest, bytesDigest } from '../loop/contracts.mjs';
import { searchable, secretName } from './search.mjs';
import { builtInOfFile, runScanner } from './external-disclosure.mjs';

// ADR 0012 decision 19: the read-only snapshot of the product, the only project content the external reviewer can read.
// Its file set is the workers' search set; the link rule, .git and the team root are its own.
export const CONTROL = /[\x00-\x1f\x7f]/;
const teamPrefixOf = (product, team) => { const rel = relative(product, team); return rel.startsWith('..') || isAbsolute(rel) ? null : rel.split(sep).join('/'); };
const underTeam = (prefix, path) => prefix !== null && (prefix === '' || path === prefix || path.startsWith(`${prefix}/`));
const nameExcluded = (prefix, path) => secretName(path) || CONTROL.test(path) || path.split('/').includes('.git') || underTeam(prefix, path);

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

export function makeSnapshot({ productRoot, teamRoot, dir }) {
  const product = realpathSync.native(productRoot), prefix = teamPrefixOf(product, realpathSync.native(teamRoot));
  mkdirSync(dir, { recursive: true });
  if (readdirSync(dir).length) throw new Error(`The snapshot directory ${dir} is not empty`);
  const listed = searchable(product).filter(path => !nameExcluded(prefix, path));
  const kinds = new Map(listed.map(path => [path, kindOf(join(product, path))]));
  const files = new Set(listed.filter(path => kinds.get(path)?.isFile()));
  const linkTarget = path => {
    try { const real = realpathSync(join(product, path)), rel = relative(product, real).split(sep).join('/'); return files.has(rel) ? rel : null; } catch { return null; }
  };
  const entries = [];
  for (const path of listed) {
    const at = join(dir, path);
    if (files.has(path)) {
      // One read gives the bytes copied and the digest recorded, so the two cannot differ.
      const bytes = insideBytes(product, path);
      if (!bytes) continue;
      mkdirSync(dirname(at), { recursive: true }); writeFileSync(at, bytes, { mode: 0o444 });
      entries.push({ path, digest: bytesDigest(bytes) });
    } else if (kinds.get(path)?.isSymbolicLink()) {
      const target = linkTarget(path);
      if (!target) continue;
      mkdirSync(dirname(at), { recursive: true }); symlinkSync(relative(dirname(at), join(dir, target)), at);
      entries.push({ path, link: target });
    }
  }
  chmodTree(dir, 0o555);
  return sealed(dir, product, prefix, entries);
}

function sealed(dir, product, prefix, entries) {
  const sorted = entries.sort((a, b) => (a.path < b.path ? -1 : 1));
  return Object.freeze({ dir, productRoot: product, teamPrefix: prefix, files: Object.freeze(sorted.map(entry => Object.freeze(entry))),
    digest: digest({ files: sorted.map(entry => [entry.path, entry.digest ?? `link:${entry.link}`]) }) });
}

// The snapshot as its folder holds it now: each file's digest and each link's target, read from `dir` alone.
export function readSnapshot({ dir, productRoot, teamRoot }) {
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
  return sealed(dir, product, teamPrefixOf(product, realpathSync.native(teamRoot)), entries);
}

export function removeSnapshot(dir) {
  if (!existsSync(dir)) return;
  chmodTree(dir, 0o755);
  rmSync(dir, { recursive: true, force: true });
}

// Whether a product path may give the prompt evidence: the snapshot holds it, or it is gone from the product and its name
// is not one the snapshot excludes. A path on disk that the snapshot left out is not eligible.
export function eligible(snapshot, path) {
  if (snapshot.files.some(entry => entry.path === path)) return true;
  if (typeof path !== 'string' || !path || isAbsolute(path) || path.split('/').includes('..')) return false;
  return !lstatSync(join(snapshot.productRoot, path), { throwIfNoEntry: false }) && !nameExcluded(snapshot.teamPrefix, path);
}

// Decision 20: every snapshot file through the built-in check and the team's scanner, before anything is launched.
export function checkSnapshot(snapshot, { scanner = null } = {}) {
  const findings = [], scanned = [];
  for (const { path } of snapshot.files.filter(entry => entry.digest)) {
    const file = join(snapshot.dir, path);
    findings.push(...builtInOfFile(readFileSync(file)).map(found => ({ path, ...found })));
    if (scanner) scanned.push({ path, ...runScanner(scanner, file) });
  }
  return { findings, scanner: scanned, clean: !findings.length && scanned.every(entry => entry.result === 'clean') };
}
