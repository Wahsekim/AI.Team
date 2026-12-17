// ADR 0012 decision 19: the read-only product snapshot that is the only project content the external reviewer can read,
// and decision 20's check of every snapshot file before launch.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs, { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, realpathSync, symlinkSync, lstatSync, readlinkSync, statSync, readdirSync, accessSync, existsSync, constants } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { makeSnapshot, removeSnapshot, checkSnapshot, eligible } from '../src/router-worker/external-snapshot.mjs';
import { SYNTHETIC } from './support/external-synthetic.mjs';

function temp(t, name) { const dir = realpathSync(mkdtempSync(join(tmpdir(), name))); t.after(() => rmSync(dir, { recursive: true, force: true })); return dir; }
function product(t, files, { ignore = '', commit = true } = {}) {
  const root = temp(t, 'rw-ext-prod-'), git = (...args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' });
  git('init', '-q'); git('config', 'user.email', at('kit', '@', 'example.com')); git('config', 'user.name', 'Kit Test');
  if (ignore) writeFileSync(join(root, '.gitignore'), ignore);
  for (const [path, body] of Object.entries(files)) { mkdirSync(dirname(join(root, path)), { recursive: true }); writeFileSync(join(root, path), body); }
  if (commit) { git('add', '-A'); git('commit', '-qm', 'start'); }
  return root;
}
const at = (...parts) => parts.join('');
function snap(t, root, team) {
  const parent = realpathSync(mkdtempSync(join(tmpdir(), 'rw-ext-snap-'))), dir = join(parent, 'review');
  t.after(() => { removeSnapshot(dir); rmSync(parent, { recursive: true, force: true }); });
  return makeSnapshot({ productRoot: root, teamRoot: team, dir });
}
const listed = dir => { const out = []; const walk = rel => { for (const name of readdirSync(join(dir, rel))) { const path = rel ? `${rel}/${name}` : name; lstatSync(join(dir, path)).isDirectory() ? walk(path) : out.push(path); } }; walk(''); return out.sort(); };

test('the snapshot holds what Git shows, uncommitted work included, without secret-looking names, ignored files, .git or the team root inside the product', t => {
  const root = product(t, { 'src/a.js': 'a\n', '.env': 'MARK=one\n', '.env.local': 'MARK=two\n', '.env.example': 'NAME=\n', 'certs/KEY.PEM': 'x\n',
    'id_rsa.pub': 'x\n', '.npmrc': 'x\n', 'config/.netrc': 'x\n', 'store.p12': 'x\n', 'team/charter.md': 'team file\n', 'build/out.js': 'built\n' }, { ignore: 'build/\n' });
  writeFileSync(join(root, 'src/new.js'), 'uncommitted\n');
  writeFileSync(join(root, 'src/a.js'), 'a changed\n');
  const s = snap(t, root, join(root, 'team'));
  assert.deepEqual(s.files.map(entry => entry.path), ['.env.example', '.gitignore', 'src/a.js', 'src/new.js']);
  assert.deepEqual(listed(s.dir), ['.env.example', '.gitignore', 'src/a.js', 'src/new.js']);
  assert.equal(readFileSync(join(s.dir, 'src/a.js'), 'utf8'), 'a changed\n');
  assert.match(s.digest, /^sha256:[0-9a-f]{64}$/);
  assert.equal(s.files.every(entry => /^sha256:/.test(entry.digest)), true);
});

test('a path holding a control character is left out', t => {
  const root = product(t, { 'src/a.js': 'a\n', 'src/bad\nname.js': 'b\n' });
  assert.deepEqual(snap(t, root, temp(t, 'rw-ext-team-')).files.map(entry => entry.path), ['src/a.js']);
});

test('a link is kept, inside the snapshot, only when its target is in the set; one to a secret file, outside the product or to a folder is left out', t => {
  const outside = temp(t, 'rw-ext-out-');
  writeFileSync(join(outside, 'sentinel.txt'), 'outside marker\n');
  const root = product(t, { 'src/a.js': 'a\n', '.env': 'MARK=one\n', 'docs/x.md': 'x\n' });
  symlinkSync('../src/a.js', join(root, 'docs/to-a.js'));
  symlinkSync('../.env', join(root, 'docs/to-env'));
  symlinkSync(join(outside, 'sentinel.txt'), join(root, 'docs/to-outside'));
  symlinkSync('../src', join(root, 'docs/to-src'));
  const s = snap(t, root, temp(t, 'rw-ext-team-'));
  assert.deepEqual(s.files.map(entry => entry.path), ['docs/to-a.js', 'docs/x.md', 'src/a.js']);
  assert.equal(s.files.find(entry => entry.path === 'docs/to-a.js').link, 'src/a.js');
  assert.equal(readlinkSync(join(s.dir, 'docs/to-a.js')), '../src/a.js');
  assert.equal(realpathSync(join(s.dir, 'docs/to-a.js')), realpathSync(join(s.dir, 'src/a.js')));
});

test('the snapshot is read-only and its digest follows paths and contents', t => {
  const root = product(t, { 'src/a.js': 'a\n', 'src/b.js': 'b\n' }), team = temp(t, 'rw-ext-team-');
  const first = snap(t, root, team), again = snap(t, root, team);
  assert.equal(first.digest, again.digest);
  assert.throws(() => accessSync(join(first.dir, 'src/a.js'), constants.W_OK));
  assert.equal(statSync(join(first.dir, 'src')).mode & 0o222, 0);
  writeFileSync(join(root, 'src/b.js'), 'b changed\n');
  assert.notEqual(snap(t, root, team).digest, first.digest);
});

test('the snapshot is made only in an empty directory', t => {
  const root = product(t, { 'src/a.js': 'a\n' }), dir = temp(t, 'rw-ext-busy-');
  writeFileSync(join(dir, 'left.txt'), 'x');
  assert.throws(() => makeSnapshot({ productRoot: root, teamRoot: temp(t, 'rw-ext-team-'), dir }), /empty/);
});

test('a path is eligible as evidence when the snapshot holds it, or when it is gone from the product and its name is not excluded', t => {
  const root = product(t, { 'src/a.js': 'a\n', 'src/gone.js': 'g\n', '.env': 'x\n', 'team/notes.md': 'n\n' });
  rmSync(join(root, 'src/gone.js')); rmSync(join(root, '.env'));
  const s = snap(t, root, join(root, 'team'));
  assert.deepEqual(['src/a.js', 'src/gone.js', '.env', 'team/notes.md', 'team/gone.md', 'src/never.js'].map(path => eligible(s, path)), [true, true, false, false, false, true]);
  writeFileSync(join(root, 'ignored.log'), 'x'); writeFileSync(join(root, '.gitignore'), '*.log\n');
  assert.equal(eligible(s, 'ignored.log'), false);
});

test('every snapshot file is checked: a built-in finding in uncommitted work or a team scanner finding flags it, by path and line, without the value', t => {
  const root = product(t, { 'src/a.js': 'a\n' }), team = temp(t, 'rw-ext-team-');
  assert.deepEqual(checkSnapshot(snap(t, root, team), {}).clean, true);
  writeFileSync(join(root, 'src/new.js'), `x\n${SYNTHETIC['access-token#github']}\n`);
  const found = checkSnapshot(snap(t, root, team), {});
  assert.deepEqual([found.clean, found.findings], [false, [{ path: 'src/new.js', kind: 'access-token', line: 2 }]]);
  assert.equal(JSON.stringify(found).includes(SYNTHETIC['access-token#github']), false);
  rmSync(join(root, 'src/new.js'));
  const dir = temp(t, 'rw-ext-scan-'), script = join(dir, 'scan.mjs');
  writeFileSync(script, "import { readFileSync } from 'node:fs';\nprocess.exit(readFileSync(process.argv[2], 'utf8').includes('FLAG-ME') ? 1 : 0);\n");
  writeFileSync(join(root, 'src/b.js'), 'FLAG-ME\n');
  const scanned = checkSnapshot(snap(t, root, team), { scanner: { command: [process.execPath, script], timeoutMs: 5000 } });
  assert.deepEqual([scanned.clean, scanned.scanner.filter(entry => entry.result !== 'clean')], [false, [{ path: 'src/b.js', result: 'finding' }]]);
  const broken = checkSnapshot(snap(t, root, team), { scanner: { command: [join(dir, 'missing')], timeoutMs: 1000 } });
  assert.deepEqual([broken.clean, broken.scanner[0].result], [false, 'error']);
});

test('a tracked file reached through a symlinked parent directory is left out of the snapshot', t => {
  const outside = temp(t, 'rw-ext-out-');
  writeFileSync(join(outside, 'b.txt'), 'outside marker\n');
  const root = product(t, { 'src/a.js': 'a\n', 'a/b.txt': 'inside\n' });
  rmSync(join(root, 'a'), { recursive: true });
  symlinkSync(outside, join(root, 'a'));
  const s = snap(t, root, temp(t, 'rw-ext-team-'));
  assert.deepEqual(s.files.map(entry => entry.path), ['src/a.js']);
  assert.deepEqual(listed(s.dir), ['src/a.js']);
});

test('a file replaced by a link to outside the product between the check and the read is left out', t => {
  const outside = temp(t, 'rw-ext-out-');
  writeFileSync(join(outside, 'sentinel.txt'), 'outside marker\n');
  const root = product(t, { 'src/a.js': 'a\n', 'src/b.js': 'b\n' }), target = join(root, 'src/b.js');
  // The race is staged through the fs binding the module imports: the check sees the file, the read finds the link.
  const real = fs.lstatSync;
  let swapped = false;
  fs.lstatSync = (path, ...rest) => {
    const stat = real(path, ...rest);
    if (path === target && !swapped) { swapped = true; rmSync(target); symlinkSync(join(outside, 'sentinel.txt'), target); }
    return stat;
  };
  syncBuiltinESMExports();
  let s;
  try { s = snap(t, root, temp(t, 'rw-ext-team-')); } finally { fs.lstatSync = real; syncBuiltinESMExports(); }
  assert.equal(swapped, true, 'the race was staged');
  assert.deepEqual(s.files.map(entry => entry.path), ['src/a.js']);
  assert.deepEqual(listed(s.dir), ['src/a.js']);
});

const caseInsensitive = (() => { const dir = mkdtempSync(join(tmpdir(), 'rw-ext-case-')); writeFileSync(join(dir, 'Probe'), ''); const found = existsSync(join(dir, 'PROBE')); rmSync(dir, { recursive: true, force: true }); return found; })();
const NOT_INSENSITIVE = caseInsensitive ? false : 'the file system is case-sensitive, so a root spelled in another case names another folder';
const recased = path => join(dirname(path), path.split('/').at(-1).toUpperCase());

test('the team root spelled in another case is still left out of the snapshot', { skip: NOT_INSENSITIVE }, t => {
  const root = product(t, { 'src/a.js': 'a\n', 'team/charter.md': 'team file\n' });
  const s = snap(t, root, join(root, 'TEAM'));
  assert.deepEqual(s.files.map(entry => entry.path), ['src/a.js']);
  assert.equal(eligible(s, 'team/charter.md'), false);
});

test('the product root spelled in another case still leaves the team root out', { skip: NOT_INSENSITIVE }, t => {
  const root = product(t, { 'src/a.js': 'a\n', 'team/charter.md': 'team file\n' });
  const s = snap(t, recased(root), join(root, 'team'));
  assert.deepEqual(s.files.map(entry => entry.path), ['src/a.js']);
  assert.deepEqual([eligible(s, 'team/charter.md'), eligible(s, 'team/gone.md')], [false, false]);
});
