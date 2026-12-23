#!/usr/bin/env node
// tests-for-diff.mjs — the test files that a change reaches, one path per line.
//
// Usage: node scripts/tests-for-diff.mjs [<base ref>]
//
// The change is everything in the work tree since the merge base with <base ref> (default main), untracked
// files included. A code file reaches each file or folder whose path it names, from the root or from its own
// folder. A path that is put together at run time is not seen, so CI still runs the whole suite.
// Exit 2 = wrong arguments or an unknown base ref.
import { spawnSync } from 'node:child_process';
import { lstatSync, readFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const KIT = fileURLToPath(new URL('../', import.meta.url));
const CODE = /\.(mjs|cjs|js|sh|py)$/, TEST = /^tests\/[^/]+\.test\.mjs$/, REACHES_ALL = /^(package\.json$|\.github\/)/;
const COMMENT_LINE = /^\s*(\/\/|#).*$/gm, PATH = /[\w.@-]+(?:\/[\w.@-]+)*/g;
// Outside tests/ only a string that is a path and nothing else counts: messages quote commands of most scripts.
const MODULE = /^(?!tests\/).*\.(mjs|cjs|js)$/, PATH_STRING = /(?<=(['"`])(?:\$\{[^}]*\}\/)?)[\w.@-]+(?:\/[\w.@-]+)*(?=\1)/g;

const foldersOf = path => path.split('/').slice(0, -1).map((_, i, parts) => parts.slice(0, i + 1).join('/'));

function pathsNamedIn(path, text) {
  const names = new Set(text.replace(COMMENT_LINE, '').match(MODULE.test(path) ? PATH_STRING : PATH));
  // A lone `.` or `hooks` is a word of the code, not a path.
  return [...names].filter(name => /\/|\w\.\w/.test(name)).flatMap(name => {
    const parts = name.split('/'), tails = parts.map((_, i) => parts.slice(i).join('/'));
    // `$HERE/x.sh` is read as `HERE/x.sh`, so a tail counts from the file's own folder too.
    return [...tails, ...[name, ...tails].map(tail => posix.join(posix.dirname(path), tail))];
  });
}

export function testsForDiff(files, changed) {
  const all = [...files.keys()].filter(path => TEST.test(path)).sort();
  const everythingFor = changed.find(path => REACHES_ALL.test(path));
  if (everythingFor) return { tests: all, unreached: [], everythingFor };
  const namedBy = new Map();
  for (const [path, text] of files) {
    if (CODE.test(path)) for (const name of pathsNamedIn(path, text)) namedBy.set(name, (namedBy.get(name) ?? new Set()).add(path));
  }
  const testsReaching = path => {
    const seen = new Set([path]);
    for (const each of seen) {
      // A one-part folder such as `src` is too common a word to count as a path.
      const names = [each, ...foldersOf(each).filter(folder => folder.includes('/'))];
      for (const name of names) for (const source of namedBy.get(name) ?? []) seen.add(source);
    }
    return all.filter(test => seen.has(test));
  };
  const reached = changed.map(path => ({ path, tests: testsReaching(path) }));
  return {
    tests: [...new Set(reached.flatMap(each => each.tests))].sort(),
    unreached: reached.filter(each => !each.tests.length).map(each => each.path),
    everythingFor,
  };
}

function git(...args) {
  const result = spawnSync('git', ['-C', KIT, ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (result.status !== 0) throw new Error(`git ${args[0]} failed: ${result.stderr || result.error}`);
  return result.stdout;
}
const gitPaths = (...args) => git(...args, '-z').split('\0').filter(Boolean);
const isFile = path => lstatSync(join(KIT, path), { throwIfNoEntry: false })?.isFile();

export const kitFiles = () => new Map([...new Set(gitPaths('ls-files', '--cached', '--others', '--exclude-standard'))]
  .filter(isFile).map(path => [path, CODE.test(path) ? readFileSync(join(KIT, path), 'utf8') : '']));

function mergeBase(ref) {
  try { return git('merge-base', ref, 'HEAD').trim(); } catch { return undefined; }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2), [ref = 'main'] = args;
  if (args.length > 1 || ref.startsWith('-')) { console.error('Usage: tests-for-diff.mjs [<base ref>]'); process.exit(2); }
  const base = mergeBase(ref);
  if (!base) { console.error(`No merge base with "${ref}": name an existing branch or commit, or run git fetch first`); process.exit(2); }
  const changed = [...new Set([...gitPaths('diff', '--name-only', '--no-renames', base), ...gitPaths('ls-files', '--others', '--exclude-standard')])].sort();
  const { tests, unreached, everythingFor } = testsForDiff(kitFiles(), changed);
  if (everythingFor) console.error(`every test is listed: ${everythingFor} can affect any of them`);
  for (const path of unreached) console.error(`no test reaches ${path}`);
  if (tests.length) console.log(tests.join('\n'));
}
