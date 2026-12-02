import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

// The live smoke batch (docs/design/router-worker/smoke.md): whether a passing smoke is on record for the kit this instance
// pins and the Claude Code installed here. It never refuses anything: the validator warns and the receipt says it.
export const KIT_EVIDENCE = 'config/router-worker/smoke-evidence.json', SMOKE_DIR = 'smoke';
export const VERSION = /^\d+\.\d+\.\d+$/, COMMIT = /^[0-9a-f]{40}$/;
const readJSON = path => { try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return null; } };

// `claude --version`, or "unknown" when the binary is missing or prints no version.
export function runtimeVersion() {
  const run = spawnSync('claude', ['--version'], { encoding: 'utf8', timeout: 5000 });
  return (run.status === 0 && /\d+\.\d+\.\d+/.exec(run.stdout ?? '')?.[0]) || 'unknown';
}
// The kit commit kit.lock pins, else kit/'s HEAD, else "unknown".
export function pinnedKit(instance) {
  let lock = ''; try { lock = readFileSync(join(instance, 'kit.lock'), 'utf8'); } catch { /* none */ }
  const pinned = /^kit_commit=([0-9a-f]{40})$/m.exec(lock)?.[1];
  if (pinned) return pinned;
  const head = spawnSync('git', ['-C', join(instance, 'kit'), 'rev-parse', 'HEAD'], { encoding: 'utf8' });
  return head.status === 0 && COMMIT.test(head.stdout.trim()) ? head.stdout.trim() : 'unknown';
}
const matches = (evidence, kitCommit, runtime) => evidence?.passed === true && evidence.kitCommit === kitCommit && evidence.runtimeVersion === runtime && typeof evidence.date === 'string';

// The newest passing evidence for this kit and runtime: the instance's own smoke records first, then the kit's tracked list.
export function smokeFor({ instance, kit = join(instance, 'kit'), kitCommit = pinnedKit(instance), runtime = runtimeVersion() }) {
  const known = COMMIT.test(kitCommit) && VERSION.test(runtime);
  let names; try { names = readdirSync(join(instance, SMOKE_DIR)).filter(name => name.endsWith('.json')); } catch { names = []; }
  const own = names.map(name => readJSON(join(instance, SMOKE_DIR, name))?.evidence), listed = readJSON(join(kit, KIT_EVIDENCE));
  const found = !known ? [] : [...own.map(evidence => ({ evidence, source: 'instance' })), ...(Array.isArray(listed) ? listed : []).map(evidence => ({ evidence, source: 'kit' }))]
    .filter(({ evidence }) => matches(evidence, kitCommit, runtime)).sort((a, b) => b.evidence.date.localeCompare(a.evidence.date));
  return { kitCommit, runtime, known, passed: found[0] ? { date: found[0].evidence.date, source: found[0].source } : null };
}
// One line for the batch receipt.
export const smokeLine = status => status.passed ? `passed ${status.passed.date} (${status.passed.source}) for kit ${status.kitCommit.slice(0, 7)} on Claude Code ${status.runtime}`
  : `none for kit ${status.kitCommit === 'unknown' ? 'unknown' : status.kitCommit.slice(0, 7)} on Claude Code ${status.runtime}`;
