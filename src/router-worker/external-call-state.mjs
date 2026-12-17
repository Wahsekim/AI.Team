import { readFileSync, renameSync, openSync, writeSync, fsyncSync, closeSync, rmSync, lstatSync, readdirSync } from 'node:fs';
import { join, basename, relative, isAbsolute } from 'node:path';
import { bytesDigest, digest } from '../loop/contracts.mjs';
import { RUN_ID, EXTERNAL_FILE, ARCHIVE } from './batch.mjs';
import { STOPPED } from './external-call-shapes.mjs';
import { UUID } from './codex-executable.mjs';
import { setupPaths } from './external-setup.mjs';
import { removeSnapshot } from './external-snapshot.mjs';

// ADR 0012 decisions 18 and 22: the external calls of a batch, kept beside its review records and archived with them as
// external.json. The file names its run: a later batch reads none of an earlier one's state, so the next batch tries the
// external reviewer again.
export { EXTERNAL_FILE };
const fresh = runId => ({ schemaVersion: 1, runId, failure: null, calls: {} });
// Only a missing file is a fresh state: one that cannot be read or parsed refuses the call.
export function storedAt(path, runId) {
  let text, state;
  const name = basename(path);
  try { text = readFileSync(path, 'utf8'); }
  catch (error) { return error.code === 'ENOENT' ? { state: fresh(runId) } : { problem: `${name} cannot be read (${error.code ?? 'unknown'})` }; }
  try { state = JSON.parse(text); } catch { return { problem: `${name} is not JSON` }; }
  const record = value => typeof value === 'object' && value !== null && !Array.isArray(value);
  if (state?.schemaVersion !== 1 || typeof state.runId !== 'string' || !RUN_ID.test(state.runId) || (state.failure !== null && !record(state.failure))
    || !record(state.calls) || !Object.values(state.calls).every(record)
    || (state.claims !== undefined && !(record(state.claims) && Object.values(state.claims).every(list => Array.isArray(list) && list.every((entry, i) => record(entry) && entry.seq === i + 1)))))
    return { problem: `${name} is not a state of external calls` };
  return { state: state.runId === runId ? state : fresh(runId) };
}
const stored = (instance, runId) => storedAt(join(instance, EXTERNAL_FILE), runId);
const stateOf = (instance, runId) => { const read = stored(instance, runId); if (read.problem) throw new Error(read.problem); return read.state; };
export const stateProblem = (instance, runId) => stored(instance, runId).problem ?? null;
const synced = (path, flags, write = () => {}) => { const fd = openSync(path, flags); try { write(fd); fsyncSync(fd); } finally { closeSync(fd); } };
const writeAll = (fd, bytes) => {
  for (let at = 0; at < bytes.length;) {
    const n = writeSync(fd, bytes, at);
    if (!(n > 0)) throw new Error(`${EXTERNAL_FILE} was not written whole`);
    at += n;
  }
};
// All the bytes or a throw, durable before it returns: the file, then the directory entry of the rename.
const replace = (instance, state) => {
  const path = join(instance, EXTERNAL_FILE);
  synced(`${path}.tmp`, 'w', fd => writeAll(fd, Buffer.from(JSON.stringify(state, null, 2) + '\n')));
  renameSync(`${path}.tmp`, path);
  synced(instance, 'r');
};
const keyOf = ({ reviewer, attempt }, kind) => `${reviewer}-${attempt}-${kind}`;

