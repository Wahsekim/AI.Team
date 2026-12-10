#!/usr/bin/env node
// Starts the helper session of one team: a second Claude Code session in the team's folder, for the owner to talk
// to while the PM works. It has no dispatch tool, and a hook refuses a write outside its scratch folder and a git or gh
// command that is not a read (src/helper/launch.mjs). The team folder is the one it is run from unless --instance names
// it; the plugins in the team's profiles/helper.json are on in that session, with the ones --plugin adds. Exit 1 on
// usage, 2 when the instance is not a folder, profiles/helper.json is not readable as a plugin list, the scratch folder
// cannot be made or claude does not start, else the exit of claude.
// Usage: node scripts/helper.mjs [--instance <root>] [--plugin <plugin@marketplace>]... [--scratch <folder>] [--print] [-- <claude arguments>]
import { mkdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { basename, dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { helperLaunch } from '../src/helper/launch.mjs';

const usage = () => { console.error('usage: node scripts/helper.mjs [--instance <root>] [--plugin <plugin@marketplace>]... [--scratch <folder>] [--print] [-- <claude arguments>]'); process.exit(1); };
const argv = process.argv.slice(2), cut = argv.indexOf('--'), own = cut < 0 ? argv : argv.slice(0, cut), rest = cut < 0 ? [] : argv.slice(cut + 1);
const asked = { plugins: [], print: false }, PLUGIN = /^[^@\s]+@[^@\s]+$/;
for (let at = 0; at < own.length; at++) {
  const flag = own[at], value = own[at + 1];
  if (flag === '--print') { asked.print = true; continue; }
  if (!['--instance', '--plugin', '--scratch'].includes(flag) || !value || value.startsWith('--') || flag.slice(2) in asked || (flag === '--plugin' && !PLUGIN.test(value))) usage();
  if (flag === '--plugin') asked.plugins.push(value); else asked[flag.slice(2)] = value;
  at++;
}
const refuse = message => { console.error(`helper: ${message}`); process.exit(2); };
const instance = resolve(asked.instance ?? '.');
if (!statSync(instance, { throwIfNoEntry: false })?.isDirectory()) refuse(`not a folder: ${instance}`);
function teamPlugins() {
  let text;
  try { text = readFileSync(join(instance, 'profiles/helper.json'), 'utf8'); } catch (error) { if (error.code === 'ENOENT') return []; refuse(`profiles/helper.json cannot be read: ${error.message}`); }
  let listed = null;
  try { listed = JSON.parse(text)?.plugins; } catch { /* refused below with the shape to write */ }
  if (!Array.isArray(listed) || !listed.every(id => typeof id === 'string' && PLUGIN.test(id))) refuse('profiles/helper.json must be {"plugins": ["<plugin>@<marketplace>", ...]}');
  return listed;
}
const plugins = [...new Set([...teamPlugins(), ...asked.plugins])];
// Two teams whose folders have the same name must not share a scratch folder.
const wanted = resolve(asked.scratch ?? join(tmpdir(), 'ai-team-helper', `${basename(instance)}-${createHash('sha256').update(instance).digest('hex').slice(0, 8)}`));
try { mkdirSync(wanted, { recursive: true }); } catch (error) { refuse(`the scratch folder cannot be made: ${error.message}`); }
const launch = helperLaunch({ kit: resolve(dirname(fileURLToPath(import.meta.url)), '..'), instance, scratch: realpathSync(wanted), plugins, rest });
if (asked.print) { console.log(JSON.stringify(launch, null, 2)); process.exit(0); }
const ran = spawnSync(launch.command, launch.args, { cwd: launch.cwd, stdio: 'inherit' });
if (ran.error) refuse(`claude did not start: ${ran.error.message}`);
process.exit(ran.status ?? 1);
