import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, readlinkSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { git, gitRun } from '../router-worker/lease.mjs';

// The upgrade that is not finished: { from, to, written: { <path>: <hash> }, team: [<path>], checked }. Step 4 writes it,
// because who wrote a file can be told only while the pin runs. Step 8 removes it once nothing of the upgrade is left to commit.
// `from`: the kit commit before the upgrade. An upgrade to a later commit takes it over while step 7 is not passed.
// `written`: what the pins wrote. `team`: the paths with an uncommitted change from before a pin, or from during one
// without the pin naming them. `checked`: step 7 is passed for `to`. It does not end the upgrade.
export const SCRATCH = '.rw-chain', REVIEW_FILE = 'kit-upgrade-review.md', ENGINE = '.claude/workflows/run-n-rounds.js';
const RECORD = join(SCRATCH, 'upgrade.json'), STAGE_TIMEOUT_MS = 600000;
// What pin-kit.sh and the scripts it runs print for a file they wrote.
const NAMED = /^(?:DONE|UPDATED) - (.+?)(?:: .*)?$|^ignored: added \S+ to .*?(\.gitignore), /gm;
const TICKED = /^- \[[xX]\] ((.+?) <- kit\/\S+ \([^)]*\))/gm;

const digest = (content, mode) => createHash('sha256').update(content).update(String(mode & 0o777)).digest('hex');
function hashOf(root, path) {
  const at = join(root, path), entry = lstatSync(at, { throwIfNoEntry: false });
  if (!entry) return 'gone';
  if (entry.isDirectory()) return git(at, 'rev-parse', 'HEAD')?.trim() ?? 'folder';
  return digest(entry.isSymbolicLink() ? `link ${readlinkSync(at)}` : readFileSync(at), entry.mode);
}

// The uncommitted paths of the instance, relative to it, each with the two letters git status gives it. An untracked
// repository, as kit/ is once its removal is staged, comes with a closing slash, which is dropped.
function statusOf(root) {
  const prefix = git(root, 'rev-parse', '--show-prefix')?.trim(), listed = git(root, 'status', '--porcelain', '-z', '--untracked-files=all', '--no-renames', '--ignore-submodules=none', '--', '.');
  if (prefix === undefined || listed === null) throw Error('git status failed in the instance');
  return listed.split('\0').filter(Boolean).map(record => [record.slice(3 + prefix.length).replace(/\/$/, ''), record.slice(0, 2)]);
}
// The uncommitted paths of the instance, relative to it, each with a hash of what it holds.
export const uncommitted = root => new Map(statusOf(root).map(([path]) => [path, hashOf(root, path)]));
// The paths whose staged content is neither the last commit's nor the working file's: `git add` would replace it.
// A staged removal whose file stays comes as two records, `D ` and `??`.
function stagedApart(root) {
  const states = statusOf(root), has = test => new Set(states.filter(([, state]) => test(state)).map(([path]) => path));
  const staged = has(state => !' ?!'.includes(state[0])), unlike = has(state => state[1] !== ' ');
  return new Set([...staged].filter(path => unlike.has(path)));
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
  const kept = readRecord(root), earlier = kept ?? { written: {}, team: [] };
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

// The last commit holds what the pin wrote, so a change to the file is a later one.
function landed(root, path, hash) {
  const held = git(root, 'show', `HEAD:./${path}`), entry = lstatSync(join(root, path), { throwIfNoEntry: false });
  return held !== null && digest(held, entry?.mode ?? 0o644) === hash;
}
// A link to the kit's file, or another mode, is a change of the team even with the kit's text.
function isKitEngine(root) {
  const [own, kits] = [root, join(root, 'kit')].map(dir => lstatSync(join(dir, ENGINE), { throwIfNoEntry: false }));
  return Boolean(own?.isFile() && kits?.isFile()) && (own.mode & 0o111) === (kits.mode & 0o111) && readFileSync(join(root, ENGINE)).equals(readFileSync(join(root, 'kit', ENGINE)));
}

// `mixed`: files the commit would take that hold a change of the team.
export function toCommit(root, to) {
  const changed = uncommitted(root), record = readRecord(root), open = record?.to === to, { written, team } = open ? record : { written: {}, team: [] };
  const ported = open ? portedNow(root) : new Set(), known = new Set(['kit', ...(isKitEngine(root) ? [ENGINE] : [])]);
  if (ported.size) ported.add(REVIEW_FILE);
  const apart = stagedApart(root), foreign = ([path, hash]) => apart.has(path) || (!known.has(path) && (team.includes(path) || (!ported.has(path) && written[path] !== hash)));
  const own = ([path]) => known.has(path) || path === 'kit.lock' || ported.has(path) || (path !== REVIEW_FILE && Object.hasOwn(written, path) && !landed(root, path, written[path]));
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
