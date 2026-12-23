// A delegate runs only the test files its change reaches. scripts/tests-for-diff.mjs picks them from the
// imports and the paths that the kit's code names.
import test from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { kitFiles, testsForDiff } from '../scripts/tests-for-diff.mjs';

const SCRIPT = fileURLToPath(new URL('../scripts/tests-for-diff.mjs', import.meta.url));
const FILES = new Map(Object.entries({
  'lib/leaf.mjs': 'export const leaf = 1;',
  'lib/middle.mjs': "export { leaf } from './leaf.mjs';",
  'lib/lazy.mjs': "export const load = () => import('./leaf.mjs');",
  'tool/spawned.mjs': "import { leaf } from '../lib/middle.mjs';",
  'tool/outer.sh': 'HERE="$(dirname "$0")"\nbash "$HERE/inner.sh"',
  'tool/inner.sh': 'echo inner',
  'tool/alone.mjs': '',
  'tool/advice.mjs': "export const next = 'then run node kit/tool/spawned.mjs --all';",
  'tool/starter.mjs': 'spawnSync(`${KIT}/tool/inner.sh`);',
  'guide/page.md': 'Run lib/leaf.mjs.',
  'tests/helper.mjs': '',
  'tests/fixtures/sample/deep/data.json': '{}',
  'tests/import.test.mjs': "import { leaf } from '../lib/leaf.mjs';",
  'tests/lazy.test.mjs': "import { load } from '../lib/lazy.mjs';",
  'tests/spawn.test.mjs': "spawnSync(process.execPath, [join(KIT, 'tool/spawned.mjs')]);",
  'tests/shell.test.mjs': 'spawnSync(`${KIT}/tool/outer.sh`);',
  'tests/page.test.mjs': "readFileSync(new URL('../guide/page.md', import.meta.url));",
  'tests/fixture.test.mjs': "import './helper.mjs';\ncpSync(new URL('./fixtures/sample', import.meta.url), dir);",
  'tests/advice.test.mjs': "import { next } from '../tool/advice.mjs';",
  'tests/command.test.mjs': "import '../tool/starter.mjs';\nexecSync('node tool/advice.mjs --all');",
  'tests/comment.test.mjs': '// tool/alone.mjs is described here, and nothing runs it.',
}));
const ALL = [...FILES.keys()].filter(path => path.endsWith('.test.mjs')).sort();
const pick = (...changed) => testsForDiff(FILES, changed);

test('a test is listed when a changed file is reachable from it by imports and named paths', () => {
  assert.deepEqual(pick('lib/leaf.mjs').tests, ['tests/import.test.mjs', 'tests/lazy.test.mjs', 'tests/spawn.test.mjs']);
  assert.deepEqual(pick('tool/spawned.mjs').tests, ['tests/spawn.test.mjs']);
  assert.deepEqual(pick('tool/inner.sh').tests, ['tests/command.test.mjs', 'tests/shell.test.mjs']);
  assert.deepEqual(pick('guide/page.md').tests, ['tests/page.test.mjs']);
  assert.deepEqual(pick('tests/helper.mjs').tests, ['tests/fixture.test.mjs']);
});

test('a test that names a folder reaches the files in it', () => {
  assert.deepEqual(pick('tests/fixtures/sample/deep/data.json').tests, ['tests/fixture.test.mjs']);
});

test('a command quoted in a message of a module is no reach, a command in a test is', () => {
  assert.ok(!pick('tool/spawned.mjs').tests.includes('tests/advice.test.mjs'));
  assert.deepEqual(pick('tool/advice.mjs').tests, ['tests/advice.test.mjs', 'tests/command.test.mjs']);
});

test('a changed test lists itself, and several changes list each test once', () => {
  assert.deepEqual(pick('tests/page.test.mjs').tests, ['tests/page.test.mjs']);
  assert.deepEqual(pick('tool/spawned.mjs', 'lib/middle.mjs', 'tests/import.test.mjs').tests, ['tests/import.test.mjs', 'tests/spawn.test.mjs']);
});