// The per-review folder: the snapshot the reviewer runs in (decision 19), the process's own HOME and TMPDIR, and each
// call's files, outside the snapshot. The Codex home is the caller's.
export function reviewPaths({ instance, runId, reviewer, attempt }) {
  if (!RUN_ID.test(runId ?? '') || !/^[a-z]+$/.test(reviewer ?? '') || !Number.isSafeInteger(attempt) || attempt < 1) throw new Error('A review is named by its run id, reviewer and brief attempt');
  const root = join(instance, 'reviews', 'external', runId, `${reviewer}-${attempt}`);
  const call = name => Object.freeze({ stream: join(root, `${name}.jsonl`), stderr: join(root, `${name}.stderr`), last: join(root, `${name}-last.json`), schema: join(root, `${name}-schema.json`) });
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

// Decision 17: the dispatch claims of each brief, keyed <reviewer>-<attempt>; the last is the current one. A claim that is a
// fallback supersedes the one before it and names its reason.
const claimKey = ({ reviewer, attempt }) => `${reviewer}-${attempt}`;
export const claimsOf = (instance, ids) => stateOf(instance, ids.runId).claims?.[claimKey(ids)] ?? [];
const PROVIDERS = { external: 'codex', internal: 'internal' };
// The current claim of the brief whose digest is `briefDigest`, or null; a list that is not a valid history refuses.
export function currentClaim(instance, ids, briefDigest) {
  const list = claimsOf(instance, ids);
  const valid = list.every((entry, i) => entry.seq === i + 1 && entry.supersedes === (i ? i : undefined) && typeof entry.route === 'string' && Object.hasOwn(PROVIDERS, entry.route)
    && PROVIDERS[entry.route] === entry.provider && entry.briefDigest === briefDigest);
  if (!valid) throw new Error(`${EXTERNAL_FILE} holds claims of ${claimKey(ids)} that are not a valid history for its brief ${briefDigest}; nothing was done`);
  return list.at(-1) ?? null;
}
// Appends `entry`, which must be the next claim; `failure`, as settleCall takes it, sets the batch's first failure in the same replacement.
export function claimBrief(instance, ids, entry, failure = null) {
  const state = stateOf(instance, ids.runId), key = claimKey(ids), list = state.claims?.[key] ?? [];
  if (entry.seq !== list.length + 1) throw new Error(`Claim ${entry.seq} of ${key} is not the next one (${list.length + 1}); nothing was claimed`);
  const batch = state.failure ?? (failure ? { failure, reviewer: ids.reviewer, attempt: ids.attempt } : null);
  replace(instance, { ...state, failure: batch, claims: { ...state.claims, [key]: [...list, entry] } });
}
// The sealed payload manifest, set once on the current claim when it is external.
export function sealManifest(instance, ids, manifest) {
  const state = stateOf(instance, ids.runId), key = claimKey(ids), list = state.claims?.[key] ?? [], last = list.at(-1);
  if (last?.route !== 'external' || last.manifest) throw new Error(`${key} has no external claim without a manifest`);
  replace(instance, { ...state, claims: { ...state.claims, [key]: [...list.slice(0, -1), { ...last, manifest }] } });
}

// A call's files, deleted unread, best effort.
export const discard = files => { for (const path of Object.values(files)) try { rmSync(path, { force: true }); } catch { /* left for the next entry */ } };

// A recorded call: its result, or, when the kit stopped before settling it, the stopped disposition made durable first.
// Its files are then deleted unread; a crash before the deletion is finished by the next entry.
export function earlierResult({ instance, ids, kind, earlier }) {
  const stopped = STOPPED[kind];
  if (!earlier.result) settleCall(instance, ids, kind, { result: stopped.result, stopped: true }, stopped.failure);
  if (earlier.stopped || !earlier.result) discard(reviewPaths({ instance, ...ids })[kind]);
  return earlier.result ?? stopped.result;
}
const CALL_KEY = /^([a-z]+)-([1-9]\d*)-(first|second)$/;
const callsIn = state => Object.entries(state?.calls ?? {}).flatMap(([key, call]) => {
  const [, reviewer, attempt, kind] = CALL_KEY.exec(key) ?? [];
  return kind ? [{ reviewer, attempt: Number(attempt), kind, call }] : [];
});
// Each recorded call of the run, read from `path`: { reviewer, attempt (the brief attempt), kind, call }; or { problem }.
export const recordedCalls = (path, runId) => { const read = storedAt(path, runId); return read.problem ? read : { state: read.state, calls: callsIn(read.state) }; };

// Abort, after a kill: a call the kit stopped before settling it is settled as stopped, before the state is archived.
export function settleStopped(instance, runId) {
  for (const { reviewer, attempt, kind, call } of callsIn(stored(instance, runId).state))
    if (!call.result || call.stopped) earlierResult({ instance, ids: { runId, reviewer, attempt }, kind, earlier: call });
}

const isDir = path => lstatSync(path, { throwIfNoEntry: false })?.isDirectory() === true;
const finalIn = (kept, runId, reviewer) => {
  const record = kept?.runId === runId ? kept.reviews?.[reviewer] : null, { digest: recorded, ...body } = record ?? {};
  return record?.stage === 'review-state' && record.state === 'final' && recorded === digest(body);
};
// The sealed rollout of decision 22, in `home`'s session store, under no claim, still beginning with the sealed bytes.
function ownRollout(home, seal) {
  const { thread, rollout, size, sha256 } = seal ?? {}, where = typeof rollout === 'string' ? relative(join(home, 'sessions'), rollout) : '..';
  if (!UUID.test(thread ?? '') || where.startsWith('..') || isAbsolute(where) || !basename(rollout).startsWith('rollout-') || !rollout.endsWith(`-${thread}.jsonl`)) return false;
  if (lstatSync(join(home, `${thread}.claim`), { throwIfNoEntry: false }) || !lstatSync(rollout, { throwIfNoEntry: false })?.isFile()) return false;
  const bytes = readFileSync(rollout);
  return Number.isSafeInteger(size) && bytes.length >= size && bytesDigest(bytes.subarray(0, size)) === sha256;
}
// Once the run is archived, none of its reviews continues. Each review folder loses its snapshot, HOME, TMPDIR and schemas,
// and keeps the streams, last messages and stderr the records name by path and digest. In the kit-owned Codex home, a final
// review's own sealed rollout goes; nothing else there. Best effort: what is left is finished by the next before.
// `base`: the setup base, as setupPaths takes it.
export function disposeRun(instance, runId, base) {
  const dir = join(instance, 'reviews', 'external', runId);
  if (!RUN_ID.test(runId) || !isDir(join(instance, ARCHIVE, runId)) || !isDir(dir)) return;
  let names = []; try { names = readdirSync(dir); } catch { /* left for the next before */ }
  for (const name of names) {
    const [, reviewer, attempt] = /^([a-z]+)-([1-9]\d*)$/.exec(name) ?? [];
    if (!reviewer) continue;
    const paths = reviewPaths({ instance, runId, reviewer, attempt: Number(attempt) });
    // A link is removed, never followed.
    for (const path of [paths.snapshot, paths.userHome, paths.tmp]) try { if (isDir(path)) removeSnapshot(path); else rmSync(path, { force: true }); } catch { /* left for the next before */ }
    discard({ first: paths.first.schema, second: paths.second.schema });
  }
  const read = recordedCalls(join(instance, ARCHIVE, runId, 'external.json'), runId);
  let kept = null; try { kept = JSON.parse(readFileSync(join(instance, ARCHIVE, runId, 'reviews.json'), 'utf8')); } catch { /* no review is final */ }
  const sealed = (read.calls ?? []).filter(({ kind, reviewer, call }) => kind === 'first' && call.seal && finalIn(kept, runId, reviewer));
  if (!sealed.length) return;
  let home; try { home = setupPaths(instance, base).home; } catch { return; }
  for (const { call } of sealed) try { if (ownRollout(home, call.seal)) rmSync(call.seal.rollout); } catch { /* left for the next before */ }
}

// Decision 22 per thread: the one rollout of the thread, its size and digest, taken after a first call the kit watched to
// its end. Nothing of the conversation's content is checked.
const bytesOf = path => { try { return { bytes: readFileSync(path) }; } catch (error) { return { problem: `the rollout cannot be read (${error.code ?? 'unknown'})` }; } };
export function sealOf({ adapter, home, thread }) {
  const found = adapter.rollout(home, thread);
  if (found.problem) return found;
  const read = bytesOf(found.path);
  return read.problem ? read : { seal: Object.freeze({ thread, rollout: found.path, size: read.bytes.length, sha256: bytesDigest(read.bytes) }) };
}
// Before the continuation: the thread still maps to the sealed file, with the sealed bytes.
export function sealHolds({ adapter, home, seal }) {
  const found = adapter.rollout(home, seal.thread);
  if (found.problem) return found.problem;
  if (found.path !== seal.rollout) return 'the thread maps to another rollout file';
  const read = bytesOf(found.path);
  return read.problem ?? (read.bytes.length === seal.size && bytesDigest(read.bytes) === seal.sha256 ? null : 'its bytes changed');
}
// After the continuation: the sealed file still begins with the sealed bytes, and it grew.
export function sealGrew(seal) {
  const read = bytesOf(seal.rollout);
  return read.problem ?? (read.bytes.length > seal.size && bytesDigest(read.bytes.subarray(0, seal.size)) === seal.sha256 ? null : 'it did not grow from its sealed bytes');
}
