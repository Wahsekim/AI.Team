// ADR 0012 decision 19: executable trust, the launch environment and the Codex home.
import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, readFileSync, appendFileSync, symlinkSync, chmodSync, rmSync, existsSync, mkdirSync, renameSync, realpathSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { join, dirname } from 'node:path';
import { nativeExecutable } from '../src/router-worker/native-executable.mjs';
import { CONFIG_TOML, REVIEWER_CONFIG_TOML, MACHINE_CONFIG, machineConfigFound, DENIED, deniedFor } from '../src/router-worker/codex-home.mjs';
import { batchFailure } from '../src/router-worker/external-call-state.mjs';
import { at } from './support/external-synthetic.mjs';
import { setup, fellBack, ok, turn, SECOND, THREAD } from './support/codex-harness.mjs';

const header = (size, fill) => { const bytes = Buffer.alloc(size); fill(bytes); return bytes; };
const elf = (type, machine, magic = 0x7f, elfClass = 2) => header(64, b => { b[0] = magic; b.write('ELF', 1); b[4] = elfClass; b[5] = 1; b.writeUInt16LE(type, 16); b.writeUInt16LE(machine, 18); });
const macho = (filetype, cpu) => header(32, b => { b.writeUInt32LE(0xfeedfacf, 0); b.writeUInt32LE(cpu, 4); b.writeUInt32LE(filetype, 12); });
const fat = (...slices) => Buffer.concat([header(8 + 20 * slices.length, b => {
  b.writeUInt32BE(0xcafebabe, 0); b.writeUInt32BE(slices.length, 4);
  slices.forEach((slice, i) => { b.writeUInt32BE(slice.cpu, 8 + 20 * i); b.writeUInt32BE(8 + 20 * slices.length + 32 * i, 16 + 20 * i); b.writeUInt32BE(32, 20 + 20 * i); });
}), ...slices.map(slice => macho(slice.filetype, slice.cpu))]);
const ARM64 = 0x0100000c, X64 = 0x01000007;

test('the native check identifies an executable for this machine from its header bytes alone', () => {
  const linux = arch => ({ platform: 'linux', arch }), mac = arch => ({ platform: 'darwin', arch });
  assert.equal(nativeExecutable(elf(2, 62), linux('x64')), true, 'ELF executable, x86-64');
  assert.equal(nativeExecutable(elf(3, 183), linux('arm64')), true, 'ELF position-independent executable, AArch64');
  assert.equal(nativeExecutable(elf(2, 62), linux('arm64')), false, 'another architecture');
  assert.equal(nativeExecutable(elf(1, 62), linux('x64')), false, 'a relocatable object');
  assert.equal(nativeExecutable(elf(2, 62, 0x7e), linux('x64')), false, 'not ELF');
  assert.equal(nativeExecutable(elf(2, 62), mac('x64')), false, 'ELF on macOS');
  assert.equal(nativeExecutable(macho(2, ARM64), mac('arm64')), true, 'Mach-O executable, arm64');
  assert.equal(nativeExecutable(macho(6, ARM64), mac('arm64')), false, 'a dynamic library');
  assert.equal(nativeExecutable(macho(2, X64), mac('arm64')), false, 'another architecture');
  assert.equal(nativeExecutable(fat({ cpu: X64, filetype: 2 }, { cpu: ARM64, filetype: 2 }), mac('arm64')), true, 'a universal binary with an arm64 slice');
  assert.equal(nativeExecutable(fat({ cpu: X64, filetype: 2 }), mac('arm64')), false, 'a universal binary without one');
  assert.equal(nativeExecutable(header(64, b => { b.writeUInt32BE(0xcafebabe, 0); b.writeUInt32BE(52, 4); }), mac('arm64')), false, 'a Java class file');
  assert.equal(nativeExecutable(Buffer.from('#!/usr/bin/env node\nrequire("x")\n'), mac('arm64')), false, 'a script launcher');
});

