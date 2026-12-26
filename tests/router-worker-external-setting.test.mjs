// ADR 0012, decisions 15 and 16: the external-reviewer setting, its freeze at before, the three commands that write it and
// the validator's check. Synthetic teams only: ids, paths and texts are invented.
import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, readFileSync, existsSync, rmSync, mkdirSync, mkdtempSync, realpathSync, symlinkSync, chmodSync, lstatSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { DEFAULT_SETTING, RELEASED, SETTING_FILE, TIMEOUT_SECONDS, PROMPT_BYTES, readSetting, effectiveSetting, frozenSetting, routedSetting, platformProblem, PROFILED_PLATFORMS, installSetting, settingLine } from '../src/router-worker/external-setting.mjs';
import { BATCH_FILE } from '../src/router-worker/batch-files.mjs';
import { readStatus } from '../src/router-worker/batch-status.mjs';
import { digest } from '../src/loop/contracts.mjs';
import { ticket, live, batchOf } from './fixtures/router-worker/review.mjs';
import { fixture, staffEarlier, CLI } from './fixtures/router-worker/standing-team.mjs';

const BOOTSTRAP = fileURLToPath(new URL('../scripts/bootstrap-team.sh', import.meta.url));
const PIN = fileURLToPath(new URL('../scripts/pin-kit.sh', import.meta.url));
const VALIDATOR = fileURLToPath(new URL('../scripts/validate-team.sh', import.meta.url));
const NOT_RELEASED = 'external reviewer on, not released in this kit: all reviews internal';
const FILE = /profiles\/external-reviewer\.json/;

const temp = t => { const dir = realpathSync(mkdtempSync(join(tmpdir(), 'rw-ext-setting-'))); t.after(() => rmSync(dir, { recursive: true, force: true })); return dir; };
const put = (root, text) => { mkdirSync(join(root, 'profiles'), { recursive: true }); writeFileSync(join(root, SETTING_FILE), text); };
// A live team from before bootstrap wrote the setting file.
const unset = t => { const f = live(t); rmSync(join(f.root, SETTING_FILE)); return f; };
const settingOf = root => JSON.parse(readFileSync(join(root, SETTING_FILE), 'utf8'));
const { maxPromptBytes: _, ...withoutBytes } = DEFAULT_SETTING;

test('a missing file gives the defaults: on for the three kit reviewers, with bounded numbers', t => {
  assert.deepEqual(readSetting(temp(t)), { setting: DEFAULT_SETTING });
  assert.deepEqual([DEFAULT_SETTING.schemaVersion, DEFAULT_SETTING.enabled, DEFAULT_SETTING.roles], [1, true, ['security', 'architect', 'code']]);
  assert.ok(DEFAULT_SETTING.timeoutSeconds >= TIMEOUT_SECONDS.min && DEFAULT_SETTING.timeoutSeconds <= TIMEOUT_SECONDS.max);
  assert.equal(DEFAULT_SETTING.maxPromptBytes, 600000);
  assert.ok(DEFAULT_SETTING.maxPromptBytes >= PROMPT_BYTES.min && DEFAULT_SETTING.maxPromptBytes <= PROMPT_BYTES.max);
});

test('a file with the five keys, kit reviewers and numbers inside the bounds is the setting', t => {
  const root = temp(t), setting = { schemaVersion: 1, enabled: false, roles: ['architect'], timeoutSeconds: TIMEOUT_SECONDS.min, maxPromptBytes: PROMPT_BYTES.max };
  put(root, JSON.stringify(setting));
  assert.deepEqual(readSetting(root), { setting });
});

