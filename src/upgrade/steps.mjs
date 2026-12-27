import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { AFTER_FILE, BATCH_FILE, PROGRESS_FILE, MODE_FILE, exists, readJSON } from '../router-worker/batch-files.mjs';
import { shellWord } from '../router-worker/batch-limits.mjs';
import { commandRunning, git, gitRun, isRepositoryRoot, readLease } from '../router-worker/lease.mjs';
import { ENGINE, REVIEW_FILE, SCRATCH, commitFiles, dropRecord, namedBy, readRecord, recordChecked, recordWritten, scratch, toCommit, uncommitted } from './changes.mjs';
import { Stop, cut, lastLine, linesOf, some } from './kit-scripts.mjs';

// The steps of docs/upgrade.md, by its numbers. `team`: { root, kit, wanted, commit, say, result, run }.
const COMMIT = /^[0-9a-f]{40}$/, FAILS_SHOWN = 5, FETCH_TIMEOUT_MS = 600000;
const START_CHECKS = ['kit-clean', 'kit-pin', 'kit-shadow'], LOCK_CHECKS = ['kit-layout', 'kit-lock'];
const SMOKE_FILE = 'SMOKE-BATCH.json', SMOKE_PLAN = 'step-7-smoke-plan';
const NOT_FORWARD = 'This is a fast-forward because nothing under kit/ is ever written by the deployment. If it is refused, something wrote into kit/; move that content to the instance root and restore the kit before continuing';

const short = commit => COMMIT.test(commit) ? commit.slice(0, 7) : commit;
const textOf = path => { try { return readFileSync(path, 'utf8'); } catch { return null; } };
const pinOf = text => /^kit_commit=(\S+)$/m.exec(text ?? '')?.[1] ?? null;
const pinned = ({ root }) => pinOf(textOf(join(root, 'kit.lock')));
const headOf = root => git(root, 'rev-parse', 'HEAD')?.trim() ?? null;
const failsOf = (script, { code, out, err }) => some(linesOf('FAIL', out), '; ', FAILS_SHOWN) || `${script} ended with ${code}: ${lastLine(err)}`;
const validator = ({ run, root, kit }, name) => run(name, 'bash', join(kit, 'scripts/validate-team.sh'), '--mode', 'deployment', root);
// rev-parse takes a branch before a short commit id of the same letters.
const find = ({ kit, wanted }) => { const found = git(kit, 'rev-parse', '--verify', '-q', `${wanted}^{commit}`)?.trim(); return found?.startsWith(wanted) ? found : null; };

export function checkRoots({ root, kit }) {
  if (!exists(join(root, 'kit.lock')) && !exists(join(kit, 'charter.template.md'))) throw exists(join(root, 'charter.md'))
    ? new Stop(`${root} is a legacy single-root deployment: it has no kit/ to move`, 'migrate it once, as docs/upgrade.md, "Legacy single-root deployments", says')
    : new Stop(`${root} is not an instance root: it has no kit.lock and no kit/`, 'give the folder that holds kit/ and kit.lock with --instance');
  if (!existsSync(kit) || !isRepositoryRoot(kit)) throw new Stop('kit/ is not a Git checkout of its own', 'check the submodule out with git submodule update --init kit');
  if (git(root, 'rev-parse', '--is-inside-work-tree')?.trim() !== 'true') throw new Stop('the instance is not in a Git work tree, so step 8 has nothing to commit to', 'take the steps of docs/upgrade.md by hand');
}

export function checkCycle({ root, result }) {
  const left = [BATCH_FILE, AFTER_FILE, PROGRESS_FILE].find(file => exists(join(root, file)));
  if (left) throw new Stop(`batch ${readJSON(join(root, left))?.runId ?? 'without a readable run id'} is open (${left})`, 'finish it with kit/scripts/rw-batch.mjs, or end it with its abort');
  const productRoot = readJSON(join(root, MODE_FILE))?.spec?.project?.productRoot;
  const { status, lease, errors } = typeof productRoot === 'string' ? readLease({ productRoot }) : { status: 'free' };
  const ended = lease?.commandPid !== undefined && !commandRunning(lease);
  if (status !== 'free' && !lease) throw new Stop(`whether an engine run is open cannot be told: ${errors?.[0].reason ?? 'the lease of the product (rw-ownership-lease.json) cannot be read'}`, 'look at it with kit/scripts/lease-router-worker.mjs status');
  if (lease && !ended) throw new Stop(`${lease.commandPid === undefined ? 'an engine run or a batch' : `a kit command that is still running (process ${lease.commandPid})`} holds the lease of the product (rw-ownership-lease.json, taken ${lease.acquiredAt} by ${lease.teamRoot})`, 'let it end, or close the batch it belongs to');
  result('no open batch, no engine run');
}

