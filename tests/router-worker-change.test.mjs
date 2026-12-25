// The diff form of the search (write-boundary.md, "The search"): what the open batch changed since the commit it opened at,
// with the search's exclusions on both sides of a path, capped, and in one form the write-boundary hook approves.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, realpathSync, renameSync, symlinkSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawnSync, execFileSync } from 'node:child_process';
import { changeLines, fitHunk, parseDiffArgs } from '../src/router-worker/change.mjs';
import { decideCall } from '../src/router-worker/write-boundary.mjs';
import { isSearch } from '../src/router-worker/search.mjs';

const SEARCH = fileURLToPath(new URL('../scripts/rw-search.mjs', import.meta.url));
// Secret-looking names are built from parts, so that no command line carries one.
const ENV = ['.e', 'nv'].join(''), PEM = ['keys/site', 'pem'].join('.');

function repo(t, files, { ignore = '' } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'rw-change-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', ['-C', root, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], { encoding: 'utf8' });
  git('init', '-q');
  if (ignore) writeFileSync(join(root, '.gitignore'), ignore);
  put(root, files);
  git('add', '-A');
  git('commit', '-q', '-m', 'base');
  return { root, git, base: git('rev-parse', 'HEAD').trim() };
}
function put(root, files) { for (const [path, body] of Object.entries(files)) { mkdirSync(dirname(join(root, path)), { recursive: true }); writeFileSync(join(root, path), body); } }
const diffOf = (r, words = []) => changeLines({ root: r.root, base: r.base, ...parseDiffArgs(words) });
const run = (cwd, ...args) => { const ran = spawnSync(process.execPath, [SEARCH, 'diff', ...args], { cwd, encoding: 'utf8' }); return { exit: ran.status, out: ran.stdout, lines: ran.stdout.split('\n').filter(Boolean) }; };

test('a deleted test, a weakened assertion and a staged deletion show; an untracked file is listed as added without hunks; an ignored one is not', t => {
  const r = repo(t, { 'tests/sum.test.js': 'import { sum } from "../src/sum.js";\n\nassert.equal(sum(1, 2), 3);\nassert.equal(sum(2, 2), 4);\n',
    'tests/old.test.js': 'test("old", () => {});\n', 'tests/staged.test.js': 'test("staged", () => {});\n', 'src/sum.js': 'export const sum = (a, b) => a + b;\n' }, { ignore: 'local-notes.txt\n' });
  put(r.root, { 'tests/sum.test.js': 'import { sum } from "../src/sum.js";\n\nassert.ok(sum(1, 2));\nassert.equal(sum(2, 2), 4);\n', 'src/new.js': 'export const fresh = 1;\n', 'local-notes.txt': 'private\n' });
  rmSync(join(r.root, 'tests/old.test.js'));
  r.git('rm', '-q', 'tests/staged.test.js');
  const lines = diffOf(r);
  assert.match(lines[0], new RegExp(`whole batch so far.*${r.base.slice(0, 12)}.*staged and unstaged.*every eligible path`));
  assert.deepEqual(lines.slice(1, 5), ['added src/new.js (untracked: read it with Read)', 'deleted tests/old.test.js', 'deleted tests/staged.test.js', 'modified tests/sum.test.js']);
  for (const line of ['diff tests/old.test.js', '-test("old", () => {});', 'diff tests/staged.test.js', '-assert.equal(sum(1, 2), 3);', '+assert.ok(sum(1, 2));', '@@ -1,4 +1,4 @@'])
    assert.ok(lines.includes(line), `${line}\n${lines.join('\n')}`);
  assert.ok(!lines.some(line => /fresh = 1|local-notes|private/.test(line)), lines.join('\n'));
  assert.deepEqual(diffOf(r, ['tests/sum*']).slice(1, 2), ['modified tests/sum.test.js'], 'a glob narrows the paths');
  assert.deepEqual(diffOf(r, ['docs']).slice(1), ['No path changed in this scope.']);
});

