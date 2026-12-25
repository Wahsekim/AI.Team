// A stand-in for codex-cli 0.175.0: it plays the scripted call of scenario.json beside it, keeps a rollout per thread in
// CODEX_HOME/sessions the way 0.175.0 names it, and records what it was given. Tests install it with an absolute shebang.
import { readFileSync, writeFileSync, mkdirSync, readdirSync, appendFileSync, existsSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { spawn } from 'node:child_process';

const here = dirname(process.argv[1]), args = process.argv.slice(2);
const scenario = JSON.parse(readFileSync(join(here, 'scenario.json'), 'utf8'));
const count = dir => (mkdirSync(dir, { recursive: true }), readdirSync(dir).length);
const seen = { env: { ...process.env }, ppid: process.ppid, pid: process.pid };

if (args.length === 1 && args[0] === '--version') {
  writeFileSync(join(here, 'probes', `${count(join(here, 'probes')) + 1}.json`), JSON.stringify(seen));
  process.stdout.write(`codex-cli ${scenario.version ?? '0.175.0'}\n`);
  process.exit(0);
}

const COMMON = ['exec', '--skip-git-repo-check', '--strict-config', '--ignore-rules', '--profile', 'reviewer'];
const FIRST = [...COMMON, '-C', null, '--json', '--output-schema', null, '-o', null, '-'];
const SECOND = [...COMMON, '-C', null, 'resume', '--json', '--output-schema', null, '-o', null, null, '-'];
const fits = list => args.length === list.length && list.every((want, i) => want === null || args[i] === want);
const shape = fits(FIRST) ? { dir: args[7], schema: args[10], last: args[12] } : fits(SECOND) ? { dir: args[7], schema: args[11], last: args[13], resume: args[14] } : null;
const refuse = text => { process.stderr.write(`${text}\n`); process.exit(2); };
if (!shape) refuse(`error: unexpected arguments ${JSON.stringify(args)}`);
try { JSON.parse(readFileSync(shape.schema, 'utf8')); } catch { refuse(`error: --output-schema ${shape.schema} is not a JSON schema file`); }

const home = process.env.CODEX_HOME, sessions = join(home, 'sessions');
if (!existsSync(join(home, 'reviewer.config.toml'))) refuse('Error: profile `reviewer` has no reviewer.config.toml in CODEX_HOME');
const rolloutOf = thread => (existsSync(sessions) ? readdirSync(sessions, { recursive: true }).map(name => join(sessions, name)).find(path => path.endsWith(`-${thread}.jsonl`)) : undefined);
const n = count(join(here, 'calls')), step = scenario.calls[n] ?? {}, mine = join(here, 'calls', String(n + 1));
mkdirSync(mine);
const stdin = readFileSync(0);
writeFileSync(join(mine, 'stdin.bin'), stdin);
const instance = resolve(dirname(shape.last), '../../../..'), external = join(instance, 'rw-batch-external.json');
writeFileSync(join(mine, 'call.json'), JSON.stringify({ argv: args, ...seen, cwd: process.cwd(), homeEntries: readdirSync(home).sort(), recordAtStart: existsSync(external) ? readFileSync(external, 'utf8') : null }));

// `linger`: a process of the reviewer's group that ignores TERM, ready before the reviewer goes on.
if (step.linger) {
  const ready = join(mine, 'linger.pid');
  spawn(process.execPath, ['-e', `process.on('SIGTERM', () => {}); require('fs').writeFileSync(${JSON.stringify(ready)}, String(process.pid)); setInterval(() => {}, 1000);`], { stdio: 'ignore' }).unref();
  while (!existsSync(ready)) await new Promise(done => setTimeout(done, 10));
}

const thread = (step.events ?? []).find(event => event?.type === 'thread.started')?.thread_id;
const history = shape.resume ? rolloutOf(shape.resume) : undefined;
if (shape.resume && !history) { process.stderr.write(`Error: thread/resume: no rollout found for thread id ${shape.resume}\n`); process.exit(1); }
const totals = history ? readFileSync(history, 'utf8').trim().split('\n').map(line => JSON.parse(line)).filter(line => line.payload?.type === 'token_count').at(-1)?.payload.info.total_token_usage ?? {} : {};
const cumulative = usage => Object.fromEntries(Object.entries(usage).map(([key, value]) => [key, value + (totals[key] ?? 0)]));
const text = event => (typeof event === 'string' ? event : JSON.stringify(step.rawUsage || event?.type !== 'turn.completed' || !event.usage ? event : { ...event, usage: cumulative(event.usage) })) + '\n';

// The permissions a call of 0.175.0 records, from the profile the kit wrote in CODEX_HOME, in the spelling measured on
// 2026-12-18: the workspace roots expand to one path entry per root, and the client adds one read entry of its own.
function permissions(dir) {
  const config = readFileSync(join(home, 'reviewer.config.toml'), 'utf8'), id = /^default_permissions = "([^"]+)"$/m.exec(config)[1];
  const table = [...config.split(`[permissions.${id}.filesystem]\n`)[1].split('\n\n')[0].matchAll(/^"([^"]+)" = "([^"]+)"$/gm)];
  const spelled = ([key, access]) => key === ':minimal' ? [{ access, path: { type: 'special', value: { kind: 'minimal' } } }]
    : key === ':workspace_roots' ? [{ access, path: { type: 'path', path: dir } }]
      : [{ access, path: key.endsWith('**') ? { type: 'glob_pattern', pattern: key } : { type: 'path', path: key } }];
  const arg0 = { access: 'read', path: { type: 'path', path: join(home, 'tmp', 'arg0-macos', `codex-arg0${Math.random().toString(36).slice(2, 8)}`) } };
  const network = /\[permissions\.[^.\]]+\.network\]\nenabled = false/.test(config) ? 'restricted' : 'enabled';
  return { active_permission_profile: { id }, approval_policy: /^approval_policy = "([^"]+)"$/m.exec(config)[1],
    permission_profile: { type: 'managed', file_system: { type: 'restricted', entries: [...table.flatMap(([, key, access]) => spelled([key, access])), arg0] }, network } };
}

