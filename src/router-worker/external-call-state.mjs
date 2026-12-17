import { readFileSync, writeFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { bytesDigest } from '../loop/contracts.mjs';
import { RUN_ID } from './batch.mjs';

// ADR 0012 decisions 18 and 22: the external calls of a batch, kept beside its review records. The file names its run: a
// later batch reads none of an earlier one's state, so the next batch tries the external reviewer again.
export const EXTERNAL_FILE = 'rw-batch-external.json';
const readJSON = path => { try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return null; } };
const fresh = runId => ({ schemaVersion: 1, runId, failure: null, calls: {} });
const stateOf = (instance, runId) => { const state = readJSON(join(instance, EXTERNAL_FILE)); return state?.schemaVersion === 1 && state.runId === runId ? state : fresh(runId); };
const replace = (instance, state) => { const path = join(instance, EXTERNAL_FILE); writeFileSync(`${path}.tmp`, JSON.stringify(state, null, 2) + '\n'); renameSync(`${path}.tmp`, path); };
const keyOf = ({ reviewer, attempt }, kind) => `${reviewer}-${attempt}-${kind}`;

// The per-review folder: the snapshot the reviewer runs in (decision 19), the process's own HOME and TMPDIR, and each
// call's files, outside the snapshot. The Codex home is the caller's.
export function reviewPaths({ instance, runId, reviewer, attempt }) {
  if (!RUN_ID.test(runId ?? '') || !/^[a-z]+$/.test(reviewer ?? '') || !Number.isSafeInteger(attempt) || attempt < 1) throw new Error('A review is named by its run id, reviewer and brief attempt');
  const root = join(instance, 'reviews', 'external', runId, `${reviewer}-${attempt}`);
  const call = name => Object.freeze({ stream: join(root, `${name}.jsonl`), stderr: join(root, `${name}.stderr`), last: join(root, `${name}-last.json`), schema: join(root, `${name}-schema.json`), ended: join(root, `${name}.ended`) });
  return Object.freeze({ root, snapshot: join(root, 'snapshot'), userHome: join(root, 'user-home'), tmp: join(root, 'tmp'), first: call('first'), second: call('second') });
}

export const callOf = (instance, ids, kind) => stateOf(instance, ids.runId).calls[keyOf(ids, kind)] ?? null;
export function recordCall(instance, ids, kind, entry) {
  const state = stateOf(instance, ids.runId), key = keyOf(ids, kind);
  replace(instance, { ...state, calls: { ...state.calls, [key]: { ...state.calls[key], ...entry } } });
}
// A call's result and, when its class says so, the batch's first failure of decision 18, in one replacement.
export function settleCall(instance, ids, kind, entry, failure = null) {
  const state = stateOf(instance, ids.runId), key = keyOf(ids, kind);
  const batch = state.failure ?? (failure ? { failure, reviewer: ids.reviewer, attempt: ids.attempt } : null);
  replace(instance, { ...state, failure: batch, calls: { ...state.calls, [key]: { ...state.calls[key], ...entry } } });
}
export const batchFailure = (instance, runId) => stateOf(instance, runId).failure;

// Decision 22 per thread: the one rollout of the thread and its digest, sealed only when it holds exactly the submitted
// turn and its completed answer. `payloadDigest` is the digest of the bytes given on standard input.
export function sealOf({ adapter, home, thread, payloadDigest }) {
  const found = adapter.rollouts(home, thread);
  if (found.length !== 1) return { problem: `the thread maps to ${found.length} rollout files` };
  let bytes;
  try { bytes = readFileSync(found[0]); } catch (error) { return { problem: `the rollout cannot be read (${error.code ?? 'unknown'})` }; }
  const turns = adapter.turns(bytes.toString('utf8'));
  const exact = !turns.unreadable && turns.started === 1 && turns.completed === 1 && turns.users.length === 1 && bytesDigest(Buffer.from(turns.users[0], 'utf8')) === payloadDigest;
  if (!exact) return { problem: 'the rollout does not hold exactly the submitted turn and its completed answer' };
  return { seal: Object.freeze({ thread, rollout: found[0], sha256: bytesDigest(bytes) }) };
}
export function sealHolds({ adapter, home, seal }) {
  const found = adapter.rollouts(home, seal.thread);
  if (found.length !== 1 || found[0] !== seal.rollout) return `the thread maps to ${found.length === 1 ? 'another rollout file' : `${found.length} rollout files`}`;
  try { return bytesDigest(readFileSync(found[0])) === seal.sha256 ? null : 'its bytes changed'; } catch { return 'it cannot be read'; }
}