test('a path the batch found already changed when it opened is named as that and gets no hunks: it is not the batch\'s change', t => {
  const r = repo(t, { 'old.test.js': 'assert.equal(x, 1);\n', 'src/a.js': 'export const a = 1;\n' });
  put(r.root, { 'old.test.js': 'assert.ok(x);\n', 'src/a.js': 'export const a = 2;\n' });
  const lines = changeLines({ root: r.root, base: r.base, preexisting: ['old.test.js'] });
  assert.ok(lines.includes('modified old.test.js (changed before the batch opened: no hunks)'), lines.join('\n'));
  assert.ok(!lines.includes('diff old.test.js') && !lines.some(line => line.includes('assert.ok(x)')), lines.join('\n'));
  assert.ok(lines.includes('diff src/a.js') && lines.includes('+export const a = 2;'));
});

test('a secret-looking path changed, deleted, or renamed to an ordinary name shows neither its name nor its content; the left-out count does', t => {
  const r = repo(t, { [ENV]: 'TOKEN=alpha-secret\n', [PEM]: 'beta-secret\n', 'conf/id_rsa': 'gamma-secret\n', 'src/a.js': 'a\n' });
  put(r.root, { [ENV]: 'TOKEN=delta-secret\n', 'src/a.js': 'b\n' });
  rmSync(join(r.root, PEM));
  renameSync(join(r.root, 'conf/id_rsa'), join(r.root, 'conf/plain.txt'));
  r.git('add', '-A');
  const text = diffOf(r).join('\n');
  for (const hidden of [ENV, 'site.', 'id_rsa', 'alpha-secret', 'beta-secret', 'gamma-secret', 'delta-secret']) assert.ok(!text.includes(hidden), `${hidden}\n${text}`);
  assert.match(text, /^3 paths left out: .*neither name nor content is shown$/m);
  assert.match(text, /^added conf\/plain\.txt \(same content as a path left out: no hunks\)$/m);
  assert.match(text, /^modified src\/a\.js$/m);
  assert.deepEqual(diffOf(r, ['conf/plain.txt']).slice(1), ['added conf/plain.txt (same content as a path left out: no hunks)'], 'asked for alone, it shows no more');
  assert.deepEqual(diffOf(r, [PEM]).slice(1), ['1 paths left out: a secret-looking name, an ignored file or a link to one; neither name nor content is shown'], 'only left-out paths changed: nothing says no path changed');
});

test('a file that replaces a folder shows its own hunks and nothing of what lay under the folder', t => {
  const r = repo(t, { [`config/${ENV}`]: 'TOKEN=alpha-secret\n', 'config/a.txt': 'beta-kept\n', 'src/a.js': 'a\n' });
  rmSync(join(r.root, 'config'), { recursive: true });
  put(r.root, { config: 'now a file\n' });
  r.git('add', '-A');
  for (const lines of [diffOf(r), diffOf(r, ['config'])]) {
    const text = lines.join('\n');
    assert.ok(lines.includes('added config') && lines.includes('+now a file'), text);
    assert.ok(!text.includes(ENV) && !text.includes('alpha-secret'), text);
    const own = lines.indexOf('diff config');
    assert.deepEqual(lines.slice(own + 1, own + 3), ['@@ -0,0 +1 @@', '+now a file'], 'the hunks under the name of the file are its own');
    assert.deepEqual(lines.filter(line => line.includes('beta-kept')), ['-beta-kept'], 'an ordinary file that lay under the folder shows once, under its own name');
    assert.equal(lines[lines.indexOf('-beta-kept') - 2], 'diff config/a.txt', text);
  }
});

test('a staged copy of a left-out file that an index flag keeps Git from comparing with its file shows no hunks', t => {
  const r = repo(t, { 'conf/id_rsa': 'gamma-secret\n', 'src/a.js': 'a\n' });
  put(r.root, { 'conf/plain.txt': 'gamma-secret\n', 'conf/other.txt': 'gamma-secret\n' });
  r.git('add', '-A');
  r.git('update-index', '--assume-unchanged', 'conf/plain.txt');
  r.git('update-index', '--skip-worktree', 'conf/other.txt');
  rmSync(join(r.root, 'conf/plain.txt'));
  put(r.root, { 'conf/other.txt': 'harmless\n' });
  for (const lines of [diffOf(r), diffOf(r, ['conf/plain.txt']), diffOf(r, ['conf/other.txt'])]) assert.ok(!lines.join('\n').includes('gamma-secret'), lines.join('\n'));
  assert.deepEqual(diffOf(r).slice(1, 3), ['added conf/other.txt (index flag: its file is not compared, no hunks)', 'added conf/plain.txt (index flag: its file is not compared, no hunks)']);
});