test('the native check refuses truncated headers, another ELF class, a slice outside the file and a 64-bit universal header', () => {
  const linux = { platform: 'linux', arch: 'x64' }, mac = { platform: 'darwin', arch: 'arm64' };
  assert.equal(nativeExecutable(elf(2, 62).subarray(0, 20), linux), false, 'an ELF header cut at 20 bytes');
  assert.equal(nativeExecutable(elf(2, 62, 0x7f, 1), linux), false, 'a 32-bit ELF');
  assert.equal(nativeExecutable(macho(2, ARM64).subarray(0, 16), mac), false, 'a Mach-O header cut at 16 bytes');
  const whole = fat({ cpu: ARM64, filetype: 2 });
  assert.equal(nativeExecutable(whole, mac), true, 'the slice inside the file');
  assert.equal(nativeExecutable(whole.subarray(0, whole.length - 1), mac), false, 'its slice runs past the end');
  const wide = Buffer.from(whole); wide.writeUInt32BE(0xcafebabf, 0);
  assert.equal(nativeExecutable(wide, mac), false, 'a 64-bit universal header');
});

test('with the production check, the script launcher is refused before even its version probe', async t => {
  const s = setup(t, [ok]);
  fellBack(assert, await s.first({ testOnlyIdentify: undefined }), 'executable');
  assert.deepEqual(s.probesOf(), []);
  assert.deepEqual(s.callsOf(), []);
});

test('no pin, or a pin whose hash differs, is refused before anything runs', async t => {
  const s = setup(t, [ok]);
  fellBack(assert, await s.first({ pin: undefined }), 'executable');
  const other = setup(t, [ok]);
  fellBack(assert, await other.first({ pin: { ...other.pin, sha256: `sha256:${'0'.repeat(64)}` } }), 'executable');
  assert.deepEqual([...s.probesOf(), ...other.probesOf(), ...s.callsOf(), ...other.callsOf()], []);
});

test('a pin through a link runs the real path it resolves to, never a search of PATH', async t => {
  const s = setup(t, [ok]);
  symlinkSync(s.pin.path, join(s.base, 'linked-codex'));
  assert.equal((await s.first({ pin: { ...s.pin, path: join(s.base, 'linked-codex') } })).outcome, 'answered');
  assert.equal(s.callsOf()[0].env.PATH.includes(s.bin), false);
  assert.deepEqual(Object.values(s.state().calls)[0].executable.path, s.pin.path);
});

test('the executable is checked again just before the launch: a change after the probe is refused', async t => {
  const s = setup(t, [ok]);
  let checks = 0;
  const testOnlyIdentify = () => { checks += 1; if (checks === 1) appendFileSync(s.pin.path, '// changed after the first check\n'); return true; };
  fellBack(assert, await s.first({ testOnlyIdentify }), 'executable');
  assert.deepEqual(s.callsOf(), []);
});

test('a CLI version the adapter has no entry for is unusable and never run for a review', async t => {
  const s = setup(t, [ok], { version: '9.9.9' });
  const result = await s.first();
  fellBack(assert, result, 'executable');
  assert.match(result.detail, /9\.9\.9/);
  assert.equal(s.probesOf().length, 1);
  assert.deepEqual(s.callsOf(), []);
});

test('a continuation refuses an executable that is not the one the first call ran', async t => {
  const s = setup(t, [ok, ok]);
  await s.first();
  appendFileSync(s.pin.path, '// upgraded\n');
  const result = await s.second({ testOnlyIdentify: () => true, pin: { ...s.pin, sha256: `sha256:${'1'.repeat(64)}` } });
  assert.equal(result.failure, 'executable');
  assert.equal(s.callsOf().length, 1);
});

const PLANTED = { OPENAI_API_KEY: at('sk-', 'synthetic-', '9'.repeat(20)), SYNTH_TOKEN: at('synthetic-', 'token-', '7'.repeat(12)),
  NODE_OPTIONS: '--no-warnings', CODEX_REFRESH_TOKEN_URL_OVERRIDE: 'https://refresh.invalid/token', HTTPS_PROXY: 'http://proxy.invalid:3128' };
const plant = (t, values) => {
  const before = Object.fromEntries(Object.keys(values).map(name => [name, process.env[name]]));
  Object.assign(process.env, values);
  t.after(() => { for (const [name, value] of Object.entries(before)) if (value === undefined) delete process.env[name]; else process.env[name] = value; });
};

test('the probe and the reviewer get an allowlisted environment, never the parent\'s', async t => {
  plant(t, PLANTED);
  const s = setup(t, [ok]);
  assert.equal((await s.first()).outcome, 'answered');
  const [probe] = s.probesOf(), [call] = s.callsOf();
  for (const { env } of [probe, call]) {
    assert.deepEqual(Object.keys(env).filter(name => !['__CF_USER_TEXT_ENCODING', 'PWD', 'OLDPWD', 'SHLVL', '_'].includes(name)).sort(), ['CODEX_HOME', 'HOME', 'LANG', 'LC_ALL', 'PATH', 'TMPDIR']);
    assert.equal(env.CODEX_HOME, s.home);
    assert.ok(env.HOME.startsWith(s.paths.place) && env.TMPDIR.startsWith(s.paths.place), 'HOME and TMPDIR inside the review\'s place');
    for (const value of Object.values(PLANTED)) assert.ok(!JSON.stringify(env).includes(value));
  }
});