// Returns the commit when kit/ holds it already, else null: a fetch belongs to step 3.
export function checkStart(team) {
  const target = find(team), head = headOf(team.kit);
  if (head === target && pinned(team) === target) { team.result(`kit/ is at ${short(target)} and pinned there`); return target; }
  const done = validator(team, 'step-2-validate');
  const said = (word, checks) => linesOf(word, done.out).filter(line => checks.some(check => line.startsWith(`${word} - ${check}: `)));
  // An earlier run that stopped before the pin left kit/ at the commit: that alone is no fault.
  const failed = said('FAIL', [...LOCK_CHECKS, ...START_CHECKS]).filter(line => head !== target || !line.startsWith('FAIL - kit-pin: '));
  if (failed.length) throw new Stop(failed.join('; '), [...(failed.some(line => line.startsWith('FAIL - kit-pin: ')) ? [`when an earlier upgrade moved kit/ to ${head}, finish it first: run this command with that commit`] : []), 'fix what the lines name'], done.log);
  const silent = START_CHECKS.filter(check => !['PASS', 'WARN', 'FAIL'].some(word => said(word, [check]).length));
  if (silent.length) throw new Stop(`the validator gave no result for ${silent.join(', ')}: ${lastLine(done.err)}`, 'read its output', done.log);
  team.result(`no ${START_CHECKS.join(', ')} FAIL`);
  return target;
}

function fetched(team) {
  const done = gitRun(team.kit, ['fetch', '-q'], { timeout: FETCH_TIMEOUT_MS, env: { GIT_TERMINAL_PROMPT: '0' } });
  if (done.status !== 0) throw new Stop(`git fetch failed in kit/: ${lastLine(done.stderr || done.error?.message)}`, 'fetch by hand with git -C kit fetch');
  const target = find(team);
  if (!target) throw new Stop(`${team.wanted} is not in kit/ after a fetch, or names more than one commit`, 'give the full id of a commit that is on the remote of kit/');
  return target;
}

// The pin replaces kit.lock, so the pin before it is read in the instance's last commit.
const committedPin = ({ root }) => pinOf(git(root, 'show', 'HEAD:./kit.lock'));
// The kit commit the team comes from: that of the unfinished upgrade, unless it passed step 7 and a later commit is asked for.
function originOf(team, target) {
  const record = readRecord(team.root);
  return record && (record.to === target || !record.checked) ? record.from : committedPin(team) ?? record?.from ?? pinned(team);
}

export function moveKit(team, found) {
  const { kit, result } = team, target = found ?? fetched(team), head = headOf(kit);
  const holds = (newer, older) => gitRun(kit, ['merge-base', '--is-ancestor', older, newer]).status === 0;
  if (head !== target && holds(head, target)) throw new Stop(`kit/ is at ${short(head)}, which already holds ${short(target)}`, 'give a later commit; this command does not go back');
  if (head !== target && !holds(target, head)) throw new Stop(`${short(target)} is no fast-forward from ${short(head)}`, NOT_FORWARD);
  // kit/ can have been moved by hand, so where it stands does not show what the team is pinned to.
  for (const pin of [originOf(team, target), committedPin(team), pinned(team)].filter(commit => COMMIT.test(commit ?? ''))) if (!holds(target, pin)) throw new Stop(holds(pin, target)
    ? `the team is pinned to ${short(pin)}, which already holds ${short(target)}` : `${short(target)} is no fast-forward from the pin ${short(pin)}`, `put kit/ back with git -C kit checkout ${pin}, then give a later commit; this command does not go back`);
  if (head === target) { result(`already at ${short(target)}`); return target; }
  const moved = gitRun(kit, ['merge', '-q', '--ff-only', target]);
  if (moved.status !== 0 || headOf(kit) !== target) throw new Stop(`git merge --ff-only failed in kit/: ${lastLine(moved.stderr || moved.error?.message)}`, NOT_FORWARD);
  result(`moved from ${short(head)} to ${short(target)}`);
  return target;
}