test('a changed file that no test reaches is reported', () => {
  assert.deepEqual(pick('tool/alone.mjs', 'guide/page.md'), { tests: ['tests/page.test.mjs'], unreached: ['tool/alone.mjs'], everythingFor: undefined });
});

test('a deleted file lists the tests that still name it', () => {
  const files = new Map([...FILES].filter(([path]) => path !== 'lib/leaf.mjs'));
  assert.deepEqual(testsForDiff(files, ['lib/leaf.mjs']).tests, ['tests/import.test.mjs', 'tests/lazy.test.mjs', 'tests/spawn.test.mjs']);
});

test('package.json and the CI files list every test', () => {
  for (const path of ['package.json', '.github/workflows/ci.yml']) {
    assert.deepEqual(pick('guide/page.md', path), { tests: ALL, unreached: [], everythingFor: path });
  }
});

test('a change to the dashboard reaches the tests of a script that imports it', () => {
  const { tests } = testsForDiff(kitFiles(), ['src/dashboard/collect.mjs']);
  assert.ok(tests.includes('tests/pm-start.test.mjs')); assert.ok(tests.includes('tests/dashboard.test.mjs'));
});

test('the command reads committed, staged, unstaged, untracked and deleted changes since the merge base', t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'tests-for-diff-'))); t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args) => { const r = spawnSync('git', ['-C', root, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); };
  const write = (path, text) => { mkdirSync(dirname(join(root, path)), { recursive: true }); writeFileSync(join(root, path), text); };
  const run = (...args) => spawnSync(process.execPath, [join(root, 'scripts/tests-for-diff.mjs'), ...args], { cwd: tmpdir(), encoding: 'utf8' });
  mkdirSync(join(root, 'scripts')); cpSync(SCRIPT, join(root, 'scripts/tests-for-diff.mjs'));
  const kinds = ['committed', 'staged', 'unstaged', 'deleted', 'same', 'upstream'];
  for (const kind of kinds) { write(`lib/${kind}.mjs`, ''); write(`tests/${kind}.test.mjs`, `import '../lib/${kind}.mjs';`); }
  git('init', '-q', '-b', 'main'); git('add', '.'); git('commit', '-qm', 'base');
  git('checkout', '-qb', 'work'); write('lib/committed.mjs', '1'); git('commit', '-qam', 'work');
  git('checkout', '-q', 'main'); write('lib/upstream.mjs', '1'); git('commit', '-qam', 'upstream'); git('checkout', '-q', 'work');
  write('lib/staged.mjs', '1'); git('add', '.'); write('lib/unstaged.mjs', '1'); rmSync(join(root, 'lib/deleted.mjs'));
  write('tests/untracked.test.mjs', ''); write('lib/lonely.mjs', '');

  const expected = ['committed', 'deleted', 'staged', 'unstaged', 'untracked'].map(kind => `tests/${kind}.test.mjs`);
  for (const args of [[], ['main']]) {
    const result = run(...args);
    assert.equal(result.status, 0, result.stderr); assert.deepEqual(result.stdout.trim().split('\n'), expected);
    assert.equal(result.stderr, 'no test reaches lib/lonely.mjs\n');
  }

  write('package.json', '{}');
  const everything = run();
  assert.equal(everything.status, 0); assert.equal(everything.stdout.trim().split('\n').length, kinds.length + 1);
  assert.match(everything.stderr, /^[^\n]*package\.json[^\n]*\n$/);

  for (const [args, line] of [[['no-such-ref'], /^[^\n]*no-such-ref[^\n]*git fetch[^\n]*\n$/], [['main', 'work'], /^Usage: [^\n]*\n$/], [['--all'], /^Usage: [^\n]*\n$/]]) {
    const refused = run(...args);
    assert.equal(refused.status, 2, args.join(' ')); assert.equal(refused.stdout, ''); assert.match(refused.stderr, line);
  }
});