test('a home with no login is an authentication failure, never a login and never a throw', async t => {
  const loggedOut = setup(t, [ok]);
  rmSync(join(loggedOut.home, 'auth.json'));
  fellBack(assert, await loggedOut.first(), 'authentication');
  assert.deepEqual(batchFailure(loggedOut.ids.instance, 'run-1'), { failure: 'authentication', reviewer: 'security', attempt: 1 });
  assert.deepEqual(loggedOut.callsOf(), []);
});

test('an unreadable Codex home is a failure result, never a throw', async t => {
  const s = setup(t, [ok]);
  chmodSync(s.home, 0o000);
  const result = await s.first();
  chmodSync(s.home, 0o700);
  fellBack(assert, result, 'executable');
  assert.deepEqual(s.callsOf(), []);
});

test('a config.toml that is a link is refused unread, even when its target holds the kit\'s configuration', async t => {
  const s = setup(t, [ok]);
  writeFileSync(join(s.base, 'elsewhere.toml'), CONFIG_TOML);
  symlinkSync(join(s.base, 'elsewhere.toml'), join(s.home, 'config.toml'));
  fellBack(assert, await s.first(), 'executable');
  assert.deepEqual(s.callsOf(), []);
});

test('the login is checked by its presence only: an unreadable login still launches', async t => {
  const s = setup(t, [ok]);
  chmodSync(join(s.home, 'auth.json'), 0o000);
  assert.equal((await s.first()).outcome, 'answered');
});

test('the kit writes its config.toml into the home and refuses a home whose config.toml differs', async t => {
  const s = setup(t, [ok]);
  await s.first();
  assert.equal(readFileSync(join(s.home, 'config.toml'), 'utf8'), CONFIG_TOML);
  for (const line of ['allow_login_shell = false', 'inherit = "none"', 'experimental_use_profile = false', '[shell_environment_policy.set]']) assert.ok(CONFIG_TOML.includes(line), line);
  const other = setup(t, [ok]);
  writeFileSync(join(other.home, 'config.toml'), 'model = "another"\n');
  fellBack(assert, await other.first(), 'executable');
  assert.deepEqual(other.callsOf(), []);
});

test('a supervisor that does not lead its own process group is refused: nothing launched, nothing in the test\'s group signalled', async t => {
  const s = setup(t, [ok]), mark = join(s.base, 'signalled');
  const sentinel = spawn(process.execPath, ['-e', `for (const name of ['SIGTERM', 'SIGHUP', 'SIGINT']) process.on(name, () => require('fs').appendFileSync(${JSON.stringify(mark)}, name)); setInterval(() => {}, 1000);`], { stdio: 'ignore' });
  t.after(() => sentinel.kill('SIGKILL'));
  const result = await s.first({ testOnlyProcess: { attached: true } });
  fellBack(assert, result, 'executable');
  assert.match(result.detail, /did not lead its own process group/);
  assert.deepEqual(s.callsOf(), []);
  await new Promise(done => setTimeout(done, 300));
  assert.deepEqual([sentinel.exitCode, sentinel.signalCode, existsSync(mark)], [null, null, false]);
});

test('the kit writes reviewer.config.toml beside config.toml, and refuses one that differs or is a link', async t => {
  const s = setup(t, [ok]);
  assert.equal((await s.first()).outcome, 'answered');
  assert.equal(readFileSync(join(s.home, 'reviewer.config.toml'), 'utf8'), REVIEWER_CONFIG_TOML);
  assert.ok(s.callsOf()[0].homeEntries.includes('reviewer.config.toml'), 'present when the reviewer starts');
  const changed = setup(t, [ok]);
  writeFileSync(join(changed.home, 'reviewer.config.toml'), REVIEWER_CONFIG_TOML.replace('"deny"', '"read"'));
  fellBack(assert, await changed.first(), 'executable');
  const linked = setup(t, [ok]);
  writeFileSync(join(linked.base, 'elsewhere.toml'), REVIEWER_CONFIG_TOML);
  symlinkSync(join(linked.base, 'elsewhere.toml'), join(linked.home, 'reviewer.config.toml'));
  fellBack(assert, await linked.first(), 'executable');
  assert.deepEqual([...changed.callsOf(), ...linked.callsOf()], []);
});

