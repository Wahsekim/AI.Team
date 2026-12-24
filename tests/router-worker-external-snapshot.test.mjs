// ADR 0012 decision 19: the read-only product snapshot that is the only project content the external reviewer can read,
// and decision 20's check of every snapshot file before launch.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs, { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, realpathSync, symlinkSync, lstatSync, readlinkSync, statSync, readdirSync, accessSync, existsSync, constants } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { makeSnapshot, readSnapshot, removeSnapshot, eligible, whyOutside } from '../src/router-worker/external-snapshot.mjs';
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
function snap(t, root, team, { scanner = null } = {}) {
  const parent = realpathSync(mkdtempSync(join(tmpdir(), 'rw-ext-snap-'))), dir = join(parent, 'review');
  t.after(() => { removeSnapshot(dir); rmSync(parent, { recursive: true, force: true }); });
  return makeSnapshot({ productRoot: root, teamRoot: team, dir, scanner });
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

const reasons = s => s.leftOut.map(entry => [entry.path, entry.reason]);
function scannerOf(t, body) { const dir = temp(t, 'rw-ext-scan-'), script = join(dir, 'scan.mjs'); writeFileSync(script, body); return { command: [process.execPath, script], timeoutMs: 5000 }; }
const FLAG_ME = "import { readFileSync } from 'node:fs';\nprocess.exit(readFileSync(process.argv[2], 'utf8').includes('FLAG-ME') ? 1 : 0);\n";

test('a file the built-in check or the team scanner flags is left out of the snapshot and named as flagged, by path only', t => {
  const root = product(t, { 'src/a.js': 'a\n', 'src/b.js': 'FLAG-ME\n', 'lib/only.txt': 'FLAG-ME\n' }), team = temp(t, 'rw-ext-team-');
  writeFileSync(join(root, 'src/new.js'), `x\n${SYNTHETIC['access-token#github']}\n`);
  symlinkSync('../src/b.js', join(root, 'src/to-b.js'));
  const s = snap(t, root, team, { scanner: scannerOf(t, FLAG_ME) });
  assert.deepEqual(s.files.map(entry => entry.path), ['src/a.js']);
  assert.deepEqual(listed(s.dir), ['src/a.js']);
  assert.equal(existsSync(join(s.dir, 'lib')), false, 'no folder is left for a file left out');
  assert.deepEqual(reasons(s), [['lib/only.txt', 'flagged'], ['src/b.js', 'flagged'], ['src/new.js', 'flagged']]);
  assert.deepEqual(s.scanErrors, []);
  assert.equal(JSON.stringify(s).includes(SYNTHETIC['access-token#github']), false);
  assert.deepEqual(reasons(snap(t, root, team)), [['src/new.js', 'flagged']], 'with no scanner only the built-in check flags');
});

test('a team scanner that fails on a file leaves it out and records the error, without the file', t => {
  const root = product(t, { 'src/a.js': 'a\n' });
  const s = snap(t, root, temp(t, 'rw-ext-team-'), { scanner: { command: [join(temp(t, 'rw-ext-scan-'), 'missing')], timeoutMs: 1000 } });
  assert.deepEqual([s.files.length, s.scanErrors.map(entry => entry.path)], [0, ['src/a.js']]);
  assert.match(s.scanErrors[0].detail, /could not run/);
});

test('.codex and .agents/skills at the product root are left out and named as discovery; the same names deeper, and .agents/ beside skills, stay', t => {
  const root = product(t, { 'src/a.js': 'a\n', '.codex/config.toml': 'model = "x"\n', '.codex/prompts/p.md': 'p\n', '.agents/skills/s/SKILL.md': 's\n',
    '.agents/notes.md': 'n\n', 'sub/.codex/x.md': 'x\n', 'sub/.agents/skills/y.md': 'y\n' });
  const s = snap(t, root, temp(t, 'rw-ext-team-'));
  assert.deepEqual(s.files.map(entry => entry.path), ['.agents/notes.md', 'src/a.js', 'sub/.agents/skills/y.md', 'sub/.codex/x.md']);
  assert.deepEqual(reasons(s), [['.agents/skills/s/SKILL.md', 'discovery'], ['.codex/config.toml', 'discovery'], ['.codex/prompts/p.md', 'discovery']]);
});

test('a link named .codex, or .agents/skills in another case, is left out as discovery', t => {
  const root = product(t, { 'src/a.js': 'a\n', '.Agents/Skills/x.md': 's\n' });
  symlinkSync('src/a.js', join(root, '.codex'));
  const s = snap(t, root, temp(t, 'rw-ext-team-'));
  assert.deepEqual(s.files.map(entry => entry.path), ['src/a.js']);
  assert.deepEqual(reasons(s), [['.Agents/Skills/x.md', 'discovery'], ['.codex', 'discovery']]);
});

test('a path left out is never eligible as evidence: deleted afterwards, spelled in another case, or read back with the manifest\'s list', t => {
  const root = product(t, { 'src/a.js': 'a\n', 'src/flag.js': 'FLAG-ME\n', '.codex/c.toml': 'c\n' }), team = temp(t, 'rw-ext-team-');
  const s = snap(t, root, team, { scanner: scannerOf(t, FLAG_ME) });
  rmSync(join(root, 'src/flag.js')); rmSync(join(root, '.codex'), { recursive: true });
  assert.deepEqual(['src/flag.js', 'SRC/Flag.js', '.codex/c.toml', '.CODEX/new.toml', '.agents/skills/gone.md', 'src/a.js'].map(path => eligible(s, path)), [false, false, false, false, false, true]);
  const back = readSnapshot({ dir: s.dir, productRoot: root, teamRoot: team, leftOut: s.leftOut });
  assert.deepEqual([back.digest, eligible(back, 'src/flag.js')], [s.digest, false]);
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

test('a path not written in its one canonical relative form is never eligible as evidence, also once the file is gone', t => {
  const root = product(t, { 'src/a.js': 'a\n', 'src/notes.txt': `${SYNTHETIC['credential-assignment#env']}\n`, '.codex/config.toml': 'model = "x"\n' });
  const s = snap(t, root, temp(t, 'rw-ext-team-'));
  rmSync(join(root, 'src/notes.txt')); rmSync(join(root, '.codex'), { recursive: true });
  const aliases = ['./src/notes.txt', 'src//notes.txt', 'src/./notes.txt', 'src/notes.txt/', 'lib/../src/notes.txt', './.codex/config.toml', '.codex//config.toml', './src/a.js', 'src/gone/../never.js'];
  assert.deepEqual(aliases.map(path => eligible(s, path)), aliases.map(() => false));
  assert.deepEqual([eligible(s, 'src/a.js'), eligible(s, 'src/never.js')], [true, true]);
});

test('names are compared as one file system compares them: composed and decomposed Unicode, any case, the Kelvin sign', t => {
  const kelvin = '.agents/sKills/x.md', composed = 'café.txt', decomposed = 'café.txt';
  const root = product(t, { 'src/a.js': 'a\n', [kelvin]: 's\n', [composed]: `${SYNTHETIC['credential-assignment#env']}\n` }), team = temp(t, 'rw-ext-team-');
  const s = snap(t, root, team);
  assert.deepEqual(s.files.map(entry => entry.path), ['src/a.js']);
  assert.deepEqual(reasons(s), [[kelvin, 'discovery'], [composed, 'flagged']]);
  rmSync(join(root, composed));
  const back = readSnapshot({ dir: s.dir, productRoot: root, teamRoot: team, leftOut: s.leftOut });
  assert.deepEqual([composed, decomposed, decomposed.toUpperCase()].map(path => [eligible(s, path), eligible(back, path)]), [[false, false], [false, false], [false, false]]);
});

test('a clean snapshot entry whose name only differs in case from a path left out is not eligible', t => {
  const root = product(t, { 'notes.txt': `${SYNTHETIC['credential-assignment#env']}\n` }), team = temp(t, 'rw-ext-team-');
  const made = snap(t, root, team), parent = temp(t, 'rw-ext-snap-'), dir = join(parent, 'review');
  mkdirSync(dir); writeFileSync(join(dir, 'Notes.txt'), 'clean\n');
  const s = readSnapshot({ dir, productRoot: root, teamRoot: team, leftOut: made.leftOut });
  assert.deepEqual(s.files.map(entry => entry.path), ['Notes.txt']);
  assert.deepEqual([eligible(s, 'Notes.txt'), eligible(s, 'NOTES.TXT')], [false, false]);
});

const readBack = (s, root, team) => readSnapshot({ dir: s.dir, productRoot: root, teamRoot: team, ...JSON.parse(JSON.stringify({ leftOut: s.leftOut, unheld: s.unheld })) });

test('the reason a path is outside the snapshot names its cause, and a snapshot read back gives the same reason', t => {
  const outside = temp(t, 'rw-ext-out-'), folder = temp(t, 'rw-ext-out-'), secret = SYNTHETIC['credential-assignment#env'];
  writeFileSync(join(outside, 'far.txt'), 'x\n'); writeFileSync(join(folder, 'in.txt'), 'x\n');
  const root = product(t, { 'src/a.js': 'a\n', 'src/scan.js': 'FLAG-ME\n', 'test/fixture.js': `one\ntwo\n${secret}\n`, 'test/many.js': `${secret}\n`.repeat(9), '.env': 'x\n',
    '.codex/c.toml': 'c\n', 'team/notes.md': 'n\n', 'linked/in.txt': 'x\n', 'src/deleted.js': 'd\n', 'out/built.js': 'b\n' }, { ignore: 'out/\n' });
  rmSync(join(root, 'linked'), { recursive: true }); symlinkSync(folder, join(root, 'linked'));
  rmSync(join(root, 'src/deleted.js')); symlinkSync(join(outside, 'far.txt'), join(root, 'src/far.txt'));
  const team = join(root, 'team'), s = snap(t, root, team, { scanner: scannerOf(t, FLAG_ME) }), back = readBack(s, root, team);
  writeFileSync(join(root, 'src/deleted.js'), 'again\n'); writeFileSync(join(root, 'src/later.js'), 'l\n'); writeFileSync(join(root, 'src/bad\nname.js'), 'b\n');
  const causes = { './src/a.js': /canonical/, '.env': /name looks like a secret/, '.git/config': /\.git/, 'src/bad\nname.js': /control character/, 'team/notes.md': /team folder/, '.codex/c.toml': /configuration folder/,
    'test/fixture.js': /flagged it: credential-assignment \(line 3\)/, 'test/many.js': /credential-assignment \(lines 1, 2, 3, 4, 5 and 4 more\)/, 'src/scan.js': /team's scanner flagged it/, 'TEST/Fixture.js': /another case or Unicode form.*line 3/,
    'linked/in.txt': /could not be read/, 'src/far.txt': /link whose target/, 'src/deleted.js': /not in the product when the snapshot was made/, 'src/later.js': /file listing/, 'out/built.js': /file listing/ };
  for (const [path, said] of Object.entries(causes)) {
    assert.match(whyOutside(s, path) ?? 'none', said, path);
    assert.equal(whyOutside(back, path), whyOutside(s, path), `${path}, read back`);
    assert.equal(eligible(s, path), false, path);
  }
  for (const path of ['src/a.js', 'src/never.js']) assert.deepEqual([whyOutside(s, path), whyOutside(back, path), eligible(s, path)], [null, null, true], path);
});

test('a file the team scanner failed on, and a folder Git lists as one entry, each name that cause, also read back', t => {
  const team = temp(t, 'rw-ext-team-'), root = product(t, { 'src/a.js': 'a\n' }), nested = join(root, 'nested');
  execFileSync('git', ['init', '-q', nested]);
  execFileSync('git', ['-C', nested, '-c', at('user.email=kit', '@', 'example.com'), '-c', 'user.name=Kit', 'commit', '-q', '--allow-empty', '-m', 'x']);
  execFileSync('git', ['-C', root, '-c', 'advice.addEmbeddedRepo=false', 'add', 'nested']);
  const s = snap(t, root, team, { scanner: { command: [join(temp(t, 'rw-ext-scan-'), 'missing')], timeoutMs: 1000 } }), back = readBack(s, root, team);
  for (const [path, said] of [['src/a.js', /scanner could not check it/], ['nested', /not a regular file/]]) {
    assert.match(whyOutside(s, path), said); assert.equal(whyOutside(back, path), whyOutside(s, path));
  }
});

test('a snapshot read back from a record that holds no causes says so instead of naming one', t => {
  const team = temp(t, 'rw-ext-team-'), root = product(t, { 'src/a.js': 'a\n' }), s = snap(t, root, team);
  writeFileSync(join(root, 'src/later.js'), 'l\n');
  assert.match(whyOutside(readSnapshot({ dir: s.dir, productRoot: root, teamRoot: team, leftOut: s.leftOut, unheld: null }), 'src/later.js'), /holds no record of why/);
});
