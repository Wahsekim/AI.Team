#!/usr/bin/env node
// test-shard.mjs — the test files of one CI shard, one path per line.
//
// Usage: node scripts/test-shard.mjs <shard> <shards>
//
// `node --test --test-shard` deals the files out by their place in the alphabet, so one added file moves
// every later file to another shard and the shards drift apart in length. Here the largest file goes
// first, each to the shard that is smallest so far: file size follows running time closely enough, and
// an added file moves only files smaller than itself. Exit 2 = wrong arguments, 1 = the shard is empty.
import { existsSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const KIT = fileURLToPath(new URL('../', import.meta.url));

export function shardsOf(files, count) {
  const largestFirst = [...files].sort((a, b) => b.size - a.size || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return largestFirst.reduce((shards, file) => {
    const sums = shards.map(shard => shard.reduce((sum, each) => sum + each.size, 0)), smallest = sums.indexOf(Math.min(...sums));
    return shards.map((shard, i) => i === smallest ? [...shard, file] : shard);
  }, Array.from({ length: count }, () => []));
}

if (existsSync(process.argv[1] ?? '') && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const args = process.argv.slice(2), [shard, count] = args.map(Number);
  if (args.length !== 2 || !Number.isInteger(count) || count < 1 || !Number.isInteger(shard) || shard < 1 || shard > count) {
    console.error('Usage: test-shard.mjs <shard> <shards>');
    process.exit(2);
  }
  const files = readdirSync(join(KIT, 'tests')).filter(name => name.endsWith('.test.mjs')).map(name => ({ path: `tests/${name}`, size: statSync(join(KIT, 'tests', name)).size }));
  const own = shardsOf(files, count)[shard - 1].map(file => file.path).sort();
  if (!own.length) { console.error(`Shard ${shard} of ${count} holds no test file`); process.exit(1); }
  console.log(own.join('\n'));
}