// Returns the kit commit the team comes from.
export function recordPin(team, target) {
  const { root, kit, run, say, result } = team, engine = textOf(join(root, ENGINE));
  const from = originOf(team, target);
  if (pinned(team) === target && engine !== null && engine === textOf(join(kit, ENGINE))) {
    // A pin made by hand: what was changed before it is not known, so every change counts as the team's.
    if (from !== target && readRecord(root)?.to !== target) { const now = uncommitted(root); recordWritten(root, { from, to: target, before: now, after: now, named: new Set() }); }
    result(`already recorded for ${short(target)}`); return from;
  }
  const pin = (name, ...flags) => run(name, 'bash', join(kit, 'scripts/pin-kit.sh'), ...flags, root);
  const checked = done => { if (done.code !== 0) throw new Stop(failsOf('pin-kit.sh', done), 'fix the cause', done.log); };
  checked(pin('step-4-dry-run', '--dry-run'));
  const before = uncommitted(root), done = pin('step-4-pin');
  // Also after a pin that failed part-way: what it wrote is in the instance.
  recordWritten(root, { from, to: target, before, after: uncommitted(root), named: namedBy(done.out) });
  checked(done);
  const count = /^NOTE - team files with a changed seed: (\d+ updated, \d+ to review)/m.exec(done.out)?.[1];
  result(`recorded ${short(target)}${count ? `; team files with a changed seed: ${count}` : ''} (${done.log})`);
  for (const line of linesOf('WARN', done.out).slice(0, FAILS_SHOWN)) say(`  ${line}`);
  say('  Restart a dashboard that is running with --watch: it still runs the old kit');
  return from;
}

export function checkReview({ root, result }) {
  const file = join(root, REVIEW_FILE), text = textOf(file);
  if (text === null && exists(file)) throw new Stop(`${file} cannot be read`, 'make it a readable file');
  const open = (text ?? '').match(/^- \[ \] /gm)?.length ?? 0;
  if (open) throw new Stop(`${open} open ${open === 1 ? 'entry' : 'entries'} in ${file}`, 'port or decline each one and tick it (- [x]) with a short note');
  result('no open entry');
}

export function validateTeam(team) {
  const done = validator(team, 'step-6-validate');
  if (done.code !== 0) throw new Stop(failsOf('validate-team.sh', done), 'fix what the lines name', done.log);
  team.result(`passed, ${linesOf('WARN', done.out).length} warning(s) (${done.log})`);
  return done.out;
}

// The list of the runtime boundary is the new kit's. What cannot be told counts as touched.
function boundaryTouched({ kit, run }, from, target) {
  if (!COMMIT.test(from)) return true;
  const { code, out } = run('step-7-boundary', process.execPath, '--input-type=module', '-e', 'const { RUNTIME_BOUNDARY } = await import(process.argv[1]); console.log(JSON.stringify(RUNTIME_BOUNDARY))', join(kit, 'src/router-worker/smoke-evidence.mjs'));
  return code !== 0 || gitRun(kit, ['diff', '--quiet', from, target, '--', ...JSON.parse(out)]).status !== 0;
}

// The kept output of the rw-smoke.mjs plan that made this plan: its note's path carries the time.
function logOfPlan(root) {
  const kept = join(root, SCRATCH, 'upgrade'), note = readJSON(join(root, SMOKE_FILE))?.tickets?.[0]?.paths?.[0];
  const logs = note && exists(kept) ? readdirSync(kept).map(run => join(kept, run, `${SMOKE_PLAN}.out`)) : [];
  return logs.find(log => readJSON(log)?.path === note) ?? null;
}

