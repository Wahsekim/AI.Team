import { readFileSync, realpathSync, statSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { bytesDigest } from '../loop/contracts.mjs';
import { nativeExecutable } from './native-executable.mjs';

// ADR 0012 decisions 19 and 22: the pinned codex executable, and the adapter entry of its CLI version. A new CLI version
// needs one new entry in ADAPTERS; a version without one is unusable (decision 18).
const COMMON = Object.freeze(['exec', '--skip-git-repo-check', '--sandbox', 'read-only']);
const VERSION = /^codex-cli (\d+\.\d+\.\d+)$/;
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// The event stream of `codex exec --json`, one JSON event per line: one thread, and turns that start before they end.
function read0175(text) {
  const read = { events: 0, session: null, threads: 0, turns: 0, completed: 0, usage: null, failed: false, errors: [], malformed: false, disordered: false };
  let open = false;
  for (const line of text.split('\n').filter(item => item.trim())) {
    let event;
    try { event = JSON.parse(line); } catch { read.malformed = true; continue; }
    if (!event || typeof event !== 'object' || typeof event.type !== 'string') { read.malformed = true; continue; }
    read.events += 1;
    if (event.type === 'thread.started') {
      read.threads += 1;
      if (read.threads > 1 || !UUID.test(String(event.thread_id))) read.disordered = true; else read.session = event.thread_id;
    } else if (event.type === 'turn.started') { if (open || !read.threads) read.disordered = true; open = true; read.turns += 1; }
    else if (event.type === 'turn.completed') { if (!open) read.disordered = true; open = false; read.completed += 1; read.usage = event.usage ?? null; }
    else if (event.type === 'turn.failed') { if (!open) read.disordered = true; open = false; read.failed = true; read.errors.push(String(event.error?.message ?? '')); }
    else if (event.type === 'error') read.errors.push(String(event.message ?? ''));
  }
  return read;
}

// Signatures from the CLI's own wording (login/src/auth/manager.rs, protocol/src/error.rs at rust-v0.175.0); the
// recorded fixtures of decision 24 pin them for each version.
const SIGNATURES_0175 = Object.freeze({
  context: /context window|context_length_exceeded/i,
  authentication: /\b401\b|\b403\b|unauthori[sz]ed|not logged in|log ?in again|sign in again|refresh token|authentication|token (?:has )?expired|invalid api key/i,
  limit: /usage limit|rate limit|\b429\b|quota|out of credits|spend cap|spend limit/i,
});

// Rollouts of a thread in the session store: `sessions/YYYY/MM/DD/rollout-<local time>-<thread id>.jsonl`, or with
// `_<rollout id>` after a revert. Each line is `{timestamp, type, payload}`.
function rollouts0175(home, thread) {
  const sessions = join(home, 'sessions');
  if (!statSync(sessions, { throwIfNoEntry: false })?.isDirectory()) return [];
  const named = name => { const base = name.split('/').at(-1); return base.startsWith('rollout-') && (base.endsWith(`-${thread}.jsonl`) || base.includes(`-${thread}_`)); };
  return [...new Set(readdirSync(sessions, { recursive: true }).filter(named).map(name => realpathSync(join(sessions, name))))];
}
function turns0175(text) {
  const events = text.split('\n').filter(line => line.trim()).map(line => { try { return JSON.parse(line); } catch { return null; } });
  const of = type => events.filter(line => line?.type === 'event_msg' && line.payload?.type === type);
  return { users: of('user_message').map(line => String(line.payload.message ?? '')), started: of('task_started').length, completed: of('task_complete').length, unreadable: events.includes(null) };
}

const CLI_0175 = Object.freeze({
  first: ({ dir, schema, last }) => [...COMMON, '-C', dir, '--json', '--output-schema', schema, '-o', last, '-'],
  // Sandbox and directory flags go before `resume`, which refuses them after it.
  second: ({ dir, schema, last, session }) => [...COMMON, '-C', dir, 'resume', '--json', '--output-schema', schema, '-o', last, session, '-'],
  read: read0175,
  signatures: SIGNATURES_0175,
  rollouts: rollouts0175,
  turns: turns0175,
  // A failure the CLI will not recover from in this call: the kit stops it there instead of at the timeout.
  fatal: event => event?.type === 'turn.failed' || (event?.type === 'error' && Object.values(SIGNATURES_0175).some(pattern => pattern.test(String(event.message ?? '')))),
});

export const ADAPTERS = Object.freeze({ '0.175.0': CLI_0175 });
export const adapterOf = executable => (executable?.version && Object.hasOwn(ADAPTERS, executable.version) ? ADAPTERS[executable.version] : null);

// The pin's real path when it is a regular file, a native executable for this machine and the pinned bytes; otherwise
// why not. Not covered: a swap by a process with the same user's privileges between this check and the spawn.
export function trusted(pin, identify = nativeExecutable) {
  if (typeof pin?.path !== 'string' || typeof pin?.sha256 !== 'string') return { problem: 'no executable is pinned' };
  let path, bytes;
  try { path = realpathSync(pin.path); if (!statSync(path).isFile()) return { problem: `${path} is not a regular file` }; bytes = readFileSync(path); }
  catch (error) { return { problem: `${pin.path} cannot be read (${error.code ?? 'unknown'})` }; }
  if (!identify(bytes)) return { problem: `${path} is not a native executable for this machine` };
  if (bytesDigest(bytes) !== pin.sha256) return { problem: `${path} is not the pinned executable` };
  return { path, sha256: pin.sha256 };
}

// The trusted executable and the CLI version its probe reports, or why it is unusable.
export function resolveExecutable({ pin, env, identify }) {
  const trust = trusted(pin, identify);
  if (trust.problem) return { usable: false, detail: trust.problem };
  const run = spawnSync(trust.path, ['--version'], { encoding: 'utf8', env, cwd: env.HOME, timeout: 10000, killSignal: 'SIGKILL' });
  const version = run.status === 0 ? VERSION.exec(run.stdout.trim())?.[1] : undefined;
  if (!version) return { usable: false, detail: `${trust.path} --version did not name a codex-cli version` };
  if (!Object.hasOwn(ADAPTERS, version)) return { usable: false, detail: `codex-cli ${version} has no entry in the kit's adapter (it knows ${Object.keys(ADAPTERS).join(', ')})` };
  return { usable: true, path: trust.path, version, sha256: trust.sha256 };
}

// What the evidence manifest records of the executable (decision 19).
export const manifestOf = ({ path, version, sha256 }) => ({ path, version, sha256 });
