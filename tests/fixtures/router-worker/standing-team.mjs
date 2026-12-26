// A bootstrapped two-root instance and a clean product repository, for tests of the standing Router/Worker mode.
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, renameSync, appendFileSync, realpathSync, cpSync, existsSync, readdirSync, constants } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { execFileSync, spawnSync } from 'node:child_process';
import { proposeSwitch, switchMode } from '../../../src/router-worker/switch.mjs';
import { beforeBatch as openBatch } from '../../../src/router-worker/batch.mjs';
import { afterBatch as closeBatch } from '../../../src/router-worker/batch-close.mjs';
import { bytesDigest, digest } from '../../../src/loop/contracts.mjs';
import { draftSpecFixture } from './draft-spec.mjs';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
export const CLI = fileURLToPath(new URL('../../../scripts/team-mode.mjs', import.meta.url));
export const git = (dir, ...args) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], { encoding: 'utf8' });
const GOVERNANCE = ['architect', 'coach', 'auditor', 'security', 'code'];
const readOnly = { model: 'sonnet', effort: 'medium', maxTurns: 12, tools: ['Read', 'Grep', 'Glob'] };

// Building a team takes seconds, so a test file builds each kind once and every test starts from a copy of it at the same
// path: the team's files hold absolute paths, and digests of those files. A second team alive in the same test gets a
// place of its own.
const COPY = { recursive: true, preserveTimestamps: true, verbatimSymlinks: true, mode: constants.COPYFILE_FICLONE }, places = new Map();
// A folder a test left unremovable stays in the temporary folder: the file's result is its tests'.
process.on('exit', () => { for (const kind of places.values()) for (const { base } of kind) for (const dir of [base, `${base}.built`]) try { rmSync(dir, { recursive: true, force: true }); } catch (error) { process.stderr.write(`left behind: ${dir} (${error.code})\n`); } });
function place(t, kind, build) {
  const known = places.get(kind) ?? places.set(kind, []).get(kind);
  let slot = known.find(candidate => !candidate.busy);
  if (slot) { rmSync(slot.base, { recursive: true, force: true }); cpSync(`${slot.base}.built`, slot.base, COPY); }
  else {
    const base = realpathSync(mkdtempSync(join(tmpdir(), 'rw-switch-')));
    try { build(base); cpSync(base, `${base}.built`, COPY); } catch (error) { rmSync(base, { recursive: true, force: true }); rmSync(`${base}.built`, { recursive: true, force: true }); throw error; }
    slot = { base }; known.push(slot);
  }
  slot.busy = true; t.after(() => { slot.busy = false; });
  return slot.base;
}

