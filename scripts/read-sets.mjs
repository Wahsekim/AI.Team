#!/usr/bin/env node
// The worker read sets scripts/measure-context.sh measures, one per line: <kind> TAB <label> TAB <path>...
// Each live wrapper with the files its own reading list names (no fixed shared set; before the install, each worker's
// wrapper, role file and contract as the install would leave them, live, each given as generated:<bytes>:<path>, with the files
// that wrapper names, in a project with a UI, which reads the most), and, in a live Router/Worker team,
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
const SKIP = /\.template\.md$|\/README\.md$|INLINE_BASE_AGENT_MODE\.md$/;

let wrappers = [];
try { wrappers = readdirSync(join(root, '.claude/agents')).map(name => `.claude/agents/${name}`).filter(path => path.endsWith('.md') && !SKIP.test(path)).sort(); } catch {}
// The staffing src/router-worker/request.mjs proposes; tests/measure-context.test.mjs compares the two.
const READ = ['Read', 'Grep', 'Glob'], STAFFING = {
  exec: { model: 'opus', effort: 'high', maxTurns: 60, tools: [...READ, 'Bash', 'Write', 'Edit'] },
  check: { model: 'opus', effort: 'medium', maxTurns: 40, tools: [...READ, 'Bash'] },
  guard: { model: 'opus', effort: 'high', maxTurns: 40, tools: READ },
};
const planned = ({ CONTRACT, workerRole, wrapper }, { liveText }, { INSTALLED }) => ([duty, profile]) => {
  const role = `worker-${duty}`, own = `.claude/agents/project-${role}.md`;
  const drafts = { [own]: wrapper({ project: { slug: 'project', ui: true } }, role, profile, true), [`agents/${role}.md`]: workerRole(duty), 'agents/router-worker-contract.md': CONTRACT };
  const written = Object.fromEntries(Object.entries(drafts).map(([path, draft]) => [path, liveText(path, draft, INSTALLED)]));
  return { label: `${role} before the install, as the install would write it for a project with a UI`, text: written[own], skipped: Object.keys(written),
    own: Object.entries(written).map(([path, content]) => `generated:${Buffer.byteLength(content)}:${path}`) };
};
const sets = wrappers.length ? wrappers.map(path => ({ label: path, own: [path], skipped: [path], text: readFileSync(join(root, path), 'utf8') }))
  // Loaded only here: a team with wrappers is measured without the install code.
  : Object.entries(STAFFING).map(planned(...await Promise.all(['draft', 'activate', 'switch'].map(name => import(`../src/router-worker/${name}.mjs`)))));
for (const { label, own, skipped, text } of sets) {
  const reads = readsOf(text).map(path => path.startsWith('_shared/') ? `agents/${path}` : path)
    .filter(path => !skipped.includes(path) && !path.startsWith('/') && !path.split('/').includes('..')).map(named);
  console.log(['wrapper', `Worker read set (${label})`, ...new Set([...own, ...reads])].join('\t'));
}

let mode = null;
try { mode = JSON.parse(readFileSync(join(root, 'profiles/team-mode.json'), 'utf8')); } catch {}
if (mode?.mode === 'router-worker' && mode.status === 'live')
  for (const [duty, names] of Object.entries(DUTY_RULES)) console.log(['duty', `Batch duty read set (${duty})`, ...names.map(name => RULE_FILES[name])].join('\t'));