const REFUSED = [
  ['unknown key', JSON.stringify({ ...DEFAULT_SETTING, provider: 'other' }), /unknown key provider/],
  ['missing key', JSON.stringify(withoutBytes), /missing key maxPromptBytes/],
  ['wrong schemaVersion', JSON.stringify({ ...DEFAULT_SETTING, schemaVersion: 2 }), /schemaVersion must be 1/],
  ['enabled not a boolean', JSON.stringify({ ...DEFAULT_SETTING, enabled: 'yes' }), /enabled must be true or false/],
  ['roles not a list', JSON.stringify({ ...DEFAULT_SETTING, roles: 'security' }), /roles must be a list/],
  ['timeout not a number', JSON.stringify({ ...DEFAULT_SETTING, timeoutSeconds: '900' }), /timeoutSeconds must be a whole number/],
  ['bytes not whole', JSON.stringify({ ...DEFAULT_SETTING, maxPromptBytes: 400000.5 }), /maxPromptBytes must be a whole number/],
  ['unknown role', JSON.stringify({ ...DEFAULT_SETTING, roles: ['security', 'auditor'] }), /auditor is not a reviewer of the kit \(security, architect, code\)/],
  ['duplicate role', JSON.stringify({ ...DEFAULT_SETTING, roles: ['security', 'security'] }), /security is listed twice/],
  ['timeout below the bounds', JSON.stringify({ ...DEFAULT_SETTING, timeoutSeconds: TIMEOUT_SECONDS.min - 1 }), new RegExp(`timeoutSeconds must be from ${TIMEOUT_SECONDS.min} to ${TIMEOUT_SECONDS.max}`)],
  ['timeout above the bounds', JSON.stringify({ ...DEFAULT_SETTING, timeoutSeconds: TIMEOUT_SECONDS.max + 1 }), /timeoutSeconds must be from/],
  ['bytes below the bounds', JSON.stringify({ ...DEFAULT_SETTING, maxPromptBytes: PROMPT_BYTES.min - 1 }), new RegExp(`maxPromptBytes must be from ${PROMPT_BYTES.min} to ${PROMPT_BYTES.max}`)],
  ['bytes above the bounds', JSON.stringify({ ...DEFAULT_SETTING, maxPromptBytes: PROMPT_BYTES.max + 1 }), /maxPromptBytes must be from/],
  ['not JSON', '{"schemaVersion": 1,', /is not JSON/],
  ['not an object', JSON.stringify([DEFAULT_SETTING]), /must hold one JSON object/],
];
for (const [name, text, reason] of REFUSED) {
  test(`readSetting refuses a file with ${name}, naming the file`, t => {
    const root = temp(t); put(root, text);
    const read = readSetting(root);
    assert.equal(read.setting, undefined);
    assert.match(read.refusal, /^profiles\/external-reviewer\.json /); assert.match(read.refusal, reason);
  });
}

test('readSetting refuses a folder in place of the file, and a profiles path it cannot look into', t => {
  const root = temp(t); mkdirSync(join(root, SETTING_FILE), { recursive: true });
  assert.match(readSetting(root).refusal, /^profiles\/external-reviewer\.json is not a regular file/);
  const fifo = temp(t); mkdirSync(join(fifo, 'profiles')); execFileSync('mkfifo', [join(fifo, SETTING_FILE)]);
  assert.match(readSetting(fifo).refusal, /^profiles\/external-reviewer\.json is not a regular file/);
  const other = temp(t); writeFileSync(join(other, 'profiles'), 'x');
  assert.match(readSetting(other).refusal, /^profiles\/external-reviewer\.json cannot be read \(ENOTDIR\)/);
});

// A link in place of the file: to a valid file outside the team, or dangling. Neither is read through, neither means the defaults.
const LINKS = [
  ['a link to a valid file outside the team', (root, t) => { const outside = join(temp(t), 'setting.json'); writeFileSync(outside, JSON.stringify(DEFAULT_SETTING)); return outside; }],
  ['a dangling link', root => join(root, 'gone.json')],
];
const putLink = (root, target) => { mkdirSync(join(root, 'profiles'), { recursive: true }); symlinkSync(target, join(root, SETTING_FILE)); };
const NOT_PLAIN = /^profiles\/external-reviewer\.json is not a regular file/;
for (const [name, target] of LINKS) {
  test(`readSetting refuses ${name} in place of the file`, t => {
    const root = temp(t); putLink(root, target(root, t));
    const read = readSetting(root);
    assert.equal(read.setting, undefined); assert.match(read.refusal, NOT_PLAIN);
  });
}

test('install writes nothing through a dangling link and reports the refusal', t => {
  const root = temp(t), gone = join(root, 'gone.json'); putLink(root, gone);
  assert.match(installSetting(root), /^WARN - profiles\/external-reviewer\.json is not a regular file/);
  assert.match(installSetting(root, true), /^WARN - /);
  assert.equal(existsSync(gone), false); assert.ok(lstatSync(join(root, SETTING_FILE)).isSymbolicLink());
});

