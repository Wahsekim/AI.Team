import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, readlinkSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { git, gitRun } from '../router-worker/lease.mjs';

// Which uncommitted files of the instance the upgrade wrote. That can be told only while the pin runs, so it is recorded
// for the run that commits: { from, to, written: { <path>: <hash> }, team: [<path>], checked }.
// `team`: the paths with an uncommitted change from before a pin, or from during one without the pin naming them.
// `checked`: step 7 is passed.
export const SCRATCH = '.rw-chain', REVIEW_FILE = 'kit-upgrade-review.md', ENGINE = '.claude/workflows/run-n-rounds.js';
const RECORD = join(SCRATCH, 'upgrade.json'), STAGE_TIMEOUT_MS = 600000;
// What pin-kit.sh and the scripts it runs print for a file they wrote.
const NAMED = /^(?:DONE|UPDATED) - (.+?)(?:: .*)?$|^ignored: added \S+ to .*?(\.gitignore), /gm;
const TICKED = /^- \[[xX]\] ((.+?) <- kit\/\S+ \([^)]*\))/gm;

function hashOf(root, path) {
  const at = join(root, path), entry = lstatSync(at, { throwIfNoEntry: false });
  if (!entry) return 'gone';
  if (entry.isDirectory()) return git(at, 'rev-parse', 'HEAD')?.trim() ?? 'folder';
  return createHash('sha256').update(entry.isSymbolicLink() ? `link ${readlinkSync(at)}` : readFileSync(at)).update(String(entry.mode & 0o777)).digest('hex');
}

// The uncommitted paths of the instance, relative to it, each with a hash of what it holds.
export function uncommitted(root) {
  const prefix = git(root, 'rev-parse', '--show-prefix')?.trim(), listed = git(root, 'status', '--porcelain', '-z', '--untracked-files=all', '--no-renames', '--ignore-submodules=none', '--', '.');
  if (prefix === undefined || listed === null) throw Error('git status failed in the instance');
  return new Map(listed.split('\0').filter(Boolean).map(record => record.slice(3 + prefix.length)).map(path => [path, hashOf(root, path)]));
}

export function readRecord(root) {
  try { return JSON.parse(readFileSync(join(root, RECORD), 'utf8')); } catch { return null; }
}
export function scratch(root) {
  mkdirSync(join(root, SCRATCH), { recursive: true });
  writeFileSync(join(root, SCRATCH, '.gitignore'), '*\n');
}
const writeRecord = (root, record) => { scratch(root); writeFileSync(join(root, RECORD), `${JSON.stringify(record, null, 2)}\n`); };
export const dropRecord = root => rmSync(join(root, RECORD), { force: true });
export function recordChecked(root, to) {
  const record = readRecord(root);
  if (record?.to === to) writeRecord(root, { ...record, checked: true });
}
// The pin names every file it writes except kit.lock and the engine copy, which docs/upgrade.md names.
export const namedBy = out => new Set(['kit.lock', ENGINE, ...[...out.matchAll(NAMED)].map(([, file, ignore]) => file ?? ignore)]);
export function recordWritten(root, { from, to, before, after, named }) {
  const kept = readRecord(root), earlier = kept?.from === from ? kept : { written: {}, team: [] };
  const theirs = [...before].filter(([path, hash]) => earlier.team.includes(path) || earlier.written[path] !== hash);
  const during = [...after].filter(([path, hash]) => before.get(path) !== hash);
  const team = [...theirs, ...during.filter(([path]) => !named.has(path))].map(([path]) => path).filter(path => path !== 'kit');
  writeRecord(root, { from, to, written: { ...earlier.written, ...Object.fromEntries(during.filter(([path]) => named.has(path))) }, team: [...new Set(team)] });
}

const ticked = text => new Map([...(text ?? '').matchAll(TICKED)].map(([, item, file]) => [item, file]));
// The files named by the entries ticked since the instance's last commit: an older tick says nothing about a change made now.
function portedNow(root) {
  const before = ticked(git(root, 'show', `HEAD:./${REVIEW_FILE}`));
  let now = ''; try { now = readFileSync(join(root, REVIEW_FILE), 'utf8'); } catch { /* no review was needed */ }
  return new Set([...ticked(now)].filter(([item]) => !before.has(item)).map(([, file]) => file));
}

// `open`: the upgrade is not committed. Afterwards only what the commit left out is the upgrade's.
// `mixed`: files the commit would take that hold a change of the team.
export function toCommit(root, { to, open }) {
  const changed = uncommitted(root), record = readRecord(root), { written, team } = record?.to === to ? record : { written: {}, team: [] };
  const ported = open ? portedNow(root).add(REVIEW_FILE) : new Set();
  const foreign = ([path, hash]) => path !== 'kit' && (team.includes(path) || (!ported.has(path) && written[path] !== hash));
  const own = entry => ['kit', 'kit.lock'].includes(entry[0]) || ported.has(entry[0]) || (Object.hasOwn(written, entry[0]) && (open || !foreign(entry)));
  const files = [...changed].filter(own), paths = entries => entries.map(([path]) => path);
  return { files: paths(files), others: paths([...changed].filter(entry => !own(entry))), mixed: paths(files.filter(foreign)) };
}

// `commit -- <paths>` leaves out what the team had staged before. Returns the reason of a failure, or null.
export function commitFiles(root, files, message) {
  for (const args of [['add', '--', ...files], ['commit', '-q', '-m', message, '--', ...files]]) {
    const done = gitRun(root, ['--literal-pathspecs', ...args], { timeout: STAGE_TIMEOUT_MS });
    if (done.status !== 0) return `git ${args[0]} failed: ${(done.stderr || done.stdout || done.error?.message || '').trim().split('\n').at(-1)}`;
  }
  return null;
}
