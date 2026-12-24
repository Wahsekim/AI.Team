import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { digest } from '../loop/contracts.mjs';
import { boundLimits } from './switch.mjs';
import { limitsNotConfirmed } from './owner-step.mjs';

// ADR 0011, decision 11: the kit, not a reviewer, runs the verification commands, and only one that the batch
// froze and the owner still confirms for the team. Each runs as the PM's user, from the product root.
const TIMEOUT_MS = 15 * 60 * 1000, TAIL = 4000, MODE_FILE = 'profiles/team-mode.json';

const confirmedLimits = instance => {
  let profile = null; try { profile = JSON.parse(readFileSync(join(instance, MODE_FILE), 'utf8')); } catch { /* no confirmed limits */ }
  return profile?.limits && boundLimits(instance) === digest(profile.limits) ? profile.limits : null;
};
// The frozen commands the owner still confirms for the team, by limits a ledger line binds; the others are dropped.
export function confirmedOf(instance, frozen) {
  const limits = confirmedLimits(instance), allowed = Array.isArray(limits?.allowedCommands) ? limits.allowedCommands : [];
  return { allowed, commands: frozen.filter(command => allowed.includes(command)), dropped: frozen.filter(command => !allowed.includes(command)) };
}
// The push-gate check the owner confirms for the team and the scanner files it reads (command null when none is declared);
// undefined when no ledger line binds the limits.
export const confirmedGate = instance => { const limits = confirmedLimits(instance); return limits ? { command: limits.pushGateCheck ?? null, paths: limits.pushGatePaths ?? [] } : undefined; };

// The verification environment frozen when the batch opened (limits.verificationEnv), in `env` while the owner still confirms it
// for the team, or the refusal's `reason`. Limits no ledger line binds confirm none: a batch that froze none runs as before.
export const ENV_CHANGED = 'VERIFICATION_ENV_CHANGED';
export const envSaid = env => Object.keys(env).length ? Object.entries(env).map(([name, value]) => `${name}=${value}`).join(' ') : 'none';
export function declaredEnv(instance, batch) {
  const frozen = batch.limits?.verificationEnv ?? {}, limits = confirmedLimits(instance), confirmed = limits ? limits.verificationEnv ?? {} : {};
  if (digest(confirmed) === digest(frozen)) return { env: frozen };
  return { ownerStep: limits ? null : () => limitsNotConfirmed(instance), reason: `The verification environment frozen when the batch opened (${envSaid(frozen)}) is not the one the owner confirms for this team now (${limits ? envSaid(confirmed) : 'no ledger line binds the limits in profiles/team-mode.json'}); the kit runs no verification command under another. If the limits were edited by hand, the owner re-confirms them at an interactive terminal with: node kit/scripts/team-mode.mjs limits <LIMITS.json> --instance <instance-root>   (LIMITS.json: {} re-confirms them as they stand); if the owner changed the environment, the next batch runs under it` };
}
// Only variables the kit and the owner add to `env`: the record of a run names `declared`, never the rest of the environment.
export const envField = env => Object.keys(env).length ? { env } : {};

// The shell of a command leads a process group of its own (`detached`, which spawnSync honours but does not document), so
// Ctrl-C at the kit's terminal no longer reaches it: a watcher in the group kills the group once the kit is gone. It lives
// while the run's marker folder does, whatever the shell does, so the group's id is not reused before the kit's own kill.
// Only who removes the folder decides: a kit that ended after its run took it, and the watcher then kills nothing.
// The shell is replaced by the command's own, so its pid, exit status, output and environment are the command's.
const LED = `( ( while /bin/sleep 1 && [ -d "$2" ]; do kill -s 0 "$1" || { /bin/rmdir "$2" && kill -s KILL -- -$$; }; done ) </dev/null >/dev/null 2>&1 & )
exec /bin/sh -c "$3"`;
const GONE_MS = 2000, GONE_EVERY_MS = 20;
// Whether the group is gone in time. Any failure but "no such process" is asked again: macOS answers EPERM while a killed
// member is not yet reaped.
function killGroup(pgid) {
  for (const until = Date.now() + GONE_MS; Date.now() < until; Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, GONE_EVERY_MS)) {
    try { process.kill(-pgid, 'SIGKILL'); } catch (error) { if (error.code === 'ESRCH') return true; }
  }
  return false;
}
function runLed(command, options) {
  const marker = mkdtempSync(join(resolve(tmpdir()), 'kit-command-'));
  try {
    const run = spawnSync('/bin/sh', ['-c', LED, 'kit-command', String(process.pid), marker, command], { ...options, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, killSignal: 'SIGKILL', detached: true });
    // A shell that never started has pid 0, and a signal to group 0 would reach the kit itself.
    return { ...run, groupLeft: Boolean(run.error) && run.pid > 1 && !killGroup(run.pid) };
  } finally { rmSync(marker, { recursive: true, force: true }); }
}

export function runCommands({ productRoot, commands, frozen, allowed, declared = {}, env = process.env, timeoutMs = TIMEOUT_MS }) {
  const unfrozen = commands.find(command => !frozen.includes(command)), unconfirmed = commands.find(command => !allowed.includes(command));
  if (unfrozen !== undefined) return { errors: [{ code: 'COMMAND_REFUSED', field: 'commands', reason: `${unfrozen}: not frozen in this batch; the kit runs no other command` }] };
  if (unconfirmed !== undefined) return { errors: [{ code: 'COMMAND_REFUSED', field: 'commands', reason: `${unconfirmed}: not confirmed for this team by the owner; the kit runs no other command` }] };
  return commands.map(command => {
    const run = runLed(command, { cwd: productRoot, env: { ...env, ...declared }, timeout: timeoutMs });
    const output = `${run.stdout ?? ''}${run.stderr ? `\n[stderr]\n${run.stderr}` : ''}`;
    return { command, exit: run.status, timedOut: run.error?.code === 'ETIMEDOUT', ...(run.error?.code === 'ENOBUFS' ? { overflowed: true } : {}), ...(run.groupLeft ? { groupLeft: true } : {}), outputDigest: digest(output), tail: output.slice(-TAIL) };
  });
}
