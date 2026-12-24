#!/usr/bin/env node
// Opens and closes an entry of agents/lifecycle.md for attended work: a dispatch or a review outside a batch.
// open --instance <root> --role <role id> --name "<display name>" --brief "<scope>" --method <method id|none> --estimate <tokens> --sub-decisions <n>
//      [--ticket <id>] [--review "<run or period id> <reviewer> attempt <n>"] [--model <model>] [--reasoning <level>] [--spawned-by <name>]
//   Appends the entry the counter numbers, Status spawned, and advances the counter. Refused while an open batch holds that number.
// close --instance <root> --entry <NNN> --status <completed|failed|aborted> --tokens <harness-measured> --outcome "<one line>" --progress <yes|no>
//      [--handoff "<role> needs <thing> for <ticket>" ...] [--pm-overhead <tokens>] [--notes "<text>"]
//      [--adoption '{"finding":"F-001","change":"<what, where>","signal":"<signal id>"}' ... | --no-adoption "<reason>"]
//   Fills the close fields of that entry only, still spawned or running, with the variance from its estimate. The header is not touched.
//   A Coach entry needs --adoption or --no-adoption; the kit writes each adoption to findings.json (docs/findings.md).
// Prints the entry's number and fields as JSON. Exit 0 done, 2 refused (nothing written, also while .reconcile-lock exists), 1 usage.
import { resolve, join } from 'node:path';
import { existsSync } from 'node:fs';
import { openEntry, closeEntry } from '../src/router-worker/lifecycle-entry.mjs';

const FLAGS = {
  open: { '--instance': 'instanceRoot', '--role': 'role', '--name': 'name', '--brief': 'brief', '--method': 'method', '--estimate': 'estimate', '--sub-decisions': 'subDecisions',
    '--ticket': 'ticket', '--review': 'review', '--model': 'model', '--reasoning': 'reasoning', '--spawned-by': 'spawnedBy' },
  close: { '--instance': 'instanceRoot', '--entry': 'entry', '--status': 'status', '--tokens': 'tokens', '--outcome': 'outcome', '--progress': 'progress',
    '--handoff': 'handoffs', '--pm-overhead': 'pmOverhead', '--notes': 'notes', '--adoption': 'adoptions', '--no-adoption': 'noAdoption' } };
const REQUIRED = { open: ['--instance', '--role', '--name', '--brief', '--method', '--estimate', '--sub-decisions'], close: ['--instance', '--entry', '--status', '--tokens', '--outcome', '--progress'] };
const USAGE = `usage: node scripts/lifecycle-entry.mjs open ${REQUIRED.open.map(flag => `${flag} <value>`).join(' ')} [--ticket] [--review] [--model] [--reasoning] [--spawned-by]
       node scripts/lifecycle-entry.mjs close ${REQUIRED.close.map(flag => `${flag} <value>`).join(' ')} [--handoff ...] [--pm-overhead] [--notes] [--adoption ... | --no-adoption "<reason>"]`;
const usage = reason => { console.error(`${reason}\n${USAGE}`); process.exit(1); };

const [command, ...argv] = process.argv.slice(2), flags = FLAGS[command];
if (!flags) usage(`The command is open or close, not ${command ?? 'missing'}`);
const options = { handoffs: [], adoptions: [] };
for (let i = 0; i < argv.length; i += 2) {
  const key = flags[argv[i]];
  if (!key) usage(`${command} takes ${Object.keys(flags).join(', ')}; not ${argv[i]}`);
  if (argv[i + 1] === undefined) usage(`${argv[i]} needs a value${key === 'noAdoption' ? ': "<reason>", one line of at most 200 characters that says why nothing was adopted' : ''}`);
  if (key === 'handoffs' || key === 'adoptions') options[key].push(argv[i + 1]);
  else if (options[key] !== undefined) usage(`${argv[i]} is given twice`);
  else options[key] = argv[i + 1];
}
const missing = REQUIRED[command].filter(flag => options[flags[flag]] === undefined);
if (missing.length) usage(`${command} needs ${missing.join(', ')}`);
const instanceRoot = resolve(options.instanceRoot), lock = join(instanceRoot, '.reconcile-lock');
// reconcile-run.mjs holds this lock while it reads and rewrites the ledger.
const done = existsSync(lock) ? { errors: [{ code: 'LIFECYCLE_REFUSED', field: 'lifecycle', reason: `${lock} exists: a reconcile is writing the ledger; run this after it ends. Nothing was written` }] }
  : (command === 'open' ? openEntry : closeEntry)({ ...options, instanceRoot });
if (done.errors) { console.error(JSON.stringify(done)); process.exitCode = 2; } else process.stdout.write(`${JSON.stringify(done, null, 2)}\n`);
