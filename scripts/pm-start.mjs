#!/usr/bin/env node
// Prints the start state of one team instance: the slices of its logs that the PM's load order names
// (agents/pm.md, "Pre-Cycle Load Order", steps 6 to 9), with the batches, attended work, open owner to-dos and
// escalations the dashboard collects, and the helper's unread hand-backs. Reads only. Exit 1 on usage, 2 when the instance or one of its files cannot be read.
// Usage: node scripts/pm-start.mjs --instance <root>
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { collect } from '../src/dashboard/collect.mjs';
import { startDigest } from '../src/pm-start/digest.mjs';
import { HANDBACKS, unreadHandbacks } from '../src/helper/handback.mjs';

const refuse = message => { console.error(`pm-start: ${message}`); process.exit(2); };
const [flag, root, ...extra] = process.argv.slice(2);
if (flag !== '--instance' || !root || extra.length) { console.error('usage: node scripts/pm-start.mjs --instance <root>'); process.exit(1); }
const instance = resolve(root);
if (!statSync(instance, { throwIfNoEntry: false })?.isDirectory()) refuse(`not a folder: ${instance}`);
const PATHS = { lifecycle: 'agents/lifecycle.md', decisions: 'pm-decisions.md', memory: 'memory/pm.md', lessons: 'agents/lessons.md' };
const files = { missing: [] };
for (const [name, path] of Object.entries(PATHS)) {
  if (!existsSync(join(instance, path))) { files[name] = null; files.missing.push(path); continue; }
  try { files[name] = readFileSync(join(instance, path), 'utf8').replaceAll('\r\n', '\n'); } catch (error) { refuse(`${path} cannot be read: ${error.message}`); }
}
let handbacks; try { handbacks = unreadHandbacks(instance); } catch (error) { refuse(`${HANDBACKS} cannot be read: ${error.message}`); }
const unread = problem => refuse(`the records of the instance cannot be read: ${problem}`);
// What the dashboard contains and shows as unavailable, a start state must not print.
let collected; try { collected = collect(instance, { report: (folder, error) => unread(`${folder}: ${error.message}`) }); } catch (error) { unread(error.message); }
const { mode } = collected.project; if (mode.state === 'unavailable') unread(mode.reason);
process.stdout.write(startDigest({ collected, files, handbacks }) + '\n');
