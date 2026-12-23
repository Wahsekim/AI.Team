#!/usr/bin/env node
// check-module-size.mjs: refuse a module of src/ that is over the ceiling in bytes. A count of lines does not see long
// lines, and an agent or a reviewer that needs one function loads the whole file.
//
// Usage: node scripts/check-module-size.mjs [ROOT]   (default ROOT: .)
import { execFileSync } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { join } from 'node:path';

const CEILING_BYTES = 52000;

const root = process.argv[2] ?? '.';
const files = execFileSync('git', ['-C', root, 'ls-files', '-z', '-co', '--exclude-standard', '--', 'src'], { encoding: 'utf8' }).split('\0')
  .filter(file => file.endsWith('.mjs') && existsSync(join(root, file)));
const over = files.map(file => ({ file, bytes: statSync(join(root, file)).size })).filter(({ bytes }) => bytes > CEILING_BYTES);

for (const { file, bytes } of over) console.log(`FAIL - ${file} is ${bytes} bytes; the ceiling is ${CEILING_BYTES}. Split the module by responsibility`);
if (over.length) {
  console.log(`RESULT: MODULE-TOO-LARGE: ${over.length} module(s)`);
  process.exit(1);
}
console.log(`RESULT: CLEAN: ${files.length} module(s) of src/ at most ${CEILING_BYTES} bytes`);
