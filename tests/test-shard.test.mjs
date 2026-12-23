// CI splits the suite with scripts/test-shard.mjs: every test file runs in exactly one shard, and the shards
// stay close in size whatever file is added.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync, statSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { shardsOf } from '../scripts/test-shard.mjs';

const KIT = fileURLToPath(new URL('../', import.meta.url));
const run = (...args) => spawnSync(process.execPath, [join(KIT, 'scripts/test-shard.mjs'), ...args], { cwd: KIT, encoding: 'utf8' });
const suite = () => readdirSync(join(KIT, 'tests')).filter(name => name.endsWith('.test.mjs')).map(name => `tests/${name}`).sort();

test('the two shards hold every test file once', () => {
  const [one, two] = [run('1', '2'), run('2', '2')].map(result => { assert.equal(result.status, 0, result.stderr); return result.stdout.trim().split('\n'); });
  assert.deepEqual([...one, ...two].sort(), suite());
});

test('the shards differ by less than the largest file', () => {
  const sized = suite().map(path => ({ path, size: statSync(join(KIT, path)).size })), sums = shardsOf(sized, 2).map(shard => shard.reduce((sum, file) => sum + file.size, 0));
  assert.ok(Math.abs(sums[0] - sums[1]) <= Math.max(...sized.map(file => file.size)), JSON.stringify(sums));
});

test('one more file moves no other file to the other shard unless it is smaller', () => {
  const files = [{ path: 'a', size: 90 }, { path: 'b', size: 60 }, { path: 'c', size: 50 }, { path: 'd', size: 10 }];
  const before = shardsOf(files, 2).map(shard => shard.map(file => file.path)), after = shardsOf([...files, { path: 'e', size: 5 }], 2).map(shard => shard.map(file => file.path));
  assert.deepEqual(before, [['a', 'd'], ['b', 'c']]);
  assert.deepEqual(after.map(shard => shard.filter(path => path !== 'e')), before);
});

test('a shard that does not exist is refused and prints no file', () => {
  for (const args of [[], ['3', '2'], ['0', '2'], ['1', 'x'], ['1', '2', '3']]) {
    const result = run(...args);
    assert.equal(result.status, 2, args.join(' ')); assert.equal(result.stdout, ''); assert.match(result.stderr, /Usage: test-shard\.mjs <shard> <shards>/);
  }
});

test('a shard that would hold no file fails: node --test without a file would go looking for tests itself', () => {
  const beyond = String(suite().length + 1), result = run(beyond, beyond);
  assert.equal(result.status, 1); assert.equal(result.stdout, ''); assert.match(result.stderr, new RegExp(`Shard ${beyond} of ${beyond} holds no test file`));
});

test('files of one size are ordered by their bytes, not by the machine\'s language', () => {
  const files = ['b', 'B', 'a', 'ä'].map(path => ({ path, size: 1 }));
  assert.deepEqual(shardsOf(files, 1)[0].map(file => file.path), ['B', 'a', 'b', 'ä']);
});

test('the command works through a symlink, and an import of the script runs nothing', t => {
  const dir = mkdtempSync(join(tmpdir(), 'test-shard-')), link = join(dir, 'link.mjs'), script = join(KIT, 'scripts/test-shard.mjs'); t.after(() => rmSync(dir, { recursive: true, force: true }));
  symlinkSync(script, link);
  const linked = spawnSync(process.execPath, [link, '1', '2'], { encoding: 'utf8' });
  assert.deepEqual([linked.status, linked.stdout], [0, run('1', '2').stdout], linked.stderr);
  for (const args of [[], ['no-such-file']]) {
    const imported = spawnSync(process.execPath, ['--input-type=module', '-e', `import ${JSON.stringify(pathToFileURL(script).href)};`, ...args], { encoding: 'utf8' });
    assert.deepEqual([imported.status, imported.stdout, imported.stderr], [0, '', '']);
  }
});