test('an edit an index flag hides from Git is said to be missing: the diff is incomplete for that path', t => {
  const r = repo(t, { 'tests/a.test.js': 'assert.equal(x, 1);\n', 'tests/b.test.js': 'assert.equal(y, 1);\n', 'src/a.js': 'a\n' });
  r.git('update-index', '--assume-unchanged', 'tests/a.test.js');
  r.git('update-index', '--skip-worktree', 'tests/b.test.js');
  put(r.root, { 'tests/a.test.js': 'assert.ok(x);\n', 'tests/b.test.js': 'assert.ok(y);\n' });
  const said = '2 tracked paths carry an index flag (assume-unchanged or skip-worktree) that hides an edit from this comparison; the diff is incomplete for them: tests/a.test.js, tests/b.test.js';
  assert.deepEqual(diffOf(r).slice(1), ['No path changed.', said]);
  assert.deepEqual(diffOf(r, ['src']).slice(1), ['No path changed in this scope.'], 'a flagged path outside the scope is not counted');
});

test('a link to a secret-looking file is left out on either side; a link to an ordinary file is named without hunks', t => {
  const r = repo(t, { [ENV]: 'x\n', 'src/a.js': 'a\n' });
  symlinkSync(ENV, join(r.root, 'config.txt'));
  symlinkSync('src/a.js', join(r.root, 'a-link.js'));
  const lines = diffOf(r);
  assert.deepEqual(lines.slice(1), ['added a-link.js (untracked: read it with Read)', '1 paths left out: a secret-looking name, an ignored file or a link to one; neither name nor content is shown']);
  r.git('add', '-A'); r.git('commit', '-q', '-m', 'links');
  const later = { ...r, base: r.git('rev-parse', 'HEAD').trim() };
  rmSync(join(r.root, 'config.txt')); rmSync(join(r.root, 'a-link.js')); symlinkSync('src/b.js', join(r.root, 'a-link.js')); put(r.root, { 'src/b.js': 'b\n' }); r.git('add', '-A');
  assert.deepEqual(diffOf(later).slice(1, 3), ['modified a-link.js (link: no hunks)', 'added src/b.js']);
  assert.match(diffOf(later).join('\n'), /^1 paths left out/m, 'the deleted link named a secret-looking file');
});

test('more hunk lines or paths than the cap end with a line that says how many were not shown; a long line is cut; a binary file is marked', t => {
  const r = repo(t, { 'big.txt': Array.from({ length: 450 }, (_, i) => `line ${i}`).join('\n') + '\n', 'wide.txt': 'short\n', 'blob.bin': Buffer.from('a\0b') });
  put(r.root, { 'big.txt': Array.from({ length: 450 }, (_, i) => `changed ${i}`).join('\n') + '\n', 'wide.txt': `short\n${'w'.repeat(400)}\n`, 'blob.bin': Buffer.from('a\0c') });
  const lines = diffOf(r);
  assert.ok(lines.includes('modified blob.bin (binary: no hunks)'), lines.slice(0, 5).join('\n'));
  assert.match(lines.at(-1), /^\d+ more lines not shown: narrow the paths$/);
  const shown = lines.indexOf('diff big.txt'), more = Number(lines.at(-1).split(' ')[0]);
  assert.equal(lines.length - 1 - shown, 400);
  assert.equal(400 + more, 1 + 1 + 900 + 1 + 1 + 2, 'every line of both patches is shown or counted');
  const wide = diffOf(r, ['wide.txt']);
  assert.ok(wide.every(line => line.length <= 300));
  assert.ok(wide.includes(`+${'w'.repeat(293)} [cut]`), 'a cut line ends in the mark of the cut');
  assert.match(wide.at(-1), /^1 lines cut at 300 characters and marked \[cut\]: read the file for the whole line\. A replaced line .* is cut around what changed/);
  const long = `${'d'.repeat(180)}/${'n'.repeat(180)}.txt`, scopes = [`${'s'.repeat(197)}/**`, `${'t'.repeat(197)}/**`, `${'d'.repeat(180)}/**`];
  put(r.root, { [long]: 'z\n' }); r.git('add', '-A');
  const named = changeLines({ root: r.root, base: r.base, preexisting: [long], ...parseDiffArgs(scopes) });
  assert.ok(named.every(line => line.length <= 300), 'the header and the inventory keep to the width too');
  assert.match(named[0], /scope: 3 paths or globs\.$/);
  assert.match(named[1], /^added d+\/n+ \[cut\] \(changed before the batch opened: no hunks\)$/, 'a cut path keeps its mark');
  rmSync(join(r.root, 'd'.repeat(180)), { recursive: true }); r.git('add', '-A');
  put(r.root, Object.fromEntries(Array.from({ length: 510 }, (_, i) => [`f/${String(i).padStart(3, '0')}.txt`, 'z\n'])));
  const paths = diffOf(r, ['f/*']);
  assert.equal(paths.length, 1 + 500 + 1);
  assert.equal(paths.at(-1), '10 more paths not shown: narrow the paths');
});