function bootstrap(base, { blank, specialist }) {
  const root = join(base, 'fixture.team'), kit = join(root, 'kit'), product = join(base, 'product');
  const tracked = execFileSync('git', ['-C', ROOT, 'ls-files', '-co', '--exclude-standard'], { encoding: 'utf8' }).split('\n')
    .filter(path => path && !/^(tests|docs\/design|\.github)\//.test(path));
  for (const path of tracked) { mkdirSync(dirname(join(kit, path)), { recursive: true }); cpSync(join(ROOT, path), join(kit, path)); }
  const seeded = blank ? Object.fromEntries(['README.md', 'docs/USAGE.md', 'docs/technical.md', 'docs/functional.md'].map(path => [path, `# ${path}\n`])) : { 'src/app.js': 'export const x = 1;\n' };
  for (const [path, text] of Object.entries(seeded)) { mkdirSync(dirname(join(product, path)), { recursive: true }); writeFileSync(join(product, path), text); }
  git(product, 'init', '-q');
  // The kit commits with the repository's own identity; a CI runner has none of its own.
  git(product, 'config', 'user.name', 'Fixture PM'); git(product, 'config', 'user.email', 'pm@example.invalid'); git(product, 'add', '-A'); git(product, 'commit', '-q', '-m', 'product');
  const boot = spawnSync('bash', [join(kit, 'scripts/bootstrap-team.sh'), '--project-name', 'Tag List Fixture', '--product-repo', product, '--mode', 'router-worker', root], { encoding: 'utf8' });
  assert.equal(boot.status, 0, boot.stdout + boot.stderr);
  for (const path of ['charter.md', 'profiles/project.md', 'profiles/stack.md', 'agents/_shared/verify-discipline.md', 'CLAUDE.md'])
    writeFileSync(join(root, path), readFileSync(join(root, path), 'utf8').replace(/\{\{[^}]*\}\}/g, 'fixture-answer'));
  mkdirSync(join(root, '.claude/agents'), { recursive: true });
  if (specialist) staffEarlier(root);
}
// The team an earlier kit staffed, laid on an instance that has none. Such a team has no external-reviewer setting.
const EARLIER = fileURLToPath(new URL('./earlier-team/', import.meta.url));
export function staffEarlier(root) {
  for (const name of ['roster.md', 'backend.md']) { mkdirSync(join(root, 'agents'), { recursive: true }); cpSync(join(EARLIER, name), join(root, 'agents', name)); }
  // Not a file of its own: the validator accepts a model line only in a roster or a live wrapper.
  mkdirSync(join(root, '.claude/agents'), { recursive: true });
  writeFileSync(join(root, '.claude/agents/tag-list-fixture-backend.md'), '---\nname: "tag-list-fixture-backend"\ndescription: "backend builder"\nmodel: "opus"\n---\n\nRead agents/backend.md.\n');
  rmSync(join(root, 'profiles/external-reviewer.json'), { force: true });
}
// What an earlier kit's `switch specialist` left on disk: the live Router/Worker team packed under holiday/router-worker,
// the packed earlier team back in place, no hook and no boundary, and its ledger line. No command of this kit does it.
export function wentBack({ root }) {
  const away = join(root, 'holiday/router-worker'), home = join(root, 'holiday/specialist');
  const move = (from, to) => { mkdirSync(dirname(to), { recursive: true }); renameSync(from, to); };
  const own = JSON.parse(readFileSync(join(root, 'profiles/team-mode.json'), 'utf8')).ownFiles;
  const files = [...new Set([...own, ...readdirSync(join(root, '.claude/agents')).map(name => `.claude/agents/${name}`)])].filter(path => existsSync(join(root, path))).sort()
    .map(path => ({ path, digest: bytesDigest(readFileSync(join(root, path))) }));
  for (const { path } of files) move(join(root, path), join(away, path));
  writeFileSync(join(away, 'manifest.json'), JSON.stringify({ schemaVersion: 1, mode: 'router-worker', files }, null, 2) + '\n');
  for (const { path } of JSON.parse(readFileSync(join(home, 'manifest.json'), 'utf8')).files) move(join(home, path), join(root, path));
  rmSync(home, { recursive: true }); rmSync(join(root, '.claude/rw-write-boundary.json'));
  const settings = join(root, '.claude/settings.json'), { hooks: _ours, ...rest } = JSON.parse(readFileSync(settings, 'utf8'));
  writeFileSync(settings, JSON.stringify(rest, null, 2) + '\n');
  appendFileSync(join(root, 'pm-decisions.md'), `2026-12-01 MODE SWITCH: from router-worker to specialist; proposal sha256:${'0'.repeat(64)} was confirmed by its code, typed at an interactive terminal. ${files.length} file(s) packed under holiday/router-worker.\n`);
}

