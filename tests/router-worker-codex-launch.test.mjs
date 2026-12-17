// ADR 0012 decision 19: executable trust, the launch environment and the credential channels.
import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, readFileSync, appendFileSync, symlinkSync, chmodSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { nativeExecutable } from '../src/router-worker/native-executable.mjs';
import { CONFIG_TOML } from '../src/router-worker/codex-home.mjs';
import { batchFailure } from '../src/router-worker/external-call-state.mjs';
import { at } from './support/external-synthetic.mjs';
import { setup, fellBack, ok } from './support/codex-harness.mjs';

const header = (size, fill) => { const bytes = Buffer.alloc(size); fill(bytes); return bytes; };
const elf = (type, machine, magic = 0x7f) => header(64, b => { b[0] = magic; b.write('ELF', 1); b[4] = 2; b[5] = 1; b.writeUInt16LE(type, 16); b.writeUInt16LE(machine, 18); });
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

test('with the production check, the script launcher is refused before even its version probe', async t => {
  const s = setup(t, [ok]);
  fellBack(assert, await s.first({ identify: undefined }), 'executable');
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
  const identify = () => { checks += 1; if (checks === 1) appendFileSync(s.pin.path, '// changed after the first check\n'); return true; };
  fellBack(assert, await s.first({ identify }), 'executable');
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
  const result = await s.second({ identify: () => true, pin: { ...s.pin, sha256: `sha256:${'1'.repeat(64)}` } });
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
    assert.ok(env.HOME.startsWith(s.paths.root) && env.TMPDIR.startsWith(s.paths.root), 'HOME and TMPDIR inside the review folder');
    for (const value of Object.values(PLANTED)) assert.ok(!JSON.stringify(env).includes(value));
  }
});

test('channel api-key: the key from the kit\'s own environment reaches the reviewer only, and no record', async t => {
  const key = at('sk-', 'synthetic-', 'k'.repeat(24));
  plant(t, { CODEX_API_KEY: key });
  const s = setup(t, [ok], { credential: 'api-key' });
  const result = await s.first();
  assert.equal(result.outcome, 'answered');
  assert.equal(s.callsOf()[0].env.CODEX_API_KEY, key);
  assert.equal(s.probesOf()[0].env.CODEX_API_KEY, undefined);
  assert.ok(!s.recorded().includes(key) && !JSON.stringify(result).includes(key));
});

test('a missing credential is an authentication failure, never a login and never a throw', async t => {
  plant(t, { CODEX_API_KEY: '' });
  delete process.env.CODEX_API_KEY;
  const keyless = setup(t, [ok], { credential: 'api-key' });
  fellBack(assert, await keyless.first(), 'authentication');
  const loggedOut = setup(t, [ok], { credential: 'home-login' });
  rmSync(join(loggedOut.home, 'auth.json'));
  fellBack(assert, await loggedOut.first(), 'authentication');
  assert.deepEqual(batchFailure(loggedOut.ids.instance, 'run-1'), { failure: 'authentication', reviewer: 'security', attempt: 1 });
  assert.deepEqual([...keyless.callsOf(), ...loggedOut.callsOf()], []);
});

test('channel home-login checks the login by its presence only: an unreadable login still launches', async t => {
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
