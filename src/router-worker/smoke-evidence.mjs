import { readFileSync, readdirSync, realpathSync } from 'node:fs';
import { basename, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { git, gitRun, isRepositoryRoot } from './lease.mjs';

// The live smoke batch (docs/design/router-worker/smoke.md): whether a passing smoke is on record for the kit this instance
// pins and the Claude Code installed here. It never refuses anything: the validator warns and the receipt says it.
export const KIT_EVIDENCE = 'config/router-worker/smoke-evidence.json', SMOKE_DIR = 'smoke';
export const VERSION = /^\d+\.\d+\.\d+$/, COMMIT = /^[0-9a-f]{40}$/;
const readJSON = path => { try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return null; } };

// The Claude Code this session runs: the version its binary is named after (a native install keeps one binary per
// version, and a session keeps running its own after an update), else `claude --version`, else "unknown".
export function runtimeVersion({ execPath = process.env.CLAUDE_CODE_EXECPATH } = {}) {
  const session = basename(execPath ?? '');
  if (VERSION.test(session)) return session;
  const run = spawnSync('claude', ['--version'], { encoding: 'utf8', timeout: 5000 });
  return (run.status === 0 && /\d+\.\d+\.\d+/.exec(run.stdout ?? '')?.[0]) || 'unknown';
}
// The kit commit kit.lock pins, else the HEAD of a repository rooted at kit/ (not one enclosing it), else "unknown".
export function pinnedKit(instance) {
  let lock = ''; try { lock = readFileSync(join(instance, 'kit.lock'), 'utf8'); } catch { /* none */ }
  const pinned = /^kit_commit=([0-9a-f]{40})$/m.exec(lock)?.[1];
  if (pinned) return pinned;
  let kit; try { kit = realpathSync(join(instance, 'kit')); } catch { return 'unknown'; }
  if (!isRepositoryRoot(kit)) return 'unknown';
  const head = git(kit, 'rev-parse', 'HEAD')?.trim();
  return COMMIT.test(head ?? '') ? head : 'unknown';
}
// What a live batch runs: a change to any of these between the smoke's commit and the pin can change what the smoke proved.
export const RUNTIME_BOUNDARY = ['.claude/workflows/run-n-rounds.js', 'src/router-worker/', 'src/loop/', 'src/findings/record.mjs', 'src/record-file.mjs', 'src/dashboard/todo-store.mjs', 'src/dashboard/todo.mjs', 'src/dashboard/decision.mjs', 'src/dashboard/model.mjs', 'scripts/rw-batch.mjs', 'scripts/preflight-run.mjs', 'scripts/lib/', 'scripts/reconcile-run.mjs', 'scripts/measure-spawn.mjs', 'scripts/rw-search.mjs', 'scripts/hooks/', 'config/router-worker/', `:(exclude)${KIT_EVIDENCE}`];
// Evidence run on kit commit `ran` covers the pin when it is the pin, or an ancestor of it with no runtime-boundary change
// since. What git cannot answer (a commit the clone lacks, an error) covers nothing.
export function covers(kit, ran, pin) {
  if (!COMMIT.test(ran ?? '') || !COMMIT.test(pin ?? '')) return false;
  if (ran === pin) return true;
  // gitRun drops exported GIT_* settings: under GIT_LITERAL_PATHSPECS, `:(exclude)` would exclude nothing.
  const status = args => gitRun(kit, args).status;
  return status(['merge-base', '--is-ancestor', ran, pin]) === 0 && status(['diff', '--quiet', ran, pin, '--', ...RUNTIME_BOUNDARY]) === 0;
}
const passing = evidence => evidence?.passed === true && typeof evidence.date === 'string' && typeof evidence.runtimeVersion === 'string';

// The newest passing evidence for this kit and runtime: the instance's own smoke records first, then the kit's tracked list.
export function smokeFor({ instance, kit = join(instance, 'kit'), kitCommit = pinnedKit(instance), runtime = runtimeVersion() }) {
  const known = COMMIT.test(kitCommit) && VERSION.test(runtime);
  let names; try { names = readdirSync(join(instance, SMOKE_DIR)).filter(name => name.endsWith('.json')); } catch { names = []; }
  const own = names.map(name => readJSON(join(instance, SMOKE_DIR, name))?.evidence), listed = readJSON(join(kit, KIT_EVIDENCE));
  const covered = new Map(), coversPin = ran => { if (!covered.has(ran)) covered.set(ran, covers(kit, ran, kitCommit)); return covered.get(ran); };
  const found = !known ? [] : [...own.map(evidence => ({ evidence, source: 'instance' })), ...(Array.isArray(listed) ? listed : []).map(evidence => ({ evidence, source: 'kit' }))]
    .filter(({ evidence }) => passing(evidence) && evidence.runtimeVersion === runtime && coversPin(evidence.kitCommit)).sort((a, b) => b.evidence.date.localeCompare(a.evidence.date));
  return { kitCommit, runtime, known, passed: found[0] ? { date: found[0].evidence.date, source: found[0].source, ranOn: found[0].evidence.kitCommit } : null };
}
// Said when the evidence was run on an earlier kit commit than the pin.
export const ranOn = status => status.passed && status.passed.ranOn !== status.kitCommit ? ` (run on kit ${status.passed.ranOn.slice(0, 7)}, no runtime-boundary change since)` : '';
// One line for the batch receipt.
export const smokeLine = status => status.passed ? `passed ${status.passed.date} (${status.passed.source}) for kit ${status.kitCommit.slice(0, 7)} on Claude Code ${status.runtime}${ranOn(status)}`
  : `none for kit ${status.kitCommit === 'unknown' ? 'unknown' : status.kitCommit.slice(0, 7)} on Claude Code ${status.runtime}`;
