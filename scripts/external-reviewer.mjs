import { writeSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { recordExecutable, setupStatus, loginCommand } from '../src/router-worker/external-setup.mjs';
import { runSentinel } from '../src/router-worker/sentinel/run.mjs';

// setup --instance <root> [--codex <path>]   The owner pins the codex executable of this machine, at a terminal.
// status --instance <root> [--json]           What is pinned, whether the home holds a login, what is still to do.
// sentinel --instance <root>                  Two real calls of the pinned CLI on a synthetic snapshot, judged from the
//                                             rollout (ADR 0012 decision 24); one row per check, exit 0 only when all pass.
const USAGE = 'usage: node kit/scripts/external-reviewer.mjs setup --instance <instance-root> [--codex <path of the native codex binary>]\n'
  + '       node kit/scripts/external-reviewer.mjs status --instance <instance-root> [--json]\n'
  + '       node kit/scripts/external-reviewer.mjs sentinel --instance <instance-root>\n'
  + 'sentinel: the launcher reads the first line of every rollout in the kit\'s Codex home, as in any review; the sentinel plants and targets only files of its own.';
// Written synchronously: process.exit would cut a pending pipe write short.
const say = (fd, text) => writeSync(fd, text + '\n');
const flags = (rest, allowed, bare = []) => {
  const options = {};
  for (let i = 0; i < rest.length; i++) {
    const name = rest[i], value = bare.includes(name) ? true : rest[++i];
    if (![...allowed, ...bare].includes(name) || Object.hasOwn(options, name) || !value || (value !== true && value.startsWith('--'))) return null;
    options[name] = value;
  }
  return options;
};
const prefix = sha256 => sha256.slice('sha256:'.length, 'sha256:'.length + 12);

const [command, ...rest] = process.argv.slice(2);
const options = command === 'setup' ? flags(rest, ['--instance', '--codex']) : command === 'status' ? flags(rest, ['--instance'], ['--json'])
  : command === 'sentinel' ? flags(rest, ['--instance']) : null;
if (!options?.['--instance']) { say(2, USAGE); process.exit(1); }
const instance = resolve(options['--instance']);
if (!existsSync(instance)) { say(2, `${instance} does not exist; pass --instance <instance-root>`); process.exit(2); }

if (command === 'sentinel') {
  const outcome = await runSentinel({ teamRoot: instance });
  if (outcome.refusal) { say(2, `Refused; nothing was made: ${outcome.refusal}`); process.exit(2); }
  for (const row of outcome.results) say(1, `${row.result.padEnd(4)}  ${row.name}  (${row.evidence})`);
  const count = result => outcome.results.filter(row => row.result === result).length;
  say(1, `sentinel ${outcome.runId}: ${outcome.ok ? 'passed' : 'failed'}, ${count('pass')} passed, ${count('miss')} missed, ${count('n/a')} not applicable`);
  for (const path of outcome.left) say(2, `left ${path}`);
  process.exit(outcome.ok ? 0 : 1);
}

if (command === 'status') {
  const status = setupStatus(instance);
  if (options['--json']) { say(1, JSON.stringify(status, null, 2)); process.exit(0); }
  say(1, `pin: ${status.pin ? `${status.pin.path} (${status.pin.sha256})` : status.pinProblem}`);
  if (status.executableProblem) say(1, `executable: ${status.executableProblem}`);
  say(1, `Codex home: ${status.home} (${status.homeProblem ?? (status.homeExists ? (status.loginPresent ? 'a login file is present' : 'no login file') : 'missing')})`);
  say(1, status.setting);
  say(1, status.todo.length ? `to do:\n${status.todo.map(step => `  ${step}`).join('\n')}` : 'nothing to do');
  process.exit(0);
}

if (!process.stdin.isTTY || !process.stdout.isTTY) {
  say(2, 'Nothing was recorded. The pin is the owner\'s act: run this command in an interactive terminal.');
  process.exit(2);
}
const done = recordExecutable({ instance, candidate: options['--codex'] && resolve(options['--codex']) });
if (done.refusal) {
  say(2, `Refused; nothing was recorded: ${done.refusal}. Pass --codex with the path of the native codex binary, not of a launcher script.`);
  process.exit(2);
}
say(1, `Pinned the codex executable of this team on this machine:\n  path     ${done.pin.path}\n  version  ${done.pin.version}\n  sha256   ${done.pin.sha256}`);
if (done.replaced) say(1, `This replaces the earlier pin ${prefix(done.replaced)}... with ${prefix(done.pin.sha256)}...`);
say(1, `Codex home: ${done.paths.home}\nLog in once, at this terminal, with the account the external reviews will use:\n  ${loginCommand(done.paths.home)}`);
say(1, 'The kit never reads, copies or prints that login; it checks only that the login file is there. Until then every review is internal.');
process.exit(0);