const INSTALL = fileURLToPath(new URL('../scripts/install-external-setting.mjs', import.meta.url));
const SPOILED = [
  ['a read-only profiles folder', root => { mkdirSync(join(root, 'profiles')); chmodSync(join(root, 'profiles'), 0o555); return () => chmodSync(join(root, 'profiles'), 0o755); }],
  ['profiles as a file', root => { writeFileSync(join(root, 'profiles'), 'x'); }],
  ['a dangling link', root => { putLink(root, join(root, 'gone.json')); }],
];
for (const [name, spoil] of SPOILED) {
  test(`the install script warns with one line and exits 0 on ${name}`, t => {
    const root = temp(t), undo = spoil(root);
    const ran = spawnSync(process.execPath, [INSTALL, root], { encoding: 'utf8' });
    undo?.();
    assert.equal(ran.status, 0, ran.stdout + ran.stderr);
    assert.equal(ran.stderr, '');
    assert.match(ran.stdout, /^WARN - profiles\/external-reviewer\.json [^\n]+\n$/);
  });
}

test('decision 16: this kit is released, so the default setting frozen on macOS is effective and routes, and the profile can still turn it off', () => {
  assert.equal(RELEASED, true);
  const mac = frozenSetting(DEFAULT_SETTING, 'darwin');
  assert.deepEqual(effectiveSetting(mac.setting), { ...DEFAULT_SETTING, released: true, profiled: true });
  assert.deepEqual(routedSetting(mac), mac.setting);
  assert.deepEqual(effectiveSetting(frozenSetting({ ...DEFAULT_SETTING, enabled: false }, 'darwin').setting), { ...DEFAULT_SETTING, enabled: false, released: true, profiled: true });
  assert.equal(routedSetting(frozenSetting(DEFAULT_SETTING, 'linux')), null, 'a platform with no reviewer profile routes nothing');
});

test('the frozen record keeps what the profile said: on differs from off, only on is effective, and a record frozen unreleased is off', () => {
  const on = frozenSetting(DEFAULT_SETTING, 'darwin'), off = frozenSetting({ ...DEFAULT_SETTING, enabled: false }, 'darwin');
  assert.deepEqual(on.setting, { ...DEFAULT_SETTING, released: true, profiled: true });
  assert.deepEqual(off.setting, { ...DEFAULT_SETTING, enabled: false, released: true, profiled: true });
  assert.notDeepEqual(on, off); assert.notEqual(on.digest, off.digest);
  assert.deepEqual([effectiveSetting(on.setting).enabled, effectiveSetting(off.setting).enabled], [true, false]);
  assert.equal(effectiveSetting({ ...on.setting, released: false }).enabled, false, 'a kit with the flag off derives off from the same record shape');
});

test('a platform with no reviewer profile makes the effective setting off whatever the release flag says, and the line says why', () => {
  assert.deepEqual(PROFILED_PLATFORMS, ['darwin']);
  const linux = frozenSetting(DEFAULT_SETTING, 'linux');
  assert.equal(linux.setting.profiled, false);
  const releasedThere = { ...linux.setting, released: true };
  assert.equal(effectiveSetting(releasedThere).enabled, false);
  assert.equal(routedSetting({ setting: releasedThere, digest: digest(releasedThere) }), null);
  const mac = { ...frozenSetting(DEFAULT_SETTING, 'darwin').setting, released: true };
  assert.equal(routedSetting({ setting: mac, digest: digest(mac) }), mac);
  assert.equal(settingLine(DEFAULT_SETTING, true, false), 'external reviewer on, no reviewer permission profile for this platform (only macOS has one): all reviews internal');
  assert.equal(settingLine(DEFAULT_SETTING, false, false), 'external reviewer on, not released in this kit, and no reviewer permission profile for this platform (only macOS has one): all reviews internal');
  assert.match(settingLine({ ...DEFAULT_SETTING, enabled: false }, true, false), /^external reviewer off/);
});

