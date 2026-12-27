#!/usr/bin/env node
// Runs steps 2 to 8 of docs/upgrade.md in order, stops where a person or a reviewer is needed, and goes on when run again.
//
// Usage: node kit/scripts/upgrade.mjs <reviewed-commit> --instance <instance-root> [--commit]
//   <reviewed-commit>  a commit id, 7 to 40 hexadecimal digits.
//   --commit           makes the one commit of the instance. Without it the commands are printed. It never pushes.
// Exit 0 done or nothing left, 2 stopped or refused, 1 usage.
import { resolve } from 'node:path';
import { upgrade } from '../src/upgrade/run.mjs';

const USAGE = 'usage: node kit/scripts/upgrade.mjs <reviewed-commit> --instance <instance-root> [--commit]';
const commits = [], options = {}, argv = process.argv.slice(2);
let valid = true;
for (let i = 0; i < argv.length; i++) {
  if (argv[i] === '--commit' && !options.commit) options.commit = true;
  else if (argv[i] === '--instance' && !options.instance && argv[i + 1]) options.instance = argv[++i];
  else if (/^[0-9a-f]{7,40}$/i.test(argv[i])) commits.push(argv[i].toLowerCase());
  else valid = false;
}
if (!valid || commits.length !== 1 || !options.instance) { console.error(USAGE); process.exitCode = 1; }
else process.exitCode = upgrade({ instance: resolve(options.instance), wanted: commits[0], commit: Boolean(options.commit), script: process.argv[1], say: line => console.log(line) });
