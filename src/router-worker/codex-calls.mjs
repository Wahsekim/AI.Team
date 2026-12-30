import { writeFileSync, rmSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { bytesDigest } from '../loop/contracts.mjs';
import { KitError } from './kit-error.mjs';
import { adapterOf, resolveExecutable, trusted, manifestOf, UUID } from './codex-executable.mjs';
import { openFiles, runProcess, judge } from './codex-process.mjs';
import { launchEnv, prepareHome, placeFoldersProblem } from './codex-home.mjs';
import { reviewPaths, stateProblem, callOf, recordCall, settleCall, startRetry, batchFailure, discard, earlierResult, sealOf, sealHolds, sealGrew } from './external-call-state.mjs';
import { answered, internal, unaccepted, refusalOf, refusedFirst, retriedInVain, NOTHING_SPENT } from './external-call-shapes.mjs';

// ADR 0012 decisions 18 and 22: the first call of an external review, its one retry and its one continuation. Each is launched
// at most once: the launch is recorded durably before the spawn, and a recorded call with no result when the kit comes back
// is a stopped call, settled without reading its files. The caller holds the command lease of decision 5, has made the
// snapshot in reviewPaths(...).snapshot, and names the pinned executable, the Codex home and the validator of the answer.
const idsOf = ({ runId, reviewer, attempt, part }) => ({ runId, reviewer, attempt, ...(part === undefined ? {} : { part }) });
function requireContract(input) {
  if (typeof input.validate !== 'function') throw new KitError('An external call needs the caller\'s validator of its final message');
  if (typeof input.home !== 'string') throw new KitError('An external call names its Codex home');
}
const limits = input => ({ timeoutSeconds: input.timeoutSeconds, stallSeconds: input.stallSeconds ?? input.timeoutSeconds });

async function launch({ input, paths, files, argv, adapter, executable, kind, entry, baseline }) {
  const trust = trusted(input.pin, input.testOnlyIdentify);
  if (trust.path !== executable.path || trust.sha256 !== executable.sha256) return { failure: 'executable', detail: trust.problem ?? `${executable.path} changed since it was checked`, usage: NOTHING_SPENT };
  const folders = placeFoldersProblem(paths);
  if (folders) return { failure: 'executable', detail: folders, usage: NOTHING_SPENT };
  const deadline = Date.now() + input.timeoutSeconds * 1000;
  recordCall(input.instance, idsOf(input), kind, { ...entry, argv, payload: { sha256: input.payload.sha256, bytes: input.payload.bytes }, startedAt: new Date().toISOString() });
  mkdirSync(paths.root, { recursive: true, mode: 0o700 });
  writeFileSync(files.schema, JSON.stringify(input.schema, null, 2) + '\n');
  const run = await runProcess({ path: executable.path, argv, input: input.payload.buffer, fds: openFiles(files), env: launchEnv({ home: input.home, paths }), cwd: paths.snapshot, adapter, deadline, stallSeconds: limits(input).stallSeconds, testOnly: input.testOnlyProcess });
  return judge({ adapter, files, run, ...limits(input), baseline });
}

// The thread's claim in the home, or why it cannot be taken. Removed only after a call the kit watched to its end and
// whose process group it showed empty.
function claimOf(home, thread, ids) {
  const path = join(home, `${thread}.claim`);
  try { writeFileSync(path, JSON.stringify(ids) + '\n', { flag: 'wx' }); return { path }; }
  catch (error) { return { held: error.code === 'EEXIST', problem: error.code === 'EEXIST' ? `${path} exists` : `the claim cannot be made (${error.code ?? 'unknown'})` }; }
}

// The seal of decision 22, taken under the thread's claim.
function sealAfter({ adapter, home, thread, ids }) {
  const claim = claimOf(home, thread, ids);
  if (claim.problem) return { sealProblem: claim.problem };
  try { const sealed = sealOf({ adapter, home, thread }); return sealed.seal ? { seal: sealed.seal } : { sealProblem: sealed.problem }; }
  finally { rmSync(claim.path, { force: true }); }
}

// Amended decision 22: the permissions the sealed rollout records, read from the sealed bytes themselves, or after the
// continuation from what it appended to them; the first difference from what the kit set, or null.
function grantsProblem({ adapter, seal, expected, resumed = false }) {
  let bytes;
  try { bytes = readFileSync(seal.rollout); } catch (error) { return `the rollout cannot be read (${error.code ?? 'unknown'})`; }
  const sealed = bytes.subarray(0, seal.size);
  if (bytesDigest(sealed) !== seal.sha256 || (resumed ? bytes.length <= seal.size : bytes.length !== seal.size)) return 'the rollout is not the sealed one';
  const differs = adapter.grantsDiffer((resumed ? bytes.subarray(seal.size) : sealed).toString('utf8'), expected, { meta: !resumed });
  return differs && (resumed ? `the resumed turn: ${differs}` : differs);
}

function firstOf(judged, files, validate) {
  const { stream, usage, message } = judged;
  if (judged.failure) return internal(judged.failure, judged.detail, usage);
  if (stream.malformed || stream.disordered || !stream.session || stream.turns !== 1 || stream.completed !== 1)
    return internal('final-message', `the event stream is incomplete or inconsistent (${stream.threads} thread(s), ${stream.turns} turn(s) started, ${stream.completed} completed${stream.malformed ? ', a line is not an event' : ''})`, usage);
  if (message.problem) return internal('final-message', message.problem, usage);
  const refused = refusedFirst(validate(message.value), usage);
  if (refused) return refused;
  return answered({ session: stream.session, usage, message: message.value, files: { stream: files.stream, last: files.last }, streamed: judged.streamed });
}

// One launch of a first answer into `files`; `settle` records its result and returns what the caller gets.
async function launchFirst({ input, ids, paths, files, settle }) {
  const { home } = input;
  const refused = prepareHome({ home, paths });
  if (refused) return settle(internal(refused.failure, refused.detail, NOTHING_SPENT));
  const executable = resolveExecutable({ pin: input.pin, env: launchEnv({ home, paths }), testOnlyIdentify: input.testOnlyIdentify });
  if (!executable.usable) return settle(internal('executable', executable.detail, NOTHING_SPENT));
  const adapter = adapterOf(executable), argv = adapter.first({ dir: paths.snapshot, schema: files.schema, last: files.last });
  const judged = await launch({ input, paths, files, argv, adapter, executable, kind: 'first', entry: { briefDigest: input.briefDigest, executable: manifestOf(executable) } });
  const result = firstOf(judged, files, input.validate);
  if (judged.unproved) return settle(result, { sealProblem: 'the end of the first call\'s process group was not established' });
  if (result.outcome !== 'answered') return settle(result);
  return settle(result, sealAfter({ adapter, home, thread: result.session, ids }));
}
const settled = (instance, ids, entry) => { settleCall(instance, ids, 'first', entry, entry.result.later === 'internal' ? entry.result.failure : null); return entry.result; };

// Note of 2026-12-30 on decision 18: a first call whose answer is unusable is made once more for a caller that gives
// `retryProblem`, which says why the review's evidence no longer allows it, or null. The bytes sent are the first call's, which
// the disclosure check passed: kept beside its files until the retry is settled, so that a cut command can still make it, and
// held to `sealedPayload`, what the claim's sealed manifest names for this call.
async function retryCall(input, ids, paths) {
  const { instance } = input, failed = callOf(instance, ids, 'first'), files = paths.retry, buffer = keptPayload(files.payload, failed.payload, input.sealedPayload);
  const problem = failed.briefDigest !== input.briefDigest ? 'the recorded call names another brief digest than the brief'
    : batchFailure(instance, ids.runId) ? 'an external call of the batch failed meanwhile' : !buffer ? 'the kept payload or its record is missing, or is not what the sealed manifest names' : input.retryProblem();
  if (problem) return dropRetry(instance, ids, problem);
  startRetry(instance, ids);
  const settle = (result, sealed = {}) => settled(instance, ids, { result: result.outcome === 'answered' ? result : retriedInVain(failed.result, result), ...sealed });
  const result = await launchFirst({ input: { ...input, payload: { ...input.sealedPayload, buffer } }, ids, paths, files, settle });
  discard([files.payload]);
  return result;
}
function keptPayload(path, recorded, sealed) {
  if (!sealed || recorded?.sha256 !== sealed.sha256 || recorded.bytes !== sealed.bytes) return null;
  try { const bytes = readFileSync(path); return bytesDigest(bytes) === sealed.sha256 ? bytes : null; } catch { return null; }
}
// A retry due that is not made: the first failure stands, with its consequence for the batch.
export function dropRetry(instance, ids, problem) {
  const { result: failed } = callOf(instance, ids, 'first');
  const result = settled(instance, ids, { result: internal(failed.failure, `${failed.detail}; not retried: ${problem}`, failed.usage), retryDue: false });
  discard([reviewPaths({ instance, ...ids }).retry.payload]);
  return result;
}

export async function firstCall(input) {
  requireContract(input);
  const { instance } = input, ids = idsOf(input), paths = reviewPaths(input);
  const unreadable = stateProblem(instance, ids.runId);
  if (unreadable) return internal('executable', `${unreadable}; nothing is launched`);
  const earlier = callOf(instance, ids, 'first');
  if (earlier) return earlier.retryDue ? retryCall(input, ids, paths) : earlierResult({ instance, ids, kind: 'first', earlier });
  let due = false;
  const result = await launchFirst({ input, ids, paths, files: paths.first, settle: (result, sealed = {}) => {
    // A reviewer not shown ended may still be running: no second one is started beside it.
    due = Boolean(input.retryProblem) && result.failure === 'final-message' && !sealed.sealProblem;
    if (!due) return settled(instance, ids, { result, ...sealed });
    writeFileSync(paths.retry.payload, input.payload.buffer);
    settleCall(instance, ids, 'first', { result, retryDue: true });
    return result;
  } });
  return due ? retryCall(input, ids, paths) : result;
}

function secondOf(judged, files, session, validate) {
  const { stream, usage, message } = judged;
  if (judged.failure) return unaccepted('call', judged.detail, { failure: judged.failure, usage });
  if (stream.malformed) return unaccepted('final-message', 'a line of the event stream is not an event', { usage });
  if (stream.threads !== 1 || stream.session !== session) return unaccepted('thread', `the stream names ${stream.threads ? 'another thread or more than one' : 'no thread'}`, { usage });
  if (stream.disordered || stream.turns !== 1 || stream.completed !== 1) return unaccepted('turns', `${stream.turns} turn(s) started, ${stream.completed} completed${stream.disordered ? ', out of order' : ''}`, { usage });
  if (message.problem) return unaccepted('final-message', message.problem, { usage });
  const refusal = refusalOf(validate(message.value));
  if (refusal !== null) return unaccepted('final-message', refusal, { usage });
  return answered({ session, usage, message: message.value, files: { stream: files.stream, last: files.last }, streamed: judged.streamed });
}

export async function continueCall(input) {
  requireContract(input);
  const { instance, home } = input, ids = idsOf(input), paths = reviewPaths(input), files = paths.second;
  const unreadable = stateProblem(instance, ids.runId);
  if (unreadable) return unaccepted('call', `${unreadable}; nothing is launched`, { failure: 'executable' });
  const earlier = callOf(instance, ids, 'second');
  if (earlier) return earlierResult({ instance, ids, kind: 'second', earlier });
  const first = callOf(instance, ids, 'first');
  if (first?.result?.outcome !== 'answered') throw new KitError('A continuation follows an answered first call of the same review');
  const settle = result => { settleCall(instance, ids, 'second', { result }); return result; };
  const refuse = (condition, detail, more) => settle(unaccepted(condition, detail, { ...more, usage: NOTHING_SPENT }));
  const adapter = adapterOf(first.executable), session = first.result.session, seal = first.seal;
  if (!UUID.test(session)) return refuse('thread', 'the first call\'s session id is not a UUID');
  if (!seal) return refuse('store', first.sealProblem ?? 'no seal was recorded after the first call');
  if (session !== seal.thread) return refuse('store', 'the session recorded for the first call is not the thread its seal names');
  const refused = prepareHome({ home, paths });
  if (refused) return refuse('call', refused.detail, { failure: refused.failure });
  const trust = trusted(input.pin, input.testOnlyIdentify);
  if (trust.problem || trust.sha256 !== first.executable.sha256) return refuse('call', 'the executable is not the one the first call ran', { failure: 'executable' });
  const claim = claimOf(home, session, ids);
  if (claim.problem) return refuse(claim.held ? 'claim' : 'call', claim.problem, claim.held ? {} : { failure: 'executable' });
  let held = false;
  try {
    const changed = sealHolds({ adapter, home, seal });
    if (changed) return refuse('store', changed);
    const expected = adapter.expected({ snapshot: paths.snapshot, home }), granted = grantsProblem({ adapter, seal, expected });
    if (granted) return refuse('permissions', granted);
    const executable = { ...first.executable, path: trust.path }, argv = adapter.second({ dir: paths.snapshot, schema: files.schema, last: files.last, session });
    held = true;
    const judged = await launch({ input, paths, files, argv, adapter, executable, kind: 'second', entry: { claimTaken: true, briefDigest: input.briefDigest, executable: manifestOf(executable) }, baseline: first.result.usage.cumulative });
    held = judged.unproved === true;
    const result = held ? unaccepted('call', judged.failure ? judged.detail : 'the end of the reviewer\'s process group was not established', { failure: 'timeout', usage: judged.usage })
      : secondOf(judged, files, session, input.validate), grew = result.outcome === 'answered' ? sealGrew(seal) : null;
    if (grew) return settle(unaccepted('store', grew, { usage: result.usage }));
    const resumed = result.outcome === 'answered' ? grantsProblem({ adapter, seal, expected, resumed: true }) : null;
    return settle(resumed ? unaccepted('permissions', resumed, { usage: result.usage }) : result);
  } finally { if (!held) rmSync(claim.path, { force: true }); }
}