test('the setting line says on but not released, on and released with how to turn it off, or off', () => {
  assert.equal(settingLine(DEFAULT_SETTING, false, true), NOT_RELEASED);
  const released = settingLine(DEFAULT_SETTING, RELEASED, true);
  assert.match(released, /product snapshot may go to the external reviewer's service/); assert.match(released, /set enabled to false in profiles\/external-reviewer\.json/);
  for (const released of [false, true]) assert.match(settingLine({ ...DEFAULT_SETTING, enabled: false }, released, true), /^external reviewer off/);
});

const frozenOf = (setting, profiled = false) => { const frozen = { ...setting, released: true, profiled }; return { setting: frozen, digest: digest(frozen) }; };
const opened = f => JSON.parse(readFileSync(join(f.root, BATCH_FILE), 'utf8'));

for (const [platform, profiled] of [['darwin', true], ['linux', false]]) {
  test(`before on ${platform} opens with no setting file and freezes the defaults released, ${profiled ? 'on' : 'off for want of a reviewer profile'}`, async t => {
    const f = unset(t);
    assert.equal(existsSync(join(f.root, SETTING_FILE)), false);
    const open = await f.before(batchOf(ticket('T-01', ['src/a.js'])), { testOnlyPlatform: platform });
    assert.equal(open.errors, undefined, JSON.stringify(open.errors));
    assert.deepEqual(opened(f).externalReviewer, frozenOf(DEFAULT_SETTING, profiled));
    assert.equal(opened(f).externalReviewer.setting.enabled, true, 'the profile said on');
    assert.equal(effectiveSetting(opened(f).externalReviewer.setting).enabled, profiled);
  });
}

test('before freezes the profile as it reads at the lock, with its digest', async t => {
  const f = live(t), setting = { ...DEFAULT_SETTING, roles: ['architect'], timeoutSeconds: TIMEOUT_SECONDS.max };
  put(f.root, JSON.stringify(setting));
  const open = await f.before(batchOf(ticket('T-01', ['src/a.js'])));
  assert.equal(open.errors, undefined, JSON.stringify(open.errors));
  assert.deepEqual(opened(f).externalReviewer, frozenOf(setting));
  assert.deepEqual(open.externalReviewer, frozenOf(setting));
});

test('before refuses an invalid setting file with a named code, says what to fix, and opens nothing', async t => {
  const f = live(t);
  put(f.root, JSON.stringify({ ...DEFAULT_SETTING, roles: ['auditor'] }));
  const result = await f.before(batchOf(ticket('T-01', ['src/a.js'])));
  const refused = result.errors?.find(error => error.code === 'EXTERNAL_SETTING_REFUSED');
  assert.ok(refused, JSON.stringify(result));
  assert.match(refused.reason, FILE); assert.match(refused.reason, /auditor is not a reviewer of the kit/);
  assert.equal(existsSync(join(f.root, BATCH_FILE)), false);
});

for (const [name, target] of LINKS) {
  test(`before refuses ${name} in place of the setting file with EXTERNAL_SETTING_REFUSED and opens nothing`, async t => {
    const f = unset(t); putLink(f.root, target(f.root, t));
    const result = await f.before(batchOf(ticket('T-01', ['src/a.js'])));
    const refused = result.errors?.find(error => error.code === 'EXTERNAL_SETTING_REFUSED');
    assert.ok(refused, JSON.stringify(result)); assert.match(refused.reason, /is not a regular file/);
    assert.equal(existsSync(join(f.root, BATCH_FILE)), false);
  });
}

test('a batch record without the frozen setting, as an older batch wrote it, is still read by the status command', async t => {
  const f = live(t);
  const open = await f.before(batchOf(ticket('T-01', ['src/a.js'])));
  assert.equal(open.errors, undefined, JSON.stringify(open.errors));
  const current = readStatus(f.root);
  assert.equal(current.problem, undefined, current.problem);
  const { digest: _sealed, externalReviewer: _frozen, ...body } = opened(f);
  writeFileSync(join(f.root, BATCH_FILE), JSON.stringify({ ...body, digest: digest(body) }, null, 2) + '\n');
  assert.deepEqual(readStatus(f.root), current);
});

// A two-root instance on a small synthetic kit that is a Git checkout, bootstrapped by the kit's own script.
const KIT = {
  'charter.template.md': '# {{PROJECT_NAME}} charter\n', 'profiles/project.template.md': 'name: fixed\n', 'profiles/stack.template.md': '# Stack\n',
  'agents/roster.template.md': '# Roster\n', 'agents/_shared/verify-discipline.template.md': '# Verify\n', 'CLAUDE.instance.template.md': 'start {{PROJECT_NAME | localized at bootstrap}}\n',
  '.claude/workflows/run-n-rounds.js': '// engine\n', 'profiles/review.template.json': '{}\n', 'agents/pm.local.template.md': '# PM rules\n',
  'agents/lifecycle.template.md': '# Lifecycle\n', 'agents/lessons.template.md': '# Lessons\n', 'memory/pm.template.md': '# PM Memory\n',
  'pm-decisions.template.md': '# PM Decisions\n', 'agents/pm.md': '# PM\n',
};
const gitIn = (dir, ...args) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], { encoding: 'utf8' });
function instance(t) {
  const dir = temp(t), upstream = join(dir, 'upstream'), root = join(dir, 'instance');
  for (const [path, text] of Object.entries(KIT)) { mkdirSync(dirname(join(upstream, path)), { recursive: true }); writeFileSync(join(upstream, path), text); }
  gitIn(upstream, 'init', '-q'); gitIn(upstream, 'add', '-A'); gitIn(upstream, 'commit', '-q', '-m', 'kit');
  mkdirSync(root); execFileSync('git', ['clone', '-q', upstream, join(root, 'kit')]);
  return { root, boot: bootstrap(root, '--mode', 'router-worker') };
}
const run = (script, ...args) => { const ran = spawnSync('bash', [script, ...args], { encoding: 'utf8' }); return { status: ran.status, out: ran.stdout + ran.stderr }; };
const bootstrap = (root, ...flags) => run(BOOTSTRAP, ...flags, root);
const pin = (root, ...flags) => run(PIN, ...flags, root);
const CUSTOM = '{"schemaVersion":1,"enabled":false,"roles":["security"],"timeoutSeconds":600,"maxPromptBytes":200000}';

