import { readFileSync, writeFileSync, renameSync, mkdirSync, readdirSync, lstatSync, copyFileSync, chmodSync } from 'node:fs';
import { join, relative } from 'node:path';
import { digest, bytesDigest } from '../loop/contracts.mjs';
import { RUN_ID } from './batch.mjs';

// ADR 0012 decisions 18 and 22: the external calls of a batch, kept beside its review records. The file names its run: a
// later batch reads none of an earlier one's state, so the next batch tries the external reviewer again.
export const EXTERNAL_FILE = 'rw-batch-external.json';
const readJSON = path => { try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return null; } };
const fresh = runId => ({ schemaVersion: 1, runId, failure: null, calls: {} });
const stateOf = (instance, runId) => { const state = readJSON(join(instance, EXTERNAL_FILE)); return state?.schemaVersion === 1 && state.runId === runId ? state : fresh(runId); };
const replace = (instance, state) => { const path = join(instance, EXTERNAL_FILE); writeFileSync(`${path}.tmp`, JSON.stringify(state, null, 2) + '\n'); renameSync(`${path}.tmp`, path); };
const keyOf = ({ reviewer, attempt }, kind) => `${reviewer}-${attempt}-${kind}`;

// The per-review folder: the snapshot the reviewer runs in (decision 19), the kit-owned configuration home beside it,
// and each call's files, outside the snapshot.
export function reviewPaths({ instance, runId, reviewer, attempt }) {
  if (!RUN_ID.test(runId ?? '') || !/^[a-z]+$/.test(reviewer ?? '') || !Number.isSafeInteger(attempt) || attempt < 1) throw new Error('A review is named by its run id, reviewer and brief attempt');
  const root = join(instance, 'reviews', 'external', runId, `${reviewer}-${attempt}`);
  const call = name => Object.freeze({ stream: join(root, `${name}.jsonl`), stderr: join(root, `${name}.stderr`), last: join(root, `${name}-last.json`), schema: join(root, `${name}-schema.json`) });
  return Object.freeze({ root, snapshot: join(root, 'snapshot'), home: join(root, 'home'), claim: join(root, 'home', 'review.claim'), first: call('first'), second: call('second') });
}

export const callOf = (instance, ids, kind) => stateOf(instance, ids.runId).calls[keyOf(ids, kind)] ?? null;
export function recordCall(instance, ids, kind, entry) {
  const state = stateOf(instance, ids.runId), key = keyOf(ids, kind);
  replace(instance, { ...state, calls: { ...state.calls, [key]: { ...state.calls[key], ...entry } } });
}
// The first failure of decision 18 in this batch; later external calls of the batch are internal.
export function recordFailure(instance, { runId, reviewer, attempt }, failure) {
  const state = stateOf(instance, runId);
  if (!state.failure) replace(instance, { ...state, failure: { failure, reviewer, attempt } });
}
export const batchFailure = (instance, runId) => stateOf(instance, runId).failure;

// The configuration home holds nothing of the user's: no MCP server, hook, trusted project or instructions. Only the
// credential file, when the caller names one, is copied in.
export function makeHome(home, authFile) {
  mkdirSync(home, { recursive: true, mode: 0o700 });
  if (authFile) { copyFileSync(authFile, join(home, 'auth.json')); chmodSync(join(home, 'auth.json'), 0o600); }
}

// Decision 22: the digest of the session store, over its sorted paths and file digests.
export function storeDigest(home, store) {
  const files = [];
  const walk = dir => {
    for (const name of readdirSync(dir).sort()) {
      const path = join(dir, name), kind = lstatSync(path);
      if (kind.isDirectory()) walk(path); else files.push([relative(home, path), kind.isFile() ? bytesDigest(readFileSync(path)) : 'other']);
    }
  };
  if (lstatSync(join(home, store), { throwIfNoEntry: false })?.isDirectory()) walk(join(home, store));
  return digest({ files });
}
