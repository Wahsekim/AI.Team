import { execFileSync } from 'node:child_process';
import { lstatSync, openSync, readSync, closeSync, readFileSync, realpathSync } from 'node:fs';
import { join, sep } from 'node:path';
import { globOf, relativePath } from './review-triggers.mjs';
import { gitEnv } from './lease.mjs';

// The read-only search of a standing batch's exec and check workers (write-boundary.md, "The search"). It reads what Git
// shows in the product root and nothing that looks like a secret; its output lands in the worker's context, so it is capped.
export const SEARCH_SCRIPT = 'scripts/rw-search.mjs';
// A word a shell reads nothing in: bare (no leading =, which zsh expands), or single-quoted with no quote or control character inside.
export const BARE = '[A-Za-z0-9_\\/.+@%,:=-]+';
// diff takes paths and globs only: none of its words may start with - and read as an option.
export const SEARCH_WORDS = `(?:(?:grep|files)(?: +(?:(?!=)${BARE}|'[^'\\x00-\\x1f\\x7f]*'))*|diff(?: +(?:(?![=-])${BARE}|'(?!-)[^'\\x00-\\x1f\\x7f]*'))*)`;
// A reported command that is the search and nothing else: never verification evidence. The count engine (run-n-rounds.js) keeps the same expression.
export const IS_SEARCH = new RegExp(`^(?:cd (?:"[^"]+"|${BARE}) && )?node "[^"]*/scripts/rw-search\\.mjs" ${SEARCH_WORDS}$`);
export const isSearch = c => Boolean(c) && typeof c.command === 'string' && IS_SEARCH.test(c.command.trim());
const MAX_LINES = 200, MAX_PATHS = 500, MAX_CHARS = 300, MAX_BYTES = 1024 * 1024, SNIFF = 8000;
const FLAGS = { '-i': 'ignoreCase', '-l': 'pathsOnly', '-F': 'literal' };
export const USAGE = 'usage: rw-search.mjs grep [-i] [-l] [-F] \'<pattern>\' [\'<path or glob>\' ...] | rw-search.mjs files [\'<glob>\' ...] | rw-search.mjs diff [\'<path or glob>\' ...]';

// Read whatever Git says: an environment file (an example excepted), a key or key store, a credentials file.
const SECRET = /^(?:\.env(?:\..*)?|.*\.(?:pem|key|p12|pfx)|id_rsa.*|id_ed25519.*|\.netrc|\.npmrc)$/is;
export const secretName = path => { const name = path.split('/').at(-1); return SECRET.test(name) && name.toLowerCase() !== '.env.example'; };

export const scopeOf = arg => /[*?]/.test(arg) ? (path => globOf(arg).test(path)) : (path => arg === '.' || path === arg.replace(/\/+$/, '') || path.startsWith(`${arg.replace(/\/+$/, '')}/`));

// `{ mode, ...}` or `{ usage }` with what is wrong.
export function parseArgs(argv) {
  const [mode, ...rest] = argv;
  if (mode !== 'grep' && mode !== 'files') return { usage: `the form is grep, files or diff. ${USAGE}` };
  const flags = {};
  while (mode === 'grep' && Object.hasOwn(FLAGS, rest[0] ?? '')) flags[FLAGS[rest.shift()]] = true;
  if (mode === 'grep' && (rest.length === 0 || /^-[A-Za-z]$/.test(rest[0]))) return { usage: `grep needs a pattern, after the flags -i, -l and -F only. ${USAGE}` };
  const pattern = mode === 'grep' ? rest.shift() : null, bad = rest.find(arg => !relativePath(arg) && arg !== '.');
  if (bad !== undefined) return { usage: `${bad} is not a path or glob relative to the product root (no .., not absolute)` };
  let regex = null;
  if (mode === 'grep') try { regex = new RegExp(flags.literal ? pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') : pattern, flags.ignoreCase ? 'i' : ''); }
  catch (error) { return { usage: `the pattern is not a valid JavaScript regular expression: ${error.message}` }; }
  return { mode, regex, pathsOnly: flags.pathsOnly === true, scopes: rest.map(scopeOf) };
}

export const binary = (root, path) => { const fd = openSync(join(root, path), 'r'); try { const head = Buffer.alloc(SNIFF); return head.subarray(0, readSync(fd, head, 0, SNIFF, 0)).includes(0); } finally { closeSync(fd); } };
// A regular file whose target, after links are followed, is itself one of `eligible`; no larger than the limit, not binary; anything unreadable is skipped.
function readable(root, path, eligible) {
  try {
    const real = realpathSync(join(root, path)), stat = lstatSync(real);
    return real.startsWith(root + sep) && eligible.has(real.slice(root.length + 1).split(sep).join('/')) && stat.isFile() && stat.size <= MAX_BYTES && !binary(root, path);
  } catch { return false; }
}
// Tracked files and untracked ones Git does not ignore, sorted, without a secret-looking name or a control character in the path.
export const LISTING = ['ls-files', '-co', '--exclude-standard'], LISTING_BYTES = 256 * 1024 * 1024;
export const searchable = root => searchableOf(execFileSync('git', ['-C', root, ...LISTING, '-z'], { encoding: 'utf8', maxBuffer: LISTING_BYTES, env: gitEnv() }));
export function searchableOf(listed) {
  return [...new Set(listed.split('\0').filter(Boolean))].sort().filter(path => !secretName(path) && !/[\x00-\x1f\x7f]/.test(path));
}

const leftOut = (kept, total, what) => total > kept.length ? [...kept, `${total - kept.length} more ${what} not shown: narrow the search with a path or a glob`] : kept;
// The lines to print for one search of `files`, as `read(path)` gives each file's text; no more than the cap is kept.
export function searchLines(query, files, read) {
  const inScope = files.filter(path => !query.scopes.length || query.scopes.some(scope => scope(path)));
  if (query.mode === 'files') return inScope.length ? leftOut(inScope.slice(0, MAX_PATHS), inScope.length, 'paths') : ['No file matches.'];
  const max = query.pathsOnly ? MAX_PATHS : MAX_LINES, hits = [];
  let total = 0;
  for (const path of inScope) {
    const text = read(path);
    if (text === null) continue;
    const lines = text.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      if (!query.regex.test(lines[i])) continue;
      total++;
      if (hits.length < max) hits.push(query.pathsOnly ? path : `${path}:${i + 1}:${lines[i]}`.slice(0, MAX_CHARS));
      if (query.pathsOnly) break;
    }
  }
  return total ? leftOut(hits, total, query.pathsOnly ? 'paths' : 'matching lines') : ['No match.'];
}

// `{ exit, out }`: exit 0 with or without matches, 2 for a usage error.
export function runSearch({ cwd, argv }) {
  const query = parseArgs(argv);
  if (query.usage) return { exit: 2, out: `${query.usage}\n` };
  let root, files;
  try { root = realpathSync(cwd); files = searchable(root); } catch { return { exit: 2, out: 'run the search from the product root, a Git work tree\n' }; }
  const eligible = new Set(files);
  return { exit: 0, out: `${searchLines(query, files, path => readable(root, path, eligible) ? readFileSync(join(root, path), 'utf8') : null).join('\n')}\n` };
}