test('bootstrap --mode router-worker writes the defaults when the file is missing, leaves one there byte for byte, and prints the line', t => {
  const { root, boot } = instance(t);
  assert.equal(boot.status, 0, boot.out);
  assert.ok(boot.out.includes(`DONE - profiles/external-reviewer.json: written with the defaults; ${settingLine(DEFAULT_SETTING)}`), boot.out);
  assert.deepEqual(settingOf(root), DEFAULT_SETTING);
  rmSync(join(root, SETTING_FILE));
  const dry = bootstrap(root, '--mode', 'router-worker', '--dry-run');
  assert.match(dry.out, /PLAN - profiles\/external-reviewer\.json: would write the defaults/); assert.equal(existsSync(join(root, SETTING_FILE)), false, 'a dry run writes nothing');
  put(root, CUSTOM);
  const again = bootstrap(root, '--mode', 'router-worker');
  assert.equal(again.status, 0, again.out);
  assert.match(again.out, /SKIP - profiles\/external-reviewer\.json: already present \(never overwritten\); external reviewer off/);
  assert.equal(readFileSync(join(root, SETTING_FILE), 'utf8'), CUSTOM);
});

// An instance with the team of an earlier kit, as that kit left it.
const earlier = t => { const { root } = instance(t); staffEarlier(root); return root; };

test('a bootstrap run on an earlier team writes no setting file', t => {
  const root = earlier(t), again = bootstrap(root);
  assert.equal(again.status, 0, again.out);
  assert.equal(existsSync(join(root, SETTING_FILE)), false);
});

test('pin-kit writes the defaults when the file is missing, leaves one there byte for byte, and prints the line; an earlier team gets none', t => {
  const { root } = instance(t);
  rmSync(join(root, SETTING_FILE));
  let r = pin(root, '--dry-run');
  assert.match(r.out, /PLAN - profiles\/external-reviewer\.json: would write the defaults/); assert.equal(existsSync(join(root, SETTING_FILE)), false, 'a dry run writes nothing');
  r = pin(root);
  assert.equal(r.status, 0, r.out);
  assert.ok(r.out.includes(`DONE - profiles/external-reviewer.json: written with the defaults; ${settingLine(DEFAULT_SETTING)}`), r.out);
  assert.deepEqual(settingOf(root), DEFAULT_SETTING);
  put(root, CUSTOM);
  r = pin(root);
  assert.equal(r.status, 0, r.out); assert.match(r.out, /SKIP - profiles\/external-reviewer\.json: already present \(never overwritten\); external reviewer off/);
  assert.equal(readFileSync(join(root, SETTING_FILE), 'utf8'), CUSTOM);
  const team = earlier(t);
  r = pin(team);
  assert.equal(r.status, 0, r.out); assert.match(r.out, /SKIP - profiles\/external-reviewer\.json: this is an earlier team, not a Router\/Worker one; its owner switches it with team-mode\.mjs switch rw REQUEST\.json, or switch rw alone when holiday\/router-worker holds a packed team/);
  assert.equal(existsSync(join(team, SETTING_FILE)), false);
  assert.match(r.out, /SKIP - team hooks: the team is not a live Router\/Worker team/);
  assert.equal(JSON.parse(readFileSync(join(team, '.claude/settings.json'), 'utf8')).hooks, undefined, 'an earlier team gets no team hooks');
});

