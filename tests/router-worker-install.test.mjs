// ADR 0010, decision 4: a fresh instance bootstrapped with --mode router-worker has no team; the owner installs the
// Router/Worker team with the switch's staging, validation and terminal confirmation, and nothing is packed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, readFileSync, existsSync, mkdirSync, rmSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync, execFileSync } from 'node:child_process';
import { proposeSwitch, switchMode, recoverSwitch, boundLimits, rosterWrapper } from '../src/router-worker/switch.mjs';
import { digest } from '../src/loop/contracts.mjs';
import { fixture, CLI } from './fixtures/router-worker/standing-team.mjs';

const refusal = result => result.errors?.[0];
const fresh = t => fixture(t, { blank: true });
const propose = (f, extra = {}) => proposeSwitch({ to: 'router-worker', request: { spec: f.spec }, ...f.common, firstInstall: true, ...extra });
const install = (f, extra = {}) => switchMode({ to: 'router-worker', request: { spec: f.spec }, ...f.common, firstInstall: true, atTerminal: true, confirm: propose(f).digest, ...extra });
const bootstrap = (f, ...flags) => spawnSync('bash', [join(f.kit, 'scripts/bootstrap-team.sh'), ...flags, f.root], { encoding: 'utf8' });
const validate = f => spawnSync('bash', [join(f.kit, 'scripts/validate-team.sh'), '--mode', 'deployment', f.root], { encoding: 'utf8' });
const REPO = fileURLToPath(new URL('../', import.meta.url));
const kitTree = f => execFileSync('bash', ['-c', 'cd "$1" && find . -type f -exec shasum -a 256 {} + | sort', 'sh', f.kit], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
// Runs argv under a pseudo-terminal and types the code the command asks for.
const atTerminal = (argv, cwd) => spawnSync('python3', ['-c', `
import os, pty, sys
argv = sys.argv[1:]
pid, fd = pty.fork()
if pid == 0: os.execvp(argv[0], argv)
seen, sent = b'', False
while True:
    try: chunk = os.read(fd, 4096)
    except OSError: break
    if not chunk: break
    seen += chunk
    if not sent and b'anything else cancels' in seen:
        os.write(fd, seen.split(b'Type ')[-1].split(b' ')[0] + b'\\n'); sent = True
sys.stdout.write(seen.decode(errors='replace')); sys.exit(os.waitstatus_to_exitcode(os.waitpid(pid, 0)[1]))
`, ...argv], { encoding: 'utf8', cwd });
// The project profile as the PM leaves it after the interview: slug answered, one status per workflow.
function interviewed(f) {
  const path = join(f.root, 'profiles/project.md'), text = readFileSync(path, 'utf8'), block = /workflow_status:\n[\s\S]*?```/.exec(text)[0];
  const ids = Array.from({ length: 32 }, (_, i) => `WF-${String(i).padStart(2, '0')}`);
  writeFileSync(path, text.replace(/^(\s*slug:\s*)"[^"]*"/m, '$1"tag-list-fixture"').replace(block, 'workflow_status:\n' + ids.map(id => `  ${id}: "enabled"`).join('\n') + '\n```'));
}

test('bootstrap --mode router-worker seeds no roster; the instance waits for its install', t => {
  const f = fresh(t);
  assert.equal(existsSync(join(f.root, 'agents/roster.md')), false, 'no specialist roster to pack away later');
  for (const path of ['charter.md', 'profiles/project.md', 'profiles/stack.md', 'agents/_shared/verify-discipline.md', 'CLAUDE.md', 'kit.lock', 'pm-decisions.md'])
    assert.ok(existsSync(join(f.root, path)), path);
  const interview = bootstrap(f, '--mode', 'router-worker');
  assert.match(interview.stdout, /RESULT: INSTANTIATED-PENDING-INTERVIEW .*no delivery role is hired.*team-mode\.mjs install REQUEST\.json/);
  // The interview is over once the PM drops the seed's own note, which names the placeholder marker.
  writeFileSync(join(f.root, 'charter.md'), f.read('charter.md').replaceAll('ask:first_start', 'first-start'));
  const again = bootstrap(f, '--mode', 'router-worker');
  assert.equal(again.status, 0, again.stdout);
  assert.match(again.stdout, /RESULT: INSTANTIATED-PENDING-INSTALL .*team-mode\.mjs install REQUEST\.json/);
  assert.equal(existsSync(join(f.root, 'agents/roster.md')), false);
  assert.notEqual(validate(f).status, 0, 'an instance with no team is not a complete deployment');
  for (const flags of [['--mode', 'router-worker', '--roles', 'backend'], ['--mode', 'bogus']]) {
    const refused = bootstrap(f, ...flags);
    assert.equal(refused.status, 1, flags.join(' ')); assert.match(refused.stdout, /RESULT: BOOTSTRAP-FAILED/);
  }
});

test('install proposes the Router/Worker team from no team: nothing is packed, and the proposal changes nothing', t => {
  const f = fresh(t), before = f.tree(), proposal = propose(f);
  assert.equal(proposal.errors, undefined, JSON.stringify(proposal.errors));
  assert.equal(proposal.from, 'none'); assert.equal(proposal.to, 'router-worker'); assert.deepEqual(proposal.pack, []);
  assert.ok(['agents/roster.md', 'agents/worker-exec.md', 'profiles/team-mode.json', '.claude/agents/tag-list-fixture-worker-exec.md'].every(path => proposal.install.includes(path)));
  assert.equal(f.tree(), before);
  const switched = proposeSwitch({ to: 'router-worker', request: { spec: f.spec }, ...f.common });
  assert.match(refusal(switched).reason, /no team yet; the owner installs a Router\/Worker team with: team-mode\.mjs install REQUEST\.json/, 'a switch needs a team to switch');
  assert.match(refusal(propose(f, { to: 'specialist' })).reason, /Only a Router\/Worker team is installed/);
  const staffed = fixture(t, { specialist: true });
  assert.match(refusal(propose(staffed)).reason, /already has a team \(agents\/roster\.md, .*agents\/backend\.md\); change its mode with: team-mode\.mjs switch rw/, 'install never packs a specialist team');
});

test('install makes the team live, binds its limits, and the deployment validator passes; there is no specialist team to go back to', t => {
  const f = fresh(t), limits = { allowedCommands: ['npm test'] };
  assert.equal(refusal(install(f, { atTerminal: false })).code, 'SWITCH_NOT_CONFIRMED', 'a program cannot confirm an install');
  const confirm = propose(f, { request: { spec: f.spec, limits } }).digest, result = install(f, { request: { spec: f.spec, limits }, confirm });
  assert.equal(result.errors, undefined, JSON.stringify(result.errors));
  assert.equal(result.stage, 'mode-switched'); assert.equal(result.from, 'none'); assert.deepEqual(result.packed, []);
  assert.match(result.validator, /^DEPLOYMENT-STRUCTURALLY-COMPLETE/);
  assert.equal(existsSync(join(f.root, 'holiday')), false, 'nothing went on holiday');
  const profile = JSON.parse(f.read('profiles/team-mode.json'));
  assert.deepEqual([profile.mode, profile.status, profile.dispatch, profile.gatePath], ['router-worker', 'live', 'engine', false]);
  assert.deepEqual(profile.limits.allowedCommands, ['npm test']);
  assert.match(f.read('pm-decisions.md'), /MODE SWITCH: from none to router-worker; proposal sha256:[a-f0-9]{64} was confirmed by its code, typed at an interactive terminal\. Installed on an instance that had no team; limits sha256:/);
  assert.equal(boundLimits(f.root), digest(profile.limits), 'the install line binds the limits as a switch line does');
  assert.match(f.read('agents/roster.md'), /confirmed by the owner at its install; the instance had no team before it\./);
  const checked = validate(f);
  assert.equal(checked.status, 0, checked.stdout);
  assert.match(refusal(proposeSwitch({ to: 'specialist', request: {}, ...f.common })).reason, /No packed specialist team/);
  assert.match(refusal(propose(f)).reason, /already has a team/);
  const rerun = bootstrap(f, '--mode', 'router-worker');
  assert.equal(rerun.status, 0); assert.doesNotMatch(rerun.stdout, /PENDING-INSTALL|PENDING-STAFFING/, 'a re-run bootstrap finds the installed team complete');
});

test('an install that fails validation puts the instance back as it was, with no holiday folder', t => {
  const f = fresh(t), before = f.tree(), ledger = f.read('pm-decisions.md');
  const result = install(f, { validate: () => ({ ok: false, verdict: 'DEPLOYMENT-INCOMPLETE (injected)' }) });
  assert.equal(refusal(result).code, 'SWITCH_REFUSED'); assert.match(refusal(result).reason, /injected/);
  assert.equal(f.tree(), before); assert.equal(f.read('pm-decisions.md'), ledger); assert.equal(existsSync(join(f.root, 'holiday')), false);
  assert.equal(install(f).errors, undefined, 'the same install can be confirmed again');
});

test('an install that died is found by its journal and rolled back by recover to an instance with no team', t => {
  const f = fresh(t), before = f.tree().split('\n').filter(line => !line.endsWith('./pm-decisions.md')).join('\n'), proposal = propose(f);
  mkdirSync(join(f.root, 'holiday'));
  writeFileSync(join(f.root, 'holiday/.switch-in-progress.json'), JSON.stringify({ schemaVersion: 1, from: 'none', to: 'router-worker', kind: 'draft', pack: [], install: proposal.install, lease: null, productRoot: f.product, startedAt: new Date().toISOString(), backup: '.switch-backup-0a' }));
  writeFileSync(join(f.root, 'agents/worker-exec.md'), 'half written\n');
  assert.equal(refusal(propose(f)).code, 'SWITCH_INTERRUPTED');
  const recovered = recoverSwitch({ teamRoot: f.kit, instanceRoot: f.root });
  assert.equal(recovered.errors, undefined, JSON.stringify(recovered.errors)); assert.equal(recovered.mode, 'none');
  assert.equal(f.tree().split('\n').filter(line => !line.endsWith('./pm-decisions.md')).join('\n'), before);
  assert.match(f.read('pm-decisions.md'), /MODE SWITCH ROLLED BACK: the interrupted switch from none to router-worker was undone by switch recover; the instance has no team again\./);
  assert.equal(install(f).errors, undefined, 'and the install can be made');
});

test('CLI: install is proposed anywhere, and confirmed only by its code typed at an interactive terminal', t => {
  const f = fresh(t), file = join(f.base, 'request.json'), args = ['install', file, '--instance', f.root, '--product-root', f.product];
  writeFileSync(file, JSON.stringify({ spec: f.spec }));
  assert.equal(spawnSync(process.execPath, [CLI, 'install', '--instance', f.root], { encoding: 'utf8' }).status, 1, 'install takes a REQUEST.json');
  const proposed = spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', input: 'anything\n' });
  assert.equal(proposed.status, 2); assert.equal(JSON.parse(proposed.stdout).from, 'none'); assert.match(proposed.stderr, /interactive terminal/);
  assert.equal(existsSync(join(f.root, 'agents/roster.md')), false);
  const pty = atTerminal([process.execPath, CLI, ...args]);
  assert.equal(pty.status, 0, pty.stdout + pty.stderr);
  assert.match(pty.stdout, /to install this Router\/Worker team; anything else cancels/); assert.match(pty.stdout, /"stage": "mode-switched"/);
  assert.equal(JSON.parse(readFileSync(join(f.root, 'profiles/team-mode.json'), 'utf8')).status, 'live');
});

test('CLI: the documented path, request then install from the instance root, leaves kit/ untouched', t => {
  const f = fresh(t); interviewed(f);
  const kit = kitTree(f), source = execFileSync('bash', ['-c', 'cd "$1" && for p in $(cd "$2" && find . -type f); do shasum -a 256 "$p"; done | sort', 'sh', REPO, f.kit], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  assert.equal(kit, source, 'bootstrap wrote nothing under kit/: every file there is the kit source, unchanged');
  const drafted = spawnSync(process.execPath, ['kit/scripts/team-mode.mjs', 'request', '--instance', '.'], { encoding: 'utf8', cwd: f.root });
  assert.equal(drafted.status, 0, drafted.stderr);
  writeFileSync(join(f.root, 'REQUEST.json'), drafted.stdout);
  const installed = atTerminal([process.execPath, 'kit/scripts/team-mode.mjs', 'install', 'REQUEST.json'], f.root);
  assert.equal(installed.status, 0, installed.stdout);
  assert.match(installed.stdout, /"from": "none"/); assert.match(installed.stdout, /"stage": "mode-switched"/);
  const validated = validate(f);
  assert.equal(validated.status, 0, 'the deployment is complete after the install');
  for (const role of ['security', 'architect', 'code']) {
    assert.deepEqual(rosterWrapper(f.root, role), { name: `tag-list-fixture-${role}` }, `${role} is staffed`);
    assert.ok(f.read(`agents/${role}.md`).includes(`role_id: "${role}"`), `${role} has its role file`);
  }
  assert.match(f.read('.claude/agents/tag-list-fixture-code.md'), /^tools: Read, Grep, Glob$/m, 'the code reviewer is read-only');
  assert.doesNotMatch(validated.stdout, /team-mode: specialist mode is deprecated/, 'a Router/Worker team is not warned');
  assert.equal(bootstrap(f, '--mode', 'router-worker').status, 0);
  assert.equal(kitTree(f), kit, 'neither bootstrap nor install writes under kit/');
});

test('bootstrap --mode router-worker is refused on a single-root layout before anything is written', t => {
  const f = fresh(t), kit = kitTree(f);
  const refused = spawnSync('bash', [join(f.kit, 'scripts/bootstrap-team.sh'), '--mode', 'router-worker', f.kit], { encoding: 'utf8' });
  assert.equal(refused.status, 1); assert.match(refused.stdout, /--mode router-worker needs a two-root instance.*migrate-to-instance\.sh/);
  assert.equal(kitTree(f), kit);
});

test('install is refused on an instance with a delivery role file or an earlier MODE SWITCH line, even with no roster or wrapper', t => {
  const staffed = fixture(t, { specialist: true });
  rmSync(join(staffed.root, 'agents/roster.md')); rmSync(join(staffed.root, '.claude/agents'), { recursive: true });
  const before = staffed.tree(), refused = refusal(propose(staffed));
  assert.match(refused.reason, /already has a team \(agents\/backend\.md\); change its mode with: team-mode\.mjs switch rw/);
  assert.equal(staffed.tree(), before, 'agents/backend.md is not left live next to a Router/Worker team');
  assert.match(refusal(proposeSwitch({ to: 'router-worker', request: { spec: staffed.spec }, ...staffed.common })).reason, /agents\/roster\.md is missing, yet the instance has a team \(agents\/backend\.md\)/);
  const switched = fresh(t);
  appendFileSync(join(switched.root, 'pm-decisions.md'), '2026-11-30 MODE SWITCH: from router-worker to specialist; proposal sha256:' + '0'.repeat(64) + ' was confirmed by its code, typed at an interactive terminal. 9 file(s) packed under holiday/router-worker.\n');
  assert.match(refusal(propose(switched)).reason, /already has a team \(a MODE SWITCH line in pm-decisions\.md\)/);
});

test('an empty holiday folder, or one holding only .DS_Store, does not make a team', t => {
  const f = fresh(t);
  mkdirSync(join(f.root, 'holiday/specialist'), { recursive: true });
  assert.equal(propose(f).from, 'none', 'empty folders');
  writeFileSync(join(f.root, 'holiday/.DS_Store'), ''); writeFileSync(join(f.root, 'holiday/specialist/.DS_Store'), '');
  assert.equal(propose(f).from, 'none', '.DS_Store only');
  assert.equal(install(f).errors, undefined);
  const packed = fresh(t); mkdirSync(join(packed.root, 'holiday/specialist'), { recursive: true }); writeFileSync(join(packed.root, 'holiday/specialist/manifest.json'), '{}');
  assert.match(refusal(propose(packed)).reason, /already has a team \(holiday\/specialist\/manifest\.json\)/);
});

test('a run without --mode on an instance with no team is a Router/Worker run, and an installed team hires no specialist role', t => {
  const f = fresh(t);
  assert.equal(existsSync(join(f.root, 'profiles/bootstrap-mode')), false, 'no record of the mode beside the mode profile');
  const bare = bootstrap(f);
  assert.equal(bare.status, 0, bare.stdout); assert.match(bare.stdout, /RESULT: INSTANTIATED-PENDING-INTERVIEW .*no delivery role is hired/);
  assert.equal(existsSync(join(f.root, 'agents/roster.md')), false, 'no specialist roster is seeded silently');
  assert.equal(install(f).errors, undefined);
  assert.equal(bootstrap(f).status, 0, 'once the team is installed, a bare re-run is allowed');
  const hired = bootstrap(f, '--roles', 'backend');
  assert.equal(hired.status, 1); assert.match(hired.stdout, /--roles hires specialist delivery roles, and this team is in Router\/Worker mode/);
  assert.equal(existsSync(join(f.root, 'agents/backend.md')), false);
});