test('the script takes no revision and no option: a usage error exits 2; outside an open batch it says the diff is unavailable and exits 0', t => {
  const r = repo(t, { 'a.txt': 'a\n' });
  for (const args of [['--cached'], ['HEAD~1'], ['-x'], ['../x'], ['/etc'], ['main@{1}'], ['HEAD^']]) assert.equal(run(r.root, ...args).exit, 2, JSON.stringify(args));
  const none = run(r.root);
  assert.deepEqual([none.exit, none.lines.length], [0, 1]);
  assert.match(none.out, /^The diff is unavailable: no batch is open for this product\. A clause that needs the change stays unproven\.$/m);
});

// A table row of 45 cells of 20 characters each; `changed` maps a cell's number to its text.
const row = (changed = {}) => `|${Array.from({ length: 45 }, (_, i) => (changed[i] ?? ` cell ${i} is kept`).padEnd(19)).join('|')}`;
const cutPair = (before, after) => fitHunk(['@@ -1 +1 @@', `-${before}`, `+${after}`]).slice(1);
const LONE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;
const WIDTH = 300, NOT_SHOWN = / \[cut: (\d+) characters not shown\]$/;

test('a long table row with one cell changed near its end shows that cell in both lines, its row, and the text around it', () => {
  const [removed, added] = cutPair(row({ 41: ' limit 250' }), row({ 41: ' limit 975' }));
  for (const [line, mark, cell] of [[removed, '-', '| limit 250 '], [added, '+', '| limit 975 ']]) {
    assert.ok(line.startsWith(`${mark}| cell 0 is kept`), line);
    assert.ok(line.includes(cell) && line.includes('cell 40 is kept') && line.includes('cell 42 is kept'), line);
    assert.ok(line.includes(' [cut] ') && line.length <= WIDTH, line);
  }
  assert.equal(removed.replace('250', '975').slice(1), added.slice(1), 'both lines are cut at the same place');
});

test('two cells changed far apart both show, with the unchanged text between them cut', () => {
  const [removed, added] = cutPair(row({ 12: ' north', 40: ' one' }), row({ 12: ' southern', 40: ' twenty' }));
  for (const [line, cells] of [[removed, ['| north ', '| one ']], [added, ['| southern ', '| twenty ']]]) {
    assert.ok(cells.every(cell => line.includes(cell)), line);
    assert.ok(line.length <= WIDTH && !line.includes('cell 26 is kept') && !NOT_SHOWN.test(line), line);
  }
});

test('a change near the head of a long line shows, and the shared rest is cut', () => {
  const [removed, added] = cutPair(row({ 3: ' red' }), row({ 3: ' blue' }));
  assert.ok(removed.startsWith('-| cell 0 is kept') && removed.includes('| red ') && removed.endsWith(' [cut]'), removed);
  assert.ok(added.includes('| blue ') && added.endsWith(' [cut]') && added.length <= WIDTH, added);
});

test('changed text wider than the room shows its start and says how many characters of the line are not shown', () => {
  const lines = cutPair('a'.repeat(900), 'b'.repeat(700));
  for (const [line, length] of [[lines[0], 900], [lines[1], 700]]) {
    const shown = line.slice(1).replace(NOT_SHOWN, '');
    assert.match(shown, /^(a+|b+)$/);
    assert.equal(Number(NOT_SHOWN.exec(line)[1]), length - shown.length);
    assert.ok(line.length <= WIDTH && shown.length > 200, line);
  }
  const [removed, added] = cutPair(`${'k'.repeat(400)} old ${'z'.repeat(400)}`, `${'k'.repeat(400)} ${'n'.repeat(500)} ${'z'.repeat(400)}`);
  assert.ok(removed.includes(' old z') && !NOT_SHOWN.test(removed), removed);
  assert.ok(added.includes('k nnn') && added.length <= WIDTH, added);
  const seen = added.slice(1).replace(NOT_SHOWN, '').replace(' [cut] ', '');
  assert.equal(Number(NOT_SHOWN.exec(added)[1]), 400 + 1 + 500 + 1 + 400 - seen.length);
});