// Runs argv under a pseudo-terminal and types the code the command asks for.
const atTerminal = argv => spawnSync('python3', ['-c', `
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
`, ...argv], { encoding: 'utf8' });
const installAtTerminal = f => {
  const file = join(f.base, 'request.json');
  writeFileSync(file, JSON.stringify({ spec: f.spec }));
  return atTerminal([process.execPath, CLI, 'install', file, '--instance', f.root, '--product-root', f.product]);
};

test('the install into Router/Worker mode writes the defaults when the file is missing and prints the line', t => {
  const f = fixture(t, { blank: true });
  rmSync(join(f.root, SETTING_FILE), { force: true });
  const pty = installAtTerminal(f);
  assert.equal(pty.status, 0, pty.stdout);
  assert.ok(pty.stdout.includes(`DONE - profiles/external-reviewer.json: written with the defaults; ${settingLine(DEFAULT_SETTING)}`), pty.stdout);
  assert.deepEqual(settingOf(f.root), DEFAULT_SETTING);
});

test('the install into Router/Worker mode leaves an existing setting file byte for byte and prints its line', t => {
  const f = fixture(t, { blank: true });
  put(f.root, CUSTOM);
  const pty = installAtTerminal(f);
  assert.equal(pty.status, 0, pty.stdout);
  assert.match(pty.stdout, /SKIP - profiles\/external-reviewer\.json: already present \(never overwritten\); external reviewer off/);
  assert.equal(readFileSync(join(f.root, SETTING_FILE), 'utf8'), CUSTOM);
});

test('the validator passes a missing and a valid setting file, and fails an invalid one with its reason', t => {
  const f = unset(t), validate = () => run(VALIDATOR, '--mode', 'deployment', f.root);
  let r = validate();
  assert.match(r.out, /PASS - external-reviewer: profiles\/external-reviewer\.json is missing: the defaults apply/);
  put(f.root, JSON.stringify(DEFAULT_SETTING));
  r = validate();
  assert.match(r.out, /PASS - external-reviewer: profiles\/external-reviewer\.json is valid/);
  put(f.root, JSON.stringify({ ...DEFAULT_SETTING, timeoutSeconds: 0 }));
  r = validate();
  assert.notEqual(r.status, 0);
  assert.match(r.out, /FAIL - external-reviewer: profiles\/external-reviewer\.json timeoutSeconds must be from/);
});

for (const [name, target] of LINKS) {
  test(`the validator fails ${name} in place of the setting file`, t => {
    const f = unset(t); putLink(f.root, target(f.root, t));
    const r = run(VALIDATOR, '--mode', 'deployment', f.root);
    assert.notEqual(r.status, 0);
    assert.match(r.out, /FAIL - external-reviewer: profiles\/external-reviewer\.json is not a regular file/);
  });
}

test('a launch also needs the running platform to have a reviewer profile, while a record frozen elsewhere is still read for accounting', () => {
  const on = { ...DEFAULT_SETTING, released: true, profiled: true }, record = { setting: on, digest: digest(on) };
  assert.equal(platformProblem('darwin'), null);
  assert.match(platformProblem('linux'), /^linux has no reviewer permission profile/);
  assert.equal(typeof platformProblem(), process.platform === 'darwin' ? 'object' : 'string', 'the running platform by default');
  assert.deepEqual(routedSetting(record), on, 'settlement and the dashboard read the record as before, on any platform');
});
