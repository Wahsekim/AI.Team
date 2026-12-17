import { writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { adapterOf, unchanged, manifestOf } from './codex-executable.mjs';
import { openFiles, runProcess, judge } from './codex-process.mjs';
import { reviewPaths, callOf, recordCall, recordFailure, makeHome, storeDigest } from './external-call-state.mjs';
import { answered, internal, unaccepted } from './external-call-shapes.mjs';

// ADR 0012 decisions 18 and 22: the first call of an external review and its one continuation. Each call is launched at
// most once: its result is recorded with the batch, and a call whose files exist is judged from them, never run again.
// The caller holds the command lease of decision 5 and has made the snapshot in reviewPaths(...).snapshot.
const idsOf = ({ runId, reviewer, attempt }) => ({ runId, reviewer, attempt });

async function launch({ input, paths, files, argv, adapter, entry, kind }) {
  writeFileSync(files.schema, JSON.stringify(input.schema, null, 2) + '\n');
  const fds = openFiles(files);
  recordCall(input.instance, idsOf(input), kind, { ...entry, argv, payload: { sha256: input.payload.sha256, bytes: input.payload.bytes }, startedAt: new Date().toISOString() });
  const env = { ...(input.env ?? process.env), [adapter.homeVariable]: paths.home };
  const run = await runProcess({ path: input.executable.path, argv, input: input.payload.buffer, fds, env, cwd: paths.snapshot, adapter, timeoutSeconds: input.timeoutSeconds, stallSeconds: input.stallSeconds });
  return judge({ adapter, files, run, timeoutSeconds: input.timeoutSeconds, stallSeconds: input.stallSeconds });
}

function firstOf(judged, files) {
  const { stream, usage, message } = judged;
  if (judged.failure) return internal(judged.failure, judged.detail, usage);
  if (stream.malformed || !stream.session || stream.turns !== 1 || stream.completed !== 1)
    return internal('final-message', `the event stream is incomplete (${stream.session ? `${stream.turns} turn(s) started, ${stream.completed} completed` : 'no thread started'}${stream.malformed ? ', a line is not an event' : ''})`, usage);
  if (message.problem) return internal('final-message', message.problem, usage);
  return answered({ session: stream.session, usage, message: message.value, files: { stream: files.stream, last: files.last } });
}

export async function firstCall(input) {
  const { instance, executable } = input, ids = idsOf(input), paths = reviewPaths(input), files = paths.first;
  const earlier = callOf(instance, ids, 'first');
  if (earlier?.result) return earlier.result;
  const settle = (result, extra = {}) => {
    recordCall(instance, ids, 'first', { result, ...extra });
    if (result.outcome === 'internal') recordFailure(instance, ids, result.failure);
    return result;
  };
  const adapter = adapterOf(earlier?.executable ?? executable);
  if (existsSync(files.stream))
    return settle(adapter ? firstOf(judge({ adapter, files, run: null }), files) : internal('executable', 'a launched call has no adapter entry to judge it'));
  if (!executable.usable) return settle(internal('executable', executable.detail));
  if (!unchanged(executable)) return settle(internal('executable', `${executable.path} changed since it was resolved`));
  makeHome(paths.home, input.authFile);
  const argv = adapter.first({ dir: paths.snapshot, schema: files.schema, last: files.last });
  const result = firstOf(await launch({ input, paths, files, argv, adapter, kind: 'first', entry: { briefDigest: input.briefDigest, executable: manifestOf(executable) } }), files);
  return settle(result, result.outcome === 'answered' ? { storeDigest: storeDigest(paths.home, adapter.store) } : {});
}

function secondOf(judged, files, session) {
  const { stream, usage, message } = judged;
  if (judged.failure) return unaccepted('call', judged.detail, { failure: judged.failure, usage });
  if (stream.malformed) return unaccepted('final-message', 'a line of the event stream is not an event', { usage });
  if (!stream.threads.length || stream.threads.some(thread => thread !== session)) return unaccepted('thread', `the stream names ${stream.threads.length ? 'another thread' : 'no thread'}`, { usage });
  if (stream.turns !== 1 || stream.completed !== 1) return unaccepted('turns', `${stream.turns} turn(s) started, ${stream.completed} completed`, { usage });
  if (message.problem) return unaccepted('final-message', message.problem, { usage });
  return answered({ session, usage, message: message.value, files: { stream: files.stream, last: files.last } });
}

// A claim this batch's reviewer left when its process died is released by the restart that judges the call.
const ownClaim = (path, { runId, reviewer }) => { try { const held = JSON.parse(readFileSync(path, 'utf8')); return held.runId === runId && held.reviewer === reviewer; } catch { return false; } };

export async function continueCall(input) {
  const { instance, executable } = input, ids = idsOf(input), paths = reviewPaths(input), files = paths.second;
  const earlier = callOf(instance, ids, 'second');
  if (earlier?.result) return earlier.result;
  const first = callOf(instance, ids, 'first');
  if (first?.result?.outcome !== 'answered') throw new Error('A continuation follows an answered first call of the same review');
  const settle = result => { recordCall(instance, ids, 'second', { result }); return result; };
  const adapter = adapterOf(first.executable), session = first.result.session;
  if (existsSync(files.stream)) {
    const result = settle(secondOf(judge({ adapter, files, run: null }), files, session));
    if (ownClaim(paths.claim, ids)) rmSync(paths.claim, { force: true });
    return result;
  }
  if (!executable.usable || executable.sha256 !== first.executable.sha256 || !unchanged(executable))
    return settle(unaccepted('call', 'the executable is not the one the first call ran', { failure: 'executable' }));
  try { writeFileSync(paths.claim, JSON.stringify({ ...ids, pid: process.pid }) + '\n', { flag: 'wx' }); }
  catch (error) { if (error.code === 'EEXIST') return settle(unaccepted('claim', `${paths.claim} exists`)); throw error; }
  try {
    if (storeDigest(paths.home, adapter.store) !== first.storeDigest) return settle(unaccepted('store', 'its digest differs from the one recorded after the first call'));
    const argv = adapter.second({ dir: paths.snapshot, schema: files.schema, last: files.last, session });
    return settle(secondOf(await launch({ input, paths, files, argv, adapter, kind: 'second', entry: { claimTaken: true, executable: manifestOf(executable) } }), files, session));
  } finally { rmSync(paths.claim, { force: true }); }
}