test('unequal runs are not paired and are cut at the head; each run pairs its own lines in order', () => {
  const removed = [1, 2, 3].map(n => `-${row({ 41: ` old ${n}` })}`), added = [1, 2].map(n => `+${row({ 41: ` new ${n}` })}`);
  assert.deepEqual(fitHunk([...removed, ...added]), [...removed, ...added].map(line => `${line.slice(0, 294)} [cut]`));
  const context = ` ${row()}`, seen = fitHunk([...removed.slice(0, 2), ...added, context, removed[2], '\\ No newline at end of file', added[0]]);
  for (const [at, cell] of [[0, '| old 1 '], [1, '| old 2 '], [2, '| new 1 '], [3, '| new 2 '], [5, '| old 3 '], [7, '| new 1 ']]) assert.ok(seen[at].includes(cell), seen[at]);
  assert.equal(seen[4], `${context.slice(0, 294)} [cut]`);
  assert.equal(seen[6], '\\ No newline at end of file');
});

test('a line that fits is printed whole, also when the line it pairs with is cut', () => {
  const fits = ['@@ -1 +1 @@', `-${'x'.repeat(298)}a`, `+${'x'.repeat(298)}b`];
  assert.deepEqual(fitHunk(fits), fits);
  const [removed, added] = cutPair('short', `short${' and more'.repeat(90)}`);
  assert.equal(removed, '-short');
  assert.ok(added.startsWith('+short and more') && NOT_SHOWN.test(added), added);
});

test('a cut never splits a character: no lone surrogate, no combining mark without its letter', () => {
  for (let shift = 0; shift < 4; shift += 1) for (const [unit, before, after] of [['\u{1f600}', '\u{1f601}', '\u{1f602}'], ['e\u0301', 'e\u0300', 'e\u0302']]) {
    const long = change => `${'x'.repeat(shift)}${unit.repeat(250)}${change}${unit.repeat(250)}`;
    for (const [lines, changes] of [[cutPair(long(before), long(after)), [before, after]], [cutPair(long(before.repeat(300)), long(after.repeat(300))), [before, after]]])
      lines.forEach((line, n) => {
        assert.ok(line.includes(changes[n]) && line.length <= WIDTH, line);
        assert.doesNotMatch(line, LONE);
        assert.doesNotMatch(line, /(^[-+]|\] )\p{M}|e(?!\p{M}| \[|t: |rs)/u);
      });
  }
});

for (const [name, character] of [['an emoji', '\u{1f600}'], ['a letter with a combining accent', 'e\u0301']])
  test(`a line cut at its head leaves out ${name} the cut falls in`, () => {
    const [seen] = fitHunk([`-${'a'.repeat(292)}${character}${'p'.repeat(60)}`]);
    assert.doesNotMatch(seen, LONE);
    assert.equal(seen, `-${'a'.repeat(292)} [cut]`);
  });

test('a cut line keeps its sign when no whole character of it fits', () => {
  assert.deepEqual(fitHunk([`+${'\u0301'.repeat(400)}`]), ['+ [cut]']);
});

test('a cut path of the inventory ends on a whole character', t => {
  const r = repo(t, { 'a.txt': 'a\n' }), folder = 'd'.repeat(180), name = 'n'.repeat(106);
  put(r.root, { [`${folder}/${name}\u{1f600}${'p'.repeat(60)}`]: 'z\n' });
  r.git('add', '-A');
  const lines = diffOf(r);
  assert.doesNotMatch(lines[1], LONE);
  assert.equal(lines[1], `added ${folder}/${name} [cut]`);
});

