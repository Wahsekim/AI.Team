import { openSync, closeSync, fstatSync, readSync, readFileSync, writeFileSync, statSync } from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import { LAUNCH_PATH } from './codex-home.mjs';
import { usageOf } from './external-call-shapes.mjs';

// ADR 0012 decisions 18 and 22: one codex process. Its event stream, standard error and final message go to files the
// kit creates before the launch, so a restart finds them and never launches the same call again.
const POLL_MS = 50;

// The call's files, created exclusively: a file already there means this call was launched before.
export function openFiles(files) {
  writeFileSync(files.last, '', { flag: 'wx' });
  return { stream: openSync(files.stream, 'wx+'), stderr: openSync(files.stderr, 'wx') };
}
export const launched = files => [files.last, files.stream, files.stderr].some(path => statSync(path, { throwIfNoEntry: false }));

// A shell holds the reviewer until the kit has recorded who it is, then runs it and writes its exit status after it.
// With no word from the kit (the kit died) it exits without running anything.
const SUPERVISOR = 'read -r go <&3 || exit 125; [ "$go" = go ] || exit 125; exec 3<&-; ended=$1; shift; "$@"; status=$?; printf "%s\\n" "$status" > "$ended"; exit "$status"';

// What tells this process from a later one that reuses its pid.
export const processStart = pid => {
  const run = spawnSync('ps', ['-o', 'lstart=', '-p', String(pid)], { encoding: 'utf8', env: { PATH: LAUNCH_PATH, LC_ALL: 'C' } });
  return run.status === 0 && run.stdout.trim() ? run.stdout.trim() : null;
};

const bytesOf = (fd, from, to) => { const chunk = Buffer.alloc(to - from); readSync(fd, chunk, 0, chunk.length, from); return chunk; };

// Runs the process with the buffer on standard input and nothing appended. `admit(pid)` records the process and checks
// the executable again; the reviewer runs only when it says so. The process is stopped at the deadline, when the stream
// has been quiet for stallSeconds, or at an event the adapter calls fatal. Output after the stop is not judged.
export function runProcess({ path, argv, input, fds, env, cwd, ended, adapter, deadline, stallSeconds, admit }) {
  return new Promise(resolve => {
    let stopped = null, cut = null, seen = 0, pending = '', quietSince = Date.now(), finished = false, timer, poll;
    // A group of its own, so a stop reaches what the process started too.
    const child = spawn('/bin/sh', ['-c', SUPERVISOR, 'codex-call', ended, path, ...argv], { cwd, env, stdio: ['pipe', fds.stream, fds.stderr, 'pipe'], detached: true });
    const stop = reason => {
      if (stopped) return;
      stopped = reason; cut = fstatSync(fds.stream).size;
      try { process.kill(-child.pid, 'SIGKILL'); } catch { /* already gone */ }
    };
    const finish = outcome => {
      if (finished) return;
      finished = true; clearTimeout(timer); clearInterval(poll);
      const at = cut ?? fstatSync(fds.stream).size;
      closeSync(fds.stream); closeSync(fds.stderr);
      resolve({ stopped, cut: at, ...outcome });
    };
    child.once('error', error => finish({ spawnError: error.code ?? 'unknown' }));
    child.once('exit', (code, signal) => finish({ code, signal }));
    if (!child.pid) return;
    const refusal = admit(child.pid);
    if (refusal) { stop('refused'); finish({ refusal }); return; }
    child.stdio[3].on('error', () => { /* the supervisor is gone; its exit is judged */ });
    child.stdio[3].end('go\n');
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

const gone = async pid => { for (let waited = 0; waited < 3000 && processStart(pid); waited += POLL_MS) await new Promise(done => setTimeout(done, POLL_MS)); };
const mtimeOf = path => statSync(path, { throwIfNoEntry: false })?.mtimeMs ?? null;

// A restart's view of a launched call whose kit died: the run to judge, or the failure when its output cannot be.
// A process still running is stopped before any file is read.
export async function recover({ process: proc, files }) {
  if (!proc) return { failure: 'executable', detail: 'the kit stopped before the reviewer process was started' };
  if (processStart(proc.pid) === proc.started) {
    try { process.kill(-proc.pid, 'SIGKILL'); } catch { /* gone since */ }
    await gone(proc.pid);
    return { failure: 'timeout', detail: 'the process outlived the kit that started it and was stopped on restart; its output is not judged' };
  }
  const end = mtimeOf(files.ended);
  const timely = end !== null && end <= proc.deadline && [files.stream, files.last].every(path => (mtimeOf(path) ?? 0) <= end);
  if (!timely) return { failure: 'timeout', detail: 'no durable evidence that the stream ended before the deadline; its output is not judged' };
  return { run: { stopped: null, code: Number(readFileSync(files.ended, 'utf8').trim()) } };
}

const messageOf = text => {
  if (!text.trim()) return { problem: 'the final message file is empty' };
  try { const value = JSON.parse(text); return value && typeof value === 'object' && !Array.isArray(value) ? { value } : { problem: 'the final message is not a JSON object' }; }
  catch { return { problem: 'the final message is not JSON' }; }
};
const read = (path, end) => { try { const bytes = readFileSync(path); return (end === undefined ? bytes : bytes.subarray(0, end)).toString('utf8'); } catch { return ''; } };

// What the call's files hold after `run`, live or recovered. The detail is the kit's own words, never the provider's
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
