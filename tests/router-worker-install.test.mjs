// ADR 0010, decision 4: a fresh instance bootstrapped with --mode router-worker has no team; the owner installs the
// Router/Worker team with the switch's staging, validation and terminal confirmation, and nothing is packed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, readFileSync, existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { proposeSwitch, switchMode, recoverSwitch, boundLimits } from '../src/router-worker/switch.mjs';
import { digest } from '../src/loop/contracts.mjs';
import { fixture, CLI } from './fixtures/router-worker/standing-team.mjs';

const refusal = result => result.errors?.[0];
const fresh = t => fixture(t, { roles: null, blank: true, mode: 'router-worker' });
const propose = (f, extra = {}) => proposeSwitch({ to: 'router-worker', request: { spec: f.spec }, ...f.common, firstInstall: true, ...extra });
const install = (f, extra = {}) => switchMode({ to: 'router-worker', request: { spec: f.spec }, ...f.common, firstInstall: true, atTerminal: true, confirm: propose(f).digest, ...extra });
const bootstrap = (f, ...flags) => spawnSync('bash', [join(f.kit, 'scripts/bootstrap-team.sh'), ...flags, f.root], { encoding: 'utf8' });
const validate = f => spawnSync('bash', [join(f.kit, 'scripts/validate-team.sh'), '--mode', 'deployment', f.root], { encoding: 'utf8' });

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
  const staffed = fixture(t);
  assert.match(refusal(propose(staffed)).reason, /already has a team; change its mode with: team-mode\.mjs switch rw/, 'install never packs a specialist team');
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
  const pty = spawnSync('python3', ['-c', `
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
`, process.execPath, CLI, ...args], { encoding: 'utf8' });
  assert.equal(pty.status, 0, pty.stdout + pty.stderr);
  assert.match(pty.stdout, /to install this Router\/Worker team; anything else cancels/); assert.match(pty.stdout, /"stage": "mode-switched"/);
  assert.equal(JSON.parse(readFileSync(join(f.root, 'profiles/team-mode.json'), 'utf8')).status, 'live');
});
