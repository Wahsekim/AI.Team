import { openSync, closeSync, fstatSync, readSync, readFileSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { bytesDigest } from '../loop/contracts.mjs';
import { usageOf } from './external-call-shapes.mjs';

// ADR 0012 decisions 18 and 22: one codex process. Its event stream, standard error and final message go to files the
// kit creates before the launch, read only while the kit watches the call.
const POLL_MS = 50, PROBE_MS = 2000, PROBE_EVERY_MS = 20;

export function openFiles(files) {
  writeFileSync(files.last, '');
  return { stream: openSync(files.stream, 'w+'), stderr: openSync(files.stderr, 'w') };
}

// The supervisor's descriptors: 0 the payload, 1 the stream, 2 standard error, 3 the lifeline only the kit holds open,
// 4 the reviewer's exit status for the kit. Every signal to the group comes from inside it. The supervisor first checks
// that it leads its group (a group named by its own pid exists only if it does); if not, it exits NOT_LEADER, having
// started and signalled nothing. The kit stops a call by closing the lifeline; the timer stops it at the deadline even
// with the kit frozen. After the reviewer the supervisor reports its status and kills the group, itself included.
// It is a constant script inside the kit's trust boundary: its arguments are the kit's (seconds, executable, argv).
const NOT_LEADER = 125;
const LEADER = `kill -s 0 -- -$$ 2>/dev/null || exit ${NOT_LEADER}`;
const WATCHERS = '( read -r _ <&3; kill -s KILL 0 ) 4>&- & ( sleep "$1"; kill -s KILL 0 ) 3<&- 4>&- &';
const REVIEWER = 'shift; "$@" <&5 3<&- 4>&- 5<&- & pid=$!; exec 5<&-';
const END = 'wait "$pid"; echo "$?" >&4; exec 4>&-; kill -s KILL 0';
const SUPERVISOR = [LEADER, 'exec 5<&0 0</dev/null', WATCHERS, REVIEWER, END].join('\n');

const bytesOf = (fd, from, to) => { const chunk = Buffer.alloc(to - from); readSync(fd, chunk, 0, chunk.length, from); return chunk; };

// Signal 0 only: the group is empty when the answer is "no such process".
export const groupGone = pgid => { try { process.kill(-pgid, 0); return false; } catch (error) { return error.code === 'ESRCH'; } };
async function emptied(pgid, probe) {
  for (const until = Date.now() + PROBE_MS; ;) {
    if (probe(pgid)) return true;
    if (Date.now() >= until) return false;
    await sleep(PROBE_EVERY_MS);
  }
}

// The reviewer's status as the supervisor reported it, or why there is none.
function endOf({ code, signal }, status) {
  if (/^\d+\n$/.test(status)) return { code: Number(status), signal: null };
  if (code === NOT_LEADER && signal === null && status === '') return { refusal: 'the supervisor did not lead its own process group; nothing was started or signalled' };
  return { code: null, signal, lost: true };
}

// Runs the process with the buffer on standard input and nothing appended. The kit stops its group at the deadline, when
// the stream has been quiet for stallSeconds, or at an event the adapter calls fatal; an end after the deadline is a
// timeout whoever stopped it. Output after the stop is not judged. Once the supervisor is gone the kit closes the
// lifeline and waits for the group to be shown empty; `unproved` says it was not. `testOnly` is for tests alone: `attached`
// spawns without a group of its own, `probe` replaces the signal-0 probe.
export function runProcess({ path, argv, input, fds, env, cwd, adapter, deadline, stallSeconds, testOnly = {} }) {
  return new Promise(resolve => {
    let stopped = null, cut = null, seen = 0, pending = '', quietSince = Date.now(), finished = false, exited, status = '', timer, poll;
    const seconds = Math.max(0, (deadline - Date.now()) / 1000).toFixed(3);
    const child = spawn('/bin/sh', ['-c', SUPERVISOR, 'codex-call', seconds, path, ...argv], { cwd, env, stdio: ['pipe', fds.stream, fds.stderr, 'pipe', 'pipe'], detached: !testOnly.attached });
    const stop = reason => {
      if (stopped) return;
      stopped = reason; cut = fstatSync(fds.stream).size;
      child.stdio[3]?.destroy();
    };
    const finish = async outcome => {
      if (finished) return;
      finished = true; clearTimeout(timer); clearInterval(poll);
      if (!stopped && Date.now() >= deadline) stopped = 'timeout';
      const at = cut ?? fstatSync(fds.stream).size;
      closeSync(fds.stream); closeSync(fds.stderr);
      const proved = outcome.spawnError || await emptied(child.pid, testOnly.probe ?? groupGone);
      resolve({ stopped, cut: at, ...outcome, ...(proved ? {} : { unproved: true }) });
    };
    child.once('error', error => finish({ spawnError: error.code ?? 'unknown' }));
    if (!child.pid) return;
    child.stdio[3].on('error', () => { /* the supervisor is gone; its exit is judged */ });
    child.stdio[4].on('data', chunk => { status += chunk; });
    child.once('exit', (code, signal) => { exited = { code, signal }; child.stdio[3].destroy(); });
    child.once('close', () => finish(endOf(exited, status)));
    timer = setTimeout(() => stop('timeout'), Math.max(0, deadline - Date.now()));
    poll = setInterval(() => {
      const size = fstatSync(fds.stream).size;
      if (size === seen) { if (Date.now() - quietSince >= stallSeconds * 1000) stop('stall'); return; }
      const lines = (pending + bytesOf(fds.stream, seen, size).toString('utf8')).split('\n');
      seen = size; quietSince = Date.now(); pending = lines.pop();
      for (const line of lines) { try { if (adapter.fatal(JSON.parse(line))) stop('failure'); } catch { /* judged later */ } }
    }, POLL_MS);
    child.stdin.on('error', () => { /* the process left without reading it all; its exit is judged */ });
    child.stdin.end(input);
  });
}

const messageOf = text => {
  if (!text.trim()) return { problem: 'the final message file is empty' };
  try { const value = JSON.parse(text); return value && typeof value === 'object' && !Array.isArray(value) ? { value } : { problem: 'the final message is not a JSON object' }; }
  catch { return { problem: 'the final message is not JSON' }; }
};
const bytesUpTo = (path, end) => { try { const bytes = readFileSync(path); return end === undefined ? bytes : bytes.subarray(0, end); } catch { return null; } };
const read = (path, end) => (bytesUpTo(path, end) ?? Buffer.alloc(0)).toString('utf8');

// What the call's files hold after `run`. The detail is the kit's own words, never the provider's
// text, so no value the process saw can reach a record. `baseline` is the thread's usage before this call.
export function judge({ adapter, files, run, timeoutSeconds, stallSeconds, baseline = null }) {
  // One read is parsed and hashed, so the transcript sealed is the stream judged.
  const streamBytes = bytesUpTo(files.stream, run.cut), stream = adapter.read((streamBytes ?? Buffer.alloc(0)).toString('utf8')), usage = usageOf(stream.usage, baseline);
  const unproved = Boolean(run.unproved), end = unproved ? '; the end of its process group was not established' : '';
  const at = (failure, detail) => ({ failure, detail: detail + end + (stream.malformed ? '; a line of the stream is not an event' : ''), usage, stream, unproved });
  if (run.refusal) return at('executable', run.refusal);
  if (run.spawnError) return at('executable', `the executable could not be started (${run.spawnError})`);
  if (run.stopped === 'timeout') return at('timeout', `stopped at the time limit of ${timeoutSeconds} seconds; later output ignored`);
  if (run.stopped === 'stall') return at('timeout', `stopped after the stream stalled for ${stallSeconds} seconds; later output ignored`);
  if (run.stopped === 'failure' && unproved) return at('timeout', 'stopped at an event the adapter calls fatal; later output ignored');
  if (run.lost && !run.stopped) return at('executable', 'the supervisor ended without the reviewer\'s exit status; its output is not judged');
  if (run.stopped === 'failure' || stream.failed || run.code !== 0) {
    const said = [...stream.errors, read(files.stderr)].join('\n'), exit = run.code === undefined || run.code === null ? '' : ` (exit ${run.code})`;
    if (adapter.signatures.unusable.test(said)) return at('executable', `the CLI refused the reviewer's permission profile or its sandbox did not start${exit}; no broader profile is tried`);
    if (adapter.signatures.context.test(said)) return at('context', `the provider refused the payload for its context window${exit}`);
    if (adapter.signatures.authentication.test(said)) return at('authentication', `authentication was missing, expired or refused${exit}; no login is attempted`);
    if (adapter.signatures.limit.test(said)) return at('provider', `the provider reported a usage limit${exit}; no wait for a reset`);
    if (!stream.events) return at('executable', `the process ended${exit} without an event; the cause is uncertain (startup, configuration or an upstream failure)`);
    return at('provider', `the provider reported an error the adapter does not recognise${exit}`);
  }
  return { usage, stream, message: messageOf(read(files.last)), unproved, streamed: streamBytes && { bytes: streamBytes.length, digest: bytesDigest(streamBytes) } };
}
