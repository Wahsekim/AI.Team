import { readFileSync, accessSync, realpathSync, statSync, constants } from 'node:fs';
import { join, delimiter } from 'node:path';
import { spawnSync } from 'node:child_process';
import { bytesDigest } from '../loop/contracts.mjs';

// ADR 0012 decisions 19 and 22: the codex executable, resolved once, and the adapter entry of its CLI version. A new CLI
// version needs one new entry in ADAPTERS; a version without one is unusable (decision 18).
const COMMON = Object.freeze(['exec', '--skip-git-repo-check', '--sandbox', 'read-only']);
const VERSION = /^codex-cli (\d+\.\d+\.\d+)$/;

// The event stream of `codex exec --json`, one JSON event per line.
function read0175(text) {
  const read = { events: 0, session: null, threads: [], turns: 0, completed: 0, usage: null, failed: false, errors: [], malformed: false };
  for (const line of text.split('\n').filter(item => item.trim())) {
    let event;
    try { event = JSON.parse(line); } catch { read.malformed = true; continue; }
    if (!event || typeof event !== 'object' || typeof event.type !== 'string') { read.malformed = true; continue; }
    read.events += 1;
    if (event.type === 'thread.started') { read.threads.push(event.thread_id); read.session ??= typeof event.thread_id === 'string' ? event.thread_id : null; }
    else if (event.type === 'turn.started') read.turns += 1;
    else if (event.type === 'turn.completed') { read.completed += 1; read.usage = event.usage ?? null; }
    else if (event.type === 'turn.failed') { read.failed = true; read.errors.push(String(event.error?.message ?? '')); }
    else if (event.type === 'error') read.errors.push(String(event.message ?? ''));
  }
  return read;
}

// Signatures from the CLI's own wording; the recorded fixtures of decision 24 pin them for each version.
const SIGNATURES_0175 = Object.freeze({
  authentication: /\b401\b|\b403\b|unauthori[sz]ed|not logged in|log ?in again|authentication|token (?:has )?expired|invalid api key/i,
  limit: /usage limit|rate limit|\b429\b|quota/i,
});

const CLI_0175 = Object.freeze({
  first: ({ dir, schema, last }) => [...COMMON, '-C', dir, '--json', '--output-schema', schema, '-o', last, '-'],
  // Sandbox and directory flags go before `resume`, which refuses them after it.
  second: ({ dir, schema, last, session }) => [...COMMON, '-C', dir, 'resume', '--json', '--output-schema', schema, '-o', last, session, '-'],
  homeVariable: 'CODEX_HOME',
  store: 'sessions',
  read: read0175,
  signatures: SIGNATURES_0175,
  // A failure the CLI will not recover from in this call: the kit stops it there instead of at the timeout.
  fatal: event => event?.type === 'turn.failed' || (event?.type === 'error' && Object.values(SIGNATURES_0175).some(pattern => pattern.test(String(event.message ?? '')))),
});

export const ADAPTERS = Object.freeze({ '0.175.0': CLI_0175 });
export const adapterOf = executable => (executable?.version && Object.hasOwn(ADAPTERS, executable.version) ? ADAPTERS[executable.version] : null);

const unusable = (detail, known = {}) => Object.freeze({ usable: false, ...known, detail });
const runnable = path => { try { accessSync(path, constants.X_OK); return statSync(path).isFile(); } catch { return false; } };
const located = (command, env) => command.includes('/') ? command : (env.PATH ?? '').split(delimiter).filter(Boolean).map(dir => join(dir, command)).find(runnable) ?? null;

// The executable's real path, the CLI version it reports and the sha256 of its bytes, or why it is unusable. A path proves
// location, not trust: the bytes are hashed again before each launch (`unchanged`).
export function resolveExecutable({ command = 'codex', env = process.env } = {}) {
  const found = located(command, env);
  if (!found || !runnable(found)) return unusable(`${command} is not found or not runnable`);
  const path = realpathSync(found), sha256 = bytesDigest(readFileSync(path));
  const run = spawnSync(path, ['--version'], { encoding: 'utf8', env, timeout: 10000, killSignal: 'SIGKILL' });
  const version = run.status === 0 ? VERSION.exec(run.stdout.trim())?.[1] : undefined;
  if (!version) return unusable(`${path} --version did not name a codex-cli version`, { path, sha256 });
  if (!Object.hasOwn(ADAPTERS, version)) return unusable(`codex-cli ${version} has no entry in the kit's adapter (it knows ${Object.keys(ADAPTERS).join(', ')})`, { path, version, sha256 });
  return Object.freeze({ usable: true, path, version, sha256 });
}

export const unchanged = executable => { try { return bytesDigest(readFileSync(executable.path)) === executable.sha256; } catch { return false; } };
// What the evidence manifest records of the executable (decision 19).
export const manifestOf = ({ path, version, sha256 }) => ({ path, version, sha256 });