test('reviewer.config.toml selects the read-only profile over the snapshot, with no approvals, no network and no discovery', () => {
  for (const line of ['default_permissions = "review_snapshot"', 'approval_policy = "never"', 'web_search = "disabled"', 'project_doc_max_bytes = 0', 'project_root_markers = []',
    '[permissions.review_snapshot.filesystem]\n":minimal" = "read"\n":workspace_roots" = "read"\n"/private/tmp" = "deny"\n"/private/var/tmp" = "deny"\n"/Applications**" = "deny"\n"/opt/homebrew/lib**" = "deny"\n"/usr/local/lib**" = "deny"\n"/private/etc**" = "deny"\n"/Library/Preferences**" = "deny"\n"/Library/Apple**" = "deny"\n"/private/var/db**" = "deny"\n\n',
    '[permissions.review_snapshot.network]\nenabled = false', '[skills]\ninclude_instructions = false', '[skills.bundled]\nenabled = false', '[orchestrator.mcp]\nenabled = false', '[agents]\nenabled = false'])
    assert.ok(REVIEWER_CONFIG_TOML.includes(line), line);
  for (const feature of ['apps', 'plugins', 'hooks', 'memories', 'shell_snapshot', 'shell_snapshot_v2', 'multi_agent', 'request_permissions_tool', 'network_proxy'])
    assert.match(REVIEWER_CONFIG_TOML, new RegExp(`^${feature} = false$`, 'm'), feature);
  assert.doesNotMatch(REVIEWER_CONFIG_TOML, /= "write"|danger|workspace-write|full-access/);
});

// Names a user's or another tool's configuration would put in a Codex home; none is the kit's or the CLI's own state.
const FOREIGN = [['AGENTS.md', 'file'], ['AGENTS.override.md', 'file'], ['hooks.json', 'file'], ['skills', 'dir'], ['rules', 'dir'], ['plugins', 'dir'], ['prompts', 'dir'],
  ['other.config.toml', 'file'], ['config.toml.bak', 'file'], ['.env', 'file'], ['mcp.json', 'file'],
  ['fixture-credential.json', 'file'], ['reviewer2.config.toml', 'file'], ['reviewerbad.config.toml', 'file']];

test('a Codex home holding instructions or configuration the kit did not write is unusable, and nothing runs', async t => {
  for (const [name, kind] of FOREIGN) {
    const s = setup(t, [ok]);
    if (kind === 'dir') mkdirSync(join(s.home, name)); else writeFileSync(join(s.home, name), 'synthetic\n');
    const result = await s.first();
    fellBack(assert, result, 'executable');
    assert.ok(result.detail.includes(name), `${name} is named`);
    assert.deepEqual([...s.probesOf(), ...s.callsOf()], [], name);
  }
});

test('the CLI\'s own state in the home is allowed: sessions, tmp, logs, history, state databases and a kept claim', async t => {
  const s = setup(t, [ok]);
  for (const dir of ['sessions', 'archived_sessions', 'tmp', 'log']) mkdirSync(join(s.home, dir));
  for (const file of ['history.jsonl', 'version.json', 'models_cache.json', 'installation_id', 'state_5.sqlite', 'state_5.sqlite-wal', 'logs_2.sqlite-shm', `${'0'.repeat(8)}-0000-7000-8000-000000000009.claim`])
    writeFileSync(join(s.home, file), 'synthetic\n');
  assert.equal((await s.first()).outcome, 'answered');
  const linked = setup(t, [ok]);
  mkdirSync(join(linked.base, 'elsewhere'));
  symlinkSync(join(linked.base, 'elsewhere'), join(linked.home, 'sessions'));
  fellBack(assert, await linked.first(), 'executable');
});

