#!/usr/bin/env node
// The worker read sets scripts/measure-context.sh measures, one per line: <kind> TAB <label> TAB <path>...
// Each live wrapper with the files its own reading list names (no fixed shared set), and, in a live Router/Worker team,
// each batch duty's rules as before() freezes them (DUTY_RULES; never a seed, as before() refuses one). Paths are team-root relative; the caller finds each
// in the team folder, then kit/. Usage: node scripts/read-sets.mjs <root>
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { readsOf } from '../src/router-worker/reading-list.mjs';
import { DUTY_RULES, RULE_FILES } from '../src/router-worker/worker-rules.mjs';

const root = process.argv[2];
const at = path => [path, `kit/${path}`].find(candidate => existsSync(join(root, candidate)));
// Before bootstrap a team file exists only as its seed.
const named = path => at(path) || !at(path.replace(/\.md$/, '.template.md')) ? path : path.replace(/\.md$/, '.template.md');
const SEED = 'agents/_seeds/role-wrapper.template.md', SEED_ROLE = 'backend';
const SKIP = /\.template\.md$|\/README\.md$|INLINE_BASE_AGENT_MODE\.md$/;

let wrappers = [];
try { wrappers = readdirSync(join(root, '.claude/agents')).map(name => `.claude/agents/${name}`).filter(path => path.endsWith('.md') && !SKIP.test(path)).sort(); } catch {}
const seed = at(SEED), sets = wrappers.length ? wrappers.map(path => [path, readFileSync(join(root, path), 'utf8')])
  : [[seed ?? SEED, seed ? readFileSync(join(root, seed), 'utf8').replaceAll('{{ROLE_ID}}', SEED_ROLE) : '']];
for (const [wrapper, text] of sets) {
  const reads = readsOf(text).map(path => path.startsWith('_shared/') ? `agents/${path}` : path)
    .filter(path => path !== wrapper && !path.startsWith('/') && !path.split('/').includes('..')).map(named);
  console.log(['wrapper', `Worker read set (${wrapper})`, wrapper, ...new Set(reads)].join('\t'));
}

let mode = null;
try { mode = JSON.parse(readFileSync(join(root, 'profiles/team-mode.json'), 'utf8')); } catch {}
if (mode?.mode === 'router-worker' && mode.status === 'live')
  for (const [duty, names] of Object.entries(DUTY_RULES)) console.log(['duty', `Batch duty read set (${duty})`, ...names.map(name => RULE_FILES[name])].join('\t'));