// A first call writes the session metadata, its turn's context and the settings it applied; a resume appends its settings
// and its turn's context. Only the usage counts follow, no history. `alter` is the source of a function that changes this
// call's records before they are written (a string record is written as it is).
// `rollout: 'still'` leaves a resumed rollout as it was, `rollout: 'rewrite'` changes its first bytes as it extends it.
if (step.session && thread && step.rollout !== 'still') {
  const now = new Date(), pad = value => String(value).padStart(2, '0');
  const day = [String(now.getFullYear()), pad(now.getMonth() + 1), pad(now.getDate())];
  const stamp = `${day.join('-')}T${pad(now.getHours())}-${pad(now.getMinutes())}-${pad(now.getSeconds())}`;
  const path = history ?? join(sessions, ...day, `rollout-${stamp}-${thread}.jsonl`);
  mkdirSync(dirname(path), { recursive: true });
  const usage = (step.events ?? []).find(event => event?.type === 'turn.completed')?.usage ?? {};
  const record = (type, payload) => ({ timestamp: now.toISOString(), type, payload });
  const { active_permission_profile, approval_policy, permission_profile } = permissions(shape.dir);
  const meta = record('session_meta', { session_id: thread, id: thread, cli_version: '0.175.0', cwd: shape.dir, runtime_workspace_roots: [shape.dir] });
  const context = record('turn_context', { cwd: shape.dir, approval_policy, sandbox_policy: { type: 'read-only' }, active_permission_profile, permission_profile });
  const settings = record('event_msg', { type: 'thread_settings_applied', thread_id: thread,
    thread_settings: { ...permissions(shape.dir), cwd: shape.dir, runtime_workspace_roots: [shape.dir] } });
  const counts = record('event_msg', { type: 'token_count', info: { total_token_usage: cumulative(usage) } });
  // `model`: a module whose default export gives the records of the model's own turn (tool calls and their outputs).
  const modeled = step.model ? (await import(step.model.module)).default({ dir: shape.dir, stdin: stdin.toString('utf8'), home, variant: step.model.variant, resumed: Boolean(history) }) : [];
  const records = history ? [settings, context, ...modeled, counts] : [meta, context, settings, ...modeled, counts];
  const alter = step.alter ? (await import(`data:text/javascript,export default ${encodeURIComponent(step.alter)}`)).default : list => list;
  if (step.rollout === 'rewrite') writeFileSync(path, readFileSync(path, 'utf8').replace(/^\{"timestamp":"[^"]*"/, '{"timestamp":"1999-01-01T00:00:00.000Z"'));
  let ordinal = history ? readFileSync(history, 'utf8').split('\n').filter(Boolean).length : 0;
  appendFileSync(path, alter(records, { home }).map(item => (typeof item === 'string' ? item : JSON.stringify({ timestamp: item.timestamp, ordinal: ordinal++, ...item })) + '\n').join(''));
}
for (const event of step.events ?? []) process.stdout.write(text(event));
if (step.stderr) process.stderr.write(step.stderr);
// `answer`: a module whose default export makes the final message from the snapshot folder, the team root and the message it was sent, for an answer naming the brief just made.
const last = step.answer ? (await import(step.answer.module)).default(shape.dir, step.answer.variant, instance, stdin.toString('utf8')) : step.last;
if (last !== undefined) writeFileSync(shape.last, last);
// Output after the kit stopped the call: a process of its own session, out of the reach of a group kill.
if (step.late) spawn(process.execPath, ['-e', `setTimeout(() => { process.stdout.write(${JSON.stringify(step.late.events.map(text).join(''))}); require('fs').writeFileSync(${JSON.stringify(shape.last)}, ${JSON.stringify(step.late.last)}); }, ${step.late.afterMs})`],
  { detached: true, stdio: ['ignore', 1, 'ignore'] }).unref();
if (step.sleepMs) await new Promise(done => setTimeout(done, step.sleepMs));
process.exit(step.exit ?? 0);
