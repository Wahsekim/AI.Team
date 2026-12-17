import { openSync, closeSync, fstatSync, readSync, readFileSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { usageOf } from './external-call-shapes.mjs';

// ADR 0012 decisions 18 and 22: one codex process. Its event stream, standard error and final message go to files the
// kit creates before the launch, read only while the kit watches the call.
const POLL_MS = 50;

export function openFiles(files) {
  writeFileSync(files.last, '');
  return { stream: openSync(files.stream, 'w+'), stderr: openSync(files.stderr, 'w') };
}

// The supervisor leads the reviewer's process group and stops all of it when the kit dies (end of file on the lifeline,
// descriptor 3, that only the kit holds open) or when its own timer reaches the deadline, with no help from the kit.
// After the reviewer it stops what the reviewer left in the group and exits with the reviewer's status.
// It is a constant script inside the kit's trust boundary: its arguments are the kit's (seconds, executable, argv).
const SUPERVISOR = 'exec 4<&0 0</dev/null; ( read -r _ <&3; kill -s KILL 0 ) & ( sleep "$1"; kill -s KILL 0 ) 3<&- & shift; '
  + '"$@" <&4 3<&- 4<&- & pid=$!; exec 4<&-; wait "$pid"; status=$?; trap \'exit "$status"\' TERM; kill -s TERM 0; exit "$status"';

const bytesOf = (fd, from, to) => { const chunk = Buffer.alloc(to - from); readSync(fd, chunk, 0, chunk.length, from); return chunk; };

// Runs the process with the buffer on standard input and nothing appended. The kit stops its group at the deadline, when
// the stream has been quiet for stallSeconds, or at an event the adapter calls fatal; an end after the deadline is a
// timeout whoever stopped it. Output after the stop is not judged.
export function runProcess({ path, argv, input, fds, env, cwd, adapter, deadline, stallSeconds }) {
  return new Promise(resolve => {
    let stopped = null, cut = null, seen = 0, pending = '', quietSince = Date.now(), finished = false, timer, poll;
    const seconds = Math.max(0, (deadline - Date.now()) / 1000).toFixed(3);
    const child = spawn('/bin/sh', ['-c', SUPERVISOR, 'codex-call', seconds, path, ...argv], { cwd, env, stdio: ['pipe', fds.stream, fds.stderr, 'pipe'], detached: true });
    const stop = reason => {
      if (stopped) return;
      stopped = reason; cut = fstatSync(fds.stream).size;
      try { process.kill(-child.pid, 'SIGKILL'); } catch { /* already gone */ }
    };
    const finish = outcome => {
      if (finished) return;
      finished = true; clearTimeout(timer); clearInterval(poll);
      if (!stopped && Date.now() >= deadline) stopped = 'timeout';
      const at = cut ?? fstatSync(fds.stream).size;
      closeSync(fds.stream); closeSync(fds.stderr); child.stdio[3]?.destroy();
      resolve({ stopped, cut: at, ...outcome });
    };
    child.once('error', error => finish({ spawnError: error.code ?? 'unknown' }));
    child.once('exit', (code, signal) => finish({ code, signal }));
    if (!child.pid) return;
    child.stdio[3].on('error', () => { /* the supervisor is gone; its exit is judged */ });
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
const read = (path, end) => { try { const bytes = readFileSync(path); return (end === undefined ? bytes : bytes.subarray(0, end)).toString('utf8'); } catch { return ''; } };

// What the call's files hold after `run`. The detail is the kit's own words, never the provider's
// text, so no value the process saw can reach a record. `baseline` is the thread's usage before this call.
export function judge({ adapter, files, run, timeoutSeconds, stallSeconds, baseline = null }) {
  const stream = adapter.read(read(files.stream, run.cut)), usage = usageOf(stream.usage, baseline);
  const at = (failure, detail) => ({ failure, detail: detail + (stream.malformed ? '; a line of the stream is not an event' : ''), usage, stream });
  if (run.refusal) return at('executable', run.refusal);
  if (run.spawnError) return at('executable', `the executable could not be started (${run.spawnError})`);
  if (run.stopped === 'timeout') return at('timeout', `stopped at the time limit of ${timeoutSeconds} seconds; later output ignored`);
  if (run.stopped === 'stall') return at('timeout', `stopped after the stream stalled for ${stallSeconds} seconds; later output ignored`);
  if (run.stopped === 'failure' || stream.failed || run.code !== 0) {
    const said = [...stream.errors, read(files.stderr)].join('\n'), exit = run.code === undefined || run.code === null ? '' : ` (exit ${run.code})`;
    if (adapter.signatures.context.test(said)) return at('context', `the provider refused the payload for its context window${exit}`);
    if (adapter.signatures.authentication.test(said)) return at('authentication', `authentication was missing, expired or refused${exit}; no login is attempted`);
    if (adapter.signatures.limit.test(said)) return at('provider', `the provider reported a usage limit${exit}; no wait for a reset`);
    if (!stream.events) return at('executable', `the process ended${exit} without an event; the cause is uncertain (startup, configuration or an upstream failure)`);
    return at('provider', `the provider reported an error${exit}`);
  }
  return { usage, stream, message: messageOf(read(files.last)) };
}