// A two-root instance bootstrapped with --mode router-worker and a clean product repository: no team is installed yet (no
// roster, no wrapper), and `apply` makes the first install.
// `blank`: the product holds only what docs/bootstrap-empty-project.md step 6 has the PM create, no code.
// `specialist`: the instance has the team of an earlier kit, with one delivery role (backend) and its wrapper, and `apply` switches it.
// `switched`: the Router/Worker team is already live with these commands confirmed (a list, or a pure function of the base
// folder), and its product is on the branch `work`.
export function fixture(t, { blank = false, specialist = false, switched = null } = {}) {
  // A function is keyed by the commands it builds for a placeholder base, and kept apart from a list that spells the same text.
  const kind = JSON.stringify([blank, specialist, typeof switched === 'function' ? { built: switched('<base>') } : switched]);
  return handles(place(t, kind, base => {
    bootstrap(base, { blank, specialist });
    if (!switched) return;
    const f = handles(base, specialist);
    assert.equal(f.apply('router-worker', { spec: f.spec, limits: { allowedCommands: typeof switched === 'function' ? switched(base) : switched } }).errors, undefined);
    git(f.product, 'checkout', '-q', '-b', 'work');
  }), specialist);
}
function handles(base, specialist) {
  const root = join(base, 'fixture.team'), kit = join(root, 'kit'), product = join(base, 'product');
  const spec = { ...draftSpecFixture(), project: { ...draftSpecFixture().project, productRoot: product },
    governance: Object.fromEntries(GOVERNANCE.map(role => [role, ['architect', 'coach'].includes(role) ? { ...readOnly, tools: [...readOnly.tools, 'Write', 'Edit'] } : readOnly])) };
  const common = { teamRoot: kit, instanceRoot: root, productRoot: product };
  const firstInstall = () => !specialist && !existsSync(join(root, 'profiles/team-mode.json'));
  const propose = (to = 'router-worker', request = { spec }) => proposeSwitch({ to, request, ...common, firstInstall: firstInstall() });
  const apply = (to = 'router-worker', request = { spec }, confirm, extra = {}) => switchMode({ to, request, ...common, firstInstall: firstInstall(), atTerminal: true, ...extra, confirm: confirm ?? propose(to, request).digest });
  const read = path => readFileSync(join(root, path), 'utf8'), digests = paths => Object.fromEntries(paths.map(path => [path, existsSync(join(root, path)) ? bytesDigest(readFileSync(join(root, path))) : null]));
  const tree = () => execFileSync('bash', ['-c', 'cd "$1" && find . -path ./kit -prune -o -type f -exec shasum -a 256 {} + | sort', 'sh', root], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return { base, root, kit, product, spec, common, propose, apply, read, digests, tree, wrappers: () => readdirSync(join(root, '.claude/agents')).sort() };
}

// Each command run by this agent from the product root, as the runtime runs the team's hook: judged and logged. Returns the decisions.
export function runUnderHook(root, agentType, commands) {
  const hook = JSON.parse(readFileSync(join(root, '.claude/settings.json'), 'utf8')).hooks.PreToolUse.at(-1).hooks[0].command;
  const cwd = JSON.parse(readFileSync(join(root, '.claude/rw-write-boundary.json'), 'utf8')).productRoot;
  return commands.map(command => {
    const ran = spawnSync('sh', ['-c', hook], { encoding: 'utf8', env: { ...process.env, CLAUDE_PROJECT_DIR: root }, input: JSON.stringify({ tool_name: 'Bash', agent_type: agentType, cwd, tool_input: { command } }) });
    return ran.status === 2 ? 'deny' : ran.stdout ? 'approve' : 'allow';
  });
}
// Each command as the runtime runs it through the registered hooks: the PreToolUse call, then its exit through the command-exit
// hook (`exit` 0 after success, N as "Exit code N"; null: no exit hook fires). `pre: false` runs the exit hook alone.
let callNumber = 0;
export function runWithExits(root, agentType, runs, { pre = true, agentId = `agent-${agentType}` } = {}) {
  const hooks = JSON.parse(readFileSync(join(root, '.claude/settings.json'), 'utf8')).hooks, env = { ...process.env, CLAUDE_PROJECT_DIR: root };
  const cwd = JSON.parse(readFileSync(join(root, '.claude/rw-write-boundary.json'), 'utf8')).productRoot;
  return runs.map(({ command, exit }) => {
    const call = { tool_name: 'Bash', agent_type: agentType, agent_id: agentId, tool_use_id: `toolu_${++callNumber}`, cwd, tool_input: { command } };
    const ran = pre ? spawnSync('sh', ['-c', hooks.PreToolUse.at(-1).hooks[0].command], { encoding: 'utf8', env, input: JSON.stringify({ hook_event_name: 'PreToolUse', ...call }) }) : null;
    const event = exit === 0 ? 'PostToolUse' : 'PostToolUseFailure';
    // Every hook the event has for Bash fires, as in a session: the exit hook is one of them.
    const fired = exit === null ? [] : hooks[event].filter(entry => !entry.matcher || new RegExp(`^(?:${entry.matcher})$`).test('Bash')).flatMap(entry => entry.hooks);
    for (const hook of fired) assert.equal(spawnSync('sh', ['-c', hook.command], { encoding: 'utf8', env, input: JSON.stringify({ hook_event_name: event, ...call, ...(exit === 0 ? { tool_response: { stdout: 'ok', stderr: '', interrupted: false } } : { error: `Exit code ${exit}\nfailed` }) }) }).status, 0, hook.command);
    return !ran ? null : ran.status === 2 ? 'deny' : ran.stdout ? 'approve' : 'allow';
  });
}
// What the hook logs in a real run of an open batch: its checker runs each ticket's verification commands once.
export const checksRan = (root, record) => runUnderHook(root, record.args.plan[0].verifierAgentType, record.tickets.flatMap(entry => entry.verificationCommands ?? record.verificationCommands));
// after runs the batch's commands on the product; a test about something else gets them passing, and no command is started.
export const passing = ({ commands }) => commands.map(command => ({ command, exit: 0, timedOut: false, outputDigest: digest(''), tail: '' }));
// Frozen as on a platform with no reviewer profile, so that no review routes on any host unless a test reseals the record or passes darwin.
export const beforeBatch = args => openBatch({ testOnlyPlatform: 'linux', ...args });
export const afterBatch = args => closeBatch({ run: passing, ...args });
