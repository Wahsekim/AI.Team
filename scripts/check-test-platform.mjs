#!/usr/bin/env node
// check-test-platform.mjs: refuse a test file that opens a batch on the platform of the host. Such a batch routes its
// reviews on macOS and not on Linux, so the test can pass in a pull request and fail on main.
//
// Usage: node scripts/check-test-platform.mjs [ROOT]   (default ROOT: .)
// The shared fixture exports beforeBatch with the platform pinned. A test file that imports the unpinned one from
// src/router-worker/batch.mjs fails, unless the import ends with "// follows-host: <reason>".
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const FIXTURE = 'tests/fixtures/router-worker/standing-team.mjs';
const STATIC = /\b(?:import|export)\s+([\w\s{},*$]+?)\s*\bfrom\s*['"][^'"]*\/router-worker\/batch\.mjs['"].*/g;
const DYNAMIC = /\bimport\(\s*['"][^'"]*\/router-worker\/batch\.mjs['"].*/g;
const FOLLOWS_HOST = /\/\/ follows-host: \S/;

const root = process.argv[2] ?? '.';
const files = execFileSync('git', ['-C', root, 'ls-files', '-co', '--exclude-standard', '--', 'tests'], { encoding: 'utf8' }).split('\n')
  .filter(file => /\.m?js$/.test(file) && file !== FIXTURE && existsSync(join(root, file)));
const hits = files.flatMap(file => {
  const text = readFileSync(join(root, file), 'utf8');
  const unpinned = [...[...text.matchAll(STATIC)].filter(([, names]) => /\bbeforeBatch\b|\*/.test(names)), ...text.matchAll(DYNAMIC)];
  return unpinned.filter(([statement]) => !FOLLOWS_HOST.test(statement)).map(({ index }) => `${file}:${text.slice(0, index).split('\n').length}`);
});

for (const hit of hits) console.log(`FAIL - ${hit} takes beforeBatch from src/router-worker/batch.mjs, so its batches follow the host's platform`);
if (hits.length) {
  console.log(`RESULT: HOST-PLATFORM-IN-TESTS: ${hits.length} import(s). Import beforeBatch from ${FIXTURE}, which pins the platform. A test that must follow the host ends the import with "// follows-host: <reason>"`);
  process.exit(1);
}
console.log(`RESULT: CLEAN: ${files.length} test file(s), none opens a batch on the host's platform`);