// The home of codex-cli 0.175.0 after nine real calls, measured 2026-12-18, less the kit's two files and the probe's own.
const MEASURED_FILES = ['auth.json', 'auth.json.lock', 'auth.lock', 'goals_1.sqlite', 'installation_id', 'logs_2.sqlite', 'memories_1.sqlite',
  'models_cache.json', 'queue_1.sqlite', 'queue_1.sqlite-shm', 'queue_1.sqlite-wal', 'state_5.sqlite', 'state_5.sqlite-shm', 'state_5.sqlite-wal',
  'thread_history_1.sqlite', 'thread_history_1.sqlite-shm', 'thread_history_1.sqlite-wal', 'thread-writer-locks/.coordination.lock',
  // Left after a later real call (2026-12-23); the name is among the strings of the pinned executable.
  '.sqlite-maintenance.lock'];
const MEASURED_DIRS = ['log', 'sessions', 'skills', 'skills/.system', 'skills/.system/review-agent', 'thread-writer-locks', 'tmp'];

test('a home as codex-cli 0.175.0 leaves it after real calls is usable: lock files, its databases, its lock folder and its system skills', async t => {
  const s = setup(t, [ok]);
  for (const dir of MEASURED_DIRS) mkdirSync(join(s.home, dir));
  for (const file of MEASURED_FILES) writeFileSync(join(s.home, file), '');
  assert.equal((await s.first()).outcome, 'answered');
});

test('skills is allowed only as a real folder holding nothing but the real folder .system', async t => {
  const cases = {
    'a user skill beside .system': home => { mkdirSync(join(home, 'skills', '.system'), { recursive: true }); mkdirSync(join(home, 'skills', 'mine')); },
    'skills as a link': (home, base) => { mkdirSync(join(base, 'elsewhere', '.system'), { recursive: true }); symlinkSync(join(base, 'elsewhere'), join(home, 'skills')); },
    '.system as a link': (home, base) => { mkdirSync(join(base, 'elsewhere')); mkdirSync(join(home, 'skills')); symlinkSync(join(base, 'elsewhere'), join(home, 'skills', '.system')); },
    '.system as a file': home => { mkdirSync(join(home, 'skills')); writeFileSync(join(home, 'skills', '.system'), ''); },
  };
  for (const [label, plant] of Object.entries(cases)) {
    const s = setup(t, [ok]);
    plant(s.home, s.base);
    const result = await s.first();
    fellBack(assert, result, 'executable');
    assert.ok(result.detail.includes('skills'), label);
    assert.deepEqual([...s.probesOf(), ...s.callsOf()], [], label);
  }
});

test('the lock folder must be a real folder and the lock files regular files', async t => {
  for (const [name, plant] of [['thread-writer-locks', path => writeFileSync(path, '')], ['auth.lock', path => mkdirSync(path)], ['auth.json.lock', path => mkdirSync(path)], ['.sqlite-maintenance.lock', path => mkdirSync(path)]]) {
    const s = setup(t, [ok]);
    plant(join(s.home, name));
    const result = await s.first();
    fellBack(assert, result, 'executable');
    assert.ok(result.detail.includes(name), name);
  }
});

test('a machine-wide or managed Codex configuration is found by its paths, and the list names the CLI\'s own', t => {
  for (const path of ['/etc/codex/config.toml', '/etc/codex/requirements.toml', '/etc/codex/managed_config.toml', '/Library/Managed Preferences/com.openai.codex.plist'])
    assert.ok(MACHINE_CONFIG.includes(path), path);
  const s = setup(t, []), planted = join(s.base, 'etc-codex', 'requirements.toml');
  assert.equal(machineConfigFound([join(s.base, 'none.toml'), planted]), null);
  mkdirSync(dirname(planted)); writeFileSync(planted, 'synthetic\n');
  assert.match(machineConfigFound([join(s.base, 'none.toml'), planted]), /requirements\.toml/);
});

test('the reviewer runs in the review\'s place outside the team root: its working directory, HOME and TMPDIR', async t => {
  const s = setup(t, [ok]);
  assert.equal((await s.first()).outcome, 'answered');
  const [call] = s.callsOf();
  assert.equal(realpathSync(call.cwd), s.paths.snapshot);
  assert.ok(!s.paths.place.startsWith(s.ids.instance) && !s.paths.snapshot.startsWith(s.ids.instance), 'the place is not under the team root');
  assert.ok(s.paths.place.startsWith(join(s.base, '.ai-team', 'external-reviewer')), 'under the kit\'s own folder of the setup base');
  assert.ok(s.paths.first.stream.startsWith(s.ids.instance), 'the call files stay with the team\'s records');
});

