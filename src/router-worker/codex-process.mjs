import { openSync, closeSync, fstatSync, readSync, readFileSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { usageOf } from './external-call-shapes.mjs';

// ADR 0012 decisions 18 and 22: one codex process. Its event stream, standard error and final message go to files the
// kit creates before the launch, so a restart finds them and never launches the same call again.
const POLL_MS = 50;

// The call's files, created exclusively: a file already there means this call was launched before.
export function openFiles(files) {
  writeFileSync(files.last, '', { flag: 'wx' });
  return { stream: openSync(files.stream, 'wx+'), stderr: openSync(files.stderr, 'wx') };
}

const bytesOf = (fd, from, to) => { const chunk = Buffer.alloc(to - from); readSync(fd, chunk, 0, chunk.length, from); return chunk; };

// Runs the process with the buffer on standard input and nothing appended. It is stopped at the timeout, when the
// stream has been quiet for stallSeconds, or at an event the adapter calls fatal. Output after the stop is not judged.
export function runProcess({ path, argv, input, fds, env, cwd, adapter, timeoutSeconds, stallSeconds = timeoutSeconds }) {
  return new Promise(resolve => {
    let stopped = null, cut = null, seen = 0, pending = '', quietSince = Date.now();
    // A group of its own, so a stop reaches what the process started too.
    const child = spawn(path, argv, { cwd, env, stdio: ['pipe', fds.stream, fds.stderr], detached: true });
    const stop = reason => {
      if (stopped) return;
      stopped = reason; cut = fstatSync(fds.stream).size;
      try { process.kill(-child.pid, 'SIGKILL'); } catch { /* already gone */ }
    };
    const timer = setTimeout(() => stop('timeout'), timeoutSeconds * 1000);
    const poll = setInterval(() => {
      const size = fstatSync(fds.stream).size;
      if (size === seen) { if (Date.now() - quietSince >= stallSeconds * 1000) stop('stall'); return; }
      const lines = (pending + bytesOf(fds.stream, seen, size).toString('utf8')).split('\n');
      seen = size; quietSince = Date.now(); pending = lines.pop();
      for (const line of lines) { try { if (adapter.fatal(JSON.parse(line))) stop('failure'); } catch { /* judged later */ } }
    }, POLL_MS);
    let finished = false;
    const finish = outcome => {
      if (finished) return;
      finished = true; clearTimeout(timer); clearInterval(poll);
      const at = cut ?? fstatSync(fds.stream).size;
      closeSync(fds.stream); closeSync(fds.stderr);
      resolve({ stopped, cut: at, ...outcome });
    };
    child.once('error', error => finish({ spawnError: error.code ?? 'unknown' }));
    child.once('exit', (code, signal) => finish({ code, signal }));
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

// What the call's files hold. `run` is null on a restart: then only the files speak. The detail is the kit's own words,
// never the provider's text, so no value the process saw can reach a record.
export function judge({ adapter, files, run, timeoutSeconds, stallSeconds = timeoutSeconds }) {
  const stream = adapter.read(read(files.stream, run?.cut)), usage = usageOf(stream.usage), at = (failure, detail) => ({ failure, detail, usage, stream });
  if (run?.spawnError) return at('executable', `the executable could not be started (${run.spawnError})`);
  if (run?.stopped === 'timeout') return at('timeout', `stopped at the time limit of ${timeoutSeconds} seconds; later output ignored`);
  if (run?.stopped === 'stall') return at('timeout', `stopped after the stream stalled for ${stallSeconds} seconds; later output ignored`);
  const failed = run?.stopped === 'failure' || stream.failed || (run ? run.code !== 0 : stream.errors.length > 0 && !stream.completed);
  if (failed) {
    const said = [...stream.errors, read(files.stderr)].join('\n'), exit = run?.code === undefined || run.code === null ? '' : ` (exit ${run.code})`;
    if (adapter.signatures.authentication.test(said)) return at('authentication', `authentication was missing, expired or refused${exit}; no login is attempted`);
    if (adapter.signatures.limit.test(said)) return at('provider', `the provider reported a usage limit${exit}; no wait for a reset`);
    if (!stream.events) return at('executable', `the process ended${exit} without an event`);
    return at('provider', `the provider reported an error${exit}`);
  }
  return { usage, stream, message: messageOf(read(files.last)) };
}
