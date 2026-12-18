// ADR 0012, amendment of decisions 18, 19 and 22: the owner's setup of the external reviewer on a machine. The stand-in
// codex of fake-codex.mjs, temp base directories and synthetic team folders only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, readFileSync, appendFileSync, symlinkSync, chmodSync, mkdirSync, existsSync, statSync, realpathSync, renameSync, rmSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { setupPaths, recordExecutable, readPin, setupStatus } from '../src/router-worker/external-setup.mjs';
import { settingLine, DEFAULT_SETTING } from '../src/router-worker/external-setting.mjs';
import { CONFIG_TOML, REVIEWER_CONFIG_TOML } from '../src/router-worker/codex-home.mjs';
import { setup } from './support/codex-harness.mjs';

const SCRIPT = fileURLToPath(new URL('../scripts/external-reviewer.mjs', import.meta.url));
const LOGIN_TEXT = 'synthetic login the kit must never print';
// The stand-in is a script with an absolute shebang; tests accept it, and only it, in place of the native check.
const identify = bytes => bytes.toString('latin1', 0, 2 + process.execPath.length) === `#!${process.execPath}`;
const sha = bytes => `sha256:${createHash('sha256').update(bytes).digest('hex')}`;

function machine(t, version) {
  const s = setup(t, [], { version }), base = join(s.base, 'user');
  mkdirSync(base);
  const team = s.ids.instance, codex = s.pin.path;
  const record = (over = {}) => recordExecutable({ instance: team, candidate: codex, base, testOnlyIdentify: identify, ...over });
  return { s, base, team, codex, record, paths: setupPaths(team, base) };
}
const mode = path => statSync(path).mode & 0o777;
const nothingWritten = (m) => assert.equal(existsSync(join(m.base, '.ai-team')), false, 'nothing is written under the base');
const run = (...args) => spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] });

test('setup records the real path and sha256 of the stand-in, outside the team folder, with a 0700 home and a 0600 pin', t => {
  const m = machine(t), link = join(m.s.base, 'codex-link');
  symlinkSync(m.codex, link);
  const done = m.record({ candidate: link });
  assert.equal(done.refusal, undefined, done.refusal);
  const pin = JSON.parse(readFileSync(m.paths.executable, 'utf8'));
  assert.deepEqual(Object.keys(pin).sort(), ['path', 'recordedAt', 'schemaVersion', 'sha256', 'version']);
  assert.equal(pin.schemaVersion, 1);
  assert.equal(pin.path, realpathSync(m.codex));
  assert.equal(pin.sha256, sha(readFileSync(m.codex)));
  assert.equal(pin.version, '0.175.0');
  assert.ok(!Number.isNaN(Date.parse(pin.recordedAt)));
  assert.equal(mode(m.paths.home), 0o700);
  assert.equal(mode(m.paths.executable), 0o600);
  assert.ok(m.paths.dir.startsWith(join(m.base, '.ai-team', 'external-reviewer') + '/'));
  assert.ok(!m.paths.dir.startsWith(m.team + '/') && !m.paths.dir.startsWith(m.s.base + '/team'));
  assert.equal(done.replaced, null);
});

test('setup writes the kit\'s two configuration files into the home, so the owner\'s login runs under them, and keeps them on a second setup', t => {
  const m = machine(t);
  assert.equal(m.record().refusal, undefined);
  assert.equal(readFileSync(join(m.paths.home, 'config.toml'), 'utf8'), CONFIG_TOML);
  assert.equal(readFileSync(join(m.paths.home, 'reviewer.config.toml'), 'utf8'), REVIEWER_CONFIG_TOML);
  assert.equal(mode(join(m.paths.home, 'reviewer.config.toml')), 0o600);
  assert.equal(m.record().refusal, undefined, 'a second setup finds them as written');
  writeFileSync(join(m.paths.home, 'reviewer.config.toml'), 'default_permissions = "elsewhere"\n');
  assert.match(m.record().refusal ?? '', /reviewer\.config\.toml/);
});

test('without a candidate, codex is looked up on PATH', t => {
  const m = machine(t), saved = process.env.PATH;
  process.env.PATH = `${join(m.s.base, 'nowhere')}:${m.s.bin}`;
  t.after(() => { process.env.PATH = saved; });
  const done = m.record({ candidate: undefined });
  assert.equal(done.refusal, undefined, done.refusal);
  assert.equal(readPin(m.team, m.base).pin.path, realpathSync(m.codex));
});