test('shared text no longer than the mark of a cut is printed, so that the changed text beside it fits', () => {
  const [removed, added] = cutPair(`${'k'.repeat(400)}${'a'.repeat(248)}end`, `${'k'.repeat(400)}${'b'.repeat(248)}end`);
  assert.equal(removed, `-${'k'.repeat(40)} [cut] ${'a'.repeat(248)}end`);
  assert.equal(added, `+${'k'.repeat(40)} [cut] ${'b'.repeat(248)}end`);
});

test('the count of characters not shown counts whole characters, as a reader does', () => {
  for (const [before, after] of [['\u{1f600}', '\u{1f601}'], ['e\u0300', 'e\u0302']])
    for (const line of cutPair(before.repeat(300), after.repeat(300))) {
      assert.equal(Number(NOT_SHOWN.exec(line)[1]), 167, line);
      assert.equal(line.slice(1).replace(NOT_SHOWN, '').length, 133 * 2);
    }
});

test('the lines of a run pair in order: each shows its own changed cell and not the one another line changes', () => {
  const cells = [10, 25, 40], side = (mark, word) => cells.map(n => `${mark}${row({ [n]: ` ${word} ${n}` })}`);
  const seen = fitHunk([...side('-', 'old'), ...side('+', 'new')]);
  seen.forEach((line, at) => {
    const own = cells[at % 3];
    assert.ok(line.includes(`| ${at < 3 ? 'old' : 'new'} ${own} `), line);
    for (const other of cells.filter(n => n !== own)) assert.ok(!line.includes(`cell ${other} is kept`), line);
  });
});

test('a limit prints the first lines as they print without one, also when it falls inside a run', () => {
  const side = (mark, word, count) => Array.from({ length: count }, (_, n) => `${mark}${row({ [20 + n]: ` ${word}` })}`);
  for (const added of [4, 5]) {
    const lines = ['@@ -1,4 +1,4 @@', ...side('-', 'old', 4), '\\ No newline at end of file', ...side('+', 'new', added)], all = fitHunk(lines);
    for (let limit = 0; limit <= lines.length; limit += 1) assert.deepEqual(fitHunk(lines, limit), all.slice(0, limit), `${added} added, limit ${limit}`);
  }
});

const COUNT = 150_000, manyReplaced = t => {
  const r = repo(t, { 'b.txt': 'a\n'.repeat(COUNT) });
  put(r.root, { 'b.txt': 'b\n'.repeat(COUNT) });
  return r;
};

test('150,000 replaced lines print 400 hunk lines and count the rest', t => {
  const r = manyReplaced(t), started = performance.now(), lines = diffOf(r), took = performance.now() - started, from = lines.indexOf('diff b.txt');
  t.diagnostic(`${Math.round(took)} ms`);
  assert.deepEqual(lines.slice(from, from + 3), ['diff b.txt', `@@ -1,${COUNT} +1,${COUNT} @@`, '-a']);
  assert.equal(lines.length - 1 - from, 400);
  assert.equal(lines.at(-1), `${2 + 2 * COUNT - 400} more lines not shown: narrow the paths`);
  assert.ok(took < 20_000, `${took} ms`);
});

test('a replaced run wholly after the cap prints nothing and is counted', t => {
  const r = manyReplaced(t);
  put(r.root, { 'a.txt': 'z\n'.repeat(450) });
  r.git('add', '-A');
  const lines = diffOf(r);
  assert.equal(lines.length - 1 - lines.indexOf('diff a.txt'), 400);
  assert.ok(!lines.includes('diff b.txt') && !lines.includes('-a'));
  assert.equal(lines.at(-1), `${2 + 450 + 2 + 2 * COUNT - 400} more lines not shown: narrow the paths`);
});

test('a replaced run the cap falls into is still cut around what changed, and its hidden lines are not counted as cut', t => {
  const table = word => Array.from({ length: 300 }, (_, n) => `${row({ 0: ` ${n}`, 41: ` ${word} ${n}` })}\n`).join('');
  const r = repo(t, { 'table.md': table('old') });
  put(r.root, { 'table.md': table('new') });
  const lines = diffOf(r), from = lines.indexOf('diff table.md');
  assert.ok(lines[from + 2].includes('| old 0 ') && lines[from + 302].includes('| new 0 ') && lines[from + 399].includes('| new 97 '), lines[from + 399]);
  assert.equal(lines[from + 400], '202 more lines not shown: narrow the paths');
  assert.match(lines[from + 401], /^398 lines cut at 300 characters/);
});

