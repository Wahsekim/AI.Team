import { readFileSync, readdirSync, renameSync, openSync, writeSync, fsyncSync, closeSync, rmSync, rmdirSync, lstatSync, realpathSync } from 'node:fs';
import { join, basename, dirname, isAbsolute } from 'node:path';
import { bytesDigest, digest } from '../loop/contracts.mjs';
import { KitError } from './kit-error.mjs';
import { RUN_ID, EXTERNAL_FILE, ARCHIVE, RECORDS, REVIEW_FILE } from './batch-files.mjs';
import { kitReviewers } from './review-triggers.mjs';
import { STOPPED, retriedInVain } from './external-call-shapes.mjs';
import { routedSetting } from './external-setting.mjs';
import { removeSnapshot } from './external-snapshot.mjs';
import { setupPaths, setupBase } from './external-setup.mjs';

// ADR 0012 decisions 18 and 22: the external calls of a batch, kept beside its review records and archived with them as
// external.json. The file names its run: a later batch reads none of an earlier one's state, so the next batch tries the
// external reviewer again.
export { EXTERNAL_FILE };
// The root records a batch archives: one frozen with routing off has no external state, so a root file of that name is not its record.
export const recordsFor = batch => ({ ...Object.fromEntries(kitReviewers().map(reviewer => [`review-${reviewer}.json`, REVIEW_FILE(reviewer)])),
  ...(routedSetting(batch?.externalReviewer) ? RECORDS : Object.fromEntries(Object.entries(RECORDS).filter(([name]) => name !== 'external.json'))) });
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
const stateOf = (instance, runId) => { const read = stored(instance, runId); if (read.problem) throw new KitError(read.problem); return read.state; };
export const stateProblem = (instance, runId) => stored(instance, runId).problem ?? null;
const synced = (path, flags, write = () => {}) => { const fd = openSync(path, flags); try { write(fd); fsyncSync(fd); } finally { closeSync(fd); } };
const writeAll = (fd, bytes) => {
  for (let at = 0; at < bytes.length;) {
    const n = writeSync(fd, bytes, at);
    if (!(n > 0)) throw new KitError(`${EXTERNAL_FILE} was not written whole`);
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
// `part`: the number of one call of a split review, absent for a review made in one call.
const inPart = (kind, part) => part === undefined ? kind : `${kind}-p${part}`;
const keyOf = ({ reviewer, attempt, part }, kind) => `${reviewer}-${attempt}-${inPart(kind, part)}`;

// Where a review's files live. `root`, in the team: each call's files, which the records name. `place`, in the kit's folder
// of the setup base (`base`, the account's home unless a test names one), where no folder above is a Git repository
// (amendment of 2026-12-18): the snapshot the reviewer runs in (decision 19) and the process's own HOME and TMPDIR.
export function reviewPaths({ instance, runId, reviewer, attempt, part, base }) {
  if (!RUN_ID.test(runId ?? '') || !/^[a-z]+$/.test(reviewer ?? '') || !Number.isSafeInteger(attempt) || attempt < 1 || (part !== undefined && !(Number.isSafeInteger(part) && part > 0))) throw new KitError('A review is named by its run id, reviewer and brief attempt');
  const name = `${reviewer}-${attempt}`, root = join(instance, 'reviews', 'external', runId, name), place = join(setupPaths(instance, base).dir, 'reviews', runId, name);
  const call = (kind, file = inPart(kind, part)) => Object.freeze({ stream: join(root, `${file}.jsonl`), stderr: join(root, `${file}.stderr`), last: join(root, `${file}-last.json`), schema: join(root, `${file}-schema.json`) });
  return Object.freeze({ root, place, snapshot: join(place, 'snapshot'), userHome: join(place, 'user-home'), tmp: join(place, 'tmp'), parts: join(root, 'first-parts.json'), secondParts: join(root, 'second-parts.json'), first: call('first'), second: call('second'),
    retry: Object.freeze({ ...call('retry'), payload: join(root, `${inPart('retry', part)}-payload.txt`) }) });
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
// The one retry of a failed first call takes its key, so that every reader of the key finds the call that counts; the failed
// one is kept in `retryOf`. On record before anything is launched: with no result it is a stopped call, never made again.
export function startRetry(instance, ids) {
  const state = stateOf(instance, ids.runId), key = keyOf(ids, 'first'), { retryDue: _due, ...failed } = state.calls[key];
  replace(instance, { ...state, calls: { ...state.calls, [key]: { retryOf: failed } } });
}
// The batch's first failure of decision 18 when no call and no claim is written with it.
export function failBatch(instance, { runId, reviewer, attempt }, failure) {
  const state = stateOf(instance, runId);
  if (!state.failure) replace(instance, { ...state, failure: { failure, reviewer, attempt } });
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
  if (!valid) throw new KitError(`${EXTERNAL_FILE} holds claims of ${claimKey(ids)} that are not a valid history for its brief ${briefDigest}; nothing was done`);
  return list.at(-1) ?? null;
}
// Appends `entry`, which must be the next claim; `failure`, as settleCall takes it, sets the batch's first failure in the same replacement.
export function claimBrief(instance, ids, entry, failure = null) {
  const state = stateOf(instance, ids.runId), key = claimKey(ids), list = state.claims?.[key] ?? [];
  if (entry.seq !== list.length + 1) throw new KitError(`Claim ${entry.seq} of ${key} is not the next one (${list.length + 1}); nothing was claimed`);
  const batch = state.failure ?? (failure ? { failure, reviewer: ids.reviewer, attempt: ids.attempt } : null);
  replace(instance, { ...state, failure: batch, claims: { ...state.claims, [key]: [...list, entry] } });
}
// The sealed payload manifest, set once on the current claim when it is external.
export function sealManifest(instance, ids, manifest) {
  const state = stateOf(instance, ids.runId), key = claimKey(ids), list = state.claims?.[key] ?? [], last = list.at(-1);
  if (last?.route !== 'external' || last.manifest) throw new KitError(`${key} has no external claim without a manifest`);
  replace(instance, { ...state, claims: { ...state.claims, [key]: [...list.slice(0, -1), { ...last, manifest }] } });
}

// A call's files, deleted unread, best effort.
export const discard = files => { for (const path of Object.values(files)) try { rmSync(path, { force: true }); } catch { /* left for the next entry */ } };

// A recorded call: its result, or, when the kit stopped before settling it, the stopped disposition made durable first.
// Its files are then deleted unread; a crash before the deletion is finished by the next entry.
export function earlierResult({ instance, ids, kind, earlier }) {
  const { result, failure } = earlier.retryOf ? { result: retriedInVain(earlier.retryOf.result, STOPPED.first.result), failure: earlier.retryOf.result.failure } : STOPPED[kind];
  if (!earlier.result) settleCall(instance, ids, kind, { result, stopped: true }, failure);
  if (earlier.stopped || !earlier.result) discard(reviewPaths({ instance, ...ids })[earlier.retryOf ? 'retry' : kind]);
  return earlier.result ?? result;
}
const CALL_KEY = /^([a-z]+)-([1-9]\d*)-(first|second)(?:-p([1-9]\d*))?$/;
const callsIn = state => Object.entries(state?.calls ?? {}).flatMap(([key, call]) => {
  const [, reviewer, attempt, kind, part] = CALL_KEY.exec(key) ?? [];
  return kind ? [{ reviewer, attempt: Number(attempt), kind, ...(part ? { part: Number(part) } : {}), call }] : [];
});
// Each recorded call of the run, read from `path`: { reviewer, attempt (the brief attempt), kind, part (of a split review), call }; or { problem }.
export const recordedCalls = (path, runId) => { const read = storedAt(path, runId); return read.problem ? read : { state: read.state, calls: callsIn(read.state) }; };

// A split review of `state` by its brief: the parts its manifest names, also once a later claim superseded that one, and the first
// call (`calls`) and the continuation (`seconds`) recorded for each, null where there is none; or null for a review that was not split.
export function splitIn(state, { reviewer, attempt }) {
  const parts = state.claims?.[claimKey({ reviewer, attempt })]?.find(claim => Array.isArray(claim.manifest?.parts))?.manifest.parts;
  const recorded = kind => parts.map((_, i) => state.calls[keyOf({ reviewer, attempt, part: i + 1 }, kind)] ?? null);
  return parts ? { parts, calls: recorded('first'), seconds: recorded('second') } : null;
}
export const splitOf = (instance, ids) => splitIn(stateOf(instance, ids.runId), ids);
// The brief attempts of `reviewer` with a recorded call, or with the folder a launch makes, that no claim accounts for.
export function unclaimedCalls(instance, { runId, reviewer }) {
  const state = stateOf(instance, runId), attemptIn = name => { const [, who, attempt] = /^([a-z]+)-([1-9]\d*)$/.exec(name) ?? []; return who === reviewer ? [Number(attempt)] : []; };
  let folders = [];
  try { folders = readdirSync(join(instance, 'reviews', 'external', runId)); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  const launched = new Set([...callsIn(state).filter(entry => entry.reviewer === reviewer).map(entry => entry.attempt), ...folders.flatMap(attemptIn)]);
  return [...launched].filter(attempt => !state.claims?.[claimKey({ reviewer, attempt })]?.length).sort((a, b) => a - b);
}

// Under the lease, before a routed brief: a call the kit stopped before settling it is settled as stopped, and a payload kept
// for a retry that is no longer due, or never was on record, is removed.
export function settleStopped(instance, runId) {
  for (const { reviewer, attempt, kind, part, call } of callsIn(stored(instance, runId).state)) {
    const ids = { runId, reviewer, attempt, part };
    if (!call.result || call.stopped) earlierResult({ instance, ids, kind, earlier: call });
    if (kind === 'first' && !call.retryDue) discard([reviewPaths({ instance, ...ids }).retry.payload]);
  }
}

const isDir = path => lstatSync(path, { throwIfNoEntry: false })?.isDirectory() === true;
const readJSON = path => { try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return null; } };
// The archive keeps no reviews.json when the batch ended before any verdict was recorded.
const NO_VERDICT = Symbol('no reviews.json');
const keptAt = path => { try { return JSON.parse(readFileSync(path, 'utf8')); } catch (error) { return error.code === 'ENOENT' ? NO_VERDICT : null; } };
// A review that is final in the run's readable reviews.json, or that reached no state there (a call stopped before any
// verdict, a brief aborted before judgment, a batch archived before its first verdict), does not continue.
const doneIn = (kept, runId, reviewer) => {
  if (kept === NO_VERDICT) return true;
  if (kept?.runId !== runId) return false;
  const reviews = kept.reviews ?? {};
  if (typeof reviews !== 'object' || Array.isArray(reviews)) return false;
  if (!Object.hasOwn(reviews, reviewer)) return true;
  const record = reviews[reviewer], { digest: recorded, ...body } = record ?? {};
  return record?.stage === 'review-state' && record.state === 'final' && recorded === digest(body);
};
// The setup base the review's external claim recorded when its place was made, or null; disposal only compares it.
const baseOf = claims => (Array.isArray(claims) ? claims.find(claim => claim?.route === 'external' && typeof claim.setupBase === 'string' && isAbsolute(claim.setupBase))?.setupBase ?? null : null);
const removeEach = paths => { for (const path of paths) try { if (isDir(path)) removeSnapshot(path); else rmSync(path, { force: true }); } catch { /* left for the next before */ } };
// The place loses its snapshot, HOME and TMPDIR, then itself and its run's folder once empty. A folder above it that is a
// link, or a setup folder reached through one, leaves it whole. `folders` are the ones removed once empty.
export function disposePlace(paths, dir, folders = [paths.place, dirname(paths.place)]) {
  try { if (realpathSync(dir) !== dir) return; } catch { return; }
  if (![join(dir, 'reviews'), dirname(paths.place), paths.place].every(isDir)) return;
  removeEach([paths.snapshot, paths.userHome, paths.tmp]);
  for (const path of folders) try { rmdirSync(path); } catch { /* not empty, or left for the next before */ }
}
// Once the run is archived, a review done in its archived records does not continue. Each review with an external claim
// loses its place and the schemas in its team folder; it keeps the streams, last messages and stderr the records name by
// path and digest. The setup base is the disposal's own, as a launch takes it (the account's home unless a test names
// one): a claim that recorded another base, one reached through a link included, is skipped and named in what this
// returns. Only a batch frozen with routing on is disposed of; nothing is reached through a link, and nothing in the
// kit-owned Codex home is touched. Best effort: what is left is finished by the next before.
export function disposeRun(instance, runId, testOnlyBase) {
  const archive = join(instance, ARCHIVE, runId);
  if (!RUN_ID.test(runId) || !isDir(archive) || !routedSetting(readJSON(join(archive, 'batch.json'))?.externalReviewer)) return [];
  let base;
  try { base = setupBase(testOnlyBase); } catch (error) { return [`run ${runId}: the setup base cannot be read (${error.code ?? 'unknown'}); no review place was disposed of`]; }
  const kept = keptAt(join(archive, 'reviews.json')), { state } = storedAt(join(archive, 'external.json'), runId), claims = state?.claims ?? {}, skipped = [];
  const teamSide = [join(instance, 'reviews'), join(instance, 'reviews', 'external'), join(instance, 'reviews', 'external', runId)].every(isDir);
  for (const [key, list] of Object.entries(claims)) {
    const [, reviewer, attempt] = /^([a-z]+)-([1-9]\d*)$/.exec(key) ?? [], recorded = baseOf(list);
    if (!reviewer || !Number.isSafeInteger(Number(attempt)) || !recorded || !doneIn(kept, runId, reviewer)) continue;
    if (recorded !== base) { skipped.push(`${key} of run ${runId}: its claim names another setup base than ${base}; its review place was not disposed of`); continue; }
    let paths, dir;
    try { paths = reviewPaths({ instance, runId, reviewer, attempt: Number(attempt), base }); dir = setupPaths(instance, base).dir; } catch { continue; }
    disposePlace(paths, dir);
    const parts = callsIn(state).filter(entry => entry.part && entry.reviewer === reviewer && entry.attempt === Number(attempt)).map(({ part }) => reviewPaths({ instance, runId, reviewer, attempt: Number(attempt), part, base }));
    if (teamSide && isDir(paths.root)) discard([paths, ...parts].flatMap(({ first, second, retry }) => [first.schema, second.schema, retry.schema, retry.payload]));
  }
  return skipped;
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