test('the production check refuses the stand-in: it is a script, not a native executable', t => {
  const m = machine(t);
  const done = recordExecutable({ instance: m.team, candidate: m.codex, base: m.base });
  assert.match(done.refusal, /is not a native executable for this machine/);
  nothingWritten(m);
});

test('a script, a missing path, a link to a script and an unknown version are refused and write nothing', t => {
  const m = machine(t), script = join(m.s.base, 'codex.sh'), link = join(m.s.base, 'to-script');
  writeFileSync(script, '#!/bin/sh\necho codex-cli 0.175.0\n', { mode: 0o755 });
  symlinkSync(script, link);
  assert.match(m.record({ candidate: script }).refusal, /is not a native executable for this machine/);
  assert.match(m.record({ candidate: link }).refusal, /codex\.sh is not a native executable for this machine/);
  assert.match(m.record({ candidate: join(m.s.base, 'absent') }).refusal, /cannot be read \(ENOENT\)/);
  nothingWritten(m);
  const old = machine(t, '0.1.0');
  assert.match(old.record().refusal, /codex-cli 0\.1\.0 has no entry in the kit's adapter/);
  nothingWritten(old);
});

test('a home that is a link out of the setup directory is refused and the pin is not written', t => {
  const m = machine(t), outside = join(m.s.base, 'elsewhere');
  mkdirSync(outside); mkdirSync(m.paths.dir, { recursive: true });
  symlinkSync(outside, m.paths.home);
  assert.match(m.record().refusal, /codex-home/);
  assert.equal(existsSync(m.paths.executable), false);
});

test('a second setup after the binary changed replaces the pin and names the one it replaced', t => {
  const m = machine(t);
  const before = m.record().pin.sha256;
  appendFileSync(m.codex, '// upgraded stand-in\n');
  const again = m.record();
  assert.equal(again.replaced, before);
  assert.notEqual(again.pin.sha256, before);
  assert.equal(readPin(m.team, m.base).pin.sha256, sha(readFileSync(m.codex)));
  assert.equal(m.record().replaced, null, 'the same binary again replaces nothing');
});

test('readPin gives the pin, and a problem for a missing, unreadable or wrong-shaped file', t => {
  const m = machine(t);
  assert.match(readPin(m.team, m.base).problem, /missing/);
  const { pin } = m.record();
  assert.deepEqual(readPin(m.team, m.base), { pin: { path: pin.path, sha256: pin.sha256 } });
  const good = readFileSync(m.paths.executable, 'utf8');
  for (const bad of ['not json', '[]', JSON.stringify({ ...JSON.parse(good), sha256: 'abc' }), JSON.stringify({ ...JSON.parse(good), extra: 1 }), JSON.stringify({ ...JSON.parse(good), path: 'relative/codex' })]) {
    writeFileSync(m.paths.executable, bad);
    assert.match(readPin(m.team, m.base).problem, /executable\.json/, bad);
  }
  writeFileSync(m.paths.executable, good); chmodSync(m.paths.executable, 0o000);
  assert.match(readPin(m.team, m.base).problem, /cannot be read/);
});

test('status reports no pin, a pin without login and a pin with a login file it never reads', t => {
  const m = machine(t), status = () => setupStatus(m.team, m.base, identify);
  const none = status();
  assert.equal(none.pin, null);
  assert.match(none.pinProblem, /missing/);
  assert.equal(none.homeExists, false);
  assert.equal(none.loginPresent, false);
  assert.equal(none.setting, settingLine(DEFAULT_SETTING));
  assert.ok(none.todo.some(step => /external-reviewer\.mjs setup --instance/.test(step)));

  m.record();
  const noLogin = status();
  assert.equal(noLogin.pin.path, realpathSync(m.codex));
  assert.equal(noLogin.executableProblem, null);
  assert.equal(noLogin.homeExists, true);
  assert.equal(noLogin.loginPresent, false);
  assert.deepEqual(noLogin.todo, [`CODEX_HOME='${m.paths.home}' codex login`]);

  writeFileSync(join(m.paths.home, 'auth.json'), LOGIN_TEXT, { mode: 0o600 });
  chmodSync(join(m.paths.home, 'auth.json'), 0o000);
  const ready = status();
  assert.equal(ready.loginPresent, true);
  assert.deepEqual(ready.todo, []);
  assert.ok(!JSON.stringify(ready).includes(LOGIN_TEXT));

  appendFileSync(m.codex, '// upgraded stand-in\n');
  const upgraded = status();
  assert.match(upgraded.executableProblem, /is not the pinned executable/);
  assert.ok(upgraded.todo.some(step => /setup --instance/.test(step)));
});

test('two team folders get two different directories', t => {
  const m = machine(t), other = join(m.s.base, 'other-team');
  mkdirSync(other);
  assert.notEqual(setupPaths(other, m.base).dir, m.paths.dir);
  assert.match(m.paths.dir, /\/[0-9a-f]{16}$/);
});

test('the script refuses setup without a terminal and writes nothing; status works there, also as JSON', t => {
  const m = machine(t), paths = setupPaths(m.team);
  const refused = run('setup', '--instance', m.team, '--codex', m.codex);
  assert.equal(refused.status, 2, refused.stderr);
  assert.match(refused.stderr, /interactive terminal/);
  assert.equal(existsSync(paths.dir), false);
  const json = run('status', '--instance', m.team, '--json');
  assert.equal(json.status, 0, json.stderr);
  const status = JSON.parse(json.stdout);
  assert.equal(status.home, paths.home);
  assert.match(status.pinProblem, /missing/);
  const text = run('status', '--instance', m.team);
  assert.equal(text.status, 0, text.stderr);
  assert.match(text.stdout, /external-reviewer\.mjs setup --instance/);
  assert.equal(existsSync(paths.dir), false);
  assert.equal(run().status, 1);
  assert.equal(run('status').status, 1);
  assert.equal(run('setup', '--instance', m.team, '--bogus', 'x').status, 1);
});

test('readPin refuses a pin that is a link, or a setup folder reached through a link, and gives no pin', t => {
  const m = machine(t), elsewhere = join(m.s.base, 'elsewhere');
  m.record(); mkdirSync(elsewhere);
  renameSync(m.paths.executable, join(elsewhere, 'executable.json')); symlinkSync(join(elsewhere, 'executable.json'), m.paths.executable);
  assert.deepEqual(Object.keys(readPin(m.team, m.base)), ['problem']); assert.match(readPin(m.team, m.base).problem, /not a regular file/);
  rmSync(m.paths.executable); renameSync(join(elsewhere, 'executable.json'), m.paths.executable);
  assert.ok(readPin(m.team, m.base).pin, 'the pin back in place is read');
  const moved = join(elsewhere, 'setup');
  renameSync(m.paths.dir, moved); symlinkSync(moved, m.paths.dir);
  assert.deepEqual(Object.keys(readPin(m.team, m.base)), ['problem']); assert.match(readPin(m.team, m.base).problem, /link/);
});

test('a second setup tightens an existing codex-home to 0700', t => {
  const m = machine(t);
  m.record(); chmodSync(m.paths.home, 0o755);
  assert.equal(m.record().refusal, undefined);
  assert.equal(mode(m.paths.home), 0o700);
});

test('a linked .ai-team or external-reviewer folder is refused before anything is created through it', t => {
  for (const linked of [['.ai-team'], ['.ai-team', 'external-reviewer']]) {
    const m = machine(t), outside = join(m.s.base, 'outside');
    mkdirSync(outside);
    if (linked.length === 2) mkdirSync(join(m.base, '.ai-team'));
    symlinkSync(outside, join(m.base, ...linked));
    assert.match(m.record().refusal, /link/, linked.join('/'));
    assert.deepEqual(readdirSync(outside), [], `nothing is created through ${linked.join('/')}`);
  }
});

test('status reports a setup folder it cannot read as what the owner must fix', t => {
  const m = machine(t);
  m.record(); chmodSync(m.paths.dir, 0o000);
  let status;
  try { status = setupStatus(m.team, m.base, identify); } finally { chmodSync(m.paths.dir, 0o700); }
  assert.equal(status.loginPresent, false);
  assert.match(status.homeProblem, /cannot be read/);
  assert.ok(status.todo.some(step => step.includes(`chmod 700 '${m.paths.dir}'`)), JSON.stringify(status.todo));
});

test('status names the home when the home cannot be read and its folder can, and gives no login advice until it can', t => {
  const m = machine(t);
  m.record(); chmodSync(m.paths.home, 0o000);
  let status;
  try { status = setupStatus(m.team, m.base, identify); } finally { chmodSync(m.paths.home, 0o700); }
  assert.match(status.homeProblem, new RegExp(`^${m.paths.home} cannot be read`));
  assert.deepEqual(status.todo, [`chmod 700 '${m.paths.home}'`]);
});
