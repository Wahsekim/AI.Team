#!/usr/bin/env node
// A stand-in for the codex CLI: it plays the scripted call of scenario.json beside it and records what it was given.
import { readFileSync, writeFileSync, mkdirSync, readdirSync, appendFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { spawn } from 'node:child_process';

const here = dirname(process.argv[1]), args = process.argv.slice(2);
const scenario = JSON.parse(readFileSync(join(here, 'scenario.json'), 'utf8'));
if (args[0] === '--version') { process.stdout.write(`codex-cli ${scenario.version ?? '0.175.0'}\n`); process.exit(0); }
const calls = join(here, 'calls');
mkdirSync(calls, { recursive: true });
const n = readdirSync(calls).length, step = scenario.calls[n] ?? {}, mine = join(calls, String(n + 1));
mkdirSync(mine);
writeFileSync(join(mine, 'stdin.bin'), readFileSync(0));
const home = process.env.CODEX_HOME, last = args[args.indexOf('-o') + 1];
writeFileSync(join(mine, 'call.json'), JSON.stringify({ argv: args, home, homeEntries: readdirSync(home).sort(), pid: process.pid }));
const text = event => (typeof event === 'string' ? event : JSON.stringify(event)) + '\n';
if (step.session) { mkdirSync(join(home, 'sessions'), { recursive: true }); appendFileSync(join(home, 'sessions', 'rollout.jsonl'), `call ${n + 1}\n`); }
for (const event of step.events ?? []) process.stdout.write(text(event));
if (step.stderr) process.stderr.write(step.stderr);
if (step.last !== undefined) writeFileSync(last, step.last);
// Output after the kit stopped the call: a process of its own session, out of the reach of a group kill.
if (step.late) spawn(process.execPath, ['-e', `setTimeout(() => { process.stdout.write(${JSON.stringify(step.late.events.map(text).join(''))}); require('fs').writeFileSync(${JSON.stringify(last)}, ${JSON.stringify(step.late.last)}); }, ${step.late.afterMs})`],
  { detached: true, stdio: ['ignore', 1, 'ignore'] }).unref();
if (step.sleepMs) await new Promise(done => setTimeout(done, step.sleepMs));
process.exit(step.exit ?? 0);
