import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, readlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { git, gitRun } from '../router-worker/lease.mjs';

// Which uncommitted files of the instance the upgrade wrote. What the pin wrote is known only while it runs, so it is
// recorded, by content, for the run that commits: { from, to, written: { <path>: { hash, mixed } } }.
// `mixed`: the file held an uncommitted change of the team when the pin wrote it.
export const SCRATCH = '.rw-chain', REVIEW_FILE = 'kit-upgrade-review.md', ENGINE = '.claude/workflows/run-n-rounds.js';
const RECORD = join(SCRATCH, 'upgrade.json'), STAGE_TIMEOUT_MS = 600000;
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
export function recordWritten(root, { from, to, before, after }) {
  const kept = readRecord(root), earlier = kept?.from === from ? kept.written : {};
  const written = [...after].filter(([path, hash]) => before.get(path) !== hash).map(([path, hash]) =>
    [path, { hash, mixed: earlier[path] ? earlier[path].mixed || before.get(path) !== earlier[path].hash : before.has(path) }]);
  scratch(root);
  writeFileSync(join(root, RECORD), `${JSON.stringify({ from, to, written: { ...earlier, ...Object.fromEntries(written) } }, null, 2)}\n`);
}

const ticked = text => new Map([...(text ?? '').matchAll(TICKED)].map(([, item, file]) => [item, file]));
// The files named by the entries ticked since the instance's last commit: an older tick says nothing about a change made now.
function portedNow(root) {
  const before = ticked(git(root, 'show', `HEAD:./${REVIEW_FILE}`));
  let now = ''; try { now = readFileSync(join(root, REVIEW_FILE), 'utf8'); } catch { /* no review was needed */ }
  return new Set([...ticked(now)].filter(([item]) => !before.has(item)).map(([, file]) => file));
}

// `open`: the instance's last commit still pins the earlier kit. After the commit only what it left out is the upgrade's.
export function toCommit(root, { to, open }) {
  const changed = uncommitted(root), record = readRecord(root), written = record?.to === to ? record.written : {}, ported = open ? portedNow(root) : new Set();
  const mixed = ([path, hash]) => written[path].mixed || written[path].hash !== hash;
  const always = new Set(['kit', 'kit.lock', ...(open ? [ENGINE, REVIEW_FILE] : [])]);
  const own = ([path, hash]) => always.has(path) || ported.has(path) || (Object.hasOwn(written, path) && (open || !mixed([path, hash])));
  const files = [...changed].filter(own);
  return { files: files.map(([path]) => path), others: [...changed].filter(entry => !own(entry)).map(([path]) => path),
    mixed: files.filter(([path, hash]) => !always.has(path) && !ported.has(path) && mixed([path, hash])).map(([path]) => path) };
}

// `commit -- <paths>` leaves out what the team had staged before. Returns the reason of a failure, or null.
export function commitFiles(root, files, message) {
  for (const args of [['add', '--', ...files], ['commit', '-q', '-m', message, '--', ...files]]) {
    const done = gitRun(root, ['--literal-pathspecs', ...args], { timeout: STAGE_TIMEOUT_MS });
    if (done.status !== 0) return `git ${args[0]} failed: ${(done.stderr || done.stdout || done.error?.message || '').trim().split('\n').at(-1)}`;
  }
  return null;
}