export function needSmoke(team, { from, target, checked }) {
  const { root, kit, run, result } = team, record = readRecord(root), [, word, text] = /^(PASS|WARN) - rw-smoke: (.*)$/m.exec(checked) ?? [];
  if (!word) return result('not needed: no live Router/Worker team');
  if (word === 'PASS') return result(cut(text));
  if (from === target || (record?.to === target && record.checked && committedPin(team) === target)) return result(cut(`not asked again: the pin is committed. The validator warns: ${text}`));
  if (!boundaryTouched(team, from, target)) return result(cut(`not needed: nothing of the runtime boundary changed since ${short(from)}. The validator warns: ${text}`));
  if (exists(join(root, SMOKE_FILE))) {
    const log = logOfPlan(root);
    throw new Stop(`the smoke is needed: ${cut(text)}`, [`its plan is there and is kept: ${join(root, SMOKE_FILE)}`, log ? `take the steps listed in ${log}` : 'take the steps rw-smoke.mjs plan printed for it (kit/docs/design/router-worker/smoke.md, "The steps")', 'when it is left from an earlier smoke, remove it and run this command again'], log);
  }
  const plan = run(SMOKE_PLAN, process.execPath, join(kit, 'scripts/rw-smoke.mjs'), 'plan', '--instance', root);
  if (plan.code !== 0) {
    let reasons = lastLine(plan.err); try { reasons = JSON.parse(plan.err).errors.map(error => error.reason).join('; '); } catch { /* not a refusal of the plan */ }
    throw new Stop(`the smoke is needed: ${cut(text)}`, [`rw-smoke.mjs plan refuses: ${reasons}`, 'or plan it by hand with node kit/scripts/rw-smoke.mjs plan --instance . and take the steps it prints'], plan.log);
  }
  const { steps, warning, notice } = JSON.parse(plan.out);
  throw new Stop(`the smoke is needed: ${cut(text)}`, [`take these steps in ${root}`, ...[warning, notice].filter(Boolean), ...steps.map((line, index) => `${index + 1}. ${line}`)], plan.log);
}

function usageLine(kit, from, target) {
  const merges = COMMIT.test(from) ? git(kit, 'log', '--merges', '--reverse', '--format=%s', `${from}..${target}`) ?? '' : '';
  const pulls = new Set([...merges.matchAll(/^Merge pull request (#\d+)/gm)].map(([, number]) => number));
  return `For the usage table: kit ${short(from)} -> ${short(target)}, merged pull requests: ${[...pulls].join(', ') || 'none'}`;
}

export function finish({ root, kit, commit, say, result }, { from, target }) {
  const { files, others, mixed } = toCommit(root, target);
  recordChecked(root, target);
  if (others.length) {
    const list = join(root, SCRATCH, 'upgrade-other-changes.txt'); scratch(root); writeFileSync(list, `${others.join('\n')}\n`);
    say(`  Changes that are not part of the upgrade, left as they are: ${some(others)} (${list})`);
  }
  if (!files.length) { dropRecord(root); return result(`nothing left: the instance runs kit ${short(target)} and its commit is made`); }
  const message = `chore: upgrade the kit to ${short(target)}`, paths = files.map(shellWord).join(' ');
  const commands = [`git -C ${shellWord(root)} --literal-pathspecs add -- ${paths}`, `git -C ${shellWord(root)} --literal-pathspecs commit -m ${shellWord(message)} -- ${paths}`];
  const both = `${some(mixed)} ${mixed.length === 1 ? 'holds' : 'hold'} a change of the team that is not the upgrade's`;
  if (commit) {
    if (mixed.length) throw new Stop(both, ['commit the change of the team first, or both together with', ...commands]);
    const failed = commitFiles(root, files, message);
    if (failed) throw new Stop(failed, 'fix the cause');
    dropRecord(root);
    result(`made ${short(headOf(root))}, ${files.length} path(s), not pushed`);
  } else {
    result('ready; make the one commit with');
    for (const command of commands) say(`  ${command}`);
    if (mixed.length) say(`  Look first: ${both}`);
  }
  say(usageLine(kit, from, target));
}
