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

// The rollout's first line is the session metadata 0.175.0 writes; later lines are only the usage counts, no history.
// `rollout: 'still'` leaves a resumed rollout as it was, `rollout: 'rewrite'` changes its first bytes as it extends it.
if (step.session && thread && step.rollout !== 'still') {
  const now = new Date(), pad = value => String(value).padStart(2, '0');
  const day = [String(now.getFullYear()), pad(now.getMonth() + 1), pad(now.getDate())];
  const stamp = `${day.join('-')}T${pad(now.getHours())}-${pad(now.getMinutes())}-${pad(now.getSeconds())}`;
  const path = history ?? join(sessions, ...day, `rollout-${stamp}-${thread}.jsonl`);
  mkdirSync(dirname(path), { recursive: true });
  const usage = (step.events ?? []).find(event => event?.type === 'turn.completed')?.usage ?? {};
  const meta = JSON.stringify({ timestamp: now.toISOString(), type: 'session_meta', payload: { session_id: thread, id: thread, cli_version: '0.175.0' } }) + '\n';
  const counts = JSON.stringify({ timestamp: now.toISOString(), type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: cumulative(usage) } } }) + '\n';
  if (step.rollout === 'rewrite') writeFileSync(path, readFileSync(path, 'utf8').replace(/^\{"timestamp":"[^"]*"/, '{"timestamp":"1999-01-01T00:00:00.000Z"'));
  appendFileSync(path, (history ? '' : meta) + counts);
}
for (const event of step.events ?? []) process.stdout.write(text(event));
if (step.stderr) process.stderr.write(step.stderr);
// `answer`: a module whose default export makes the final message from the snapshot folder and the team root, for an answer naming the brief just made.
const last = step.answer ? (await import(step.answer.module)).default(shape.dir, step.answer.variant, instance) : step.last;
if (last !== undefined) writeFileSync(shape.last, last);
// Output after the kit stopped the call: a process of its own session, out of the reach of a group kill.
if (step.late) spawn(process.execPath, ['-e', `setTimeout(() => { process.stdout.write(${JSON.stringify(step.late.events.map(text).join(''))}); require('fs').writeFileSync(${JSON.stringify(shape.last)}, ${JSON.stringify(step.late.last)}); }, ${step.late.afterMs})`],
  { detached: true, stdio: ['ignore', 1, 'ignore'] }).unref();
if (step.sleepMs) await new Promise(done => setTimeout(done, step.sleepMs));
process.exit(step.exit ?? 0);
