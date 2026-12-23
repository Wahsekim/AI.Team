#!/usr/bin/env node
// Starts the helper session of one team: a second Claude Code session in the team's folder, for the owner to talk
// to while the PM works. It has no dispatch tool, and a hook refuses a write outside its scratch folder and a git or gh
// command that is not a read (src/helper/launch.mjs). The team folder is the one it is run from unless --instance names
// it; the plugins in the team's profiles/helper.json are on in that session, with the ones --plugin adds. With --handoff,
// the text on standard input is kept in the scratch folder and the helper starts in the background on it. Exit 1 on
// usage, 2 when the instance is not a folder, profiles/helper.json is not readable as a plugin list, the scratch folder
// cannot be made, the hand-off is empty or cannot be kept, or claude does not start, else the exit of claude.
// With --handback, for the helper, no session starts: the text on standard input is kept in the instance's
// helper-handbacks folder, and the line the owner says to the PM is printed. With --read-handback, for the PM, the
// hand-back is printed and marked read (src/helper/handback.mjs). Both exit 2 when they refuse.
// Usage: node scripts/helper.mjs [--instance <root>] [--plugin <plugin@marketplace>]... [--scratch <folder>] [--handoff] [--print] [-- <claude arguments>]
//        node scripts/helper.mjs [--instance <root>] --handback | --read-handback <id>
import { mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { basename, dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { helperLaunch } from '../src/helper/launch.mjs';
import { readHandback, writeHandback } from '../src/helper/handback.mjs';

const usage = () => { console.error('usage: node scripts/helper.mjs [--instance <root>] [--plugin <plugin@marketplace>]... [--scratch <folder>] [--handoff] [--print] [-- <claude arguments>] | [--instance <root>] --handback | [--instance <root>] --read-handback <id>'); process.exit(1); };
const argv = process.argv.slice(2), cut = argv.indexOf('--'), own = cut < 0 ? argv : argv.slice(0, cut), rest = cut < 0 ? [] : argv.slice(cut + 1);
const asked = { plugins: [], print: false, handoff: false, handback: false }, PLUGIN = /^[^@\s]+@[^@\s]+$/;
for (let at = 0; at < own.length; at++) {
  const flag = own[at], value = own[at + 1];
  if (['--print', '--handoff', '--handback'].includes(flag)) { asked[flag.slice(2)] = true; continue; }
  if (!['--instance', '--plugin', '--scratch', '--read-handback'].includes(flag) || !value || value.startsWith('--') || flag.slice(2) in asked || (flag === '--plugin' && !PLUGIN.test(value))) usage();
  if (flag === '--plugin') asked.plugins.push(value); else asked[flag.slice(2)] = value;
  at++;
}
const reading = 'read-handback' in asked;
if ((asked.handback || reading) && (asked.handback === reading || asked.handoff || asked.print || asked.plugins.length || 'scratch' in asked || cut >= 0)) usage();
const refuse = message => { console.error(`helper: ${message}`); process.exit(2); };
const instance = resolve(asked.instance ?? '.');
if (!statSync(instance, { throwIfNoEntry: false })?.isDirectory()) refuse(`not a folder: ${instance}`);
async function piped(flag, name) {
  // At a terminal nothing is piped: reading would wait for the keyboard.
  if (process.stdin.isTTY) { console.error(`helper: ${flag} reads the ${name} on standard input: pipe its text`); process.exit(1); }
  let text = '';
  try { for await (const part of process.stdin.setEncoding('utf8')) text += part; } catch (error) { refuse(`the ${name} cannot be read: ${error.message}`); }
  if (!text.trim()) refuse(`the ${name} is empty: pipe its text on standard input`);
  return text;
}
if (asked.handback) {
  const text = await piped('--handback', 'hand-back');
  try {
    const { id, said } = writeHandback(instance, text);
    for (const line of said) console.error(`for the PM: ${line}`);
    console.log(`read helper hand-back ${id}`);
  } catch (error) { refuse(error.message); }
  process.exit(0);
}
if (reading) {
  try { process.stdout.write(readHandback(instance, asked['read-handback'])); } catch (error) { refuse(error.message); }
  process.exit(0);
}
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
const scratch = realpathSync(wanted);
async function keptHandoff() {
  const text = await piped('--handoff', 'hand-off');
  // The time to the millisecond, and no overwrite: two hand-offs never share a file.
  const file = join(scratch, `handoff-${new Date().toISOString().replace(/[-:.]/g, '')}.md`);
  try { writeFileSync(file, text, { flag: 'wx' }); } catch (error) { refuse(`the hand-off cannot be kept: ${error.message}`); }
  return file;
}
const launch = helperLaunch({ kit: resolve(dirname(fileURLToPath(import.meta.url)), '..'), instance, scratch, plugins, rest, handoff: asked.handoff ? await keptHandoff() : null });
if (asked.print) { console.log(JSON.stringify(launch, null, 2)); process.exit(0); }
const ran = spawnSync(launch.command, launch.args, { cwd: launch.cwd, stdio: 'inherit' });
if (ran.error) refuse(`claude did not start: ${ran.error.message}`);
process.exit(ran.status ?? 1);