const ROOT = '/p', SCRIPT = '/kit/scripts/rw-search.mjs', RUN = `cd "${ROOT}" && node "${SCRIPT}"`;
const batch = { schemaVersion: 1, state: 'batch', productRoot: ROOT, wrappers: { 'w-check': { duty: 'check', writePaths: [], commands: ['npm test'] } } };
const asked = command => decideCall({ input: { tool_name: 'Bash', agent_type: 'w-check', cwd: '/t', tool_input: { command } }, boundary: batch, searchScript: SCRIPT }).decision;

test('the hook approves diff in the words of files only; nothing else becomes allowed, and a diff is a search, never evidence', () => {
  for (const command of [`${RUN} diff`, `${RUN} diff 'tests/**' 'src/*.js'`, `${RUN} diff src`]) {
    assert.equal(asked(command), 'approve', command);
    assert.equal(isSearch({ command, exitCode: 0 }), true, command);
  }
  for (const command of [`${RUN} diff --cached`, `${RUN} diff HEAD~1`, `${RUN} diff; rm -rf x`, `${RUN} diff && rm x`, `${RUN} diff | sh`, `${RUN} diff "$(id)"`, `${RUN} diffs`, `${RUN} diff =ls`])
    assert.equal(asked(command), 'deny', command);
  assert.ok(decideCall({ input: { tool_name: 'Bash', agent_type: 'w-check', cwd: '/t', tool_input: { command: 'git diff' } }, boundary: batch, searchScript: SCRIPT }).reason.includes(`${RUN} diff ['<path or glob>' ...]`));
});

test('through a real batch: the base is the commit the batch opened at, both tickets\' changes show; a changed record and a moved HEAD make it unavailable', async t => {
  const { live, ticket, batchOf } = await import('./fixtures/router-worker/review.mjs'), { git } = await import('./fixtures/router-worker/standing-team.mjs');
  const f = live(t);
  put(f.product, { 'tests/app.test.js': 'assert.equal(x, 1);\n', 'docs/table.md': `# Limits\n\n${row({ 41: ' limit 250' })}\n${row()}\n` });
  git(f.product, 'add', '-A'); git(f.product, 'commit', '-q', '-m', 'tests');
  const head = git(f.product, 'rev-parse', 'HEAD').trim();
  const open = await f.before(batchOf(ticket('T-1', ['src/app.js']), ticket('T-2', ['tests/app.test.js'])));
  assert.equal(open.errors, undefined, JSON.stringify(open.errors));
  put(f.product, { 'src/app.js': 'export const x = 2;\n', 'docs/table.md': `# Limits\n\n${row({ 41: ' limit 975' })}\n${row()}\n` });
  rmSync(join(f.product, 'tests/app.test.js'));
  const seen = run(f.product);
  assert.equal(seen.exit, 0);
  assert.match(seen.lines[0], new RegExp(`whole batch so far \\(all its tickets: a change is not attributed to a ticket\\), from ${head.slice(0, 12)}`));
  assert.deepEqual(seen.lines.slice(1, 4), ['modified docs/table.md', 'modified src/app.js', 'deleted tests/app.test.js']);
  assert.ok(seen.lines.includes('-assert.equal(x, 1);') && seen.lines.includes('+export const x = 2;'), seen.out);
  assert.ok(seen.lines.some(line => line.startsWith('-') && line.includes('| limit 250 ')) && seen.lines.some(line => line.startsWith('+') && line.includes('| limit 975 ')), seen.out);
  assert.match(seen.lines.at(-1), /^3 lines cut at 300 characters/, 'the removed, the added and the context row');
  assert.ok(seen.lines.every(line => line.length <= WIDTH), seen.out);
  const record = join(f.root, 'rw-batch.json'), sealed = readFileSync(record, 'utf8');
  writeFileSync(record, sealed.replace('"stage": "batch-open"', '"stage": "batch-opened"'));
  assert.match(run(f.product).out, /^The diff is unavailable: the record of the open batch cannot be verified\./);
  writeFileSync(record, sealed);
  git(f.product, 'commit', '-q', '--allow-empty', '-m', 'moved');
  const moved = run(f.product);
  assert.deepEqual([moved.exit, moved.lines], [0, ['The diff is unavailable: HEAD is no longer the commit the batch opened at. A clause that needs the change stays unproven.']]);
});
