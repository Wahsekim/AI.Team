#!/usr/bin/env node
// The worker read sets scripts/measure-context.sh measures, one per line: <kind> TAB <label> TAB <path>...
// Each live wrapper with the files its own reading list names (no fixed shared set; before the install, the reading list of
// each worker's generated wrapper, without the files only the install writes), and, in a live Router/Worker team,
// each batch duty's rules as before() freezes them (DUTY_RULES; never a seed, as before() refuses one). Paths are team-root relative; the caller finds each
// in the team folder, then kit/. Usage: node scripts/read-sets.mjs <root>
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { readsOf } from '../src/router-worker/reading-list.mjs';
import { wrapper } from '../src/router-worker/draft.mjs';
import { DUTY_RULES, RULE_FILES } from '../src/router-worker/worker-rules.mjs';

const root = process.argv[2];
const at = path => [path, `kit/${path}`].find(candidate => existsSync(join(root, candidate)));
// Before bootstrap a team file exists only as its seed.
const named = path => at(path) || !at(path.replace(/\.md$/, '.template.md')) ? path : path.replace(/\.md$/, '.template.md');
const SKIP = /\.template\.md$|\/README\.md$|INLINE_BASE_AGENT_MODE\.md$/;

let wrappers = [];
try { wrappers = readdirSync(join(root, '.claude/agents')).map(name => `.claude/agents/${name}`).filter(path => path.endsWith('.md') && !SKIP.test(path)).sort(); } catch {}
const planned = role => ({ label: `${role} before the install, without its wrapper, role file and contract`, own: [], skipped: [`agents/${role}.md`, 'agents/router-worker-contract.md'],
  text: wrapper({ project: { slug: 'project', ui: false } }, role, { tools: [] }, true) });
const sets = wrappers.length ? wrappers.map(path => ({ label: path, own: [path], skipped: [path], text: readFileSync(join(root, path), 'utf8') }))
  : ['worker-exec', 'worker-check', 'worker-guard'].map(planned);
for (const { label, own, skipped, text } of sets) {
  const reads = readsOf(text).map(path => path.startsWith('_shared/') ? `agents/${path}` : path)
    .filter(path => !skipped.includes(path) && !path.startsWith('/') && !path.split('/').includes('..')).map(named);
  console.log(['wrapper', `Worker read set (${label})`, ...new Set([...own, ...reads])].join('\t'));
}

let mode = null;
try { mode = JSON.parse(readFileSync(join(root, 'profiles/team-mode.json'), 'utf8')); } catch {}
if (mode?.mode === 'router-worker' && mode.status === 'live')
  for (const [duty, names] of Object.entries(DUTY_RULES)) console.log(['duty', `Batch duty read set (${duty})`, ...names.map(name => RULE_FILES[name])].join('\t'));