test('a Git repository at the place or above it is refused before anything runs', async t => {
  for (const at of ['base', 'place']) {
    const s = setup(t, [ok]), dir = at === 'base' ? s.base : s.paths.place;
    writeFileSync(join(dir, '.git'), 'gitdir: /nowhere\n');
    const result = await s.first();
    fellBack(assert, result, 'executable');
    assert.match(result.detail, /\.git/);
    assert.deepEqual([...s.probesOf(), ...s.callsOf()], [], at);
  }
  const s = setup(t, [ok]), runDir = dirname(s.paths.place), aside = join(s.base, 'aside');
  renameSync(runDir, aside); symlinkSync(aside, runDir);
  fellBack(assert, await s.first(), 'executable');
  assert.deepEqual(s.callsOf(), [], 'a place reached through a link is refused');
});

test('a place whose real path lies under a denied prefix is refused before anything runs, since a deny entry wins over the workspace root', async t => {
  assert.equal(deniedFor('/private/tmp/team/review'), '/private/tmp');
  assert.equal(deniedFor('/Applications/Editor.app/review'), '/Applications**');
  assert.equal(deniedFor('/private/var/db/review'), '/private/var/db**');
  assert.equal(deniedFor('/Users/someone/.ai-team/external-reviewer/review'), null);
  for (const entry of DENIED) assert.ok(REVIEWER_CONFIG_TOML.includes(`"${entry}" = "deny"`), entry);
  if (process.platform !== 'darwin') return;
  const s = setup(t, [ok], { under: '/private/tmp' });
  const result = await s.first();
  fellBack(assert, result, 'executable');
  assert.match(result.detail, /\/private\/tmp/);
  assert.deepEqual([...s.probesOf(), ...s.callsOf()], []);
});

// The snapshot, HOME or TMPDIR put back as a link to a real folder beside the place.
const linked = (s, dir) => { const aside = join(s.base, `aside-${dir.split('/').at(-1)}`); if (existsSync(dir)) renameSync(dir, aside); else mkdirSync(aside); symlinkSync(aside, dir); return aside; };

test('right before the first call, the snapshot, HOME and TMPDIR must be real folders directly under the place: a link launches nothing', async t => {
  for (const which of ['snapshot', 'userHome', 'tmp']) {
    const s = setup(t, [ok]);
    linked(s, s.paths[which]);
    const result = await s.first();
    fellBack(assert, result, 'executable');
    assert.match(result.detail, /link|real folder/, which);
    assert.deepEqual(s.callsOf(), [], which);
    assert.equal(batchFailure(s.ids.instance, 'run-1')?.failure, 'executable', which);
  }
});

test('right before the continuation, also from a kit started again, a snapshot replaced by a link launches nothing', async t => {
  const s = setup(t, [ok, { session: true, events: turn(), last: SECOND }]);
  assert.equal((await s.first()).outcome, 'answered');
  linked(s, s.paths.snapshot);
  const child = s.kit('second', 'objection');
  await new Promise(done => child.on('exit', done));
  const settled = s.state().calls['security-1-second']?.result;
  assert.equal(settled?.outcome, 'unaccepted', JSON.stringify(settled));
  assert.equal(settled.condition, 'call'); assert.equal(settled.failure, 'executable');
  assert.equal(s.callsOf().length, 1, 'no continuation is launched');
  assert.ok(!existsSync(join(s.home, `${THREAD}.claim`)), 'the thread\'s claim is let go');
});

test('each entry of the home has the type measured, and only the measured database families are allowed', async t => {
  const file = path => writeFileSync(path, ''), dir = path => mkdirSync(path);
  const cases = [['state_5.sqlite', dir], ['queue_1.sqlite-wal', dir], ['installation_id', dir], ['history.jsonl', dir], ['models_cache.json', dir],
    [`${'0'.repeat(8)}-0000-7000-8000-000000000009.claim`, dir], ['sessions', file], ['log', file], ['tmp', file], ['x_1.sqlite', file], ['x_1.sqlite-shm', file]];
  for (const [name, plant] of cases) {
    const s = setup(t, [ok]);
    plant(join(s.home, name));
    const result = await s.first();
    fellBack(assert, result, 'executable');
    assert.ok(result.detail.includes(name), name);
    assert.deepEqual([...s.probesOf(), ...s.callsOf()], [], name);
  }
  const s = setup(t, [ok]);
  for (const stem of ['state', 'logs', 'goals', 'memories', 'queue', 'thread_history', 'agent_message_board']) file(join(s.home, `${stem}_1.sqlite`));
  assert.equal((await s.first()).outcome, 'answered');
});
