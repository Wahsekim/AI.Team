import { writeFileSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { adapterOf, resolveExecutable, trusted, manifestOf, UUID } from './codex-executable.mjs';
import { openFiles, launched, runProcess, processStart, recover, judge } from './codex-process.mjs';
import { CHANNELS, launchEnv, keyOf, prepareHome } from './codex-home.mjs';
import { reviewPaths, callOf, recordCall, settleCall, sealOf, sealHolds } from './external-call-state.mjs';
import { answered, internal, unaccepted, NO_USAGE } from './external-call-shapes.mjs';

// ADR 0012 decisions 18 and 22: the first call of an external review and its one continuation. Each call is launched at
// most once: its result is recorded with the batch, and a call whose files exist is judged from them, never run again.
// The caller holds the command lease of decision 5, has made the snapshot in reviewPaths(...).snapshot, and names the
// pinned executable, the Codex home and its credential channel, and the validator of the final message.
const idsOf = ({ runId, reviewer, attempt }) => ({ runId, reviewer, attempt });
function requireContract(input) {
  if (typeof input.validate !== 'function') throw new TypeError('An external call needs the caller\'s validator of its final message');
  if (!CHANNELS.includes(input.credential)) throw new TypeError(`An external call names its credential channel: ${CHANNELS.join(' or ')}`);
  if (typeof input.home !== 'string') throw new TypeError('An external call names its Codex home');
}
const limits = input => ({ timeoutSeconds: input.timeoutSeconds, stallSeconds: input.stallSeconds ?? input.timeoutSeconds });

async function launch({ input, paths, files, argv, adapter, executable, kind, entry, baseline }) {
  const ids = idsOf(input), deadline = Date.now() + input.timeoutSeconds * 1000;
  writeFileSync(files.schema, JSON.stringify(input.schema, null, 2) + '\n');
  recordCall(input.instance, ids, kind, { ...entry, argv, payload: { sha256: input.payload.sha256, bytes: input.payload.bytes }, startedAt: new Date().toISOString() });
  const fds = openFiles(files);
  const admit = pid => {
    const started = processStart(pid);
    if (!started) return 'the reviewer process could not be identified';
    recordCall(input.instance, ids, kind, { process: { pid, started, deadline } });
    const trust = trusted(input.pin, input.identify);
    return trust.path === executable.path && trust.sha256 === executable.sha256 ? null : trust.problem ?? `${executable.path} changed since it was checked`;
  };
  const env = launchEnv({ home: input.home, paths, key: keyOf(input.credential) });
  const run = await runProcess({ path: executable.path, argv, input: input.payload.buffer, fds, env, cwd: paths.snapshot, ended: files.ended, adapter, deadline, stallSeconds: limits(input).stallSeconds, admit });
  return judge({ adapter, files, run, ...limits(input), baseline });
}

// A launched call whose kit died: its running process stopped first, then its files judged when they can be.
async function rejudge({ input, files, adapter, earlier, baseline }) {
  const recovered = await recover({ process: earlier?.process, files });
  return recovered.failure ? { failure: recovered.failure, detail: recovered.detail, usage: NO_USAGE } : judge({ adapter, files, run: recovered.run, ...limits(input), baseline });
}

function firstOf(judged, files, validate) {
  const { stream, usage, message } = judged;
  if (judged.failure) return internal(judged.failure, judged.detail, usage);
  if (stream.malformed || stream.disordered || !stream.session || stream.turns !== 1 || stream.completed !== 1)
    return internal('final-message', `the event stream is incomplete or inconsistent (${stream.threads} thread(s), ${stream.turns} turn(s) started, ${stream.completed} completed${stream.malformed ? ', a line is not an event' : ''})`, usage);
  if (message.problem) return internal('final-message', message.problem, usage);
  if (validate(message.value) !== true) return internal('final-message', 'the final message does not pass the caller\'s validation', usage);
  return answered({ session: stream.session, usage, message: message.value, files: { stream: files.stream, last: files.last } });
}

export async function firstCall(input) {
  requireContract(input);
  const { instance, home } = input, ids = idsOf(input), paths = reviewPaths(input), files = paths.first;
  const earlier = callOf(instance, ids, 'first');
  if (earlier?.result) return earlier.result;
  const settle = (result, adapter = null, payloadDigest = null) => {
    const sealed = result.outcome === 'answered' ? sealOf({ adapter, home, thread: result.session, payloadDigest }) : {};
    settleCall(instance, ids, 'first', { result, ...(sealed.seal ? { seal: sealed.seal } : {}), ...(sealed.problem ? { sealProblem: sealed.problem } : {}) }, result.later === 'internal' ? result.failure : null);
    return result;
  };
  if (launched(files)) {
    const adapter = adapterOf(earlier?.executable);
    if (!adapter) return settle(internal('executable', 'a launched call has no record to judge it by'));
    return settle(firstOf(await rejudge({ input, files, adapter, earlier }), files, input.validate), adapter, earlier.payload?.sha256);
  }
  const refused = prepareHome({ home, credential: input.credential, paths });
  if (refused) return settle(internal(refused.failure, refused.detail));
  const executable = resolveExecutable({ pin: input.pin, env: launchEnv({ home, paths }), identify: input.identify });
  if (!executable.usable) return settle(internal('executable', executable.detail));
  const adapter = adapterOf(executable), argv = adapter.first({ dir: paths.snapshot, schema: files.schema, last: files.last });
  const judged = await launch({ input, paths, files, argv, adapter, executable, kind: 'first', entry: { briefDigest: input.briefDigest, executable: manifestOf(executable) } });
  return settle(firstOf(judged, files, input.validate), adapter, input.payload.sha256);
}

function secondOf(judged, files, session, validate) {
  const { stream, usage, message } = judged;
  if (judged.failure) return unaccepted('call', judged.detail, { failure: judged.failure, usage });
  if (stream.malformed) return unaccepted('final-message', 'a line of the event stream is not an event', { usage });
  if (stream.threads !== 1 || stream.session !== session) return unaccepted('thread', `the stream names ${stream.threads ? 'another thread or more than one' : 'no thread'}`, { usage });
  if (stream.disordered || stream.turns !== 1 || stream.completed !== 1) return unaccepted('turns', `${stream.turns} turn(s) started, ${stream.completed} completed${stream.disordered ? ', out of order' : ''}`, { usage });
  if (message.problem) return unaccepted('final-message', message.problem, { usage });
  if (validate(message.value) !== true) return unaccepted('final-message', 'the final message does not pass the caller\'s validation', { usage });
  return answered({ session, usage, message: message.value, files: { stream: files.stream, last: files.last } });
}

// A claim this batch's reviewer left when its kit died is released by the restart that judges the call.
const ownClaim = (path, { runId, reviewer }) => { try { const held = JSON.parse(readFileSync(path, 'utf8')); return held.runId === runId && held.reviewer === reviewer; } catch { return false; } };

export async function continueCall(input) {
  requireContract(input);
  const { instance, home } = input, ids = idsOf(input), paths = reviewPaths(input), files = paths.second;
  const earlier = callOf(instance, ids, 'second');
  if (earlier?.result) return earlier.result;
  const first = callOf(instance, ids, 'first');
  if (first?.result?.outcome !== 'answered') throw new Error('A continuation follows an answered first call of the same review');
  const settle = result => { settleCall(instance, ids, 'second', { result }); return result; };
  const adapter = adapterOf(first.executable), session = first.result.session, baseline = first.result.usage.cumulative;
  if (!UUID.test(session)) return settle(unaccepted('thread', 'the first call\'s session id is not a UUID'));
  const claim = join(home, `${session}.claim`);
  if (launched(files)) {
    const result = settle(secondOf(await rejudge({ input, files, adapter, earlier, baseline }), files, session, input.validate));
    if (ownClaim(claim, ids)) rmSync(claim, { force: true });
    return result;
  }
  if (!first.seal) return settle(unaccepted('store', first.sealProblem ?? 'no seal was recorded after the first call'));
  const refused = prepareHome({ home, credential: input.credential, paths });
  if (refused) return settle(unaccepted('call', refused.detail, { failure: refused.failure }));
  const trust = trusted(input.pin, input.identify);
  if (trust.problem || trust.sha256 !== first.executable.sha256) return settle(unaccepted('call', 'the executable is not the one the first call ran', { failure: 'executable' }));
  try { writeFileSync(claim, JSON.stringify({ ...ids, pid: process.pid }) + '\n', { flag: 'wx' }); }
  catch (error) { if (error.code === 'EEXIST') return settle(unaccepted('claim', `${claim} exists`)); return settle(unaccepted('call', `the claim cannot be made (${error.code ?? 'unknown'})`, { failure: 'executable' })); }
  try {
    const changed = sealHolds({ adapter, home, seal: first.seal });
    if (changed) return settle(unaccepted('store', changed));
    const executable = { ...first.executable, path: trust.path }, argv = adapter.second({ dir: paths.snapshot, schema: files.schema, last: files.last, session });
    return settle(secondOf(await launch({ input, paths, files, argv, adapter, executable, kind: 'second', entry: { claimTaken: true, executable: manifestOf(executable) }, baseline }), files, session, input.validate));
  } finally { rmSync(claim, { force: true }); }
}
